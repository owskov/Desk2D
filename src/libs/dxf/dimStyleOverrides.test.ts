import { describe, expect, it } from 'vitest';
import { computeDimensionGeometry, resolveDimStyle, type CadDocument, type DimensionEntity } from '@core/index';
import { parseDwg } from '@dwg/index';
import { parseDxf, parseDxfBytesWithStats } from './parser';
import { writeDxf } from './writer';

/**
 * Per-dimension DIMSTYLE overrides live in `ACAD`/`DSTYLE` XDATA. Python's ezdxf writes them for
 * `add_linear_dim(override=...)` (the usual writer behind generated floor plans) and AutoCAD writes them for
 * property overrides. Synthetic file shaped like ezdxf output: style EZDXF is a metre/centimetre style
 * (DIMLFAC 100, DIMTXT 0.25) and the dimension overrides it for a millimetre plan.
 */
function ezdxfStylePlan(): string {
  const p: Array<[number, string | number]> = [
    [0, 'SECTION'], [2, 'HEADER'], [9, '$ACADVER'], [1, 'AC1024'], [9, '$INSUNITS'], [70, 4], [9, '$MEASUREMENT'], [70, 1], [0, 'ENDSEC'],
    [0, 'SECTION'], [2, 'TABLES'],
    [0, 'TABLE'], [2, 'DIMSTYLE'], [5, 'A'], [100, 'AcDbSymbolTable'], [70, 1], [100, 'AcDbDimStyleTable'], [71, 1],
    [0, 'DIMSTYLE'], [105, '2A'], [100, 'AcDbSymbolTableRecord'], [100, 'AcDbDimStyleTableRecord'], [2, 'EZDXF'], [70, 0],
    [40, 1], [41, 0.175], [42, 0.125], [44, 0.375], [140, 0.25], [144, 100], [271, 2], [277, 2],
    [0, 'ENDTAB'],
    [0, 'ENDSEC'],
    [0, 'SECTION'], [2, 'ENTITIES'],
    [0, 'LWPOLYLINE'], [5, '100'], [100, 'AcDbEntity'], [8, 'A-WALL'], [100, 'AcDbPolyline'], [90, 4], [70, 1],
    [10, 0], [20, 0], [10, 10000], [20, 0], [10, 10000], [20, 8000], [10, 0], [20, 8000],
    [0, 'DIMENSION'], [5, 'AD'], [100, 'AcDbEntity'], [8, 'A-ANNO-DIMS'], [100, 'AcDbDimension'], [3, 'EZDXF'],
    [10, 0], [20, -600], [30, 0], [11, 5000], [21, -475], [31, 0], [70, 32], [1, '<>'], [71, 5],
    [100, 'AcDbAlignedDimension'], [13, 0], [23, 0], [33, 0], [14, 10000], [24, 0], [34, 0], [50, 0], [100, 'AcDbRotatedDimension'],
    [1001, 'ACAD'], [1000, 'DSTYLE'], [1002, '{'],
    [1070, 140], [1040, 250], // DIMTXT
    [1070, 41], [1040, 150], // DIMASZ
    [1070, 271], [1070, 0], // DIMDEC
    [1070, 144], [1040, 1], // DIMLFAC
    [1070, 279], [1070, 1], // DIMTMOVE: applied since maal-tekst-udenfor-01, must survive a save
    [1070, 280], [1070, 1], // DIMJUST: not applied by Desk2D, must survive a save
    [1070, 341], [1005, '2B'], // DIMLDRBLK handle: handles are renumbered on save, so not written back
    [1002, '}'],
    [0, 'ENDSEC'], [0, 'EOF'],
  ];
  return p.map(([c, v]) => `${c}\n${v}`).join('\n') + '\n';
}

const readCorpus = async (rel: string): Promise<Uint8Array> => {
  const fsModName = 'node:fs';
  const fs = (await import(/* @vite-ignore */ fsModName)) as { readFileSync: (p: string) => Uint8Array };
  return new Uint8Array(fs.readFileSync(`test-lab/corpus/public/${rel}`));
};

const byHandle = (doc: CadDocument, h: string) => {
  const all = [...doc.entities, ...Object.values(doc.blocks).flatMap((b) => b.entities)];
  const d = all.find((e): e is DimensionEntity => e.type === 'dimension' && e.dxfHandle === h)!;
  const ds = resolveDimStyle(d, doc);
  return { label: computeDimensionGeometry(d, doc).label, textHeight: ds.textHeight * (d.dimScale ?? ds.scale ?? 1) };
};

const dims = (doc: CadDocument) => doc.entities.filter((e): e is DimensionEntity => e.type === 'dimension');
const shown = (doc: CadDocument) =>
  dims(doc).map((d) => {
    const ds = resolveDimStyle(d, doc);
    const sc = d.dimScale ?? ds.scale ?? 1;
    return { label: computeDimensionGeometry(d, doc).label, textHeight: ds.textHeight * sc, arrowSize: ds.arrowSize * sc };
  });

describe('DXF per-dimension DSTYLE overrides', () => {
  it('shows the overridden measurement and text size, also after save and reopen', () => {
    const opened = parseDxf(ezdxfStylePlan(), 'ezdxf-plan.dxf');
    expect(shown(opened)).toEqual([{ label: '10000', textHeight: 250, arrowSize: 150 }]);

    const saved = writeDxf(opened);
    const reopened = parseDxf(saved, 'ezdxf-plan-saved.dxf');
    expect(shown(reopened)).toEqual([{ label: '10000', textHeight: 250, arrowSize: 150 }]);
    expect(dims(reopened)[0].styleName).toBe('EZDXF');
    // Unknown overrides are written back unchanged; handle references are not.
    expect(dims(reopened)[0].dstyleUnmapped).toEqual([[280, 1070, '1']]);
    // DIMTMOVE is applied (maal-tekst-udenfor-01) and written back as an override.
    expect(dims(reopened)[0].styleOverrides?.textMove).toBe(1);
    expect(saved).toMatch(/\n\s*1070\r?\n\s*279\r?\n\s*1070\r?\n\s*1\r?\n/);
    expect(saved).not.toMatch(/\n\s*1070\r?\n\s*341\r?\n/);
  });

  it('matches the dimension text AutoCAD stored in public corpus DXF files', async () => {
    const open = async (file: string) => parseDxfBytesWithStats(await readCorpus(`dxf/${file}`), file).doc;
    // R12 sample: block *D4 reads "94°" (DIMDEC 0 override), block *D8 reads 4'-0 1/4" (DIMLUNIT 4 override).
    const r12 = await open('r12-ac1009-sample.dxf');
    expect(byHandle(r12, '515').label).toBe('94°');
    expect(byHandle(r12, '527').label).toMatch(/^4'-.*1\/4"$/);
    // Nested block dims: block *D7 text height 1.0 from the DIMTXT override.
    expect(byHandle(await open('r2013-ac1027-nested-block-dims.dxf'), 'F3')).toEqual({ label: '10', textHeight: 1 });
  });

  it('applies the same overrides when the drawing is a DWG', async () => {
    // R14 example: the angular dimension carries DSTYLE DIMDEC = 0.
    const { doc } = await parseDwg(await readCorpus('dwg/r14-ac1014-example.dwg'), 'r14-ac1014-example.dwg');
    const labels = doc.entities
      .filter((e): e is DimensionEntity => e.type === 'dimension')
      .map((d) => computeDimensionGeometry(d, doc).label);
    expect(labels).toContain('108°');
    expect(labels).not.toContain('108.00°');
  });
});
