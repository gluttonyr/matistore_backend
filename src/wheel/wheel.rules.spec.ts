import { randomInt } from 'crypto';
import { DEFAULT_WHEEL_SETTINGS, drawPrize, validateWheelSettings, wheelAverages, wheelDay } from './wheel.rules';

describe('wheel rules', () => {
  it.each(['NORMAL', 'VIP'] as const)('%s: never 3 losses in a row, small prize most often, big prize rare', (tier) => {
    const n = 200_000;
    const count: Record<number, number> = {};
    let losses = 0, longest = 0, total = 0;
    for (let i = 0; i < n; i++) {
      const won = drawPrize(tier, losses, (max) => randomInt(max));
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

  it('wins for sure after 2 losses, whatever the draw', () => {
    for (let r = 0; r < 207; r++) expect(drawPrize('NORMAL', 2, () => r)).toBeGreaterThan(0);
    expect(drawPrize('NORMAL', 1, () => 999)).toBe(0);
  });

  it('changes day at midnight in Togo', () => {
    expect(wheelDay(new Date('2026-12-31T23:59:59Z'))).toBe('2026-12-31');
    expect(wheelDay(new Date('2027-01-01T00:00:00Z'))).toBe('2027-01-01');
  });

  it('refuses bad settings and ignores unknown fields', () => {
    expect(validateWheelSettings({ active: true, vipThreshold: 30000, id: 9 }, DEFAULT_WHEEL_SETTINGS))
      .toEqual({ ...DEFAULT_WHEEL_SETTINGS, active: true, vipThreshold: 30000 });
    for (const bad of [{ active: 'oui' }, { vipThreshold: -1 }, { dailyBudget: 1.5 }, { minDeposit: '1000' }, { minDeposit: 20000 }]) {
      expect(() => validateWheelSettings(bad, DEFAULT_WHEEL_SETTINGS)).toThrow();
    }
  });
});
