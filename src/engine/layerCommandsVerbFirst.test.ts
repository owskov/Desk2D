import { describe, expect, it } from 'vitest';
import {
  type CadDocument,
  type InsertEntity,
  type LineEntity,
  type XrefEntity,
  xrefLayerGroups,
  createBlankDocument,
} from '@core/index';
import { parseDxf, writeDxf } from '@dxf/index';
import { writeDwgR2000 } from '@dwg/r2000Writer';
import { deserializeProject, serializeProject } from '@export/projectIO';
import {
  handleCommandInput,
  handleCommandPoint,
  isObjectPickStep,
  startCommand,
} from './commandRunner';
import { commandHistoryLine, commandPrompt } from '@core/commandDisplay';
import { commandOutcomeText } from '@core/commandOutcomeText';
import { COMMAND_CATALOG } from '@core/commands';
import { SUPPORTED_APP_LANGUAGES, loadAppLanguage, trUi } from '@core/i18n';

function mkLine(id: string, x1: number, y1: number, x2: number, y2: number, layer: string): LineEntity {
  return {
    id,
    type: 'line',
    layer,
    color: 'BYLAYER',
    linetype: 'BYLAYER',
    lineweight: -1,
    ltscale: 1,
    p1: { x: x1, y: y1 },
    p2: { x: x2, y: y2 },
  };
}

function planDoc(): CadDocument {
  const doc = createBlankDocument('Plan', 'mm');
  doc.layers = [
    { name: '0', color: '#ffffff', visible: true, frozen: false, locked: false, printable: true, linetype: 'CONTINUOUS', lineweight: 0.25 },
    { name: 'VAEG', color: '#eab308', visible: true, frozen: false, locked: false, printable: true, linetype: 'CONTINUOUS', lineweight: 0.35 },
    { name: 'EL', color: '#f97316', visible: true, frozen: false, locked: false, printable: true, linetype: 'CONTINUOUS', lineweight: 0.25 },
    { name: 'VVS', color: '#3b82f6', visible: true, frozen: false, locked: false, printable: true, linetype: 'CONTINUOUS', lineweight: 0.25 },
    { name: 'LAAST', color: '#22c55e', visible: true, frozen: false, locked: true, printable: true, linetype: 'CONTINUOUS', lineweight: 0.25 },
    { name: 'MOEBLER', color: '#a855f7', visible: true, frozen: false, locked: false, printable: true, linetype: 'CONTINUOUS', lineweight: 0.25 },
    { name: 'STOL', color: '#ec4899', visible: true, frozen: false, locked: false, printable: true, linetype: 'CONTINUOUS', lineweight: 0.25 },
  ];
  doc.currentLayer = '0';
  doc.entities = [
    mkLine('l0', 0, 0, 100, 0, '0'),
    mkLine('lVaeg', 0, 30, 100, 30, 'VAEG'),
    mkLine('lEl', 0, 60, 100, 60, 'EL'),
    mkLine('lVvs', 0, 90, 100, 90, 'VVS'),
    mkLine('lLaast', 0, 120, 100, 120, 'LAAST'),
  ];
  return doc;
}

