// dxf-besked-erstattet-01: reading a DXF or DWG says what it replaced (linetypes, hatch patterns, SOLID/TRACE/3DFACE,
// meshes) in one history line, in every UI language, and says nothing when nothing was replaced.
import { describe, expect, it } from 'vitest';
import { parseDxfBytesWithStats, parseDxfWithStats, writeDxf } from '@dxf/index';
import { parseDwg, writeDwgR2000 } from '@dwg/index';
import { createBlankDocument, type DimensionEntity } from './types';
import { makeBaseProps } from './entityOps';
import { commandHistoryLine } from './commandDisplay';
import { APP_LANGUAGES, loadAppLanguage } from './i18n';
import { emptyOpenReplacements, noteHatchPattern, noteLinetype, openReplacementsLine, openReplacementsWarning } from './openReplacements';
import { parseExternalCadFileForNesting } from '../../components/nestingFileLoader';

const pairs = (...items: (string | number)[]) => items.map(String).join('\n') + '\n';

/** A synthetic R12-style DXF: a GAS_LINE layer, lines with ZIGZAG and ACAD_ISO02W100, a SOLID, a 3DFACE, a polyface and an ANGLE hatch. */
const SYNTHETIC = pairs(
  0, 'SECTION', 2, 'TABLES',
  0, 'TABLE', 2, 'LAYER',
  0, 'LAYER', 2, 'PIPES', 70, 0, 62, 1, 6, 'GAS_LINE',
  0, 'LAYER', 2, 'WALLS', 70, 0, 62, 7, 6, 'Continuous',
  0, 'ENDTAB',
  0, 'ENDSEC',
  0, 'SECTION', 2, 'ENTITIES',
  0, 'LINE', 8, 'WALLS', 6, 'ZIGZAG', 10, 0, 20, 0, 11, 10, 21, 0,
  0, 'LINE', 8, 'WALLS', 6, 'ACAD_ISO02W100', 10, 0, 20, 5, 11, 10, 21, 5,
  0, 'LINE', 8, 'WALLS', 6, 'ACAD_ISO02W100', 10, 0, 20, 6, 11, 10, 21, 6,
  0, 'LINE', 8, 'WALLS', 6, 'DASHED', 10, 0, 20, 7, 11, 10, 21, 7,
  0, 'SOLID', 8, 'WALLS', 10, 0, 20, 10, 11, 5, 21, 10, 12, 0, 22, 15, 13, 5, 23, 15,
  0, '3DFACE', 8, 'WALLS', 10, 0, 20, 20, 11, 5, 21, 20, 12, 5, 22, 25, 13, 0, 23, 25,
  0, 'POLYLINE', 8, 'WALLS', 66, 1, 70, 64, 71, 3, 72, 1,
  0, 'VERTEX', 8, 'WALLS', 10, 0, 20, 30, 70, 192,
  0, 'VERTEX', 8, 'WALLS', 10, 5, 20, 30, 70, 192,
  0, 'VERTEX', 8, 'WALLS', 10, 5, 20, 35, 70, 192,
  0, 'VERTEX', 8, 'WALLS', 10, 0, 20, 0, 70, 128, 71, 1, 72, 2, 73, 3,
  0, 'SEQEND',
  0, 'HATCH', 8, 'WALLS', 2, 'ANGLE', 70, 0, 71, 0, 91, 1, 92, 2, 72, 1, 73, 1, 93, 4,
  10, 40, 20, 0, 10, 50, 20, 0, 10, 50, 20, 10, 10, 40, 20, 10, 97, 0, 75, 0, 76, 1, 52, 0, 41, 1, 98, 0,
  0, 'ENDSEC',
  0, 'EOF',
);

const CLEAN = pairs(
  0, 'SECTION', 2, 'ENTITIES',
  0, 'LINE', 8, '0', 6, 'DASHED', 10, 0, 20, 0, 11, 10, 21, 0,
  0, 'CIRCLE', 8, '0', 10, 5, 20, 5, 40, 2,
  0, 'ENDSEC', 0, 'EOF',
);

