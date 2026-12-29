import { buildEditedDimStyle, dimStyleFormValues } from '@core/annotationOps';
import { commaChoiceExamples } from '@core/commandComma';
import { resolveCommandComma, isLengthSpaceStep } from '../../engine/commandStepComma';
import { commandHistoryLine } from '@core/commandDisplay';
import { loadAppLanguage, SUPPORTED_APP_LANGUAGES, trUi } from '@core/i18n';
import { snapshotDimension, overridesForDimStyle, relabelInchDimensions, chooseLinearFormat, convertDimStyleUnits, fitDimDisplay, followLinearFormat, hasLinearOverride } from '@core/dimensionUnits';
import { expect, it } from 'vitest';
import { formatEntityListReport, applyUnitChange, matchUnitNotice, setCurrentDimStyle, computeDimensionGeometry, createBlankDocument, makeBaseProps, resolveDimStyle, type CadDocument, type DimensionEntity } from '@core/index';
import { lengthSpace, parseCadInput, parseNumberExpr, withInputUnits, withTypedCommaMode } from '@core/coords';
import { isPartialNumberDraft, commitNumberDraft } from '../../components/numberInputModel';
import { handleCommandInput, startCommand } from '../../engine/commandRunner';
import { parseDwg, writeDwgR2000 } from '@dwg/index';
import { parseDxf } from '@dxf/parser';
import { writeDxf } from '@dxf/writer';
import { deserializeProject, serializeProject } from './projectIO';

function sample() {
  const d = createBlankDocument('Frame', 'in');
  d.entities = [{ ...makeBaseProps(d), type: 'dimension', dimType: 'aligned', styleName: d.dimStyle.name,
    p1: { x: 0, y: 0 }, p2: { x: 192, y: 0 }, textPos: { x: 96, y: 4 } }];
  return d;
}
function apply(d: CadDocument, cmd: string, value: string) {
  const state = startCommand(cmd, d, new Set()).nextState!;
  const result = handleCommandInput(state, value, d, null, 1);
  return result.docPatch!(d);
}
const dim = (d: CadDocument) => d.entities.find((e): e is DimensionEntity => e.type === 'dimension')!;
const label = (d: CadDocument) => computeDimensionGeometry(dim(d), d).label;
async function reopen(d: CadDocument) {
  return [deserializeProject(serializeProject(d)),
    ...(['AC1015', 'AC1024', 'AC1032'] as const).map(version => parseDxf(writeDxf(d, { version }))),
    (await parseDwg(writeDwgR2000(d))).doc];
}

it('keeps a local inch format when the shared foot style becomes decimal', async () => {
  const feet = apply(apply(sample(), 'DIMLUNIT', '4'), 'UNITSWITCH', 'ft');
  dim(feet).styleOverrides = chooseLinearFormat(feet.dimStyle, 'ft', 5);
  expect(label(feet)).toBe('192');
  const decimal = apply(feet, 'DIMLUNIT', '2');
  const dialog = setCurrentDimStyle(feet, decimal.dimStyle);
  for (const doc of [decimal, dialog, ...await reopen(decimal)]) {
    expect(label(doc)).toBe('192');
    expect(resolveDimStyle(dim(doc), doc).linearFactor).toBe(12);
    expect(dim(doc).p2.x).toBe(16);
  }
  expect(dim(feet).styleOverrides?.linearFactor).toBeUndefined();
  expect(followLinearFormat(dim(decimal), decimal.dimStyle, 'ft').styleOverrides).toBeUndefined();
});

it('converts an independent multiplier only when its display follows the style', () => {
  const feet = apply(apply(sample(), 'DIMLUNIT', '4'), 'UNITSWITCH', 'ft');
  dim(feet).styleOverrides = { linearFactor: 24 };
  const decimal = apply(feet, 'DIMLUNIT', '2');
  expect(dim(decimal).styleOverrides?.linearFactor).toBe(2);
  expect(label(apply(decimal, 'DIMLUNIT', '4'))).toBe("32'-0\"");
  dim(feet).styleOverrides = { unitFormat: 5, linearFactor: 24 };
  expect(label(apply(feet, 'DIMLUNIT', '2'))).toBe('384');
});

it('keeps architectural inches through UNITSWITCH and all exchange files', async () => {
  const d = sample();
  d.dimStyle = { ...d.dimStyle, unitFormat: 4, precision: 4, zeroSuppression: 1 };
  d.dimStyles = [d.dimStyle];
  const feet = apply(d, 'UNITSWITCH', 'ft');
  for (const f of [feet, ...await reopen(feet)]) {
    expect(dim(f).p2.x).toBeCloseTo(16, 10);
    expect.soft(label(f)).toBe("16'-0\"");
    const back = apply(f, 'UNITSWITCH', 'in');
    expect(dim(back).p2.x).toBe(192);
    expect.soft(label(back)).toBe("16'-0\"");
  }
});
it('chooses a fractional style in feet without changing coordinates', () => {
  const feet = apply(sample(), 'UNITSWITCH', 'ft');
  const styled = apply(feet, 'DIMLUNIT', '4');
  expect(styled.entities).toEqual(feet.entities);
  expect(styled.dimStyle).toMatchObject({ precision: 4, linearFactor: 12, fractionFormat: 2 });
  expect(label(styled)).toBe("16'-0\"");
  expect(label(apply(styled, 'DIMLUNIT', 'Fractional'))).toBe('192');
});
it('reads complete imperial lengths consistently, respecting comma roles', () => {
  for (const units of ['in', 'ft'] as const) withInputUnits(units, () => {
    for (const [text, inches] of [["16'-0\"", 192], ['1′-4″', 16], ['5/16"', 5/16], ["-1'-4 5/16\"", -16.3125], ["1.5'", 18], ['2.25"', 2.25]] as const) {
      expect.soft(commitNumberDraft(text, false, true)).toBe(inches / (units === 'ft' ? 12 : 1));
      expect(parseNumberExpr(text)).toBe(commitNumberDraft(text, false, true));
    }
    for (const text of ['1/0"', "1'\"", "1'--4", '1"xx', '1/0', '2 3/2"']) {
      expect.soft(parseNumberExpr(text)).toBeNull();
      expect(commitNumberDraft(text, false, true)).toBeNull();
    }
    expect(parseNumberExpr('6-3/4')).toBe(6.75);
    expect.soft(parseNumberExpr('−5')).toBe(-5);
    expect.soft(parseNumberExpr('−6 3/4')).toBe(-6.75);
    expect(commitNumberDraft('7/16')).toBe(7/16);
  });
  withInputUnits('in', () => {
    expect(withTypedCommaMode('decimal', () => parseCadInput('1,5";2,25"')).result).toMatchObject({ point: { x: 1.5, y: 2.25 } });
    expect(withTypedCommaMode('separator', () => parseCadInput('1.5",2.25"')).result).toMatchObject({ point: { x: 1.5, y: 2.25 } });
    expect(parseCadInput("@16'-0\"<90", { x: 0, y: 0 })).toMatchObject({ point: { y: 192 } });
  });
  for (const unit of ['mm','cm','m'] as const) withInputUnits(unit, () => {
    expect(parseNumberExpr('6-3/4')).toBe(5.25);
    expect(commitNumberDraft('1"')).toBeNull();
    expect(parseCadInput('12,5;34,2')).toMatchObject({ point: { x: 12.5, y: 34.2 } });
  });
});

