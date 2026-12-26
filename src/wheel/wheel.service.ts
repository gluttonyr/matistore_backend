import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { randomInt } from 'crypto';
import { DataSource, EntityManager, Repository } from 'typeorm';
import { DiscussionService } from '../discussion/discussion.service';
import { ReferralService } from '../referral/referral.service';
import { User } from '../utilisateur/entities/user.entity';
import { UserRole } from '../utilisateur/enums/user-role.enum';
import { WheelSettings, WheelSpin, WheelTier } from './entities/wheel.entities';
import { DEFAULT_WHEEL_SETTINGS, MAX_LOSSES_IN_ROW, WHEEL_PRIZES, drawPrize, validateWheelSettings, wheelAverages, wheelDay } from './wheel.rules';

const DAY_MS = 86_400_000;
/** Any fixed number: spins are drawn one at a time, so the daily budget and the one-spin rules hold. */
const SPIN_LOCK = 20270101;
// A deposit's moment: when it was validated (older rows may lack it).
const DEPOSIT_AT = 'COALESCE(t."dateValidation", t.updated_at)';

/** Why the client can or cannot spin now. */
export type WheelReason = 'READY' | 'PLAYED' | 'NO_DEPOSIT' | 'BUDGET' | 'SHARED';
type Deposit = { id: string; montant: number; bookmaker: string; account: string | null };

/**
 * One spin per person and per day: refuses an account that shares a Mobile Money number, a bookmaker
 * account or a phone with another account that has already played today.
 */
const SHARED_SQL = `
  WITH mine AS (
    SELECT DISTINCT right(regexp_replace(t."numeroTelephone", '[^0-9]', '', 'g'), 8) AS tel,
           t.bookmaker, NULLIF(btrim(t."compteDestinataire"), '') AS account
    FROM transactions t WHERE t.user_id = $1 AND t.statut = 'VALIDEE'
  ), players AS (
    SELECT user_id FROM wheel_spins WHERE day = $2 AND user_id <> $1
  )
  SELECT 1 FROM transactions t JOIN players p ON p.user_id = t.user_id
  JOIN mine m ON (length(m.tel) = 8 AND m.tel = right(regexp_replace(t."numeroTelephone", '[^0-9]', '', 'g'), 8))
              OR (m.account = btrim(t."compteDestinataire") AND m.bookmaker = t.bookmaker)
  WHERE t.statut = 'VALIDEE'
  UNION ALL
  SELECT 1 FROM push_device_owners a JOIN push_device_owners b ON b.token = a.token
  JOIN players p ON p.user_id = b.user_id
  WHERE a.user_id = $1
  LIMIT 1`;

@Injectable()
export class WheelService {
  constructor(
    @InjectRepository(WheelSettings) private readonly settingsRepo: Repository<WheelSettings>,
    @InjectRepository(WheelSpin) private readonly spins: Repository<WheelSpin>,
    private readonly dataSource: DataSource,
    private readonly referral: ReferralService,
    private readonly discussions: DiscussionService,
  ) {}

  async getSettings(): Promise<WheelSettings> {
    const existing = await this.settingsRepo.findOne({ where: { id: 1 } });
    if (existing) return existing;
    return this.settingsRepo.save(this.settingsRepo.create({ id: 1, ...DEFAULT_WHEEL_SETTINGS }));
  }

  // ───────────────────────── Client ─────────────────────────

