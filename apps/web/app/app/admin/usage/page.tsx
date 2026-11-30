'use client';

import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useApiClient } from '@/hooks/useApiClient';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/Skeleton';

interface UsageUserRow {
  userId: string;
  email: string;
  name: string;
  orgs: string[];
  isStaff: boolean;
  lastSignInAt: string | null;
  lastSeenAt: string | null;
  views7d: number;
  views30d: number;
  activeDays30d: number;
  topPage: string | null;
}

interface UsageResponse {
  timestamp: string;
  trackingSince: string;
  users: UsageUserRow[];
  reportWeeks: Array<{ week: string; sent: number; opened: number; tracked: boolean }>;
}

const DAY_MS = 86_400_000;

function ago(iso: string | null, now: number): string {
  if (!iso) return 'Never';
  const days = Math.floor((now - new Date(iso).getTime()) / DAY_MS);
  if (days <= 0) return 'Today';
  if (days === 1) return 'Yesterday';
  if (days < 60) return `${days} days ago`;
  return new Date(iso).toLocaleDateString();
}

const PAGE_NAMES: Record<string, string> = {
  '/app/fleet': 'Fleet',
  '/app/drivers': 'Scorecard',
  '/app/daily-service': 'Service Log',
  '/app/whiparound': 'Whiparound',
  '/app/idle-map': 'Idle Map',
  '/app/team': 'Users',
};

function pageName(path: string | null): string {
  if (!path) return '-';
  if (PAGE_NAMES[path]) return PAGE_NAMES[path];
  if (path.startsWith('/app/units/')) return 'Unit detail';
  if (path.startsWith('/app/drivers/')) return 'Driver detail';
  if (path.startsWith('/app/admin')) return 'Admin';
  return path.replace('/app/', '');
}

const th = 'px-4 py-3 text-left text-xs font-semibold text-muted-foreground uppercase tracking-wide';
const td = 'px-4 py-3 text-sm';

