import { describe, it, expect, vi } from 'vitest';

vi.mock('../../../src/lib/prisma.js', () => ({ getAppPrisma: () => ({}), getRepairPrisma: () => ({}) }));
vi.mock('../../../src/lib/redis.js', () => ({ getRedis: () => null, cacheGetOrSet: vi.fn() }));

const { defaultFleetRange, needsRefresh, REFRESH_AHEAD_SECS } = await import('../../../src/features/cacheWarm/warmPortalCaches.js');

describe('defaultFleetRange', () => {
  it('matches the browser default: 1 January to today, by UTC date', () => {
    expect(defaultFleetRange(new Date('2026-11-30T15:00:00Z'))).toEqual({ startDate: '2026-01-01', endDate: '2026-11-30' });
  });

  it('rolls to the next UTC day in the evening Eastern time, like the browser does', () => {
    // 8pm EST on Nov 30 is already Dec 1 in UTC.
    expect(defaultFleetRange(new Date('2026-12-01T01:00:00Z')).endDate).toBe('2026-12-01');
  });

  it('starts a new year on 1 January UTC', () => {
    expect(defaultFleetRange(new Date('2027-01-01T00:30:00Z'))).toEqual({ startDate: '2027-01-01', endDate: '2027-01-01' });
  });
});

describe('needsRefresh', () => {
  it('rebuilds missing and nearly expired entries', () => {
    expect(needsRefresh(-2)).toBe(true);
    expect(needsRefresh(0)).toBe(true);
    expect(needsRefresh(REFRESH_AHEAD_SECS - 1)).toBe(true);
  });

  it('leaves fresh entries and entries without an expiry alone', () => {
    expect(needsRefresh(REFRESH_AHEAD_SECS + 1)).toBe(false);
    expect(needsRefresh(80_000)).toBe(false);
    expect(needsRefresh(-1)).toBe(false);
  });
});

const { defaultVehicleRange, clampRange } = await import('../../../src/features/cacheWarm/warmPortalCaches.js');

describe('defaultVehicleRange', () => {
  it('matches the route default for a request with no dates', () => {
    expect(defaultVehicleRange(new Date('2026-11-30T15:00:00Z'))).toEqual({ startDate: '2020-01-01', endDate: '2026-11-30' });
  });
});

describe('clampRange', () => {
  it('trims a report-only customer to the report days, like the browser', () => {
    const b = { requireReportBacked: true, from: '2026-02-01', through: '2026-11-29' };
    expect(clampRange({ startDate: '2026-01-01', endDate: '2026-11-30' }, b)).toEqual({ startDate: '2026-02-01', endDate: '2026-11-29' });
    expect(clampRange({ startDate: '2027-01-01', endDate: '2027-01-02' }, b)).toEqual({ startDate: '2026-11-29', endDate: '2026-11-29' });
  });

  it('leaves everyone else alone', () => {
    const r = { startDate: '2026-01-01', endDate: '2026-11-30' };
    expect(clampRange(r, { requireReportBacked: false, from: '2026-02-01', through: '2026-11-29' })).toEqual(r);
    expect(clampRange(r, { requireReportBacked: true, from: null, through: null })).toEqual(r);
  });
});
