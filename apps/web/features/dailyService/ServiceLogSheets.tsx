'use client';

import { useState } from 'react';
import { Check } from 'lucide-react';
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
 * The workbook's sheets as toggle buttons: show one, several or all of them.
 * Each shown sheet keeps its own search, sort and filters. At least one sheet
 * always stays shown.
 */
export function ServiceLogSheets({ sheets }: { sheets: SheetInput[] }) {
  const ordered = orderSheets(sheets);
  const [shown, setShown] = useState<string[]>(() => (ordered[0] ? [ordered[0].name] : []));
  const [views, setViews] = useState<Record<string, ViewState>>({});

  // A sheet that disappears from the workbook drops out; never leave nothing shown.
  const visible = ordered.filter(s => shown.includes(s.name));
  const showing = visible.length ? visible : ordered.slice(0, 1);
  const many = showing.length > 1;
  const allShown = showing.length === ordered.length;

  const toggle = (name: string) => {
    setShown(prev => {
      const current = prev.filter(n => ordered.some(s => s.name === n));
      if (current.includes(name)) return current.length > 1 ? current.filter(n => n !== name) : current;
      return [...current, name];
    });
  };

  return (
    <div className="flex flex-col gap-3 flex-1 min-h-0">
      <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Sheets to show">
        {ordered.map(s => {
          const on = showing.some(x => x.name === s.name);
          return (
            <button
              key={s.name}
              type="button"
              onClick={() => toggle(s.name)}
              aria-pressed={on}
              className={`inline-flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-sm transition-colors ${
                on ? 'bg-primary text-primary-foreground border-primary font-semibold shadow-sm' : 'border-border text-muted-foreground hover:text-foreground hover:bg-muted'
              }`}
            >
              {on && <Check className="h-3.5 w-3.5" />}
              {s.name.trim()}
            </button>
          );
        })}
        <button
          type="button"
          onClick={() => setShown(allShown ? [ordered[0].name] : ordered.map(s => s.name))}
          className="ml-1 text-xs text-muted-foreground underline hover:text-foreground"
        >
          {allShown ? 'Show one' : 'Show all'}
        </button>
      </div>

      <div className={many ? 'flex flex-col gap-4 overflow-auto flex-1 min-h-0 pb-4' : 'flex-1 min-h-0'}>
        {showing.map(s => (
          <section
            key={s.name}
            aria-label={s.name.trim()}
            className={`rounded-xl border border-border overflow-hidden flex flex-col ${many ? 'h-[65vh] flex-shrink-0' : 'h-full'}`}
          >
            {many && <h2 className="px-3 pt-2.5 text-sm font-semibold">{s.name.trim()}</h2>}
            <div className="flex-1 min-h-0">
              <ServiceLogTable
                tab={s}
                view={views[s.name] ?? EMPTY_VIEW}
                onChange={v => setViews(p => ({ ...p, [s.name]: v }))}
              />
            </div>
          </section>
        ))}
      </div>
    </div>
  );
}
