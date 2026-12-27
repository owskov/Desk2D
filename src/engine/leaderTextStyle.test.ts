import { describe, expect, it } from 'vitest';
import {
  applyTextStyleToDoc,
  createBlankDocument,
  entityBBox,
  explodeEntity,
  makeBaseProps,
  type CadDocument,
  type InsertEntity,
  type LeaderEntity,
  type TextEntity,
  type TextStyle,
} from '@core/index';
import { parseDxf } from '@dxf/parser';
import { writeDxf } from '@dxf/writer';
import { writeDwgR2000 } from '@dwg/r2000Writer';
import { parseDwg } from '@dwg/reader';
import { exportDocumentToPdf } from '../libs/export/pdfExporter';
import { deserializeProject, serializeProject } from '../libs/export/projectIO';
import { exportDocumentToSvg } from '../libs/export/svgExporter';
import { resolveCommandName } from '@core/commands';
import { handleCommandInput, handleCommandPoint, startCommand } from './commandRunner';

function createLeaderViaCommand(doc: CadDocument, cmd: 'LEADER' | 'MLEADER', text: string): CadDocument {
  const canonical = resolveCommandName(cmd);
  expect(canonical).toBe('LEADER');
  const s0 = startCommand(canonical!, doc, new Set());
  expect(s0.nextState).toBeTruthy();
  const s1 = handleCommandPoint(s0.nextState!, { x: 0, y: 0 }, doc, 1);
  expect(s1.nextState).toBeTruthy();
  const s2 = handleCommandPoint(s1.nextState!, { x: 30, y: 20 }, doc, 1);
  expect(s2.nextState).toBeTruthy();
  const s3 = handleCommandInput(s2.nextState!, '', doc, null, 1);
  expect(s3.nextState?.mode).toBe('TEXT');
  const s4 = handleCommandInput(s3.nextState!, text, doc, null, 1);
  expect(s4.docPatch).toBeTypeOf('function');
  return s4.docPatch!(doc);
}

function withTechMonoStyle(
  doc: CadDocument,
  overrides: Partial<TextStyle> = {},
): CadDocument {
  const style: TextStyle = {
    name: 'TechMono',
    fontFamily: 'mono',
    height: 0,
    widthFactor: 0.85,
    obliqueDeg: 10,
    bold: true,
    italic: true,
    ...overrides,
  };
  return applyTextStyleToDoc(doc, style, true);
}