export default function UsagePage() {
  const { getApi } = useApiClient();
  const [showStaff, setShowStaff] = useState(false);

  const { data, isLoading, error, refetch, isFetching } = useQuery<UsageResponse>({
    queryKey: ['admin-usage'],
    queryFn: async () => {
      const api = await getApi();
      return api.get<UsageResponse>('/admin/orgs/usage');
    },
  });

  const now = data ? new Date(data.timestamp).getTime() : Date.now();

  const summary = useMemo(() => {
    if (!data) return null;
    const customers = data.users.filter(u => !u.isStaff);
    const seenWithin = (days: number) =>
      customers.filter(u => u.lastSeenAt && now - new Date(u.lastSeenAt).getTime() <= days * DAY_MS).length;
    const latest = data.reportWeeks.find(w => w.sent > 0 && w.tracked);
    return { customers: customers.length, active7: seenWithin(7), active30: seenWithin(30), latest };
  }, [data, now]);

  const rows = data ? data.users.filter(u => showStaff || !u.isStaff) : [];

  return (
    <div className="mx-auto px-4 py-8 max-w-6xl flex flex-col gap-6">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h1 className="text-3xl font-bold mb-1">Usage</h1>
          <p className="text-sm text-muted-foreground">
            Who signs in to the portal, and whether drivers open their weekly report links.
            {data && <> Page views and report opens are counted from {new Date(`${data.trackingSince}T12:00:00`).toLocaleDateString()}; last sign-in comes from Clerk and goes back further.</>}
          </p>
        </div>
        <Button variant="outline" size="sm" onClick={() => refetch()} disabled={isFetching}>
          {isFetching ? 'Refreshing...' : 'Refresh'}
        </Button>
      </div>

      {isLoading ? (
        <div className="flex flex-col gap-3">
          {[1, 2, 3].map(i => <Skeleton key={i} style={{ height: 80, borderRadius: 8 }} />)}
        </div>
      ) : error ? (
        <div className="text-destructive text-sm">{(error as Error).message}</div>
      ) : data && summary ? (
        <>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
            <Stat label="Customer users" value={String(summary.customers)} />
            <Stat label="Active last 7 days" value={String(summary.active7)} />
            <Stat label="Active last 30 days" value={String(summary.active30)} />
            <Stat
              label={summary.latest ? `Reports opened, week of ${summary.latest.week}` : 'Reports opened'}
              value={summary.latest ? `${summary.latest.opened} / ${summary.latest.sent}` : '-'}
            />
          </div>

          <div className="bg-card border border-border rounded-lg overflow-hidden">
            <div className="flex items-center justify-between px-4 py-3 border-b border-border">
              <span className="text-sm font-semibold">Portal users</span>
              <label className="flex items-center gap-2 text-xs text-muted-foreground cursor-pointer">
                <input type="checkbox" checked={showStaff} onChange={e => setShowStaff(e.target.checked)} />
                Include Kerry staff
              </label>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full">
                <thead className="bg-muted border-b border-border">
                  <tr>
                    <th className={th}>User</th>
                    <th className={th}>Customer</th>
                    <th className={th}>Last seen</th>
                    <th className={th}>Last sign-in</th>
                    <th className={`${th} text-right`}>Views 7d</th>
                    <th className={`${th} text-right`}>Views 30d</th>
                    <th className={`${th} text-right`}>Days active 30d</th>
                    <th className={th}>Most used</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {rows.map(u => {
                    const stale = !u.lastSeenAt || now - new Date(u.lastSeenAt).getTime() > 30 * DAY_MS;
                    return (
                      <tr key={u.userId} className="hover:bg-accent/50 transition-colors">
                        <td className={td}>
                          <div className="font-medium text-foreground">{u.name || u.email}</div>
                          {u.name && <div className="text-xs text-muted-foreground">{u.email}</div>}
                          {u.isStaff && <div className="text-[10px] uppercase tracking-wide text-muted-foreground mt-0.5">Kerry staff</div>}
                        </td>
                        <td className={`${td} text-muted-foreground`}>{u.orgs.length ? u.orgs.join(', ') : 'No customer'}</td>
                        <td className={`${td} ${stale ? 'text-muted-foreground' : 'text-foreground font-medium'}`}>{ago(u.lastSeenAt, now)}</td>
                        <td className={`${td} text-muted-foreground`}>{ago(u.lastSignInAt, now)}</td>
                        <td className={`${td} text-right tabular-nums`}>{u.views7d}</td>
                        <td className={`${td} text-right tabular-nums`}>{u.views30d}</td>
                        <td className={`${td} text-right tabular-nums`}>{u.activeDays30d}</td>
                        <td className={`${td} text-muted-foreground`}>{pageName(u.topPage)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>

          <div className="bg-card border border-border rounded-lg overflow-hidden">
            <div className="px-4 py-3 border-b border-border">
              <span className="text-sm font-semibold">Driver weekly report links</span>
              <p className="text-xs text-muted-foreground mt-0.5">
                A driver counts as opened once they tap the link. Message preview cards are not counted.
              </p>
            </div>
            <table className="w-full">
              <thead className="bg-muted border-b border-border">
                <tr>
                  <th className={th}>Week of</th>
                  <th className={`${th} text-right`}>Sent</th>
                  <th className={`${th} text-right`}>Opened</th>
                  <th className={`${th} text-right`}>Open rate</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {data.reportWeeks.map(w => (
                  <tr key={w.week}>
                    <td className={td}>{w.week}</td>
                    <td className={`${td} text-right tabular-nums`}>{w.sent}</td>
                    <td className={`${td} text-right tabular-nums`}>{w.tracked ? w.opened : '-'}</td>
                    <td className={`${td} text-right tabular-nums ${w.tracked ? '' : 'text-muted-foreground'}`}>
                      {!w.tracked ? 'Not tracked' : w.sent ? `${Math.round((w.opened / w.sent) * 100)}%` : '-'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      ) : null}
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="bg-card border border-border rounded-lg p-4 text-center">
      <div className="text-2xl font-bold text-foreground">{value}</div>
      <div className="text-xs text-muted-foreground uppercase tracking-wide mt-0.5">{label}</div>
    </div>
  );
}
