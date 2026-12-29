import { BadRequestException, ForbiddenException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { randomInt } from 'crypto';
import { DataSource, EntityManager, In, IsNull, LessThan, MoreThan, Repository } from 'typeorm';
import { BookmakerService } from '../bookmaker/bookmaker.service';
import { DiscussionService } from '../discussion/discussion.service';
import { ReferralService } from '../referral/referral.service';
import { ServculService } from '../servcul/servcul.service';
import { User } from '../utilisateur/entities/user.entity';
import { UserRole } from '../utilisateur/enums/user-role.enum';
import { WheelPrizeClaim, WheelPrivilegedUser, WheelSettings, WheelSpin, WheelTier } from './entities/wheel.entities';
import { DEFAULT_WHEEL_SETTINGS, MAX_LOSSES_IN_ROW, WHEEL_PRIZES, chanceFactor, drawPrize, prizeCap, prizeChances, validateWheelSettings, wheelAverages, wheelDay, winChance } from './wheel.rules';

const DAY_MS = 86_400_000;
/** Any fixed number: spins are drawn one at a time, so the daily budget and the one-spin rules hold. */
const SPIN_LOCK = 20270101;
const PRIVILEGED_SPINS_PER_DAY = 2;
/** Past days used to guess how many clients will still play today. */
const FORECAST_DAYS = 7;
/** Keeps the first deposits of the morning from being read as an exceptional day. */
const FORECAST_CAUTION = 10;
const CHANCE_STEPS = 1_000_000;
/** A claim still in progress after this time was interrupted: an admin has to check it. */
const CLAIM_STUCK_MS = 5 * 60_000;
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
  private readonly logger = new Logger(WheelService.name);

  constructor(
    @InjectRepository(WheelSettings) private readonly settingsRepo: Repository<WheelSettings>,
    @InjectRepository(WheelSpin) private readonly spins: Repository<WheelSpin>,
    @InjectRepository(WheelPrivilegedUser) private readonly privilegedUsers: Repository<WheelPrivilegedUser>,
    @InjectRepository(WheelPrizeClaim) private readonly claims: Repository<WheelPrizeClaim>,
    private readonly dataSource: DataSource,
    private readonly referral: ReferralService,
    private readonly discussions: DiscussionService,
    private readonly bookmakers: BookmakerService,
    private readonly servcul: ServculService,
  ) {}

  async getSettings(): Promise<WheelSettings> {
    const existing = await this.settingsRepo.findOne({ where: { id: 1 } });
    if (existing) {
      // Wheel switched on before the start was recorded.
      if (existing.active && !existing.activeSince) {
        existing.activeSince = new Date();
        await this.settingsRepo.update({ id: 1 }, { activeSince: existing.activeSince });
      }
      return existing;
    }
    return this.settingsRepo.save(this.settingsRepo.create({ id: 1, ...DEFAULT_WHEEL_SETTINGS }));
  }

  // ───────────────────────── Client ─────────────────────────

  /** Everything that decides whether, and on which wheel, this client can spin now. */
  private async situation(m: EntityManager, settings: WheelSettings, userId: number, now: Date) {
    const day = wheelDay(now);
    const last = await m.find(WheelSpin, { where: { userId }, order: { id: 'DESC' }, take: MAX_LOSSES_IN_ROW });
    const todaySpins = await m.find(WheelSpin, { where: { userId, day }, order: { spinNumber: 'ASC' } });
    const privilege = await m.findOne(WheelPrivilegedUser, { where: { userId } });
    const today = todaySpins[todaySpins.length - 1] ?? null;
    const isPrivileged = !!privilege;
    let lossesInRow = 0;
    while (lossesInRow < last.length && last[lossesInRow].amount === 0) lossesInRow++;

    // One VIP spin each time the threshold is reached: deposits count again from zero after it.
    const lastVip = await m.findOne(WheelSpin, { where: { userId, tier: 'VIP' }, order: { id: 'DESC' } });
    const vipSince = new Date(Math.max((settings.activeSince ?? now).getTime(), lastVip?.playedAt.getTime() ?? 0));
    const [{ total }]: any[] = await m.query(
      `SELECT COALESCE(SUM(t.montant), 0)::bigint AS total FROM transactions t
       WHERE t.user_id = $1 AND t.type = 'DEPOT' AND t.statut = 'VALIDEE' AND ${DEPOSIT_AT} > $2::timestamp`,
      [userId, vipSince],
    );
    const deposited = Number(total);
    const cap = prizeCap(settings.dailyBudget, await this.wonOn(m, day));
    // Not enough left for a VIP prize: the ordinary wheel is played and the VIP spin is kept for another day.
    const vipActive = settings.vipActive && cap >= WHEEL_PRIZES.VIP[0].amount;
    const isVip = vipActive && deposited >= settings.vipThreshold;

    // A deposit gives a spin for 24 hours, and only if it came after the last spin.
    const since = Math.max(now.getTime() - DAY_MS, last[0]?.playedAt.getTime() ?? 0);
    const [deposit]: Deposit[] = await m.query(
      `SELECT t."trackingId" AS id, t.montant, t.bookmaker, t."compteDestinataire" AS account FROM transactions t
       WHERE t.user_id = $1 AND t.type = 'DEPOT' AND t.statut = 'VALIDEE' AND ${DEPOSIT_AT} > $2::timestamp
       ORDER BY t.montant DESC, ${DEPOSIT_AT} DESC LIMIT 1`,
      [userId, new Date(since)],
    );
    const tier: WheelTier = isVip ? 'VIP' : 'NORMAL';
    const maxSpins = isPrivileged ? PRIVILEGED_SPINS_PER_DAY : 1;

    let reason: WheelReason = 'READY';
    if (todaySpins.length >= maxSpins) reason = 'PLAYED';
    else if (!isPrivileged && cap < WHEEL_PRIZES.NORMAL[0].amount) reason = 'BUDGET';
    else if (!isPrivileged && !deposit) reason = 'NO_DEPOSIT';
    else if ((await m.query(SHARED_SQL, [userId, day])).length) reason = 'SHARED';
    return {
      day, today, todaySpins, lossesInRow, deposited, isVip, vipActive, cap, deposit, tier, reason,
      isPrivileged, spinsRemaining: Math.max(0, maxSpins - todaySpins.length),
    };
  }

  private async wonOn(m: EntityManager, day: string): Promise<number> {
    return Number((await m.sum(WheelSpin, 'amount', { day })) ?? 0);
  }

  /** Clients expected in a day (first deposit of the day), seen over the last days, and those still to come today. */
  private async forecast(m: EntityManager, settings: WheelSettings, now: Date) {
    const [f]: any[] = await m.query(
      `WITH clients AS (
         SELECT ${DEPOSIT_AT}::date AS d, t.user_id, MIN(${DEPOSIT_AT}::time) AS first, SUM(t.montant) AS total
         FROM transactions t
         WHERE t.type = 'DEPOT' AND t.statut = 'VALIDEE' AND ${DEPOSIT_AT} >= $1::timestamp::date - $2::int
           AND ${DEPOSIT_AT} <= $1::timestamp
         GROUP BY 1, 2
       ), past AS (SELECT * FROM clients WHERE d < $1::timestamp::date)
       SELECT (SELECT COUNT(DISTINCT d) FROM past)::int AS days,
         (SELECT COUNT(*) FROM past)::int AS players,
         (SELECT COALESCE(SUM(LEAST(total::numeric / $3, 1)), 0) FROM past)::float AS vips,
         (SELECT COUNT(*) FROM past WHERE first > $1::timestamp::time)::int AS later,
         (SELECT COUNT(*) FROM clients WHERE d = $1::timestamp::date)::int AS today,
         EXTRACT(EPOCH FROM $1::timestamp::time)::float / 86400 AS elapsed`,
      [now, FORECAST_DAYS, settings.vipThreshold],
    );
    const days = Math.max(1, f.days);
    // A day busier (or quieter) than usual is expected to stay so; without any history, today's own pace is followed.
    const usualSoFar = (f.players - f.later) / days;
    const later = f.days
      ? (f.later / days) * Math.min(5, Math.max(0.5, (f.today + FORECAST_CAUTION) / (usualSoFar + FORECAST_CAUTION)))
      : (f.today * (1 - f.elapsed)) / Math.max(0.05, f.elapsed);
    const vipShare = settings.vipActive && f.players ? f.vips / f.players : 0;
    return { perDay: f.players / days, later, vipShare };
  }

  /** How much of the usual odds the daily amount allows now, the same for every client. */
  private async factorNow(m: EntityManager, settings: WheelSettings, now: Date): Promise<number> {
    const day = wheelDay(now);
    const won = await this.wonOn(m, day);
    const expected = await this.forecast(m, settings, now);
    // Clients whose deposit already gives them a spin, on either wheel.
    const [ready]: any[] = await m.query(
      `WITH last AS (
         SELECT user_id, MAX(played_at) AS any_spin, MAX(played_at) FILTER (WHERE tier = 'VIP') AS vip_spin, BOOL_OR(day = $2) AS played
         FROM wheel_spins GROUP BY 1
       ), clients AS (
         SELECT t.user_id,
           BOOL_OR(${DEPOSIT_AT} > GREATEST($1::timestamp - interval '1 day', l.any_spin)) AS ready,
           SUM(t.montant) FILTER (WHERE ${DEPOSIT_AT} > GREATEST($3::timestamp, l.vip_spin)) AS total
         FROM transactions t LEFT JOIN last l ON l.user_id = t.user_id
         WHERE t.type = 'DEPOT' AND t.statut = 'VALIDEE' AND l.played IS NOT TRUE
           AND ${DEPOSIT_AT} > LEAST($1::timestamp - interval '1 day', $3::timestamp)
         GROUP BY 1
       )
       SELECT COUNT(*)::int AS players, COUNT(*) FILTER (WHERE c.total >= $4)::int AS vips
       FROM clients c JOIN users u ON u.id = c.user_id AND u.role = 'USER' AND u.active
       WHERE c.ready AND NOT EXISTS (SELECT 1 FROM wheel_privileged_users p WHERE p.user_id = c.user_id)`,
      [now, day, settings.activeSince ?? now, settings.vipThreshold],
    );
    const [{ gifts }]: any[] = await m.query(
      `SELECT COALESCE(SUM(GREATEST(0, $2::int - (SELECT COUNT(*) FROM wheel_spins s WHERE s.user_id = p.user_id AND s.day = $1))), 0)::int AS gifts
       FROM wheel_privileged_users p JOIN users u ON u.id = p.user_id WHERE u.active`,
      [day, PRIVILEGED_SPINS_PER_DAY],
    );
    const left = settings.dailyBudget - won;
    // Sure prizes still to come are set aside, but never more than half of what is left.
    const shared = left - Math.min(left / 2, gifts * WHEEL_PRIZES.NORMAL[0].amount);
    const vips = settings.vipActive ? ready.vips + expected.later * expected.vipShare : 0;
    return chanceFactor(shared, { VIP: vips, NORMAL: Math.max(0, ready.players + expected.later - vips) });
  }

  private async claimInfo(userId: number) {
    const [sum]: any[] = await this.dataSource.query(
      `SELECT COALESCE(SUM(amount), 0)::int AS amount
       FROM wheel_spins
       WHERE user_id = $1 AND amount > 0
         AND rewarded = false AND claim_id IS NULL`,
      [userId],
    );
    const claim = await this.claims.findOne({
      where: { userId, status: In(['PROCESSING', 'REVIEW']) },
      order: { id: 'DESC' },
    });
    return {
      claimableAmount: Number(sum?.amount ?? 0),
      claimStatus: claim?.status ?? null,
      claimPending: claim?.amount ?? 0,
    };
  }

  async getMe(userId: number, now = new Date()) {
    const settings = await this.getSettings();
    const claimInfo = await this.claimInfo(userId);
    if (!settings.active) return { active: false, ...claimInfo };
    const s = await this.situation(this.dataSource.manager, settings, userId, now);
    // Odds of an ordinary spin at this moment: they follow the daily amount and the number of players.
    const factor = await this.factorNow(this.dataSource.manager, settings, now);
    const odds = (tier: WheelTier) => prizeChances(tier, winChance(tier, 0, factor));
    return {
      active: true,
      reason: s.reason,
      tier: s.tier,
      today: s.today && { tier: s.today.tier, amount: s.today.amount },
      spinsRemaining: s.spinsRemaining,
      ...claimInfo,
      isVip: s.isVip,
      vipActive: s.vipActive,
      deposited: s.deposited,
      vipThreshold: settings.vipThreshold,
      maxLosses: MAX_LOSSES_IN_ROW,
      /** Percent, after `maxLosses` spins without a prize. */
      chanceAfterLosses: winChance(s.tier, MAX_LOSSES_IN_ROW, factor) * 100,
      wheels: { NORMAL: odds('NORMAL'), VIP: odds('VIP') },
    };
  }

  /** Draws and stores the result of the day. Called again the same day, it gives the same result back. */
  async spin(userId: number, now = new Date()): Promise<{
    tier: WheelTier;
    amount: number;
    replay: boolean;
    canClaim: boolean;
    claimableAmount: number;
    spinsRemaining: number;
  }> {
    const settings = await this.getSettings();
    const result = await this.dataSource.transaction(async (m) => {
      await m.query('SELECT pg_advisory_xact_lock($1)', [SPIN_LOCK]);
      const s = await this.situation(m, settings, userId, now);
      const maxSpins = s.isPrivileged ? PRIVILEGED_SPINS_PER_DAY : 1;
      if (s.todaySpins.length >= maxSpins && s.today) {
        return { tier: s.today.tier, amount: s.today.amount, replay: true };
      }
      if (!settings.active) throw new BadRequestException('La roue est fermée pour le moment.');
      const user = await m.findOne(User, { where: { id: userId }, select: { id: true, role: true, active: true } });
      if (!user?.active || user.role !== UserRole.USER) throw new ForbiddenException('La roue est réservée aux clients.');
      if (s.reason === 'BUDGET') throw new BadRequestException('Tous les gains du jour ont été distribués. Revenez demain !');
      if (s.reason === 'SHARED') throw new BadRequestException('Un autre compte utilisant le même numéro ou le même téléphone a déjà joué aujourd’hui.');
      if (!s.isPrivileged && !s.deposit) {
        throw new BadRequestException('Faites un dépôt pour tourner la roue.');
      }
      const factor = await this.factorNow(m, settings, now);
      const draw = (max: number) => randomInt(max);
      const happens = (chance: number) => randomInt(CHANCE_STEPS) < chance * CHANCE_STEPS;
      let amount = 0;
      if (s.isPrivileged) {
        // Never loses, even past the daily amount: the smaller what is left, the closer to the smallest prize.
        amount = happens(factor) ? drawPrize(s.tier, s.cap, draw) : WHEEL_PRIZES[s.tier][0].amount;
      } else if (happens(winChance(s.tier, s.lossesInRow, factor))) {
        amount = drawPrize(s.tier, s.cap, draw);
      }
      await m.insert(WheelSpin, {
        userId,
        day: s.day,
        spinNumber: s.todaySpins.length + 1,
        tier: s.tier,
        amount,
        isPrivileged: s.isPrivileged,
        playedAt: now,
        depositId: s.isPrivileged ? null : s.deposit!.id,
        bookmaker: s.isPrivileged ? null : s.deposit!.bookmaker,
        account: s.isPrivileged ? null : s.deposit!.account,
      });
      return { tier: s.tier, amount, replay: false };
    });
    if (result.amount > 0 && !result.replay) {
      const won = `${result.amount.toLocaleString('fr-FR')} F`;
      void this.referral.notifyUser(userId, 'Vous avez gagné à la roue 🎉',
        `Félicitations ! Vous avez gagné ${won} à la roue MatiStore. Ouvrez la roue et touchez « Réclamer mon gain » pour le recevoir sur votre compte de jeu.`);
    }
    const me = await this.getMe(userId, now);
    return {
      tier: result.tier,
      amount: result.amount,
      replay: result.replay,
      canClaim: result.amount > 0,
      claimableAmount: me.claimableAmount,
      spinsRemaining: 'spinsRemaining' in me ? me.spinsRemaining : 0,
    };
  }

  async claimPrize(userId: number, bookmakerCode: string, accountId: string, phone = '') {
    const inProgress = await this.claims.findOne({
      where: { userId, status: In(['PROCESSING', 'REVIEW']) },
      order: { id: 'DESC' },
    });
    if (inProgress) return { id: inProgress.id, status: inProgress.status, amount: inProgress.amount };

    if (!/^\d+$/.test(accountId)) throw new BadRequestException('L’identifiant du compte doit contenir uniquement des chiffres.');
    const phoneNumber = phone.replace(/[^0-9+]/g, '');
    if (phoneNumber.length < 8 || phoneNumber.length > 20) throw new BadRequestException('Numéro de téléphone invalide.');
    const playerId = Number(accountId);
    if (!Number.isSafeInteger(playerId) || playerId <= 0) throw new BadRequestException('Identifiant de compte invalide.');
    const bookmaker = await this.bookmakers.requireActive(bookmakerCode);
    const player = await this.servcul.findPlayer(playerId, bookmaker.code);
    if (!player || player.userId !== playerId) {
      throw new BadRequestException(`Identifiant ${bookmaker.nom} introuvable.`);
    }

    const reservation = await this.dataSource.transaction(async (m) => {
      await m.query('SELECT pg_advisory_xact_lock($1)', [SPIN_LOCK]);
      const claimRepo = m.getRepository(WheelPrizeClaim);
      const existing = await claimRepo.findOne({
        where: { userId, status: In(['PROCESSING', 'REVIEW']) },
        order: { id: 'DESC' },
        lock: { mode: 'pessimistic_write' },
      });
      if (existing) return { claim: existing, created: false };

      const spinRepo = m.getRepository(WheelSpin);
      const spins = await spinRepo.find({
        where: { userId, rewarded: false, claimId: IsNull(), amount: MoreThan(0) },
        order: { id: 'ASC' },
        lock: { mode: 'pessimistic_write' },
      });
      if (!spins.length) {
        // Double tap: the request that has just been paid is given back, not an error.
        const latest = await claimRepo.findOne({ where: { userId, status: 'PAID' }, order: { id: 'DESC' } });
        if (latest?.paidAt && Date.now() - latest.paidAt.getTime() < 60_000) return { claim: latest, created: false };
        throw new BadRequestException('Aucun gain à réclamer.');
      }

      const amount = spins.reduce((sum, spin) => sum + spin.amount, 0);
      const claim = await claimRepo.save(claimRepo.create({
        userId, amount, bookmaker: bookmaker.code, account: String(playerId), phone: phoneNumber, status: 'PROCESSING',
      }));
      await spinRepo.update(
        { id: In(spins.map((spin) => spin.id)) },
        { claimId: claim.id, bookmaker: bookmaker.code, account: String(playerId) },
      );
      return { claim, created: true };
    });

    if (!reservation.created) {
      return {
        id: reservation.claim.id,
        status: reservation.claim.status,
        amount: reservation.claim.amount,
      };
    }

    try {
      await this.servcul.addPlayerDeposit(playerId, { lng: 'ru', summa: reservation.claim.amount }, bookmaker.code);
    } catch {
      await this.claims.update(reservation.claim.id, { status: 'REVIEW' });
      this.logger.error(JSON.stringify({
        event: 'wheel.prize-credit.unconfirmed',
        claimId: reservation.claim.id,
        userId,
        bookmaker: bookmaker.code,
      }));
      return { id: reservation.claim.id, status: 'REVIEW', amount: reservation.claim.amount };
    }

    const paidAt = new Date();
    await this.dataSource.transaction(async (m) => {
      await m.getRepository(WheelPrizeClaim).update(reservation.claim.id, { status: 'PAID', paidAt });
      await m.getRepository(WheelSpin).update(
        { claimId: reservation.claim.id },
        { rewarded: true, rewardedAt: paidAt },
      );
    });
    void this.referral.notifyUser(userId, 'Gain versé 🎁',
      `Votre gain de ${reservation.claim.amount.toLocaleString('fr-FR')} F à la roue MatiStore a été versé sur votre compte ${bookmaker.nom} ${playerId}. Merci !`);
    return { id: reservation.claim.id, status: 'PAID', amount: reservation.claim.amount };
  }

  // ───────────────────────── Admin ─────────────────────────

  async getAdminOverview(now = new Date()) {
    const settings = await this.getSettings();
    const [today]: any[] = await this.dataSource.query(
      `SELECT COUNT(*)::int AS spins, COUNT(*) FILTER (WHERE amount > 0)::int AS wins, COALESCE(SUM(amount), 0)::int AS amount
       FROM wheel_spins WHERE day = $1`, [wheelDay(now)]);
    const [toPay]: any[] = await this.dataSource.query(
      `SELECT COUNT(*)::int AS count, COALESCE(SUM(amount), 0)::int AS amount
       FROM wheel_spins WHERE amount > 0 AND rewarded = false`);
    const stuck = new Date(now.getTime() - CLAIM_STUCK_MS);
    const toReview = await this.claims.count({ where: [{ status: 'REVIEW' }, { status: 'PROCESSING', createdAt: LessThan(stuck) }] });
    const { perDay, vipShare } = await this.forecast(this.dataSource.manager, settings, now);
    const usual = { players: perDay, vips: perDay * vipShare };
    return { settings, today, toPay, toReview, usual, averages: { NORMAL: wheelAverages('NORMAL'), VIP: wheelAverages('VIP') } };
  }

  async updateSettings(input: any) {
    const current = await this.getSettings();
    const next = validateWheelSettings(input, current);
    const switchedOn = next.active && !current.active;
    await this.settingsRepo.update({ id: 1 }, { ...next, ...(switchedOn ? { activeSince: new Date() } : {}) });
    return this.getAdminOverview();
  }

  /** Prizes still to pay first, then the latest paid ones. */
  async listWins(limit = 50) {
    const rows = await this.spins.createQueryBuilder('s').innerJoinAndSelect('s.user', 'u')
      .where('s.amount > 0')
      .orderBy('s.rewarded', 'ASC').addOrderBy('s.id', 'DESC')
      .take(Math.min(Math.max(limit, 1), 200)).getMany();
    const claimIds = rows.flatMap((s) => (s.claimId ? [s.claimId] : []));
    const claims = new Map((claimIds.length ? await this.claims.find({ where: { id: In(claimIds) } }) : []).map((c) => [c.id, c]));
    return Promise.all(rows.map(async (s) => ({
      id: s.id,
      name: `${s.user.prenom} ${s.user.nom}`.trim(),
      image: s.user.image ?? null,
      discussionId: await this.discussions.getDepotRetraitDiscussion(s.userId).then((d) => d.trackingId).catch(() => null),
      tier: s.tier,
      amount: s.amount,
      bookmaker: s.bookmaker ?? null,
      account: s.account ?? null,
      status: this.winStatus(s, claims.get(s.claimId ?? 0)),
      playedAt: s.playedAt,
      rewarded: s.rewarded,
    })));
  }

  /** TO_CLAIM: waiting for the client. PROCESSING: credit under way. REVIEW: an admin must check. PAID. */
  private winStatus(spin: WheelSpin, claim?: WheelPrizeClaim): 'TO_CLAIM' | 'PROCESSING' | 'REVIEW' | 'PAID' {
    if (spin.rewarded) return 'PAID';
    if (!claim) return 'TO_CLAIM';
    return this.needsReview(claim) ? 'REVIEW' : 'PROCESSING';
  }

  private needsReview(claim: WheelPrizeClaim): boolean {
    return claim.status === 'REVIEW' || (claim.status === 'PROCESSING' && Date.now() - claim.createdAt.getTime() > CLAIM_STUCK_MS);
  }

  /** Marks a prize paid by hand (or cancels that mark). Never touches a prize the client is receiving or has received by himself. */
  async setRewarded(id: number, rewarded: boolean, adminId: number) {
    const spin = await this.spins.findOne({ where: { id } });
    if (!spin || spin.amount === 0) throw new NotFoundException('Gain introuvable');
    const mark = { rewarded, rewardedAt: rewarded ? new Date() : null, rewardedById: rewarded ? adminId : null };
    let amount = spin.amount;
    let changed: boolean;
    if (spin.claimId) {
      const claim = await this.claims.findOne({ where: { id: spin.claimId } });
      if (!rewarded || !claim || !this.needsReview(claim)) {
        throw new BadRequestException(claim?.status === 'PAID' ? 'Ce gain a déjà été versé au client.' : 'Versement en cours, patientez quelques minutes.');
      }
      amount = claim.amount;
      changed = await this.dataSource.transaction(async (m) => {
        const done = await m.update(WheelPrizeClaim, { id: claim.id, status: claim.status }, { status: 'PAID', paidAt: new Date() });
        if (done.affected) await m.update(WheelSpin, { claimId: claim.id }, mark);
        return !!done.affected;
      });
    } else {
      // Only the call that really changes the state notifies the client, even with two admins at once.
      changed = !!(await this.spins.update({ id, rewarded: !rewarded, claimId: IsNull() }, mark)).affected;
    }
    if (rewarded && changed) {
      void this.referral.notifyUser(spin.userId, 'Gain versé 🎁',
        `Votre gain de ${amount.toLocaleString('fr-FR')} F à la roue MatiStore vous a été versé. Merci et à demain !`, adminId);
    }
    return { id, rewarded };
  }

  /** The credit did not reach the client: his prizes can be claimed again. */
  async reopenClaim(id: number) {
    const spin = await this.spins.findOne({ where: { id } });
    const claim = spin?.claimId ? await this.claims.findOne({ where: { id: spin.claimId } }) : null;
    if (!spin || !claim) throw new NotFoundException('Réclamation introuvable');
    if (!this.needsReview(claim)) throw new BadRequestException('Cette réclamation n’est pas à vérifier.');
    await this.dataSource.transaction(async (m) => {
      const done = await m.update(WheelPrizeClaim, { id: claim.id, status: claim.status }, { status: 'CANCELED' });
      if (done.affected) await m.update(WheelSpin, { claimId: claim.id }, { claimId: null });
    });
    return { id };
  }
}
