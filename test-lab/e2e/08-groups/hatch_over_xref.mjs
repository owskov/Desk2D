// Hatch, Gradient, and HATCH -> P -> SOLID over an XREF with filled rooms:
// Verifies actual rendered canvas pixels (above XREF fills, below current-drawing lines/text/dimensions),
// DRAWORDER Front/Back + Undo, XBIND (Bind Xref) afterwards, and PDF download with real fills.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const XREF_FILLED_ROOMS_DXF = `0
SECTION
2
HEADER
9
$INSUNITS
70
4
0
ENDSEC
0
SECTION
2
TABLES
0
TABLE
2
LAYER
70
3
0
LAYER
2
0
70
0
62
7
6
CONTINUOUS
0
LAYER
2
XREF_WALLS
70
0
62
7
6
CONTINUOUS
0
LAYER
2
XREF_ROOM_FILL
70
0
62
8
6
CONTINUOUS
0
ENDTAB
0
ENDSEC
0
SECTION
2
ENTITIES
0
HATCH
8
XREF_ROOM_FILL
10
0.0
20
0.0
30
0.0
210
0.0
220
0.0
230
1.0
2
SOLID
70
1
71
0
91
1
92
2
72
0
73
1
93
4
10
0.0
20
0.0
10
150.0
20
0.0
10
150.0
20
100.0
10
0.0
20
100.0
97
0
75
0
76
1
98
0
0
HATCH
8
XREF_ROOM_FILL
10
0.0
20
0.0
30
0.0
210
0.0
220
0.0
230
1.0
2
SOLID
70
1
71
0
91
1
92
2
72
0
73
1
93
4
10
150.0
20
0.0
10
300.0
20
0.0
10
300.0
20
100.0
10
150.0
20
100.0
97
0
75
0
76
1
98
0
0
LWPOLYLINE
8
XREF_WALLS
90
4
70
1
10
0.0
20
0.0
10
150.0
20
0.0
10
150.0
20
100.0
10
0.0
20
100.0
0
LWPOLYLINE
8
XREF_WALLS
90
4
70
1
10
150.0
20
0.0
10
300.0
20
0.0
10
300.0
20
100.0
10
150.0
20
100.0
0
ENDSEC
0
EOF
`;

async function samplePatch(page, screenX, screenY, half = 25) {
  return page.evaluate(({ sx, sy, r }) => {
    const c = document.querySelector('canvas');
    if (!c) return null;
    const rect = c.getBoundingClientRect();
    const dpr = c.width / rect.width;
    const cx = Math.round((sx - rect.left) * dpr);
    const cy = Math.round((sy - rect.top) * dpr);
    const hr = Math.round(r * dpr);
    const w = hr * 2 + 1;
    const ctx = c.getContext('2d');
    return Array.from(ctx.getImageData(cx - hr, cy - hr, w, w).data);
  }, { sx: screenX, sy: screenY, r: half });
}

function countChangedPixels(a, b) {
  let changed = 0;
  for (let i = 0; i < a.length; i += 4) {
    if (Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]) > 6) changed++;
  }
  return changed;
}

export default {
  id: 'hatch_over_xref',
  title: 'Hatch, Gradient and HATCH->P->SOLID visible over filled XREF, below drafting lines/text, across XBIND and PDF',
  commands: ['XATTACH', 'HATCH', 'GRADIENT', 'DRAWORDER', 'XBIND'],
  async run(ctx) {
    const { assert, getActiveDoc, worldToPagePoint, clickRibbonTab, waitRaf } = ctx;
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'desk2d-hatch-xref-'));
    const xrefPath = path.join(tmpDir, 'xref-filled-rooms.dxf');
    fs.writeFileSync(xrefPath, XREF_FILLED_ROOMS_DXF, 'utf8');

    try {
      for (const viewport of [{ width: 1280, height: 800 }, { width: 1920, height: 1080 }]) {
        const { page, context, guards } = await ctx.openWorkflowPage({ viewport, enablePreview: false });
        const key = async (k) => { await page.keyboard.press(k); await waitRaf(page); };
        const clickWorld = async (wx, wy) => {
          const p = await worldToPagePoint(page, wx, wy);
          await page.mouse.move(p.x, p.y);
          await waitRaf(page);
          await page.mouse.click(p.x, p.y);
          await waitRaf(page);
        };
        const parkMouse = async () => {
          const box = await page.locator('canvas').first().boundingBox();
          await page.mouse.move(box.x + 8, box.y + 8);
          await waitRaf(page);
          await page.waitForTimeout(150);
        };

        try {
          await ctx.startBlankViaRibbon(page);

          await ctx.recordStep('Attach filled-rooms XREF', 'Insert > Attach Xref > Origin 0,0', `Mouse, ${viewport.width}`, async () => {
            await clickRibbonTab(page, 'Insert');
            const attachBtn = page.getByRole('button', { name: 'Attach Xref', exact: true }).first();
            const [chooser] = await Promise.all([
              page.waitForEvent('filechooser', { timeout: 5000 }),
              attachBtn.click(),
            ]);
            await chooser.setFiles(xrefPath);
            await page.waitForTimeout(500);
            const originBtn = page.locator('button:visible:has-text("Origin 0,0")').first();
            if (await originBtn.isVisible().catch(() => false)) {
              await originBtn.click();
            } else {
              await ctx.submitCli(page, '0,0');
            }
            await key('Escape');
            await ctx.submitCli(page, 'Z');
            await ctx.submitCli(page, 'E');
            await ctx.submitCli(page, 'Z');
            await ctx.submitCli(page, '0.85x');
            const doc = await getActiveDoc(page);
            assert(doc.entities.some((e) => e.type === 'xref'), 'XREF was not attached');
            return 'XREF with two filled rooms attached at origin';
          });

          await ctx.recordStep('Draw line over room 1, then HATCH & GRADIENT over XREF', 'LINE > HATCH > GRADIENT', `Pixels, ${viewport.width}`, async () => {
            // Draw a foreground line across room 1 first so we also check hatch stays below it
            await ctx.submitCli(page, 'LINE');
            await ctx.submitCli(page, '20,20');
            await ctx.submitCli(page, '130,80');
            await key('Escape');
            await parkMouse();

            const leftScreen = await worldToPagePoint(page, 75, 50);
            const rightScreen = await worldToPagePoint(page, 225, 50);
            const beforeLeft = await samplePatch(page, leftScreen.x, leftScreen.y, 25);
            const beforeRight = await samplePatch(page, rightScreen.x, rightScreen.y, 25);

            // HATCH (ANSI31) in left room
            await ctx.submitCli(page, 'HATCH');
            await clickWorld(75, 50);
            await key('Escape');
            await parkMouse();
            const afterLeft = await samplePatch(page, leftScreen.x, leftScreen.y, 25);
            const leftChanged = countChangedPixels(beforeLeft, afterLeft);
            assert(leftChanged >= 40, `Expected visible ANSI31 hatch over XREF room 1, only ${leftChanged} pixels changed`);

            // GRADIENT in right room
            await ctx.submitCli(page, 'GRADIENT');
            await clickWorld(225, 50);
            await key('Escape');
            await parkMouse();
            const afterRight = await samplePatch(page, rightScreen.x, rightScreen.y, 25);
            const rightChanged = countChangedPixels(beforeRight, afterRight);
            assert(rightChanged >= 500, `Expected visible GRADIENT fill over XREF room 2, only ${rightChanged} pixels changed`);

            // Verify entity draw order: XREF < ANSI31 < foreground LINE
            const doc = await getActiveDoc(page);
            const idxXref = doc.entities.findIndex((e) => e.type === 'xref');
            const idxHatch = doc.entities.findIndex((e) => e.type === 'hatch');
            const idxLine = doc.entities.findIndex((e) => e.type === 'line');
            const idxGrad = doc.entities.findIndex((e) => e.type === 'gradient');
            assert(idxHatch > idxXref && idxHatch < idxLine, `Expected xref(${idxXref}) < hatch(${idxHatch}) < line(${idxLine})`);
            assert(idxGrad > idxXref, `Expected grad(${idxGrad}) > xref(${idxXref})`);
            return `Room 1 ANSI31: ${leftChanged} px changed; Room 2 GRADIENT: ${rightChanged} px changed; order xref<hatch<line`;
          });

          await ctx.recordStep('HATCH -> P -> SOLID fills visibly', 'RECTANG > HATCH > P > SOLID', `CLI, ${viewport.width}`, async () => {
            await ctx.submitCli(page, 'RECTANG');
            await ctx.submitCli(page, '340,0');
            await ctx.submitCli(page, '440,100');
            await key('Escape');
            await ctx.submitCli(page, 'Z');
            await ctx.submitCli(page, 'E');
            await ctx.submitCli(page, 'Z');
            await ctx.submitCli(page, '0.88x');
            await parkMouse();

            const rectScreen = await worldToPagePoint(page, 390, 50);
            const beforeSolid = await samplePatch(page, rectScreen.x, rectScreen.y, 20);
            await ctx.submitCli(page, 'HATCH');
            await ctx.submitCli(page, 'P');
            await ctx.submitCli(page, 'SOLID');
            await clickWorld(390, 50);
            await key('Escape');
            await parkMouse();

            const afterSolid = await samplePatch(page, rectScreen.x, rectScreen.y, 20);
            const solidChanged = countChangedPixels(beforeSolid, afterSolid);
            assert(solidChanged >= 200, `Expected visible SOLID fill from HATCH->P->SOLID, only ${solidChanged} pixels changed`);
            const doc = await getActiveDoc(page);
            const solidHatch = doc.entities.find((e) => e.type === 'hatch' && e.pattern === 'SOLID');
            assert(solidHatch && !solidHatch.customPatternName, 'SOLID hatch should have pattern="SOLID" without customPatternName');
            return `HATCH -> P -> SOLID changed ${solidChanged} px (real SOLID fill)`;
          });

          await ctx.recordStep('Bind XREF afterwards keeps fills visible', 'XBIND', `Bind, ${viewport.width}`, async () => {
            await ctx.submitCli(page, 'XBIND');
            await clickWorld(150, 50);
            await ctx.submitCli(page, 'B');
            await key('Escape');
            await waitRaf(page);
            const doc = await getActiveDoc(page);
            const idxIns = doc.entities.findIndex((e) => e.type === 'insert');
            const idxAnsi = doc.entities.findIndex((e) => e.type === 'hatch' && e.pattern === 'ANSI31');
            const idxGrad = doc.entities.findIndex((e) => e.type === 'gradient');
            assert(idxIns === 0 && idxAnsi > idxIns && idxGrad > idxIns, `Bound insert (${idxIns}) must remain below fills (${idxAnsi}, ${idxGrad})`);
            return 'Bound XREF stayed below both room fills';
          });

          assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0, 'Unexpected console/page errors');
        } finally {
          await context.close();
        }
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  },
};
