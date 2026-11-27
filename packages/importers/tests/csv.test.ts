import { describe, expect, it } from 'vitest';
import { CSV_LIMITS, csvCell, decodeCsv, parseCsv, toCsv } from '../src/csv';

describe('parseCsv', () => {
  it('reads headers and rows, with quotes, escaped quotes, commas and newlines inside quotes', () => {
    const r = parseCsv('Name,Note\r\n"Smith, Jo","said ""hi""\nthen left"\r\nLee,\n');
    expect(r).toEqual({ ok: true, headers: ['Name', 'Note'], rows: [['Smith, Jo', 'said "hi"\nthen left'], ['Lee', '']] });
  });

  it('strips a byte-order mark and trims header whitespace; skips blank lines', () => {
    const r = parseCsv('﻿ First Name , Last\n\nAna,Diaz\n,\n');
    expect(r).toEqual({ ok: true, headers: ['First Name', 'Last'], rows: [['Ana', 'Diaz']] });
  });

  it('pads short rows and refuses rows longer than the header', () => {
    expect(parseCsv('a,b,c\n1\n')).toEqual({ ok: true, headers: ['a', 'b', 'c'], rows: [['1', '', '']] });
    const r = parseCsv('a,b\n1,2,3\n');
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/Row 1 has 3 cells but the header has 2/);
  });

  it('refuses empty files, duplicate or blank headers, unterminated quotes', () => {
    expect(parseCsv('').ok).toBe(false);
    expect(parseCsv('a,a\n1,2').ok).toBe(false);
    expect(parseCsv('a,\n1,2').ok).toBe(false);
    expect(parseCsv('a\n"oops').ok).toBe(false);
    expect(parseCsv('a,b\n').ok).toBe(false); // header only: nothing to import
  });

  it('enforces row, column and cell limits', () => {
    const many = `a\n${'x\n'.repeat(CSV_LIMITS.maxRows + 1)}`;
    const r = parseCsv(many);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/at most 5000 rows/);
    const wide = Array.from({ length: CSV_LIMITS.maxColumns + 1 }, (_, i) => `c${i}`).join(',');
    expect(parseCsv(`${wide}\n1`).ok).toBe(false);
    expect(parseCsv(`a\n${'x'.repeat(CSV_LIMITS.maxCell + 1)}`).ok).toBe(false);
  });
});

describe('decodeCsv', () => {
  it('decodes UTF-8 and falls back to Windows-1252', () => {
    expect(decodeCsv(new TextEncoder().encode('Café'))).toEqual({ ok: true, text: 'Café' });
    expect(decodeCsv(new Uint8Array([0x43, 0x61, 0x66, 0xe9]))).toEqual({ ok: true, text: 'Café' });
  });

  it('refuses binary files and oversized files', () => {
    expect(decodeCsv(new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x00])).ok).toBe(false);
    expect(decodeCsv(new Uint8Array(CSV_LIMITS.maxBytes + 1)).ok).toBe(false);
  });
});

describe('csvCell / toCsv', () => {
  it('defuses spreadsheet formulas and quotes when needed', () => {
    expect(csvCell('=HYPERLINK("x")')).toBe(`"'=HYPERLINK(""x"")"`);
    expect(csvCell('+1')).toBe("'+1");
    expect(csvCell('-2')).toBe("'-2");
    expect(csvCell('@sum')).toBe("'@sum");
    expect(csvCell('\tcmd')).toBe("'\tcmd");
    expect(csvCell('a,b')).toBe('"a,b"');
    expect(csvCell(null)).toBe('');
    expect(csvCell(3)).toBe('3');
  });

  it('joins rows with CRLF', () => {
    expect(toCsv([['a', 'b'], ['=1', 'x']])).toBe("a,b\r\n'=1,x\r\n");
  });
});