const fsModule = 'node:fs'; // node-only module, kept out of the browser type set
const { readFileSync } = (await import(/* @vite-ignore */ fsModule)) as { readFileSync: (p: string) => Uint8Array };
const corpus = (path: string) => new Uint8Array(readFileSync(`test-lab/corpus/public/${path}`));

describe('what reading a DXF replaced (dxf-besked-erstattet-01)', () => {
  it('counts each replaced linetype, solid fill, mesh and hatch pattern of a DXF', () => {
    const { replaced, doc } = parseDxfWithStats(SYNTHETIC, 'site.dxf');
    expect(replaced).toMatchObject({
      linetypes: {
        GAS_LINE: { to: 'CONTINUOUS', layers: 1, objects: 0 },
        ZIGZAG: { to: 'CONTINUOUS', layers: 0, objects: 1 },
        ACAD_ISO02W100: { to: 'DASHED', layers: 0, objects: 2 },
      },
      hatchPatterns: { ANGLE: { to: 'ANSI31', count: 1 } },
      solidFills: { SOLID: 1, '3DFACE': 1 },
      meshes: 1,
    });
    // What the count says is what the drawing has.
    expect(doc.layers.find((l) => l.name === 'PIPES')?.linetype).toBe('CONTINUOUS');
    expect(doc.entities.filter((e) => e.type === 'hatch')).toHaveLength(3);
  });

  it('writes one short line in English and shows it in Danish', () => {
    const line = openReplacementsLine('site.dxf', parseDxfWithStats(SYNTHETIC, 'site.dxf').replaced);
    expect(line).toBe('Replaced when reading "site.dxf": linetypes GAS_LINE, ZIGZAG → CONTINUOUS (1 layer, 1 object);'
      + ' ACAD_ISO02W100 → DASHED (2 objects); 2 SOLID/3DFACE objects → solid-fill hatches; 1 3D mesh → polyline; hatch pattern ANGLE → ANSI31 (1 hatch).'
      + ' Save writes them this way.');
    expect(commandHistoryLine(line!, 'da')).toBe('Erstattet ved indlæsning af "site.dxf": stregtyper GAS_LINE, ZIGZAG → CONTINUOUS (1 lag, 1 objekt);'
      + ' ACAD_ISO02W100 → DASHED (2 objekter); 2 SOLID/3DFACE-objekter → udfyldte skraveringer; 1 3D-net → polylinje;'
      + ' skraveringsmønster ANGLE → ANSI31 (1 skravering). Når du gemmer, skrives de sådan.');
  });

  it('is translated in all 13 languages', async () => {
    await Promise.all(APP_LANGUAGES.map((l) => loadAppLanguage(l.code)));
    const line = openReplacementsLine('site.dxf', parseDxfWithStats(SYNTHETIC, 'site.dxf').replaced)!;
    const english = ['Replaced', 'linetype', 'objects', 'solid-fill', '3D mesh →', 'polyline', 'hatch pattern', 'Save writes'];
    const langs = APP_LANGUAGES.map((l) => l.code);
    expect(langs).toHaveLength(13);
    for (const lang of langs.filter((l) => l !== 'en')) {
      const shown = commandHistoryLine(line, lang);
      for (const word of english) expect(shown, `${lang}: ${shown}`).not.toContain(word);
      expect(shown).toContain('site.dxf');
      expect(shown).toContain('ACAD_ISO02W100');
    }
  });

  it('says nothing when nothing was replaced, also for a drawing Desk2D saved', () => {
    expect(openReplacementsLine('clean.dxf', parseDxfWithStats(CLEAN, 'clean.dxf').replaced)).toBeNull();
    expect(openReplacementsLine('x.dxf', emptyOpenReplacements())).toBeNull();
    expect(openReplacementsWarning(emptyOpenReplacements())).toBeNull();
    // Saved again by Desk2D, the replaced drawing has only what Desk2D has: opening that file says nothing.
    const saved = writeDxf(parseDxfWithStats(SYNTHETIC, 'site.dxf').doc);
    expect(openReplacementsLine('site-2.dxf', parseDxfWithStats(saved, 'site-2.dxf').replaced)).toBeNull();
  });

  it('does not count a solid fill whatever the file calls it, nor names Desk2D has in another case', () => {
    const text = pairs(
      0, 'SECTION', 2, 'ENTITIES',
      0, 'LINE', 8, '0', 6, 'Center', 10, 0, 20, 0, 11, 10, 21, 0,
      0, 'HATCH', 8, '0', 2, 'SOLID,_O', 70, 1, 71, 0, 91, 1, 92, 2, 72, 1, 73, 1, 93, 3,
      10, 0, 20, 0, 10, 5, 20, 0, 10, 5, 20, 5, 97, 0, 75, 0, 76, 1, 98, 0,
      0, 'ENDSEC', 0, 'EOF',
    );
    expect(openReplacementsLine('x.dxf', parseDxfWithStats(text, 'x.dxf').replaced)).toBeNull();
  });

  it('lists at most four names per target, then how many more', () => {
    const r = emptyOpenReplacements();
    for (const n of ['A1', 'B2', 'C3', 'D4', 'E5', 'F6']) r.linetypes[n] = { to: 'CONTINUOUS', layers: 0, objects: 1 };
    expect(openReplacementsLine('x.dxf', r)).toBe('Replaced when reading "x.dxf": linetypes A1, B2, C3, D4 +2 more → CONTINUOUS (6 objects). Save writes them this way.');
    expect(commandHistoryLine(openReplacementsLine('x.dxf', r)!, 'da')).toContain('A1, B2, C3, D4 og 2 til → CONTINUOUS (6 objekter)');
  });

  it('names a fifth name instead of "+1 more"', () => {
    const r = emptyOpenReplacements();
    for (const n of ['A1', 'B2', 'C3', 'D4', 'E5']) r.hatchPatterns[n] = { to: 'ANSI31', count: 1 };
    expect(openReplacementsLine('x.dxf', r)).toBe('Replaced when reading "x.dxf": hatch patterns A1, B2, C3, D4, E5 → ANSI31 (5 hatches). Save writes them this way.');
  });

  it('shows a name as the file spells it, and counts other spellings with it', () => {
    const r = emptyOpenReplacements();
    noteLinetype(r, '1mm Dash', 'DASHED', true);
    noteLinetype(r, '1MM DASH', 'DASHED');
    noteHatchPattern(r, 'ar-parq1', 'ANSI31');
    expect(openReplacementsLine('x.dxf', r)).toBe('Replaced when reading "x.dxf": linetype 1mm Dash → DASHED (1 layer, 1 object); hatch pattern ar-parq1 → ANSI31 (1 hatch). Save writes them this way.');
  });
});

