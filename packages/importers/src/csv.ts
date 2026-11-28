/**
 * CSV reading and writing for imports. The file is untrusted: sizes are capped before parsing, a
 * binary file is refused, and every cell written back out (reports) has spreadsheet formulas defused.
 */

export const CSV_LIMITS = {
  /** Largest file accepted, in bytes. */
  maxBytes: 2 * 1024 * 1024,
  /** Data rows (not counting the header). */
  maxRows: 5000,
  maxColumns: 100,
  /** Characters in one cell. */
  maxCell: 2000,
} as const;

export type ParsedCsv = { ok: true; headers: string[]; rows: string[][] } | { ok: false; error: string };

/** Bytes to text: UTF-8 (with or without BOM), else Windows-1252 (Excel's "CSV" on Windows). */
export function decodeCsv(bytes: Uint8Array): { ok: true; text: string } | { ok: false; error: string } {
  if (bytes.byteLength > CSV_LIMITS.maxBytes) return { ok: false, error: `The file is larger than ${CSV_LIMITS.maxBytes / 1024 / 1024} MB. Split it into smaller files.` };
  if (bytes.byteLength === 0) return { ok: false, error: 'The file is empty.' };
  if (bytes.includes(0)) return { ok: false, error: 'That is not a CSV file. In your spreadsheet, choose Save As → CSV.' };
  try {
    return { ok: true, text: new TextDecoder('utf-8', { fatal: true }).decode(bytes) };
  } catch {
    return { ok: true, text: new TextDecoder('windows-1252').decode(bytes) };
  }
}

/** RFC 4180 parsing (quotes, doubled quotes, CRLF or LF). The first non-blank row is the header. */
export function parseCsv(input: string): ParsedCsv {
  const text = input.charCodeAt(0) === 0xfeff ? input.slice(1) : input;
  const records: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  let i = 0;
  const endCell = () => {
    row.push(cell);
    cell = '';
  };
  const endRow = () => {
    endCell();
    if (row.some((c) => c.trim() !== '')) records.push(row);
    row = [];
  };
  while (i < text.length) {
    const ch = text[i]!;
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i += 2;
          continue;
        }
        quoted = false;
      } else cell += ch;
    } else if (ch === '"' && cell === '') quoted = true;
    else if (ch === ',') endCell();
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      endRow();
    } else cell += ch;
    if (cell.length > CSV_LIMITS.maxCell) return { ok: false, error: `A cell is longer than ${CSV_LIMITS.maxCell} characters (near row ${records.length}).` };
    if (records.length > CSV_LIMITS.maxRows + 1) return { ok: false, error: `Import at most ${CSV_LIMITS.maxRows} rows at a time. Split the file.` };
    i++;
  }
  if (quoted) return { ok: false, error: 'A quoted cell is never closed. Check the file for a stray " character.' };
  if (cell !== '' || row.length > 0) endRow();

  const [header, ...rows] = records;
  if (!header) return { ok: false, error: 'The file is empty.' };
  const headers = header.map((h) => h.trim());
  if (headers.length > CSV_LIMITS.maxColumns) return { ok: false, error: `The file has more than ${CSV_LIMITS.maxColumns} columns.` };
  if (headers.some((h) => h === '')) return { ok: false, error: 'Every column needs a heading in the first row.' };
  const seen = new Set<string>();
  for (const h of headers) {
    const k = h.toLowerCase();
    if (seen.has(k)) return { ok: false, error: `The heading "${h}" appears twice.` };
    seen.add(k);
  }
  if (rows.length === 0) return { ok: false, error: 'The file has a heading row but no data rows.' };
  if (rows.length > CSV_LIMITS.maxRows) return { ok: false, error: `Import at most ${CSV_LIMITS.maxRows} rows at a time. Split the file.` };
  for (let n = 0; n < rows.length; n++) {
    const r = rows[n]!;
    if (r.length > headers.length) {
      if (r.slice(headers.length).every((c) => c.trim() === '')) r.length = headers.length;
      else return { ok: false, error: `Row ${n + 1} has ${r.length} cells but the header has ${headers.length}.` };
    }
    while (r.length < headers.length) r.push('');
  }
  return { ok: true, headers, rows };
}

/** One CSV cell for a file people will open in a spreadsheet: formulas defused, quoted when needed. */
export function csvCell(value: string | number | null | undefined): string {
  let v = value === null || value === undefined ? '' : String(value);
  if (/^[=+\-@\t\r]/.test(v)) v = `'${v}`;
  return /[",\r\n]/.test(v) ? `"${v.replaceAll('"', '""')}"` : v;
}

export function toCsv(rows: (string | number | null | undefined)[][]): string {
  return rows.map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
}
