/**
 * COMPACT VEHICLE UTILIZATION
 *
 * The Fleet page loads every daily row per truck since the start of history
 * (34,770 rows, 6.8 MB of JSON for the largest customer). Most of those bytes
 * are the same field names, VIN and truck number repeated on every row.
 *
 * This form lists each truck once and each field name once; a row is a short
 * array of values. The browser rebuilds the exact same row objects before any
 * page reads them, so no figure can change. Sent only when the browser asks
 * for it (?format=compact), so older clients keep getting the plain form.
 */

import type { NormalizedVehicleRecord } from '../../telematics/interfaces/index.js';

export const COMPACT_VEHICLE_FORMAT = 'compact-v1' as const;

/** Value columns of a row, after the truck index. Order is the wire contract. */
export const COMPACT_VEHICLE_COLUMNS = [
  'date',
  'totalDistance',
  'idleTime',
  'drivingTime',
  'totalFuel',
  'idleFuel',
  'drivingFuel',
] as const;

export interface CompactVehicleUtilization {
  format: typeof COMPACT_VEHICLE_FORMAT;
  /** One entry per distinct truck: [vehicleId, vehicleNumber, vin]. */
  vehicles: Array<[number, string | null, string | null]>;
  columns: typeof COMPACT_VEHICLE_COLUMNS;
  /** [index into vehicles, ...values in `columns` order]. */
  rows: Array<[number, ...unknown[]]>;
}

/** A value as res.json would have written it, so the rebuilt row matches. */
function wire(v: unknown): unknown {
  if (v === undefined) return null;
  if (v instanceof Date) return v.toISOString();
  return v;
}

export function encodeVehicleRows(records: NormalizedVehicleRecord[]): CompactVehicleUtilization {
  const vehicles: CompactVehicleUtilization['vehicles'] = [];
  const index = new Map<string, number>();
  const rows: CompactVehicleUtilization['rows'] = new Array(records.length);

  for (let i = 0; i < records.length; i++) {
    const r = records[i];
    const id = wire(r.vehicleId) as number;
    const num = wire(r.vehicleNumber) as string | null;
    const vin = wire(r.vin) as string | null;
    // Keyed on all three, so a truck renumbered mid-history keeps each row's own values.
    const key = JSON.stringify([id, num, vin]);
    let vi = index.get(key);
    if (vi === undefined) {
      vi = vehicles.length;
      vehicles.push([id, num, vin]);
      index.set(key, vi);
    }
    rows[i] = [
      vi,
      wire(r.date),
      wire(r.totalDistance),
      wire(r.idleTime),
      wire(r.drivingTime),
      wire(r.totalFuel),
      wire(r.idleFuel),
      wire(r.drivingFuel),
    ];
  }

  return { format: COMPACT_VEHICLE_FORMAT, vehicles, columns: COMPACT_VEHICLE_COLUMNS, rows };
}
