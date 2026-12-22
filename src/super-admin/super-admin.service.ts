import {
  BadRequestException, Injectable, Logger, NotFoundException, OnModuleInit, ServiceUnavailableException,
} from '@nestjs/common';
import * as bcrypt from 'bcryptjs';
import { ConfigService } from '@nestjs/config';
import { DataSource } from 'typeorm';
import { ChannelFlags, ChannelKind, ChannelSwitchService } from './switches/channel-switch.service';
import {
  BookmakerSecretsService,
  OWNER_FIELDS,
  OwnerField,
  SECRET_LABELS,
} from './secrets/bookmaker-secrets.service';
import { DEFAULT_BOOKMAKER } from '../bookmaker/bookmaker.constants';
import { ServculService } from '../servcul/servcul.service';
import { User } from '../utilisateur/entities/user.entity';
import { UserRole } from '../utilisateur/enums/user-role.enum';

// Same .env prefixes as ServculService: 1XBET historically reads SERVCUL_*.
const ENV_PREFIX: Record<string, string> = { '1XBET': 'SERVCUL', MELBET: 'MELBET' };

const AUDIT_LABELS: Record<string, string> = {
  SWITCH: 'Interrupteur modifié',
  CREDENTIALS: 'Identifiants API modifiés',
  CREDENTIALS_REFUSED: 'Identifiants refusés par le bookmaker',
};

const MAX_DAYS = 366;

type DayCounts = {
  total: number;
  montant: number;
  validees: number;
  montantValide: number;
  enAttente: number;
  rejetees: number;
};

const emptyCounts = (): DayCounts => ({ total: 0, montant: 0, validees: 0, montantValide: 0, enAttente: 0, rejetees: 0 });

@Injectable()
export class SuperAdminService implements OnModuleInit {
  private readonly logger = new Logger(SuperAdminService.name);

  constructor(
    private readonly dataSource: DataSource,
    private readonly config: ConfigService,
    private readonly switches: ChannelSwitchService,
    private readonly secrets: BookmakerSecretsService,
    private readonly servcul: ServculService,
  ) {}

  async onModuleInit() {
    // Production has synchronize off: the tables are created here. Super admins are kept in their own
    // table (not a users column) so TypeORM's dev synchronize never drops them. Added by SQL only:
    //   INSERT INTO super_admins (user_id) SELECT id FROM users WHERE email = '…';
    await this.dataSource.query(`
      CREATE TABLE IF NOT EXISTS super_admins (
        user_id integer PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        created_at timestamp NOT NULL DEFAULT now()
      )`);
    await this.dataSource.query(`
      CREATE TABLE IF NOT EXISTS super_admin_audit (
        id serial PRIMARY KEY,
        admin_id integer REFERENCES users(id) ON DELETE SET NULL,
        action varchar(30) NOT NULL,
        target varchar(120),
        details text,
        created_at timestamp NOT NULL DEFAULT now()
      )`);
    await this.dataSource.query(`CREATE INDEX IF NOT EXISTS super_admin_audit_created_idx ON super_admin_audit (created_at DESC)`);
    await this.ensureEnvSuperAdmin();
  }

