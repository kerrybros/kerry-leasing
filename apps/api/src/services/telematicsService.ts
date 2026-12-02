/**
 * TELEMATICS SERVICE
 *
 * Provider-agnostic service layer for telematics data.
 * Reads the org's configured provider from the app DB and routes to the
 * correct underlying data source. The public interface returns a single
 * normalized shape regardless of provider.
 *
 * DB query stubs are marked with TODO — fill in real Prisma queries once
 * the schema is finalized.
 */

import { getAppPrisma } from '../lib/prisma.js';
import { TelematicsProvider } from '../telematics/types.js';
import { cacheGetOrSet, cacheRefreshIfStale } from '../lib/redis.js';
import { config } from '../config.js';
import { SAFETY_EVENT_WEIGHTS, weightedEventTotal, safetyScoreFromRate, type NormalizedSafetyEvent } from './safetyScore.js';
import { SCORED_ROWS_ONLY } from '../lib/motiveSafetyScore.js';
import { resolveReportCoverage, resolveDailyReportCoverage, latestReportIngestToken, type ReportCoverage } from '../features/motiveReport/reportCoverage.js';
import { mapSamsaraBehavior } from '../telematics/samsara/behaviorLabelMap.js';

// 26 hours. Telematics only changes when the daily sync runs, and that sync
// clears every telematics key and the warmer rebuilds the defaults, so a short
// expiry only made customers wait on cold queries for nothing.
const CACHE_TTL_SECS = 26 * 3600;

// Normalized types live in telematics/interfaces — imported and re-exported
// here for backwards compatibility with existing route imports.
export type {
  NormalizedVehicleRecord,
  NormalizedVehicleResponse,
  NormalizedDriverRecord,
  NormalizedDriverResponse,
} from '../telematics/interfaces/index.js';

import type {
  NormalizedVehicleRecord,
  NormalizedVehicleResponse,
  NormalizedDriverRecord,
  NormalizedDriverResponse,
} from '../telematics/interfaces/index.js';

/** The calendar day after a YYYY-MM-DD date (UTC-safe). */
export function dayAfter(ymd: string): string {
  const [y, m, d] = ymd.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10);
}

// ---------------------------------------------------------------------------
// Service
// ---------------------------------------------------------------------------

export class TelematicsService {
  /**
   * Returns normalized vehicle utilization for the org filtered by date range.
   * Automatically routes to the correct provider DB table.
   */
  async getVehicleUtilization(
    orgId: string,
    startDate: string,
    endDate: string
  ): Promise<NormalizedVehicleResponse> {
    return cacheGetOrSet(this.vehicleKey(orgId, startDate, endDate), CACHE_TTL_SECS, () =>
      this._fetchVehicleUtilization(orgId, startDate, endDate)
    );
  }

  // ---------------------------------------------------------------------------
  // Cache keys. One builder per cached read, shared by the read and the warmer
  // so the warmer can never check or rebuild a key the pages do not use.
  // ---------------------------------------------------------------------------

  private env(): string {
    return config.nodeEnv === 'production' ? 'prod' : 'dev';
  }

  vehicleKey(orgId: string, startDate: string, endDate: string): string {
    return `${this.env()}:telematics:vehicle:${orgId}:${startDate}:${endDate}`;
  }

  async driverKey(orgId: string, startDate: string, endDate: string): Promise<string> {
    const reportToken = await latestReportIngestToken(orgId);
    return `${this.env()}:telematics:driver:${orgId}:${startDate}:${endDate}:r${reportToken}`;
  }

  async scorecardKey(orgId: string, startDate: string, endDate: string): Promise<string> {
    // Provider in the key so a provider switch in admin cannot serve the other's
    // card; the latest report ingest in it so a fresh report replaces an older card.
    const provider = await this.resolveProvider(orgId);
    const reportToken = provider === TelematicsProvider.MOTIVE ? await latestReportIngestToken(orgId) : 'na';
    // v2: Motive safety score anchored to the day after the range (2026-12-01).
    return `${this.env()}:telematics:scorecard:v2:${provider ?? 'none'}:${orgId}:${startDate}:${endDate}:r${reportToken}`;
  }

  /** Null when the org has no provider, which the read answers with {}. */
  async safetyByPeriodKey(
    orgId: string,
    periods: { key: string; startDate: string; endDate: string }[]
  ): Promise<string | null> {
    const provider = await this.resolveProvider(orgId);
    if (provider !== TelematicsProvider.MOTIVE && provider !== TelematicsProvider.SAMSARA) return null;
    const keysSig = periods.map(p => `${p.key}:${p.startDate}:${p.endDate}`).sort().join(',');
    return `${this.env()}:telematics:safetybyperiod:${provider}:${orgId}:${keysSig}`;
  }

  /** Cache keys for one org and range (kept for the warmer's default entries). */
  async utilizationCacheKeys(orgId: string, startDate: string, endDate: string): Promise<{ vehicle: string; driver: string }> {
    return { vehicle: this.vehicleKey(orgId, startDate, endDate), driver: await this.driverKey(orgId, startDate, endDate) };
  }

  /**
   * Rebuild one cached read if it is missing or about to expire. Each `kind`
   * maps to the same key and loader its read uses. Returns true when rebuilt.
   */
  async warm(
    kind: 'vehicle' | 'driver' | 'scorecard' | 'safety',
    orgId: string,
    args: { startDate?: string; endDate?: string; periods?: { key: string; startDate: string; endDate: string }[] },
    refreshBelowSecs: number
  ): Promise<boolean> {
    const s = args.startDate ?? '', e = args.endDate ?? '';
    switch (kind) {
      case 'vehicle':
        return cacheRefreshIfStale(this.vehicleKey(orgId, s, e), CACHE_TTL_SECS, () => this._fetchVehicleUtilization(orgId, s, e), refreshBelowSecs);
      case 'driver':
        return cacheRefreshIfStale(await this.driverKey(orgId, s, e), CACHE_TTL_SECS, () => this._fetchDriverUtilization(orgId, s, e), refreshBelowSecs);
      case 'scorecard':
        return cacheRefreshIfStale(await this.scorecardKey(orgId, s, e), CACHE_TTL_SECS, () => this._fetchDriverScorecard(orgId, s, e), refreshBelowSecs);
      case 'safety': {
        const periods = args.periods ?? [];
        const key = periods.length ? await this.safetyByPeriodKey(orgId, periods) : null;
        if (!key) return false;
        return cacheRefreshIfStale(key, CACHE_TTL_SECS, () => this._fetchDriverSafetyByPeriod(orgId, periods), refreshBelowSecs);
      }
    }
  }

