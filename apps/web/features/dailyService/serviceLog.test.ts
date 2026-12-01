import { describe, it, expect } from 'vitest';
import { buildSheetModel, viewRows, compareCells, findHeaderRow, parseSortable } from './serviceLog';

const none = { fill: null, fontColor: null, fontBold: false };
const yellow = { fill: '#FFFF00', fontColor: null, fontBold: false };
const fmt = (text: string[][], fills: Record<number, typeof yellow> = {}) =>
  text.map((r, i) => r.map(() => fills[i] ?? none));

// Shaped like the LOFs tab: legend row, header, a group column written once per group.
const lofText = [
  ['On site at KB', 'service completed', '', ''],
  ['PM', 'Unit', 'Next Due', 'Due?'],
  ['DOT INSPECTION', '112', '10/20/2027', 'Not Due'],
  ['', '2171', '10/23/2026', 'DUE'],
  ['', '', '', ''],
  ['', '2233', '9/7/2026', 'DUE'],
  ['LOF-PM SERVICE', '796', '7/24/2026', 'DUE'],
  ['', '783', '12/1/2026', 'Not Due'],
];
const lofFormats = fmt(lofText, { 3: yellow });
lofFormats[0][0] = yellow;
lofFormats[0][1] = { fill: '#D0CFCF', fontColor: null, fontBold: false };
const lof = { name: 'LOFs ', text: lofText, formats: lofFormats };

describe('buildSheetModel', () => {
  const m = buildSheetModel(lof);

  it('finds the header below the legend and keeps the legend', () => {
    expect(m.headerRow).toBe(1);
    expect(m.header).toEqual(['PM', 'Unit', 'Next Due', 'Due?']);
    expect(m.legend).toEqual([{ label: 'On site at KB', fill: '#FFFF00' }, { label: 'service completed', fill: '#D0CFCF' }]);
  });

  it('drops blank spacer rows and carries the group down', () => {
    expect(m.rows.map(r => r.cells[1])).toEqual(['112', '2171', '2233', '796', '783']);
    expect(m.groupCol).toBe(0);
    expect(m.rows.map(r => r.cells[0])).toEqual(['DOT INSPECTION', 'DOT INSPECTION', 'DOT INSPECTION', 'LOF-PM SERVICE', 'LOF-PM SERVICE']);
    expect(m.rows.map(r => r.inherited[0])).toEqual([false, true, true, false, true]);
  });

  it('keeps the sheet row colour', () => {
    expect(m.rows.find(r => r.cells[1] === '2171')?.fill).toBe('#FFFF00');
  });

  it('offers a quick filter on Due?', () => {
    const due = m.facets.find(f => f.name === 'Due?');
    expect(due?.values).toEqual([{ value: 'DUE', count: 3 }, { value: 'Not Due', count: 2 }]);
  });
});

describe('viewRows', () => {
  const m = buildSheetModel(lof);
  const base = { search: '', sort: null, only: {} };

  it('shows only what is due, most overdue first', () => {
    const rows = viewRows(m, { ...base, only: { 3: 'DUE' }, sort: { col: 2, dir: 'asc' } });
    expect(rows.map(r => r.cells[1])).toEqual(['796', '2233', '2171']);
  });

  it('searches every column, including the carried-down group', () => {
    expect(viewRows(m, { ...base, search: 'lof-pm' }).map(r => r.cells[1])).toEqual(['796', '783']);
    expect(viewRows(m, { ...base, search: '2233' }).map(r => r.cells[1])).toEqual(['2233']);
  });

  it('keeps the sheet order when nothing is sorted', () => {
    expect(viewRows(m, base).map(r => r.cells[1])).toEqual(['112', '2171', '2233', '796', '783']);
  });
});

describe('findHeaderRow', () => {
  it('skips a merged title and an as-of date (repeated values)', () => {
    expect(findHeaderRow([
      ['WOLVERINE - OUT OF SERVICE', 'WOLVERINE - OUT OF SERVICE', 'WOLVERINE - OUT OF SERVICE', ''],
      ['', '', '', ''],
      ['11/20/2026', '11/20/2026', '11/20/2026', ''],
      ['Unit', 'Date Out of Service', 'Reason for Repair', 'Completion Date'],
    ])).toBe(3);
  });
});

describe('compareCells', () => {
  it('sorts dates, numbers with units, and leading dates correctly', () => {
    expect(compareCells('9/7/2026', '10/23/2026', 'asc')).toBeLessThan(0);
    expect(compareCells('12,564.79 Hours', '9,000 Hours', 'asc')).toBeGreaterThan(0);
    expect(parseSortable('3/24/2026; 5,896 Hours').kind).toBe('date');
  });

  it('puts empty cells last in both directions', () => {
    expect(compareCells('', '1/1/2026', 'asc')).toBeGreaterThan(0);
    expect(compareCells('', '1/1/2026', 'desc')).toBeGreaterThan(0);
  });
});

describe('group gaps', () => {
  it('marks a row that follows blank rows between groups, not after the header', () => {
    const m = buildSheetModel({
      name: 'Out of Service',
      text: [
        ['Unit', 'Date Out of Service', 'Reason for Repair'],
        ['', '', ''],
        ['2182', '1/23/2026', 'LONG TEST DRIVE'],
        ['2267', '9/9/2026', 'WAITING TIRES'],
        ['', '', ''],
        ['', '', ''],
        ['724', '9/1/2026', 'WINGPLATE ARRIVED'],
      ],
      formats: [],
    });
    expect(m.rows.map(r => [r.cells[0], r.gapBefore])).toEqual([['2182', false], ['2267', false], ['724', true]]);
  });
});
