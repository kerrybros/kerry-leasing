/**
 * Read-only table model for the Wolverine Daily Service Log.
 *
 * The page shows an Excel workbook the shop keeps. Each tab has a few rows
 * above the real table (a title, an "as of" date, a colour legend), then a
 * header row, then data with blank spacer rows. On the LOFs tab the first
 * column (PM type) is filled in only on the first row of each group.
 *
 * This turns a tab into: a caption, a legend, a header and data rows that know
 * their group, so the page can sort, search and filter without changing what
 * the sheet says. Nothing here edits the workbook.
 */

export interface CellFormat {
  fill: string | null;
  fontColor: string | null;
  fontBold: boolean;
}

export interface SheetInput {
  name: string;
  text: string[][];
  formats: CellFormat[][];
}

export interface SheetRow {
  /** Row index in the workbook, so styles and keys stay stable. */
  source: number;
  /** Cell text, with the group column filled down. */
  cells: string[];
  /** True where the group column was filled down rather than written in the sheet. */
  inherited: boolean[];
  /** The row's highlight colour from the sheet (e.g. on site, completed), if any. */
  fill: string | null;
  /** Blank rows sat just above this row in the sheet: a gap between groups. */
  gapBefore: boolean;
}

export interface Facet {
  col: number;
  name: string;
  values: { value: string; count: number }[];
}

export interface SheetModel {
  caption: string[];
  legend: { label: string; fill: string }[];
  headerRow: number;
  header: string[];
  groupCol: number | null;
  rows: SheetRow[];
  facets: Facet[];
}

const clean = (s: string | undefined) => (s ?? '').trim();
const isBlank = (row: string[]) => row.every(c => clean(c) === '');

/**
 * The header is the first row that fills most columns with distinct labels.
 * A merged title repeats one value across the row and a legend fills only a
 * couple of cells, so neither qualifies.
 */
export function findHeaderRow(text: string[][]): number {
  const cols = Math.max(0, ...text.map(r => r.length));
  for (let i = 0; i < text.length; i++) {
    const vals = text[i].map(clean).filter(Boolean);
    if (vals.length >= Math.max(3, Math.ceil(cols * 0.6)) && new Set(vals).size === vals.length) return i;
  }
  return 0;
}

/**
 * A group column is written once per group and left blank below: present on
 * the first data row, blank on most of the rest, and never a date or number.
 */
function findGroupCol(header: string[], data: string[][]): number | null {
  if (data.length < 4) return null;
  for (let c = 0; c < header.length; c++) {
    if (!clean(header[c])) continue;
    const vals = data.map(r => clean(r[c]));
    if (!vals[0]) continue;
    const filled = vals.filter(Boolean);
    if (filled.length / vals.length > 0.5) continue;
    if (filled.some(v => parseSortable(v).kind !== 'text')) continue;
    return c;
  }
  return null;
}

type Sortable = { kind: 'date' | 'number'; n: number } | { kind: 'text'; s: string } | { kind: 'empty' };

/** Dates (m/d/yyyy, leading), numbers (with commas and a unit such as "Hours"), else text. */
export function parseSortable(raw: string): Sortable {
  const s = clean(raw);
  if (!s) return { kind: 'empty' };
  // A leading date counts even with a note after it ("3/24/2026; 5,896 Hours").
  const d = /^(\d{1,2})\/(\d{1,2})\/(\d{4}|\d{2})(?![\d/])/.exec(s);
  if (d) {
    const y = d[3].length === 2 ? 2000 + Number(d[3]) : Number(d[3]);
    return { kind: 'date', n: Date.UTC(y, Number(d[1]) - 1, Number(d[2])) };
  }
  const n = /^-?[\d,]*\.?\d+(\s+[A-Za-z]+)?$/.exec(s);
  if (n) {
    const num = Number(s.replace(/[,\s]|[A-Za-z]+$/g, ''));
    if (Number.isFinite(num)) return { kind: 'number', n: num };
  }
  return { kind: 'text', s: s.toLowerCase() };
}

/** Empty cells always last, in either direction; then dates, numbers, text. */
export function compareCells(a: string, b: string, dir: 'asc' | 'desc'): number {
  const x = parseSortable(a), y = parseSortable(b);
  if (x.kind === 'empty' || y.kind === 'empty') {
    return x.kind === y.kind ? 0 : x.kind === 'empty' ? 1 : -1;
  }
  const sign = dir === 'asc' ? 1 : -1;
  const rank = (v: Sortable) => (v.kind === 'date' ? 0 : v.kind === 'number' ? 1 : 2);
  if (rank(x) !== rank(y)) return sign * (rank(x) - rank(y));
  if (x.kind === 'text' && y.kind === 'text') return sign * x.s.localeCompare(y.s, undefined, { numeric: true });
  return sign * ((x as { n: number }).n - (y as { n: number }).n);
}

