/**
 * Rebuilds vehicle utilization rows from the API's compact form
 * (apps/api/src/features/fleet/compactUtilization.ts), producing exactly the
 * objects the plain form would have, so no page or figure can tell them apart.
 */

import type { VehicleUtilization } from '@/hooks/useDataQueries';

export const COMPACT_VEHICLE_FORMAT = 'compact-v1';

export interface CompactVehicleUtilization {
  format: typeof COMPACT_VEHICLE_FORMAT;
  vehicles: Array<[number, string | null, string | null]>;
  columns: string[];
  rows: unknown[][];
}

export function isCompactVehicleUtilization(body: unknown): body is CompactVehicleUtilization {
  return !!body && typeof body === 'object' && (body as { format?: unknown }).format === COMPACT_VEHICLE_FORMAT;
}

export function decodeVehicleRows(c: CompactVehicleUtilization): VehicleUtilization[] {
  // Columns travel with the payload, so a reordered server still decodes right.
  const col = (name: string) => {
    const i = c.columns.indexOf(name);
    if (i < 0) throw new Error(`compact vehicle utilization is missing column ${name}`);
    return i + 1; // position 0 of a row is the truck index
  };
  const date = col('date');
  const totalDistance = col('totalDistance');
  const idleTime = col('idleTime');
  const drivingTime = col('drivingTime');
  const totalFuel = col('totalFuel');
  const idleFuel = col('idleFuel');
  const drivingFuel = col('drivingFuel');

  const out: VehicleUtilization[] = new Array(c.rows.length);
  for (let i = 0; i < c.rows.length; i++) {
    const r = c.rows[i];
    const v = c.vehicles[r[0] as number];
    out[i] = {
      vehicleId: v[0],
      vehicleNumber: v[1],
      vin: v[2],
      date: r[date] as string,
      totalDistance: r[totalDistance] as number | null,
      idleTime: r[idleTime] as number | null,
      drivingTime: r[drivingTime] as number | null,
      totalFuel: r[totalFuel] as number | null,
      idleFuel: r[idleFuel] as number | null,
      drivingFuel: r[drivingFuel] as number | null,
    };
  }
  return out;
}
