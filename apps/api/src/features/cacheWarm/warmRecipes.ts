/**
 * WARM RECIPES: the reads customers actually make, so the warmer keeps exactly
 * those fresh instead of guessing each page's date logic.
 *
 * When a portal page asks for driver, scorecard, safety or vehicle data, the
 * route records a recipe (what kind, which customer, which dates). The warmer
 * rebuilds every recipe seen in the last week before it expires, and again
 * right after the morning sync clears the caches.
 *
 * Dates that move are stored as tokens so tomorrow's request is warm too:
 * an end date equal to the newest report day becomes "@coverage", and one
 * equal to today (UTC, as the browser computes "today") becomes "@today".
 */

import { getAppPrisma } from '../../lib/prisma.js';
import { getRedis } from '../../lib/redis.js';
import { config } from '../../config.js';

export type RecipeKind = 'vehicle' | 'driver' | 'scorecard' | 'safety';
export interface Period { key: string; startDate: string; endDate: string }

export interface WarmRecipe {
  kind: RecipeKind;
  org: string;
  startDate?: string;
  endDate?: string;
  periods?: Period[];
}

/** A recipe not requested for this long is dropped. */
export const RECIPE_MAX_AGE_MS = 7 * 24 * 3600 * 1000;
/** Upper bound per warm pass, so one odd client cannot make the warmer heavy. */
export const MAX_RECIPES_PER_PASS = 200;

const TODAY = '@today';
const COVERAGE = '@coverage';

function recipesKey(): string {
  return `${config.nodeEnv === 'production' ? 'prod' : 'dev'}:warm:recipes`;
}

/** Replace a moving end date with its token. Start dates stay literal. */
export function tokenizeEnd(endDate: string | undefined, today: string, coverageThrough: string | null): string | undefined {
  if (!endDate) return endDate;
  if (coverageThrough && endDate === coverageThrough) return COVERAGE;
  if (endDate === today) return TODAY;
  return endDate;
}

/** Resolve a token back to a date for this moment. Null when it cannot be resolved. */
export function resolveEnd(endDate: string | undefined, today: string, coverageThrough: string | null): string | undefined | null {
  if (endDate === TODAY) return today;
  if (endDate === COVERAGE) return coverageThrough;
  return endDate;
}

export async function newestReportDay(org: string): Promise<string | null> {
  const row = await getAppPrisma().motiveReportIngest.findFirst({
    where: { clerkOrgId: org, granularity: 'DAY', status: { in: ['ACCEPTED', 'UNVERIFIED'] } },
    orderBy: { windowStart: 'desc' },
    select: { windowStart: true },
  });
  return row?.windowStart ?? null;
}

/** Record a read. Fire and forget: never slows or fails the request. */
export function rememberRead(recipe: WarmRecipe): void {
  const redis = getRedis();
  if (!redis) return;
  void (async () => {
    const today = new Date().toISOString().slice(0, 10);
    const coverage = recipe.endDate ? await newestReportDay(recipe.org) : null;
    const stored: WarmRecipe = { ...recipe, endDate: tokenizeEnd(recipe.endDate, today, coverage) };
    await redis.hset(recipesKey(), JSON.stringify(stored), String(Date.now()));
  })().catch(() => {});
}

/** Recipes seen within RECIPE_MAX_AGE_MS, newest first; older ones are deleted. */
export async function loadRecipes(now = Date.now()): Promise<WarmRecipe[]> {
  const redis = getRedis();
  if (!redis) return [];
  const all = await redis.hgetall(recipesKey());
  const fresh: Array<[WarmRecipe, number]> = [];
  const stale: string[] = [];
  for (const [field, seen] of Object.entries(all)) {
    const at = Number(seen);
    if (!Number.isFinite(at) || now - at > RECIPE_MAX_AGE_MS) { stale.push(field); continue; }
    try { fresh.push([JSON.parse(field) as WarmRecipe, at]); } catch { stale.push(field); }
  }
  if (stale.length) await redis.hdel(recipesKey(), ...stale);
  return fresh.sort((a, b) => b[1] - a[1]).slice(0, MAX_RECIPES_PER_PASS).map(([r]) => r);
}
