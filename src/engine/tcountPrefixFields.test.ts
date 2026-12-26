import { describe, expect, it } from 'vitest';
import {
  autoNumberEntities,
  COMMAND_CATALOG,
  createBlankDocument,
  loadAppLanguage,
  makeBaseProps,
  resolveBlockAttributeTexts,
  SUPPORTED_APP_LANGUAGES,
  type CadDocument,
  type CadEntity,
  type InsertEntity,
  type MTextEntity,
  type TextEntity,
} from '@core/index';
import { commandChoiceLabel, commandHistoryLine, commandPrompt } from '@core/commandDisplay';
import { evaluateFieldText, refreshDocumentFields } from '@scripting/fieldsAndFormulas';
import { parseDxf, writeDxf } from '@dxf/index';
import { parseDwg } from '@dwg/index';
import { serializeDrawingDwg } from '../libs/export/drawingDwg';
import { exportDocumentToPdf } from '../libs/export/pdfExporter';
import { deserializeProject, serializeProject } from '../libs/export/projectIO';
import { handleCommandInput, handleCommandPoint, startCommand } from './commandRunner';

function textEnt(doc: CadDocument, id: string, text: string, x: number, y: number, extra: Partial<TextEntity> = {}): TextEntity {
  return {
    ...makeBaseProps(doc),
    id,
    type: 'text',
    position: { x, y },
    text,
    height: 5,
    rotation: 0,
    align: 'left',
    ...extra,
  };
}

function mtextEnt(doc: CadDocument, id: string, text: string, x: number, y: number, extra: Partial<MTextEntity> = {}): MTextEntity {
  return {
    ...makeBaseProps(doc),
    id,
    type: 'mtext',
    position: { x, y },
    text,
    height: 5,
    width: 80,
    rotation: 0,
    lineSpacing: 1.35,
    ...extra,
  };
}

function applyRes(doc: CadDocument, res: ReturnType<typeof handleCommandInput>): CadDocument {
  return res.docPatch ? res.docPatch(doc) : doc;
}

