/**
 * PORTAL CACHE WARMER
 *
 * The Fleet page is the portal's home page. Opened cold it waited on the fleet
 * list plus a year of vehicle and driver utilization, and a customer who signs
 * in once a month almost always arrived cold (one load took 22 seconds).
 *
 * Every few minutes this rebuilds, for each customer, the exact cache entries
 * the Fleet page asks for by default, before they expire. It also runs right
 * after the daily sync, which clears those caches.
 */

import { getAppPrisma } from '../../lib/prisma.js';
import { getRedis } from '../../lib/redis.js';
import { TelematicsService } from '../../services/telematicsService.js';
import { buildFleetUnitsList, fleetUnitsCacheKey, FLEET_LIST_TTL } from '../fleet/fleetUnitsList.js';
import { loadRecipes, newestReportDay, resolveEnd } from './warmRecipes.js';

/** Rebuild an entry once it has less than this long to live. */
export const REFRESH_AHEAD_SECS = 6 * 60;

/** How often the warmer checks. Shorter than REFRESH_AHEAD_SECS so nothing lapses. */
export const WARM_INTERVAL_MS = 5 * 60 * 1000;

/**
 * The Fleet page's default range, as the browser computes it: 1 January of
 * this year to today, both taken from the UTC date (toISOString).
 */
export function defaultFleetRange(now: Date): { startDate: string; endDate: string } {
  const endDate = now.toISOString().slice(0, 10);
  return { startDate: `${endDate.slice(0, 4)}-01-01`, endDate };
}

/** The range the API serves when a page asks for vehicle rows with no dates. */
export function defaultVehicleRange(now: Date): { startDate: string; endDate: string } {
  return { startDate: '2020-01-01', endDate: now.toISOString().slice(0, 10) };
}

/**
 * Same rule as the browser's clampToReportCoverage (web/lib/reportWindow.ts):
 * a report-only customer's range is kept inside the report days we hold.
 */
export function clampRange(
  range: { startDate: string; endDate: string },
  bounds: { requireReportBacked: boolean; from: string | null; through: string | null },
): { startDate: string; endDate: string } {
  if (!bounds.requireReportBacked || !bounds.from || !bounds.through) return range;
  let s = range.startDate < bounds.from ? bounds.from : range.startDate;
  const e = range.endDate > bounds.through ? bounds.through : range.endDate;
  if (s > e) s = e;
  return { startDate: s, endDate: e };
}

async function clampToReportCoverage(
  clerkOrgId: string,
  range: { startDate: string; endDate: string },
): Promise<{ startDate: string; endDate: string }> {
  const prisma = getAppPrisma();
  const reportDay = { clerkOrgId, granularity: 'DAY' as const, status: { in: ['ACCEPTED' as const, 'UNVERIFIED' as const] } };
  const [settings, newest, oldest] = await Promise.all([
    prisma.organizationSettings.findUnique({ where: { clerkOrgId }, select: { requireReportBackedDriverData: true } }),
    prisma.motiveReportIngest.findFirst({ where: reportDay, orderBy: { windowStart: 'desc' }, select: { windowStart: true } }),
    prisma.motiveReportIngest.findFirst({ where: reportDay, orderBy: { windowStart: 'asc' }, select: { windowStart: true } }),
  ]);
  return clampRange(range, {
    requireReportBacked: settings?.requireReportBackedDriverData ?? false,
    from: oldest?.windowStart ?? null,
    through: newest?.windowStart ?? null,
  });
}

/** True when an entry is missing (-2), has no expiry (-1 never), or is about to expire. */
export function needsRefresh(ttlSecs: number): boolean {
  return ttlSecs === -2 || (ttlSecs >= 0 && ttlSecs < REFRESH_AHEAD_SECS);
}

const telematics = new TelematicsService();
let running = false;
/** A pass was asked for while one ran (e.g. right after the daily sync): run once more after it. */
let pending: string | null = null;

