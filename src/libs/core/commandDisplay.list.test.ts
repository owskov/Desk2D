import { describe, expect, it } from 'vitest';
import { commandHistoryLine, commandPrompt, danishHistoryLine, LIST_REPORT_HEADER } from './commandDisplay';
import { formatEntityListReport } from './entityOps';
import { createBlankDocument, type CadEntity } from './types';

const base = { layer: 'Plan "A"  Color=X', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, visible: true };
const entities = [
  { ...base, id: 'l1', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 92.05, y: 39.07 } },
  { ...base, id: 'c1', type: 'circle', center: { x: 10, y: 5 }, radius: 4 },
  { ...base, id: 'a1', type: 'arc', center: { x: 0, y: 0 }, radius: 5, startAngle: 0, endAngle: Math.PI / 2 },
  { ...base, id: 'p1', type: 'polyline', closed: true, vertices: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }] },
  { ...base, id: 't1', type: 'text', position: { x: 1, y: 2 }, height: 3, rotation: 0, text: 'Length=5  Layer="x"' },
] as unknown as CadEntity[];

describe('Danish LIST report and file messages in the command history', () => {
  it('translates every fixed LIST label and keeps names and text values unchanged', () => {
    const doc = createBlankDocument();
    doc.entities.push(...entities);
    const rows = [LIST_REPORT_HEADER, ...entities.flatMap(e => formatEntityListReport(e, doc))];
    const da = rows.map(danishHistoryLine);
    expect(da[0]).toBe('--- LIST-RAPPORT ---');
    for (const [i, row] of rows.entries()) {
      if (i === 0) continue;
      expect(da[i], row).not.toBe(row);
      const outside = da[i].replace(/ {2}".*"$/, '').replace(/Lag="Plan "A" {2}Color=X"/, '');
      expect(outside, da[i]).not.toMatch(/\b(Layer|Color|Linetype|From|Length|Angle|Center|Circumference|Area|ArcLen|Sweep|Vertices|Closed|At|Height)\b/);
    }
    expect(da[1]).toBe('  LINE  id=l1  Lag="Plan "A"  Color=X"  Farve=BYLAYER  Linjetype=BYLAYER');
    expect(da[2]).toBe('    Fra (0.00, 0.00) til (92.05, 39.07)');
    expect(da.at(-1)).toMatch(/^ {4}Ved \(1\.00, 2\.00\) {2}Højde=3\.00 {2}"Length=5 {2}Layer="x""$/);
    expect(rows.map(r => commandHistoryLine(r, 'en'))).toEqual(rows);
  });

  it('translates the dimension row and keeps the dimension text as shown, also with inch marks and an override', () => {
    expect(danishHistoryLine('    DimType=linear  Measured=12.50  Text="12,50"'))
      .toBe('    Måltype=linear  Målt=12.50  Måltekst="12,50"');
    expect(danishHistoryLine('    DimType=linear  Measured=12.50  Text="1\'-0 1/2""  Override="<> MAX"'))
      .toBe('    Måltype=linear  Målt=12.50  Måltekst="1\'-0 1/2""  Erstatningstekst="<> MAX"');
    expect(danishHistoryLine('    DimType=linear  Measured=12.50')).toBe('    Måltype=linear  Målt=12.50');
  });

  it('translates the Dim Styles results and keeps the style name', () => {
    expect(danishHistoryLine('DIMSTYLE: Saved & activated "ISO-25".')).toBe('DIMSTYLE: Gemte og aktiverede "ISO-25".');
    expect(danishHistoryLine('DIMSTYLE: Applied "ISO 25 \"A\"" to 3 existing dimension(s).')).toBe('DIMSTYLE: Anvendte "ISO 25 \"A\"" på 3 eksisterende mål.');
    expect(danishHistoryLine('DIMSTYLE: Active dimension style set to "MECH".')).toBe('DIMSTYLE: Aktuel målstil er nu "MECH".');
  });

  it('translates save, batch export and export notices without touching file names', () => {
    // beta.33 wording (saveNotice.test.ts) is kept for lines both branches translate.
    expect(danishHistoryLine('Save cancelled ("bracket.dxf").')).toBe('Gemning afbrudt ("bracket.dxf").');
    expect(danishHistoryLine('BATCHEXPORT: Exported 3 drawing(s) to "Desk2D_All_DXF.zip" (35352 bytes).'))
      .toBe('BATCHEXPORT: Eksporterede 3 tegninger til "Desk2D_All_DXF.zip" (35352 byte).');
    expect(danishHistoryLine('BATCHEXPORT: Exported 1 drawing(s) to "a.zip" (10 bytes).'))
      .toBe('BATCHEXPORT: Eksporterede 1 tegning til "a.zip" (10 byte).');
    expect(danishHistoryLine('EXPORTALLPDF: Exported 2 sheet(s) to "s.pdf" (99 bytes).'))
      .toBe('EXPORTALLPDF: Eksporterede 2 ark til "s.pdf" (99 byte).');
    expect(danishHistoryLine('Batch export notice: leaders exported as polyline + solid arrowhead + text.dxf: leaders exported as polyline + solid arrowhead + text; tables exported as grid lines + text.'))
      .toBe('Batch-eksport, bemærk: leaders exported as polyline + solid arrowhead + text.dxf: henvisningslinjer gemt som polylinje + udfyldt pilespids + tekst; tabeller gemt som gitterlinjer + tekst.');
    expect(commandHistoryLine('Save cancelled ("bracket.dxf").', 'en')).toBe('Save cancelled ("bracket.dxf").');
  });

  it('translates the LIST selection prompt and the select-all message', () => {
    expect(commandPrompt({ prompt: 'LIST 33 object(s) selected — click more or press Enter:' }, 'da'))
      .toBe('LIST 33 objekter valgt — klik på flere, eller tryk Enter:');
    expect(commandPrompt({ prompt: 'LIST 1 object(s) selected — click more or press Enter:' }, 'da'))
      .toBe('LIST 1 objekt valgt — klik på flere, eller tryk Enter:');
    expect(commandPrompt({ prompt: 'LIST 1 object(s) selected — click more or press Enter:' }, 'en'))
      .toBe('LIST 1 object(s) selected — click more or press Enter:');
    expect(commandPrompt({ prompt: 'LIST (1 selected) Click more objects or press Enter to continue:' }, 'da'))
      .toBe('LIST (1 valgt) Klik på flere objekter, eller tryk Enter for at fortsætte:');
    expect(danishHistoryLine('LIST: Selected all 33 unlocked visible object(s). Press Enter to continue.'))
      .toBe('LIST: Valgte alle 33 ulåste, synlige objekter. Tryk Enter for at fortsætte.');
  });

  it('translates the DWG Compare history lines and keeps drawing names', () => {
    expect(danishHistoryLine('DWGCOMPARE: Opened DWG Compare.')).toBe('DWGCOMPARE: DWG-sammenligning åbnet.');
    expect(danishHistoryLine('DWGCOMPARE: "bracket" (older) compared with "bracket": 1 removed, 1 added, 0 moved, 1 unchanged.'))
      .toBe('DWGCOMPARE: "bracket" (ældre) sammenlignet med "bracket": 1 fjernet, 1 tilføjet, 0 flyttet, 1 uændret.');
    expect(danishHistoryLine('DWGCOMPARE: "a" (newer) compared with "b": Move matching incomplete. Run Compare again with fewer objects.'))
      .toBe('DWGCOMPARE: "a" (nyere) sammenlignet med "b": Søgningen efter flyttede objekter blev ikke færdig. Kør Sammenlign igen med færre objekter.');
    expect(danishHistoryLine('DWGCOMPARE: Copied 1 object(s) from "bracket" (skipped 0 duplicate(s), 0 zero-length). Ctrl+Z undoes.'))
      .toBe('DWGCOMPARE: Kopierede 1 objekt fra "bracket" (sprang 0 dubletter og 0 med længden nul over). Ctrl+Z fortryder.');
  });

  it('translates save, download and export results', () => {
    const cases: [string, string][] = [
      ['Download started for “bracket.dxf”.', 'Overførsel startet for “bracket.dxf”.'],
      ['Saved ASCII DXF "bracket.dxf" (2 entities, 1 layers).', 'Gemte ASCII DXF "bracket.dxf" (2 objekter, 1 lag).'],
      ['Saved binary DWG "a b.dwg" (AC1015, 5120 bytes, 1 entities, 3 layers).', 'Gemte binær DWG "a b.dwg" (AC1015, 5120 byte, 1 objekt, 3 lag).'],
      ['Exported ASCII DXF "plan" (7 entities, 2 layers).', 'DXF eksporteret: "plan" (7 objekter, 2 lag).'],
      ['Saved project "plan.f2d".', 'Gemte projektet "plan.f2d".'],
      ['SAVEAS: Saved "plan.dxf" (6314 bytes).', 'Gem som · Gemt "plan.dxf" (6314 byte).'],
      ['SAVEAS: Download started for "plan.dxf" (6314 bytes).', 'Gem som · Overførsel startet for "plan.dxf" (6314 byte).'],
      ['Exported "plan.svg".', 'Eksporteret: "plan.svg".'],
      ['Exported "plan.png" (99 bytes).', 'Eksporterede "plan.png" (99 byte).'],
    ];
    for (const [en, da] of cases) {
      expect(danishHistoryLine(en)).toBe(da);
      expect(commandHistoryLine(en, 'en')).toBe(en);
    }
  });
});
