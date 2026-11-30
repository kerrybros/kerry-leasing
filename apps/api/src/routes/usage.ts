/**
 * USAGE ROUTES
 * POST /usage/page-view: the portal reports each page a signed-in user opens.
 * Best effort: a failed write never shows the user an error.
 */

import { Router } from 'express';
import { clerkAuthMiddleware, AuthRequest } from '../middleware/auth.js';
import { getAppPrisma } from '../lib/prisma.js';
import { normalizeTrackedPath, PAGE_VIEW_DEDUPE_MS } from '../features/usage/usage.js';

const router = Router();

router.post('/page-view', clerkAuthMiddleware, async (req: AuthRequest, res) => {
  const path = normalizeTrackedPath(req.body?.path);
  const userId = req.auth?.userId;
  if (!path || !userId) return res.status(204).end();

  try {
    const prisma = getAppPrisma();
    const recent = await prisma.portalPageView.findFirst({
      where: { clerkUserId: userId, path, createdAt: { gte: new Date(Date.now() - PAGE_VIEW_DEDUPE_MS) } },
      select: { id: true },
    });
    if (!recent) {
      await prisma.portalPageView.create({
        data: { clerkUserId: userId, clerkOrgId: req.auth?.orgId ?? null, role: req.auth?.role ?? 'external', path },
      });
    }
  } catch (err) {
    console.error('usage page-view write failed', err);
  }
  res.status(204).end();
});

export default router;