const cases = [[2, 0], [3, 0], [4, 0], [4, 1], [4, 2], [5, 0], [5, 1], [5, 2]] as const;
it.each(cases)('round trips DIMLUNIT %i and DIMFRAC %i in header, named style and overrides', async (unitFormat, fractionFormat) => {
  const d = sample();
  d.settings.lengthFormat = 3;
  const fields = { unitFormat, fractionFormat, precision: 4, zeroSuppression: 1, linearFactor: 2 };
  d.dimStyle = { ...d.dimStyle, ...fields };
  const named = { ...d.dimStyle, name: 'Detail', precision: 6, fractionFormat: ((fractionFormat + 1) % 3) as 0 | 1 | 2 };
  d.dimStyles = [d.dimStyle, named];
  dim(d).styleName = named.name;
  dim(d).styleOverrides = { ...fields, linearFactor: 1, zeroSuppression: 3 };
  dim(d).p2.x = 16.3125;
  for (const result of await reopen(d)) {
    expect(result.settings.lengthFormat).toBe(3);
    expect(result.dimStyle).toMatchObject(fields);
    expect(result.dimStyles?.find(s => s.name === named.name)).toMatchObject({ ...fields, precision: 6, fractionFormat: named.fractionFormat });
    expect(dim(result).styleOverrides).toMatchObject(dim(d).styleOverrides!);
    expect(resolveDimStyle(dim(result), result).unitFormat).toBe(unitFormat);
    expect(dim(result).p2.x).toBe(16.3125);
    expect(label(result)).toBe(['16.3125', "1'-4.3125\"", "1'-4 5/16\"", '16 5/16'][unitFormat - 2]);
  }
});
it('keeps new drawings decimal until converting the default inches to feet', () => {
  const d = sample();
  expect(label(d)).toBe('192.000');
  const foot = apply(d, 'UNITSWITCH', 'ft');
  expect(label(foot)).toBe("16'-0\"");
  expect(label(apply(foot, 'UNITSWITCH', 'in'))).toBe("16'-0\"");
});

it('converts an inherited format and a local factor exactly once', async () => {
  const d = apply(sample(), 'DIMLUNIT', 'Architectural');
  dim(d).styleOverrides = { linearFactor: 2, precision: 5 };
  const feet = apply(d, 'UNITSWITCH', 'ft');
  for (const f of await reopen(feet)) {
    expect(label(f)).toBe("32'-0\"");
    expect(dim(f).styleOverrides?.linearFactor).toBe(24);
    expect(label(apply(f, 'UNITSWITCH', 'in'))).toBe("32'-0\"");
  }
  dim(d).styleOverrides = { unitFormat: 2, precision: 2 };
  expect(label(apply(d, 'UNITSWITCH', 'ft'))).toBe('16.000');
});
it('carries inches, reduces fractions, and leaves manual text and geometry intact', () => {
  const d = sample();
  dim(d).p2.x = 11.999;
  const architectural = apply(d, 'DIMLUNIT', '4');
  expect(label(architectural)).toBe("1'-0\"");
  expect(dim(architectural).p2.x).toBe(11.999);
  const frac = apply(architectural, 'DIMLUNIT', '5');
  for (const [n, text] of [[5, '5/16'], [7, '7/16'], [8, '1/2'], [0, '0']] as const) {
    dim(frac).p2.x = n / 16;
    expect(label(frac)).toBe(text);
  }
  dim(frac).textOverride = 'REF';
  expect(label(apply(frac, 'DIMLUNIT', '2'))).toBe('REF');
});
it('rejects invalid F2D fields, leaving legacy style and length fields absent', () => {
  const d = sample();
  const raw = serializeProject(d);
  expect(raw).not.toContain('fractionFormat');
  expect(raw).not.toContain('lengthFormat');
  const obj = JSON.parse(raw);
  obj.document.dimStyle.fractionFormat = 3;
  expect(() => deserializeProject(JSON.stringify(obj))).toThrow();
  delete obj.document.dimStyle.fractionFormat;
  obj.document.entities[0].styleOverrides = { fractionFormat: -1 };
  expect(() => deserializeProject(JSON.stringify(obj))).toThrow();
});