describe('TCOUNT: prefix/suffix/replace modes, dedup, empty click, fields, blocks, locked layers & MTEXT', () => {
  it('K5: defaults to Before (prefix) for component names, previews the first text, and preserves all 8 names', () => {
    const doc = createBlankDocument('sheet', 'mm');
    const names = [
      'PUMP UNIT',
      'CHECK VALVE',
      'STOP VALVE',
      'FILTER',
      'HEAT EXCHANGER',
      'PRESSURE GAUGE',
      'FLOW METER',
      'DRAIN VALVE',
    ];
    names.forEach((name, idx) => {
      doc.entities.push(textEnt(doc, `t${idx + 1}`, name, 20, 200 - idx * 20));
    });

    const ids = new Set(names.map((_, i) => `t${i + 1}`));
    const started = startCommand('TCOUNT', doc, ids);
    expect(started.nextState?.name).toBe('TCOUNT');
    expect(started.nextState?.mode).toBe('prefix');
    // Visible placement buttons with Before active
    const opts = started.nextState?.options ?? [];
    expect(opts.find((o) => o.keyword === 'BEFORE')?.pressed).toBe(true);
    expect(opts.find((o) => o.keyword === 'AFTER')?.pressed).toBeFalsy();
    expect(opts.find((o) => o.keyword === 'REPLACE')?.pressed).toBeFalsy();
    // Prompt previews the first text before anything changes
    expect(started.nextState?.prompt).toContain('PUMP UNIT');
    expect(started.nextState?.prompt).toContain('1 PUMP UNIT');

    // Apply P-1, P-2 … top -> bottom
    const res = handleCommandInput(started.nextState!, 'P-,1,1,0,,y', doc, null, 1);
    expect(res.nextState).toBeNull();
    expect(res.pushUndo).toBe(true);
    const after = applyRes(doc, res);
    const got = names.map((_, i) => (after.entities.find((e) => e.id === `t${i + 1}`) as TextEntity).text);
    expect(got).toEqual([
      'P-1 PUMP UNIT',
      'P-2 CHECK VALVE',
      'P-3 STOP VALVE',
      'P-4 FILTER',
      'P-5 HEAT EXCHANGER',
      'P-6 PRESSURE GAUGE',
      'P-7 FLOW METER',
      'P-8 DRAIN VALVE',
    ]);
  });

  it('Krav 1: switches between Before, After and Replace with live prompt examples; defaults to Replace when all are numbers or empty', () => {
    const doc = createBlankDocument('sheet', 'mm');
    doc.entities.push(
      textEnt(doc, 'a', 'PUMP UNIT', 0, 20),
      textEnt(doc, 'b', 'VALVE', 0, 0),
    );
    let st = startCommand('TCOUNT', doc, new Set(['a', 'b'])).nextState!;
    expect(st.mode).toBe('prefix');
    expect(st.prompt).toContain('1 PUMP UNIT');

    const afterStep = handleCommandInput(st, 'AFTER', doc, null, 1);
    expect(afterStep.pushUndo).toBeFalsy();
    st = afterStep.nextState!;
    expect(st.mode).toBe('suffix');
    expect(st.options.find((o) => o.keyword === 'AFTER')?.pressed).toBe(true);
    expect(st.prompt).toContain('PUMP UNIT 1');

    const suffixed = applyRes(doc, handleCommandInput(st, 'P-,1,1,0,,y', doc, null, 1));
    expect((suffixed.entities.find((e) => e.id === 'a') as TextEntity).text).toBe('PUMP UNIT P-1');
    expect((suffixed.entities.find((e) => e.id === 'b') as TextEntity).text).toBe('VALVE P-2');

    const repStep = handleCommandInput(st, 'REPLACE', doc, null, 1);
    st = repStep.nextState!;
    expect(st.mode).toBe('overwrite');
    expect(st.options.find((o) => o.keyword === 'REPLACE')?.pressed).toBe(true);
    expect(st.prompt).toContain('→ "1"');
    const replaced = applyRes(doc, handleCommandInput(st, 'P-,1,1,0,,y', doc, null, 1));
    expect((replaced.entities.find((e) => e.id === 'a') as TextEntity).text).toBe('P-1');
    expect((replaced.entities.find((e) => e.id === 'b') as TextEntity).text).toBe('P-2');

    // Pure numbers and empty texts default to Replace
    const numDoc = createBlankDocument('nums', 'mm');
    numDoc.entities.push(
      textEnt(numDoc, 'n1', '1', 0, 20),
      textEnt(numDoc, 'n2', '02', 20, 20),
      textEnt(numDoc, 'n3', '', 40, 20),
    );
    const numStart = startCommand('TCOUNT', numDoc, new Set(['n1', 'n2', 'n3']));
    expect(numStart.nextState?.mode).toBe('overwrite');
    expect(numStart.nextState?.options.find((o) => o.keyword === 'REPLACE')?.pressed).toBe(true);
  });

  it('Krav 2: re-running the same numbering on "P-1 PUMP UNIT" never duplicates the prefix or suffix', () => {
    const doc = createBlankDocument('dedup', 'mm');
    doc.entities.push(
      textEnt(doc, 't1', 'P-1 PUMP UNIT', 0, 40),
      textEnt(doc, 't2', 'P-3 CHECK VALVE', 0, 20),
      textEnt(doc, 't3', 'P-1', 0, 0),
    );
    const r1 = autoNumberEntities(doc, ['t1', 't2', 't3'], { prefix: 'P-', start: 1, step: 1, order: 'y', mode: 'prefix' });
    expect((r1.doc.entities.find((e) => e.id === 't1') as TextEntity).text).toBe('P-1 PUMP UNIT');
    expect((r1.doc.entities.find((e) => e.id === 't2') as TextEntity).text).toBe('P-2 CHECK VALVE');
    expect((r1.doc.entities.find((e) => e.id === 't3') as TextEntity).text).toBe('P-3');

    // Suffix dedup
    const sufDoc = createBlankDocument('dedup-suf', 'mm');
    sufDoc.entities.push(textEnt(sufDoc, 's1', 'PUMP UNIT P-1', 0, 20));
    const r2 = autoNumberEntities(sufDoc, ['s1'], { prefix: 'P-', start: 1, step: 1, order: 'y', mode: 'suffix' });
    expect((r2.doc.entities.find((e) => e.id === 's1') as TextEntity).text).toBe('PUMP UNIT P-1');

    // Plain numeric dedup does not eat unrelated measurements like "100 mm"
    const plainDoc = createBlankDocument('plain', 'mm');
    plainDoc.entities.push(
      textEnt(plainDoc, 'p1', '1 PUMP UNIT', 0, 20),
      textEnt(plainDoc, 'p2', '100 mm', 20, 20),
    );
    const r3 = autoNumberEntities(plainDoc, ['p1', 'p2'], { prefix: '', start: 1, step: 1, order: 'x', mode: 'prefix' });
    expect((r3.doc.entities.find((e) => e.id === 'p1') as TextEntity).text).toBe('1 PUMP UNIT');
    expect((r3.doc.entities.find((e) => e.id === 'p2') as TextEntity).text).toBe('2 100 mm');
  });

  it('Krav 3: clicking in empty space during TCOUNT pick starts window selection', () => {
    const doc = createBlankDocument('win', 'mm');
    doc.entities.push(
      textEnt(doc, 't1', 'PUMP UNIT', 20, 20),
      textEnt(doc, 't2', 'CHECK VALVE', 40, 20),
    );
    const started = startCommand('TCOUNT', doc, new Set());
    expect(started.nextState?.mode).toBe('SELECT');
    const firstCorner = handleCommandPoint(started.nextState!, { x: 0, y: 0 }, doc, 1);
    expect(firstCorner.nextState?.mode).toBe('SELECT_W');
    expect(firstCorner.nextState?.points).toEqual([{ x: 0, y: 0 }]);
    const secondCorner = handleCommandPoint(firstCorner.nextState!, { x: 100, y: 50 }, doc, 1);
    expect(secondCorner.nextState?.mode).toBe('SELECT');
    expect(new Set(secondCorner.nextState?.entityIds)).toEqual(new Set(['t1', 't2']));
  });

  it('Fund 5 / Krav 4a: field text becomes plain text with displayed value and survives refresh, F2D, DXF, DWG and PDF', async () => {
    const doc = createBlankDocument('pump_sheet.f2d', 'mm');
    doc.entities.push(
      textEnt(doc, 'fld', 'stale', 10, 20, { fieldExpr: '%<\\AcVar Filename>%' }),
    );
    const st = startCommand('TCOUNT', doc, new Set(['fld'])).nextState!;
    expect(st.mode).toBe('prefix');
    expect(st.prompt).toContain('pump_sheet.f2d');

    const res = handleCommandInput(st, 'P-,1,1', doc, null, 1);
    expect(res.logs?.join(' ')).toMatch(/1 field converted to plain text/i);
    const after = applyRes(doc, res);
    const numbered = after.entities.find((e) => e.id === 'fld') as TextEntity;
    expect(numbered.text).toBe('P-1 pump_sheet.f2d');
    expect(numbered.fieldExpr).toBeUndefined();

    // Refresh All Fields must NOT overwrite it
    const refreshed = refreshDocumentFields(after);
    expect((refreshed.entities.find((e) => e.id === 'fld') as TextEntity).text).toBe('P-1 pump_sheet.f2d');

    // F2D roundtrip + refresh
    const f2dDoc = refreshDocumentFields(deserializeProject(serializeProject(after), 'other_name.f2d'));
    const f2dTxt = f2dDoc.entities.find((e) => e.id === 'fld') as TextEntity;
    expect(f2dTxt.text).toBe('P-1 pump_sheet.f2d');
    expect(f2dTxt.fieldExpr).toBeUndefined();

    // DXF export + reimport
    const dxfDoc = parseDxf(writeDxf(after), 'other_name.dxf');
    expect(dxfDoc.entities.some((e) => e.type === 'text' && e.text === 'P-1 pump_sheet.f2d')).toBe(true);

    // DWG export + reimport
    const dwgOut = await serializeDrawingDwg(after);
    const dwgRes = await parseDwg(dwgOut.bytes, 'other_name.dwg');
    expect(dwgRes.doc.entities.some((e) => e.type === 'text' && e.text === 'P-1 pump_sheet.f2d')).toBe(true);

    // PDF export contains the numbered text
    const pdfBytes = exportDocumentToPdf(after, after.layouts[0]);
    const pdfText = new TextDecoder('latin1').decode(pdfBytes);
    expect(pdfText).toContain('P-1 pump_sheet.f2d');
  });

  it('Fund 5 / Krav 4b: blocks use first visible editable attribute; blocks without one are skipped with message and never invent TAG', () => {
    const doc = createBlankDocument('blocks', 'mm');
    doc.blocks.VALVE = {
      name: 'VALVE',
      basePoint: { x: 0, y: 0 },
      entities: [{ ...makeBaseProps(doc), id: 'vl1', type: 'circle', center: { x: 0, y: 0 }, radius: 10 }],
      attDefs: [
        { tag: 'SECRET', prompt: 'Hidden', defaultValue: 'H', position: { x: 0, y: -15 }, height: 3, invisible: true },
        { tag: 'FIXED', prompt: 'Const', defaultValue: 'CONST', position: { x: 0, y: -10 }, height: 3, constant: true },
        { tag: 'POS', prompt: 'Position', defaultValue: 'VALVE', position: { x: 0, y: 12 }, height: 4 },
      ],
    };
    doc.blocks.PLAIN = {
      name: 'PLAIN',
      basePoint: { x: 0, y: 0 },
      entities: [{ ...makeBaseProps(doc), id: 'pl1', type: 'circle', center: { x: 0, y: 0 }, radius: 10 }],
    };
    // Insert with NO attributes map populated yet (Fund 5!)
    const ins1: InsertEntity = {
      ...makeBaseProps(doc), id: 'i1', type: 'insert', blockName: 'VALVE',
      position: { x: 10, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0,
    };
    const ins2: InsertEntity = {
      ...makeBaseProps(doc), id: 'i2', type: 'insert', blockName: 'PLAIN',
      position: { x: 50, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0,
    };
    doc.entities.push(ins1, ins2);

    const st = startCommand('TCOUNT', doc, new Set(['i1', 'i2'])).nextState!;
    const res = handleCommandInput(st, 'D-,1,1,2', doc, null, 1);
    const after = applyRes(doc, res);

    const a1 = after.entities.find((e) => e.id === 'i1') as InsertEntity;
    expect(a1.attributes?.POS).toBe('D-01 VALVE');
    expect(a1.attributes?.TAG).toBeUndefined();
    expect(a1.attributes?.SECRET).toBeUndefined();
    expect(a1.attributes?.FIXED).toBeUndefined();
    const rendered = resolveBlockAttributeTexts(a1, after.blocks.VALVE);
    expect(rendered.some((t) => t.visible && t.text === 'D-01 VALVE')).toBe(true);

    const a2 = after.entities.find((e) => e.id === 'i2') as InsertEntity;
    expect(a2.attributes).toBeUndefined();
    expect(res.logs?.join(' ')).toMatch(/without a visible attribute|no visible attribute/i);

    // Selecting ONLY a plain block reports clearly and invents nothing
    const onlyPlain = startCommand('TCOUNT', doc, new Set(['i2']));
    expect(onlyPlain.logs?.join(' ')).toMatch(/visible attribute/i);
  });

  it('Krav 5: objects on locked layers are untouched with skip count, and MTEXT keeps entity & inline formatting', () => {
    const doc = createBlankDocument('locked-mtext', 'mm');
    doc.layers.push({
      name: 'LOCKED_TXT',
      color: '#ffaa00',
      linetype: 'CONTINUOUS',
      lineweight: 0.25,
      visible: true,
      frozen: false,
      locked: true,
      printable: true,
    });
    doc.entities.push(
      mtextEnt(doc, 'm1', '{\\fArial|b1;PUMP UNIT}\\PDetail A', 10, 40, { bold: true, italic: true, backgroundMask: true }),
      textEnt(doc, 'l1', 'DO NOT TOUCH', 10, 20, { layer: 'LOCKED_TXT' }),
      mtextEnt(doc, 'm2', '\\H2x;\\C1;CHECK VALVE', 10, 0),
    );

    const st = startCommand('TCOUNT', doc, new Set(['m1', 'l1', 'm2'])).nextState!;
    const res = handleCommandInput(st, 'P-,1,1,0,,y', doc, null, 1);
    const after = applyRes(doc, res);

    // Locked entity untouched and did not consume P-2
    expect((after.entities.find((e) => e.id === 'l1') as TextEntity).text).toBe('DO NOT TOUCH');
    expect(res.logs?.join(' ')).toMatch(/skipped 1.*locked/i);

    // MTEXT preserved both entity props and inline codes
    const m1 = after.entities.find((e) => e.id === 'm1') as MTextEntity;
    expect(m1.text).toBe('{\\fArial|b1;P-1 PUMP UNIT}\\PDetail A');
    expect(m1.bold).toBe(true);
    expect(m1.italic).toBe(true);
    expect(m1.backgroundMask).toBe(true);

    const m2 = after.entities.find((e) => e.id === 'm2') as MTextEntity;
    expect(m2.text).toBe('\\H2x;\\C1;P-2 CHECK VALVE');

    // Re-running on formatted MTEXT does not duplicate P-1
    const rerun = autoNumberEntities(after, ['m1', 'm2'], { prefix: 'P-', start: 1, step: 1, order: 'y', mode: 'prefix' });
    expect((rerun.doc.entities.find((e) => e.id === 'm1') as MTextEntity).text).toBe('{\\fArial|b1;P-1 PUMP UNIT}\\PDetail A');
    expect((rerun.doc.entities.find((e) => e.id === 'm2') as MTextEntity).text).toBe('\\H2x;\\C1;P-2 CHECK VALVE');

    // Suffix & overwrite preserve inline MTEXT formatting too
    const suf = autoNumberEntities(doc, ['m2'], { prefix: 'P-', start: 1, step: 1, mode: 'suffix' });
    expect((suf.doc.entities.find((e) => e.id === 'm2') as MTextEntity).text).toBe('\\H2x;\\C1;CHECK VALVE P-1');
    const ov = autoNumberEntities(doc, ['m1'], { prefix: 'P-', start: 1, step: 1, mode: 'overwrite' });
    expect((ov.doc.entities.find((e) => e.id === 'm1') as MTextEntity).text).toBe('{\\fArial|b1;P-1}');
  });

  it('Krav 6: removes (FR-021) from TCOUNT help and translates new TCOUNT prompts, buttons and messages across all 13 languages', async () => {
    const tcountCmd = COMMAND_CATALOG.find((c) => c.name === 'TCOUNT');
    expect(tcountCmd?.description).not.toContain('FR-021');
    expect(tcountCmd?.description).toMatch(/Before.*After.*Replace/);

    const doc = createBlankDocument('i18n', 'mm');
    doc.layers.push({
      name: 'LOCKED_I18N',
      color: '#ffaa00',
      linetype: 'CONTINUOUS',
      lineweight: 0.25,
      visible: true,
      frozen: false,
      locked: true,
      printable: true,
    });
    doc.blocks.NO_ATTR = {
      name: 'NO_ATTR',
      basePoint: { x: 0, y: 0 },
      entities: [{ ...makeBaseProps(doc), id: 'na1', type: 'circle', center: { x: 0, y: 0 }, radius: 5 }],
    };
    doc.entities.push(
      textEnt(doc, 't1', 'PUMP UNIT', 0, 0),
      textEnt(doc, 't2', 'LOCKED', 20, 0, { layer: 'LOCKED_I18N' }),
      { ...makeBaseProps(doc), id: 'b1', type: 'insert', blockName: 'NO_ATTR', position: { x: 40, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0 },
    );
    const st = startCommand('TCOUNT', doc, new Set(['t1', 't2', 'b1'])).nextState!;
    const done = handleCommandInput(st, 'P-,1,1', doc, null, 1);
    const doneLine = done.logs![0];

    for (const lang of SUPPORTED_APP_LANGUAGES) {
      await loadAppLanguage(lang);
      const shownPrompt = commandPrompt(st, lang);
      expect(shownPrompt, `${lang} prompt`).toContain('PUMP UNIT');
      if (lang !== 'en') {
        expect(shownPrompt, `${lang} prompt translated`).not.toBe(st.prompt);
        expect(shownPrompt, `${lang} prompt has no English digits leak`).not.toContain('digits');
        for (const opt of st.options) {
          const lbl = commandChoiceLabel(opt, 'TCOUNT', lang);
          expect(lbl, `${lang} option ${opt.label}`).not.toBe(opt.label);
        }
        const shownLog = commandHistoryLine(doneLine, lang);
        expect(shownLog, `${lang} history`).not.toBe(doneLine);
        expect(shownLog, `${lang} history keeps label`).toContain('P-1');
      }
    }
  });
});
