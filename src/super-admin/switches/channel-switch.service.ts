import { Injectable, Logger, OnModuleInit, ServiceUnavailableException } from '@nestjs/common';
import { DataSource } from 'typeorm';

export type ChannelKind = 'OPERATEUR' | 'BOOKMAKER';
export type ChannelFlags = { depot: boolean; retrait: boolean };

const OPEN: ChannelFlags = { depot: true, retrait: true };

/**
 * Super admin switches: deposits and withdrawals can be turned off separately for each Mobile Money
 * operator (key = operateurs.nom, as stored on transactions) and each bookmaker (key = bookmakers.code).
 * No row means open, so a newly added operator or bookmaker works at once.
 */
@Injectable()
export class ChannelSwitchService implements OnModuleInit {
  private readonly logger = new Logger(ChannelSwitchService.name);

  constructor(private readonly dataSource: DataSource) {}

  async onModuleInit() {
    await this.dataSource.query(`
      CREATE TABLE IF NOT EXISTS channel_switches (
        kind varchar(12) NOT NULL,
        code varchar(100) NOT NULL,
        depot boolean NOT NULL DEFAULT true,
        retrait boolean NOT NULL DEFAULT true,
        updated_at timestamp NOT NULL DEFAULT now(),
        updated_by integer REFERENCES users(id) ON DELETE SET NULL,
        PRIMARY KEY (kind, code)
      )`);
  }

  async flags(kind: ChannelKind): Promise<Map<string, ChannelFlags>> {
    const rows: any[] = await this.dataSource.query(
      `SELECT code, depot, retrait FROM channel_switches WHERE kind = $1`,
      [kind],
    );
    return new Map(rows.map((r) => [r.code, { depot: !!r.depot, retrait: !!r.retrait }]));
  }

  async get(kind: ChannelKind, code: string): Promise<ChannelFlags> {
    const rows: any[] = await this.dataSource.query(
      `SELECT depot, retrait FROM channel_switches WHERE kind = $1 AND code = $2`,
      [kind, code],
    );
    return rows[0] ? { depot: !!rows[0].depot, retrait: !!rows[0].retrait } : { ...OPEN };
  }

  async set(kind: ChannelKind, code: string, change: Partial<ChannelFlags>, adminId: number): Promise<ChannelFlags> {
    const next = { ...(await this.get(kind, code)), ...change };
    await this.dataSource.query(
      `INSERT INTO channel_switches (kind, code, depot, retrait, updated_at, updated_by)
       VALUES ($1, $2, $3, $4, now(), $5)
       ON CONFLICT (kind, code) DO UPDATE
         SET depot = EXCLUDED.depot, retrait = EXCLUDED.retrait, updated_at = now(), updated_by = EXCLUDED.updated_by`,
      [kind, code, next.depot, next.retrait, adminId],
    );
    this.logger.log(JSON.stringify({ event: 'channel.switch', kind, code, ...next, adminId }));
    return next;
  }

  /** Refuses a new deposit / withdrawal whose bookmaker or operator is switched off. */
  async assertOpen(type: 'DEPOT' | 'RETRAIT', kind: ChannelKind, code: string, label: string): Promise<void> {
    const flags = await this.get(kind, code);
    const open = type === 'DEPOT' ? flags.depot : flags.retrait;
    if (!open) {
      const what = type === 'DEPOT' ? 'Dépôt' : 'Retrait';
      throw new ServiceUnavailableException(`${what} ${label} momentanément indisponible. Réessayez plus tard.`);
    }
  }
}