it('removes the inch conversion when switching a foot style to metric and keeps custom multipliers', () => {
  const d = apply(apply(sample(), 'DIMLUNIT', '4'), 'UNITSWITCH', 'ft');
  dim(d).styleOverrides = { linearFactor: 24 };
  const mm = apply(d, 'UNITSWITCH', 'mm');
  expect.soft(mm.dimStyle.linearFactor).toBe(1);
  expect.soft(dim(mm).styleOverrides?.linearFactor).toBe(2);
  expect.soft(Number(label(mm))).toBeCloseTo(9753.6, 3);
});
it('matches inch display factors at insert and paste boundaries', () => {
  const feet = apply(apply(sample(), 'DIMLUNIT', '4'), 'UNITSWITCH', 'ft');
  const mm = createBlankDocument('Part', 'mm');
  const converted = convertDimStyleUnits(feet.dimStyle, feet.dimStyle, 'ft', 'mm');
  expect.soft(fitDimDisplay(converted, mm).linearFactor).toBe(1);
  const target = fitDimDisplay(convertDimStyleUnits(mm.dimStyle, mm.dimStyle, 'mm', 'ft'), feet);
  expect.soft(target.unitFormat).toBe(4);
  expect.soft(target.linearFactor).toBe(12);
});

it.each([4, 5])('keeps half-step rounding through foot conversion and exchange (format %i)', async unitFormat => {
  const d = apply(sample(), 'DIMLUNIT', '4');
  dim(d).p2.x = 192 + 5 / 16;
  dim(d).styleOverrides = { unitFormat, precision: 3 };
  const expected = unitFormat === 4 ? "16'-0 3/8\"" : '192 3/8';
  expect(label(d)).toBe(expected);
  const feet = apply(d, 'UNITSWITCH', 'ft');
  for (const f of [feet, ...await reopen(feet)]) {
    expect.soft(label(f)).toBe(expected);
    expect.soft(label(apply(f, 'UNITSWITCH', 'in'))).toBe(expected);
  }
  dim(d).p2.x -= 1e-8;
  expect(label(apply(d, 'UNITSWITCH', 'ft'))).toBe(unitFormat === 4 ? "16'-0 1/4\"" : '192 1/4');
});

it('reinterprets existing coordinates in feet without changing geometry or adapting sizes twice', async () => {
  const d = apply(sample(), 'DIMLUNIT', '4');
  const changed = applyUnitChange(d, { units: 'ft' });
  expect(changed.needsStylePrompt).toBe(true);
  expect(changed.doc.dimStyle.textHeight).toBe(d.dimStyle.textHeight);
  for (const f of [changed.doc, ...await reopen(changed.doc)]) {
    expect(dim(f).p2.x).toBe(192);
    expect.soft(label(f)).toBe("192'-0\"");
    expect.soft(label(applyUnitChange(f, { units: 'in' }).doc)).toBe("16'-0\"");
  }
  const matched = matchUnitNotice(changed.doc, 'in', 'ft');
  expect(label(matched)).toBe("192'-0\"");
  expect(matched.dimStyle.textHeight).toBeCloseTo(d.dimStyle.textHeight / 12);
  expect(label(applyUnitChange(d, { units: 'ft' }, { convertDrawing: true }).doc)).toBe("16'-0\"");
  dim(d).p2.x = 5 / 16;
  expect(label(applyUnitChange(d, { units: 'ft' }).doc)).toBe("0'-3 3/4\"");
});

it('matches inch displays in local overrides, respecting explicit factors and decimal exceptions', () => {
  const d = sample();
  dim(d).styleOverrides = { unitFormat: 5, linearFactor: 2, precision: 4 };
  const feet = applyUnitChange(d, { units: 'ft' }).doc;
  expect(label(feet)).toBe('4608');
  expect(label(matchUnitNotice(feet, 'in', 'ft'))).toBe('4608');
  expect(label(applyUnitChange(feet, { units: 'in' }).doc)).toBe('384');
  const arch = apply(d, 'DIMLUNIT', '4');
  dim(arch).styleOverrides = { unitFormat: 2, precision: 2 };
  expect(label(applyUnitChange(arch, { units: 'ft' }).doc)).toBe('192.00');
});

it.each(['mm', 'cm', 'm'] as const)('retains the original unnamed style snapshot in %s', units => {
  const d = createBlankDocument('Test', units);
  const { styleName, ...unnamed } = dim(sample());
  d.entities = [unnamed];
  const next = setCurrentDimStyle(d, { ...d.dimStyle, precision: 6 });
  expect(resolveDimStyle(dim(next), next).precision).toBe(d.dimStyle.precision);
  expect(next.dimStyle.precision).toBe(6);
});

it('updates unnamed F2D dimensions when editing their current style in place', () => {
  const d = sample();
  delete dim(d).styleName;
  const raw = JSON.parse(serializeProject(d));
  delete raw.document.dimStyle;
  delete raw.document.dimStyles;
  const opened = deserializeProject(JSON.stringify(raw));
  const edited = setCurrentDimStyle(opened, { ...opened.dimStyle, unitFormat: 4, precision: 4, zeroSuppression: 1, textHeight: 5 });
  expect(label(edited)).toBe("16'-0\"");
  expect(resolveDimStyle(dim(edited), edited).textHeight).toBe(5);
  expect(label(deserializeProject(serializeProject(edited)))).toBe("16'-0\"");
  expect(edited.dimStyles?.some(style => style.name.includes('-previous'))).toBe(false);
});

it('keeps grid, snap and drawing defaults through physical inch/foot conversion and F2D', () => {
  const d = sample();
  Object.assign(d.settings, { gridSpacing: 1, snapSpacing: 0.5, offsetDist: 5 / 16, filletRadius: 1 / 64 });
  const switchWithSettings = (doc: CadDocument, units: 'ft' | 'in') =>
    applyUnitChange(doc, { ...doc.settings, units }, { convertDrawing: true }).doc;
  const feet = switchWithSettings(d, 'ft');
  const stored = deserializeProject(serializeProject(feet));
  const inches = switchWithSettings(stored, 'in');
  const reopened = deserializeProject(serializeProject(inches));
  for (const key of ['gridSpacing', 'snapSpacing', 'offsetDist', 'filletRadius'] as const) {
    expect.soft(stored.settings[key], key).toBe(d.settings[key] / 12);
    expect.soft(reopened.settings[key], key).toBe(d.settings[key]);
    expect.soft(apply(d, 'UNITSWITCH', 'ft').settings[key], key).toBe(d.settings[key] / 12);
  }
  expect(applyUnitChange(d, { units: 'ft' }).doc.settings.gridSpacing).toBe(1);
  const edited = applyUnitChange(d, { ...d.settings, units: 'ft' }, {
    convertDrawing: true, convertedGrid: { gridSpacing: 1 },
  }).doc;
  expect(edited.settings.gridSpacing).toBe(1);
  expect(edited.settings.snapSpacing).toBe(0.5 / 12);
});