describe('K5 · Verb-first & noun-first layer commands (LAYMCUR, LAYFRZ, LAYOFF, LAYLCK, LAYULK, LAYISO)', () => {
  it.each(['LAYMCUR', 'LAYFRZ', 'LAYOFF', 'LAYLCK', 'LAYULK', 'LAYISO'] as const)(
    '%s asks to pick an object when nothing is selected, never silently mutates, and stays active on an empty click',
    (cmd) => {
      const doc = planDoc();
      const s0 = startCommand(cmd, doc, new Set());
      expect(s0.docPatch).toBeUndefined();
      expect(s0.nextState?.name).toBe(cmd);
      expect(isObjectPickStep(s0.nextState)).toBe(true);

      // Clicking empty canvas gives a clear message and keeps the command active
      const miss = handleCommandPoint(s0.nextState!, { x: 500, y: 500 }, doc, 5);
      expect(miss.docPatch).toBeUndefined();
      expect(miss.nextState?.name).toBe(cmd);
      expect(miss.logs?.length).toBeGreaterThan(0);

      // Pressing Enter exits cleanly
      const done = handleCommandInput(miss.nextState!, '', doc, null, 5);
      expect(done.nextState).toBeNull();
    },
  );

  it('LAYMCUR picks an object verb-first (including on a locked layer) and pushes undo', () => {
    const doc = planDoc();
    const s0 = startCommand('LAYMCUR', doc, new Set()).nextState!;
    const pick = handleCommandPoint(s0, { x: 50, y: 120 }, doc, 5);
    expect(pick.nextState).toBeNull();
    expect(pick.pushUndo).toBe(true);
    const next = pick.docPatch!(doc);
    expect(next.currentLayer).toBe('LAAST');
  });

  it('LAYOFF verb-first turns off multiple layers in one command with single-step undo, and asks [Yes/No] <No> for the current layer', () => {
    let doc = planDoc();
    const s0 = startCommand('LAYOFF', doc, new Set()).nextState!;

    // 1st click: VAEG -> turns off immediately, pushes undo (first edit in session), stays in LAYOFF
    const r1 = handleCommandPoint(s0, { x: 50, y: 30 }, doc, 5);
    expect(r1.nextState?.name).toBe('LAYOFF');
    expect(r1.pushUndo).toBe(true);
    doc = r1.docPatch!(doc);
    expect(doc.layers.find((l) => l.name === 'VAEG')?.visible).toBe(false);

    // 2nd click: EL -> turns off immediately, does NOT push a second undo step (single-step undo for session!)
    const r2 = handleCommandPoint(r1.nextState!, { x: 50, y: 60 }, doc, 5);
    expect(r2.nextState?.name).toBe('LAYOFF');
    expect(r2.pushUndo).toBe(false);
    doc = r2.docPatch!(doc);
    expect(doc.layers.find((l) => l.name === 'EL')?.visible).toBe(false);

    // 3rd click: locked layer LAAST -> locked layers CAN still be turned off!
    const r3 = handleCommandPoint(r2.nextState!, { x: 50, y: 120 }, doc, 5);
    expect(r3.nextState?.name).toBe('LAYOFF');
    expect(r3.pushUndo).toBe(false);
    doc = r3.docPatch!(doc);
    expect(doc.layers.find((l) => l.name === 'LAAST')?.visible).toBe(false);
    expect(doc.layers.find((l) => l.name === 'LAAST')?.locked).toBe(true);

    // 4th click: current layer "0" -> NEVER turns off silently; asks [Yes/No] <No>
    const ask = handleCommandPoint(r3.nextState!, { x: 50, y: 0 }, doc, 5);
    expect(ask.docPatch).toBeUndefined();
    expect(ask.nextState?.name).toBe('LAYOFF');
    expect(ask.nextState?.options?.map((o) => o.keyword)).toEqual(['Y', 'N']);
    expect(doc.layers.find((l) => l.name === '0')?.visible).toBe(true);

    // Default Enter = No -> keeps current layer ON and returns to picking objects
    const decline = handleCommandInput(ask.nextState!, '', doc, null, 5);
    expect(decline.docPatch).toBeUndefined();
    expect(decline.nextState?.name).toBe('LAYOFF');
    expect(doc.layers.find((l) => l.name === '0')?.visible).toBe(true);

    // Click current layer again and explicitly answer Yes -> turns off current layer
    const ask2 = handleCommandPoint(decline.nextState!, { x: 50, y: 0 }, doc, 5);
    const confirm = handleCommandInput(ask2.nextState!, 'Y', doc, null, 5);
    expect(confirm.docPatch).toBeDefined();
    doc = confirm.docPatch!(doc);
    expect(doc.layers.find((l) => l.name === '0')?.visible).toBe(false);

    // Enter finishes LAYOFF
    const end = handleCommandInput(confirm.nextState!, '', doc, null, 5);
    expect(end.nextState).toBeNull();
  });

  it('LAYOFF noun-first on current layer also asks [Yes/No] <No> instead of turning it off silently', () => {
    const doc = planDoc();
    const res = startCommand('LAYOFF', doc, new Set(['l0']));
    expect(res.docPatch).toBeUndefined();
    expect(res.nextState?.name).toBe('LAYOFF');
    expect(res.nextState?.options?.map((o) => o.keyword)).toEqual(['Y', 'N']);
    const noRes = handleCommandInput(res.nextState!, 'N', doc, null, 5);
    expect(noRes.nextState).toBeNull();
    expect(noRes.docPatch).toBeUndefined();
  });

  it('LAYFRZ verb-first freezes multiple layers (including locked), refuses current layer without leaving command, and uses single-step undo', () => {
    let doc = planDoc();
    const s0 = startCommand('LAYFRZ', doc, new Set()).nextState!;

    // Current layer "0" -> refused cleanly, stays in LAYFRZ
    const curRefuse = handleCommandPoint(s0, { x: 50, y: 0 }, doc, 5);
    expect(curRefuse.docPatch).toBeUndefined();
    expect(curRefuse.nextState?.name).toBe('LAYFRZ');
    expect(curRefuse.logs?.join(' ')).toMatch(/cannot be frozen/i);

    // 1st valid freeze: VAEG (pushes undo)
    const r1 = handleCommandPoint(curRefuse.nextState!, { x: 50, y: 30 }, doc, 5);
    expect(r1.nextState?.name).toBe('LAYFRZ');
    expect(r1.pushUndo).toBe(true);
    doc = r1.docPatch!(doc);
    expect(doc.layers.find((l) => l.name === 'VAEG')?.frozen).toBe(true);

    // 2nd valid freeze: locked layer LAAST (no extra undo step, locked stays true)
    const r2 = handleCommandPoint(r1.nextState!, { x: 50, y: 120 }, doc, 5);
    expect(r2.nextState?.name).toBe('LAYFRZ');
    expect(r2.pushUndo).toBe(false);
    doc = r2.docPatch!(doc);
    expect(doc.layers.find((l) => l.name === 'LAAST')?.frozen).toBe(true);
    expect(doc.layers.find((l) => l.name === 'LAAST')?.locked).toBe(true);

    const end = handleCommandInput(r2.nextState!, '', doc, null, 5);
    expect(end.nextState).toBeNull();
  });

  it('LAYLCK, LAYULK and LAYISO work verb-first by picking an object', () => {
    let doc = planDoc();
    const lck0 = startCommand('LAYLCK', doc, new Set()).nextState!;
    const lck1 = handleCommandPoint(lck0, { x: 50, y: 30 }, doc, 5);
    expect(lck1.nextState).toBeNull();
    doc = lck1.docPatch!(doc);
    expect(doc.layers.find((l) => l.name === 'VAEG')?.locked).toBe(true);

    const ulk0 = startCommand('LAYULK', doc, new Set()).nextState!;
    const ulk1 = handleCommandPoint(ulk0, { x: 50, y: 30 }, doc, 5);
    expect(ulk1.nextState).toBeNull();
    doc = ulk1.docPatch!(doc);
    expect(doc.layers.find((l) => l.name === 'VAEG')?.locked).toBe(false);

    const iso0 = startCommand('LAYISO', doc, new Set()).nextState!;
    const iso1 = handleCommandPoint(iso0, { x: 50, y: 60 }, doc, 5);
    expect(iso1.nextState).toBeNull();
    doc = iso1.docPatch!(doc);
    expect(doc.currentLayer).toBe('EL');
    expect(doc.layers.find((l) => l.name === 'EL')?.visible).toBe(true);
    expect(doc.layers.find((l) => l.name === '0')?.visible).toBe(false);
  });
});