  private async _fetchVehicleUtilization(
    orgId: string,
    startDate: string,
    endDate: string
  ): Promise<NormalizedVehicleResponse> {
    const provider = await this.resolveProvider(orgId);

    if (provider === TelematicsProvider.MOTIVE) {
      const data = await this.getMotiveVehicleUtilization(orgId, startDate, endDate);
      return { data, provider: 'MOTIVE' };
    }

    if (provider === TelematicsProvider.SAMSARA) {
      const data = await this.getSamsaraVehicleUtilization(orgId, startDate, endDate);
      return { data, provider: 'SAMSARA' };
    }

    return { data: [], provider: 'MOTIVE' };
  }

  /**
   * Returns normalized driver utilization for the org filtered by date range.
   * Automatically routes to the correct provider DB table.
   */
  async getDriverUtilization(
    orgId: string,
    startDate: string,
    endDate: string
  ): Promise<NormalizedDriverResponse> {
    return cacheGetOrSet(await this.driverKey(orgId, startDate, endDate), CACHE_TTL_SECS, () =>
      this._fetchDriverUtilization(orgId, startDate, endDate)
    );
  }

  private async _fetchDriverUtilization(
    orgId: string,
    startDate: string,
    endDate: string
  ): Promise<NormalizedDriverResponse> {
    const provider = await this.resolveProvider(orgId);

    if (provider === TelematicsProvider.MOTIVE) {
      const data = await this.getMotiveDriverUtilization(orgId, startDate, endDate);
      return { data, provider: 'MOTIVE' };
    }

    if (provider === TelematicsProvider.SAMSARA) {
      const data = await this.getSamsaraDriverUtilization(orgId, startDate, endDate);
      return { data, provider: 'SAMSARA' };
    }

    return { data: [], provider: 'MOTIVE' };
  }

  // ---------------------------------------------------------------------------
  // Private: provider resolution
  // ---------------------------------------------------------------------------

  private async resolveProvider(orgId: string): Promise<TelematicsProvider | null> {
    const appPrisma = getAppPrisma();
    const account = await appPrisma.telematicsProviderAccount.findUnique({
      where: { clerkOrgId: orgId },
      select: { provider: true },
    });
    return (account?.provider as TelematicsProvider | undefined) ?? null;
  }

  // ---------------------------------------------------------------------------
  // Private: Motive data layer
  // ---------------------------------------------------------------------------

  private async getMotiveVehicleUtilization(
    orgId: string,
    startDate: string,
    endDate: string
  ): Promise<NormalizedVehicleRecord[]> {
    const appPrisma = getAppPrisma();

    // TODO: Replace with real Prisma query against motiveVehicleUtilization table
    // filtered by clerkOrgId + date range once schema is finalized.
    // Example:
    // const rows = await appPrisma.motiveVehicleUtilization.findMany({
    //   where: { clerkOrgId: orgId, date: { gte: startDate, lte: endDate } },
    //   orderBy: [{ date: 'desc' }, { vehicleId: 'asc' }],
    // });
    // return rows.map(r => ({ ... }));

    // Stub: delegate to the existing route's DB call for now
    const rows = await appPrisma.motiveVehicleUtilization.findMany({
      where: {
        clerkOrgId: orgId,
        date: { gte: startDate, lte: endDate },
      },
      select: {
        vehicleId: true,
        vehicleNumber: true,
        vin: true,
        date: true,
        totalDistance: true,
        idleTime: true,
        drivingTime: true,
        totalFuel: true,
        idleFuel: true,
      },
      orderBy: [{ date: 'desc' }, { vehicleId: 'asc' }],
    });

    return rows.map((r: any) => {
      const totalFuel = r.totalFuel ?? null;
      const idleFuel = r.idleFuel ?? null;
      const drivingFuel =
        totalFuel != null && idleFuel != null
          ? Math.max(0, totalFuel - idleFuel)
          : totalFuel != null
          ? totalFuel
          : null;
      // DB stores time in minutes (converted at sync). Normalize to seconds for the
      // unified API contract — the frontend and aggregation layer both expect seconds.
      const idleTime = r.idleTime != null ? r.idleTime * 60 : null;
      const drivingTime = r.drivingTime != null ? r.drivingTime * 60 : null;
      return {
        vehicleId: r.vehicleId ?? 0,
        vehicleNumber: r.vehicleNumber ?? null,
        vin: r.vin ?? null,
        date: r.date,
        totalDistance: r.totalDistance ?? null,
        idleTime,
        drivingTime,
        totalFuel,
        idleFuel,
        drivingFuel,
      };
    });
  }

  private async getMotiveDriverUtilization(
    orgId: string,
    startDate: string,
    endDate: string
  ): Promise<NormalizedDriverRecord[]> {
    const appPrisma = getAppPrisma();

    // Report-first, asking the question this page actually needs: is every day
    // in the range covered by its own daily file? The general tiler prefers the
    // WIDEST window, so once weekly and monthly files existed the old check
    // ("are all the chosen tiles single days?") failed and every range fell
    // back to the API, the source that inflates idle on yard trucks.
    const coverage = await resolveDailyReportCoverage(orgId, startDate, endDate);
    if (coverage) {
      return this.getMotiveDriverUtilizationFromReport(orgId, coverage);
    }
    // Fail closed where the org forbids API driver figures.
    if (await this.requiresReportBackedDrivers(orgId)) {
      console.warn(
        `[telematics] ${orgId} ${startDate}..${endDate}: no daily report coverage and API driver data is forbidden for this org, serving nothing`,
      );
      return [];
    }

    const rows = await appPrisma.motiveDriverUtilization.findMany({
      where: {
        clerkOrgId: orgId,
        date: { gte: startDate, lte: endDate },
      },
      select: {
        driverId: true,
        driverFirstName: true,
        driverLastName: true,
        date: true,
        utilization: true,
        drivingTime: true,
        idleTime: true,
        drivingFuel: true,
        idleFuel: true,
      },
      orderBy: [{ date: 'desc' }, { driverId: 'asc' }],
    });

    if (rows.length === 0) return [];

    // Compute per-(driverId, date) distance by summing driving_periods.distance.
    // The distance field is stored as a human-readable string ("0.1 mi"). parseFloat()
    // correctly extracts the numeric portion in JavaScript ("0.1 mi" → 0.1).
    // This is the authoritative distance source — v2/driver_utilization has no distance field.
    const dates = [...new Set(rows.map((r: any) => r.date as string))];
    const periods = await appPrisma.motiveDrivingPeriod.findMany({
      where: {
        clerkOrgId: orgId,
        date: { in: dates },
        driverId: { not: null },
      },
      select: { driverId: true, date: true, distance: true },
    });

    const distMap = new Map<string, number>(); // key: `${driverId}:${date}`
    for (const p of periods) {
      if (p.driverId == null || !p.distance) continue;
      const distMi = parseFloat(p.distance) || 0;
      const key = `${p.driverId}:${p.date}`;
      distMap.set(key, (distMap.get(key) ?? 0) + distMi);
    }

    // Driver utilization time values are stored in seconds (raw from API — no conversion
    // applied in syncDriverUtilization). Return as-is; the frontend contract expects seconds.
    return rows.map((r: any) => ({
      driverId: r.driverId ?? 0,
      driverFirstName: r.driverFirstName ?? null,
      driverLastName: r.driverLastName ?? null,
      date: r.date,
      utilization: r.utilization ?? null,
      drivingTime: r.drivingTime ?? null,
      idleTime: r.idleTime ?? null,
      drivingFuel: r.drivingFuel ?? null,
      idleFuel: r.idleFuel ?? null,
      totalDistance: distMap.get(`${r.driverId}:${r.date}`) ?? null,
    }));
  }

