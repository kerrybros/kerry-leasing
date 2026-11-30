/**
 * FLEET UNITS LIST
 *
 * Builds the GET /fleet/units payload (every included service plan unit with
 * its latest telematics day and latest repair). Shared by the route and the
 * cache warmer, so a customer opening the Fleet page reads a prebuilt copy
 * instead of waiting on four queries across two databases.
 */

import { getAppPrisma, getRepairPrisma } from '../../lib/prisma.js';
import { REPAIR_SHOP_ORG_ID } from '../../config/repairShop.js';
import { motiveUtilizationRowToSeconds } from '../../telematics/motive/utilizationUnits.js';
import { config } from '../../config.js';

/** How long a built list is served before it is rebuilt. */
export const FLEET_LIST_TTL = 900; // 15 minutes

export function fleetUnitsCacheKey(clerkOrgId: string): string {
  const env = config.nodeEnv === 'production' ? 'prod' : 'dev';
  return `${env}:fleet:units:${clerkOrgId}`;
}

function toYmd(date: unknown): string | null {
  if (!date) return null;
  if (!(date instanceof Date)) return null;
  // invoice_date is @db.Date; normalize to YYYY-MM-DD for frontend string filtering
  return date.toISOString().split('T')[0] || null;
}

export async function buildFleetUnitsList(clerkOrgId: string): Promise<{ units: any[]; total: number }> {
  const appPrisma = getAppPrisma();
  const repairPrisma = getRepairPrisma();
  const started = Date.now();
  // 1. Get included service plan units for this org (excluded units are hidden from the portal)
  const servicePlanUnits = await (appPrisma.servicePlanUnit as any).findMany({
    where: { clerkOrgId, isIncluded: true },
    orderBy: { repairUnitNumber: 'asc' },
  });

  // 2. Enrich each unit with telematics and repair data
  // Bulk fetch telematics data
  const telematicsVins = servicePlanUnits
    .map((u) => u.telematicsVin)
    .filter((vin): vin is string => !!vin);

  const telematicsMap = new Map();
  if (telematicsVins.length > 0) {
    // Get provider for this org
    const providerAccount = await appPrisma.telematicsProviderAccount.findUnique({
      where: { clerkOrgId },
      select: { provider: true },
    });

    if (providerAccount?.provider === 'MOTIVE') {
      // Use Motive-specific table
      const records = await appPrisma.motiveVehicleUtilization.findMany({
        where: {
          clerkOrgId,
          vin: { in: telematicsVins },
        },
        orderBy: { date: 'desc' },
        distinct: ['vin'],
        select: {
          vehicleId: true,
          vehicleNumber: true,
          vin: true,
          date: true,
          utilizationPercentage: true,
          totalDistance: true,
          idleTime: true,
          drivingTime: true,
          totalFuel: true,
          idleFuel: true,
        },
      });
      // Stored in minutes; the list returns seconds, like the Samsara branch below.
      for (const rec of records) {
        telematicsMap.set(rec.vin, motiveUtilizationRowToSeconds(rec));
      }
    } else if (providerAccount?.provider === 'SAMSARA') {
      const records = await appPrisma.samsaraVehicleUtilization.findMany({
        where: { clerkOrgId, vin: { in: telematicsVins } },
        orderBy: { date: 'desc' },
        distinct: ['vin'],
        select: {
          vin: true,
          date: true,
          vehicleId: true,
          vehicleName: true,
          distanceMiles: true,
          engineOnMinutes: true,
          idleMinutes: true,
          fuelGallons: true,
          idleFuelGallons: true,
        },
      });
      for (const rec of records) {
        if (!rec.vin) continue;
        telematicsMap.set(rec.vin, {
          vehicleId: null,
          vehicleNumber: rec.vehicleName ?? null,
          vin: rec.vin,
          date: rec.date,
          utilizationPercentage: null,
          totalDistance: rec.distanceMiles ?? null,
          idleTime: rec.idleMinutes != null ? rec.idleMinutes * 60 : null,
          totalFuel: rec.fuelGallons ?? null,
          idleFuel: rec.idleFuelGallons ?? null,
        });
      }
    }
  }

  // Bulk fetch repair unit info
  const repairUnitIds = servicePlanUnits
    .filter((u) => !u.isTelematicsOnly)
    .map((u) => u.repairUnitId);

  const customerUnitsMap = new Map();
  if (repairUnitIds.length > 0) {
    const cUnits = await repairPrisma.customer_units.findMany({
      where: {
        organization_id: REPAIR_SHOP_ORG_ID,
        unit_id: { in: repairUnitIds },
      },
      select: {
        unit_id: true,
        number: true,
        vin: true,
        cust_id: true,
        customer: true,
        chassis_maintenance_make: true,
        chassis_maintenance_model: true,
        chassis_maintenance_year: true,
      },
    });
    for (const cu of cUnits) {
      customerUnitsMap.set(cu.unit_id, cu);
    }
  }

  // Bulk fetch latest repair dates for these units
  // This is harder because we need "latest per unit" from a large table
  // For now, let's skip the "lastRepairDate" in the list view if it's too expensive
  // Or we can fetch it for all units in one go using a raw query if needed.
  // Given the timeouts, skipping it for the LIST view is safest, or fetching only for the units we found.
  // Let's try to fetch it but optimized: we need unit numbers from customerUnits
  
  const relevantUnitNumbers = Array.from(customerUnitsMap.values())
    .map((cu: any) => cu.number)
    .filter((n) => !!n);

  const latestRepairsMap = new Map();
  if (relevantUnitNumbers.length > 0) {
    try {
      // We only need the latest invoice_date and number
      const latestRepairs = await repairPrisma.revenue_details.findMany({
        where: {
          organization_id: REPAIR_SHOP_ORG_ID,
          unit: { in: relevantUnitNumbers },
        },
        orderBy: { invoice_date: 'desc' },
        distinct: ['unit'],
        select: {
          unit: true,
          invoice_date: true,
          number: true,
          order: true,
        },
      });
      
      for (const r of latestRepairs) {
        if (r.unit) latestRepairsMap.set(r.unit, r);
      }
    } catch (err) {
      console.error('Error bulk fetching latest repairs:', err);
    }
  }

  const enrichedUnits = servicePlanUnits.map((unit) => {
    let telematicsData = null;
    let repairData = null;

    if (unit.telematicsVin) {
      const latest = telematicsMap.get(unit.telematicsVin);
      if (latest) {
        telematicsData = {
          ...latest,
          lastDataDate: latest.date,
        };
      }
    }

    if (!unit.isTelematicsOnly) {
      const customerUnit = customerUnitsMap.get(unit.repairUnitId);
      if (customerUnit) {
        const latestRepair = customerUnit.number ? latestRepairsMap.get(customerUnit.number) : null;
        
        repairData = {
          unitInfo: {
            unitId: customerUnit.unit_id,
            unitNumber: customerUnit.number,
            vin: customerUnit.vin,
            make: customerUnit.chassis_maintenance_make,
            model: customerUnit.chassis_maintenance_model,
            year: customerUnit.chassis_maintenance_year
              ? Number(customerUnit.chassis_maintenance_year)
              : null,
          },
          lastRepairDate: latestRepair?.invoice_date ? toYmd(latestRepair.invoice_date) : null,
          lastInvoiceNumber: latestRepair?.number || null,
          lastRepairOrder: latestRepair?.order || null,
        };
      }
    }

    return {
      servicePlanId: unit.id,
      repairUnitNumber: unit.repairUnitNumber,
      matchType: unit.matchType,
      repairVin: unit.repairVin,
      telematicsVin: unit.telematicsVin,
      unitType: unit.unitType ?? null,
      telematics: telematicsData,
      repair: repairData,
      lastSyncedAt: unit.lastSyncedAt,
    };
  });

  const result = { units: enrichedUnits, total: enrichedUnits.length };

  const ms = Date.now() - started;
  if (ms > 3000) console.warn(`[Fleet] building the units list for ${clerkOrgId} took ${ms}ms`);
  return result;
}