describe('K5 · LAYON turns on only, LAYTHW thaws only, with exact counts', () => {
  it('LAYON turns on off layers without thawing frozen layers and reports changed + remaining frozen counts', () => {
    const doc = planDoc();
    doc.layers = doc.layers.map((l) => {
      if (l.name === 'VAEG' || l.name === 'EL') return { ...l, visible: false };
      if (l.name === 'VVS') return { ...l, frozen: true };
      return l;
    });
    const res = startCommand('LAYON', doc, new Set());
    expect(res.pushUndo).toBe(true);
    const next = res.docPatch!(doc);
    expect(next.layers.find((l) => l.name === 'VAEG')?.visible).toBe(true);
    expect(next.layers.find((l) => l.name === 'EL')?.visible).toBe(true);
    // Frozen layer MUST stay frozen!
    expect(next.layers.find((l) => l.name === 'VVS')?.frozen).toBe(true);
    expect(res.logs?.[0]).toMatch(/2 layers.*1 frozen/i);

    // Second LAYON when all are already on: reports 0 changed and 1 frozen remaining
    const res2 = startCommand('LAYON', next, new Set());
    expect(res2.logs?.[0]).toMatch(/already on.*1 frozen/i);
  });

  it('LAYTHW thaws frozen layers without turning on off layers and reports changed + remaining off counts', () => {
    const doc = planDoc();
    doc.layers = doc.layers.map((l) => {
      if (l.name === 'VAEG') return { ...l, visible: false };
      if (l.name === 'EL' || l.name === 'VVS') return { ...l, frozen: true };
      return l;
    });
    const res = startCommand('LAYTHW', doc, new Set());
    expect(res.pushUndo).toBe(true);
    const next = res.docPatch!(doc);
    expect(next.layers.find((l) => l.name === 'EL')?.frozen).toBe(false);
    expect(next.layers.find((l) => l.name === 'VVS')?.frozen).toBe(false);
    // Off layer MUST stay off!
    expect(next.layers.find((l) => l.name === 'VAEG')?.visible).toBe(false);
    expect(res.logs?.[0]).toMatch(/2 layers.*1 off/i);

    // Second LAYTHW when none frozen: reports 0 thawed and 1 off remaining
    const res2 = startCommand('LAYTHW', next, new Set());
    expect(res2.logs?.[0]).toMatch(/No frozen.*1 off/i);
  });
});