  /**
   * The super admin account given in the .env (SUPER_ADMIN_EMAIL + SUPER_ADMIN_PASSWORD) exists at every start:
   * created if missing (role ADMIN), reactivated, listed in super_admins, and its password follows the .env.
   * Other super admins can still be added by SQL. Never blocks the start.
   */
  private async ensureEnvSuperAdmin() {
    const email = this.config.get<string>('SUPER_ADMIN_EMAIL')?.trim().toLowerCase();
    const password = this.config.get<string>('SUPER_ADMIN_PASSWORD') ?? '';
    if (!email && !password) return;
    try {
      if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error('SUPER_ADMIN_EMAIL invalide');
      if (password.length < 10) throw new Error('SUPER_ADMIN_PASSWORD doit faire au moins 10 caractères');

      const users = this.dataSource.getRepository(User);
      const [found]: any[] = await this.dataSource.query(`SELECT id FROM users WHERE lower(email) = $1 ORDER BY id LIMIT 1`, [email]);
      let user = found ? await users.findOne({ where: { id: Number(found.id) } }) : null;
      if (!user) {
        user = await users.save(users.create({
          nom: this.config.get<string>('SUPER_ADMIN_NOM')?.trim() || 'Store',
          prenom: this.config.get<string>('SUPER_ADMIN_PRENOM')?.trim() || 'Mati',
          username: email.split('@')[0],
          email,
          password: await bcrypt.hash(password, 10),
          role: UserRole.ADMIN,
          active: true,
        }));
        this.logger.log(`Compte super admin créé : ${email}`);
      } else {
        const passwordOk = await bcrypt.compare(password, user.password || '');
        if (!passwordOk || user.role !== UserRole.ADMIN || !user.active) {
          await users.update(user.id, {
            ...(passwordOk ? {} : { password: await bcrypt.hash(password, 10) }),
            role: UserRole.ADMIN,
            active: true,
          });
          this.logger.log(`Compte super admin mis à jour depuis le .env : ${email}`);
        }
      }
      await this.dataSource.query(`INSERT INTO super_admins (user_id) VALUES ($1) ON CONFLICT DO NOTHING`, [user.id]);
    } catch (error) {
      this.logger.error(`Super admin du .env non configuré : ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  async isSuperAdmin(userId: number): Promise<boolean> {
    const rows: any[] = await this.dataSource.query(
`SELECT 1 FROM super_admins s JOIN users u ON u.id = s.user_id WHERE s.user_id = $1 AND u.active = true`,
      [userId],
    );
    return rows.length > 0;
  }

  // ───────────────────────── Switches ─────────────────────────

  /** Every operator and bookmaker in the database, with its deposit / withdrawal switches. */
  async listSwitches() {
    const [operateurs, bookmakers, opFlags, bkFlags]: [any[], any[], Map<string, ChannelFlags>, Map<string, ChannelFlags>] =
      await Promise.all([
        this.dataSource.query(`SELECT nom, image_url AS "imageUrl", active FROM operateurs ORDER BY nom`),
        this.dataSource.query(`SELECT code, nom, image_url AS "imageUrl", active FROM bookmakers ORDER BY ordre, nom`),
        this.switches.flags('OPERATEUR'),
        this.switches.flags('BOOKMAKER'),
      ]);
    const open = { depot: true, retrait: true };
    return {
      operateurs: operateurs.map((o) => ({
        kind: 'OPERATEUR' as const,
        code: o.nom,
        nom: o.nom,
        imageUrl: o.imageUrl ?? null,
        active: !!o.active,
        ...(opFlags.get(o.nom) ?? open),
      })),
      bookmakers: bookmakers.map((b) => ({
        kind: 'BOOKMAKER' as const,
        code: b.code,
        nom: b.nom,
        imageUrl: b.imageUrl ?? null,
        active: !!b.active,
        ...(bkFlags.get(b.code) ?? open),
      })),
    };
  }

  async setSwitch(adminId: number, kind: string, code: string, body: { depot?: unknown; retrait?: unknown }) {
    const k = String(kind).toUpperCase();
    if (k !== 'OPERATEUR' && k !== 'BOOKMAKER') throw new BadRequestException('Type inconnu');
    const change: Partial<ChannelFlags> = {};
    if (typeof body?.depot === 'boolean') change.depot = body.depot;
    if (typeof body?.retrait === 'boolean') change.retrait = body.retrait;
    if (!Object.keys(change).length) throw new BadRequestException('Indiquez depot et/ou retrait (true ou false)');

    const nom = await this.channelName(k, code);
    const flags = await this.switches.set(k, k === 'BOOKMAKER' ? code.toUpperCase() : nom, change, adminId);
    const parts = Object.entries(change).map(
      ([what, on]) => `${what === 'depot' ? 'Dépôt' : 'Retrait'} ${on ? 'activé' : 'désactivé'}`,
    );
    await this.audit(adminId, 'SWITCH', `${k === 'BOOKMAKER' ? 'Bookmaker' : 'Opérateur'} ${nom}`, parts.join(', '));
    return flags;
  }

  private async channelName(kind: ChannelKind, code: string): Promise<string> {
    const rows: any[] =
      kind === 'BOOKMAKER'
        ? await this.dataSource.query(`SELECT nom FROM bookmakers WHERE code = $1`, [code.toUpperCase()])
        : await this.dataSource.query(`SELECT nom FROM operateurs WHERE nom = $1`, [code]);
    if (!rows[0]) throw new NotFoundException(kind === 'BOOKMAKER' ? 'Bookmaker introuvable' : 'Opérateur introuvable');
    return rows[0].nom;
  }

  // ───────────────────────── API credentials ─────────────────────────

  /**
   * For each bookmaker: the two keys the super admin types (set here, only in the .env, or missing; never the
   * values), and whether the team's part (hash and API address, .env only) is ready.
   */
  async listCredentials() {
    const [bookmakers, status]: [any[], Awaited<ReturnType<BookmakerSecretsService['status']>>] = await Promise.all([
      this.dataSource.query(`SELECT code, nom, image_url AS "imageUrl" FROM bookmakers ORDER BY ordre, nom`),
      this.secrets.status(),
    ]);
    const byKey = new Map(status.map((s) => [`${s.bookmaker}:${s.field}`, s]));
    const inEnv = (prefix: string, field: string) => !!this.config.get<string>(`${prefix}_${field}`)?.trim();
    return {
      keyConfigured: this.secrets.keyConfigured(),
      bookmakers: bookmakers.map((b) => {
        const prefix = ENV_PREFIX[b.code] ?? String(b.code).replace(/[^A-Z0-9]/g, '_');
        return {
          code: b.code,
          nom: b.nom,
          imageUrl: b.imageUrl ?? null,
          // The team's part: hash and API address in the .env (1XBET has a known default address).
          technicalReady:
            inEnv(prefix, 'HASH') && (inEnv(prefix, 'API_BASE_URL') || b.code === DEFAULT_BOOKMAKER),
          fields: OWNER_FIELDS.map((field) => {
            const saved = byKey.get(`${b.code}:${field}`);
            return {
              field,
              label: SECRET_LABELS[field],
              source: saved ? 'SUPER_ADMIN' : inEnv(prefix, field) ? 'ENV' : 'AUCUN',
              updatedAt: saved?.updatedAt ?? null,
              updatedBy: saved?.updatedBy ?? null,
            };
          }),
        };
      }),
    };
  }

  async setCredentials(adminId: number, code: string, body: Record<string, unknown>) {
    const bookmaker = code.toUpperCase();
    const nom = await this.channelName('BOOKMAKER', bookmaker);
    // The hash and the API address are the team's, in the .env: refused here rather than silently ignored.
    for (const key of ['HASH', 'hash', 'API_BASE_URL', 'apiBaseUrl']) {
      if (body?.[key] != null && body[key] !== '') {
        throw new BadRequestException('Le hash et l’adresse de l’API sont configurés par l’équipe MatiStore.');
      }
    }
    // Accept both the .env names (CASHIER_PASS) and camelCase (cashierPass).
    const camel: Record<OwnerField, string> = { CASHIER_PASS: 'cashierPass', CASHDESK_ID: 'cashdeskId' };
    const values: Partial<Record<OwnerField, string>> = {};
    for (const field of OWNER_FIELDS) {
      const raw = body?.[camel[field]] ?? body?.[field];
      if (raw == null || raw === '') continue;
      if (typeof raw !== 'string' && typeof raw !== 'number') throw new BadRequestException(`${SECRET_LABELS[field]} invalide`);
      const value = String(raw).trim();
      if (!value) continue;
      if (value.length > 500) throw new BadRequestException(`${SECRET_LABELS[field]} trop long`);
      values[field] = value;
    }
    if (values.CASHDESK_ID && !/^\d+$/.test(values.CASHDESK_ID)) {
      throw new BadRequestException('L’ID de caisse doit être un nombre');
    }
    if (!Object.keys(values).length) throw new BadRequestException('Aucun identifiant saisi');

    // Checked with the bookmaker first: keys it refuses are never saved, so deposits keep working.
    let check: Awaited<ReturnType<ServculService['checkCredentials']>>;
    try {
      check = await this.servcul.checkCredentials(bookmaker, values);
    } catch (error) {
      if (error instanceof ServiceUnavailableException) {
        throw new BadRequestException(
          `La configuration technique de ${nom} n’est pas terminée : prévenez l’équipe MatiStore. Rien n’a été enregistré.`,
        );
      }
      throw error;
    }
    const typed = (Object.keys(values) as OwnerField[]).map((f) => SECRET_LABELS[f]).join(', ');
    if (check === 'REFUSED') {
      await this.audit(adminId, 'CREDENTIALS_REFUSED', `Bookmaker ${nom}`, typed);
      throw new BadRequestException(
        `${nom} a refusé ces identifiants. Vérifiez l’ID de caisse et le mot de passe : rien n’a été enregistré.`,
      );
    }
    if (check === 'UNREACHABLE') {
      throw new ServiceUnavailableException(
        `Impossible de joindre ${nom} pour vérifier les identifiants. Rien n’a été enregistré : réessayez dans quelques minutes.`,
      );
    }

    const changed = await this.secrets.set(bookmaker, values, adminId);
    await this.audit(adminId, 'CREDENTIALS', `Bookmaker ${nom}`, `${changed.map((f) => SECRET_LABELS[f]).join(', ')} (vérifiés auprès du bookmaker)`);
    return { changed };
  }

  // ───────────────────────── Journal ─────────────────────────

  async listAudit(limit = 100) {
    const n = Math.min(Math.max(Number(limit) || 100, 1), 500);
    const rows: any[] = await this.dataSource.query(
      `SELECT a.id, a.action, a.target, a.details, a.created_at AS "createdAt",
              NULLIF(btrim(concat_ws(' ', u.prenom, u.nom)), '') AS "adminName", u.email AS "adminEmail"
       FROM super_admin_audit a LEFT JOIN users u ON u.id = a.admin_id
       ORDER BY a.created_at DESC, a.id DESC LIMIT $1`,
      [n],
    );
    return rows.map((r) => ({ ...r, label: AUDIT_LABELS[r.action] ?? r.action }));
  }

  private async audit(adminId: number, action: string, target: string, details: string) {
    await this.dataSource.query(
      `INSERT INTO super_admin_audit (admin_id, action, target, details) VALUES ($1, $2, $3, $4)`,
      [adminId, action, target.slice(0, 120), details],
    );
  }

  // ───────────────────────── Statistics ─────────────────────────

  /**
   * Deposits and withdrawals per day (by creation date): how many, how much, how many validated,
   * still pending, or rejected / cancelled. Optional filter by operator name or bookmaker code.
   */
  async stats(query: { days?: unknown; operateur?: unknown; bookmaker?: unknown }) {
    const days = Math.min(Math.max(Math.floor(Number(query.days) || 30), 1), MAX_DAYS);
    const operateur = typeof query.operateur === 'string' && query.operateur.trim() ? query.operateur.trim() : null;
    const bookmaker = typeof query.bookmaker === 'string' && query.bookmaker.trim() ? query.bookmaker.trim().toUpperCase() : null;

    const rows: any[] = await this.dataSource.query(
      `SELECT to_char(date_trunc('day', t.created_at), 'YYYY-MM-DD') AS jour, t.type::text AS type,
              count(*)::int AS total,
              COALESCE(sum(t.montant), 0)::bigint AS montant,
              count(*) FILTER (WHERE t.statut = 'VALIDEE')::int AS validees,
              COALESCE(sum(t.montant) FILTER (WHERE t.statut = 'VALIDEE'), 0)::bigint AS montant_valide,
              count(*) FILTER (WHERE t.statut IN ('REJETEE', 'ANNULEE'))::int AS rejetees,
              count(*) FILTER (WHERE t.statut NOT IN ('VALIDEE', 'REJETEE', 'ANNULEE'))::int AS en_attente
       FROM transactions t
       WHERE t.created_at >= date_trunc('day', now()) - ($1::int - 1) * interval '1 day'
         AND ($2::text IS NULL OR t.operateur = $2)
         AND ($3::text IS NULL OR t.bookmaker = $3)
       GROUP BY 1, 2`,
      [days, operateur, bookmaker],
    );
    const [{ today }]: any[] = await this.dataSource.query(`SELECT to_char(now(), 'YYYY-MM-DD') AS today`);

    const byDay = new Map<string, { date: string; depot: DayCounts; retrait: DayCounts }>();
    const start = new Date(`${today}T00:00:00Z`);
    for (let i = 0; i < days; i++) {
      const date = new Date(start.getTime() - i * 86_400_000).toISOString().slice(0, 10);
      byDay.set(date, { date, depot: emptyCounts(), retrait: emptyCounts() });
    }
    for (const r of rows) {
      const day = byDay.get(r.jour);
      if (!day) continue;
      const target = r.type === 'RETRAIT' ? day.retrait : day.depot;
      Object.assign(target, {
        total: Number(r.total),
        montant: Number(r.montant),
        validees: Number(r.validees),
        montantValide: Number(r.montant_valide),
        enAttente: Number(r.en_attente),
        rejetees: Number(r.rejetees),
      });
    }
    const list = [...byDay.values()];
    const sum = (key: 'depot' | 'retrait') =>
      list.reduce((acc, d) => {
        for (const k of Object.keys(acc) as Array<keyof DayCounts>) acc[k] += d[key][k];
        return acc;
      }, emptyCounts());

    return {
      days,
      operateur,
      bookmaker,
      today: list[0],
      periode: { depot: sum('depot'), retrait: sum('retrait') },
      jours: list,
    };
  }
}
