import { beforeAll, describe, expect, it } from 'vitest';
import {
  createBlankDocument,
  createId,
  decideTypedComma,
  dialogPointFromWorld,
  dialogPointToWorld,
  dialogRotationToWorld,
  makeBaseProps,
  withTypedCommaMode,
  type CadDocument,
  type MTextEntity,
} from '@core/index';
import { commandPrompt } from '@core/commandDisplay';
import { COMMAND_CATALOG } from '@core/commands';
import { HELP_ARTICLES } from '@core/helpContent';
import { loadAppLanguage, SUPPORTED_APP_LANGUAGES, trFmt, UI_TRANSLATIONS, type AppLanguage } from '@core/i18n';
import { parseDxf, writeDxf } from '../libs/dxf';
import { parseDwg, writeDwgR2000 } from '../libs/dwg';
import { deserializeProject, exportDocumentToPdf, serializeProject } from '../libs/export';
import { handleCommandInput, handleCommandPoint, startCommand } from './commandRunner';
import { commandStepCommaRole } from './commandStepComma';

const TRANSLATED = SUPPORTED_APP_LANGUAGES.filter((l): l is Exclude<AppLanguage, 'en'> => l !== 'en');

beforeAll(async () => {
  await Promise.all(TRANSLATED.map((l) => loadAppLanguage(l)));
});

