'use client';

import { useQuery } from '@tanstack/react-query';
import { decodeVehicleRows, isCompactVehicleUtilization, type CompactVehicleUtilization } from '@/lib/compactUtilization';
import { useOrganization } from '@clerk/nextjs';
import { useApiClient } from './useApiClient';
import type { RepairUnitSummary } from '@/features/fleet/components/RepairBreakdown';

// --- Shared Types ---

export type BrandColorPreset =
  | 'KERRY_GOLD' | 'ROYAL_BLUE' | 'NAVY' | 'TEAL' | 'FOREST'
  | 'BURGUNDY' | 'AMBER' | 'VIOLET' | 'SLATE_BRAND' | 'COPPER';

export type OrgSettings = {
  tracksDrivers: boolean;
  telematicsProvider: 'MOTIVE' | 'SAMSARA' | null;
  contractStartDate: string | null;
  serviceRequestUrl: string | null;
  contractTermYears: number | null;
  telematicsDashboardUrl: string | null;
  telematicsDashboardUsername: string | null;
  telematicsDashboardPassword: string | null;
  brandColorPreset: BrandColorPreset | null;
  dieselPricePerGallon: number | null;
  hasWhiparound: boolean;
  /**
   * Newest day we hold a Motive dashboard report file for (YYYY-MM-DD), or null.
   * Date ranges are clamped to this: asking for a day with no report drops the
   * whole range to the API, which inflates idle on yard trucks.
   */
  reportCoverageThrough: string | null;
  /** Oldest day we hold a Motive report file for (YYYY-MM-DD), or null. */
  reportCoverageFrom: string | null;
  /** True where driver figures may only come from the Motive report. */
  requireReportBackedDriverData: boolean;
};

export type VehicleUtilization = {
  vehicleId: number;
  vehicleNumber: string | null;
  vin: string | null;
  date: string;
  totalDistance: number | null; // miles
  idleTime: number | null;      // seconds
  drivingTime: number | null;   // seconds
  totalFuel: number | null;     // gallons
  idleFuel: number | null;      // gallons
  drivingFuel: number | null;   // gallons
};

export type DriverUtilization = {
  driverId: number;
  driverFirstName: string | null;
  driverLastName: string | null;
  date: string;
  utilization: number | null;
  drivingTime: number | null;   // seconds
  idleTime: number | null;      // seconds
  drivingFuel: number | null;
  idleFuel: number | null;
  totalDistance?: number | null;
};

export type FleetUnit = {
  servicePlanId: string;
  repairUnitNumber: string | null;
  matchType: string;
  repairVin: string | null;
  telematicsVin: string | null;
  unitType: UnitType | null;
  telematics: unknown | null;
  repair: unknown | null;
  lastSyncedAt: string | null;
};

export type FleetUnitsResponse = {
  units: FleetUnit[];
  total: number;
};

export type SafetyEvent = {
  samsaraId: string;
  behaviorLabel: string;
  severity: string | null;
  maxValue: number | null;
  time: string;
  eventDate: string;
  driverName: string | null;
  lat: number | null;
  lon: number | null;
};

export type UnitDetailResponse = {
  servicePlan: {
    id: string;
    repairUnitNumber: string | null;
    matchType: string;
    repairVin: string | null;
    telematicsVin: string | null;
    lastSyncedAt: string | null;
  };
  unitInfo: {
    unitId: string;
    unitNumber: string | null;
    vin: string | null;
    make: string | null;
    model: string | null;
    year: number | null;
    licensePlate: string | null;
    customerId: string;
  } | null;
  liveStats: {
    odometerMiles: number | null;
    engineHours: number | null;
    capturedAt: string | null;
  } | null;
  telematics: {
    history: VehicleUtilization[];
    hasData: boolean;
  };
  safetyEvents: SafetyEvent[];
  repairs: {
    history: Array<{
      revenue_detail_id: string;
      invoice_date: string;
      invoice_number: string | null;
      repair_order: string | null;
      line_code: string | null;
      parts_description: string | null;
      labor_description: string | null;
      component?: string | null;
      system?: string | null;
      line_amt: number | null;
      tax_amt: number | null;
      customer: string | null;
    }>;
    hasData: boolean;
  };
};

