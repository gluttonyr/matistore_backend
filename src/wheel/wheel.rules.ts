import { BadRequestException } from '@nestjs/common';
import type { WheelSettings, WheelTier } from './entities/wheel.entities';

/** Prizes with their chance out of 1000, for an ordinary spin. The small prize comes out most, the big one rarely. */
export const WHEEL_PRIZES: Record<WheelTier, { amount: number; perMille: number }[]> = {
  NORMAL: [
    { amount: 500, perMille: 170 },
    { amount: 1000, perMille: 30 },
    { amount: 1500, perMille: 5 },
    { amount: 2000, perMille: 2 },
  ],
  VIP: [
    { amount: 3000, perMille: 170 },
    { amount: 5000, perMille: 30 },
    { amount: 7500, perMille: 5 },
    { amount: 10000, perMille: 2 },
  ],
};

/** After this many spins lost in a row, the next one always wins: nobody loses 3 times in a row. */
export const MAX_LOSSES_IN_ROW = 2;

const totalPerMille = (tier: WheelTier) => WHEEL_PRIZES[tier].reduce((sum, p) => sum + p.perMille, 0);

/** The day's total may pass the admin's daily amount by this share at most, so the last winners are not cut short. */
const BUDGET_TOLERANCE = 0.1;

/** What the next prize may cost at most. 0 once the daily amount has been won. */
export const prizeCap = (dailyBudget: number, wonToday: number) =>
  (wonToday >= dailyBudget ? 0 : dailyBudget - wonToday + Math.floor(dailyBudget * BUDGET_TOLERANCE));

/**
 * Shares what is left of the daily amount between the players still expected today.
 * 1 = the usual odds; 0.5 = everybody's chances are halved.
 */
export function chanceFactor(left: number, players: Record<WheelTier, number>): number {
  const fullCost = players.NORMAL * wheelAverages('NORMAL').costPerSpin + players.VIP * wheelAverages('VIP').costPerSpin;
  if (left <= 0) return 0;
  return fullCost <= left ? 1 : left / fullCost;
}

/**
 * Chance (0 to 1) of winning a spin; on average, wins follow `factor` exactly. At half the usual odds or less
 * everybody has the same chance. Above, those who have already lost twice get more and more, up to a sure win.
 */
export function winChance(tier: WheelTier, lossesInRow: number, factor: number): number {
  if (factor <= 0) return 0;
  const rate = wheelAverages(tier).winRate * Math.min(1, factor);
  const p = Math.min(totalPerMille(tier) / 1000, rate);
  if (lossesInRow < MAX_LOSSES_IN_ROW || p === rate) return p;
  return factor >= 1 ? 1 : (1 - p) ** 2 / (1 / rate - 2 + p);
}

/** Percent chance of each prize for a spin won with this chance. */
export const prizeChances = (tier: WheelTier, chance: number) =>
  WHEEL_PRIZES[tier].map((p) => ({ amount: p.amount, chance: (p.perMille / totalPerMille(tier)) * chance * 100 }));

/** Which prize a winning spin gives, never above `cap` except for the smallest one. `random(n)`: integer from 0 to n - 1. */
export function drawPrize(tier: WheelTier, cap: number, random: (max: number) => number): number {
  let r = random(totalPerMille(tier));
  let amount = WHEEL_PRIZES[tier][0].amount;
  for (const p of WHEEL_PRIZES[tier]) {
    if (p.amount <= cap) amount = p.amount;
    if (r < p.perMille) break;
    r -= p.perMille;
  }
  return amount;
}

/** Average over many spins, guarantee included. */
export function wheelAverages(tier: WheelTier): { winRate: number; costPerSpin: number } {
  const p = totalPerMille(tier) / 1000;
  const q = 1 - p;
  // Mean number of spins from one win to the next, the last one being sure.
  let spins = 0;
  for (let i = 0; i <= MAX_LOSSES_IN_ROW; i++) spins += q ** i;
  const winRate = 1 / spins;
  const meanPrize = WHEEL_PRIZES[tier].reduce((sum, x) => sum + x.amount * x.perMille, 0) / totalPerMille(tier);
  return { winRate, costPerSpin: Math.round(winRate * meanPrize) };
}

/** Togo is on UTC all year. */
export const wheelDay = (now: Date) => now.toISOString().slice(0, 10);

export type WheelSettingsInput = Pick<WheelSettings,
  'active' | 'vipActive' | 'vipThreshold' | 'dailyBudget'>;

export const DEFAULT_WHEEL_SETTINGS: WheelSettingsInput = {
  active: false,
  vipActive: true,
  vipThreshold: 50_000,
  dailyBudget: 20_000,
};

const LIMITS = {
  vipThreshold: [1_000, 100_000_000, 'Le seuil VIP'],
  dailyBudget: [500, 100_000_000, 'Le seuil par jour'],
} as const;

/** Merges the admin's changes into the current settings, or refuses them. */
export function validateWheelSettings(input: any, current: WheelSettingsInput): WheelSettingsInput {
  const next: WheelSettingsInput = {
    active: current.active,
    vipActive: current.vipActive,
    vipThreshold: current.vipThreshold,
    dailyBudget: current.dailyBudget,
  };
  for (const key of ['active', 'vipActive'] as const) {
    if (input?.[key] === undefined) continue;
    if (typeof input[key] !== 'boolean') throw new BadRequestException('Réglage invalide.');
    next[key] = input[key];
  }
  for (const key of Object.keys(LIMITS) as (keyof typeof LIMITS)[]) {
    if (input?.[key] === undefined) continue;
    const [min, max, label] = LIMITS[key];
    const value = input[key];
    if (!Number.isInteger(value) || value < min || value > max) {
      throw new BadRequestException(`${label} doit être entre ${min.toLocaleString('fr-FR')} et ${max.toLocaleString('fr-FR')}.`);
    }
    next[key] = value;
  }
  return next;
}
