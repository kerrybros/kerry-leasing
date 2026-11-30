import { describe, it, expect } from 'vitest';
import { decodeVehicleRows, isCompactVehicleUtilization } from './compactUtilization';

const compact = {
  format: 'compact-v1' as const,
  vehicles: [[1, '2174', 'VIN1'], [2, null, 'VIN2']] as Array<[number, string | null, string | null]>,
  columns: ['date', 'totalDistance', 'idleTime', 'drivingTime', 'totalFuel', 'idleFuel', 'drivingFuel'],
  rows: [
    [0, '2026-11-01', 312.4567, 3600, 18000, 44.1, 1.2, 42.9],
    [1, '2026-11-01', null, 0, 0, null, null, 0],
  ],
};

describe('decodeVehicleRows', () => {
  it('rebuilds the plain rows exactly', () => {
    expect(decodeVehicleRows(compact)).toEqual([
      { vehicleId: 1, vehicleNumber: '2174', vin: 'VIN1', date: '2026-11-01', totalDistance: 312.4567, idleTime: 3600, drivingTime: 18000, totalFuel: 44.1, idleFuel: 1.2, drivingFuel: 42.9 },
      { vehicleId: 2, vehicleNumber: null, vin: 'VIN2', date: '2026-11-01', totalDistance: null, idleTime: 0, drivingTime: 0, totalFuel: null, idleFuel: null, drivingFuel: 0 },
    ]);
  });

  it('follows the column order the server sends', () => {
    const swapped = { ...compact, columns: ['totalDistance', 'date', 'idleTime', 'drivingTime', 'totalFuel', 'idleFuel', 'drivingFuel'], rows: [[0, 312.4567, '2026-11-01', 3600, 18000, 44.1, 1.2, 42.9]] };
    expect(decodeVehicleRows(swapped)[0]).toMatchObject({ date: '2026-11-01', totalDistance: 312.4567 });
  });

  it('recognises only the compact form', () => {
    expect(isCompactVehicleUtilization(compact)).toBe(true);
    expect(isCompactVehicleUtilization({ data: [] })).toBe(false);
    expect(isCompactVehicleUtilization(null)).toBe(false);
  });
});