it('reports small physical lengths in LIST even if the default decimals hide the fraction', () => {
  for (const units of ['in', 'ft', 'mm'] as const) {
    const d = createBlankDocument('Test', units);
    const x = units === 'ft' ? 5 / 192 : 5 / 16;
    const points = { p1: { x: 0, y: 0 }, p2: { x, y: 0 } };
    const line = formatEntityListReport({ ...makeBaseProps(d), ...points, type: 'line' }, d).join(' ');
    const text = formatEntityListReport({ ...dim(sample()), ...points }, d).join(' ');
    for (const report of [line, text]) {
      if (units === 'mm') expect(report).not.toContain('5/16');
      else expect.soft(report).toContain('5/16"');
    }
    if (units === 'in') expect.soft(line).toContain('Length=0.3125');
  }
});

it('can follow the style again without losing local text, sizing or a custom measurement factor', () => {
  const d = createBlankDocument('Frame', 'ft');
  const base = { ...d.dimStyle, unitFormat: 4, precision: 4, linearFactor: 12 };
  const e = { ...dim(sample()), textOverride: '<> MAX', styleOverrides: {
    unitFormat: 2, precision: 3, fractionFormat: 2 as const, zeroSuppression: 0, linearFactor: 1, textHeight: 5,
  } };
  expect(hasLinearOverride(e)).toBe(true);
  const reset = followLinearFormat(e, base, 'ft');
  expect(reset.styleOverrides).toEqual({ textHeight: 5 });
  expect(reset.textOverride).toBe('<> MAX');
  expect(hasLinearOverride(reset)).toBe(false);
  expect(followLinearFormat(reset, base, 'ft')).toBe(reset);
  e.styleOverrides.linearFactor = 2;
  expect(followLinearFormat(e, base, 'ft').styleOverrides).toEqual({ textHeight: 5, linearFactor: 24 });
  expect(e.styleOverrides.precision).toBe(3);
  const plain = { ...e, styleOverrides: { precision: 2 } };
  expect(followLinearFormat(plain, base, 'ft').styleOverrides).toBeUndefined();
});

it('translates accepted and rejected DIMLUNIT choices like the live options', async () => {
  const d = sample();
  const state = startCommand('DIMLUNIT', d, new Set()).nextState!;
  const entry = (value: string) => handleCommandInput(state, value, d, null, 1).logs![0];
  const choices = ['Decimal', 'Engineering', 'Architectural', 'Fractional'];
  const replies = choices.map(entry);
  const retry = entry('99');
  for (const lang of SUPPORTED_APP_LANGUAGES) {
    await loadAppLanguage(lang);
    for (const [i, name] of choices.entries()) {
      const shown = trUi(name, lang);
      expect(commandHistoryLine(replies[i], lang)).toBe(`DIMLUNIT = ${i + 2} (${shown})`);
      expect(commandHistoryLine(retry, lang)).toContain(`${i + 2} ${shown}`);
    }
  }
});

it.each(['ft','in'] as const)('converts saved custom styles before the first dimension in %s', from => {
  const to = from === 'ft' ? 'in' : 'ft';
  const d = createBlankDocument('Frame', from);
  const own = { ...d.dimStyle, ...chooseLinearFormat(d.dimStyle, from, 4), name: 'Detail' };
  const doc = setCurrentDimStyle(d, own);
  for (const empty of [true, false]) {
    if (!empty) doc.entities.push({ ...makeBaseProps(doc), type: 'line', p1: {x:0,y:0}, p2:{x:16,y:0} });
    const moved = applyUnitChange(doc, { units: to }).doc;
    const saved = moved.dimStyles!.find(s => s.name === own.name)!;
    const result = setCurrentDimStyle(moved, saved);
    result.entities = [{ ...dim(sample()), styleName: saved.name, p2: {x:16,y:0} }];
    expect(label(deserializeProject(serializeProject(result)))).toBe(to === 'ft' ? "16'-0\"" : "1'-4\"");
  }
});

it('keeps alternate units when the primary number stays in inches', () => {
  const d = apply(sample(), 'DIMLUNIT', '4');
  const dual = setCurrentDimStyle(d, { ...d.dimStyle, altUnits:true, altScale:25.4, altPrecision:1, altSuffix:'mm' });
  const ft = apply(dual, 'UNITSWITCH', 'ft');
  expect(label(ft)).toBe("16'-0\" [4876.8 mm]");
  expect(label(apply(ft, 'UNITSWITCH', 'in'))).toBe(label(dual));
  const decimal = apply(ft,'DIMLUNIT','2');
  expect(label(decimal)).toContain('[4876.8 mm]');
  expect(label(apply(decimal,'DIMLUNIT','4'))).toBe(label(dual));
});

it('restores effective local scales and formats through metric units', () => {
  const arch = apply(sample(), 'DIMLUNIT', '4');
  const ft = apply(arch, 'UNITSWITCH', 'ft');
  dim(ft).styleOverrides = {linearFactor:24};
  const back = (d: CadDocument) => apply(deserializeProject(serializeProject(apply(d,'UNITSWITCH','mm'))),'UNITSWITCH','ft');
  expect.soft(label(back(ft))).toBe("32'-0\"");
  dim(arch).styleOverrides = {unitFormat:2};
  const decimal = back(arch);
  expect.soft(Number(label(decimal))).toBe(16);
  expect.soft(resolveDimStyle(dim(decimal), decimal).linearFactor).toBe(1);
  const local = apply(sample(),'DIMLUNIT','2');
  dim(local).styleOverrides = { unitFormat:4, precision:4, zeroSuppression:1 };
  expect.soft(label(back(local))).toBe("16'-0\"");
});