describe('what reading a DWG replaced (dxf-besked-erstattet-01)', () => {
  it('reads ACAD_ISO02W100 as DASHED from a DWG, as from the same drawing in DXF, and counts the same replacements', async () => {
    const dwg = await parseDwg(corpus('dwg/r2018-ac1032-sample.dwg'), 'r2018.dwg');
    const dxf = parseDxfBytesWithStats(corpus('dxf-binary/r2018-ac1032-binary.dxf'), 'r2018.dxf');
    // linjetyper-bevares-01: the file defines it, so it keeps its name and pattern and is not replaced any more.
    expect(dwg.replaced?.linetypes.ACAD_ISO02W100).toBeUndefined();
    expect(dwg.doc.entities.filter((e) => e.linetypeName === 'ACAD_ISO02W100').length).toBeGreaterThanOrEqual(8);
    // The DXF keeps its linetypes with text or shapes (shown without them); a DWG cannot, so it still replaces them.
    expect(Object.keys(dwg.replaced!.linetypes).sort()).toEqual([...Object.keys(dxf.replaced.linetypes), ...(dxf.replaced.drawnPlain ?? [])].sort());
    expect(dwg.replaced?.hatchPatterns).toEqual(dxf.replaced.hatchPatterns);
    expect(dwg.replaced?.solidFills).toEqual(dxf.replaced.solidFills);
    for (const doc of [dxf.doc, dwg.doc]) {
      const names = doc.customHatchPatterns?.filter(p => p.lines.length).map(p => p.name);
      expect(names).toEqual(expect.arrayContaining(['HSBDR3E0', 'HSHP21E0', 'HSHP31E0', 'HVEGE100']));
    }
    const dashedLines = dwg.doc.entities.filter((e) => e.linetype === 'DASHED');
    expect(dashedLines.length).toBeGreaterThanOrEqual(8);
  });

  it('counts the replacements of a pre-R13 DWG, which is read through DXF', async () => {
    const dwg = await parseDwg(corpus('dwg/r09-ac1004-entities.dwg'), 'r09.dwg');
    expect(dwg.replaced?.solidFills).toEqual({ SOLID: 1, TRACE: 1, '3DFACE': 1 });
  });
});

