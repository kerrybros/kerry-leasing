'use client';

import { useEffect } from 'react';
import { usePathname } from 'next/navigation';
import { useAuth } from '@clerk/nextjs';
import { useApiClient } from '@/hooks/useApiClient';

/**
 * Records each portal page a signed-in user opens, for the admin Usage page.
 * Fires once per path change. Best effort: a failure is swallowed so tracking
 * can never break a page.
 */
export function PageViewTracker() {
  const pathname = usePathname();
  const { isSignedIn } = useAuth();
  const { getApi } = useApiClient();

  useEffect(() => {
    if (!isSignedIn || !pathname) return;
    let cancelled = false;
    (async () => {
      try {
        const api = await getApi();
        if (!cancelled) await api.post('/usage/page-view', { path: pathname });
      } catch {
        // ignore: usage tracking must never surface an error
      }
    })();
    return () => {
      cancelled = true;
    };
    // getApi changes identity when the org changes; only a new path is a new view.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pathname, isSignedIn]);

  return null;
}
