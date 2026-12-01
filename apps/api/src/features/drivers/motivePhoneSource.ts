/**
 * Motive is the source of truth for driver phone numbers.
 *
 * Decided 2026-12-01. Before this, Whiparound's mobile number overwrote every
 * auto-created contact on each nightly sync, and Motive's number was only used
 * to fill a contact that had none. Whiparound keeps stale numbers (departed
 * drivers holding reissued numbers, and drivers whose number simply changed),
 * so weekly reports went out "delivered" to phones the driver no longer had.
 * Found when a Wolverine driver never received a report: Motive and the
 * customer both had the right number, Whiparound had an old one.
 *
 * The rule now:
 *   - Contact linked to a Motive driver with a valid phone in Motive: the
 *     contact's phone is Motive's phone, refreshed on every sync.
 *   - Motive has no usable phone: the contact keeps whatever it has, and the
 *     Whiparound sync may still fill or update it.
 *   - Hand-entered (MANUAL) contacts are never touched.
 *
 * When Motive's number is already held by another contact, the number moves to
 * the Motive driver it belongs to, unless the holder is hand-entered or Motive
 * also gives the holder that same number. Those are reported, never guessed.
 */
import type { PrismaClient } from '../../generated/app-client/index.js';
import { normalizePhone } from './phone.js';

export interface PhoneContact {
  id: string;
  displayName: string;
  phoneE164: string | null;
  motiveDriverId: number | null;
  source: string;
}

export interface MotiveRosterPhone {
  motiveDriverId: number;
  phone: string | null;
  status: string | null;
}

export interface PhoneChange {
  contactId: string;
  displayName: string;
  from: string | null;
  to: string | null;
  /** 'motive': set to the driver's Motive number. 'released': the number belongs to another driver in Motive. */
  reason: 'motive' | 'released';
}

export interface PhoneConflict {
  displayName: string;
  wanted: string;
  heldBy: string;
  why: string;
}

export interface MotivePhonePlan {
  changes: PhoneChange[];
  conflicts: PhoneConflict[];
}

const MANUAL = 'MANUAL';

/** Pure planning step: what each contact's phone should become. No I/O. */
export function planMotivePhones(contacts: PhoneContact[], roster: MotiveRosterPhone[]): MotivePhonePlan {
  const rosterById = new Map(roster.map((r) => [r.motiveDriverId, r]));
  const desired = new Map<string, string>();
  for (const c of contacts) {
    if (c.source === MANUAL || c.motiveDriverId == null) continue;
    const p = normalizePhone(rosterById.get(c.motiveDriverId)?.phone);
    if (p) desired.set(c.id, p);
  }

  const byId = new Map(contacts.map((c) => [c.id, c]));
  const phone = new Map<string, string | null>(contacts.map((c) => [c.id, c.phoneE164 || null]));
  const owner = new Map<string, string>();
  for (const c of contacts) if (c.phoneE164) owner.set(c.phoneE164, c.id);

  // Active Motive drivers claim first, so a number two Motive records share
  // goes to the one still driving and the other is reported.
  const isActive = (c: PhoneContact) =>
    (rosterById.get(c.motiveDriverId ?? -1)?.status ?? '').toLowerCase() === 'active';
  const eligible = contacts
    .filter((c) => desired.has(c.id))
    .sort((a, b) => Number(isActive(b)) - Number(isActive(a)));

  let conflicts = new Map<string, PhoneConflict>();
  // A released holder may itself be due a Motive number later in the list, so
  // settle in a few passes. Two is enough in practice; three is a safe cap.
  for (let pass = 0; pass < 3; pass++) {
    conflicts = new Map();
    let moved = false;
    for (const c of eligible) {
      const p = desired.get(c.id)!;
      if (phone.get(c.id) === p) continue;
      const holderId = owner.get(p);
      if (holderId && holderId !== c.id) {
        const holder = byId.get(holderId)!;
        if (holder.source === MANUAL) {
          conflicts.set(c.id, { displayName: c.displayName, wanted: p, heldBy: holder.displayName, why: 'held by a hand-entered contact' });
          continue;
        }
        if (desired.get(holderId) === p) {
          conflicts.set(c.id, { displayName: c.displayName, wanted: p, heldBy: holder.displayName, why: 'Motive has this number on both drivers' });
          continue;
        }
        phone.set(holderId, null);
        owner.delete(p);
      }
      const prev = phone.get(c.id);
      if (prev && owner.get(prev) === c.id) owner.delete(prev);
      phone.set(c.id, p);
      owner.set(p, c.id);
      moved = true;
    }
    if (!moved) break;
  }

  const changes: PhoneChange[] = [];
  for (const c of contacts) {
    const from = c.phoneE164 || null;
    const to = phone.get(c.id) ?? null;
    if (from === to) continue;
    changes.push({ contactId: c.id, displayName: c.displayName, from, to, reason: to && to === desired.get(c.id) ? 'motive' : 'released' });
  }
  return { changes, conflicts: [...conflicts.values()] };
}

/**
 * Bring an org's contact phones in line with Motive. `apply: false` returns the
 * plan without writing. Writes release every changing number first, then set
 * the new ones, so the per-org unique constraint never trips mid-swap.
 */
export async function applyMotivePhones(
  prisma: PrismaClient,
  clerkOrgId: string,
  opts: { apply: boolean },
): Promise<MotivePhonePlan> {
  const [contacts, roster] = await Promise.all([
    prisma.driverContact.findMany({
      where: { clerkOrgId },
      select: { id: true, displayName: true, phoneE164: true, motiveDriverId: true, source: true },
    }),
    prisma.motiveDriverMaster.findMany({
      where: { clerkOrgId },
      select: { motiveDriverId: true, phone: true, status: true },
    }),
  ]);
  const plan = planMotivePhones(contacts as PhoneContact[], roster);
  if (!opts.apply || plan.changes.length === 0) return plan;

  await prisma.$transaction(async (tx) => {
    for (const ch of plan.changes) {
      if (ch.from) await tx.driverContact.update({ where: { id: ch.contactId }, data: { phoneE164: null }, select: { id: true } });
    }
    for (const ch of plan.changes) {
      if (ch.to) {
        await tx.driverContact.update({
          where: { id: ch.contactId },
          // A Twilio error belonged to the old number.
          data: { phoneE164: ch.to, lastTwilioError: null },
          select: { id: true },
        });
      }
    }
  });
  return plan;
}

/** Last four digits only, for logs. */
export const phoneTail = (p: string | null) => (p ? `...${p.slice(-4)}` : 'none');