export type ScorecardDriver = {
  driverId: number;
  driverName: string;
  rank: number;
  /**
   * Motive's OWN rolling four week safety score, as Motive reports it, anchored
   * to the end of the requested range. This is what the dashboard displays, so
   * the figures reconcile against Motive. Null when Motive has no score.
   */
  motiveSafetyScore: number | null;
  /** Our internal cost composite. Not displayed: it cannot be reconciled in Motive. */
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
  hardEventBreakdown?: Record<string, number>; // count keyed by Motive event_type
  subScores: { idle: number; mpg: number; safety: number };
};

export type DriverScorecardResponse = {
  data: ScorecardDriver[];
  /**
   * Where the figures came from. NO_REPORT_COVERAGE means this customer only
   * accepts Motive dashboard report data for drivers and no report covers the
   * requested range, so NOTHING was served rather than falling back to the API.
   */
  source?: 'MOTIVE_REPORT' | 'MOTIVE_API' | 'SAMSARA_API' | 'NO_REPORT_COVERAGE';
  provider: string | null;
  fleetAvgMpg: number;
  period: { startDate: string; endDate: string };
};

export type RepairsResponse = {
  customer?: {
    klOrgId: string;
    customerName: string;
    contractStartDate: string;
  };
  period?: {
    from: string;
    to: string;
  };
  units: RepairUnitSummary[];
  summary: {
    unitCount: number;
    invoiceCount: number;
    lineRowCount: number;
    total: number;
    tax: number;
  };
};

// --- Query Keys ---

// --- Whip Around types ---

/** Linked inspection row for defect detail (same org, whiparoundId === defect.inspectionId). */
export type WhiparoundInspectionSummary = {
  whiparoundId: number;
  driverName: string | null;
  inspectedAt: string;
  durationSec: number | null;
  passed: boolean | null;
  pdfUrl: string | null;
};

export type WhiparoundDefect = {
  id: string;
  whiparoundId: number;
  defectRef: string | null;
  inspectionId: number | null;
  assetId: number | null;
  assetName: string | null;
  teamId: number | null;
  teamName: string | null;
  driverName: string | null;
  defectName: string | null;
  description: string | null;
  status: string | null;
  defectPriority: string | null;
  defectType: string | null;
  severity: string | null;
  repeatedTimes: number | null;
  assignee: string | null;
  workOrder: string | null;
  defectSource: string | null;
  createdBy: string | null;
  defectCreatedAt: string | null;
  defectUpdatedAt: string | null;
  /** Present when API joins `whiparound_inspections` for `inspectionId`. */
  inspection?: WhiparoundInspectionSummary | null;
};

export type WhiparoundDefectsResponse = {
  defects: WhiparoundDefect[];
  total: number;
  limit: number;
  offset: number;
  statusCounts: Record<string, number>;
};

export type WhiparoundInspectionDefect = {
  id: string;
  whiparoundId: number;
  defectRef: string | null;
  inspectionId: number | null;
  defectName: string | null;
  description: string | null;
  status: string | null;
  defectPriority: string | null;
  defectType: string | null;
  assetName: string | null;
};

export type WhiparoundInspection = {
  id: string;
  whiparoundId: number;
  driverId: number | null;
  driverName: string | null;
  assetId: number | null;
  /** Unit name resolved from defects on the same asset; null if the asset never had one. */
  assetName: string | null;
  teamId: number | null;
  formId: number | null;
  completion: string | null;
  passed: boolean | null;
  pdfUrl: string | null;
  durationSec: number | null;
  inspectedAt: string;
  endedOnDeviceAt: string | null;
  defects: WhiparoundInspectionDefect[];
};

export type WhiparoundInspectionsResponse = {
  inspections: WhiparoundInspection[];
  total: number;
  limit: number;
  offset: number;
};

export type WhiparoundSyncStatus = {
  configured: boolean;
  status?: string;
  lastSyncAt: string | null;
  lastError: string | null;
  updatedAt?: string;
};

// --- Query Keys ---

