import { config } from '../config.js';
import { getAppPrisma } from './prisma.js';

/**
 * Resolve the org id used in the app database (`kl_org_id`, `clerk_org_id` on
 * org-scoped tables, etc.).
 *
 * This project’s app DB is keyed to **dev** Clerk org ids. In **production**,
 * Clerk session JWTs use **live (prod) org** ids, so we translate
 * `prod org id → dev org id` using `clerk_dev_prod_org_map`.
 *
 * In **non-production** (local / preview API with dev keys), the JWT already
 * carries the dev org id — use it as-is.
 */
export async function mapOrgId(
  orgId: string | null | undefined
): Promise<string | null> {
  if (orgId == null || orgId === '') {
    return orgId ?? null;
  }

  if (config.nodeEnv !== 'production') {
    return orgId;
  }

  const prisma = getAppPrisma();

  const asProd = await prisma.clerkDevProdOrgMap.findFirst({
    where: { prodOrgId: orgId },
    select: { devOrgId: true },
  });
  if (asProd) return asProd.devOrgId;

  const asDevRow = await prisma.clerkDevProdOrgMap.findFirst({
    where: { devOrgId: orgId },
    select: { devOrgId: true },
  });
  if (asDevRow) return asDevRow.devOrgId;

  return orgId;
}

/**
 * Display names for app-DB org ids. Most are dev Clerk ids (see above), which
 * the live Clerk instance does not know, so each id is looked up as its mapped
 * prod org when there is one. Falls back to the raw id when no name resolves.
 */
export async function resolveOrgNames(
  orgIds: Iterable<string>,
  getName: (clerkOrgId: string) => Promise<string>,
): Promise<Map<string, string>> {
  const ids = [...new Set(orgIds)];
  const names = new Map<string, string>();
  if (ids.length === 0) return names;

  const rows = await getAppPrisma().clerkDevProdOrgMap.findMany({
    where: { devOrgId: { in: ids } },
    select: { devOrgId: true, prodOrgId: true },
  });
  const prodFor = new Map(rows.map((r) => [r.devOrgId, r.prodOrgId]));

  await Promise.all(
    ids.map(async (id) => {
      for (const candidate of [prodFor.get(id), id]) {
        if (!candidate) continue;
        try {
          names.set(id, await getName(candidate));
          return;
        } catch {
          // try the next candidate
        }
      }
    }),
  );
  return names;
}
