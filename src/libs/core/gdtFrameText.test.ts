import { describe, expect, it } from 'vitest';
import { createBlankDocument, createDefaultLayouts, makeBaseProps, parseToleranceCellTokens, toleranceFrameText, type ToleranceEntity } from '@core/index';
import { parseDxf } from '@dxf/parser';
import { writeDxf } from '@dxf/writer';
import { parseDwg, writeDwgR2000WithReport } from '@dwg/index';
import { drawToleranceEntity } from '@renderer/advancedDraw';
import { exportDocumentToSvg } from '@export/svgExporter';
import { exportDocumentToPdf, summarizePdfExportSimplifications } from '@export/index';

interface RecordedCall {
  name: string;
  args: unknown[];
}

function makeMockCanvas() {
  const calls: RecordedCall[] = [];
  const ctx = {
    font: '',
    strokeStyle: '',
    fillStyle: '',
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    save: () => calls.push({ name: 'save', args: [] }),
    restore: () => calls.push({ name: 'restore', args: [] }),
    translate: (...args: unknown[]) => calls.push({ name: 'translate', args }),
    rotate: (...args: unknown[]) => calls.push({ name: 'rotate', args }),
    setLineDash: (...args: unknown[]) => calls.push({ name: 'setLineDash', args }),
    beginPath: () => calls.push({ name: 'beginPath', args: [] }),
    closePath: () => calls.push({ name: 'closePath', args: [] }),
    moveTo: (...args: unknown[]) => calls.push({ name: 'moveTo', args }),
    lineTo: (...args: unknown[]) => calls.push({ name: 'lineTo', args }),
    arc: (...args: unknown[]) => calls.push({ name: 'arc', args }),
    stroke: () => calls.push({ name: 'stroke', args: [] }),
    fill: () => calls.push({ name: 'fill', args: [] }),
    strokeRect: (...args: unknown[]) => calls.push({ name: 'strokeRect', args }),
    fillText: (...args: unknown[]) => calls.push({ name: 'fillText', args }),
    measureText: (t: string) => ({
      width: t.length * 10,
      actualBoundingBoxAscent: 10,
      actualBoundingBoxDescent: 0,
    }),
  } as unknown as CanvasRenderingContext2D;
  const texts = () => calls.filter((c) => c.name === 'fillText').map((c) => String(c.args[0]));
  const arcCount = () => calls.filter((c) => c.name === 'arc').length;
  return { ctx, calls, texts, arcCount };
}

function dxfWithModifiers(): string {
  return [
    '0', 'SECTION', '2', 'ENTITIES',
    '0', 'TOLERANCE', '8', '0', '3', 'Standard',
    '10', '10', '20', '20', '30', '0',
    '11', '1', '21', '0', '31', '0',
    '1', '{\\Fgdt;j}%%v{\\Fgdt;n}0.05{\\Fgdt;m}%%vA{\\Fgdt;l}%%vB{\\Fgdt;s}^J{\\Fgdt;b}%%v0.10{\\Fgdt;p}%%vC',
    '0', 'ENDSEC', '0', 'EOF', '',
  ].join('\n');
}