export const keys = {
  orgSettings: (orgId: string | undefined) =>
    ['org-settings', orgId] as const,
  fleetUnits: (orgId: string | undefined) =>
    ['fleet-units', orgId] as const,
  vehicleUtilization: (orgId: string | undefined, startDate?: string, endDate?: string) =>
    ['vehicle-utilization', orgId, startDate, endDate] as const,
  driverUtilization: (orgId: string | undefined, startDate?: string, endDate?: string) =>
    ['driver-utilization', orgId, startDate, endDate] as const,
  repairs: (orgId: string | undefined, from?: string, to?: string) =>
    ['repairs', orgId, from, to] as const,
  unitDetail: (orgId: string | undefined, vin: string) =>
    ['unit-detail', orgId, vin] as const,
  servicePlan: (orgId: string) =>
    ['service-plan', orgId] as const,
  driverScorecard: (orgId: string | undefined, startDate?: string, endDate?: string) =>
    ['driver-scorecard', orgId, startDate, endDate] as const,
  driverSafetyByPeriod: (orgId: string | undefined, sig: string) =>
    ['driver-safety-by-period', orgId, sig] as const,
  whiparoundDefects: (orgId: string | undefined, filters?: Record<string, string>) =>
    ['whiparound-defects', orgId, filters] as const,
  whiparoundInspections: (orgId: string | undefined, filters?: Record<string, string>) =>
    ['whiparound-inspections', orgId, filters] as const,
  whiparoundSyncStatus: (orgId: string | undefined) =>
    ['whiparound-sync-status', orgId] as const,
};

// --- Hooks ---

export function useOrgSettingsQuery() {
  const { getApi } = useApiClient();
  const { organization } = useOrganization();
  return useQuery({
    queryKey: keys.orgSettings(organization?.id),
    queryFn: async (): Promise<OrgSettings> => {
      const api = await getApi();
      return api.get<OrgSettings>('/org/settings');
    },
    enabled: !!organization?.id,
  });
}

export function useFleetUnitsQuery() {
  const { getApi } = useApiClient();
  const { organization } = useOrganization();
  return useQuery({
    queryKey: keys.fleetUnits(organization?.id),
    queryFn: async (): Promise<FleetUnitsResponse> => {
      const api = await getApi();
      return api.get<FleetUnitsResponse>('/fleet/units');
    },
    enabled: !!organization?.id,
  });
}

/**
 * Normalized vehicle utilization — provider-agnostic.
 * The backend TelematicsService routes to the correct provider table.
 * Optional date params filter server-side; omit for all-time data (backend returns all records).
 */
export function useVehicleUtilizationQuery(
  startDate?: string,
  endDate?: string
) {
  const { getApi } = useApiClient();
  const { organization } = useOrganization();
  return useQuery({
    queryKey: keys.vehicleUtilization(organization?.id, startDate, endDate),
    queryFn: async (): Promise<VehicleUtilization[]> => {
      const api = await getApi();
      const params = new URLSearchParams();
      if (startDate) params.set('startDate', startDate);
      if (endDate) params.set('endDate', endDate);
      // Compact form: about a third of the bytes, decoded to the same rows.
      params.set('format', 'compact');
      const resp = await api.get<{ data: VehicleUtilization[] } | CompactVehicleUtilization>(
        `/telematics/normalized/vehicle-utilization?${params.toString()}`
      );
      return isCompactVehicleUtilization(resp) ? decodeVehicleRows(resp) : resp.data;
    },
    enabled: !!organization?.id,
  });
}

/**
 * Normalized driver utilization — provider-agnostic.
 */
export function useDriverUtilizationQuery(
  enabled = true,
  startDate?: string,
  endDate?: string
) {
  const { getApi } = useApiClient();
  const { organization } = useOrganization();
  return useQuery({
    queryKey: keys.driverUtilization(organization?.id, startDate, endDate),
    queryFn: async (): Promise<DriverUtilization[]> => {
      const api = await getApi();
      const params = new URLSearchParams();
      if (startDate) params.set('startDate', startDate);
      if (endDate) params.set('endDate', endDate);
      const qs = params.toString() ? `?${params.toString()}` : '';
      const resp = await api.get<{ data: DriverUtilization[]; provider: string }>(
        `/telematics/normalized/driver-utilization${qs}`
      );
      return resp.data;
    },
    enabled: !!organization?.id && enabled,
  });
}

