#!/usr/bin/env node
/**
 * Desk2D Test Lab — Reproducible Public CAD Corpus Downloader + Local Dropbox Copier.
 *
 * 1. Downloads verified open-source (MIT / Apache-2.0 / GPL-3.0) multi-version CAD samples
 *    into `test-lab/corpus/public/` covering ALL DWG versions (AC1004..AC1032), ALL ASCII DXF
 *    versions (AC1004..AC1032), Binary DXF, advanced CAD features (tables, hatches, xclip,
 *    wipeout, mtext, frozen viewports, Unicode), pure-vector SVG, and vector PDF.
 * 2. Optionally copies curated local Dropbox files (`--copy-dropbox <curated-report.json>`)
 *    READ-ONLY into gitignored `test-lab/corpus/local-dropbox/` without touching Dropbox.
 * 3. Rebuilds SHA-256 manifests (`manifest.json` + gitignored `local-manifest.json`) and
 *    prints the complete CAD version coverage matrix.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  LOCAL_DROPBOX_DIR,
  PUBLIC_CORPUS_DIR,
  printCoverageMatrix,
  rebuildManifests,
} from './manage-corpus.mjs';

const PUBLIC_SOURCES = [
  // --- DWG full version matrix: AC1004 (R9) through AC1032 (R2018+) ---
  { relPath: 'dwg/r09-ac1004-entities.dwg', url: 'https://raw.githubusercontent.com/LibreDWG/libredwg/master/test/test-data/r9/entities.dwg', license: 'GPL-3.0', sourceRepo: 'LibreDWG/libredwg', wave: 1, notes: 'DWG R9 (AC1004) primitives' },
  { relPath: 'dwg/r10-ac1006-entities.dwg', url: 'https://raw.githubusercontent.com/LibreDWG/libredwg/master/test/test-data/r10/entities.dwg', license: 'GPL-3.0', sourceRepo: 'LibreDWG/libredwg', wave: 1, notes: 'DWG R10 (AC1006) primitives' },
  { relPath: 'dwg/r11-ac1009-entities-2d.dwg', url: 'https://raw.githubusercontent.com/LibreDWG/libredwg/master/test/test-data/r11/entities-2d.dwg', license: 'GPL-3.0', sourceRepo: 'LibreDWG/libredwg', wave: 1, notes: 'DWG R11/R12 (AC1009) 2D primitive suite' },
  { relPath: 'dwg/r13-ac1012-example.dwg', url: 'https://raw.githubusercontent.com/LibreDWG/libredwg/master/test/test-data/example_r13.dwg', license: 'GPL-3.0', sourceRepo: 'LibreDWG/libredwg', wave: 2, notes: 'DWG R13 (AC1012) rich multi-entity' },
  { relPath: 'dwg/r14-ac1014-example.dwg', url: 'https://raw.githubusercontent.com/LibreDWG/libredwg/master/test/test-data/example_r14.dwg', license: 'GPL-3.0', sourceRepo: 'LibreDWG/libredwg', wave: 2, notes: 'DWG R14 (AC1014) rich multi-entity' },
  { relPath: 'dwg/r2000-ac1015-example.dwg', url: 'https://raw.githubusercontent.com/LibreDWG/libredwg/master/test/test-data/example_2000.dwg', license: 'GPL-3.0', sourceRepo: 'LibreDWG/libredwg', wave: 2, notes: 'DWG R2000 (AC1015) multi-entity' },
  { relPath: 'dwg/r2004-ac1018-example.dwg', url: 'https://raw.githubusercontent.com/LibreDWG/libredwg/master/test/test-data/example_2004.dwg', license: 'GPL-3.0', sourceRepo: 'LibreDWG/libredwg', wave: 1, notes: 'DWG R2004 (AC1018) encrypted section format' },
  { relPath: 'dwg/r2007-ac1021-example.dwg', url: 'https://raw.githubusercontent.com/LibreDWG/libredwg/master/test/test-data/example_2007.dwg', license: 'GPL-3.0', sourceRepo: 'LibreDWG/libredwg', wave: 2, notes: 'DWG R2007 (AC1021) UTF-16/LZ77' },
  { relPath: 'dwg/r2010-ac1024-example.dwg', url: 'https://raw.githubusercontent.com/LibreDWG/libredwg/master/test/test-data/example_2010.dwg', license: 'GPL-3.0', sourceRepo: 'LibreDWG/libredwg', wave: 2, notes: 'DWG R2010 (AC1024)' },
  { relPath: 'dwg/r2013-ac1027-example.dwg', url: 'https://raw.githubusercontent.com/LibreDWG/libredwg/master/test/test-data/example_2013.dwg', license: 'GPL-3.0', sourceRepo: 'LibreDWG/libredwg', wave: 1, notes: 'DWG R2013 (AC1027)' },
  { relPath: 'dwg/r2018-ac1032-sample.dwg', url: 'https://raw.githubusercontent.com/DomCR/ACadSharp/master/samples/sample_AC1032.dwg', license: 'MIT', sourceRepo: 'DomCR/ACadSharp', wave: 2, notes: 'DWG R2018 (AC1032) master corpus (27 blocks, 4 layouts, hatches, dims, tables, multileaders)' },

  // --- ASCII DXF full version matrix: AC1004..AC1032 + rich feature tests ---
  { relPath: 'dxf/r09-ac1004-entities.dxf', url: 'https://raw.githubusercontent.com/LibreDWG/libredwg/master/test/test-data/r9/entities.dxf', license: 'GPL-3.0', sourceRepo: 'LibreDWG/libredwg', wave: 1, notes: 'DXF R9 (AC1004) primitives' },
  { relPath: 'dxf/r10-ac1006-entities.dxf', url: 'https://raw.githubusercontent.com/LibreDWG/libredwg/master/test/test-data/r10/entities.dxf', license: 'GPL-3.0', sourceRepo: 'LibreDWG/libredwg', wave: 1, notes: 'DXF R10 (AC1006) primitives' },
  { relPath: 'dxf/r12-ac1009-sample.dxf', url: 'https://raw.githubusercontent.com/DomCR/ACadSharp/master/samples/sample_AC1009_ascii.dxf', license: 'MIT', sourceRepo: 'DomCR/ACadSharp', wave: 2, notes: 'DXF R12 (AC1009) 95 blocks, dims, text, polylines' },
  { relPath: 'dxf/r2000-ac1015-apartment.dxf', url: 'https://raw.githubusercontent.com/storytold/cadcraft/main/examples/apartment.dxf', license: 'Apache-2.0', sourceRepo: 'storytold/cadcraft', wave: 1, notes: 'DXF R2000 (AC1015) apartment floorplan (blocks, hatches, dims, table, 3 layouts)' },
  { relPath: 'dxf/r2004-ac1018-example.dxf', url: 'https://raw.githubusercontent.com/LibreDWG/libredwg/master/test/test-data/example_2004.dxf', license: 'GPL-3.0', sourceRepo: 'LibreDWG/libredwg', wave: 2, notes: 'DXF R2004 (AC1018)' },
  { relPath: 'dxf/r2007-ac1021-example.dxf', url: 'https://raw.githubusercontent.com/LibreDWG/libredwg/master/test/test-data/example_2007.dxf', license: 'GPL-3.0', sourceRepo: 'LibreDWG/libredwg', wave: 2, notes: 'DXF R2007 (AC1021) UTF-8 era' },
  { relPath: 'dxf/r2010-ac1024-example.dxf', url: 'https://raw.githubusercontent.com/LibreDWG/libredwg/master/test/test-data/example_2010.dxf', license: 'GPL-3.0', sourceRepo: 'LibreDWG/libredwg', wave: 2, notes: 'DXF R2010 (AC1024)' },
  { relPath: 'dxf/r2013-ac1027-flange.dxf', url: 'https://raw.githubusercontent.com/qcad/qcad/master/examples/flange.dxf', license: 'GPL-3.0', sourceRepo: 'qcad/qcad', wave: 1, notes: 'DXF R2013 mechanical flange (triplet with flange.svg & flange.pdf)' },
  { relPath: 'dxf/r2013-ac1027-nested-block-dims.dxf', url: 'https://raw.githubusercontent.com/mozman/ezdxf/master/examples_dxf/dimension_in_nested_blocks.dxf', license: 'MIT', sourceRepo: 'mozman/ezdxf', wave: 2, notes: 'Nested INSERT transforms with DIMENSION entities' },
  { relPath: 'dxf/r2013-ac1027-mtext-inline.dxf', url: 'https://raw.githubusercontent.com/mozman/ezdxf/master/examples_dxf/mtext_complex_inline_codes.dxf', license: 'MIT', sourceRepo: 'mozman/ezdxf', wave: 2, notes: 'Complex MTEXT inline formatting codes' },
  { relPath: 'dxf/r2013-ac1027-viewport-frozen.dxf', url: 'https://raw.githubusercontent.com/mozman/ezdxf/master/examples_dxf/viewport_frozen_layers.dxf', license: 'MIT', sourceRepo: 'mozman/ezdxf', wave: 2, notes: '4 Paper Space viewports with per-viewport frozen layers' },
  { relPath: 'dxf/r2013-ac1027-xclip.dxf', url: 'https://raw.githubusercontent.com/mozman/ezdxf/master/examples_dxf/xclip.dxf', license: 'MIT', sourceRepo: 'mozman/ezdxf', wave: 2, notes: 'SPATIAL_FILTER / XCLIP clipped blocks' },
  { relPath: 'dxf/r2018-ac1032-table-blk.dxf', url: 'https://raw.githubusercontent.com/mozman/ezdxf/master/examples_dxf/acad_table_with_blk_ref.dxf', license: 'MIT', sourceRepo: 'mozman/ezdxf', wave: 2, notes: 'ACAD_TABLE with embedded block refs' },
  { relPath: 'dxf/r2018-ac1032-curved-hatches.dxf', url: 'https://raw.githubusercontent.com/mozman/ezdxf/master/examples_dxf/hatches_2.dxf', license: 'MIT', sourceRepo: 'mozman/ezdxf', wave: 2, notes: 'Curved HATCH boundaries (SPLINE/ELLIPSE/ARC)' },
  { relPath: 'dxf/r2018-ac1032-wipeout-door.dxf', url: 'https://raw.githubusercontent.com/mozman/ezdxf/master/examples_dxf/wipeout_door.dxf', license: 'MIT', sourceRepo: 'mozman/ezdxf', wave: 2, notes: 'Architectural door WIPEOUT masking' },
  { relPath: 'dxf/r2018-ac1032-uncommon.dxf', url: 'https://raw.githubusercontent.com/mozman/ezdxf/master/examples_dxf/uncommon.dxf', license: 'MIT', sourceRepo: 'mozman/ezdxf', wave: 3, notes: 'ARC_DIMENSION, MULTILEADER, RAY, XLINE, MESH, SPLINE' },
  { relPath: 'dxf/r2018-ac1032-turkish-unicode.dxf', url: 'https://raw.githubusercontent.com/mlightcad/libredwg-web/master/bindings/javascript/test/fixtures/turkish_text_R2018.dxf', license: 'GPL-3.0', sourceRepo: 'mlightcad/libredwg-web', wave: 1, notes: 'UTF-8 Turkish diacritics in R2018 DXF' },

  // --- Binary DXF (missing from Dropbox!) ---
  { relPath: 'dxf-binary/minimal-diamond-bin.dxf', url: 'https://raw.githubusercontent.com/ixmilia/dxf/main/src/IxMilia.Dxf.Test/diamond-bin.dxf', license: 'MIT', sourceRepo: 'ixmilia/dxf', wave: 1, notes: 'Minimal Binary DXF smoke test' },
  { relPath: 'dxf-binary/r12-ac1009-binary.dxf', url: 'https://raw.githubusercontent.com/DomCR/ACadSharp/master/samples/sample_AC1009_binary.dxf', license: 'MIT', sourceRepo: 'DomCR/ACadSharp', wave: 2, notes: 'Binary DXF R12 (AC1009)' },
  { relPath: 'dxf-binary/r2018-ac1032-binary.dxf', url: 'https://raw.githubusercontent.com/DomCR/ACadSharp/master/samples/sample_AC1032_binary.dxf', license: 'MIT', sourceRepo: 'DomCR/ACadSharp', wave: 3, notes: 'Binary DXF R2018 (AC1032) full corpus' },

  // --- Pure Vector SVG & Vector PDF CAD Samples ---
  { relPath: 'svg/apartment-floorplan.svg', url: 'https://raw.githubusercontent.com/laurent512/opencalque/main/packages/core/test/fixtures/drawings/apartment.page_1.svg', license: 'MIT', sourceRepo: 'laurent512/opencalque', wave: 1, notes: 'Pure CAD vector SVG floorplan (545 paths, 42 circles, 26 text, 299 groups)' },
  { relPath: 'svg/flange.svg', url: 'https://raw.githubusercontent.com/qcad/qcad/master/examples/flange.svg', license: 'GPL-3.0', sourceRepo: 'qcad/qcad', wave: 2, notes: 'Mechanical flange SVG (triplet with flange.dxf & flange.pdf)' },
  { relPath: 'pdf/orchard-house-sample.pdf', url: 'https://raw.githubusercontent.com/userfypp/plan-measure/main/assets/orchard-house-sample.pdf', license: 'MIT', sourceRepo: 'userfypp/plan-measure', wave: 1, notes: 'Pure vector 6-page architectural floorplan PDF (0 raster images)' },
  { relPath: 'pdf/flange.pdf', url: 'https://raw.githubusercontent.com/qcad/qcad/master/examples/flange.pdf', license: 'GPL-3.0', sourceRepo: 'qcad/qcad', wave: 2, notes: 'Pure vector mechanical flange PDF (triplet with flange.dxf & flange.svg)' },
];

async function downloadPublicCorpus() {
  const metaMap = {};
  let downloaded = 0;
  let skipped = 0;
  for (const item of PUBLIC_SOURCES) {
    const dest = path.join(PUBLIC_CORPUS_DIR, item.relPath);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    metaMap[item.relPath] = {
      wave: item.wave,
      license: item.license,
      sourceRepo: item.sourceRepo,
      sourceUrl: item.url,
      notes: item.notes,
    };
    if (fs.existsSync(dest) && fs.statSync(dest).size > 0) {
      skipped++;
      continue;
    }
    const resp = await fetch(item.url);
    if (!resp.ok) {
      throw new Error(`Failed downloading ${item.url}: HTTP ${resp.status}`);
    }
    const buf = Buffer.from(await resp.arrayBuffer());
    fs.writeFileSync(dest, buf);
    downloaded++;
    console.log(`  [DL] ${item.relPath} (${(buf.length / 1024).toFixed(1)} KB, ${item.license})`);
  }
  console.log(`[corpus] Public samples ready: downloaded=${downloaded}, existing=${skipped}, total=${PUBLIC_SOURCES.length}`);
  return metaMap;
}

function copyDropboxCurated(curatedJsonPath) {
  const raw = JSON.parse(fs.readFileSync(curatedJsonPath, 'utf8'));
  const list = raw.curated || raw.curatedSelection || raw.files || [];
  if (!Array.isArray(list) || list.length === 0) {
    throw new Error(`No curated list found inside ${curatedJsonPath} (keys=${Object.keys(raw).join(',')})`);
  }
  fs.mkdirSync(LOCAL_DROPBOX_DIR, { recursive: true });
  const localMeta = {};
  let copied = 0;
  let idx = 1;
  for (const item of list) {
    const srcPath = item.fullPath || item.path || item.absPath;
    if (!srcPath || !fs.existsSync(srcPath)) {
      console.warn(`  [SKIP] Source missing: ${srcPath}`);
      continue;
    }
    const ext = path.extname(srcPath).toLowerCase();
    const baseName = path.basename(srcPath);
    const subDir = ext.replace(/^\./, '');
    const safePrefix = String(idx).padStart(2, '0');
    const relPath = `${subDir}/${safePrefix}_${baseName}`;
    const dest = path.join(LOCAL_DROPBOX_DIR, relPath);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    if (!fs.existsSync(dest)) {
      fs.copyFileSync(srcPath, dest);
      copied++;
    }
    const sizeBytes = fs.statSync(dest).size;
    // Progressive wave assignment: Wave 1 = small representatives, Wave 2 = medium/diverse versions, Wave 3 = large stress files (>1.5MB)
    const wave =
      item.version === 'EMPTY_0B'
        ? 1
        : sizeBytes <= 150 * 1024
          ? 1
          : sizeBytes <= 1500 * 1024
            ? 2
            : 3;
    localMeta[relPath] = {
      id: `dbx-${safePrefix}-${subDir}-${String(item.version || 'unk').toLowerCase().replace(/[^a-z0-9]+/g, '_')}`,
      wave,
      expectReject: item.version === 'EMPTY_0B' || sizeBytes === 0,
      notes: item.why || item.reason || item.notes || null,
    };
    idx++;
  }
  console.log(`[corpus] Local Dropbox corpus ready: copied=${copied}, total=${idx - 1} -> ${LOCAL_DROPBOX_DIR} (gitignored)`);
  return localMeta;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const dbxIdx = process.argv.indexOf('--copy-dropbox');
  const dbxJson = dbxIdx >= 0 ? process.argv[dbxIdx + 1] : null;
  const pubMeta = await downloadPublicCorpus();
  const locMeta = dbxJson ? copyDropboxCurated(dbxJson) : {};
  const { publicFiles, localFiles } = rebuildManifests({ existingPublicMeta: pubMeta, existingLocalMeta: locMeta });
  printCoverageMatrix(publicFiles, localFiles);
}