/** Columns worth a quick filter: a handful of repeated values, not dates or numbers. */
function findFacets(header: string[], rows: SheetRow[]): Facet[] {
  const out: Facet[] = [];
  for (let c = 0; c < header.length; c++) {
    if (!clean(header[c])) continue;
    const counts = new Map<string, number>();
    let typed = false;
    for (const r of rows) {
      const v = clean(r.cells[c]);
      if (!v) continue;
      if (parseSortable(v).kind !== 'text') { typed = true; break; }
      counts.set(v, (counts.get(v) ?? 0) + 1);
    }
    if (typed || counts.size < 2 || counts.size > 8) continue;
    const covered = [...counts.values()].reduce((a, b) => a + b, 0);
    if (covered < rows.length * 0.5 || covered / counts.size < 2) continue;
    out.push({
      col: c,
      name: clean(header[c]),
      values: [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([value, count]) => ({ value, count })),
    });
  }
  return out;
}

export function buildSheetModel(tab: SheetInput): SheetModel {
  const headerRow = findHeaderRow(tab.text);
  const width = Math.max(0, ...tab.text.map(r => r.length));
  const pad = (r: string[]) => Array.from({ length: width }, (_, i) => r[i] ?? '');

  // Above the header: legend cells carry a fill; the rest is caption text.
  const caption: string[] = [];
  const legend: { label: string; fill: string }[] = [];
  for (let i = 0; i < headerRow; i++) {
    const seen = new Set<string>();
    const line: string[] = [];
    tab.text[i].forEach((cell, c) => {
      const v = clean(cell);
      if (!v || seen.has(v)) return;
      seen.add(v);
      const fill = tab.formats[i]?.[c]?.fill;
      if (fill) legend.push({ label: v, fill });
      else line.push(v);
    });
    if (line.length) caption.push(line.join(' · '));
  }

  const header = pad(tab.text[headerRow] ?? []);
  const data: { source: number; cells: string[]; gapBefore: boolean }[] = [];
  let sawBlank = false;
  for (let i = headerRow + 1; i < tab.text.length; i++) {
    if (isBlank(tab.text[i])) { sawBlank = true; continue; }
    // A blank run between two data rows is the sheet's group separator; the
    // blanks between the header and the first row are just spacing.
    data.push({ source: i, cells: pad(tab.text[i]), gapBefore: sawBlank && data.length > 0 });
    sawBlank = false;
  }

  const groupCol = findGroupCol(header, data.map(d => d.cells));
  let group = '';
  const rows: SheetRow[] = data.map(d => {
    const inherited = d.cells.map(() => false);
    const cells = [...d.cells];
    if (groupCol !== null) {
      if (clean(cells[groupCol])) group = clean(cells[groupCol]);
      else if (group) { cells[groupCol] = group; inherited[groupCol] = true; }
    }
    const fill = (tab.formats[d.source] ?? []).map(f => f?.fill).find(Boolean) ?? null;
    return { source: d.source, cells, inherited, fill, gapBefore: d.gapBefore };
  });

  return { caption, legend, headerRow, header, groupCol, rows, facets: findFacets(header, rows) };
}

export interface ViewState {
  search: string;
  sort: { col: number; dir: 'asc' | 'desc' } | null;
  /** Column → the one value to keep. */
  only: Record<number, string>;
}

/** The rows to show, in order. With no sort they keep the sheet's order. */
export function viewRows(model: SheetModel, view: ViewState): SheetRow[] {
  const q = view.search.trim().toLowerCase();
  let rows = model.rows.filter(r =>
    Object.entries(view.only).every(([c, v]) => clean(r.cells[Number(c)]) === v) &&
    (!q || r.cells.some(c => c.toLowerCase().includes(q)))
  );
  if (view.sort) {
    const { col, dir } = view.sort;
    // Stable: ties keep the sheet's order.
    rows = rows
      .map((r, i) => ({ r, i }))
      .sort((a, b) => compareCells(a.r.cells[col], b.r.cells[col], dir) || a.i - b.i)
      .map(x => x.r);
  }
  return rows;
}
