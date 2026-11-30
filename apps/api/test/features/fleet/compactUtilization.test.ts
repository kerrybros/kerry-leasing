import { describe, it, expect } from 'vitest';
import { encodeVehicleRows, COMPACT_VEHICLE_COLUMNS } from '../../../src/features/fleet/compactUtilization.js';
import type { NormalizedVehicleRecord } from '../../../src/telematics/interfaces/index.js';

/** Reference decoder, the same rule as apps/web/lib/compactUtilization.ts. */
function decode(c: ReturnType<typeof encodeVehicleRows>) {
  return c.rows.map(r => {
    const v = c.vehicles[r[0] as number];
    const row: Record<string, unknown> = { vehicleId: v[0], vehicleNumber: v[1], vin: v[2] };
    c.columns.forEach((name, i) => { row[name] = r[i + 1]; });
    return row;
  });
}

const rec = (over: Partial<NormalizedVehicleRecord>): NormalizedVehicleRecord => ({
  vehicleId: 1, vehicleNumber: '2174', vin: 'VIN1', date: '2026-11-01',
  totalDistance: 312.4567, idleTime: 3600, drivingTime: 18000, totalFuel: 44.1, idleFuel: 1.2, drivingFuel: 42.9,
  ...over,
});

describe('encodeVehicleRows', () => {
  it('round-trips to the identical rows, in order, nulls kept', () => {
    const rows = [
      rec({}),
      rec({ date: '2026-11-02', totalDistance: null, idleFuel: null }),
      rec({ vehicleId: 2, vehicleNumber: null, vin: 'VIN2', date: '2026-11-01' }),
      rec({ vehicleId: 3, vehicleNumber: '113', vin: null, drivingFuel: 0 }),
    ];
    expect(decode(encodeVehicleRows(rows))).toEqual(JSON.parse(JSON.stringify(rows)));
  });

  it('lists each truck once', () => {
    const c = encodeVehicleRows([rec({}), rec({ date: '2026-11-02' }), rec({ vehicleId: 2, vin: 'VIN2' })]);
    expect(c.vehicles).toEqual([[1, '2174', 'VIN1'], [2, '2174', 'VIN2']]);
    expect(c.rows.map(r => r[0])).toEqual([0, 0, 1]);
  });

  it('keeps a renumbered truck row by row', () => {
    const c = encodeVehicleRows([rec({ vehicleNumber: '2174' }), rec({ vehicleNumber: '2174A', date: '2026-11-02' })]);
    expect(decode(c).map(r => r.vehicleNumber)).toEqual(['2174', '2174A']);
  });

  it('writes Dates and undefined the way res.json would', () => {
    const c = encodeVehicleRows([rec({ date: new Date('2026-11-01T00:00:00Z') as any, idleTime: undefined as any })]);
    expect(decode(c)[0].date).toBe('2026-11-01T00:00:00.000Z');
    expect(decode(c)[0].idleTime).toBeNull();
  });

  it('declares its columns', () => {
    expect(encodeVehicleRows([]).columns).toEqual(COMPACT_VEHICLE_COLUMNS);
  });
});