  /** Per-driver-per-day records built from daily report rows (summed across vehicles). */
  private async getMotiveDriverUtilizationFromReport(
    orgId: string,
    coverage: ReportCoverage
  ): Promise<NormalizedDriverRecord[]> {
    const appPrisma = getAppPrisma();
    const rows = await appPrisma.motiveReportDriverFuelPerformance.findMany({
      where: {
        clerkOrgId: orgId,
        OR: coverage.windows.map((w) => ({ windowStart: w.windowStart, windowEnd: w.windowEnd })),
      },
      select: {
        motiveDriverId: true, driverName: true, driverNormalizedName: true, windowStart: true,
        totalDistanceMi: true, drivingTimeMin: true, idlingTimeMin: true, drivingFuelGal: true, idledFuelGal: true,
      },
    });
    const byKey = new Map<string, NormalizedDriverRecord>();
    for (const r of rows) {
      const driverId = r.motiveDriverId ?? syntheticDriverId(r.driverNormalizedName);
      const key = `${driverId}:${r.windowStart}`;
      const [first, ...rest] = r.driverName.trim().split(/\s+/);
      const ex = byKey.get(key) ?? {
        driverId,
        driverFirstName: first ?? null,
        driverLastName: rest.length ? rest.join(' ') : null,
        date: r.windowStart,
        utilization: null,
        drivingTime: 0,
        idleTime: 0,
        drivingFuel: 0,
        idleFuel: 0,
        totalDistance: 0,
      };
      ex.drivingTime! += (r.drivingTimeMin ?? 0) * 60;
      ex.idleTime! += (r.idlingTimeMin ?? 0) * 60;
      ex.drivingFuel! += r.drivingFuelGal ?? 0;
      ex.idleFuel! += r.idledFuelGal ?? 0;
      ex.totalDistance! += r.totalDistanceMi ?? 0;
      byKey.set(key, ex);
    }
    const out = [...byKey.values()];
    for (const rec of out) {
      const engineOn = (rec.drivingTime ?? 0) + (rec.idleTime ?? 0);
      rec.utilization = engineOn > 0 ? ((rec.drivingTime ?? 0) / engineOn) * 100 : null;
    }
    out.sort((a, b) => (a.date === b.date ? a.driverId - b.driverId : b.date.localeCompare(a.date)));
    return out;
  }

  // ---------------------------------------------------------------------------
  // Private: Samsara data layer
  // ---------------------------------------------------------------------------

  private async getSamsaraVehicleUtilization(
    orgId: string,
    startDate: string,
    endDate: string
  ): Promise<NormalizedVehicleRecord[]> {
    const appPrisma = getAppPrisma();

    // Read from normalized samsara_vehicle_utilization table.
    // All units are pre-converted at write time: gallons, miles, minutes.
    const rows = await appPrisma.samsaraVehicleUtilization.findMany({
      where: {
        clerkOrgId: orgId,
        date: { gte: startDate, lte: endDate },
      },
      select: {
        vehicleId: true,
        vehicleName: true,
        vin: true,
        date: true,
        distanceMiles: true,
        idleMinutes: true,
        drivingMinutes: true,
        fuelGallons: true,
        idleFuelGallons: true,
      },
      orderBy: [{ date: 'desc' }, { vehicleId: 'asc' }],
    });

    return rows.map((r) => {
      const drivingFuel =
        r.fuelGallons != null && r.idleFuelGallons != null
          ? Math.max(0, r.fuelGallons - r.idleFuelGallons)
          : r.fuelGallons ?? null;

      // DB stores time in minutes (converted at sync). Normalize to seconds for the
      // unified API contract — the frontend and aggregation layer both expect seconds.
      return {
        vehicleId: parseInt(r.vehicleId) || 0,
        vehicleNumber: r.vehicleName ?? null,
        vin: r.vin ?? null,
        date: r.date,
        totalDistance: r.distanceMiles ?? null,
        idleTime: r.idleMinutes != null ? Math.round(r.idleMinutes * 60) : null,
        drivingTime: r.drivingMinutes != null ? Math.round(r.drivingMinutes * 60) : null,
        totalFuel: r.fuelGallons ?? null,
        idleFuel: r.idleFuelGallons ?? null,
        drivingFuel,
      };
    });
  }

  private async getSamsaraDriverUtilization(
    _orgId: string,
    _startDate: string,
    _endDate: string
  ): Promise<NormalizedDriverRecord[]> {
    // TODO: Samsara driver utilization table not yet defined in schema.
    return [];
  }

  // ---------------------------------------------------------------------------
  // Public: Driver Scorecard (Motive only — Samsara lacks per-driver data)
  // ---------------------------------------------------------------------------

  /**
   * Computes a fleet-wide driver scorecard for the given org and date range.
   * Aggregates driver utilization + scorecard safety events, applies the
   * weighted scoring formula, and returns a ranked list.
   *
   * Weights: Idle% (30%) + MPG (25%) + Safety (20%) + Utilization (15%) + Fuel Economy (10%)
   */
  async getDriverScorecard(
    orgId: string,
    startDate: string,
    endDate: string
  ): Promise<DriverScorecardResponse> {
    // Resolve provider here so the cache key disambiguates Motive vs Samsara
    // results — otherwise a provider switch in admin can serve stale data for
    // up to CACHE_TTL_SECS.
    return cacheGetOrSet(await this.scorecardKey(orgId, startDate, endDate), CACHE_TTL_SECS, () =>
      this._fetchDriverScorecard(orgId, startDate, endDate)
    );
  }

