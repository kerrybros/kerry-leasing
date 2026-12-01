'use client';

import { useState } from 'react';
import { ServiceLogTable, EMPTY_VIEW } from './ServiceLogTable';
import type { SheetInput, ViewState } from './serviceLog';

/** Out of Service leads; the rest keep the workbook's order. */
function isOutOfService(name: string): boolean {
  return name.replace(/[^a-z0-9]/gi, '').toLowerCase().includes('outofservice');
}

export function orderSheets<T extends { name: string }>(sheets: T[]): T[] {
  return [...sheets.filter(s => isOutOfService(s.name)), ...sheets.filter(s => !isOutOfService(s.name))];
}

/**
 * The workbook's sheets, one shown at a time (they are separate tables with
 * different columns). Each sheet keeps its own search, sort and filters while
 * another is shown, and across the minute refresh.
 */
export function ServiceLogSheets({ sheets }: { sheets: SheetInput[] }) {
  const ordered = orderSheets(sheets);
  const [active, setActive] = useState<string | null>(null);
  const [views, setViews] = useState<Record<string, ViewState>>({});

  // A sheet that disappears from the workbook falls back to the first one.
  const current = ordered.find(s => s.name === active) ?? ordered[0];
  if (!current) return null;

  return (
    <div className="flex flex-col gap-3 flex-1 min-h-0">
      <div className="flex flex-wrap items-center gap-1.5" role="tablist" aria-label="Sheet">
        {ordered.map(s => {
          const on = s.name === current.name;
          return (
            <button
              key={s.name}
              type="button"
              role="tab"
              aria-selected={on}
              onClick={() => setActive(s.name)}
              className={`rounded-md border px-3 py-1.5 text-sm transition-colors ${
                on ? 'bg-primary text-primary-foreground border-primary font-semibold shadow-sm' : 'border-border text-muted-foreground hover:text-foreground hover:bg-muted'
              }`}
            >
              {s.name.trim()}
            </button>
          );
        })}
      </div>

      <section role="tabpanel" aria-label={current.name.trim()} className="flex-1 min-h-0 rounded-xl border border-border overflow-hidden">
        <ServiceLogTable
          key={current.name}
          tab={current}
          view={views[current.name] ?? EMPTY_VIEW}
          onChange={v => setViews(p => ({ ...p, [current.name]: v }))}
        />
      </section>
    </div>
  );
}
