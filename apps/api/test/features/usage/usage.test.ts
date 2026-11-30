import { describe, it, expect } from 'vitest';
import { normalizeTrackedPath, isLinkPreviewBot, summarizeUsage, isKerryStaff, type UsageUser } from '../../../src/features/usage/usage.js';

describe('normalizeTrackedPath', () => {
  it('keeps portal paths and drops query, hash and trailing slash', () => {
    expect(normalizeTrackedPath('/app/fleet')).toBe('/app/fleet');
    expect(normalizeTrackedPath('/app/drivers/?range=month#x')).toBe('/app/drivers');
    expect(normalizeTrackedPath('/app/units/2174')).toBe('/app/units/2174');
  });

  it('rejects non-portal, oversized, odd and non-string input', () => {
    expect(normalizeTrackedPath('/r/abc')).toBeNull();
    expect(normalizeTrackedPath('/')).toBeNull();
    expect(normalizeTrackedPath('/app/' + 'x'.repeat(300))).toBeNull();
    expect(normalizeTrackedPath('/app/<script>')).toBeNull();
    expect(normalizeTrackedPath(42)).toBeNull();
    expect(normalizeTrackedPath(undefined)).toBeNull();
  });
});

describe('isLinkPreviewBot', () => {
  it('treats messaging-app preview fetchers as bots', () => {
    expect(isLinkPreviewBot('Mozilla/5.0 (Macintosh) AppleWebKit/601.2.4 (KHTML, like Gecko) Version/9.0.1 Safari/601.2.4 facebookexternalhit/1.1 Facebot Twitterbot/1.0')).toBe(true);
    expect(isLinkPreviewBot('WhatsApp/2.23.20.0 A')).toBe(true);
    expect(isLinkPreviewBot('Slackbot-LinkExpanding 1.0 (+https://api.slack.com/robots)')).toBe(true);
    expect(isLinkPreviewBot('Mozilla/5.0 (compatible; Googlebot/2.1)')).toBe(true);
  });

  it('treats a missing user agent as not a person', () => {
    expect(isLinkPreviewBot(undefined)).toBe(true);
    expect(isLinkPreviewBot('')).toBe(true);
  });

  it('counts real phone browsers', () => {
    expect(isLinkPreviewBot('Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1')).toBe(false);
    expect(isLinkPreviewBot('Mozilla/5.0 (Linux; Android 14; SM-S911U) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36')).toBe(false);
  });
});

describe('summarizeUsage', () => {
  const now = new Date('2026-12-15T12:00:00Z');
  const user = (id: string, extra: Partial<UsageUser> = {}): UsageUser => ({
    userId: id, email: `${id}@x.com`, name: id, orgs: [], isStaff: false,
    lastSignInAt: null, clerkLastActiveAt: null, ...extra,
  });
  const at = (iso: string) => new Date(iso);

  it('counts 7 and 30 day views, active days and top page per user', () => {
    const [row] = summarizeUsage([user('a')], [
      { clerkUserId: 'a', path: '/app/fleet', createdAt: at('2026-12-14T10:00:00Z') },
      { clerkUserId: 'a', path: '/app/fleet', createdAt: at('2026-12-14T11:00:00Z') },
      { clerkUserId: 'a', path: '/app/drivers', createdAt: at('2026-12-01T10:00:00Z') },
      { clerkUserId: 'a', path: '/app/drivers', createdAt: at('2026-10-01T10:00:00Z') }, // outside 30 days
    ], now);
    expect(row.views7d).toBe(2);
    expect(row.views30d).toBe(3);
    expect(row.activeDays30d).toBe(2);
    expect(row.topPage).toBe('/app/fleet');
    expect(row.lastSeenAt?.toISOString()).toBe('2026-12-14T11:00:00.000Z');
  });

  it('falls back to Clerk activity for users with no tracked views, and sorts by last seen', () => {
    const rows = summarizeUsage(
      [
        user('never'),
        user('old', { lastSignInAt: at('2026-06-01T00:00:00Z'), clerkLastActiveAt: at('2026-06-03T00:00:00Z') }),
        user('fresh'),
      ],
      [{ clerkUserId: 'fresh', path: '/app/fleet', createdAt: at('2026-12-15T09:00:00Z') }],
      now,
    );
    expect(rows.map(r => r.userId)).toEqual(['fresh', 'old', 'never']);
    expect(rows[1].lastSeenAt?.toISOString()).toBe('2026-06-03T00:00:00.000Z');
    expect(rows[1].views30d).toBe(0);
    expect(rows[2].lastSeenAt).toBeNull();
    expect(rows[2].topPage).toBeNull();
  });
});

describe('isKerryStaff', () => {
  it('treats Kerry addresses and org admins as staff', () => {
    expect(isKerryStaff('tom@kerrybros.com', false)).toBe(true);
    expect(isKerryStaff('Frankie@KerryBros.com', false)).toBe(true);
    expect(isKerryStaff('owner@example.com', true)).toBe(true);
  });

  it('treats customer addresses and the shared customer login as customers', () => {
    expect(isKerryStaff('dispatch@wolverinepacking.com', false)).toBe(false);
    expect(isKerryStaff('someone@gmail.com', false)).toBe(false);
    expect(isKerryStaff('qualitymeats@kerrybros.com', false)).toBe(false);
  });
});