it('keeps physical rounding and tolerances on global and local format changes', () => {
  const ft = apply(apply(sample(),'DIMLUNIT','2'),'UNITSWITCH','ft');
  dim(ft).p2.x = 16.04;
  const d = setCurrentDimStyle(ft,{...ft.dimStyle,roundOff:0.1,toleranceUpper:0.01,toleranceLower:0.02,toleranceMode:'symmetrical',tolerancePrecision:2});
  const arch = apply(d,'DIMLUNIT','4');
  expect.soft(label(arch)).toBe("16'-0\" ±0.12");
  expect.soft(arch.dimStyle.toleranceLower).toBeCloseTo(0.24);
  expect.soft(label(apply(arch,'DIMLUNIT','2'))).toBe(label(d));
  dim(d).styleOverrides = chooseLinearFormat(d.dimStyle,'ft',4,true);
  expect.soft(label(d)).toBe("16'-0\" ±0.12");
  const reset = followLinearFormat(dim(d),d.dimStyle,'ft');
  expect.soft(reset.styleOverrides).toBeUndefined();
  dim(d).styleOverrides = { toleranceUpper:0.02 };
  expect.soft(label(apply(d,'DIMLUNIT','4'))).toBe("16'-0\" ±0.24");
});

it('asks before reading a decimal comma within the inch part as a point', () => {
  const d = sample();
  const circle = handleCommandInput(startCommand('CIRCLE',d,new Set()).nextState!, '0,0', d,null,1).nextState!;
  const offset = startCommand('OFFSET',d,new Set()).nextState!;
  for (const state of [circle,offset]) for (const text of ["1'-4,5\"", "1′ 4,5″"]) {
    const run = (mode:'decimal'|'separator') => ({ ...withTypedCommaMode(mode,()=> handleCommandInput(state,text,d,null,1)), refused:false });
    expect.soft(resolveCommandComma(state,null,run).decision.kind).toBe('ask');
    expect(run('decimal').readings.some(r=>r.as==='number' && r.value===16.5)).toBe(true);
  }
  withInputUnits('in',()=>{
    for (const text of ["1'-4 5/1","1'-4.","1'-5/","1′5/","−1'-5/"]) expect.soft(isPartialNumberDraft(text,false,true)).toBe(true);
    expect(commitNumberDraft("1'-5/", false, true)).toBeNull();
    expect(commitNumberDraft("1'-5/16\"", false, true)).toBe(12.3125);
  });
});

it('reserves Space for distances, not counts and numeric choices', () => {
  const d = sample();
  for (const cmd of ['DIMLUNIT','POLYGON','DIVIDE','DIMSCALE']) {
    expect(isLengthSpaceStep(startCommand(cmd,d,new Set()).nextState!)).toBe(false);
  }
  const array = { ...startCommand('LINE', d, new Set()).nextState!, name: '-ARRAY' as const };
  expect(isLengthSpaceStep({ ...array, mode: 'R_COLS' })).toBe(false);
  expect(isLengthSpaceStep({ ...array, mode: 'R_COLSP' })).toBe(true);
  expect(isLengthSpaceStep({ ...array, mode: 'PA_VALUE', numbers: [0] })).toBe(false);
  expect(isLengthSpaceStep({ ...array, mode: 'PA_VALUE', numbers: [1] })).toBe(true);
  for (const cmd of ['LINE','OFFSET','CIRCLE']) expect(isLengthSpaceStep(startCommand(cmd,d,new Set()).nextState!)).toBe(true);
});

it('reopens dual units and independent factors after switching through feet', async () => {
  const d = apply(sample(), 'DIMLUNIT', '4');
  const dual = setCurrentDimStyle(d, { ...d.dimStyle, altUnits: true, altScale: 25.4, altPrecision: 1, altSuffix: 'mm' });
  const ft = apply(dual, 'UNITSWITCH', 'ft');
  dim(ft).styleOverrides = { linearFactor: 24 };
  const back = apply(apply(ft, 'UNITSWITCH', 'mm'), 'UNITSWITCH', 'ft');
  for (const restored of [deserializeProject(serializeProject(back)),
    ...(['AC1015', 'AC1024', 'AC1032'] as const).map(version => parseDxf(writeDxf(back, { version }))),
    (await parseDwg(writeDwgR2000(back))).doc]) {
    expect.soft(label(restored)).toBe("32'-0\" [9753.6 mm]");
  }
});

it('shows actual imperial values for both choices in the comma dialog', () => {
  expect(commaChoiceExamples("1'-4,5\"", 'in')).toMatchObject({ x: '16', y: '5', dot: '16.5' });
  expect(commaChoiceExamples("1′ 4,5″", 'ft')).toMatchObject({ x: '1.33333333333', y: '0.416666666667', dot: '1.375' });
  expect(commaChoiceExamples('12,50', 'mm')).toMatchObject({ x: '12', y: '50', dot: '12.5' });
});

it('preserves the physical length when opening a decimal drawing before switching to feet', async () => {
  for (const opened of await reopen(sample())) {
    const feet = apply(opened, 'UNITSWITCH', 'ft');
    expect(dim(feet).p2.x).toBe(16);
    // Exchange formats materialize DIMLUNIT 2. Respect that explicit choice
    // just as when the user chose Decimal, even on a style named ANSI-IN.
    if (opened.dimStyle.unitFormat === 2) {
      expect(feet.dimStyle.unitFormat).toBe(2);
      expect(Number(label(feet))).toBe(16);
    } else {
      expect(label(feet)).toBe("16'-0\"");
    }
    const arch = apply(feet, 'DIMLUNIT', '4');
    expect(label(arch)).toBe(opened.dimStyle.zeroSuppression === 0 ? "16'" : "16'-0\"");
    expect(label(setCurrentDimStyle(arch, { ...arch.dimStyle, zeroSuppression: 1 }))).toBe("16'-0\"");
  }
});