export function useRepairsQuery(from?: string, to?: string) {
  const { getApi } = useApiClient();
  const { organization } = useOrganization();
  return useQuery({
    queryKey: keys.repairs(organization?.id, from, to),
    queryFn: async (): Promise<RepairsResponse> => {
      const api = await getApi();
      const params = new URLSearchParams();
      if (from) params.set('from', from);
      if (to) params.set('to', to);
      const qs = params.toString();
      return api.get<RepairsResponse>(`/repairs${qs ? `?${qs}` : ''}`);
    },
    enabled: !!organization?.id,
  });
}

export function useUnitDetailQuery(vin: string) {
  const { getApi } = useApiClient();
  const { organization } = useOrganization();
  return useQuery({
    queryKey: keys.unitDetail(organization?.id, vin),
    queryFn: async (): Promise<UnitDetailResponse> => {
      const api = await getApi();
      return api.get<UnitDetailResponse>(`/fleet/units/${vin}`);
    },
    enabled: !!organization?.id && !!vin,
  });
}

export type UnitType = 'TRACTOR' | 'TRAILER' | 'SWITCHER' | 'BOX_TRUCK' | 'AUTO' | 'MISC';

export type ServicePlanUnit = {
  id: string;
  repairUnitId: string;
  repairUnitNumber: string | null;
  repairVin: string | null;
  telematicsVin: string | null;
  telematicsVehicleId: string | null;
  customUnitName: string | null;
  unitType: UnitType | null;
  isTelematicsOnly: boolean;
  isIncluded: boolean;
  isConfirmed: boolean;
  matchType: 'AUTO' | 'MANUAL' | 'UNMATCHED';
  matchConfidence: number | null;
  notes: string | null;
  telematicsData?: {
    vehicleNumber: string;
    lastDataDate: string;
    hasTelematicsData: boolean;
  } | null;
  suggestedMatch?: {
    telematicsVin: string;
    vehicleNumber: string;
  } | null;
};

export type ServicePlanSummary = {
  total: number;
  matched: number;
  unmatched: number;
  fromRepair: number;
  fromTelematicsOnly: number;
  withTelematicsData: number;
  unmatchedFromRepair: number;
  unmatchedFromTelematics: number;
  autoMatched: number;
  manualMatched: number;
  confirmed: number;
  excluded: number;
  included: number;
};

export function useServicePlanQuery() {
  const { getApi } = useApiClient();
  const { organization } = useOrganization();
  return useQuery({
    queryKey: keys.servicePlan(organization?.id ?? ''),
    queryFn: async () => {
      const api = await getApi();
      return api.get<{ units: ServicePlanUnit[]; summary: ServicePlanSummary }>(
        '/admin/service-plan/units?pageSize=50000'
      );
    },
    enabled: !!organization?.id,
  });
}

export function useServicePlanSummaryQuery() {
  const { getApi } = useApiClient();
  const { organization } = useOrganization();
  return useQuery({
    queryKey: ['service-plan-summary', organization?.id],
    queryFn: async () => {
      const api = await getApi();
      return api.get<{ units: ServicePlanUnit[]; summary: ServicePlanSummary }>(
        '/admin/service-plan/units?pageSize=1&page=1'
      );
    },
    enabled: !!organization?.id,
  });
}

/**
 * Driver scorecard — weighted composite score per driver for the given date range.
 * Provider-agnostic: backend normalizes Motive and Samsara into the same shape.
 */
export function useDriverScorecardQuery(
  enabled = true,
  startDate?: string,
  endDate?: string
) {
  const { getApi } = useApiClient();
  const { organization } = useOrganization();
  return useQuery({
    queryKey: keys.driverScorecard(organization?.id, startDate, endDate),
    queryFn: async (): Promise<DriverScorecardResponse> => {
      const api = await getApi();
      const params = new URLSearchParams();
      if (startDate) params.set('startDate', startDate);
      if (endDate) params.set('endDate', endDate);
      const qs = params.toString() ? `?${params.toString()}` : '';
      return api.get<DriverScorecardResponse>(`/telematics/normalized/driver-scorecard${qs}`);
    },
    enabled: !!organization?.id && enabled,
  });
}

