import { describe, expect, it } from 'vitest';
import {
  applyTextStyleToDoc,
  buildEditedDimStyle,
  buildEditedTextStyle,
  computeDimensionGeometry,
  createBlankDocument,
  createDefaultDimStyle,
  dimStyleFormValues,
  makeBaseProps,
  renameNamedObject,
  setCurrentDimStyle,
  switchDocumentUnits,
  textStyleFormValues,
  type CadDocument,
  type DimStyle,
  type DimensionEntity,
  type TextStyle,
} from './index';
import { applyLegibleDimScale } from './dimLegibility';
import { autoDimensionDocument } from './partDimensions';
import { planExportCleanup } from './exportCleanup';
import { parseDxf } from '@dxf/parser';
import { writeDxf } from '@dxf/writer';
import { parseDwg } from '@dwg/reader';
import { writeDwgR2000WithReport } from '@dwg/r2000Writer';
import { deserializeProject, serializeProject } from '@export/projectIO';
import { deserializeTemplate, exportTemplateDwt, instantiateTemplateDocument, serializeTemplate } from '@export/templateIO';
import { runCadLisp } from '@scripting/lisp';
import { executeAgentTool } from '@agent/toolExecutor';
import { AgentSessionManager } from '@agent/sessionManager';
import wave1PanelsSrc from '../../components/Wave1ToolPanels.tsx?raw';
import v3DialogsSrc from '../../components/V3Dialogs.tsx?raw';
import appSrc from '../../App.tsx?raw';

const DETAIL_2X: DimStyle = {
  ...createDefaultDimStyle('mm'),
  name: 'DETAIL_2X',
  textHeight: 3.5,
  arrowSize: 2.5,
  extOffset: 5,
  extExtend: 4.5,
  precision: 2,
  unitSuffix: 'mm',
  scale: 1.5,
  tickStyle: 'archtick',
  textColor: '#ff0000',
  lineColor: '#00aa00',
  altUnits: true,
  altScale: 0.03937,
  altSuffix: 'in',
  toleranceMode: 'deviation',
  toleranceUpper: 0.15,
  toleranceLower: 0.05,
  lineIncrement: 8.5,
  linearFactor: 2,
  roundOff: 0.25,
  unitFormat: 4,
  zeroSuppression: 8,
  tickExtend: 1.25,
  multilineWrapWidth: 42,
  annotative: true,
  textMove: 0,
  fit: 2,
  textInside: true,
  lineInside: false,
};

const DETAIL_ARCH_SIMPLE: DimStyle = {
  ...createDefaultDimStyle('mm'),
  name: 'DETAIL_2X',
  textHeight: 3.5,
  arrowSize: 2.5,
  extOffset: 5,
  extExtend: 4.5,
  precision: 2,
  unitSuffix: '',
  scale: 1,
  tickStyle: 'archtick',
  textColor: '#ff0000',
  lineColor: 'BYLAYER',
  linearFactor: 2,
  unitFormat: 4,
  zeroSuppression: 8,
  fit: 2,
  textInside: true,
  lineInside: false,
  textMove: 0,
};

const STANDARD_STYLE: DimStyle = {
  ...createDefaultDimStyle('mm'),
  name: 'Standard',
  textHeight: 10,
  arrowSize: 6,
  extOffset: 3,
  extExtend: 4,
  precision: 2,
  unitSuffix: '',
  scale: 1,
  tickStyle: 'arrow',
  textColor: 'BYLAYER',
  lineColor: 'BYLAYER',
  textMove: 0,
};

const SITE_TEXT_STYLE: TextStyle = {
  name: 'Site',
  sourceFont: { file: 'site.shx', family: '', signature: 'sans/1/1/none' },
  handle: 'STYLE_SITE',
  fontFamily: 'sans',
  height: 3.5,
  widthFactor: 1,
  obliqueDeg: 0,
  bold: true,
  italic: true,
  annotative: true,
};

