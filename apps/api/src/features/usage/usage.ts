/**
 * USAGE TRACKING
 *
 * Answers one question for Kerry: does anybody actually use this? Two signals:
 *  - portal page views (one row per page a signed-in user opens), and
 *  - driver weekly report-link opens (counted on the report row).
 *
 * The pure helpers live here so the rules are tested in one place; the routes
 * only do I/O.
 */

/** Longest path we keep. Portal paths are short; anything longer is junk. */
const MAX_PATH_LENGTH = 200;

/**
 * Only portal paths are worth recording. Query strings and hashes are dropped
 * (they carry filters and dates, not "which page"), and long ids are collapsed
 * so /app/units/2174 and /app/units/2181 still count as separate units but a
 * pasted token cannot bloat the table.
 */
export function normalizeTrackedPath(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const path = raw.split(/[?#]/)[0].replace(/\/+$/, '') || '/';
  if (!path.startsWith('/app')) return null;
  if (path.length > MAX_PATH_LENGTH) return null;
  if (!/^[\w\-/.%]+$/.test(path)) return null;
  return path;
}

/** Ignore the same user opening the same page again within this window. */
export const PAGE_VIEW_DEDUPE_MS = 10_000;

/**
 * Messaging apps fetch a link to draw its preview card before anyone taps it.
 * Counting those would make every report look opened. iMessage identifies as
 * facebookexternalhit/Twitterbot; the rest name themselves.
 */
const PREVIEW_BOT =
  /bot\b|bot\/|crawler|spider|facebookexternalhit|facebot|slack|whatsapp|telegram|discord|skype|linkedin|embedly|pinterest|vkshare|preview|headless|curl\/|wget\/|python-|node-fetch|axios\//i;

export function isLinkPreviewBot(userAgent: string | null | undefined): boolean {
  if (!userAgent) return true; // a real phone browser always sends one
  return PREVIEW_BOT.test(userAgent);
}

export interface UsageUser {
  userId: string;
  email: string;
  name: string;
  orgs: string[];
  isStaff: boolean;
  lastSignInAt: Date | null;
  clerkLastActiveAt: Date | null;
}

export interface UsageView {
  clerkUserId: string;
  path: string;
  createdAt: Date;
}

export interface UsageRow extends UsageUser {
  lastSeenAt: Date | null;
  views7d: number;
  views30d: number;
  activeDays30d: number;
  topPage: string | null;
}

const DAY_MS = 86_400_000;

/** Per-user activity, most recently seen first. */
export function summarizeUsage(users: UsageUser[], views: UsageView[], now: Date): UsageRow[] {
  const byUser = new Map<string, UsageView[]>();
  for (const v of views) {
    const list = byUser.get(v.clerkUserId) ?? [];
    list.push(v);
    byUser.set(v.clerkUserId, list);
  }

  const rows = users.map((u): UsageRow => {
    const mine = byUser.get(u.userId) ?? [];
    const in30 = mine.filter(v => now.getTime() - v.createdAt.getTime() <= 30 * DAY_MS);
    const in7 = in30.filter(v => now.getTime() - v.createdAt.getTime() <= 7 * DAY_MS);
    const days = new Set(in30.map(v => v.createdAt.toISOString().slice(0, 10)));

    const pageCounts = new Map<string, number>();
    for (const v of in30) pageCounts.set(v.path, (pageCounts.get(v.path) ?? 0) + 1);
    let topPage: string | null = null;
    let best = 0;
    for (const [p, n] of pageCounts) if (n > best) { best = n; topPage = p; }

    const lastView = mine.reduce<Date | null>((acc, v) => (!acc || v.createdAt > acc ? v.createdAt : acc), null);
    const candidates = [lastView, u.clerkLastActiveAt, u.lastSignInAt].filter((d): d is Date => d != null);
    const lastSeenAt = candidates.length ? new Date(Math.max(...candidates.map(d => d.getTime()))) : null;

    return { ...u, lastSeenAt, views7d: in7.length, views30d: in30.length, activeDays30d: days.size, topPage };
  });

  return rows.sort((a, b) => (b.lastSeenAt?.getTime() ?? 0) - (a.lastSeenAt?.getTime() ?? 0));
}

/** Tracking went live on this day; nothing before it was recorded. */
export const USAGE_TRACKING_SINCE = '2026-11-30';

const STAFF_DOMAIN = '@kerrybros.com';

/**
 * Kerry addresses that a customer signs in with, so their activity is customer
 * activity. qualitymeats@ is the Quality Meats team's shared login.
 */
const CUSTOMER_LOGINS_ON_STAFF_DOMAIN = new Set(['qualitymeats@kerrybros.com']);

/**
 * Kerry staff, as opposed to a customer. Most staff are plain org members, so
 * the org role alone misses them; the email domain is the reliable signal.
 */
export function isKerryStaff(email: string, isOrgAdmin: boolean): boolean {
  const e = email.trim().toLowerCase();
  if (CUSTOMER_LOGINS_ON_STAFF_DOMAIN.has(e)) return false;
  return isOrgAdmin || e.endsWith(STAFF_DOMAIN);
}