  /**
   * The single source of "what are this org's safety events in [start,end]".
   * Provider-agnostic. Motive: perf events + valid speeding merged into one
   * normalized stream. Samsara: safety events from `samsara_safety_events`,
   * behaviorLabel mapped to the same Motive-style eventType space so the same
   * weights/severity multipliers in safetyScore.ts apply unchanged.
   */
  private async _fetchSafetyEvents(
    orgId: string,
    provider: TelematicsProvider | null,
    startDate: string,
    endDate: string
  ): Promise<NormalizedSafetyEvent[]> {
    const appPrisma = getAppPrisma();

    if (provider === TelematicsProvider.SAMSARA) {
      const rows = await appPrisma.samsaraSafetyEvent.findMany({
        where: {
          clerkOrgId: orgId,
          eventDate: { gte: startDate, lte: endDate },
          driverId: { not: null },
        },
        select: { driverId: true, behaviorLabel: true, severity: true, eventDate: true },
      });
      const out: NormalizedSafetyEvent[] = [];
      for (const e of rows) {
        if (!e.driverId) continue;
        const mapped = mapSamsaraBehavior(e.behaviorLabel, e.severity);
        if (!mapped) continue; // unmapped behavior labels contribute nothing
        const driverIdNum = Number(e.driverId);
        if (!Number.isFinite(driverIdNum)) continue;
        out.push({
          driverId: driverIdNum,
          date: e.eventDate,
          eventType: mapped.eventType,
          severity: mapped.severity ?? null,
        });
      }
      return out;
    }

    // Default / Motive path
    const [perf, speeding] = await Promise.all([
      appPrisma.motiveDriverPerformanceEvent.findMany({
        where: { clerkOrgId: orgId, date: { gte: startDate, lte: endDate }, driverId: { not: null } },
        select: { driverId: true, eventType: true, severity: true, date: true },
      }),
      // Valid speeding only — for this fleet ≈0 until Motive is configured.
      appPrisma.motiveSpeedingEvent.findMany({
        where: { clerkOrgId: orgId, date: { gte: startDate, lte: endDate }, driverId: { not: null }, status: 'valid' },
        select: { driverId: true, severity: true, date: true },
      }),
    ]);
    const out: NormalizedSafetyEvent[] = [];
    for (const e of perf) {
      if (e.driverId == null) continue;
      out.push({ driverId: Number(e.driverId), date: e.date, eventType: e.eventType, severity: e.severity });
    }
    for (const s of speeding) {
      if (s.driverId == null) continue;
      out.push({ driverId: Number(s.driverId), date: s.date, eventType: 'speeding', severity: s.severity });
    }
    return out;
  }

