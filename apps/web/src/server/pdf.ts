/**
 * A tiny text-only PDF writer (no dependency): pages of monospaced-free Helvetica lines, with bold headings and
 * automatic page breaks. Enough for printable audit sheets. Text outside Latin-1 is replaced with "?".
 */
export type PdfLine = { text: string; bold?: boolean; size?: number; gapBefore?: number };

const PAGE_W = 792; // US Letter landscape, points
const PAGE_H = 612;
const MARGIN = 40;

function escapeText(s: string): string {
  let out = '';
  for (const ch of s) {
    const code = ch.codePointAt(0)!;
    const safe = code === 9 ? ' ' : code < 32 || code > 255 ? '?' : ch;
    out += safe === '\\' || safe === '(' || safe === ')' ? `\\${safe}` : safe;
  }
  return out;
}

/** Wrap a line to fit the page width (approximate: Helvetica averages about half the font size per character). */
function wrap(text: string, size: number): string[] {
  const max = Math.max(20, Math.floor((PAGE_W - 2 * MARGIN) / (size * 0.5)));
  const out: string[] = [];
  let rest = text;
  while (rest.length > max) {
    let cut = rest.lastIndexOf(' ', max);
    if (cut < max / 2) cut = max;
    out.push(rest.slice(0, cut));
    rest = rest.slice(cut).trimStart();
  }
  out.push(rest);
  return out;
}

export function renderPdf(lines: PdfLine[], footer: string): Uint8Array {
  const pages: string[] = [];
  let ops: string[] = [];
  let y = PAGE_H - MARGIN;
  const finish = () => {
    ops.push(`BT /F1 8 Tf ${MARGIN} ${MARGIN / 2} Td (${escapeText(`${footer} - page ${pages.length + 1}`)}) Tj ET`);
    pages.push(ops.join('\n'));
    ops = [];
    y = PAGE_H - MARGIN;
  };
  for (const l of lines) {
    const size = l.size ?? 9;
    y -= l.gapBefore ?? 0;
    for (const part of wrap(l.text, size)) {
      if (y - size < MARGIN) finish();
      y -= size + 3;
      ops.push(`BT /${l.bold ? 'F2' : 'F1'} ${size} Tf ${MARGIN} ${y.toFixed(1)} Td (${escapeText(part)}) Tj ET`);
    }
  }
  finish();

  const objects: string[] = [];
  objects.push('<< /Type /Catalog /Pages 2 0 R >>');
  const firstPage = 5;
  objects.push(`<< /Type /Pages /Kids [${pages.map((_, i) => `${firstPage + i * 2} 0 R`).join(' ')}] /Count ${pages.length} >>`);
  objects.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
  objects.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>');
  pages.forEach((content, i) => {
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_W} ${PAGE_H}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${firstPage + i * 2 + 1} 0 R >>`);
    objects.push(`<< /Length ${Buffer.byteLength(content, 'latin1')} >>\nstream\n${content}\nendstream`);
  });

  let body = '%PDF-1.4\n';
  const offsets: number[] = [];
  objects.forEach((o, i) => {
    offsets.push(Buffer.byteLength(body, 'latin1'));
    body += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = Buffer.byteLength(body, 'latin1');
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new Uint8Array(Buffer.from(body, 'latin1'));
}
