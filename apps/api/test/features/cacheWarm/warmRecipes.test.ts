import { describe, it, expect, vi } from 'vitest';

vi.mock('../../../src/lib/prisma.js', () => ({ getAppPrisma: () => ({}) }));
vi.mock('../../../src/lib/redis.js', () => ({ getRedis: () => null }));

const { tokenizeEnd, resolveEnd } = await import('../../../src/features/cacheWarm/warmRecipes.js');

describe('tokenizeEnd / resolveEnd', () => {
  it('stores a range ending on the newest report day as a moving date', () => {
    expect(tokenizeEnd('2026-11-29', '2026-11-30', '2026-11-29')).toBe('@coverage');
    // Tomorrow the newest report day has moved on, and so does the warmed range.
    expect(resolveEnd('@coverage', '2026-12-01', '2026-11-30')).toBe('2026-11-30');
  });

  it('stores a range ending today as a moving date', () => {
    expect(tokenizeEnd('2026-11-30', '2026-11-30', '2026-11-29')).toBe('@today');
    expect(resolveEnd('@today', '2026-12-01', null)).toBe('2026-12-01');
  });

  it('prefers the report day when today and the report day coincide', () => {
    expect(tokenizeEnd('2026-11-30', '2026-11-30', '2026-11-30')).toBe('@coverage');
  });

  it('keeps fixed dates as they are', () => {
    expect(tokenizeEnd('2026-10-31', '2026-11-30', '2026-11-29')).toBe('2026-10-31');
    expect(resolveEnd('2026-10-31', '2026-12-01', '2026-11-30')).toBe('2026-10-31');
    expect(tokenizeEnd(undefined, '2026-11-30', null)).toBeUndefined();
  });

  it('cannot resolve a report-day range for a customer with no reports', () => {
    expect(resolveEnd('@coverage', '2026-12-01', null)).toBeNull();
  });
});
