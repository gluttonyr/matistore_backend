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

/**
 * Draws a prize (0 = lost). `random(n)` gives an integer from 0 to n - 1.
 * A guaranteed win keeps the same proportions between prizes.
 */
export function drawPrize(tier: WheelTier, lossesInRow: number, random: (max: number) => number): number {
  const sure = lossesInRow >= MAX_LOSSES_IN_ROW;
  let r = random(sure ? totalPerMille(tier) : 1000);
  for (const p of WHEEL_PRIZES[tier]) {
    if (r < p.perMille) return p.amount;
    r -= p.perMille;
  }
  return 0;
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
  'active' | 'vipActive' | 'vipThreshold' | 'vipPeriodDays' | 'minDeposit' | 'vipMinDeposit' | 'dailyBudget'>;

export const DEFAULT_WHEEL_SETTINGS: WheelSettingsInput = {
  active: false,
  vipActive: true,
  vipThreshold: 50_000,
  vipPeriodDays: 30,
  minDeposit: 1_000,
  vipMinDeposit: 10_000,
  dailyBudget: 20_000,
};

const LIMITS = {
  vipThreshold: [1_000, 100_000_000, 'Le seuil VIP'],
  vipPeriodDays: [1, 365, 'La période VIP (en jours)'],
  minDeposit: [100, 10_000_000, 'Le dépôt minimum'],
  vipMinDeposit: [100, 10_000_000, 'Le dépôt minimum VIP'],
  dailyBudget: [500, 100_000_000, 'Le budget par jour'],
} as const;

/** Merges the admin's changes into the current settings, or refuses them. */
export function validateWheelSettings(input: any, current: WheelSettingsInput): WheelSettingsInput {
  const next: WheelSettingsInput = {
    active: current.active,
    vipActive: current.vipActive,
    vipThreshold: current.vipThreshold,
    vipPeriodDays: current.vipPeriodDays,
    minDeposit: current.minDeposit,
    vipMinDeposit: current.vipMinDeposit,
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
  if (next.vipMinDeposit < next.minDeposit) {
    throw new BadRequestException('Le dépôt minimum VIP doit être au moins égal au dépôt minimum.');
  }
  return next;
}