  private async _fetchDriverScorecard(
    orgId: string,
    startDate: string,
    endDate: string
  ): Promise<DriverScorecardResponse> {
    const provider = await this.resolveProvider(orgId);

    if (provider === TelematicsProvider.SAMSARA) {
      return this._fetchDriverScorecardSamsara(orgId, startDate, endDate);
    }
    if (provider !== TelematicsProvider.MOTIVE) {
      return { data: [], provider: provider ?? null, fleetAvgMpg: 0, period: { startDate, endDate } };
    }

    const appPrisma = getAppPrisma();

    type DriverAgg = {
      driverName: string; totalMiles: number; totalFuel: number;
      totalIdleTime: number; totalDrivingTime: number; totalIdleFuel: number;
    };
    let agg: Map<number, DriverAgg>;
    let fleetAvgMpg: number;
    let source: ScorecardSource;

    // 0. Prefer Motive's dashboard "Driver Fuel Performance" export when the
    // whole range is covered by ingested report windows. Motive confirmed
    // (case 11057761) the v2/driver_utilization API and the dashboard report
    // use different calculation models and that the REPORT is the source of
    // truth: the API under-counts low-speed (yard) driving time, inflating
    // idle% on switchers by 15-25 pts. Report rows feed the idle + MPG legs
    // (and the per-mile denominator of the safety leg); never blended with API
    // rows inside one range. See features/motiveReport.
    const coverage = await resolveReportCoverage(orgId, startDate, endDate);
    if (coverage) {
      const r = await this.aggregateMotiveReport(orgId, coverage);
      agg = r.agg;
      fleetAvgMpg = r.fleetAvgMpg;
      source = 'MOTIVE_REPORT';
    } else if (await this.requiresReportBackedDrivers(orgId)) {
      // Fail closed: this org forbids API driver figures, so a range the
      // report does not cover yields nothing at all. Returning API rows here
      // would put inflated yard-truck idle in front of the customer with
      // nothing on screen to say it was the wrong source.
      console.warn(
        `[telematics] ${orgId} ${startDate}..${endDate}: no report coverage and API driver data is forbidden for this org, serving nothing`,
      );
      return {
        data: [],
        provider: 'MOTIVE',
        source: 'NO_REPORT_COVERAGE',
        fleetAvgMpg: 0,
        period: { startDate, endDate },
      };
    } else {
      source = 'MOTIVE_API';
      // 1. Driver utilization records for the period
      const driverRows = await appPrisma.motiveDriverUtilization.findMany({
        where: { clerkOrgId: orgId, date: { gte: startDate, lte: endDate } },
        select: {
          driverId: true,
          driverFirstName: true,
          driverLastName: true,
          date: true,
          utilization: true,
          drivingTime: true,
          idleTime: true,
          drivingFuel: true,
          idleFuel: true,
        },
      });

      if (driverRows.length === 0) {
        return { data: [], provider: 'MOTIVE', source, fleetAvgMpg: 0, period: { startDate, endDate } };
      }

      // 2. Mileage from driving periods (authoritative distance source for Motive)
      const dates = [...new Set(driverRows.map((r: any) => r.date as string))];
      const periods = await appPrisma.motiveDrivingPeriod.findMany({
        where: { clerkOrgId: orgId, date: { in: dates }, driverId: { not: null } },
        select: { driverId: true, date: true, distance: true },
      });
      const distMap = new Map<string, number>();
      for (const p of periods) {
        if (p.driverId == null || !p.distance) continue;
        const key = `${p.driverId}:${p.date}`;
        distMap.set(key, (distMap.get(key) ?? 0) + (parseFloat(p.distance) || 0));
      }

      // 4. Fleet-average MPG from vehicle utilization
      const vehicleRows = await appPrisma.motiveVehicleUtilization.findMany({
        where: { clerkOrgId: orgId, date: { gte: startDate, lte: endDate } },
        select: { totalDistance: true, totalFuel: true },
      });
      let fleetMiles = 0, fleetFuel = 0;
      for (const v of vehicleRows) {
        fleetMiles += (v.totalDistance as number | null) ?? 0;
        fleetFuel += (v.totalFuel as number | null) ?? 0;
      }
      fleetAvgMpg = fleetFuel > 0 ? fleetMiles / fleetFuel : 0;

      // 5. Aggregate per driver
      agg = new Map<number, DriverAgg>();
      for (const r of driverRows as any[]) {
        if (!r.driverId) continue;
        const ex = agg.get(r.driverId) ?? {
          driverName: `${r.driverFirstName ?? ''} ${r.driverLastName ?? ''}`.trim() || `Driver ${r.driverId}`,
          totalMiles: 0, totalFuel: 0, totalIdleTime: 0, totalDrivingTime: 0, totalIdleFuel: 0,
        };
        ex.totalMiles += distMap.get(`${r.driverId}:${r.date}`) ?? 0;
        ex.totalFuel += (r.drivingFuel ?? 0) + (r.idleFuel ?? 0);
        ex.totalIdleTime += r.idleTime ?? 0;
        ex.totalDrivingTime += r.drivingTime ?? 0;
        ex.totalIdleFuel += r.idleFuel ?? 0;
        agg.set(r.driverId, ex);
      }
    }

    if (agg.size === 0) {
      return { data: [], provider: 'MOTIVE', source, fleetAvgMpg: 0, period: { startDate, endDate } };
    }

    // 3. Unified safety-event stream for the period (perf events + valid
    // speeding, normalized to one shape — a speeding event IS a safety event).
    // Summable per-event source — NOT Motive's daily score — so the safety
    // sub-score rolls up correctly for any window. See safetyScore.ts.
    const safetyEvents = await this._fetchSafetyEvents(orgId, TelematicsProvider.MOTIVE, startDate, endDate);
    const weightedMap = new Map<number, number>();   // weighted event total per driver
    const hardEventsMap = new Map<number, number>(); // count of scored (weighted>0) events
    const hardBreakdownMap = new Map<number, Record<string, number>>(); // count by eventType
    for (const e of safetyEvents) {
      if ((SAFETY_EVENT_WEIGHTS[e.eventType] ?? 0) <= 0) continue; // excluded / non-behavioral / unknown
      weightedMap.set(e.driverId, (weightedMap.get(e.driverId) ?? 0) + weightedEventTotal([e]));
      hardEventsMap.set(e.driverId, (hardEventsMap.get(e.driverId) ?? 0) + 1);
      const bd = hardBreakdownMap.get(e.driverId) ?? {};
      bd[e.eventType] = (bd[e.eventType] ?? 0) + 1;
      hardBreakdownMap.set(e.driverId, bd);
    }


    // 6. Compute scores: 3 levers, cost-led. Idle 0.40 / MPG 0.35 / Safety 0.25.
    // Utilization dropped; old "fuel economy" was a duplicate idle metric (folded
    // into Idle). Safety is per-mile, Motive-weighted (safetyScore.ts).
    const MAX_IDLE_PCT = 50;
    const W_IDLE = 0.40, W_MPG = 0.35, W_SAFETY = 0.25;

    const scored: ScorecardDriver[] = Array.from(agg.entries()).map(([driverId, d]) => {
      const engineOn = d.totalIdleTime + d.totalDrivingTime;
      const idlePct = engineOn > 0 ? (d.totalIdleTime / engineOn) * 100 : 0;
      const avgMpg = d.totalFuel > 0 && d.totalMiles > 0 ? d.totalMiles / d.totalFuel : 0;
      const drivingFuelGal = Math.max(0, d.totalFuel - d.totalIdleFuel);
      const hardEvents = hardEventsMap.get(driverId) ?? 0;
      const hardEventBreakdown = hardBreakdownMap.get(driverId) ?? {};
      const weightedEvents = weightedMap.get(driverId) ?? 0;

      // Sub-scores
      const idleScore = Math.max(0, Math.min(100, (1 - idlePct / MAX_IDLE_PCT) * 100));
      const refMpg = fleetAvgMpg > 0 ? fleetAvgMpg : (avgMpg || 1);
      const mpgScore = Math.max(0, Math.min(100, (avgMpg / refMpg) * 60));
      const safetyScore = safetyScoreFromRate(weightedEvents, d.totalMiles);

      const score = Math.round(
        idleScore * W_IDLE +
        mpgScore * W_MPG +
        safetyScore * W_SAFETY
      );

      const grade =
        score >= 90 ? 'Excellent' :
        score >= 75 ? 'Good' :
        score >= 55 ? 'Fair' :
        score >= 35 ? 'Needs Work' : 'Poor';

      return {
        driverId,
        driverName: d.driverName,
        // Filled in after scoring for Motive orgs; Samsara has no Motive score.
        motiveSafetyScore: null,
        score,
        grade,
        totalMiles: Math.round(d.totalMiles * 100) / 100,
        avgMpg: Math.round(avgMpg * 100) / 100,
        idlePct: Math.round(idlePct * 10) / 10,
        idleFuelGal: Math.round(d.totalIdleFuel * 10) / 10,
        idleTimeMin: Math.round(d.totalIdleTime / 60),
        driveTimeHrs: Math.round((d.totalDrivingTime / 3600) * 10) / 10,
        totalFuelGal: Math.round(d.totalFuel * 10) / 10,
        drivingFuelGal: Math.round(drivingFuelGal * 10) / 10,
        hardEvents,
        hardEventBreakdown,
        subScores: {
          idle: Math.round(idleScore),
          mpg: Math.round(mpgScore),
          safety: Math.round(safetyScore),
        },
      };
    });

    // 7. Attach Motive's own safety score, anchored to the end of the range.
    //    Motive publishes a ROLLING four week score refreshed every Monday, not
    //    a score for an arbitrary window. The refresh that reflects a range's
    //    last days is the one on the day AFTER it ends (the Monday after a
    //    Mon to Sun week), so anchor there: the latest refresh at or before
    //    endDate + 1. This is the same anchor the weekly driver card uses
    //    (weeklyReportBuilder), so the Scorecard page and the card a driver
    //    received show the same Motive number for the same week. Anchoring on
    //    endDate itself showed the PREVIOUS week's refresh (2026-12-01: 5 of 38
    //    drivers differed from their card by 5 to 15 points).
    const motiveSafety = await this.motiveSafetyScoresAsOf(orgId, dayAfter(endDate));
    for (const d of scored) d.motiveSafetyScore = motiveSafety.get(d.driverId) ?? null;

    // 8. Rank by score descending
    scored.sort((a, b) => b.score - a.score);
    scored.forEach((d, i) => { (d as any).rank = i + 1; });

    return {
      data: scored,
      provider: 'MOTIVE',
      source,
      reportWindows: coverage?.windows ?? undefined,
      fleetAvgMpg: Math.round(fleetAvgMpg * 100) / 100,
      period: { startDate, endDate },
    };
  }

