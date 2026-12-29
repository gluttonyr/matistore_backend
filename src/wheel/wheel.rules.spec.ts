import { randomInt } from 'crypto';
import { DEFAULT_WHEEL_SETTINGS, chanceFactor, drawPrize, prizeCap, validateWheelSettings, wheelAverages, wheelDay, winChance } from './wheel.rules';

const play = (tier: 'NORMAL' | 'VIP', losses: number, factor: number) =>
  (Math.random() < winChance(tier, losses, factor) ? drawPrize(tier, Infinity, (max) => randomInt(max)) : 0);

describe('wheel rules', () => {
  it.each(['NORMAL', 'VIP'] as const)('%s: never 3 losses in a row, small prize most often, big prize rare', (tier) => {
    const n = 200_000;
    const count: Record<number, number> = {};
    let losses = 0, longest = 0, total = 0;
    for (let i = 0; i < n; i++) {
      const won = play(tier, losses, 1);
      count[won] = (count[won] ?? 0) + 1;
      total += won;
      losses = won ? 0 : losses + 1;
      longest = Math.max(longest, losses);
    }
    expect(longest).toBe(2);
    const [small, second, third, big] = tier === 'VIP' ? [3000, 5000, 7500, 10000] : [500, 1000, 1500, 2000];
    expect(count[small]).toBeGreaterThan(count[second]);
    expect(count[second]).toBeGreaterThan(count[third]);
    expect(count[third]).toBeGreaterThan(count[big]);
    expect(count[big] / n).toBeLessThan(0.006);
    const { winRate, costPerSpin } = wheelAverages(tier);
    expect(winRate).toBeGreaterThan(0.35);
    expect(winRate).toBeLessThan(0.45);
    expect(1 - count[0] / n).toBeCloseTo(winRate, 1);
    expect(Math.abs(total / n / costPerSpin - 1)).toBeLessThan(0.03);
  });

  it('wins for sure after 2 losses at the usual odds', () => {
    expect(winChance('NORMAL', 2, 1)).toBe(1);
    expect(winChance('NORMAL', 1, 1)).toBeCloseTo(0.207);
  });

  it.each([0.8, 0.4, 0.1])('at %s of the usual odds, the average cost follows', (factor) => {
    const n = 400_000;
    let losses = 0, total = 0;
    for (let i = 0; i < n; i++) {
      const won = play('NORMAL', losses, factor);
      total += won;
      losses = won ? 0 : losses + 1;
    }
    expect(Math.abs(total / n / (wheelAverages('NORMAL').costPerSpin * factor) - 1)).toBeLessThan(0.05);
    expect(winChance('NORMAL', 2, factor)).toBeGreaterThanOrEqual(winChance('NORMAL', 0, factor));
    expect(winChance('NORMAL', 2, factor)).toBeLessThan(1);
  });

  it('lowers the chances when players are many or the amount is low', () => {
    expect(chanceFactor(20_000, { NORMAL: 20, VIP: 0 })).toBe(1);
    expect(chanceFactor(20_000, { NORMAL: 200, VIP: 0 })).toBeCloseTo(0.4, 1);
    expect(chanceFactor(10_000, { NORMAL: 200, VIP: 0 })).toBeCloseTo(0.2, 1);
    expect(chanceFactor(0, { NORMAL: 1, VIP: 0 })).toBe(0);
  });

  it('passes the daily amount by 10 % at most', () => {
    expect(prizeCap(20_000, 19_999)).toBe(2_001);
    expect(prizeCap(20_000, 20_000)).toBe(0);
    for (let r = 0; r < 207; r++) expect(drawPrize('NORMAL', 700, () => r)).toBe(500);
    expect(drawPrize('NORMAL', 1_600, () => 206)).toBe(1_500);
    expect(drawPrize('NORMAL', 0, () => 206)).toBe(500);
  });

  it.each(['NORMAL', 'VIP'] as const)('%s: a sure win is mostly the small prize, rarely the big one', (tier) => {
    const n = 100_000;
    const count: Record<number, number> = {};
    for (let i = 0; i < n; i++) {
      const won = drawPrize(tier, Infinity, (max) => randomInt(max));
      count[won] = (count[won] ?? 0) + 1;
    }
    const [small, , , big] = tier === 'VIP' ? [3000, 5000, 7500, 10000] : [500, 1000, 1500, 2000];
    expect(count[0]).toBeUndefined();
    expect(count[small] / n).toBeGreaterThan(0.78);
    expect(count[big] / n).toBeLessThan(0.02);
  });

  it('changes day at midnight in Togo', () => {
    expect(wheelDay(new Date('2026-12-31T23:59:59Z'))).toBe('2026-12-31');
    expect(wheelDay(new Date('2027-01-01T00:00:00Z'))).toBe('2027-01-01');
  });

  it('refuses bad settings and ignores unknown fields', () => {
    expect(validateWheelSettings({ active: true, vipThreshold: 30000, id: 9 }, DEFAULT_WHEEL_SETTINGS))
      .toEqual({ ...DEFAULT_WHEEL_SETTINGS, active: true, vipThreshold: 30000 });
    for (const bad of [{ active: 'oui' }, { vipThreshold: -1 }, { dailyBudget: 1.5 }, { dailyBudget: '1000' }, { dailyBudget: 0 }]) {
      expect(() => validateWheelSettings(bad, DEFAULT_WHEEL_SETTINGS)).toThrow();
    }
  });
});
