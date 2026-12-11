import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { MoreThanOrEqual, Repository } from 'typeorm';
import { AdminCaptureDevice } from './entities/admin-capture-device.entity';
import { AdminCaptureState } from './entities/admin-capture-state.entity';
import { Transaction, TransactionStatus, TransactionType } from './entities/transaction.entity';
import { PushNotificationService } from '../notifications/push-notification.service';
import { UtilisateurService } from '../utilisateur/utilisateur.service';
import { ParametreService } from '../parametre/parametre.service';
import { PARAMETRE_CODES } from '../parametre/parametre.constants';

/** No signal for this long = the capture phone (Mati-Pay) is considered down. */
const HEARTBEAT_STALE_MS = 5 * 60_000;
/**
 * Deposits stay open this long into an outage: Mati-Pay keeps every SMS and sends it when it is back,
 * and deposits made meanwhile wait 25 h for it (captureReconciliationRequired). Past this, the outage is a
 * real failure and clients see "dépôt indisponible" again.
 */
const OPEN_DURING_OUTAGE_MS = 6 * 3600_000;
/** Admins are warned once an outage lasts this long, then every REMINDER_INTERVAL_MS. */
const REMINDER_AFTER_MS = 10 * 60_000;
const REMINDER_INTERVAL_MS = 15 * 60_000;
const REMINDER_POLL_MS = 60_000;

export type CaptureEventType = 'COUPURE' | 'DEPOTS_FERMES' | 'FORCAGE';

const REASON_LABELS: Record<string, string> = {
  silent: 'Plus aucun signal du téléphone : hors connexion, éteint, appli arrêtée par Android ou session expirée',
  capture_not_configured: 'Le téléphone a signalé que la capture ne marche pas (permission SMS retirée ou capture désactivée)',
  notification_access_required: 'Accès aux notifications retiré sur le téléphone de capture',
  deposits_closed: 'Dépôts fermés à la main par un admin',
  manual_override: 'Ouverture forcée par un admin',
};

const EVENT_LABELS: Record<CaptureEventType, string> = {
  COUPURE: 'Coupure de la capture',
  DEPOTS_FERMES: 'Dépôts fermés à la main',
  FORCAGE: 'Ouverture forcée',
};