  /**
   * Aggregate per-driver totals from ingested Motive report rows for the tiled
   * windows. Times in the report are MINUTES; the scorer expects SECONDS (API
   * convention), so convert here. Drivers whose name did not resolve to a
   * motiveDriverId get a stable negative synthetic id so they still appear on
   * the card (the ingest log lists them for follow-up).
   */

  /**
   * Motive's own safety score per driver, as of a date: the latest stored
   * refresh at or before it. Motive's score is a rolling four week window
   * refreshed weekly, so there is no such thing as a score "for" an arbitrary
   * range; this is the value Motive itself would show on that date.
   */

  /**
   * Does this org forbid serving driver figures from the API?
   *
   * Where it does, a range with no report coverage yields NOTHING rather than
   * API rows. The Motive API under-counts low speed driving and inflates idle
   * on yard trucks by 20 to 30 points, so a silent fallback puts a wrong number
   * in front of a customer with nothing on screen to say it is wrong. Empty and
   * explained beats confident and false.
   */
  private async requiresReportBackedDrivers(orgId: string): Promise<boolean> {
    const s = await getAppPrisma().organizationSettings.findUnique({
      where: { clerkOrgId: orgId },
      select: { requireReportBackedDriverData: true },
    });
    return s?.requireReportBackedDriverData === true;
  }

  private async motiveSafetyScoresAsOf(orgId: string, asOf: string): Promise<Map<number, number>> {
    const rows = await getAppPrisma().motiveScorecardSummary.findMany({
      // A 0 is Motive saying it has no score for that driver yet, so it must not
      // win over an older real score or be shown as the driver's number. See
      // lib/motiveSafetyScore.ts.
      where: { clerkOrgId: orgId, date: { lte: asOf }, score: SCORED_ROWS_ONLY },
      select: { driverId: true, date: true, score: true },
      orderBy: { date: 'desc' },
    });
    const out = new Map<number, number>();
    for (const r of rows) {
      if (r.driverId == null || r.score == null) continue;
      if (!out.has(r.driverId)) out.set(r.driverId, r.score); // date-desc, so first wins
    }
    return out;
  }

  private async aggregateMotiveReport(
    orgId: string,
    coverage: ReportCoverage
  ): Promise<{ agg: Map<number, { driverName: string; totalMiles: number; totalFuel: number; totalIdleTime: number; totalDrivingTime: number; totalIdleFuel: number }>; fleetAvgMpg: number }> {
    const appPrisma = getAppPrisma();
    const rows = await appPrisma.motiveReportDriverFuelPerformance.findMany({
      where: {
        clerkOrgId: orgId,
        OR: coverage.windows.map((w) => ({ windowStart: w.windowStart, windowEnd: w.windowEnd })),
      },
      select: {
        motiveDriverId: true, driverName: true, driverNormalizedName: true,
        totalDistanceMi: true, totalFuelGal: true, idlingTimeMin: true, drivingTimeMin: true, idledFuelGal: true,
      },
    });
    const agg = new Map<number, { driverName: string; totalMiles: number; totalFuel: number; totalIdleTime: number; totalDrivingTime: number; totalIdleFuel: number }>();
    let fleetMiles = 0, fleetFuel = 0;
    for (const r of rows) {
      const id = r.motiveDriverId ?? syntheticDriverId(r.driverNormalizedName);
      const ex = agg.get(id) ?? {
        driverName: r.driverName, totalMiles: 0, totalFuel: 0, totalIdleTime: 0, totalDrivingTime: 0, totalIdleFuel: 0,
      };
      ex.totalMiles += r.totalDistanceMi ?? 0;
      ex.totalFuel += r.totalFuelGal ?? 0;
      ex.totalIdleTime += (r.idlingTimeMin ?? 0) * 60;
      ex.totalDrivingTime += (r.drivingTimeMin ?? 0) * 60;
      ex.totalIdleFuel += r.idledFuelGal ?? 0;
      agg.set(id, ex);
      fleetMiles += r.totalDistanceMi ?? 0;
      fleetFuel += r.totalFuelGal ?? 0;
    }
    return { agg, fleetAvgMpg: fleetFuel > 0 ? fleetMiles / fleetFuel : 0 };
  }

  /**
   * Per-driver safety sub-score for an arbitrary set of period windows (used by
   * the Month-over-Month / Week-over-Week trend grids so their safety is the
   * SAME per-mile, Motive-weighted metric as the headline scorecard — just
   * bucketed per period). One batched call; same helpers as the headline.
   * Returns { [periodKey]: { [driverId]: 0–100 } }.
   */
  async getDriverSafetyByPeriod(
    orgId: string,
    periods: { key: string; startDate: string; endDate: string }[]
  ): Promise<Record<string, Record<number, number>>> {
    if (periods.length === 0) return {};
    // Resolve provider up-front so it can be in the cache key — otherwise
    // a provider switch returns stale per-period data for up to CACHE_TTL_SECS.
    const cacheKey = await this.safetyByPeriodKey(orgId, periods);
    if (!cacheKey) return {};
    return cacheGetOrSet(cacheKey, CACHE_TTL_SECS, () => this._fetchDriverSafetyByPeriod(orgId, periods));
  }