it.each(['symmetrical', 'deviation', 'limits'] as const)('keeps shared %s angle bounds in degrees when length units change', async toleranceMode => {
  const feet = apply(apply(sample(), 'DIMLUNIT', '2'), 'UNITSWITCH', 'ft');
  const d = setCurrentDimStyle(feet, { ...feet.dimStyle, angularPrecision: 2, toleranceMode,
    toleranceUpper: 0.01, toleranceLower: toleranceMode === 'symmetrical' ? 0.01 : 0.02, tolerancePrecision: 2 });
  const angle: DimensionEntity = { ...dim(d), id: 'angle', dimType: 'angular', p3: { x: 0, y: 16 },
    textPos: { x: 4, y: 4 } };
  d.entities.push(angle);
  const text = (doc: CadDocument) => computeDimensionGeometry(doc.entities.find((e): e is DimensionEntity =>
    e.type === 'dimension' && e.dimType === 'angular')!, doc).label;
  const original = text(d);
  expect(original).toBe({ symmetrical: '90.00° ±0.01°', deviation: '90.00° +0.01°/-0.02°', limits: '90.01°/89.98°' }[toleranceMode]);
  for (const format of [3, 4, 5]) {
    const changed = apply(d, 'DIMLUNIT', String(format));
    expect(changed.dimStyle.toleranceUpper).toBeCloseTo(0.12);
    expect.soft(text(changed)).toBe(original);
    expect.soft(text(setCurrentDimStyle(d, changed.dimStyle))).toBe(original);
    expect.soft(text(apply(changed, 'DIMLUNIT', '2'))).toBe(original);
    if (format === 4) for (const opened of await reopen(changed)) expect.soft(text(opened)).toBe(original);
  }
  expect(angle.styleOverrides).toBeUndefined();
  // A local DIMTM alone can turn a symmetric tolerance into a deviation.
  angle.styleOverrides = { toleranceLower: 0.03, textHeight: 0.2 };
  const changed = apply(d, 'DIMLUNIT', '4');
  expect(text(changed)).toBe(text(d));
  expect(text(apply(changed, 'DIMLUNIT', '2'))).toBe(text(d));
});

it.each([3, 4, 5])('keeps both bounds of the MECH-TOL style and local format %i through exchange', async format => {
  const feet = apply(sample(), 'UNITSWITCH', 'ft');
  const mech = feet.dimStyles!.find(s => s.name === 'MECH-TOL')!;
  expect(mech.toleranceLower).toBeUndefined();
  dim(feet).styleName = mech.name;
  const d = setCurrentDimStyle(feet, mech);
  const local = (doc: CadDocument, value: number) => {
    const e = dim(doc);
    const patch = chooseLinearFormat(resolveDimStyle(e, doc), 'ft', value, true);
    return { ...doc, entities: [{ ...e, styleOverrides: { ...e.styleOverrides, ...patch } }] };
  };
  const override = local(d, format);
  const style = apply(d, 'DIMLUNIT', String(format));
  const decimal = local(style, 2);
  const check = async (doc: CadDocument, upper: number) => {
    for (const copy of [doc, ...await reopen(doc)]) {
      const effective = resolveDimStyle(dim(copy), copy);
      expect.soft(effective.toleranceMode).toBe('symmetrical');
      expect.soft(effective.toleranceUpper).toBeCloseTo(upper, 9);
      expect.soft(effective.toleranceLower ?? effective.toleranceUpper).toBeCloseTo(upper, 9);
      expect.soft(label(copy)).toBe(label(doc));
    }
  };
  await check(override, 0.005);
  await check(style, 0.005);
  await check(decimal, 0.005 / 12);
  expect(followLinearFormat(dim(override), mech, 'ft').styleOverrides).toBeUndefined();
});

it('writes the effective symmetric bound even if the native style has a dormant lower value', async () => {
  const feet = apply(sample(), 'UNITSWITCH', 'ft');
  const d = setCurrentDimStyle(feet, { ...feet.dimStyle, toleranceMode: 'symmetrical',
    toleranceUpper: 0.005, toleranceLower: 0.6, tolerancePrecision: 3 });
  for (const copy of await reopen(d)) {
    expect.soft(label(copy)).toBe("16'-0\" ±0.005");
    expect.soft(resolveDimStyle(dim(copy), copy).toleranceMode).toBe('symmetrical');
  }
  expect(d.dimStyle.toleranceLower).toBe(0.6);
});

it('uses the named style when an imported foot dimension differs only in case', () => {
  const feet = apply(sample(), 'UNITSWITCH', 'ft');
  const mech = feet.dimStyles!.find(s => s.name === 'MECH-TOL')!;
  dim(feet).styleName = 'mech-tol';
  dim(feet).styleOverrides = { linearFactor: 2 };
  const named = setCurrentDimStyle(feet, { ...mech, ...chooseLinearFormat(mech, 'ft', 4) });
  expect.soft(dim(named).styleName).toBe(mech.name);
  expect.soft(dim(named).styleOverrides?.linearFactor).toBe(24);
});

it('does not activate a dormant lower tolerance when pinning a local format', () => {
  const feet = apply(sample(), 'UNITSWITCH', 'ft');
  const d = setCurrentDimStyle(feet, { ...feet.dimStyle, toleranceMode: 'symmetrical',
    toleranceUpper: 0.005, toleranceLower: 0.6, tolerancePrecision: 3 });
  dim(d).styleOverrides = { unitFormat: 4 };
  expect(label(apply(d, 'DIMLUNIT', '2'))).toBe(label(d));
});