function makeSeedDoc(detail: DimStyle = DETAIL_2X): CadDocument {
  const doc = createBlankDocument('StylePreserve', 'mm');
  doc.dimStyle = { ...STANDARD_STYLE };
  doc.dimStyles = [{ ...STANDARD_STYLE }, { ...detail }];
  doc.textStyles = [
    ...(doc.textStyles ?? []),
    { ...SITE_TEXT_STYLE, sourceFont: SITE_TEXT_STYLE.sourceFont ? { ...SITE_TEXT_STYLE.sourceFont } : undefined },
  ];
  doc.currentTextStyle = 'Standard';
  const dim: DimensionEntity = {
    ...makeBaseProps(doc),
    id: 'dim-detail',
    layer: 'DIMENSIONS',
    type: 'dimension',
    dimType: 'linear',
    linearDir: 'horizontal',
    styleName: detail.name,
    p1: { x: 0, y: 0 },
    p2: { x: 100, y: 0 },
    textPos: { x: 50, y: -20 },
  };
  doc.entities = [
    { ...makeBaseProps(doc), id: 'line-1', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 } },
    dim,
  ];
  return doc;
}

const findDim = (doc: CadDocument, name: string): DimStyle | undefined =>
  doc.dimStyles?.find((s) => s.name.toLowerCase() === name.toLowerCase()) ??
  (doc.dimStyle.name.toLowerCase() === name.toLowerCase() ? doc.dimStyle : undefined);

const findText = (doc: CadDocument, name: string): TextStyle | undefined =>
  doc.textStyles?.find((s) => s.name.toLowerCase() === name.toLowerCase());

/** Normalize implicit DXF/DWG defaults and 9-digit DXF float formatting so semantic equality is checked across formats. */
function normalizeStyleSemantics(ds: DimStyle) {
  return {
    ...ds,
    linearFactor: ds.linearFactor ?? 1,
    roundOff: ds.roundOff ?? 0,
    unitFormat: ds.unitFormat ?? 2,
    zeroSuppression: ds.zeroSuppression ?? 0,
    toleranceMode: ds.toleranceMode ?? 'none',
    altUnits: ds.altUnits ?? false,
    altScale: ds.altScale !== undefined ? Number(ds.altScale.toFixed(6)) : undefined,
    fit: ds.fit ?? 3,
    textInside: ds.textInside ?? false,
    lineInside: ds.lineInside ?? true,
    textMove: ds.textMove ?? 0,
  };
}