describe('K5 · Blocks, Xrefs, and .f2d / DXF / DWG persistence', () => {
  it('picks the visible child layer inside a block (own layer vs layer 0 inheriting insert layer) and names the layer used', () => {
    let doc = planDoc();
    doc.blocks['Kontor'] = {
      name: 'Kontor',
      basePoint: { x: 0, y: 0 },
      entities: [
        mkLine('bChair', 0, 0, 40, 0, 'STOL'),
        mkLine('bDesk', 0, 20, 40, 20, '0'),
      ],
    };
    const ins: InsertEntity = {
      id: 'ins1',
      type: 'insert',
      blockName: 'Kontor',
      position: { x: 200, y: 0 },
      scaleX: 1,
      scaleY: 1,
      rotation: 0,
      layer: 'MOEBLER',
      color: 'BYLAYER',
      linetype: 'BYLAYER',
      lineweight: -1,
      ltscale: 1,
    };
    doc.entities = [ins];

    // Click child on its own layer STOL at (220, 0) -> turns off STOL and names it
    const s0 = startCommand('LAYOFF', doc, new Set()).nextState!;
    const rChair = handleCommandPoint(s0, { x: 220, y: 0 }, doc, 5);
    doc = rChair.docPatch!(doc);
    expect(doc.layers.find((l) => l.name === 'STOL')?.visible).toBe(false);
    expect(doc.layers.find((l) => l.name === 'MOEBLER')?.visible).toBe(true);
    expect(rChair.logs?.[0]).toContain('STOL');
    expect(rChair.logs?.[0]).toContain('Kontor');

    // Click child on layer 0 at (220, 20) -> inherits insert layer MOEBLER and turns off MOEBLER!
    const rDesk = handleCommandPoint(rChair.nextState!, { x: 220, y: 20 }, doc, 5);
    doc = rDesk.docPatch!(doc);
    expect(doc.layers.find((l) => l.name === 'MOEBLER')?.visible).toBe(false);
    expect(rDesk.logs?.[0]).toContain('MOEBLER');
    expect(rDesk.logs?.[0]).toContain('Kontor');
  });

  it('acts on the visible Xref layer under the cursor for LAYOFF/LAYFRZ/LAYON/LAYTHW and refuses LAYMCUR on an Xref-owned layer', () => {
    let doc = planDoc();
    const xref: XrefEntity = {
      id: 'xr1',
      type: 'xref',
      name: 'PlanX',
      fileName: 'planx.dxf',
      position: { x: 300, y: 0 },
      scaleX: 1,
      scaleY: 1,
      rotation: 0,
      opacity: 1,
      loaded: true,
      layer: '0',
      color: 'BYLAYER',
      linetype: 'BYLAYER',
      lineweight: -1,
      ltscale: 1,
      layers: [
        { name: 'X_EL', color: '#ff0000', visible: true, frozen: false, locked: false, printable: true, linetype: 'CONTINUOUS', lineweight: 0.25 },
        { name: 'X_VVS', color: '#0000ff', visible: true, frozen: false, locked: false, printable: true, linetype: 'CONTINUOUS', lineweight: 0.25 },
      ],
      entities: [
        mkLine('xEl', 0, 0, 50, 0, 'X_EL'),
        mkLine('xVvs', 0, 30, 50, 30, 'X_VVS'),
      ],
    };
    doc.entities = [xref];

    // LAYOFF on X_EL inside Xref PlanX -> turns off X_EL on the Xref and names it
    const off0 = startCommand('LAYOFF', doc, new Set()).nextState!;
    const off1 = handleCommandPoint(off0, { x: 325, y: 0 }, doc, 5);
    doc = off1.docPatch!(doc);
    const xrAfterOff = xrefLayerGroups(doc)[0].layers.map(row => row.effective);
    expect(xrAfterOff.find((l) => l.name === 'X_EL')?.visible).toBe(false);
    expect(xrAfterOff.find((l) => l.name === 'X_VVS')?.visible).toBe(true);
    expect(off1.logs?.[0]).toContain('PlanX|X_EL');

    // LAYFRZ on X_VVS inside Xref PlanX -> freezes X_VVS on the Xref
    const frz0 = startCommand('LAYFRZ', doc, new Set()).nextState!;
    const frz1 = handleCommandPoint(frz0, { x: 325, y: 30 }, doc, 5);
    doc = frz1.docPatch!(doc);
    const xrAfterFrz = xrefLayerGroups(doc)[0].layers.map(row => row.effective);
    expect(xrAfterFrz.find((l) => l.name === 'X_VVS')?.frozen).toBe(true);
    expect(frz1.logs?.[0]).toContain('PlanX|X_VVS');

    // LAYON turns on X_EL without thawing X_VVS
    const onRes = startCommand('LAYON', doc, new Set());
    doc = onRes.docPatch!(doc);
    const xrAfterOn = xrefLayerGroups(doc)[0].layers.map(row => row.effective);
    expect(xrAfterOn.find((l) => l.name === 'X_EL')?.visible).toBe(true);
    expect(xrAfterOn.find((l) => l.name === 'X_VVS')?.frozen).toBe(true);

    // LAYTHW thaws X_VVS
    const thwRes = startCommand('LAYTHW', doc, new Set());
    doc = thwRes.docPatch!(doc);
    const xrAfterThw = xrefLayerGroups(doc)[0].layers.map(row => row.effective);
    expect(xrAfterThw.find((l) => l.name === 'X_VVS')?.frozen).toBe(false);

    // LAYMCUR on Xref-owned layer X_EL refuses clearly (cannot make an Xref layer current)
    const mcur0 = startCommand('LAYMCUR', doc, new Set()).nextState!;
    const mcur1 = handleCommandPoint(mcur0, { x: 325, y: 0 }, doc, 5);
    expect(mcur1.docPatch).toBeUndefined();
    expect(mcur1.logs?.[0]).toContain('PlanX|X_EL');
  });

  it('preserves off, frozen, locked and current layer states through .f2d, DXF and DWG R2000', () => {
    let doc = planDoc();
    doc = handleCommandPoint(startCommand('LAYOFF', doc, new Set()).nextState!, { x: 50, y: 30 }, doc, 5).docPatch!(doc);
    doc = handleCommandPoint(startCommand('LAYFRZ', doc, new Set()).nextState!, { x: 50, y: 60 }, doc, 5).docPatch!(doc);
    doc = handleCommandPoint(startCommand('LAYMCUR', doc, new Set()).nextState!, { x: 50, y: 90 }, doc, 5).docPatch!(doc);

    // .f2d roundtrip
    const f2d = deserializeProject(serializeProject(doc));
    expect(f2d.currentLayer).toBe('VVS');
    expect(f2d.layers.find((l) => l.name === 'VAEG')?.visible).toBe(false);
    expect(f2d.layers.find((l) => l.name === 'EL')?.frozen).toBe(true);
    expect(f2d.layers.find((l) => l.name === 'LAAST')?.locked).toBe(true);

    // DXF roundtrip
    const dxf = parseDxf(writeDxf(doc), 'layers.dxf');
    expect(dxf.currentLayer).toBe('VVS');
    expect(dxf.layers.find((l) => l.name === 'VAEG')?.visible).toBe(false);
    expect(dxf.layers.find((l) => l.name === 'EL')?.frozen).toBe(true);
    expect(dxf.layers.find((l) => l.name === 'LAAST')?.locked).toBe(true);

    // DWG R2000 encodes cleanly without error
    const dwgBytes = writeDwgR2000(doc);
    expect(dwgBytes.byteLength).toBeGreaterThan(256);
    expect(String.fromCharCode(...dwgBytes.slice(0, 6))).toBe('AC1015');
  });

  it('supports scripted coordinate input for LAYOFF and LAYMCUR, plus Xref LAYISO/LAYUNISO roundtrip', () => {
    let doc = planDoc();
    // Scripted LAYOFF via typed coordinate "50,30" then Enter
    const s0 = startCommand('LAYOFF', doc, new Set()).nextState!;
    const p1 = handleCommandInput(s0, '50,30', doc, null, 5);
    expect(p1.docPatch).toBeDefined();
    doc = p1.docPatch!(doc);
    expect(doc.layers.find((l) => l.name === 'VAEG')?.visible).toBe(false);
    const done = handleCommandInput(p1.nextState!, '', doc, null, 5);
    expect(done.nextState).toBeNull();

    // Scripted LAYMCUR via typed coordinate "50,60"
    const m0 = startCommand('LAYMCUR', doc, new Set()).nextState!;
    const m1 = handleCommandInput(m0, '50,60', doc, null, 5);
    expect(m1.nextState).toBeNull();
    doc = m1.docPatch!(doc);
    expect(doc.currentLayer).toBe('EL');

    // Xref LAYISO -> LAYUNISO restores Xref layers and host active layer
    const xref: XrefEntity = {
      id: 'xrIso',
      type: 'xref',
      name: 'PlanX',
      fileName: 'planx.dxf',
      position: { x: 300, y: 0 },
      scaleX: 1,
      scaleY: 1,
      rotation: 0,
      opacity: 1,
      loaded: true,
      layer: '0',
      color: 'BYLAYER',
      linetype: 'BYLAYER',
      lineweight: -1,
      ltscale: 1,
      layers: [
        { name: 'X_EL', color: '#ff0000', visible: true, frozen: false, locked: false, printable: true, linetype: 'CONTINUOUS', lineweight: 0.25 },
        { name: 'X_VVS', color: '#0000ff', visible: true, frozen: false, locked: false, printable: true, linetype: 'CONTINUOUS', lineweight: 0.25 },
      ],
      entities: [mkLine('xEl', 0, 0, 50, 0, 'X_EL'), mkLine('xVvs', 0, 30, 50, 30, 'X_VVS')],
    };
    doc = { ...doc, entities: [...doc.entities, xref] };
    const iso0 = startCommand('LAYISO', doc, new Set()).nextState!;
    const iso1 = handleCommandPoint(iso0, { x: 325, y: 0 }, doc, 5);
    doc = iso1.docPatch!(doc);
    const xrIso = xrefLayerGroups(doc)[0].layers.map(row => row.effective);
    expect(xrIso.find((l) => l.name === 'X_EL')?.visible).toBe(true);
    expect(xrIso.find((l) => l.name === 'X_VVS')?.visible).toBe(false);
    const uniso = startCommand('LAYUNISO', doc, new Set());
    doc = uniso.docPatch!(doc);
    expect(doc.currentLayer).toBe('EL');
    const xrRestored = xrefLayerGroups(doc)[0].layers.map(row => row.effective);
    expect(xrRestored.find((l) => l.name === 'X_VVS')?.visible).toBe(true);
  });

  it('translates the new layer prompts and result lines in all 13 UI languages', async () => {
    const doc = planDoc();
    const s0 = startCommand('LAYOFF', doc, new Set()).nextState!;
    const ask = handleCommandPoint(s0, { x: 50, y: 0 }, doc, 5).nextState!;
    const mixed = {
      ...doc,
      layers: doc.layers.map((l) => (l.name === 'VAEG' ? { ...l, visible: false } : l.name === 'EL' ? { ...l, frozen: true } : l)),
    };
    const onLine = startCommand('LAYON', mixed, new Set()).logs![0];
    const thawLine = startCommand('LAYTHW', mixed, new Set()).logs![0];
    const dist = startCommand('DIST', doc, new Set()).nextState!;
    const first = handleCommandPoint(dist, { x: 0, y: 0 }, doc, 5).nextState!;
    const reading = handleCommandPoint(first, { x: 30, y: 40 }, doc, 5).outcome!;
    for (const lang of SUPPORTED_APP_LANGUAGES) {
      if (lang === 'en') continue;
      await loadAppLanguage(lang);
      const p0 = commandPrompt(s0, lang);
      expect(p0, `${lang} pick prompt`).not.toBe(s0.prompt);
      const pAsk = commandPrompt(ask, lang);
      expect(pAsk, `${lang} confirm prompt`).not.toBe(ask.prompt);
      const shownOn = commandHistoryLine(onLine, lang);
      expect(shownOn, `${lang} LAYON result`).not.toBe(onLine);
      expect(commandHistoryLine(thawLine, lang), `${lang} LAYTHW result`).not.toBe(thawLine);
      const summary = commandOutcomeText('DIST', reading.summary, lang);
      expect(summary, `${lang} DIST result`).not.toBe(reading.summary);
      expect(summary).toContain('50.00 mm');
      for (const key of ['Show layer', 'New objects on this hidden layer will not be visible.']) {
        expect(trUi(key, lang), `${lang} ${key}`).not.toBe(key);
      }
      expect(shownOn).not.toMatch(/\{(count|frozen|off|remaining|layer)\}/);
    }
    // Regression checks for User Test R1 findings:
    // 1. Danish Ribbon Current Layer dropdown "(Off)" suffix translates cleanly
    expect(trUi('(Off)', 'da')).toBe('(Slukket)');
    // 2. Danish singular vs plural remaining counts in LAYON and LAYTHW
    expect(commandHistoryLine(onLine, 'da')).toContain('1 frosset tilbage');
    const thwOneOff = startCommand('LAYTHW', {
      ...doc,
      layers: doc.layers.map((l) => (l.name === 'VAEG' ? { ...l, visible: false } : l.name === 'EL' || l.name === 'VVS' ? { ...l, frozen: true } : l)),
    }, new Set()).logs![0];
    expect(commandHistoryLine(thwOneOff, 'da')).toContain('1 slukket tilbage');
    const thwTwoOff = startCommand('LAYTHW', {
      ...doc,
      layers: doc.layers.map((l) => (l.name === 'VAEG' || l.name === 'EL' ? { ...l, visible: false } : l.name === 'VVS' ? { ...l, frozen: true } : l)),
    }, new Set()).logs![0];
    expect(commandHistoryLine(thwTwoOff, 'da')).toContain('2 slukkede tilbage');
    // 3. BREAKATPOINT description no longer claims to split closed circles
    const brp = COMMAND_CATALOG.find((c) => c.name === 'BREAKATPOINT')!;
    expect(brp.description.toLowerCase()).not.toContain('circle');
    expect(trUi(brp.description, 'da', 'cmdDesc').toLowerCase()).not.toContain('cirkel');
  });
});
