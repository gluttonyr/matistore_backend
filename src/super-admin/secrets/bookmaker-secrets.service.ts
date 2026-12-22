import { BadRequestException, Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { DataSource } from 'typeorm';

/** Cash-desk API keys of a bookmaker, named like the .env suffixes (<PREFIX>_HASH, …). */
export const SECRET_FIELDS = ['HASH', 'CASHIER_PASS', 'CASHDESK_ID', 'API_BASE_URL'] as const;
export type SecretField = (typeof SECRET_FIELDS)[number];

/**
 * What the super admin types: the cash desk ID and its password. The password is in the signature of every
 * deposit, withdrawal and balance call, so whoever does not know it cannot move money.
 * The hash and the API address are set up by the MatiStore team in the .env only.
 */
export const OWNER_FIELDS = ['CASHDESK_ID', 'CASHIER_PASS'] as const satisfies readonly SecretField[];
export type OwnerField = (typeof OWNER_FIELDS)[number];
export const isOwnerField = (field: string): field is OwnerField => (OWNER_FIELDS as readonly string[]).includes(field);

export const SECRET_LABELS: Record<SecretField, string> = {
  HASH: 'Hash',
  CASHIER_PASS: 'Mot de passe caisse (cashierpass)',
  CASHDESK_ID: 'ID de caisse (cashdesk id)',
  API_BASE_URL: 'Adresse de l’API',
};

const KEY_ENV = 'SECRETS_ENCRYPTION_KEY';
const RELOAD_MS = 60_000;

/**
 * Bookmaker API keys typed by the super admin. Stored encrypted (AES-256-GCM, key in the
 * SECRETS_ENCRYPTION_KEY env variable, never in the database) and never sent back by any route:
 * they can only be replaced. The server reads them from here first, then from the .env.
 */
@Injectable()
export class BookmakerSecretsService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(BookmakerSecretsService.name);
  private cache = new Map<string, string>();
  private timer?: ReturnType<typeof setInterval>;

  constructor(
    private readonly dataSource: DataSource,
    private readonly config: ConfigService,
  ) {}

  async onModuleInit() {
    await this.dataSource.query(`
      CREATE TABLE IF NOT EXISTS bookmaker_secrets (
        bookmaker varchar(20) NOT NULL,
        field varchar(30) NOT NULL,
        value_enc text NOT NULL,
        updated_at timestamp NOT NULL DEFAULT now(),
        updated_by integer REFERENCES users(id) ON DELETE SET NULL,
        PRIMARY KEY (bookmaker, field)
      )`);
    await this.reload();
    this.timer = setInterval(() => void this.reload(), RELOAD_MS);
    this.timer.unref?.();
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  keyConfigured(): boolean {
    return this.key() !== null;
  }

  /**
   * Decrypted value, or undefined when not set here (the caller then falls back to the .env).
   * Only the super admin's fields: a hash or API address left in the table by an earlier version is ignored.
   */
  get(bookmaker: string, field: SecretField): string | undefined {
    if (!isOwnerField(field)) return undefined;
    return this.cache.get(`${bookmaker.toUpperCase()}:${field}`);
  }

  /** Which fields are set, when and by whom: never the values. */
  async status(): Promise<Array<{ bookmaker: string; field: SecretField; updatedAt: Date; updatedBy: string | null }>> {
    const rows: any[] = await this.dataSource.query(
      `SELECT s.bookmaker, s.field, s.updated_at AS "updatedAt",
              NULLIF(btrim(concat_ws(' ', u.prenom, u.nom)), '') AS "updatedBy"
       FROM bookmaker_secrets s LEFT JOIN users u ON u.id = s.updated_by`,
    );
    return rows;
  }

  async set(bookmaker: string, values: Partial<Record<OwnerField, string>>, adminId: number): Promise<OwnerField[]> {
    const key = this.key();
    if (!key) {
      throw new BadRequestException(
        `La clé de chiffrement (${KEY_ENV}) n’est pas configurée sur le serveur : impossible d’enregistrer les identifiants.`,
      );
    }
    const code = bookmaker.toUpperCase();
    const changed: OwnerField[] = [];
    await this.dataSource.transaction(async (manager) => {
      for (const field of OWNER_FIELDS) {
        const value = values[field]?.trim();
        if (!value) continue;
        await manager.query(
          `INSERT INTO bookmaker_secrets (bookmaker, field, value_enc, updated_at, updated_by)
           VALUES ($1, $2, $3, now(), $4)
           ON CONFLICT (bookmaker, field) DO UPDATE
             SET value_enc = EXCLUDED.value_enc, updated_at = now(), updated_by = EXCLUDED.updated_by`,
          [code, field, this.encrypt(value, key), adminId],
        );
        changed.push(field);
      }
    });
    await this.reload();
    return changed;
  }

  private async reload() {
    const key = this.key();
    if (!key) {
      this.cache = new Map();
      return;
    }
    try {
      const rows: any[] = await this.dataSource.query(`SELECT bookmaker, field, value_enc FROM bookmaker_secrets`);
      const next = new Map<string, string>();
      for (const row of rows) {
        try {
          next.set(`${row.bookmaker}:${row.field}`, this.decrypt(row.value_enc, key));
        } catch {
          // Wrong or changed key: ignore this value, the .env (if any) is used instead.
          this.logger.error(`Identifiant ${row.bookmaker} ${row.field} illisible : la clé ${KEY_ENV} a-t-elle changé ?`);
        }
      }
      this.cache = next;
    } catch (error) {
      // Keep the last values: a brief database hiccup must not stop deposits.
      this.logger.error(`Lecture des identifiants impossible : ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  /** 32-byte key, given in base64 (44 chars) or hex (64 chars). */
  private key(): Buffer | null {
    const raw = this.config.get<string>(KEY_ENV)?.trim();
    if (!raw) return null;
    const key = /^[0-9a-f]{64}$/i.test(raw) ? Buffer.from(raw, 'hex') : Buffer.from(raw, 'base64');
    return key.length === 32 ? key : null;
  }

  private encrypt(value: string, key: Buffer): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    const data = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
    return ['v1', iv.toString('base64'), cipher.getAuthTag().toString('base64'), data.toString('base64')].join(':');
  }

  private decrypt(payload: string, key: Buffer): string {
    const [version, iv, tag, data] = payload.split(':');
    if (version !== 'v1' || !iv || !tag || !data) throw new Error('format');
    const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64'));
    decipher.setAuthTag(Buffer.from(tag, 'base64'));
    return Buffer.concat([decipher.update(Buffer.from(data, 'base64')), decipher.final()]).toString('utf8');
  }
}