describe('DIMSTYLE & STYLE preserve all untouched and hidden fields', () => {
  it('UI panels do not spread doc.dimStyle or hardcode altScale/altSuffix on save', () => {
    // Regression guard against the original Wave1ToolPanels.tsx:1817 / V3Dialogs.tsx:417 bug.
    expect(wave1PanelsSrc).not.toMatch(/const nextStyle:\s*DimStyle\s*=\s*\{\s*\.\.\.doc\.dimStyle/);
    expect(wave1PanelsSrc).not.toMatch(/altScale:\s*1\s*\/\s*25\.4/);
    expect(wave1PanelsSrc).not.toMatch(/altSuffix:\s*'in'/);
    expect(wave1PanelsSrc).toContain('buildEditedDimStyle');
    expect(wave1PanelsSrc).toContain('buildEditedTextStyle');

    expect(v3DialogsSrc).not.toMatch(/const nextStyle:\s*DimStyle\s*=\s*\{\s*\.\.\.doc\.dimStyle/);
    expect(v3DialogsSrc).not.toMatch(/altScale:\s*1\s*\/\s*25\.4/);
    expect(v3DialogsSrc).not.toMatch(/altSuffix:\s*'in'/);
    expect(v3DialogsSrc).toContain('buildEditedDimStyle');
    expect(v3DialogsSrc).toContain('buildEditedTextStyle');

    // App.tsx updateDimStyle must keep doc.dimStyles in sync.
    expect(appSrc).not.toMatch(/commitDocChange\(\(d\)\s*=>\s*\(\{\s*\.\.\.d,\s*dimStyle:\s*\{\s*\.\.\.d\.dimStyle,\s*\.\.\.patch\s*\}\s*\}\)/);
  });

  it('editing one field on a non-current DimStyle keeps every other field and keeps 16\'-8" instead of 100.00', () => {
    const doc = makeSeedDoc(DETAIL_ARCH_SIMPLE);
    const dimBefore = doc.entities.find((e): e is DimensionEntity => e.type === 'dimension')!;
    expect(computeDimensionGeometry(dimBefore, doc).label).toBe('16\'-8"');

    const selected = findDim(doc, 'DETAIL_2X')!;
    const form = dimStyleFormValues(selected);
    const edited = buildEditedDimStyle(doc, selected, selected.name, { ...form, textMove: 1 });
    const updated = setCurrentDimStyle(doc, edited);

    expect(updated.dimStyle).toEqual({ ...selected, textMove: 1 });
    expect(findDim(updated, 'DETAIL_2X')).toEqual({ ...selected, textMove: 1 });
    expect(findDim(updated, 'Standard')).toEqual(STANDARD_STYLE);

    const dimAfter = updated.entities.find((e): e is DimensionEntity => e.type === 'dimension')!;
    expect(computeDimensionGeometry(dimAfter, updated).label).toBe('16\'-8"');
  });

  it('supports new style from selected style, rename, set current, and switching with unsaved edits', () => {
    const doc = makeSeedDoc(DETAIL_2X);
    const selected = findDim(doc, 'DETAIL_2X')!;

    // 1. New style from selected style inherits all hidden fields without changing the source style.
    const form = dimStyleFormValues(selected);
    const copyStyle = buildEditedDimStyle(doc, selected, 'DETAIL_2X_COPY', { ...form, precision: 3 });
    const withCopy = setCurrentDimStyle(doc, copyStyle);
    expect(findDim(withCopy, 'DETAIL_2X_COPY')).toEqual({ ...selected, name: 'DETAIL_2X_COPY', precision: 3 });
    expect(findDim(withCopy, 'DETAIL_2X')).toEqual(selected);

    // 2. Rename keeps every field intact.
    const renamed = renameNamedObject(withCopy, 'dimstyle', 'DETAIL_2X', 'DETAIL_RENAMED');
    expect(renamed.ok).toBe(true);
    if (!renamed.ok) throw new Error('rename failed');
    expect(findDim(renamed.doc, 'DETAIL_RENAMED')).toEqual({ ...selected, name: 'DETAIL_RENAMED' });

    // 3. Set Current keeps all fields of both the newly activated and previous style.
    const activatedStd = setCurrentDimStyle(renamed.doc, findDim(renamed.doc, 'Standard')!);
    expect(activatedStd.dimStyle).toEqual(STANDARD_STYLE);
    expect(findDim(activatedStd, 'DETAIL_RENAMED')).toEqual({ ...selected, name: 'DETAIL_RENAMED' });

    // 4. Switching style in the list with unsaved edits discards unsaved edits from the previous style.
    const stdBase = findDim(activatedStd, 'Standard')!;
    const _unsavedStdForm = { ...dimStyleFormValues(stdBase), textHeight: 99 };
    void _unsavedStdForm;
    // User switches to DETAIL_RENAMED (loads DETAIL_RENAMED into the form) and edits only textMove -> 2.
    const switchedBase = findDim(activatedStd, 'DETAIL_RENAMED')!;
    const switchedForm = dimStyleFormValues(switchedBase);
    const savedSwitched = buildEditedDimStyle(activatedStd, switchedBase, switchedBase.name, { ...switchedForm, textMove: 2 });
    const afterSwitchSave = setCurrentDimStyle(activatedStd, savedSwitched);
    expect(findDim(afterSwitchSave, 'Standard')).toEqual(STANDARD_STYLE);
    expect(findDim(afterSwitchSave, 'DETAIL_RENAMED')).toEqual({ ...switchedBase, textMove: 2 });

    // 5. Typing an existing style name directly without clicking it first still builds on that existing style.
    const directEdited = buildEditedDimStyle(
      afterSwitchSave,
      findDim(afterSwitchSave, 'Standard')!,
      'DETAIL_RENAMED',
      { ...dimStyleFormValues(findDim(afterSwitchSave, 'Standard')!), precision: 4 },
    );
    expect(directEdited).toEqual({ ...findDim(afterSwitchSave, 'DETAIL_RENAMED')!, precision: 4 });
  });

  it('preserves untouched optional fields (altUnits/altScale/altSuffix/toleranceMode/textMove) when editing another field', () => {
    const doc = makeSeedDoc(DETAIL_ARCH_SIMPLE);
    const bare: DimStyle = {
      ...createDefaultDimStyle('mm'),
      name: 'BARE',
      linearFactor: 3,
      extOffset: 7,
    };
    doc.dimStyles = [...(doc.dimStyles ?? []), bare];
    const edited = buildEditedDimStyle(doc, bare, 'BARE', { ...dimStyleFormValues(bare), precision: 4 });
    expect(edited).toEqual({ ...bare, precision: 4 });
    expect(edited.altUnits).toBeUndefined();
    expect(edited.altScale).toBeUndefined();
    expect(edited.altSuffix).toBeUndefined();
    expect(edited.toleranceMode).toBeUndefined();
    expect(edited.toleranceUpper).toBeUndefined();
    expect(edited.toleranceLower).toBeUndefined();
    expect(edited.textMove).toBeUndefined();

    // Enabling altUnits sets defaults only when missing, and keeps custom altScale/altSuffix when already present.
    const withAlt = buildEditedDimStyle(doc, bare, 'BARE', { ...dimStyleFormValues(bare), altUnits: true });
    expect(withAlt.altUnits).toBe(true);
    expect(withAlt.altScale).toBeCloseTo(1 / 25.4, 9);
    expect(withAlt.altSuffix).toBe('in');

    const customAlt: DimStyle = { ...bare, name: 'CUSTOM_ALT', altUnits: false, altScale: 0.5, altSuffix: 'cm' };
    doc.dimStyles = [...(doc.dimStyles ?? []), customAlt];
    const toggledCustomAlt = buildEditedDimStyle(doc, customAlt, 'CUSTOM_ALT', { ...dimStyleFormValues(customAlt), altUnits: true });
    expect(toggledCustomAlt.altUnits).toBe(true);
    expect(toggledCustomAlt.altScale).toBe(0.5);
    expect(toggledCustomAlt.altSuffix).toBe('cm');
  });

  it('DXF-imported DimStyle keeps every field identical before/after editing one field and across .f2d, DXF and DWG round-trips', async () => {
    const dxfInput = writeDxf(makeSeedDoc(DETAIL_2X));
    const fromDxf = parseDxf(dxfInput, 'from-dxf.dxf');

    const beforeEdit = findDim(fromDxf, 'DETAIL_2X')!;
    const stdBefore = findDim(fromDxf, 'Standard')!;
    expect(beforeEdit).toBeDefined();
    expect(fromDxf.dimStyle.name).toBe('Standard');
    expect(beforeEdit.linearFactor).toBe(2);
    expect(beforeEdit.unitFormat).toBe(4);
    expect(beforeEdit.zeroSuppression).toBe(8);
    expect(beforeEdit.extOffset).toBe(5);
    expect(beforeEdit.extExtend).toBe(4.5);
    expect(beforeEdit.lineIncrement).toBe(8.5);
    expect(beforeEdit.roundOff).toBe(0.25);
    expect(beforeEdit.fit).toBe(2);
    expect(beforeEdit.textInside).toBe(true);
    expect(beforeEdit.lineInside).toBe(false);
    expect(beforeEdit.altUnits).toBe(true);
    expect(beforeEdit.altScale).toBeCloseTo(0.03937, 6);
    expect(beforeEdit.altSuffix).toBe('in');
    expect(beforeEdit.toleranceMode).toBe('deviation');
    expect(beforeEdit.toleranceUpper).toBeCloseTo(0.15, 6);
    expect(beforeEdit.toleranceLower).toBeCloseTo(0.05, 6);

    // Edit ONLY textMove: 0 -> 1 on the non-current DETAIL_2X.
    const edited = buildEditedDimStyle(fromDxf, beforeEdit, beforeEdit.name, { ...dimStyleFormValues(beforeEdit), textMove: 1 });
    const afterEdit = setCurrentDimStyle(fromDxf, edited);
    const expected: DimStyle = { ...beforeEdit, textMove: 1 };
    expect(afterEdit.dimStyle).toEqual(expected);
    expect(findDim(afterEdit, 'DETAIL_2X')).toEqual(expected);
    expect(findDim(afterEdit, 'Standard')).toEqual(stdBefore);

    // Round-trip .f2d
    const f2dBack = deserializeProject(serializeProject(afterEdit), 'from-dxf.f2d');
    expect(findDim(f2dBack, 'DETAIL_2X')).toEqual(expected);
    expect(findDim(f2dBack, 'Standard')).toEqual(stdBefore);

    // Round-trip DXF
    const dxfBack = parseDxf(writeDxf(afterEdit), 'from-dxf-saved.dxf');
    expect(findDim(dxfBack, 'DETAIL_2X')).toEqual(expected);
    expect(normalizeStyleSemantics(findDim(dxfBack, 'Standard')!)).toEqual(normalizeStyleSemantics(stdBefore));

    // Round-trip DWG
    const dwgBack = (await parseDwg(writeDwgR2000WithReport(afterEdit).bytes, 'from-dxf-saved.dwg')).doc;
    expect(normalizeStyleSemantics(findDim(dwgBack, 'DETAIL_2X')!)).toEqual(normalizeStyleSemantics(expected));
    expect(normalizeStyleSemantics(findDim(dwgBack, 'Standard')!)).toEqual(normalizeStyleSemantics(stdBefore));
  });

  it('DWG-imported DimStyle keeps every field identical before/after editing one field and across .f2d, DXF and DWG round-trips', async () => {
    const dwgBytes = writeDwgR2000WithReport(makeSeedDoc(DETAIL_2X)).bytes;
    const fromDwg = (await parseDwg(dwgBytes, 'from-dwg.dwg')).doc;

    const beforeEdit = findDim(fromDwg, 'DETAIL_2X')!;
    const stdBefore = findDim(fromDwg, 'Standard')!;
    expect(beforeEdit).toBeDefined();
    expect(fromDwg.dimStyle.name).toBe('Standard');

    const edited = buildEditedDimStyle(fromDwg, beforeEdit, beforeEdit.name, { ...dimStyleFormValues(beforeEdit), textMove: 2 });
    const afterEdit = setCurrentDimStyle(fromDwg, edited);
    const expected: DimStyle = { ...beforeEdit, textMove: 2 };
    expect(afterEdit.dimStyle).toEqual(expected);
    expect(findDim(afterEdit, 'DETAIL_2X')).toEqual(expected);
    expect(findDim(afterEdit, 'Standard')).toEqual(stdBefore);

    // Round-trip .f2d
    const f2dBack = deserializeProject(serializeProject(afterEdit), 'from-dwg.f2d');
    expect(findDim(f2dBack, 'DETAIL_2X')).toEqual(expected);
    expect(findDim(f2dBack, 'Standard')).toEqual(stdBefore);

    // Round-trip DXF
    const dxfBack = parseDxf(writeDxf(afterEdit), 'from-dwg-saved.dxf');
    expect(normalizeStyleSemantics(findDim(dxfBack, 'DETAIL_2X')!)).toEqual(normalizeStyleSemantics(expected));
    expect(normalizeStyleSemantics(findDim(dxfBack, 'Standard')!)).toEqual(normalizeStyleSemantics(stdBefore));

    // Round-trip DWG
    const dwgBack = (await parseDwg(writeDwgR2000WithReport(afterEdit).bytes, 'from-dwg-saved.dwg')).doc;
    expect(findDim(dwgBack, 'DETAIL_2X')).toEqual(expected);
    expect(normalizeStyleSemantics(findDim(dwgBack, 'Standard')!)).toEqual(normalizeStyleSemantics(stdBefore));
  });

  it('STYLE (TextStyle) preserves sourceFont, height, bold, italic, handle and annotative on edit, copy, rename and round-trip', async () => {
    const seed = makeSeedDoc(DETAIL_2X);
    const siteBefore = findText(seed, 'Site')!;

    // Edit only widthFactor on selected TextStyle.
    const edited = buildEditedTextStyle(seed, siteBefore, siteBefore.name, { ...textStyleFormValues(siteBefore), widthFactor: 0.85 });
    const afterEdit = applyTextStyleToDoc(seed, edited, true);
    expect(findText(afterEdit, 'Site')).toEqual({ ...siteBefore, widthFactor: 0.85 });

    // New style from selected TextStyle inherits hidden fields (except unique handle).
    const copied = buildEditedTextStyle(afterEdit, findText(afterEdit, 'Site')!, 'SiteCopy', { ...textStyleFormValues(findText(afterEdit, 'Site')!), obliqueDeg: 12 });
    const afterCopy = applyTextStyleToDoc(afterEdit, copied, true);
    const { handle: _dropHandle, ...siteWithoutHandle } = siteBefore;
    expect(findText(afterCopy, 'SiteCopy')).toEqual({ ...siteWithoutHandle, name: 'SiteCopy', widthFactor: 0.85, obliqueDeg: 12 });
    expect(findText(afterCopy, 'Site')).toEqual({ ...siteBefore, widthFactor: 0.85 });

    // Typing an existing TextStyle name directly on a fresh form (sourceStyle = null) preserves its hidden fields.
    const directText = buildEditedTextStyle(afterEdit, null, 'Site', { fontFamily: 'mono', widthFactor: 0.75, obliqueDeg: 0, strokeFont: 'none' });
    expect(directText).toEqual({ ...siteBefore, widthFactor: 0.75 });

    // Round-trip .f2d, DXF and DWG from DXF-imported and DWG-imported TextStyles.
    const dxfDoc = parseDxf(writeDxf(seed), 'site.dxf');
    const dxfSite = findText(dxfDoc, 'Site')!;
    expect(dxfSite.sourceFont?.file).toBe('site.shx');
    expect(dxfSite.height).toBeCloseTo(3.5, 6);
    const dxfSiteEdited = applyTextStyleToDoc(
      dxfDoc,
      buildEditedTextStyle(dxfDoc, dxfSite, dxfSite.name, { ...textStyleFormValues(dxfSite), widthFactor: 0.85 }),
      true,
    );
    expect(findText(dxfSiteEdited, 'Site')).toEqual({ ...dxfSite, widthFactor: 0.85 });
    expect(findText(deserializeProject(serializeProject(dxfSiteEdited)), 'Site')).toEqual({ ...dxfSite, widthFactor: 0.85 });
    expect(findText(parseDxf(writeDxf(dxfSiteEdited)), 'Site')).toEqual({ ...dxfSite, widthFactor: 0.85 });
    const dwgSiteBack = (await parseDwg(writeDwgR2000WithReport(dxfSiteEdited).bytes, 'site.dwg')).doc;
    expect(findText(dwgSiteBack, 'Site')).toEqual({ ...dxfSite, widthFactor: 0.85 });
  });

  it('other style-writing paths keep dimStyles in sync and preserve hidden fields (agent, LISP, SmartDim, units, templates, cleanup)', async () => {
    // 1. Agent update_dimstyle keeps doc.dimStyles in sync and preserves non-current styles.
    const doc = makeSeedDoc(DETAIL_2X);
    const mgr = new AgentSessionManager(doc);
    const res = await executeAgentTool(mgr, 'cad_manage_layers_blocks', {
      action: 'update_dimstyle',
      dimStyle: { precision: 4 },
    });
    expect(res.ok).toBe(true);
    const agentDoc = mgr.getDocument();
    expect(agentDoc.dimStyle.precision).toBe(4);
    expect(findDim(agentDoc, 'Standard')?.precision).toBe(4);
    expect(findDim(agentDoc, 'DETAIL_2X')).toEqual(DETAIL_2X);

    // 2. AutoLISP setvar DIMSCALE/DIMTXT/DIMASZ/DIMDEC keeps doc.dimStyles in sync and preserves other styles.
    const lispRes = runCadLisp('(setvar "DIMDEC" 3)', doc);
    expect(lispRes.doc.dimStyle.precision).toBe(3);
    expect(findDim(lispRes.doc, 'Standard')?.precision).toBe(3);
    expect(findDim(lispRes.doc, 'DETAIL_2X')).toEqual(DETAIL_2X);

    // 3. SmartDim / autoDimensionDocument keeps doc.dimStyles in sync when updating the active style.
    const partDoc = createBlankDocument('Part', 'mm');
    partDoc.dimStyle = { ...STANDARD_STYLE };
    partDoc.dimStyles = [{ ...STANDARD_STYLE }, { ...DETAIL_2X }];
    partDoc.entities = [
      {
        ...makeBaseProps(partDoc),
        type: 'polyline',
        closed: true,
        vertices: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 60 }, { x: 0, y: 60 }],
      },
    ];
    const autoDim = autoDimensionDocument(partDoc, { interactive: true, precision: 1 });
    expect(autoDim.doc.dimStyle.precision).toBe(1);
    expect(findDim(autoDim.doc, 'Standard')?.precision).toBe(1);
    expect(findDim(autoDim.doc, 'DETAIL_2X')).toEqual(DETAIL_2X);

    // 4. Units switch, templates (.f2dt and .dwt), Clean & prepare, and dim legibility preserve hidden fields.
    const switched = switchDocumentUnits(doc, 'cm', true).doc;
    const switchedDetail = findDim(switched, 'DETAIL_2X')!;
    expect(switchedDetail.linearFactor).toBe(2);
    expect(switchedDetail.zeroSuppression).toBe(8);
    expect(switchedDetail.textColor).toBe('#ff0000');
    expect(switchedDetail.fit).toBe(2);
    expect(switchedDetail.textInside).toBe(true);
    expect(switchedDetail.lineInside).toBe(false);

    const f2dt = deserializeTemplate(serializeTemplate(doc, 'Tpl'), 'FromTpl');
    expect(findDim(f2dt, 'DETAIL_2X')).toEqual(DETAIL_2X);
    expect(findText(f2dt, 'Site')).toEqual(SITE_TEXT_STYLE);

    const dwtDoc = instantiateTemplateDocument((await parseDwg(exportTemplateDwt(doc).bytes, 'tpl.dwt')).doc, 'FromDwt');
    expect(findDim(dwtDoc, 'DETAIL_2X')?.linearFactor).toBe(2);
    expect(findDim(dwtDoc, 'DETAIL_2X')?.unitFormat).toBe(4);
    expect(findDim(dwtDoc, 'DETAIL_2X')?.fit).toBe(2);
    expect(findDim(dwtDoc, 'DETAIL_2X')?.lineInside).toBe(false);

    const cleaned = planExportCleanup(doc).doc;
    expect(findDim(cleaned, 'DETAIL_2X')).toEqual(DETAIL_2X);

    const legible = applyLegibleDimScale(doc, 100);
    expect(findDim(legible, 'DETAIL_2X')?.linearFactor).toBe(2);
    expect(findDim(legible, 'DETAIL_2X')?.unitFormat).toBe(4);
    expect(findDim(legible, 'DETAIL_2X')?.lineInside).toBe(false);
  });
});