  /** Everything that decides whether, and on which wheel, this client can spin now. */
  private async situation(m: EntityManager, settings: WheelSettings, userId: number, now: Date) {
    const day = wheelDay(now);
    const last = await m.find(WheelSpin, { where: { userId }, order: { id: 'DESC' }, take: MAX_LOSSES_IN_ROW });
    const today = last.find((s) => s.day === day) ?? null;
    let lossesInRow = 0;
    while (lossesInRow < last.length && last[lossesInRow].amount === 0) lossesInRow++;

    const [{ total }]: any[] = await m.query(
      `SELECT COALESCE(SUM(t.montant), 0)::bigint AS total FROM transactions t
       WHERE t.user_id = $1 AND t.type = 'DEPOT' AND t.statut = 'VALIDEE' AND ${DEPOSIT_AT} >= $2::timestamp`,
      [userId, new Date(now.getTime() - settings.vipPeriodDays * DAY_MS)],
    );
    const deposited = Number(total);
    const isVip = settings.vipActive && deposited >= settings.vipThreshold;

    // A deposit gives a spin for 24 hours, and only if it came after the last spin.
    const since = Math.max(now.getTime() - DAY_MS, last[0]?.playedAt.getTime() ?? 0);
    const [deposit]: Deposit[] = await m.query(
      `SELECT t."trackingId" AS id, t.montant, t.bookmaker, t."compteDestinataire" AS account FROM transactions t
       WHERE t.user_id = $1 AND t.type = 'DEPOT' AND t.statut = 'VALIDEE' AND t.montant >= $2 AND ${DEPOSIT_AT} > $3::timestamp
       ORDER BY t.montant DESC, ${DEPOSIT_AT} DESC LIMIT 1`,
      [userId, settings.minDeposit, new Date(since)],
    );
    // A VIP whose deposit is too small for the VIP wheel still plays the ordinary one.
    const tier: WheelTier = isVip && (!deposit || deposit.montant >= settings.vipMinDeposit) ? 'VIP' : 'NORMAL';

    let reason: WheelReason = 'READY';
    if (today) reason = 'PLAYED';
    else if (!deposit) reason = 'NO_DEPOSIT';
    else if ((await this.wonOn(m, day)) >= settings.dailyBudget) reason = 'BUDGET';
    else if ((await m.query(SHARED_SQL, [userId, day])).length) reason = 'SHARED';
    return { day, today, lossesInRow, deposited, isVip, deposit, tier, reason };
  }

  private async wonOn(m: EntityManager, day: string): Promise<number> {
    return Number((await m.sum(WheelSpin, 'amount', { day })) ?? 0);
  }

  async getMe(userId: number, now = new Date()) {
    const settings = await this.getSettings();
    if (!settings.active) return { active: false };
    const s = await this.situation(this.dataSource.manager, settings, userId, now);
    return {
      active: true,
      reason: s.reason,
      tier: s.today?.tier ?? s.tier,
      today: s.today && { tier: s.today.tier, amount: s.today.amount },
      isVip: s.isVip,
      vipActive: settings.vipActive,
      deposited: s.deposited,
      vipThreshold: settings.vipThreshold,
      vipPeriodDays: settings.vipPeriodDays,
      minDeposit: settings.minDeposit,
      vipMinDeposit: settings.vipMinDeposit,
      maxLosses: MAX_LOSSES_IN_ROW,
      wheels: {
        NORMAL: WHEEL_PRIZES.NORMAL.map((p) => ({ amount: p.amount, chance: p.perMille / 10 })),
        VIP: WHEEL_PRIZES.VIP.map((p) => ({ amount: p.amount, chance: p.perMille / 10 })),
      },
    };
  }