/** The answers in FACIT.md: what opening each public file replaces (real SOLID/TRACE/3DFACE only, never *D dimension arrowheads). */
const FACIT: Record<string, string | null> = {
  'dxf/r09-ac1004-entities.dxf': '3 SOLID/TRACE/3DFACE objects → solid-fill hatches',
  'dxf/r10-ac1006-entities.dxf': '3 SOLID/TRACE/3DFACE objects → solid-fill hatches',
  // linjetyper-bevares-01: the file defines its linetypes (R12 has dashes and gaps only), so they are kept.
  'dxf/r12-ac1009-sample.dxf': '334 SOLID/3DFACE objects → solid-fill hatches; 1 3D mesh → polyline',
  'dxf-binary/r12-ac1009-binary.dxf': '334 SOLID/3DFACE objects → solid-fill hatches; 1 3D mesh → polyline',
  'dxf/r2004-ac1018-example.dxf': '3 SOLID/3DFACE objects → solid-fill hatches; 1 3D mesh → polyline; hatch pattern ANGLE → ANSI31 (1 hatch)',
  'dxf/r2018-ac1032-uncommon.dxf': '1 SOLID object → solid-fill hatch; 2 3D meshes → polylines',
  'dxf/r2018-ac1032-wipeout-door.dxf': null,
  'dxf-binary/r2018-ac1032-binary.dxf': '3 SOLID/3DFACE objects → solid-fill hatches; 1 3D mesh → polyline; hatch pattern AR-PARQ1 → ANSI31 (1 hatch)',
  'dxf/r2013-ac1027-nested-block-dims.dxf': null,
  'regressions/ai-plan-ezdxf-dstyle-mm.dxf': '1 SOLID object → solid-fill hatch',
  'dwg/r11-ac1009-entities-2d.dwg': '2 SOLID/TRACE objects → solid-fill hatches',
  'dwg/r13-ac1012-example.dwg': '4 SOLID/3DFACE objects → solid-fill hatches',
  'dwg/r2000-ac1015-example.dwg': '3 SOLID/3DFACE objects → solid-fill hatches; hatch pattern ANGLE → ANSI31 (1 hatch)',
  'dwg/r2018-ac1032-sample.dwg': 'linetypes GAS_LINE, TRACKS, ZIGZAG, BATTING → CONTINUOUS (4 objects); 3 SOLID/3DFACE objects → solid-fill hatches; hatch pattern AR-PARQ1 → ANSI31 (1 hatch)',
  'dxf/r2000-ac1015-apartment.dxf': null,
  'dxf/r2013-ac1027-flange.dxf': null,
  'dxf/r2018-ac1032-curved-hatches.dxf': null,
  'dxf/r2018-ac1032-turkish-unicode.dxf': null,
  'dxf-binary/minimal-diamond-bin.dxf': null,
  'regressions/pure-3d-non2d-skipped.dxf': null,
};

/** linjetyper-bevares-01: linetypes with text or shapes a DXF keeps (a save writes them back) but shows without them. */
const DRAWN_PLAIN: Record<string, string> = {
  'dxf-binary/r2018-ac1032-binary.dxf': 'Linetypes GAS_LINE, TRACKS, ZIGZAG, BATTING are shown without their text or shapes; saved as DXF they stay as in the file.',
};