@Injectable()
export class AdminCaptureAvailabilityService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(AdminCaptureAvailabilityService.name);
  private pollHandle?: ReturnType<typeof setInterval>;
  private pollRunning = false;

  constructor(
    @InjectRepository(AdminCaptureDevice) private readonly devices: Repository<AdminCaptureDevice>,
    @InjectRepository(AdminCaptureState) private readonly states: Repository<AdminCaptureState>,
    @InjectRepository(Transaction) private readonly transactions: Repository<Transaction>,
    private readonly push: PushNotificationService,
    private readonly users: UtilisateurService,
    private readonly parametres: ParametreService,
  ) {}

  async depositsClosed(): Promise<boolean> {
    return Number(await this.parametres.getValue(PARAMETRE_CODES.DEPOTS_FERMES)) === 1;
  }

  async setDepositsClosed(closed: boolean, adminId?: number) {
    const result = await this.parametres.update(PARAMETRE_CODES.DEPOTS_FERMES, { valeur: closed ? 1 : 0 });
    await this.toggleEvent('DEPOTS_FERMES', closed, { reason: 'deposits_closed', adminId });
    return result;
  }

  async withdrawalsClosed(): Promise<boolean> {
    return Number(await this.parametres.getValue(PARAMETRE_CODES.RETRAITS_FERMES)) === 1;
  }

  setWithdrawalsClosed(closed: boolean) {
    return this.parametres.update(PARAMETRE_CODES.RETRAITS_FERMES, { valeur: closed ? 1 : 0 });
  }

  async onModuleInit() {
    await this.ensureEventsTable();
    this.pollHandle = setInterval(() => {
      if (this.pollRunning) return;
      this.pollRunning = true;
      void this.getStatus()
        .then((status) => status.deviceAvailable ? undefined : this.sendOutageReminderIfDue())
        .catch((error) => this.logger.error('Échec du contrôle de disponibilité de la capture', error))
        .finally(() => { this.pollRunning = false; });
    }, REMINDER_POLL_MS);
    this.pollHandle.unref?.();
    void this.getStatus().catch((error) => this.logger.error('Initialisation de l’état de capture impossible', error));
  }

  onModuleDestroy() {
    if (this.pollHandle) clearInterval(this.pollHandle);
  }

  async heartbeat(adminId: number, deviceId: string, ready: boolean, reason?: string) {
    const device = await this.devices.findOne({ where: { adminId, deviceId } });
    if (device) {
      const heartbeatWasStale = Date.now() - device.lastHeartbeatAt.getTime() > HEARTBEAT_STALE_MS;
      device.lastHeartbeatAt = new Date();
      device.consecutiveHealthySignals = ready
        ? heartbeatWasStale ? 1 : Math.min(device.consecutiveHealthySignals + 1, 2)
        : 0;
      device.failureReason = ready ? null : (reason ?? 'capture_not_configured');
      await this.devices.save(device);
    } else {
      await this.devices.save(this.devices.create({
        adminId,
        deviceId,
        lastHeartbeatAt: new Date(),
        consecutiveHealthySignals: ready ? 1 : 0,
        failureReason: ready ? null : (reason ?? 'capture_not_configured'),
      }));
    }
    return this.getStatus();
  }

  async setManualOverride(enabled: boolean, adminId?: number) {
    const state = await this.getState();
    state.manualOverride = enabled;
    await this.states.save(state);
    await this.toggleEvent('FORCAGE', enabled, { reason: 'manual_override', adminId });
    return this.getStatus();
  }

  async getStatus() {
    const state = await this.getState();
    const now = Date.now();
    // One good signal is enough: a phone coming back reopens at once.
    const recentDevices = await this.devices.find({
      where: { consecutiveHealthySignals: MoreThanOrEqual(1) },
      order: { lastHeartbeatAt: 'DESC' },
    });
    const activeDevice = recentDevices.find((device) => now - device.lastHeartbeatAt.getTime() <= HEARTBEAT_STALE_MS);
    const deviceAvailable = !!activeDevice;
    const lastDevice = (await this.devices.find({ order: { lastHeartbeatAt: 'DESC' }, take: 1 }))[0];
    const failureReason = activeDevice ? null : lastDevice?.failureReason ?? 'silent';
    let stateChanged = false;

    if (!deviceAvailable && !state.outageStartedAt) {
      state.outageStartedAt = new Date(now);
      state.lastReminderAt = null;
      stateChanged = true;
      await this.transactions.createQueryBuilder()
        .update(Transaction)
        .set({ captureReconciliationRequired: true })
        .where('type = :type', { type: TransactionType.DEPOT })
        .andWhere('statut IN (:...statuses)', {
          statuses: [TransactionStatus.EN_ATTENTE_AUTO, TransactionStatus.EN_VERIFICATION, TransactionStatus.EN_ATTENTE_PREUVE],
        })
        .andWhere('"referencePaiement" IS NULL')
        .execute();
      await this.openEvent('COUPURE', {
        reason: failureReason ?? 'silent',
        deviceId: lastDevice?.deviceId ?? null,
        adminId: lastDevice?.adminId ?? null,
        lastSignalAt: lastDevice?.lastHeartbeatAt ?? null,
      });
    } else if (deviceAvailable && state.outageStartedAt) {
      state.pausedExpirationMs = String(Number(state.pausedExpirationMs || 0) + Math.max(0, now - state.outageStartedAt.getTime()));
      state.outageStartedAt = null;
      state.lastReminderAt = null;
      stateChanged = true;
      await this.closeEvent('COUPURE', activeDevice?.deviceId ?? null);
    }
    if (state.lastReportedAvailable !== deviceAvailable) {
      state.lastReportedAvailable = deviceAvailable;
      stateChanged = true;
    }
    if (stateChanged) await this.states.save(state);

    const outageMs = state.outageStartedAt ? Math.max(0, now - state.outageStartedAt.getTime()) : 0;
    const toleratedOutage = !deviceAvailable && outageMs < OPEN_DURING_OUTAGE_MS;
    const effectiveAvailable = deviceAvailable || state.manualOverride || toleratedOutage;
    // The admin switch wins over everything: clients see deposits unavailable.
    const depositsClosed = await this.depositsClosed();
    return {
      available: effectiveAvailable && !depositsClosed,
      depositsClosed,
      deviceAvailable,
      manualOverride: state.manualOverride,
      toleratedOutage,
      outageStartedAt: state.outageStartedAt ?? null,
      reason: depositsClosed ? 'deposits_closed' : state.manualOverride && !deviceAvailable ? 'manual_override' : failureReason,
      lastHeartbeatAt: activeDevice?.lastHeartbeatAt ?? lastDevice?.lastHeartbeatAt ?? null,
      consecutiveHealthySignalsRequired: 1,
      heartbeatIntervalSeconds: 60,
      staleAfterSeconds: HEARTBEAT_STALE_MS / 1000,
      openDuringOutageMinutes: OPEN_DURING_OUTAGE_MS / 60_000,
      reminderIntervalMinutes: REMINDER_INTERVAL_MS / 60_000,
    };
  }

  async getPausedExpirationMs() {
    const state = await this.getState();
    return Number(state.pausedExpirationMs || 0)
      + (state.outageStartedAt ? Math.max(0, Date.now() - state.outageStartedAt.getTime()) : 0);
  }

  /** Latest events first, with their duration and the deposits created meanwhile. */
  async listEvents(limit = 50) {
    const rows: any[] = await this.states.manager.query(
      `SELECT e.id, e.type, e.started_at, e.ended_at, e.reason, e.device_id, e.end_device_id, e.last_signal_at,
              EXTRACT(EPOCH FROM (COALESCE(e.ended_at, now()) - e.started_at))::int AS seconds,
              (SELECT COUNT(*) FROM transactions t
                WHERE t.type = 'DEPOT' AND t.created_at >= e.started_at AND t.created_at < COALESCE(e.ended_at, now()))::int AS deposits,
              NULLIF(btrim(COALESCE(u.prenom, '') || ' ' || COALESCE(u.nom, '')), '') AS admin_name
       FROM capture_events e LEFT JOIN users u ON u.id = e.admin_id
       ORDER BY e.started_at DESC
       LIMIT $1`,
      [Math.min(Math.max(limit, 1), 200)],
    );
    return rows.map((r) => ({
      id: Number(r.id),
      type: r.type as CaptureEventType,
      label: EVENT_LABELS[r.type as CaptureEventType] ?? r.type,
      startedAt: r.started_at,
      endedAt: r.ended_at ?? null,
      ongoing: !r.ended_at,
      durationSeconds: Number(r.seconds),
      reason: r.reason ?? null,
      reasonLabel: REASON_LABELS[r.reason] ?? r.reason ?? null,
      deviceId: r.device_id ?? null,
      endDeviceId: r.end_device_id ?? null,
      lastSignalAt: r.last_signal_at ?? null,
      depositsDuring: Number(r.deposits),
      adminName: r.admin_name ?? null,
    }));
  }

  private async getState() {
    const existing = await this.states.findOne({ where: { id: 1 } });
    if (existing) return existing;
    await this.states.createQueryBuilder()
      .insert()
      .values({ id: 1 })
      .orIgnore()
      .execute();
    return this.states.findOneOrFail({ where: { id: 1 } });
  }

  private async sendOutageReminderIfDue() {
    const state = await this.getState();
    if (!state.outageStartedAt) return;
    const now = Date.now();
    const outageMs = now - state.outageStartedAt.getTime();
    if (outageMs < REMINDER_AFTER_MS) return;
    if (state.lastReminderAt && now - state.lastReminderAt.getTime() < REMINDER_INTERVAL_MS) return;
    const minutes = Math.round(outageMs / 60_000);
    const tokens = await this.users.getAdminPushTokens();
    if (tokens.length) {
      await this.push.sendToTokens(
        tokens,
        'Mati-Pay ne répond plus',
        `Aucun signal du téléphone de capture depuis ${minutes} min. Les dépôts restent ouverts mais ne seront crédités qu’à son retour : ouvrez Mati-Pay sur ce téléphone.`,
        { type: 'ADMIN_CAPTURE_UNAVAILABLE' },
      );
    }
    state.lastReminderAt = new Date(now);
    await this.states.save(state);
  }

  // ───────── Journal (capture_events) ─────────

  /** Created here because production runs without synchronize. */
  private async ensureEventsTable() {
    try {
      await this.states.manager.query(`
        CREATE TABLE IF NOT EXISTS capture_events (
          id serial PRIMARY KEY,
          type varchar(20) NOT NULL,
          started_at timestamp NOT NULL DEFAULT now(),
          ended_at timestamp,
          reason varchar(80),
          device_id varchar(160),
          end_device_id varchar(160),
          last_signal_at timestamp,
          admin_id integer REFERENCES users(id) ON DELETE SET NULL
        )`);
      await this.states.manager.query(`CREATE INDEX IF NOT EXISTS idx_capture_events_started ON capture_events (started_at DESC)`);
    } catch (error) {
      this.logger.error(`capture_events setup failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  /** Opens an event unless one of this type is already open (several status checks can race). */
  private async openEvent(
    type: CaptureEventType,
    data: { reason?: string | null; deviceId?: string | null; adminId?: number | null; lastSignalAt?: Date | null },
  ) {
    try {
      await this.states.manager.query(
        `INSERT INTO capture_events (type, reason, device_id, admin_id, last_signal_at)
         SELECT $1, $2, $3, $4, $5
         WHERE NOT EXISTS (SELECT 1 FROM capture_events WHERE type = $1 AND ended_at IS NULL)`,
        [type, data.reason ?? null, data.deviceId ?? null, data.adminId ?? null, data.lastSignalAt ?? null],
      );
    } catch (error) {
      this.logger.warn(`capture_events open failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  private async closeEvent(type: CaptureEventType, endDeviceId: string | null = null) {
    try {
      await this.states.manager.query(
        `UPDATE capture_events SET ended_at = now(), end_device_id = COALESCE($2, end_device_id)
         WHERE type = $1 AND ended_at IS NULL`,
        [type, endDeviceId],
      );
    } catch (error) {
      this.logger.warn(`capture_events close failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  private toggleEvent(type: CaptureEventType, on: boolean, data: { reason: string; adminId?: number }) {
    return on ? this.openEvent(type, { reason: data.reason, adminId: data.adminId ?? null }) : this.closeEvent(type);
  }
}