/** { [periodKey]: { [driverId]: 0–100 } } — per-period safety sub-score. */
export type DriverSafetyByPeriod = Record<string, Record<number, number>>;

/**
 * Per-driver safety sub-score for a set of period windows (MoM/WoW grids).
 * Same per-mile, Motive-weighted metric as the headline scorecard.
 */
export function useDriverSafetyByPeriodQuery(
  enabled: boolean,
  periods: { key: string; startDate: string; endDate: string }[],
) {
  const { getApi } = useApiClient();
  const { organization } = useOrganization();
  const sig = periods.map(p => p.key).join(',');
  return useQuery({
    queryKey: keys.driverSafetyByPeriod(organization?.id, sig),
    queryFn: async (): Promise<DriverSafetyByPeriod> => {
      const api = await getApi();
      return api.post<DriverSafetyByPeriod>(
        '/telematics/normalized/driver-safety-by-period',
        { periods },
      );
    },
    enabled: !!organization?.id && enabled && periods.length > 0,
  });
}

// --- Whip Around hooks ---

export function useWhiparoundDefects(
  filters: {
    status?: string;
    teamId?: string;
    defectType?: string;
    priority?: string;
    search?: string;
    limit?: number;
    offset?: number;
  } = {}
) {
  const { getApi } = useApiClient();
  const { organization } = useOrganization();

  return useQuery({
    queryKey: keys.whiparoundDefects(organization?.id, filters as Record<string, string>),
    queryFn: async (): Promise<WhiparoundDefectsResponse> => {
      const api = await getApi();
      const params = new URLSearchParams();
      if (filters.status) params.set('status', filters.status);
      if (filters.teamId) params.set('teamId', filters.teamId);
      if (filters.defectType) params.set('defectType', filters.defectType);
      if (filters.priority) params.set('priority', filters.priority);
      if (filters.search) params.set('search', filters.search);
      if (filters.limit) params.set('limit', String(filters.limit));
      if (filters.offset) params.set('offset', String(filters.offset));
      const qs = params.toString() ? `?${params.toString()}` : '';
      return api.get<WhiparoundDefectsResponse>(`/whiparound/defects${qs}`);
    },
    enabled: !!organization?.id,
    staleTime: 5 * 60 * 1000, // 5 min
  });
}

export function useWhiparoundInspections(
  filters: {
    from?: string;
    to?: string;
    assetId?: string;
    passed?: boolean;
    limit?: number;
    offset?: number;
  } = {}
) {
  const { getApi } = useApiClient();
  const { organization } = useOrganization();

  return useQuery({
    queryKey: keys.whiparoundInspections(organization?.id, filters as Record<string, string>),
    queryFn: async (): Promise<WhiparoundInspectionsResponse> => {
      const api = await getApi();
      const params = new URLSearchParams();
      if (filters.from) params.set('from', filters.from);
      if (filters.to) params.set('to', filters.to);
      if (filters.assetId) params.set('assetId', filters.assetId);
      if (filters.passed !== undefined) params.set('passed', String(filters.passed));
      if (filters.limit) params.set('limit', String(filters.limit));
      if (filters.offset) params.set('offset', String(filters.offset));
      const qs = params.toString() ? `?${params.toString()}` : '';
      return api.get<WhiparoundInspectionsResponse>(`/whiparound/inspections${qs}`);
    },
    enabled: !!organization?.id,
    staleTime: 5 * 60 * 1000,
  });
}

export function useWhiparoundSyncStatus() {
  const { getApi } = useApiClient();
  const { organization } = useOrganization();

  return useQuery({
    queryKey: keys.whiparoundSyncStatus(organization?.id),
    queryFn: async (): Promise<WhiparoundSyncStatus> => {
      const api = await getApi();
      return api.get<WhiparoundSyncStatus>('/whiparound/sync-status');
    },
    enabled: !!organization?.id,
    staleTime: 2 * 60 * 1000, // 2 min — check freshness more often
  });
}