describe('the public corpus matches the facit (dxf-besked-erstattet-01)', () => {
  for (const [path, expected] of Object.entries(FACIT)) {
    it(path, async () => {
      const bytes = corpus(path);
      const r = path.endsWith('.dwg') ? (await parseDwg(bytes, path)).replaced : parseDxfBytesWithStats(bytes, path).replaced;
      const line = openReplacementsLine('f', r);
      const plain = DRAWN_PLAIN[path] ? ` ${DRAWN_PLAIN[path]}` : '';
      expect(line).toBe(expected === null ? null : `Replaced when reading "f": ${expected}. Save writes them this way.${plain}`);
    });
  }
});

describe('dimension graphics (*D blocks) are never reported as replaced SOLID objects', () => {
  const makeDocWithFiveDims = () => {
    const doc = createBlankDocument('FiveDims', 'mm');
    const base = makeBaseProps(doc);
    const dims: DimensionEntity[] = [
      { ...base, id: 'd1', type: 'dimension', dimType: 'linear', p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 }, textPos: { x: 50, y: -15 } },
      { ...base, id: 'd2', type: 'dimension', dimType: 'linear', p1: { x: 0, y: 0 }, p2: { x: 0, y: 60 }, textPos: { x: -15, y: 30 } },
      { ...base, id: 'd3', type: 'dimension', dimType: 'aligned', p1: { x: 0, y: 60 }, p2: { x: 100, y: 0 }, textPos: { x: 60, y: 45 } },
      { ...base, id: 'd4', type: 'dimension', dimType: 'radius', p1: { x: 150, y: 30 }, p2: { x: 170, y: 30 }, textPos: { x: 170, y: 30 } },
      { ...base, id: 'd5', type: 'dimension', dimType: 'diameter', p1: { x: 150, y: 80 }, p2: { x: 170, y: 80 }, textPos: { x: 170, y: 80 } },
    ];
    doc.entities = dims;
    return doc;
  };

  it('saving five dimensions as DWG and DXF by Desk2D gives no replacement message on reopen', async () => {
    const doc = makeDocWithFiveDims();
    const dxfText = writeDxf(doc);
    const dxfRead = parseDxfWithStats(dxfText, 'five-dims.dxf');
    expect(dxfRead.replaced.solidFills).toEqual({});
    expect(openReplacementsLine('five-dims.dxf', dxfRead.replaced)).toBeNull();

    const dwgBytes = writeDwgR2000(doc);
    const dwgRead = await parseDwg(dwgBytes, 'five-dims.dwg');
    expect(dwgRead.replaced?.solidFills).toEqual({});
    expect(openReplacementsLine('five-dims.dwg', dwgRead.replaced)).toBeNull();
  });

  it('keeps real SOLID warnings in the batch even beside dimensions', async () => {
    const doc = makeDocWithFiveDims();
    const read = () => parseExternalCadFileForNesting(new File([new Uint8Array(writeDwgR2000(doc))], 'part.dwg'), 'mm', { keepUnsupportedUnitDeclaration: true });
    const dimensions = await read();
    expect(dimensions.ok && dimensions.warnings.filter(w => w.includes('SOLID'))).toEqual([]);

    // A filled triangle next to a dimension can also be independent drawing geometry.
    doc.entities.push({ ...makeBaseProps(doc), id: 'triangle', type: 'hatch', pattern: 'SOLID', angle: 0, scale: 1,
      loops: [[{ x: 0, y: -15 }, { x: 3, y: -14 }, { x: 3, y: -16 }]] });
    const mixed = await read();
    expect(mixed.ok && mixed.warnings.some(w => w.includes('SOLID'))).toBe(true);
  });

  it('one loose SOLID beside five dimensions reports only "1 SOLID object" in DXF, and real SOLID/TRACE/3DFACE in model, paper and regular blocks still count', () => {
    const doc = makeDocWithFiveDims();
    const dxfBase = writeDxf(doc);
    const entitiesIdx = dxfBase.indexOf('\nENTITIES\n');
    expect(entitiesIdx).toBeGreaterThan(-1);
    const endEntitiesMatch = /\n\s*0\r?\nENDSEC\b/.exec(dxfBase.slice(entitiesIdx));
    expect(endEntitiesMatch).not.toBeNull();
    const endEntitiesIdx = entitiesIdx + endEntitiesMatch!.index;
    const solidRecord = pairs(0, 'SOLID', 8, '0', 10, 0, 20, 100, 11, 10, 21, 100, 12, 0, 22, 110, 13, 10, 23, 110);
    const dxfWithDimsAndSolid = `${dxfBase.slice(0, endEntitiesIdx + 1)}${solidRecord}${dxfBase.slice(endEntitiesIdx + 1)}`;
    const read = parseDxfWithStats(dxfWithDimsAndSolid, 'five-dims-plus-solid.dxf');
    expect(read.replaced.solidFills).toEqual({ SOLID: 1 });
    expect(openReplacementsLine('five-dims-plus-solid.dxf', read.replaced)).toBe(
      'Replaced when reading "five-dims-plus-solid.dxf": 1 SOLID object → solid-fill hatch. Save writes them this way.',
    );

    // Real SOLID/TRACE/3DFACE in a regular block, *PAPER_SPACE, and model space are still counted, while *D1 is ignored.
    const mixed = pairs(
      0, 'SECTION', 2, 'BLOCKS',
      0, 'BLOCK', 8, '0', 2, '*D1', 70, 1, 10, 0, 20, 0, 30, 0,
      0, 'SOLID', 8, '0', 10, 0, 20, 0, 11, 2, 21, 0, 12, 1, 22, 1, 13, 1, 23, 1,
      0, 'ENDBLK', 8, '0',
      0, 'BLOCK', 8, '0', 2, 'USER_BLK', 70, 0, 10, 0, 20, 0, 30, 0,
      0, 'TRACE', 8, '0', 10, 0, 20, 0, 11, 2, 21, 0, 12, 0, 22, 2, 13, 2, 23, 2,
      0, 'ENDBLK', 8, '0',
      0, 'BLOCK', 8, '0', 2, '*Paper_Space', 70, 0, 10, 0, 20, 0, 30, 0,
      0, '3DFACE', 8, '0', 10, 0, 20, 0, 11, 2, 21, 0, 12, 2, 22, 2, 13, 0, 23, 2,
      0, 'ENDBLK', 8, '0',
      0, 'ENDSEC',
      0, 'SECTION', 2, 'ENTITIES',
      0, 'SOLID', 8, '0', 10, 0, 20, 0, 11, 5, 21, 0, 12, 0, 22, 5, 13, 5, 23, 5,
      0, 'ENDSEC', 0, 'EOF',
    );
    expect(parseDxfWithStats(mixed, 'mixed.dxf').replaced.solidFills).toEqual({ SOLID: 1, TRACE: 1, '3DFACE': 1 });
  });
});