describe('mtext-placering-01: MTEXT asks for placement point first', () => {
  it('interactive startCommand("MTEXT") asks for a placement point first and focuses CLI', () => {
    const doc = createBlankDocument('MTextTest', 'mm');
    const res = startCommand('MTEXT', doc, new Set());
    expect(res.openDialog).toBeUndefined();
    expect(res.nextState?.name).toBe('MTEXT');
    expect(res.nextState?.step).toBe(0);
    expect(res.nextState?.prompt).toBe('MTEXT Specify start point:');
    expect(res.focusCli).toBe(true);
    expect(commandStepCommaRole(res.nextState)).toBe('point');
  });

  it('fromScript startCommand("MTEXT") still returns openDialog="mtext" so scripts stop cleanly', () => {
    const doc = createBlankDocument('MTextScript', 'mm');
    const res = startCommand('MTEXT', doc, new Set(), { fromScript: true });
    expect(res.nextState).toBeNull();
    expect(res.openDialog).toBe('mtext');
  });

  it('clicking a point on canvas opens the mtext modal at that world point without mutating doc or undo', () => {
    const doc = createBlankDocument('MTextClick', 'mm');
    const started = startCommand('MTEXT', doc, new Set());
    const clicked = handleCommandPoint(started.nextState!, { x: 42.5, y: -18.25 }, doc, 2);
    expect(clicked.nextState).toBeNull();
    expect(clicked.openDialog).toBe('mtext');
    expect(clicked.mtextPoint).toEqual({ x: 42.5, y: -18.25 });
    expect(clicked.docPatch).toBeUndefined();
    expect(clicked.pushUndo).toBeUndefined();
    expect(clicked.logs?.[0]).toBe('MTEXT: Placement point set to (42.50, -18.25).');
  });

  it('typed coordinates (100,50, polar, FROM relative @dx,dy, UCS Z 30) open the mtext modal at the exact point', () => {
    const doc = createBlankDocument('MTextTyped', 'mm');
    const s0 = startCommand('MTEXT', doc, new Set()).nextState!;

    const abs = handleCommandInput(s0, '100,50', doc, null, 2);
    expect(abs.openDialog).toBe('mtext');
    expect(abs.mtextPoint?.x).toBeCloseTo(100, 6);
    expect(abs.mtextPoint?.y).toBeCloseTo(50, 6);

    const pol = handleCommandInput(s0, '50<90', doc, null, 2);
    expect(pol.openDialog).toBe('mtext');
    expect(pol.mtextPoint?.x).toBeCloseTo(0, 6);
    expect(pol.mtextPoint?.y).toBeCloseTo(50, 6);

    // Relative point via FROM modifier
    const fromStep = handleCommandInput(s0, 'FROM', doc, null, 2);
    expect(fromStep.nextState?.pointModifier?.kind).toBe('from');
    const baseStep = handleCommandInput(fromStep.nextState!, '100,50', doc, null, 2);
    const rel = handleCommandInput(baseStep.nextState!, '@15,-10', doc, null, 2);
    expect(rel.openDialog).toBe('mtext');
    expect(rel.mtextPoint?.x).toBeCloseTo(115, 6);
    expect(rel.mtextPoint?.y).toBeCloseTo(40, 6);

    // Rotated UCS Z 30: typed 100,50 maps to UCS world point and round-trips to dialog (100, 50)
    const ucsDoc: CadDocument = { ...doc, ucs: { origin: { x: 10, y: 20 }, rotation: (30 * Math.PI) / 180 } };
    const ucsStart = startCommand('MTEXT', ucsDoc, new Set()).nextState!;
    const ucsRes = handleCommandInput(ucsStart, '100,50', ucsDoc, null, 2);
    expect(ucsRes.openDialog).toBe('mtext');
    const localBack = dialogPointFromWorld(ucsRes.mtextPoint!, ucsDoc.ucs);
    expect(localBack.x).toBeCloseTo(100, 6);
    expect(localBack.y).toBeCloseTo(50, 6);
    const worldAgain = dialogPointToWorld(localBack, ucsDoc.ucs);
    expect(worldAgain.x).toBeCloseTo(ucsRes.mtextPoint!.x, 6);
    expect(worldAgain.y).toBeCloseTo(ucsRes.mtextPoint!.y, 6);
    expect(dialogRotationToWorld(0, ucsDoc.ucs)).toBeCloseTo((30 * Math.PI) / 180, 6);
  });

  it('follows Danish decimal-comma rules (10,5;20 works, plain 100,50 is refused by decideTypedComma)', () => {
    const doc = createBlankDocument('MTextComma', 'mm');
    const s0 = startCommand('MTEXT', doc, new Set()).nextState!;

    const semi = withTypedCommaMode('decimal', () => handleCommandInput(s0, '10,5;20', doc, null, 2));
    expect(semi.result.openDialog).toBe('mtext');
    expect(semi.result.mtextPoint?.x).toBeCloseTo(10.5, 6);
    expect(semi.result.mtextPoint?.y).toBeCloseTo(20, 6);

    const commaPair = withTypedCommaMode('decimal', () => handleCommandInput(s0, '100,50', doc, null, 2));
    expect(commaPair.result.openDialog).toBeUndefined();
    expect(commaPair.result.nextState?.name).toBe('MTEXT');
    const dec = decideTypedComma(commaPair.readings, 'decimal', commandStepCommaRole(s0), true, true);
    expect(dec.kind).toBe('refuse');
  });

  it('empty Enter cancels cleanly and invalid text keeps asking without opening the modal', () => {
    const doc = createBlankDocument('MTextCancel', 'mm');
    const s0 = startCommand('MTEXT', doc, new Set()).nextState!;

    const bad = handleCommandInput(s0, 'hello', doc, null, 2);
    expect(bad.openDialog).toBeUndefined();
    expect(bad.nextState?.name).toBe('MTEXT');
    expect(bad.logs?.[0]).toBe('Invalid input "hello" for MTEXT.');

    const empty = handleCommandInput(s0, '', doc, null, 2);
    expect(empty.nextState).toBeNull();
    expect(empty.openDialog).toBeUndefined();
    expect(empty.docPatch).toBeUndefined();
    expect(empty.pushUndo).toBeUndefined();
  });

  it('translates the MTEXT start prompt, placeholder, and command description in all 13 languages', () => {
    const meta = COMMAND_CATALOG.find((c) => c.name === 'MTEXT');
    expect(meta?.description).toBe('Pick a placement point, then write multiline text');

    const ann = HELP_ARTICLES.find((a) => a.id === 'dimensions-annotation');
    expect(ann?.steps.join('\n')).toMatch(/MTEXT asks for the placement point first/i);

    const placeholderKey = 'e.g. Note: All dimensions in {unit}';
    const enPrompt = 'MTEXT Specify start point:';
    for (const lang of TRANSLATED) {
      const shownPrompt = commandPrompt({ prompt: enPrompt }, lang);
      expect(shownPrompt, `prompt ${lang}`).not.toBe(enPrompt);
      expect(shownPrompt, `prompt ${lang}`).toMatch(/^MTEXT /);

      const cat = UI_TRANSLATIONS[lang] as Record<string, string>;
      expect(cat[placeholderKey], `placeholder ${lang}`).toBeTruthy();
      expect(cat[placeholderKey], `placeholder ${lang}`).not.toBe(placeholderKey);
      expect(trFmt(placeholderKey, { unit: 'mm' }, lang)).toContain('mm');

      const descKey = `cmdDesc::${meta!.description}`;
      expect(cat[descKey], `cmdDesc ${lang}`).toBeTruthy();
      expect(cat[descKey], `cmdDesc ${lang}`).not.toBe(meta!.description);
      expect(cat[meta!.description], `ribbon desc ${lang}`).toBeTruthy();
    }
  });

  it('round-trips a placed MTEXT through F2D, DXF, DWG and exports vector PDF', async () => {
    let doc: CadDocument = createBlankDocument('MTextRoundtrip', 'mm');
    doc = { ...doc, ucs: { origin: { x: 0, y: 0 }, rotation: (30 * Math.PI) / 180 } };
    const ent: MTextEntity = {
      ...makeBaseProps(doc),
      id: createId('mt'),
      type: 'mtext',
      layer: '0',
      position: dialogPointToWorld({ x: 100, y: 50 }, doc.ucs),
      text: 'PLADE 3 MM\nAFGRATES',
      height: 5,
      width: 75,
      rotation: dialogRotationToWorld(0, doc.ucs),
      lineSpacing: 1.35,
      styleName: 'Standard',
    };
    doc = { ...doc, entities: [ent] };

    // F2D
    const f2dDoc = deserializeProject(serializeProject(doc));
    const f2dMt = f2dDoc.entities.find((e): e is MTextEntity => e.type === 'mtext');
    expect(f2dMt).toBeDefined();
    expect(f2dMt!.text).toBe('PLADE 3 MM\nAFGRATES');
    expect(f2dMt!.position.x).toBeCloseTo(ent.position.x, 4);
    expect(f2dMt!.position.y).toBeCloseTo(ent.position.y, 4);
    expect(f2dMt!.rotation).toBeCloseTo(ent.rotation, 4);

    // DXF
    const dxfDoc = parseDxf(writeDxf(doc), 'roundtrip.dxf');
    const dxfMt = dxfDoc.entities.find((e): e is MTextEntity => e.type === 'mtext');
    expect(dxfMt).toBeDefined();
    expect(dxfMt!.text).toContain('PLADE 3 MM');
    expect(dxfMt!.text).toContain('AFGRATES');
    expect(dxfMt!.height).toBeCloseTo(5, 3);
    expect(dxfMt!.rotation).toBeCloseTo(ent.rotation, 3);

    // DWG
    const dwgBytes = writeDwgR2000(doc);
    const { doc: dwgDoc } = await parseDwg(dwgBytes, 'roundtrip.dwg');
    const dwgMt = dwgDoc.entities.find((e): e is MTextEntity => e.type === 'mtext');
    expect(dwgMt).toBeDefined();
    expect(dwgMt!.text).toContain('PLADE 3 MM');
    expect(dwgMt!.text).toContain('AFGRATES');
    expect(dwgMt!.height).toBeCloseTo(5, 3);

    // PDF
    const pdfBytes = exportDocumentToPdf(doc, { ...doc.layouts[0], paperSize: 'A4', orientation: 'landscape', scale: 0 });
    expect(pdfBytes.byteLength).toBeGreaterThan(500);
    const pdfStr = new TextDecoder('latin1').decode(pdfBytes);
    expect(pdfStr).toContain('%PDF-');
    expect(pdfStr).toContain('PLADE 3 MM');
  });
});