describe('GD&T material condition modifiers (Ⓜ, Ⓛ, Ⓢ, Ⓟ) across DXF, DWG, Canvas, SVG, and PDF', () => {
  const toScreen = (p: { x: number; y: number }) => ({ x: 200 + p.x * 4, y: 200 - p.y * 4 });

  it('draws DXF-opened TOLERANCE with Ⓜ, Ⓛ, Ⓢ, Ⓟ as vector circles + letters (never raw Unicode circled letters or ⌀)', () => {
    const doc = parseDxf(dxfWithModifiers(), 'gdt-mods.dxf');
    const tol = doc.entities.find((e): e is ToleranceEntity => e.type === 'tolerance')!;
    expect(tol).toBeDefined();

    const rec = makeMockCanvas();
    drawToleranceEntity(rec.ctx, tol, toScreen, 4, '#fff', false);

    const drawn = rec.texts();
    // Never pass U+24C2/24C1/24C8/24C5 or U+2300 raw to fillText (causes tofu boxes ☐ or tiny ø on Windows/Linux)
    for (const txt of drawn) {
      expect(txt).not.toMatch(/[ⓂⓁⓈⓅ⌀]/);
    }
    expect(drawn).toEqual(['Ø0.05', 'M', 'A', 'L', 'B', 'S', '0.10', 'P', 'C']);
    // 1 circle for position symbol + 4 modifier circles (M, L, S, P) = 5 arcs!
    expect(rec.arcCount()).toBe(5);
  });

  it('keeps identical vector circle rendering after DWG and DXF save + reopen', async () => {
    const doc = parseDxf(dxfWithModifiers(), 'gdt-mods.dxf');
    // Save as DWG and reopen
    const dwgDoc = (await parseDwg(writeDwgR2000WithReport(doc).bytes, 'gdt-mods.dwg')).doc;
    const dwgTol = dwgDoc.entities.find((e): e is ToleranceEntity => e.type === 'tolerance')!;
    expect(dwgTol).toBeDefined();

    const recDwg = makeMockCanvas();
    drawToleranceEntity(recDwg.ctx, dwgTol, toScreen, 4, '#fff', false);
    expect(recDwg.texts()).toEqual(['Ø0.05', 'M', 'A', 'L', 'B', 'S', '0.10', 'P', 'C']);
    expect(recDwg.arcCount()).toBe(5);

    // Save DWG-reopened doc back to DXF and reopen
    const dxfAgain = parseDxf(writeDxf(dwgDoc), 'gdt-mods-rt.dxf');
    const dxfTol = dxfAgain.entities.find((e): e is ToleranceEntity => e.type === 'tolerance')!;
    const recDxf = makeMockCanvas();
    drawToleranceEntity(recDxf.ctx, dxfTol, toScreen, 4, '#fff', false);
    expect(recDxf.texts()).toEqual(['Ø0.05', 'M', 'A', 'L', 'B', 'S', '0.10', 'P', 'C']);
    expect(recDxf.arcCount()).toBe(5);
  });

  it('exports SVG with vector <circle> + M/L/S/P letters and no raw Ⓜ/Ⓛ/Ⓢ/Ⓟ/⌀ text nodes', () => {
    const doc = parseDxf(dxfWithModifiers(), 'gdt-mods.dxf');
    const svg = exportDocumentToSvg(doc, { theme: 'light' } as never);
    expect(svg).not.toMatch(/[ⓂⓁⓈⓅ⌀⌖⊥]/);
    // At least 5 <circle> elements (1 for position symbol + 4 for M/L/S/P modifiers)
    const circles = svg.match(/<circle\b/g) ?? [];
    expect(circles.length).toBeGreaterThanOrEqual(5);
    expect(svg).toContain('>Ø0.05<');
    expect(svg).toContain('>M<');
    expect(svg).toContain('>L<');
    expect(svg).toContain('>S<');
    expect(svg).toContain('>P<');
  });

  it('exports PDF with vector circles + Helvetica M/L/S/P/Ø and zero unsupported-script warnings', () => {
    const doc = parseDxf(dxfWithModifiers(), 'gdt-mods.dxf');
    const notices = summarizePdfExportSimplifications(doc);
    expect(notices).toEqual([]);

    const layout = doc.layouts[1] ?? doc.layouts[0] ?? createDefaultLayouts()[0];
    const bytes = exportDocumentToPdf(doc, layout);
    const pdfText = new TextDecoder('latin1').decode(bytes);
    expect(bytes.length).toBeGreaterThan(500);
    // Helvetica WinAnsi text runs for M, L, S, P and Ø0.05 (WinAnsi 0xD8 = \330 or literal Latin-1 Ø)
    expect(pdfText).toMatch(/\(M\)\s*Tj/);
    expect(pdfText).toMatch(/\(L\)\s*Tj/);
    expect(pdfText).toMatch(/\(S\)\s*Tj/);
    expect(pdfText).toMatch(/\(P\)\s*Tj/);
  });

  it('renders Desk2D own frame and DXF-reopened frame identically on canvas', () => {
    const doc = createBlankDocument('own-vs-dxf', 'mm');
    const own: ToleranceEntity = {
      ...makeBaseProps(doc),
      type: 'tolerance',
      position: { x: 10, y: 20 },
      height: 5,
      symbol: 'position',
      diameterSymbol: true,
      toleranceValue: '0.05',
      materialCondition: 'M',
      datum1: 'A',
      datum2: 'B',
    };
    doc.entities = [own];
    const dxfDoc = parseDxf(writeDxf(doc), 'own.dxf');
    const fromDxf = dxfDoc.entities.find((e): e is ToleranceEntity => e.type === 'tolerance')!;

    const recOwn = makeMockCanvas();
    drawToleranceEntity(recOwn.ctx, own, toScreen, 4, '#fff', false);
    const recDxf = makeMockCanvas();
    drawToleranceEntity(recDxf.ctx, fromDxf, toScreen, 4, '#fff', false);

    expect(recDxf.texts()).toEqual(recOwn.texts());
    expect(recDxf.arcCount()).toBe(recOwn.arcCount());
  });

  it('tokenizes Unicode and ASCII modifiers including Ⓟ / (P) and round-trips (P) in toleranceFrameText', () => {
    expect(parseToleranceCellTokens('⌀0.05ⓂⓅ')).toEqual([
      { kind: 'text', text: 'Ø0.05' },
      { kind: 'modifier', letter: 'M' },
      { kind: 'modifier', letter: 'P' },
    ]);
    expect(parseToleranceCellTokens('A(L) B(S) C(P)')).toEqual([
      { kind: 'text', text: 'A' },
      { kind: 'modifier', letter: 'L' },
      { kind: 'text', text: 'B' },
      { kind: 'modifier', letter: 'S' },
      { kind: 'text', text: 'C' },
      { kind: 'modifier', letter: 'P' },
    ]);
    const doc = createBlankDocument('p-mod', 'mm');
    const tol: ToleranceEntity = {
      ...makeBaseProps(doc),
      type: 'tolerance',
      position: { x: 0, y: 0 },
      height: 5,
      symbol: 'position',
      diameterSymbol: true,
      toleranceValue: '0.1',
      materialCondition: 'M',
      datum1: 'A(P)',
    };
    expect(toleranceFrameText(tol, (ch) => ch, '^J')).toBe('{\\Fgdt;j}%%v{\\Fgdt;n}0.1{\\Fgdt;m}%%vA{\\Fgdt;p}');
  });
});