  /** Draws and stores the result of the day. Called again the same day, it gives the same result back. */
  async spin(userId: number, now = new Date()): Promise<{ tier: WheelTier; amount: number; replay: boolean }> {
    const settings = await this.getSettings();
    const result = await this.dataSource.transaction(async (m) => {
      await m.query('SELECT pg_advisory_xact_lock($1)', [SPIN_LOCK]);
      const s = await this.situation(m, settings, userId, now);
      if (s.today) return { tier: s.today.tier, amount: s.today.amount, replay: true };
      if (!settings.active) throw new BadRequestException('La roue est fermée pour le moment.');
      const user = await m.findOne(User, { where: { id: userId }, select: { id: true, role: true, active: true } });
      if (!user?.active || user.role !== UserRole.USER) throw new ForbiddenException('La roue est réservée aux clients.');
      if (s.reason === 'BUDGET') throw new BadRequestException('Tous les gains du jour ont été distribués. Revenez demain !');
      if (s.reason === 'SHARED') throw new BadRequestException('Un autre compte utilisant le même numéro ou le même téléphone a déjà joué aujourd’hui.');
      if (!s.deposit) throw new BadRequestException(`Faites un dépôt d’au moins ${settings.minDeposit.toLocaleString('fr-FR')} F pour tourner la roue.`);
      const amount = drawPrize(s.tier, s.lossesInRow, (max) => randomInt(max));
      await m.insert(WheelSpin, {
        userId, day: s.day, tier: s.tier, amount, playedAt: now,
        depositId: s.deposit.id, bookmaker: s.deposit.bookmaker, account: s.deposit.account,
      });
      return { tier: s.tier, amount, replay: false };
    });
    if (result.amount > 0 && !result.replay) {
      const won = `${result.amount.toLocaleString('fr-FR')} F`;
      void this.referral.notifyUser(userId, 'Vous avez gagné à la roue 🎉',
        `Félicitations ! Vous avez gagné ${won} à la roue MatiStore. Votre gain sera bientôt versé sur votre compte de jeu.`);
    }
    return result;
  }

  // ───────────────────────── Admin ─────────────────────────

  async getAdminOverview(now = new Date()) {
    const settings = await this.getSettings();
    const [today]: any[] = await this.dataSource.query(
      `SELECT COUNT(*)::int AS spins, COUNT(*) FILTER (WHERE amount > 0)::int AS wins, COALESCE(SUM(amount), 0)::int AS amount
       FROM wheel_spins WHERE day = $1`, [wheelDay(now)]);
    const [toPay]: any[] = await this.dataSource.query(
      `SELECT COUNT(*)::int AS count, COALESCE(SUM(amount), 0)::int AS amount FROM wheel_spins WHERE amount > 0 AND rewarded = false`);
    return { settings, today, toPay, averages: { NORMAL: wheelAverages('NORMAL'), VIP: wheelAverages('VIP') } };
  }

  async updateSettings(input: any) {
    const current = await this.getSettings();
    await this.settingsRepo.update({ id: 1 }, validateWheelSettings(input, current));
    return this.getAdminOverview();
  }

  /** Prizes still to pay first, then the latest paid ones. */
  async listWins(limit = 50) {
    const rows = await this.spins.createQueryBuilder('s').innerJoinAndSelect('s.user', 'u')
      .where('s.amount > 0').orderBy('s.rewarded', 'ASC').addOrderBy('s.id', 'DESC')
      .take(Math.min(Math.max(limit, 1), 200)).getMany();
    return Promise.all(rows.map(async (s) => ({
      id: s.id,
      name: `${s.user.prenom} ${s.user.nom}`.trim(),
      image: s.user.image ?? null,
      discussionId: await this.discussions.getDepotRetraitDiscussion(s.userId).then((d) => d.trackingId).catch(() => null),
      tier: s.tier,
      amount: s.amount,
      bookmaker: s.bookmaker,
      account: s.account ?? null,
      playedAt: s.playedAt,
      rewarded: s.rewarded,
    })));
  }

  async setRewarded(id: number, rewarded: boolean, adminId: number) {
    const spin = await this.spins.findOne({ where: { id } });
    if (!spin || spin.amount === 0) throw new NotFoundException('Gain introuvable');
    // Only the call that really changes the state notifies the client, even with two admins at once.
    const changed = await this.spins.update({ id, rewarded: !rewarded },
      { rewarded, rewardedAt: rewarded ? new Date() : null, rewardedById: rewarded ? adminId : null });
    if (rewarded && changed.affected) {
      void this.referral.notifyUser(spin.userId, 'Gain versé 🎁',
        `Votre gain de ${spin.amount.toLocaleString('fr-FR')} F à la roue MatiStore vous a été versé. Merci et à demain !`, adminId);
    }
    return { id, rewarded };
  }
}