describe('the batch studios say it too (dxf-besked-erstattet-01)', () => {
  const asFile = (name: string, text: string) => {
    const bytes = new TextEncoder().encode(text);
    return { name, arrayBuffer: async () => bytes.buffer.slice(0) } as unknown as File;
  };

  it('adds the same note to the file row, and none for a file with nothing replaced', async () => {
    const res = await parseExternalCadFileForNesting(asFile('site.dxf', SYNTHETIC), 'mm');
    expect(res.ok && res.warnings.find((w) => w.startsWith('Replaced when reading:'))).toBe(
      'Replaced when reading: linetypes GAS_LINE, ZIGZAG → CONTINUOUS (1 layer, 1 object); ACAD_ISO02W100 → DASHED (2 objects);'
      + ' 2 SOLID/3DFACE objects → solid-fill hatches; 1 3D mesh → polyline; hatch pattern ANGLE → ANSI31 (1 hatch)');
    const clean = await parseExternalCadFileForNesting(asFile('clean.dxf', CLEAN), 'mm');
    expect(clean.ok && clean.warnings.some((w) => w.startsWith('Replaced'))).toBe(false);
  });

  it('adds it for a DWG file', async () => {
    const bytes = corpus('dwg/r2000-ac1015-example.dwg');
    const file = { name: 'r2000.dwg', arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) } as unknown as File;
    const res = await parseExternalCadFileForNesting(file, 'mm');
    expect(res.ok && res.warnings).toContain('Replaced when reading: 3 SOLID/3DFACE objects → solid-fill hatches; hatch pattern ANGLE → ANSI31 (1 hatch)');
  });
});
