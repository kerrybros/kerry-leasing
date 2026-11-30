import { describe, it, expect } from 'vitest';
import { extractCellText } from '../../src/routes/daily-service.js';

const cell = (value: unknown, text = String(value)) => ({ value, text }) as any;

describe('daily service cell text', () => {
  it('formats a plain date cell as M/D/YYYY in UTC', () => {
    expect(extractCellText(cell(new Date('2026-11-20T00:00:00Z')))).toBe('11/20/2026');
  });

  it('formats a formula cell whose result is a date', () => {
    const v = { formula: 'TODAY()', result: new Date('2026-11-20T00:00:00Z') };
    expect(extractCellText(cell(v, new Date('2026-11-20T00:00:00Z').toString()))).toBe('11/20/2026');
  });

  it('keeps the text of a formula cell with a non-date result', () => {
    expect(extractCellText(cell({ formula: 'A1&B1', result: 'IN SERVICE' }, 'IN SERVICE'))).toBe('IN SERVICE');
  });

  it('falls back to empty when the text getter throws', () => {
    const broken = { value: null, get text(): string { throw new Error('merged'); } } as any;
    expect(extractCellText(broken)).toBe('');
  });
});