  private async _fetchDriverSafetyByPeriod(
    orgId: string,
    periods: { key: string; startDate: string; endDate: string }[]
  ): Promise<Record<string, Record<number, number>>> {
    const provider = await this.resolveProvider(orgId);
    {
      const appPrisma = getAppPrisma();

      const minStart = periods.reduce((m, p) => (p.startDate < m ? p.startDate : m), periods[0].startDate);
      const maxEnd = periods.reduce((m, p) => (p.endDate > m ? p.endDate : m), periods[0].endDate);

      // Per driver → per date → { weighted events, miles }
      const byDriver = new Map<number, Map<string, { w: number; mi: number }>>();
      const bump = (did: number, date: string, w: number, mi: number) => {
        let m = byDriver.get(did);
        if (!m) { m = new Map(); byDriver.set(did, m); }
        const e = m.get(date) ?? { w: 0, mi: 0 };
        e.w += w; e.mi += mi;
        m.set(date, e);
      };

      if (provider === TelematicsProvider.SAMSARA) {
        // Samsara: miles come from samsara_driver_fuel_energy (per-driver-per-day);
        // safety events from samsara_safety_events (mapped to Motive eventType space).
        const [safetyEvents, fuelRows] = await Promise.all([
          this._fetchSafetyEvents(orgId, provider, minStart, maxEnd),
          appPrisma.samsaraDriverFuelEnergy.findMany({
            where: { clerkOrgId: orgId, date: { gte: minStart, lte: maxEnd } },
            select: { driverId: true, date: true, totalDistanceMiles: true },
          }),
        ]);
        for (const ev of safetyEvents) {
          if (!SAFETY_EVENT_WEIGHTS[ev.eventType]) continue;
          bump(ev.driverId, ev.date, weightedEventTotal([ev]), 0);
        }
        for (const f of fuelRows) {
          const did = Number(f.driverId);
          if (!Number.isFinite(did) || !f.totalDistanceMiles) continue;
          bump(did, f.date, 0, f.totalDistanceMiles);
        }
      } else {
        // Motive: same unified safety-event stream as the headline scorecard
        // (perf events + valid speeding) so MoM/WoW safety stays consistent.
        const [safetyEvents, drivingPeriods, utilRows] = await Promise.all([
          this._fetchSafetyEvents(orgId, provider, minStart, maxEnd),
          appPrisma.motiveDrivingPeriod.findMany({
            where: { clerkOrgId: orgId, date: { gte: minStart, lte: maxEnd }, driverId: { not: null } },
            select: { driverId: true, date: true, distance: true },
          }),
          // Mirror the headline scorecard exactly: miles are only counted on
          // (driver, date) pairs that have a driver-utilization record.
          appPrisma.motiveDriverUtilization.findMany({
            where: { clerkOrgId: orgId, date: { gte: minStart, lte: maxEnd } },
            select: { driverId: true, date: true },
          }),
        ]);
        const utilDates = new Set(
          utilRows.filter((u: { driverId: number | null }) => u.driverId != null)
            .map((u: { driverId: number | null; date: string }) => `${u.driverId}|${u.date}`),
        );
        for (const ev of safetyEvents) {
          if (!SAFETY_EVENT_WEIGHTS[ev.eventType]) continue;
          bump(ev.driverId, ev.date, weightedEventTotal([ev]), 0);
        }
        for (const p of drivingPeriods) {
          if (p.driverId == null || !p.distance) continue;
          if (!utilDates.has(`${Number(p.driverId)}|${p.date}`)) continue;
          bump(Number(p.driverId), p.date, 0, parseFloat(p.distance) || 0);
        }
      }

      const out: Record<string, Record<number, number>> = {};
      for (const per of periods) {
        const map: Record<number, number> = {};
        for (const [did, dateMap] of byDriver) {
          let w = 0, mi = 0;
          for (const [date, e] of dateMap) {
            if (date >= per.startDate && date <= per.endDate) { w += e.w; mi += e.mi; }
          }
          if (mi > 0 || w > 0) map[did] = Math.round(safetyScoreFromRate(w, mi));
        }
        out[per.key] = map;
      }
      return out;
    }
  }

  // ---------------------------------------------------------------------------
  // Private: Samsara scorecard
  // ---------------------------------------------------------------------------

