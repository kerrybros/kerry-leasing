'use client';

import { useState, useEffect, useCallback } from 'react';
import { FileSpreadsheet, RefreshCw, AlertCircle } from 'lucide-react';
import { useApiClient } from '@/hooks/useApiClient';
import { ServiceLogSheets } from '@/features/dailyService/ServiceLogSheets';
import type { SheetInput } from '@/features/dailyService/serviceLog';

// The workbook as the API sends it; merged ranges are no longer drawn (the
// table shows the title rows as a caption instead).
interface WorkbookTab extends SheetInput {
  position: number;
  rowCount: number;
  columnCount: number;
}

interface WorkbookResponse {
  fetchedAt: string;
  tabs: WorkbookTab[];
  cached: boolean;
}

const AUTO_REFRESH_MS = 60_000;

export default function DailyServicePage() {
  const { getApi } = useApiClient();
  const [data, setData] = useState<WorkbookResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isRefreshing, setIsRefreshing] = useState(false);

  const refresh = useCallback(async () => {
    setIsRefreshing(true);
    try {
      const api = await getApi();
      const result = await api.get<WorkbookResponse>('/daily-service/workbook');
      setData(result);
      setError(null);
    } catch (err) {
      // On error: keep stale data visible so customers never see a blank page
      const message = err instanceof Error ? err.message : 'Failed to load workbook';
      setError(message);
    } finally {
      setIsRefreshing(false);
    }
  }, [getApi]);

  useEffect(() => {
    refresh();
    const id = setInterval(refresh, AUTO_REFRESH_MS);
    return () => clearInterval(id);
  }, [refresh]);

  // Initial loading state
  if (!data && !error) {
    return (
      <div className="flex flex-col flex-1 min-h-0 items-center justify-center gap-4 p-8">
        <FileSpreadsheet className="h-12 w-12 text-muted-foreground animate-pulse" />
        <div className="text-sm text-muted-foreground">Loading service log...</div>
      </div>
    );
  }

  // Initial error state (no data ever loaded)
  if (!data && error) {
    return (
      <div className="flex flex-col flex-1 min-h-0 items-center justify-center gap-4 p-8">
        <AlertCircle className="h-12 w-12 text-destructive" />
        <div className="text-center max-w-md">
          <h2 className="text-lg font-semibold mb-1">Couldn&apos;t load service log</h2>
          <p className="text-sm text-muted-foreground mb-4">{error}</p>
          <button
            onClick={refresh}
            className="inline-flex items-center gap-1.5 rounded-md border border-border px-3 py-1.5 text-sm hover:bg-muted"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            Retry
          </button>
        </div>
      </div>
    );
  }

  if (!data) return null;

  return (
    <div className="flex flex-col p-4 pt-6 gap-3" style={{ height: '100vh' }}>
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-3">
          <FileSpreadsheet className="h-5 w-5 text-muted-foreground" />
          <h1 className="text-base font-semibold">Wolverine Daily Service Log</h1>
          {error && (
            <span className="text-xs text-amber-600 flex items-center gap-1">
              <AlertCircle className="h-3 w-3" />
              Showing cached data: the last refresh failed
            </span>
          )}
        </div>
        <div className="flex items-center gap-3">
          <span className="text-xs text-muted-foreground">
            Updated {new Date(data.fetchedAt).toLocaleTimeString()}
          </span>
          <button
            onClick={refresh}
            disabled={isRefreshing}
            className="inline-flex items-center gap-1.5 rounded-md border border-border px-2 py-1 text-xs hover:bg-muted disabled:opacity-60"
          >
            <RefreshCw className={`h-3 w-3 ${isRefreshing ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>
      </div>

      {/* Search, sort and filters live per sheet inside, and survive the minute refresh. */}
      <ServiceLogSheets sheets={data.tabs} />
    </div>
  );
}
