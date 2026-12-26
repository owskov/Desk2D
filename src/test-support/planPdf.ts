// Synthetic vector PDFs for the PDF import tests (pdf-import-side-01). Written here, no outside files.

/** Millimetres on paper to PDF points. */
export const MM_TO_PT = 72 / 25.4;
const A3_W = 420 * MM_TO_PT;
const A3_H = 297 * MM_TO_PT;

const latin1 = (s: string) => Uint8Array.from(s, (c) => c.charCodeAt(0) & 0xff);
const pt = (mm: number) => (mm * MM_TO_PT).toFixed(4);

export interface PlanPage {
  /** Raw content stream (PDF operators). Lengths in points. */
  content: string;
  rotate?: 90 | 180 | 270;
  width?: number;
  height?: number;
}

/** A PDF with Helvetica as /F1 on every page. `encrypt` adds an /Encrypt entry (password protected). */
export function buildPdf(pages: PlanPage[], opts: { encrypt?: boolean } = {}): Uint8Array {
  const objs: string[] = [];
  const add = (body: string) => {
    objs.push(body);
    return objs.length;
  };
  const catalog = add('');
  const pagesObj = add('');
  const font = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
  const kids: number[] = [];
  for (const p of pages) {
    const stream = add(`<< /Length ${p.content.length} >>\nstream\n${p.content}\nendstream`);
    kids.push(add(`<< /Type /Page /Parent ${pagesObj} 0 R /Rotate ${p.rotate ?? 0} /MediaBox [0 0 ${(p.width ?? A3_W).toFixed(4)} ${(p.height ?? A3_H).toFixed(4)}] ` +
      `/Resources << /Font << /F1 ${font} 0 R >> >> /Contents ${stream} 0 R >>`));
  }
  objs[catalog - 1] = `<< /Type /Catalog /Pages ${pagesObj} 0 R >>`;
  objs[pagesObj - 1] = `<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(' ')}] /Count ${kids.length} >>`;
  const encrypt = opts.encrypt ? add('<< /Filter /Standard /V 1 /R 2 /O (xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx) /U (xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx) /P -4 >>') : 0;
  let out = '%PDF-1.7\n';
  const offsets: number[] = [];
  objs.forEach((body, i) => {
    offsets.push(out.length);
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root ${catalog} 0 R${encrypt ? ` /Encrypt ${encrypt} 0 R /ID [<00> <00>]` : ''} >>\nstartxref\n${xref}\n%%EOF\n`;
  return latin1(out);
}

const text = (xMm: number, yMm: number, sizePt: number, s: string) =>
  `BT /F1 ${sizePt} Tf ${pt(xMm)} ${pt(yMm)} Td (${s}) Tj ET`;

/**
 * Page 1 of the plan: a 9000 mm wall drawn at 1:50 (180 mm on paper) from (40, 40) mm, a dashed centre line of 100 mm,
 * a door swing (quarter circle, radius 18 mm = 900 mm at 1:50) and the given title-block texts.
 */
export function planPageContent(titleTexts: string[]): string {
  const k = 0.5522847498 * 18 * MM_TO_PT;
  const cx = 40 * MM_TO_PT;
  const cy = 120 * MM_TO_PT;
  const r = 18 * MM_TO_PT;
  return [
    '0 0 0 RG 0.7 w',
    `${pt(40)} ${pt(40)} m ${pt(220)} ${pt(40)} l S`,
    `[${pt(6)} ${pt(3)}] 0 d ${pt(40)} ${pt(80)} m ${pt(140)} ${pt(80)} l S [] 0 d`,
    `${(cx + r).toFixed(4)} ${cy.toFixed(4)} m ${(cx + r).toFixed(4)} ${(cy + k).toFixed(4)} ${(cx + k).toFixed(4)} ${(cy + r).toFixed(4)} ${cx.toFixed(4)} ${(cy + r).toFixed(4)} c S`,
    ...titleTexts.map((s, i) => text(320, 30 - i * 6, 10, s)),
    text(40, 260, 14, 'GROUND FLOOR PLAN'),
  ].join('\n');
}

/** Page 2: a 50 x 50 mm detail square at (40, 40) mm and its title. */
export function detailPageContent(): string {
  return [`${pt(40)} ${pt(40)} ${pt(50)} ${pt(50)} re S`, text(40, 100, 10, 'DETAIL PAGE 2')].join('\n');
}

/** The plan as most offices send it: two A3 pages, "SCALE 1:50" in the title block of page 1. */
export function planTwoPagesPdf(titleTexts: string[] = ['SCALE 1:50', 'DRAWN 2026-12-26 11:50']): Uint8Array {
  return buildPdf([{ content: planPageContent(titleTexts) }, { content: detailPageContent() }]);
}