async function warmOrg(clerkOrgId: string, hasTelematics: boolean, now: Date): Promise<number> {
  const redis = getRedis();
  if (!redis) return 0;
  let rebuilt = 0;

  const fleetKey = fleetUnitsCacheKey(clerkOrgId);
  if (needsRefresh(await redis.ttl(fleetKey))) {
    const list = await buildFleetUnitsList(clerkOrgId);
    await redis.setex(fleetKey, FLEET_LIST_TTL, JSON.stringify(list));
    rebuilt++;
  }

  if (hasTelematics) {
    // Defaults a page asks for before anyone has: all-history vehicle rows (the
    // Fleet, Scorecard, unit and driver pages ask with no dates) and the Fleet
    // page's This Year driver rows, trimmed to report coverage as the browser does.
    const allHistory = defaultVehicleRange(now);
    if (await telematics.warm('vehicle', clerkOrgId, allHistory, REFRESH_AHEAD_SECS)) rebuilt++;
    const range = await clampToReportCoverage(clerkOrgId, defaultFleetRange(now));
    if (await telematics.warm('driver', clerkOrgId, range, REFRESH_AHEAD_SECS)) rebuilt++;
  }
  return rebuilt;
}

/** One pass over every customer. Never throws; never runs twice at once. */
export async function warmPortalCaches(reason: string): Promise<void> {
  if (!getRedis()) return;
  if (running) {
    pending = reason;
    return;
  }
  running = true;
  const started = Date.now();
  try {
    const prisma = getAppPrisma();
    const [planOrgs, telematicsOrgs] = await Promise.all([
      prisma.servicePlanUnit.findMany({ where: { isIncluded: true }, distinct: ['clerkOrgId'], select: { clerkOrgId: true } }),
      prisma.telematicsProviderAccount.findMany({ where: { status: 'ACTIVE' }, select: { clerkOrgId: true } }),
    ]);
    const withTelematics = new Set(telematicsOrgs.map(o => o.clerkOrgId));
    const orgs = new Set([...planOrgs.map(o => o.clerkOrgId), ...withTelematics]);

    let rebuilt = 0;
    const now = new Date();
    for (const org of orgs) {
      try {
        rebuilt += await warmOrg(org, withTelematics.has(org), now);
      } catch (err: any) {
        console.error(`[warm] ${org} failed:`, err?.message ?? err);
      }
    }
    // Everything customers actually asked for in the last week (Scorecard
    // views, trends, custom ranges), moving dates resolved for today.
    const today = now.toISOString().slice(0, 10);
    const coverage = new Map<string, string | null>();
    for (const r of await loadRecipes()) {
      if (!orgs.has(r.org)) continue;
      try {
        if (!coverage.has(r.org)) coverage.set(r.org, await newestReportDay(r.org));
        const endDate = resolveEnd(r.endDate, today, coverage.get(r.org) ?? null);
        if (endDate === null) continue;
        if (r.startDate && endDate && r.startDate > endDate) continue;
        if (await telematics.warm(r.kind, r.org, { startDate: r.startDate, endDate, periods: r.periods }, REFRESH_AHEAD_SECS)) rebuilt++;
      } catch (err: any) {
        console.error(`[warm] recipe ${r.kind} ${r.org} failed:`, err?.message ?? err);
      }
    }

    if (rebuilt > 0) console.log(`[warm] ${reason}: rebuilt ${rebuilt} entries for ${orgs.size} orgs in ${Date.now() - started}ms`);
  } catch (err: any) {
    console.error('[warm] pass failed:', err?.message ?? err);
  } finally {
    running = false;
    if (pending) {
      const next = pending;
      pending = null;
      void warmPortalCaches(next);
    }
  }
}

/** Starts the periodic warmer. Call once after the server is listening. */
export function startPortalCacheWarmer(): void {
  setTimeout(() => void warmPortalCaches('startup'), 30_000).unref();
  setInterval(() => void warmPortalCaches('interval'), WARM_INTERVAL_MS).unref();
}