describe('LEADER / MLEADER text style inheritance, exports and round-trips', () => {
  it('keeps both UCS rotation and text style after DXF and DWG export', async () => {
    const doc = createLeaderViaCommand(withTechMonoStyle(createBlankDocument('Turn', 'mm')), 'LEADER', 'TURN');
    const leader = doc.entities.find((e): e is LeaderEntity => e.type === 'leader')!;
    leader.textRotation = Math.PI / 6;
    expect(exportDocumentToSvg(doc)).toMatch(/rotate\(-30\) skewX\(-10\) scale\(0\.85 1\)/);
    for (const reopened of [parseDxf(writeDxf(doc)), (await parseDwg(writeDwgR2000(doc))).doc]) {
      const note = reopened.entities.find((e): e is TextEntity => e.type === 'text' && e.text === 'TURN')!;
      expect(note.rotation).toBeCloseTo(Math.PI / 6, 5);
      expect(note.styleName).toBe('TechMono');
      expect(note.widthFactor).toBeCloseTo(0.85, 4);
    }
  });

  it('inherits active text style (font, width, oblique, bold, italic) on MLEADER and LEADER', () => {
    const base = withTechMonoStyle(createBlankDocument('LeaderStyle', 'mm'));
    const afterMleader = createLeaderViaCommand(base, 'MLEADER', 'MLEADER_NOTE');
    const leader = afterMleader.entities.find((e): e is LeaderEntity => e.type === 'leader') as any;
    expect(leader).toBeDefined();
    expect(leader.styleName).toBe('TechMono');
    expect(leader.fontFamily).toBe('mono');
    expect(leader.widthFactor).toBeCloseTo(0.85, 6);
    expect(leader.obliqueDeg).toBeCloseTo(10, 6);
    expect(leader.bold).toBe(true);
    expect(leader.italic).toBe(true);

    const afterLeader = createLeaderViaCommand(base, 'LEADER', 'LEADER_NOTE');
    const leader2 = afterLeader.entities.find((e): e is LeaderEntity => e.type === 'leader') as any;
    expect(leader2.styleName).toBe('TechMono');
    expect(leader2.fontFamily).toBe('mono');
    expect(leader2.widthFactor).toBeCloseTo(0.85, 6);
    expect(leader2.obliqueDeg).toBeCloseTo(10, 6);
    expect(leader2.bold).toBe(true);
    expect(leader2.italic).toBe(true);
  });

  it('uses fixed style height and annotative flag when defined on active text style (mm & in)', () => {
    for (const units of ['mm', 'in'] as const) {
      const fixedH = units === 'in' ? 0.25 : 6;
      const base = withTechMonoStyle(createBlankDocument(`Units_${units}`, units), {
        height: fixedH,
        annotative: true,
      });
      const next = createLeaderViaCommand(base, 'MLEADER', 'ANNO_CALLOUT');
      const leader = next.entities.find((e): e is LeaderEntity => e.type === 'leader') as any;
      expect(leader.textHeight).toBeCloseTo(fixedH, 6);
      expect(leader.annotative).toBe(true);
    }
  });

  it('preserves leader text style in SVG, PDF, DXF, DWG, explodeEntity and .f2d round-trip', async () => {
    const base = withTechMonoStyle(createBlankDocument('LeaderRoundTrip', 'mm'));
    const doc = createLeaderViaCommand(base, 'MLEADER', 'CHECK_STYLE');
    const leader = doc.entities.find((e): e is LeaderEntity => e.type === 'leader')!;

    // 1. explodeEntity (also used by DWG R2000 writer)
    const exploded = explodeEntity(leader, doc);
    expect(exploded).toBeTruthy();
    const explodedText = exploded!.find((e): e is TextEntity => e.type === 'text');
    expect(explodedText).toBeDefined();
    expect(explodedText!.styleName).toBe('TechMono');
    expect(explodedText!.fontFamily).toBe('mono');
    expect(explodedText!.widthFactor).toBeCloseTo(0.85, 6);
    expect(explodedText!.obliqueDeg).toBeCloseTo(10, 6);
    expect(explodedText!.bold).toBe(true);
    expect(explodedText!.italic).toBe(true);

    // 2. SVG export
    const svg = exportDocumentToSvg(doc);
    expect(svg).toContain('CHECK_STYLE');
    expect(svg).toMatch(/font-family="[^"]*Consolas[^"]*"/);
    expect(svg).toContain('font-weight="700"');
    expect(svg).toContain('font-style="italic"');
    expect(svg).toContain('skewX(-10)');
    expect(svg).toContain('scale(0.85 1)');

    // 3. PDF export (Core-14 Courier-BoldOblique)
    const pdfBytes = exportDocumentToPdf(doc, {
      ...doc.layouts[0],
      paperSize: 'A4',
      orientation: 'landscape',
      scale: 1,
      monochrome: false,
      showTitleBlock: false,
    });
    const pdfText = new TextDecoder('latin1').decode(pdfBytes);
    expect(pdfText).toContain('Courier-BoldOblique');
    expect(pdfText).toContain('CHECK_STYLE');

    // 4. DXF round-trip
    const dxfStr = writeDxf(doc);
    const dxfDoc = parseDxf(dxfStr);
    const dxfStyle = dxfDoc.textStyles?.find((s) => s.name === 'TechMono');
    expect(dxfStyle?.fontFamily).toBe('mono');
    expect(dxfStyle?.bold).toBe(true);
    expect(dxfStyle?.italic).toBe(true);
    const dxfText = dxfDoc.entities.find((e): e is TextEntity => e.type === 'text' && e.text === 'CHECK_STYLE');
    expect(dxfText).toBeDefined();
    expect(dxfText!.styleName).toBe('TechMono');
    expect(dxfText!.widthFactor).toBeCloseTo(0.85, 4);
    expect(dxfText!.obliqueDeg).toBeCloseTo(10, 3);

    // 5. DWG R2000 round-trip
    const dwgBytes = writeDwgR2000(doc);
    const { doc: dwgDoc } = await parseDwg(dwgBytes);
    const dwgStyle = dwgDoc.textStyles?.find((s) => s.name === 'TechMono');
    expect(dwgStyle?.fontFamily).toBe('mono');
    expect(dwgStyle?.bold).toBe(true);
    expect(dwgStyle?.italic).toBe(true);
    const dwgText = dwgDoc.entities.find((e): e is TextEntity => e.type === 'text' && e.text === 'CHECK_STYLE');
    expect(dwgText).toBeDefined();
    expect(dwgText!.styleName).toBe('TechMono');
    expect(dwgText!.widthFactor).toBeCloseTo(0.85, 4);
    expect(dwgText!.obliqueDeg).toBeCloseTo(10, 2);

    // 6. .f2d project round-trip
    const f2d = serializeProject(doc);
    const reopened = deserializeProject(f2d);
    const reopenedLeader = reopened.entities.find((e): e is LeaderEntity => e.type === 'leader') as any;
    expect(reopenedLeader.styleName).toBe('TechMono');
    expect(reopenedLeader.fontFamily).toBe('mono');
    expect(reopenedLeader.widthFactor).toBeCloseTo(0.85, 6);
    expect(reopenedLeader.obliqueDeg).toBeCloseTo(10, 6);
    expect(reopenedLeader.bold).toBe(true);
    expect(reopenedLeader.italic).toBe(true);
  });

  it('keeps legacy leaders without style unchanged and handles empty text, long text, blocks and annotative scale', async () => {
    const base = withTechMonoStyle(createBlankDocument('LeaderEdgeCases', 'mm'));
    base.settings.annotativeScale = 5;
    const legacy: LeaderEntity = {
      ...makeBaseProps(base),
      type: 'leader',
      points: [{ x: 0, y: 0 }, { x: 20, y: 15 }],
      text: 'LEGACY_PLAIN',
      textHeight: 5,
    };
    const emptyTextLeader: LeaderEntity = {
      ...makeBaseProps(base),
      type: 'leader',
      points: [{ x: 0, y: 40 }, { x: 20, y: 55 }],
      text: '',
      textHeight: 5,
      ...( { styleName: 'TechMono', fontFamily: 'mono' } as any ),
    };
    const longText = 'LONG_CALLOUT_'.repeat(18);
    const longLeader: LeaderEntity = {
      ...makeBaseProps(base),
      type: 'leader',
      points: [{ x: 0, y: 80 }, { x: 20, y: 95 }],
      text: longText,
      textHeight: 5,
      ...( { styleName: 'TechMono', fontFamily: 'mono', widthFactor: 1.5, obliqueDeg: 8, annotative: true } as any ),
    };
    const blkLeader: LeaderEntity = {
      ...makeBaseProps(base),
      type: 'leader',
      points: [{ x: 0, y: 0 }, { x: 15, y: 10 }],
      text: 'IN_BLOCK',
      textHeight: 4,
      ...( { styleName: 'TechMono', fontFamily: 'mono', widthFactor: 0.85, obliqueDeg: 10, bold: true, italic: true } as any ),
    };
    base.blocks.CALLOUT_BLK = {
      name: 'CALLOUT_BLK',
      basePoint: { x: 0, y: 0 },
      entities: [blkLeader],
    };
    const ins: InsertEntity = {
      ...makeBaseProps(base),
      type: 'insert',
      blockName: 'CALLOUT_BLK',
      position: { x: 100, y: 0 },
      scaleX: 1,
      scaleY: 1,
      rotation: 0,
    };
    const doc: CadDocument = { ...base, entities: [legacy, emptyTextLeader, longLeader, ins] };

    // Legacy leader stays plain sans without skew/scale/bold/italic in SVG
    const svg = exportDocumentToSvg({ ...base, entities: [legacy] });
    expect(svg).toContain('LEGACY_PLAIN');
    expect(svg).not.toContain('font-weight="700"');
    expect(svg).not.toContain('font-style="italic"');
    expect(svg).not.toContain('skewX(');

    // Block leader keeps TechMono in SVG
    const blkSvg = exportDocumentToSvg({ ...base, entities: [ins] });
    expect(blkSvg).toContain('IN_BLOCK');
    expect(blkSvg).toMatch(/font-family="[^"]*Consolas[^"]*"/);
    expect(blkSvg).toContain('skewX(-10)');

    // Annotative leader BBox expands with annotativeScale and widthFactor
    const plainBb = entityBBox({ ...longLeader, annotative: false, widthFactor: 1 } as any, doc);
    const annoBb = entityBBox(longLeader, doc);
    expect(annoBb.maxX - annoBb.minX).toBeGreaterThan((plainBb.maxX - plainBb.minX) * 4);

    // Empty + long + block survive SVG, PDF, DXF and DWG without error
    expect(exportDocumentToSvg(doc)).toContain(longText);
    const pdfBytes = exportDocumentToPdf(doc, {
      ...doc.layouts[0],
      paperSize: 'A3',
      orientation: 'landscape',
      scale: 1,
      monochrome: false,
      showTitleBlock: false,
    });
    expect(pdfBytes.byteLength).toBeGreaterThan(500);
    const dxfDoc = parseDxf(writeDxf(doc));
    expect(dxfDoc.entities.some((e) => e.type === 'text' && e.text === longText)).toBe(true);
    const { doc: dwgDoc } = await parseDwg(writeDwgR2000(doc));
    expect(dwgDoc.entities.some((e) => e.type === 'text' && e.text === longText)).toBe(true);
  });

  it('preserves inline leader font/bold/italic overrides across DXF and DWG, and reads DXF MULTILEADER style handle', async () => {
    const base = createBlankDocument('InlineLeader', 'mm');
    const overrideLeader: LeaderEntity = {
      ...makeBaseProps(base),
      type: 'leader',
      points: [{ x: 0, y: 0 }, { x: 25, y: 15 }],
      text: 'INLINE_SERIF_BI',
      textHeight: 5,
      styleName: 'Standard',
      fontFamily: 'serif',
      bold: true,
      italic: true,
      widthFactor: 1.2,
      obliqueDeg: 12,
    };
    const doc: CadDocument = { ...base, entities: [overrideLeader] };

    // DXF round-trip synthesizes Desk2D_Serif_BI
    const dxfDoc = parseDxf(writeDxf(doc));
    const dxfTxt = dxfDoc.entities.find((e): e is TextEntity => e.type === 'text' && e.text === 'INLINE_SERIF_BI');
    expect(dxfTxt?.styleName).toBeTruthy();
    const dxfSt = dxfDoc.textStyles?.find((s) => s.name === dxfTxt?.styleName);
    expect(dxfSt?.fontFamily).toBe('serif');
    expect(dxfSt?.bold).toBe(true);
    expect(dxfSt?.italic).toBe(true);

    // DWG R2000 round-trip also synthesizes style and keeps serif/bold/italic
    const { doc: dwgDoc } = await parseDwg(writeDwgR2000(doc));
    const dwgTxt = dwgDoc.entities.find((e): e is TextEntity => e.type === 'text' && e.text === 'INLINE_SERIF_BI');
    expect(dwgTxt?.styleName).toBeTruthy();
    const dwgSt = dwgDoc.textStyles?.find((s) => s.name === dwgTxt?.styleName);
    expect(dwgSt?.fontFamily).toBe('serif');
    expect(dwgSt?.bold).toBe(true);
    expect(dwgSt?.italic).toBe(true);

    // DXF MULTILEADER with 340 handle pointing to STYLE table record
    const syntheticMleaderDxf = [
      '0', 'SECTION', '2', 'TABLES',
      '0', 'TABLE', '2', 'STYLE', '70', '1',
      '0', 'STYLE', '5', '2A', '2', 'TechMono', '70', '0', '40', '0', '41', '0.85', '50', '10', '3', 'consola.ttf',
      '0', 'ENDTAB', '0', 'ENDSEC',
      '0', 'SECTION', '2', 'ENTITIES',
      '0', 'MULTILEADER', '8', '0',
      '300', 'CONTEXT_DATA{',
      '304', 'IMPORTED_ML', '41', '5', '340', '2A',
      '302', 'LEADER{', '10', '20', '20', '20',
      '304', 'LEADER_LINE{', '10', '0', '20', '0', '305', '}',
      '303', '}',
      '301', '}',
      '0', 'ENDSEC', '0', 'EOF',
    ].join('\n');
    const parsedMl = parseDxf(syntheticMleaderDxf);
    const ml = parsedMl.entities.find((e): e is LeaderEntity => e.type === 'leader');
    expect(ml?.text).toBe('IMPORTED_ML');
    expect(ml?.styleName).toBe('TechMono');
  });

  it('bounds styled/wide/bold/oblique leader text generously enough for ZE, SVG viewBox and PDF fit-to-page (User Test R1 Bug #1)', () => {
    let doc = createBlankDocument('BoldSerifWideBounds', 'mm');
    doc = applyTextStyleToDoc(
      doc,
      {
        name: 'BoldSerifWide',
        fontFamily: 'serif',
        height: 0,
        widthFactor: 1.4,
        obliqueDeg: 15,
        bold: true,
        italic: false,
      },
      true,
    );
    const base = makeBaseProps(doc);
    const plate = {
      ...base,
      id: 'plate',
      type: 'polyline' as const,
      closed: true,
      vertices: [{ x: 0, y: 0 }, { x: 120, y: 0 }, { x: 120, y: 80 }, { x: 0, y: 80 }],
    };
    const wideLeader: LeaderEntity = {
      ...base,
      id: 'wide_ldr',
      type: 'leader',
      points: [{ x: 95, y: 50 }, { x: 115, y: 95 }, { x: 130, y: 95 }],
      text: 'DRILL 20 THRU',
      textHeight: 10,
      arrowSize: 3,
      styleName: 'BoldSerifWide',
      fontFamily: 'serif',
      widthFactor: 1.4,
      obliqueDeg: 15,
      bold: true,
      italic: false,
    };
    doc = { ...doc, entities: [plate, wideLeader] };

    // Actual Bold Georgia 14.44pt * 1.4 + skewX(-15) reaches x ≈ 313 from origin x = 134
    const bb = entityBBox(wideLeader, doc);
    expect(bb.maxX).toBeGreaterThanOrEqual(318);

    const svg = exportDocumentToSvg(doc);
    const vbMatch = svg.match(/viewBox="([^"]+)"/);
    expect(vbMatch).toBeTruthy();
    const [vx, , vw] = vbMatch![1].split(/\s+/).map(Number);
    expect(vx + vw).toBeGreaterThanOrEqual(325);
  });

  it('bounds reopened DXF/DWG styled text entities generously enough for ZE and SVG viewBox (User Test R2 Bug #1)', async () => {
    let doc = createBlankDocument('BoldSerifWideReopenBounds', 'mm');
    doc = applyTextStyleToDoc(
      doc,
      {
        name: 'BoldSerifWide',
        fontFamily: 'serif',
        height: 0,
        widthFactor: 1.4,
        obliqueDeg: 15,
        bold: true,
        italic: false,
      },
      true,
    );
    const base = makeBaseProps(doc);
    const longCallout = 'SURFACE FINISH Ra 1.6 ALL OVER — BREAK SHARP EDGES 0.5 MAX BEFORE ANODIZING';
    const longLeader: LeaderEntity = {
      ...base,
      id: 'long_ldr',
      type: 'leader',
      points: [{ x: 0, y: 0 }, { x: 20, y: 20 }, { x: 40, y: 20 }],
      text: longCallout,
      textHeight: 10,
      arrowSize: 3,
      styleName: 'BoldSerifWide',
      fontFamily: 'serif',
      widthFactor: 1.4,
      obliqueDeg: 15,
      bold: true,
      italic: false,
    };
    doc = { ...doc, entities: [longLeader] };

    for (const reopened of [parseDxf(writeDxf(doc)), (await parseDwg(writeDwgR2000(doc))).doc]) {
      const svg = exportDocumentToSvg(reopened);
      const vbMatch = svg.match(/viewBox="([^"]+)"/);
      expect(vbMatch).toBeTruthy();
      const [vx, , vw] = vbMatch![1].split(/\s+/).map(Number);
      // Rendered Bold Georgia 14.44pt * 1.4 from x=44 reaches ~1143; viewBox must not clip it
      expect(vx + vw).toBeGreaterThanOrEqual(1160);
    }
  });
});