it('keeps spaces before the fraction with the same signs and primes as the length reader', () => {
  for (const units of ['in', 'ft'] as const) withInputUnits(units, () => {
    for (const prefix of ["−1'-4", "−1′−4", "-1′-4", "−1′", "−4", "1′-4-"]) {
      for (const start of ['', '@', '@0,', '#0;']) {
        expect.soft(lengthSpace(start + prefix, units), start + prefix).toBe(true);
      }
    }
    const input = withTypedCommaMode('separator', () => parseCadInput("@0,−1'-4 5/16\"", { x: 0, y: 0 }));
    expect(input.result).toMatchObject({ point: { x: 0, y: -16.3125 / (units === 'ft' ? 12 : 1) } });
    expect(lengthSpace("@0,−1'-4 5/16\"", units)).toBe(false);
  });
  for (const unit of ['mm', 'cm', 'm']) expect(lengthSpace("@0,−1'-4", unit)).toBe(false);
});

it.each([3, 4])('keeps a visible 0.005 inch tolerance when leaving an inch display with DIMTDEC %i', async digits => {
  const feet = apply(sample(), 'UNITSWITCH', 'ft');
  const d = setCurrentDimStyle(feet, { ...feet.dimStyle, toleranceMode: 'symmetrical',
    toleranceUpper: 0.005, tolerancePrecision: digits });
  const local = { ...d, entities: [{ ...dim(d), styleOverrides: chooseLinearFormat(d.dimStyle, 'ft', 2, true) }] };
  expect.soft(followLinearFormat(dim(local), d.dimStyle, 'ft').styleOverrides).toBeUndefined();
  for (const converted of [apply(d, 'DIMLUNIT', '2'), local]) {
    for (const copy of [converted, ...await reopen(converted)]) {
      expect.soft(label(copy)).toBe('16.0000 ±0.0004167');
      expect.soft(resolveDimStyle(dim(copy), copy).tolerancePrecision).toBe(7);
    }
  }
});

it.each([[2, 4, undefined], [4, 2, undefined], [2, 4, 0.6]] as const)(
  'converts style %i with local %i and inactive lower bound %s without introducing a deviation',
  async (parent, local, lower) => {
    const inches = sample();
    const mech = inches.dimStyles!.find(s => s.name === 'MECH-TOL')!;
    dim(inches).styleName = mech.name;
    const d = setCurrentDimStyle(inches, { ...mech, unitFormat: parent, toleranceLower: lower });
    dim(d).styleOverrides = { unitFormat: local, precision: local === 2 ? 3 : 4, fractionFormat: 2, zeroSuppression: 1 };
    const ft = apply(d, 'UNITSWITCH', 'ft');
    for (const copy of [ft, ...await reopen(ft)]) {
      expect.soft(label(copy)).toBe(local === 4 ? "16'-0\" ±0.005" : '16.0000 ±0.0004167');
      expect.soft(resolveDimStyle(dim(copy), copy).toleranceMode).toBe('symmetrical');
      expect.soft(label(apply(copy, 'UNITSWITCH', 'in'))).toContain('±0.005');
    }
  });

it('keeps a hidden lower value out of a symmetric snapshot and its DSTYLE', async () => {
  const d = apply(sample(), 'UNITSWITCH', 'ft');
  d.entities = [snapshotDimension(dim(d), { ...d.dimStyle, toleranceMode: 'symmetrical',
    toleranceUpper: 0.005, toleranceLower: 0.6, tolerancePrecision: 3 })];
  for (const copy of [d, ...await reopen(d)]) expect.soft(label(copy)).toBe("16'-0\" ±0.005");
});

it('uses the named style when resolving, exchanging or reassigning a mixed-case imperial dimension', async () => {
  const d = apply(sample(), 'UNITSWITCH', 'ft');
  dim(d).styleName = 'mech-tol';
  dim(d).styleOverrides = { linearFactor: 2 };
  for (const copy of [d, ...await reopen(d)]) {
    const e = dim(copy);
    expect.soft(resolveDimStyle(e, copy).name.toUpperCase()).toBe('MECH-TOL');
    expect.soft(overridesForDimStyle(e, copy, copy.dimStyle)?.linearFactor).toBe(24);
    expect.soft(resolveDimStyle(e, copy).linearFactor).toBe(2);
  }
  expect.soft(dim(relabelInchDimensions(d, 'in')).styleOverrides?.linearFactor).toBe(2);
  expect.soft(dim(apply(d, 'UNITSWITCH', 'in')).styleOverrides?.linearFactor).toBe(2);
});

it('does not save an unused lower tolerance from the form when enabling symmetry', () => {
  const d = sample();
  const values = { ...dimStyleFormValues(d.dimStyle), toleranceMode: 'symmetrical' as const, toleranceUpper: 0.005 };
  const saved = buildEditedDimStyle(d, d.dimStyle, 'Symmetric', values);
  expect(saved.toleranceLower).toBeUndefined();
  expect(dimStyleFormValues(saved).toleranceLower).toBe(0.005);
  const none = buildEditedDimStyle(d, saved, saved.name, {
    ...dimStyleFormValues(saved), toleranceMode: 'none', toleranceUpper: 0.06, toleranceLower: 0.005,
  });
  expect(none.toleranceLower).toBeUndefined();
  expect(none.toleranceUpper).toBe(0.06);
});

it('selects tolerance decimals separately from fractional precision for automatic bounds', () => {
  const ft = apply(sample(), 'UNITSWITCH', 'ft');
  const mech = ft.dimStyles!.find(s => s.name === 'MECH-TOL')!;
  expect(mech.tolerancePrecision).toBe(7);
  for (const format of [3, 4, 5]) {
    const changed = { ...mech, ...chooseLinearFormat(mech, 'ft', format) };
    expect.soft(changed.tolerancePrecision).toBe(3);
    expect.soft(chooseLinearFormat(changed, 'ft', 2).tolerancePrecision).toBe(7);
  }
});

