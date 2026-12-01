'use client';

import { Fragment, useMemo } from 'react';
import { Search, X, ChevronUp, ChevronDown, ChevronsUpDown } from 'lucide-react';
import { buildSheetModel, viewRows, type SheetInput, type ViewState } from './serviceLog';

export const EMPTY_VIEW: ViewState = { search: '', sort: null, only: {} };

/**
 * One workbook tab as a read-only table: every column sorts, the whole tab
 * searches, and columns with a few repeated values (such as Due?) get one-click
 * filters. The sheet's row colours and legend are kept.
 */
export function ServiceLogTable({
  tab,
  view,
  onChange,
}: {
  tab: SheetInput;
  view: ViewState;
  onChange: (v: ViewState) => void;
}) {
  const model = useMemo(() => buildSheetModel(tab), [tab]);
  const rows = useMemo(() => viewRows(model, view), [model, view]);
  const narrowed = view.search.trim() !== '' || Object.keys(view.only).length > 0;
  // Unsorted and unfiltered, show the group name once per group, as the sheet does.
  const sheetOrder = !view.sort && !narrowed;

  if (model.rows.length === 0) {
    return <div className="p-8 text-sm text-muted-foreground text-center">This tab is empty.</div>;
  }

  const toggleSort = (col: number) => {
    const s = view.sort;
    const next = !s || s.col !== col ? { col, dir: 'asc' as const } : s.dir === 'asc' ? { col, dir: 'desc' as const } : null;
    onChange({ ...view, sort: next });
  };
  const setOnly = (col: number, value: string | null) => {
    const only = { ...view.only };
    if (value === null) delete only[col];
    else only[col] = value;
    onChange({ ...view, only });
  };

  return (
    <div className="flex flex-col h-full">
      {/* Toolbar: search, quick filters, what is showing */}
      <div className="flex flex-col gap-2 px-3 py-2 border-b border-border/60 bg-background flex-shrink-0">
        {(model.caption.length > 0 || model.legend.length > 0) && (
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
            {model.caption.map(c => <span key={c} className="font-medium text-foreground">{c}</span>)}
            {model.legend.map(l => (
              <span key={l.label} className="inline-flex items-center gap-1.5">
                <span className="inline-block h-3 w-3 rounded-sm border border-border" style={{ backgroundColor: l.fill }} />
                {l.label}
              </span>
            ))}
          </div>
        )}
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-2 rounded-md border border-border px-2 py-1 min-w-[200px] flex-1 max-w-sm">
            <Search className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
            <input
              type="search"
              value={view.search}
              onChange={e => onChange({ ...view, search: e.target.value })}
              placeholder="Search unit, reason, status..."
              aria-label={`Search ${tab.name.trim()}`}
              className="text-xs bg-transparent outline-none flex-1 placeholder:text-muted-foreground/70"
            />
            {view.search && (
              <button onClick={() => onChange({ ...view, search: '' })} aria-label="Clear search" className="text-muted-foreground hover:text-foreground">
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
          {model.facets.map(f => {
            const current = view.only[f.col] ?? '';
            const label = f.name.replace(/\?$/, '');
            return (
              <label key={f.col} className="flex items-center gap-1.5 text-xs text-muted-foreground">
                {label}
                <select
                  value={current}
                  onChange={e => setOnly(f.col, e.target.value === '' ? null : e.target.value)}
                  className={`rounded-md border px-2 py-1 text-xs bg-background outline-none focus:ring-1 focus:ring-primary ${
                    current ? 'border-primary text-foreground font-medium' : 'border-border text-foreground'
                  }`}
                >
                  <option value="">All ({model.rows.length})</option>
                  {f.values.map(v => (
                    <option key={v.value} value={v.value}>{v.value} ({v.count})</option>
                  ))}
                </select>
              </label>
            );
          })}
          <span className="ml-auto text-xs text-muted-foreground">
            {narrowed ? `${rows.length} of ${model.rows.length}` : `${model.rows.length}`} rows
            {(narrowed || view.sort) && (
              <button onClick={() => onChange({ search: '', sort: null, only: {} })} className="ml-2 underline hover:text-foreground">
                Reset
              </button>
            )}
          </span>
        </div>
      </div>

      {/* Table */}
      <div className="relative w-full flex-1 overflow-auto">
        <table className="text-xs border-collapse w-full">
          <thead>
            <tr>
              {model.header.map((h, c) => {
                const active = view.sort?.col === c;
                return (
                  <th
                    key={c}
                    scope="col"
                    aria-sort={active ? (view.sort!.dir === 'asc' ? 'ascending' : 'descending') : 'none'}
                    className="sticky top-0 z-10 bg-muted px-3 py-2 text-left font-semibold border-r border-b border-border/60 whitespace-nowrap"
                  >
                    {h.trim() ? (
                      <button type="button" onClick={() => toggleSort(c)} className="inline-flex items-center gap-1 hover:text-primary">
                        {h.trim()}
                        {active ? (
                          view.sort!.dir === 'asc' ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />
                        ) : (
                          <ChevronsUpDown className="h-3 w-3 opacity-30" />
                        )}
                      </button>
                    ) : null}
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {rows.map(r => (
              <Fragment key={r.source}>
              {/* The sheet's gap between groups, kept while rows are in sheet order. */}
              {sheetOrder && r.gapBefore && (
                <tr aria-hidden="true"><td colSpan={model.header.length} className="h-4 border-b border-border/60 bg-muted/30" /></tr>
              )}
              <tr style={r.fill ? { backgroundColor: r.fill } : undefined} className={r.fill ? '' : 'hover:bg-muted/40'}>
                {r.cells.map((cell, c) => {
                  const hideRepeat = sheetOrder && r.inherited[c];
                  const isDue = model.facets.some(f => f.col === c && /due/i.test(f.name)) && /^due$/i.test(cell.trim());
                  return (
                    <td
                      key={c}
                      className={`px-3 py-1.5 align-top whitespace-pre-wrap break-words border-r border-b border-border/60 ${
                        r.fill ? 'text-black' : ''
                      } ${isDue ? 'font-semibold text-red-600' : ''} ${r.inherited[c] && !hideRepeat ? 'text-muted-foreground' : ''}`}
                    >
                      {hideRepeat ? '' : cell}
                    </td>
                  );
                })}
              </tr>
              </Fragment>
            ))}
            {rows.length === 0 && (
              <tr>
                <td colSpan={model.header.length} className="px-3 py-8 text-center text-muted-foreground">
                  Nothing matches. <button className="underline" onClick={() => onChange({ search: '', sort: null, only: {} })}>Reset</button>
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