  /**
   * Samsara driver scorecard — mirrors the Motive scorecard structurally so the
   * frontend doesn't branch on provider. Same 3-lever math (Idle 40 / MPG 35 /
   * Safety 25). Data sources:
   *   - samsara_driver_fuel_energy: miles, fuel, engine run / idle time (ms)
   *   - samsara_safety_events: behaviorLabel → mapped to Motive eventType space
   *   - samsara_vehicle_utilization: fleet-average MPG
   *
   * Driver names come from samsara_drivers (synced separately) via operator_id
   * lookup. Idle fuel per driver is not available from the API — left as 0/null.
   */
  private async _fetchDriverScorecardSamsara(
    orgId: string,
    startDate: string,
    endDate: string
  ): Promise<DriverScorecardResponse> {
    const appPrisma = getAppPrisma();

    // 1. Per-driver-per-day fuel-energy rows (mirrors Motive's driverUtilization step)
    const driverRows = await appPrisma.samsaraDriverFuelEnergy.findMany({
      where: { clerkOrgId: orgId, date: { gte: startDate, lte: endDate } },
      select: {
        driverId: true,
        driverName: true,
        date: true,
        totalDistanceMiles: true,
        totalFuelUsedGallons: true,
        engineIdleFuelGallons: true,
        engineRunTimeMs: true,
        engineIdleTimeMs: true,
      },
    });

    if (driverRows.length === 0) {
      return { data: [], provider: 'SAMSARA', source: 'SAMSARA_API', fleetAvgMpg: 0, period: { startDate, endDate } };
    }

    // 2. Driver name lookup (fall back to whatever's on the fuel-energy row)
    const driverIds = Array.from(new Set(driverRows.map(r => r.driverId)));
    const driverRoster = driverIds.length > 0
      ? await appPrisma.samsaraDriver.findMany({
          where: { clerkOrgId: orgId, samsaraDriverId: { in: driverIds } },
          select: { samsaraDriverId: true, firstName: true, lastName: true, name: true },
        })
      : [];
    const nameById = new Map(driverRoster.map(d => [d.samsaraDriverId, d]));

    // 3. Unified safety-event stream (behaviorLabel mapped to Motive eventType space)
    const safetyEvents = await this._fetchSafetyEvents(orgId, TelematicsProvider.SAMSARA, startDate, endDate);
    const weightedMap = new Map<number, number>();
    const hardEventsMap = new Map<number, number>();
    const hardBreakdownMap = new Map<number, Record<string, number>>();
    for (const e of safetyEvents) {
      if ((SAFETY_EVENT_WEIGHTS[e.eventType] ?? 0) <= 0) continue;
      weightedMap.set(e.driverId, (weightedMap.get(e.driverId) ?? 0) + weightedEventTotal([e]));
      hardEventsMap.set(e.driverId, (hardEventsMap.get(e.driverId) ?? 0) + 1);
      const bd = hardBreakdownMap.get(e.driverId) ?? {};
      bd[e.eventType] = (bd[e.eventType] ?? 0) + 1;
      hardBreakdownMap.set(e.driverId, bd);
    }

    // 4. Fleet-average MPG from vehicle utilization (same as Motive path)
    const vehicleRows = await appPrisma.samsaraVehicleUtilization.findMany({
      where: { clerkOrgId: orgId, date: { gte: startDate, lte: endDate } },
      select: { distanceMiles: true, fuelGallons: true },
    });
    let fleetMiles = 0, fleetFuel = 0;
    for (const v of vehicleRows) {
      fleetMiles += v.distanceMiles ?? 0;
      fleetFuel += v.fuelGallons ?? 0;
    }
    const fleetAvgMpg = fleetFuel > 0 ? fleetMiles / fleetFuel : 0;

    // 5. Aggregate per driver. Time is stored in ms; convert to seconds so the
    // same display-unit math (idleTimeMin = total/60, driveTimeHrs = total/3600)
    // works identically to the Motive path which stores seconds.
    const agg = new Map<number, {
      driverName: string; totalMiles: number; totalFuel: number;
      totalIdleTime: number; totalDrivingTime: number; totalIdleFuel: number;
    }>();

    for (const r of driverRows) {
      const driverIdNum = Number(r.driverId);
      if (!Number.isFinite(driverIdNum)) continue;

      const roster = nameById.get(r.driverId);
      const displayName =
        (roster?.firstName || roster?.lastName)
          ? `${roster.firstName ?? ''} ${roster.lastName ?? ''}`.trim()
          : roster?.name?.trim()
          || r.driverName?.trim()
          || `Driver ${r.driverId}`;

      const runMs = r.engineRunTimeMs != null ? Number(r.engineRunTimeMs) : 0;
      const idleMs = r.engineIdleTimeMs != null ? Number(r.engineIdleTimeMs) : 0;
      const drivingMs = Math.max(0, runMs - idleMs);
      const idleSec = idleMs / 1000;
      const drivingSec = drivingMs / 1000;

      const ex = agg.get(driverIdNum) ?? {
        driverName: displayName,
        totalMiles: 0, totalFuel: 0, totalIdleTime: 0, totalDrivingTime: 0, totalIdleFuel: 0,
      };
      ex.totalMiles += r.totalDistanceMiles ?? 0;
      ex.totalFuel += r.totalFuelUsedGallons ?? 0;
      ex.totalIdleTime += idleSec;
      ex.totalDrivingTime += drivingSec;
      ex.totalIdleFuel += r.engineIdleFuelGallons ?? 0;
      agg.set(driverIdNum, ex);
    }

    // 6. Score — same weights/formula as Motive path.
    const MAX_IDLE_PCT = 50;
    const W_IDLE = 0.40, W_MPG = 0.35, W_SAFETY = 0.25;

    const scored: ScorecardDriver[] = Array.from(agg.entries()).map(([driverId, d]) => {
      const engineOn = d.totalIdleTime + d.totalDrivingTime;
      const idlePct = engineOn > 0 ? (d.totalIdleTime / engineOn) * 100 : 0;
      const avgMpg = d.totalFuel > 0 && d.totalMiles > 0 ? d.totalMiles / d.totalFuel : 0;
      const drivingFuelGal = Math.max(0, d.totalFuel - d.totalIdleFuel);
      const hardEvents = hardEventsMap.get(driverId) ?? 0;
      const hardEventBreakdown = hardBreakdownMap.get(driverId) ?? {};
      const weightedEvents = weightedMap.get(driverId) ?? 0;

      const idleScore = Math.max(0, Math.min(100, (1 - idlePct / MAX_IDLE_PCT) * 100));
      const refMpg = fleetAvgMpg > 0 ? fleetAvgMpg : (avgMpg || 1);
      const mpgScore = Math.max(0, Math.min(100, (avgMpg / refMpg) * 60));
      const safetyScore = safetyScoreFromRate(weightedEvents, d.totalMiles);

      const score = Math.round(
        idleScore * W_IDLE +
        mpgScore * W_MPG +
        safetyScore * W_SAFETY
      );

      const grade =
        score >= 90 ? 'Excellent' :
        score >= 75 ? 'Good' :
        score >= 55 ? 'Fair' :
        score >= 35 ? 'Needs Work' : 'Poor';

      return {
        driverId,
        driverName: d.driverName,
        // Filled in after scoring for Motive orgs; Samsara has no Motive score.
        motiveSafetyScore: null,
        score,
        grade,
        totalMiles: Math.round(d.totalMiles * 100) / 100,
        avgMpg: Math.round(avgMpg * 100) / 100,
        idlePct: Math.round(idlePct * 10) / 10,
        idleFuelGal: Math.round(d.totalIdleFuel * 10) / 10,
        idleTimeMin: Math.round(d.totalIdleTime / 60),
        driveTimeHrs: Math.round((d.totalDrivingTime / 3600) * 10) / 10,
        totalFuelGal: Math.round(d.totalFuel * 10) / 10,
        drivingFuelGal: Math.round(drivingFuelGal * 10) / 10,
        hardEvents,
        hardEventBreakdown,
        subScores: {
          idle: Math.round(idleScore),
          mpg: Math.round(mpgScore),
          safety: Math.round(safetyScore),
        },
      };
    });

    scored.sort((a, b) => b.score - a.score);
    scored.forEach((d, i) => { (d as any).rank = i + 1; });

    return { data: scored, provider: 'SAMSARA', source: 'SAMSARA_API', fleetAvgMpg: Math.round(fleetAvgMpg * 100) / 100, period: { startDate, endDate } };
  }
}

// ---------------------------------------------------------------------------
// Scorecard types (backend-only)
// ---------------------------------------------------------------------------

export interface ScorecardDriver {
  driverId: number;
  driverName: string;
  rank?: number;
  /**
   * Motive's OWN rolling four week safety score, as Motive reports it, anchored
   * to the end of the requested range. This is the score the dashboard shows,
   * because the dashboard has to reconcile against Motive. Null when Motive has
   * no score for that driver.
   */
  motiveSafetyScore: number | null;
  /**
   * Our cost-led composite (idle 40 / MPG 35 / safety 25). Retained for ranking
   * and for anything that needs a single cost signal, but it is NOT shown to
   * users as "the score": it is not Motive's number and cannot be reconciled
   * against Motive, which is exactly how it came to be mistaken for a safety
   * score on the weekly report.
   */
  score: number;
  grade: string;
  totalMiles: number;
  avgMpg: number;
  idlePct: number;
  idleFuelGal: number;
  idleTimeMin: number;
  driveTimeHrs: number;
  totalFuelGal: number;
  drivingFuelGal: number;
  hardEvents: number;
  hardEventBreakdown: Record<string, number>; // count keyed by Motive event_type
  subScores: { idle: number; mpg: number; safety: number };
}

/**
 * Where the idle/MPG figures came from. MOTIVE_REPORT = Motive's dashboard
 * "Driver Fuel Performance" export (source of truth per Motive support);
 * MOTIVE_API = v2/driver_utilization fallback when no report covers the range.
 */
export type ScorecardSource = 'MOTIVE_REPORT' | 'MOTIVE_API' | 'SAMSARA_API' | 'NO_REPORT_COVERAGE';

export interface DriverScorecardResponse {
  data: ScorecardDriver[];
  provider: string | null;
  source?: ScorecardSource;
  /** The ingested report windows that tiled the period (MOTIVE_REPORT only). */
  reportWindows?: Array<{ windowStart: string; windowEnd: string }>;
  fleetAvgMpg: number;
  period: { startDate: string; endDate: string };
}

/** Stable negative id for a report driver whose name did not match a Motive user. */
export function syntheticDriverId(normalizedName: string): number {
  let h = 2166136261;
  for (let i = 0; i < normalizedName.length; i++) {
    h ^= normalizedName.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return -((h % 2_000_000_000) + 1);
}