it.each([['mm', 0.127], ['cm', 0.0127], ['m', 0.000127]] as const)(
  'preserves a named foot dimension and its own factor through %s and back', async (unit, tolerance) => {
    const ft = apply(sample(), 'UNITSWITCH', 'ft');
    dim(ft).styleName = 'mech-tol';
    dim(ft).styleOverrides = { linearFactor: 2 };
    expect(label(ft)).toBe('32.0000 ±0.0004167');
    const metric = apply(ft, 'UNITSWITCH', unit);
    for (const copy of [metric, ...await reopen(metric)]) {
      const style = resolveDimStyle(dim(copy), copy);
      expect.soft(style.name).toBe('MECH-TOL');
      expect.soft(style.toleranceUpper).toBeCloseTo(tolerance, 9);
      expect.soft(style.linearFactor).toBe(2);
      const back = apply(copy, 'UNITSWITCH', 'ft');
      expect.soft(dim(back).p2.x).toBeCloseTo(16, 9);
      expect.soft(dim(back).styleOverrides?.linearFactor).toBe(2);
      expect.soft(label(back)).toBe(label(ft));
    }
    expect(dim(ft).styleName).toBe('mech-tol');
  });

it('keeps the identified style when relabelling or matching sizes without a local override', () => {
  const d = sample();
  dim(d).styleName = 'mech-tol';
  for (const options of [{}, { adaptSizes: true }, { convertDrawing: true }]) {
    const metric = applyUnitChange(d, { units: 'mm' }, options).doc;
    expect.soft(resolveDimStyle(dim(metric), metric).name).toBe('MECH-TOL');
    expect.soft(dim(metric).styleOverrides).toBeUndefined();
  }
  dim(d).styleName = 'Unlisted';
  expect(dim(apply(d, 'UNITSWITCH', 'mm')).styleName).toBe('Unlisted');
  delete dim(d).styleName;
  expect(dim(apply(d, 'UNITSWITCH', 'mm')).styleName).toBeUndefined();
});

it('preserves style links in paper space, unscaled blocks and embedded references without mutating the source', () => {
  const d = sample();
  const child = (id: string) => ({ ...dim(d), id, styleName: 'Mech-Tol' });
  d.layouts[0].paperEntities = [child('sheet')];
  d.blocks.Part = { name: 'Part', units: 'in', basePoint: { x: 0, y: 0 }, entities: [child('part')] };
  d.entities.push({
    ...makeBaseProps(d), type: 'xref', name: 'Ref', fileName: 'Ref.dxf', position: { x: 0, y: 0 },
    scaleX: 1, scaleY: 1, rotation: 0, opacity: 1, loaded: true, entities: [child('ref')],
  });
  for (const doc of [apply(d, 'UNITSWITCH', 'mm'), applyUnitChange(d, { units: 'mm' }, {}).doc, d]) {
    const ref = doc.entities.find(e => e.type === 'xref')!;
    const items = [doc.layouts[0].paperEntities![0], doc.blocks.Part.entities[0], ref.entities[0]];
    for (const entity of items) {
      expect(entity.type === 'dimension' && entity.styleName).toBe(doc === d ? 'Mech-Tol' : 'MECH-TOL');
    }
  }
});

it.each([3, 4])('labels both decimal inch limits in format %i before and after exchange', async unitFormat => {
  const feet = apply(sample(), 'UNITSWITCH', 'ft');
  const d = setCurrentDimStyle(feet, { ...feet.dimStyle, unitFormat, linearFactor: 12, precision: 4,
    toleranceMode: 'limits', toleranceUpper: 0.005, toleranceLower: 0.005, tolerancePrecision: 3 });
  for (const copy of [d, ...await reopen(d)]) {
    expect.soft(label(copy)).toBe('192.005"/191.995"');
    expect(dim(copy).p2.x).toBe(16);
    expect(dim(copy).textOverride).toBeFalsy();
  }
  dim(d).styleOverrides = { dimPost: 'REF <>"', toleranceLower: 0.012, tolerancePrecision: 4 };
  for (const copy of [d, ...await reopen(d)]) {
    expect.soft(label(copy)).toBe('REF 192.0050"/191.9880"');
  }
});

it('keeps inch limit units separate from notes, explicit units and alternate measurements', () => {
  const d = sample();
  const e = dim(d);
  e.styleOverrides = { unitFormat: 4, toleranceMode: 'limits', toleranceUpper: 0.12, toleranceLower: 0.24 };
  expect.soft(label(d)).toBe('192.120"/191.760"');
  const limits = { ...e.styleOverrides, tolerancePrecision: 2 };
  for (const [post, expected] of [
    ['<>', '192.12"/191.76"'], ['<>"', '192.12"/191.76"'], ['<>″', '192.12″/191.76″'],
    ['<> in', '192.12 in/191.76 in'], ['REF <> TYP', 'REF 192.12"/191.76" TYP'],
    ['<>" MAX', '192.12"/191.76" MAX'],
  ]) {
    e.styleOverrides = { ...limits, dimPost: post };
    expect.soft(label(d)).toBe(expected);
  }
  e.styleOverrides = limits;
  e.textOverride = 'REF <>"';
  expect.soft(label(d)).toBe('REF 192.12"/191.76"');
  delete e.textOverride;
  d.dimStyle.unitSuffix = 'in';
  e.styleOverrides = { ...limits, altUnits: true, altScale: 25.4, altPrecision: 1 };
  expect.soft(label(d)).toBe('192.12 in/191.76 in [4876.8]');
});

it.each(['mm', 'cm', 'm'] as const)('leaves decimal %s limits unchanged', units => {
  const d = sample();
  d.settings.units = units;
  d.dimStyle.unitSuffix = units;
  dim(d).styleOverrides = { unitFormat: 2, decimalSeparator: ',', toleranceMode: 'limits',
    tolerancePrecision: 3, toleranceUpper: 0.005, toleranceLower: 0.012 };
  expect(label(d)).toBe(`192,005/191,988 ${units}`);
});
