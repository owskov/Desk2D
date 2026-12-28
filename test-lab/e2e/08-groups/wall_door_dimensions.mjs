// Suite 08 · 8.G[wall_door_dimensions] — vaeg-doer-maal-01, a room with its dimensions the way a user draws it.
//
// 1. STRETCH of a wall with a crossing window over the wall and the dimension's points (not over its dimension line):
//    the dimension line and value move with the wall and keep their distance; a dimension pulled at one end only keeps
//    its dimension line. One Ctrl+Z undoes it.
// 2. A door from Home › Floor Plan › Door / Window lands the same with a typed point as with the mouse: the point is
//    the door's insertion point (its hinge), and the wall opening is cut around the door. FROM works while placing.
const near = (a, b, tol = 1e-6) => Math.abs(a - b) <= tol;

export default {
  id: 'wall_door_dimensions',
  title: 'Walls, doors and dimensions: STRETCH keeps dimension lines beside the wall; typed door point = mouse',
  commands: ['MLINE', 'DIMLINEAR', 'STRETCH', 'TOOLPALETTES'],

  async run(ctx) {
    const { assert, submitCli, recordStep, startBlankViaRibbon, getActiveDoc, worldToPagePoint, clickRibbonTab, waitRaf } = ctx;
    const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width: 1366, height: 768 }, enablePreview: false });
    const group = page.getByTestId('ribbon-group-floor-plan');
    const tool = (label) => group.locator('.cad-tool-btn', { hasText: label }).first();
    const summary = () => page.evaluate(() => window.__DESK2D_TEST__.getStateSummary());
    const toPage = (x, y) => worldToPagePoint(page, x, y);
    const clickWorld = async (wx, wy) => {
      const p = await toPage(wx, wy);
      await page.mouse.move(p.x, p.y);
      await waitRaf(page);
      await page.mouse.click(p.x, p.y);
      await waitRaf(page);
    };
    const esc = async () => {
      await page.mouse.move(5, 5);
      await page.keyboard.press('Escape');
      await waitRaf(page);
    };
    const dims = async () => (await getActiveDoc(page)).entities.filter((e) => e.type === 'dimension');
    try {
      await recordStep('Room with dimensions', 'Ribbon Home -> Floor Plan -> Wall, typed corners; DIMLINEAR with typed points',
        'One closed 150 mm wall 4000 × 3000, a 3150 dimension left of it and a 4150 dimension below it', async () => {
          await startBlankViaRibbon(page);
          await clickRibbonTab(page, 'Home');
          await tool('Wall').click();
          await waitRaf(page);
          assert((await summary()).activeCommand?.name === 'MLINE', 'Wall did not start MLINE');
          for (const p of ['0,0', '4000,0', '4000,3000', '0,3000']) await submitCli(page, p);
          await submitCli(page, 'C');
          await esc();
          for (const inp of ['DIMLINEAR', '-75,-75', '-75,3075', '-600,1500']) await submitCli(page, inp);
          await esc();
          for (const inp of ['DIMLINEAR', '-75,-75', '4075,-75', '2000,-600']) await submitCli(page, inp);
          await esc();
          for (const inp of ['ZOOM', 'W', '-2500,-1500', '5000,3800']) await submitCli(page, inp);
          await esc();
          const d = await dims();
          assert(d.length === 2, `Expected two dimensions, got ${d.length}`);
          return 'Wall and the 3150 / 4150 dimensions drawn';
        });

      await recordStep('STRETCH the left wall 500 mm out', 'Type STRETCH, crossing window by 2 mouse clicks over the left wall, type 0,0 and -500,0',
        'The 3150 dimension moves 500 out with the wall (line at x = -1100, not inside the wall); the 4150 becomes 4650 and keeps its line at y = -600; one Ctrl+Z', async () => {
          const before = (await getActiveDoc(page)).entities;
          const depth = (await summary()).undoDepth;
          const [v0, h0] = (await dims()).sort((a, b) => a.p2.y - b.p2.y).reverse();
          await submitCli(page, 'STRETCH');
          // Right to left: a crossing window over the left wall and the dimension points, not over the dimension line.
          await clickWorld(100, 3200);
          await clickWorld(-150, -200);
          await submitCli(page, '0,0');
          await submitCli(page, '-500,0');
          const e = Object.fromEntries((await getActiveDoc(page)).entities.map((x) => [x.id, x]));
          const v = e[v0.id];
          const h = e[h0.id];
          assert(near(v.p1.x, -575) && near(v.p2.x, -575), `The 3150 dimension's points must follow the wall: ${JSON.stringify([v.p1, v.p2])}`);
          assert(near(v.textPos.x, -1100), `The 3150 dimension line must keep its distance to the wall (x = -1100), got ${v.textPos.x}`);
          assert(near(Math.abs(h.p2.x - h.p1.x), 4650), `The 4150 must become 4650, got ${Math.abs(h.p2.x - h.p1.x)}`);
          assert(near(h.textPos.y, -600), `The 4650 must keep its dimension line at y = -600, got ${h.textPos.y}`);
          assert((await summary()).undoDepth === depth + 1, 'STRETCH must add exactly one undo step');
          await page.keyboard.press('Control+z');
          await waitRaf(page);
          assert(JSON.stringify((await getActiveDoc(page)).entities) === JSON.stringify(before), 'One Ctrl+Z must restore the room and its dimensions');
          return 'Dimension line at x = -1100 beside the moved wall; 4650 keeps y = -600; one Undo restores';
        });

      await recordStep('Door by typed point and by mouse', 'Ribbon Home -> Floor Plan -> Door / Window -> Single door; type 1000,0; click the wall at 2800,0; type FROM 0,3000 @1000,0',
        'Typed: hinge at (1000,0), opening 960–1940 around the door. Mouse: hinge at the clicked point; both cut an opening', async () => {
          await tool('Door / Window').click();
          await page.waitForSelector('[data-testid="symbol-palette"]', { timeout: 3000 });
          await page.locator('[data-testid="symbol-place-DOOR-SINGLE-90"]').first().click();
          await waitRaf(page);
          assert((await summary()).activeCommand?.name === 'PLACEBLOCK', 'Clicking the door did not start placing');
          // The mouse rests off the wall while the user types the point, as in finde-ux fund 4.
          const off = await toPage(1500, 1500);
          await page.mouse.move(off.x, off.y);
          await waitRaf(page);
          await submitCli(page, '1000,0');
          let doc = await getActiveDoc(page);
          let doors = doc.entities.filter((e) => e.type === 'insert');
          assert(doors.length === 1 && near(doors[0].position.x, 1000) && near(doors[0].position.y, 0),
            `A typed 1000,0 must put the door's hinge at 1000,0, got ${JSON.stringify(doors[0]?.position)}`);
          let op = doc.entities.find((e) => e.type === 'mline').openings?.find((o) => o.insertId === doors[0].id);
          assert(op && near(op.offsetAlong, 1450) && near(op.width, 980), `Opening must be cut around the door (centre 1450, 980 wide): ${JSON.stringify(op)}`);
          // OSNAP off (F3) so the click lands on the point itself, not on a snap nearby.
          await page.keyboard.press('F3');
          await waitRaf(page);
          assert((await getActiveDoc(page)).settings.osnapEnabled === false, 'F3 did not turn OSNAP off');
          const depth = (await summary()).undoDepth;
          const original = JSON.stringify(doc.entities);
          for (const via of ['FROM', 'click']) {
            if (via === 'FROM') {
              for (const input of ['FROM', '-75,-75', '@1000,0']) await submitCli(page, input);
            } else await clickWorld(925, 0);
            const s = await summary();
            assert(s.undoDepth === depth && JSON.stringify((await getActiveDoc(page)).entities) === original,
              via + ' must not leave a loose door or change the wall');
            assert(s.activeCommand?.name === 'PLACEBLOCK', via + ' ended placement');
            assert(await page.locator('.command-outcome-summary').filter({ hasText: /overlaps an existing opening/i }).isVisible(), via + ' overlap message missing');
          }
          await clickWorld(2800, 0);
          await page.keyboard.press('F3');
          await waitRaf(page);
          doc = await getActiveDoc(page);
          doors = doc.entities.filter((e) => e.type === 'insert');
          assert(doors.length === 2, `Expected a second door from the click, got ${doors.length}`);
          // A mouse click is as exact as one screen pixel (about 12 mm here).
          assert(near(doors[1].position.x, 2800, 25) && near(doors[1].position.y, 0, 1e-3),
            `A click on the wall at 2800 must put the door's hinge there, as the preview shows: ${JSON.stringify(doors[1].position)}`);
          op = doc.entities.find((e) => e.type === 'mline').openings?.find((o) => o.insertId === doors[1].id);
          assert(op && near(op.offsetAlong, doors[1].position.x + 450, 1e-3), `The clicked door must cut its opening around itself: ${JSON.stringify(op)}`);
          // Measured: FROM the top-left corner, 1000 along the top wall.
          // Typed on the keyboard with the mouse over the drawing: F and R are flip/rotate keys here, yet FROM must win.
          const over = await toPage(2000, 1500);
          await page.mouse.move(over.x, over.y);
          await waitRaf(page);
          const flipBefore = (await summary()).activeCommand;
          // The last history lines about the door (Rotated to … / Flipped …) must say what the prompt shows.
          const historyAgrees = async (what) => {
            const s = await summary();
            const logs = [...(s.lastLogs || [])].reverse();
            const pr = /scale ([^,]+), rot (\d+)°/.exec(s.activeCommand?.prompt ?? '');
            assert(pr, `No scale/angle in the prompt after ${what}: ${s.activeCommand?.prompt}`);
            const rot = logs.map((l) => /PLACEBLOCK: Rotated to (\d+)°/.exec(l)).find(Boolean);
            const flip = logs.map((l) => /PLACEBLOCK: Flipped horizontally \(scale ([^)]+)\)/.exec(l)).find(Boolean);
            assert(!rot || rot[1] === pr[2], `After ${what} the history says rotated to ${rot?.[1]}° but the door shows ${pr[2]}°`);
            assert(!flip || flip[1] === pr[1], `After ${what} the history says scale ${flip?.[1]} but the door shows ${pr[1]}`);
          };
          // A deliberate turn before FROM must survive, even when every letter is an instant key candidate.
          const turns = s => s.lastLogs.filter(l => /^PLACEBLOCK: (Rotated|Flipped)/.test(l));
          for (const delay of [1000, 0]) {
            await page.keyboard.press('r');
            await waitRaf(page);
            const intended = await summary();
            assert(/rot 90°/.test(intended.activeCommand?.prompt), 'R must act immediately');
            await page.waitForTimeout(delay);
            await page.keyboard.type('frox', { delay });
            await page.keyboard.press('Backspace');
            await page.keyboard.press('m');
            await waitRaf(page);
            assert(/rot 180°/.test((await summary()).activeCommand?.prompt), 'Do not reinterpret keys before Enter');
            await page.keyboard.press('Enter');
            await waitRaf(page);
            const accepted = await summary();
            assert(/^FROM /.test(accepted.activeCommand?.prompt), `FROM rejected at ${delay} ms: ${accepted.lastLogs}`);
            assert(JSON.stringify(turns(accepted)) === JSON.stringify(turns(intended)),
              `FROM removed an intentional turn or left extra history: ${accepted.lastLogs}`);
            await page.keyboard.press('Control+z');
            await waitRaf(page);
            assert((await summary()).activeCommand?.prompt === intended.activeCommand.prompt, 'Undo FROM must restore the deliberate rotation');
            await page.getByTestId('cli-input').focus();
            await page.keyboard.press('Shift+R');
            await page.keyboard.press('Enter');
            await waitRaf(page);
            assert((await summary()).activeCommand?.prompt === flipBefore.prompt, 'Reverse turn must restore placement');
          }
          const typeFrom = async () => {
            for (const inp of ['FROM', '0,3000', '@1000,0']) {
              await page.keyboard.type(inp, { delay: 60 });
              await page.keyboard.press('Enter');
              await waitRaf(page);
            }
            await historyAgrees('FROM');
          };
          await typeFrom();
          // One Undo takes the whole door, opening included; then the same FROM again.
          const openings = () => getActiveDoc(page).then((d) => d.entities.find((e) => e.type === 'mline').openings?.length ?? 0);
          const cut = await openings();
          await page.keyboard.press('Control+z');
          await waitRaf(page);
          assert((await getActiveDoc(page)).entities.filter((e) => e.type === 'insert').length === 2 && (await openings()) === cut - 1,
            'One Undo must take the FROM door and its opening');
          await typeFrom();
          doors = (await getActiveDoc(page)).entities.filter((e) => e.type === 'insert');
          assert(doors.length === 3 && near(doors[2].position.x, 1000) && near(doors[2].position.y, 3000),
            `FROM 0,3000 @1000,0 must put the hinge at 1000,3000: ${JSON.stringify(doors[2]?.position)}`);
          assert(Math.sign(doors[2].scaleX) === Math.sign(doors[1].scaleX), `Typing FROM must not flip the door: ${doors[2].scaleX}`);
          assert(JSON.stringify((await summary()).activeCommand?.name) === JSON.stringify(flipBefore?.name), 'Still placing doors after FROM');
          // Other words that start with F, R or O leave the door as it was (the prompt shows its scale and angle):
          // FRO wiped out again, RO (ROTATE) and FI (FILLET) wiped out, OS (OSNAP) wiped out, FROM undone with Ctrl+Z.
          const orient = (p) => /scale [^)]*\)|rot \d+°|vinkel \d+°/.exec(p ?? '')?.[0] ?? p;
          const placing = orient((await summary()).activeCommand?.prompt);
          for (const word of ['FRO', 'RO', 'FI', 'OS']) {
            await page.keyboard.type(word, { delay: 60 });
            for (let i = 0; i < word.length; i++) await page.keyboard.press('Backspace');
            await waitRaf(page);
            const now = (await summary()).activeCommand;
            assert(now?.name === 'PLACEBLOCK' && orient(now.prompt) === placing,
              `Typing ${word} and wiping it out changed the door: ${now?.prompt} (was ${placing})`);
            await historyAgrees(word);
          }
          // F or R alone still flip and turn at once, and the history says so.
          for (const [key, back] of [['f', 'f'], ['r', 'Shift+R']]) {
            await page.keyboard.press(key);
            await waitRaf(page);
            assert(orient((await summary()).activeCommand?.prompt) !== placing, `${key.toUpperCase()} alone must flip or turn the door`);
            await historyAgrees(key.toUpperCase());
            await page.waitForTimeout(800);
            await page.keyboard.press(back);
            await waitRaf(page);
            assert(orient((await summary()).activeCommand?.prompt) === placing, `${key.toUpperCase()} twice must bring the door back`);
            await historyAgrees(`${key.toUpperCase()} twice`);
            await page.waitForTimeout(800);
          }
          await page.keyboard.type('FROM', { delay: 60 });
          await page.keyboard.press('Enter');
          await waitRaf(page);
          await page.keyboard.press('Control+z');
          await waitRaf(page);
          await page.keyboard.type('4000,1500', { delay: 60 });
          await page.keyboard.press('Enter');
          await waitRaf(page);
          doors = (await getActiveDoc(page)).entities.filter((e) => e.type === 'insert');
          assert(doors.length === 4 && near(doors[3].position.x, 4000) && near(doors[3].position.y, 1500),
            `A point typed after an undone FROM must place the door there: ${JSON.stringify(doors[3]?.position)}`);
          assert(Math.sign(doors[3].scaleX) === Math.sign(doors[1].scaleX) && orient((await summary()).activeCommand?.prompt) === placing,
            `An undone FROM must leave the door unflipped and unturned: ${doors[3].scaleX} ${(await summary()).activeCommand?.prompt}`);
          await esc();
          await page.getByRole('button', { name: 'Close Symbol Library', exact: true }).click();
          await esc();
          for (const input of ['DIMLINEAR', '-75,-75', '1000,-75', '500,-350']) await submitCli(page, input);
          await esc();
          const jamb = (await dims()).at(-1);
          assert(jamb.assocRef2?.entityId === doors[0].id, 'Expected a link to the first jamb');
          const checkJamb = async (x) => {
            const drawing = await getActiveDoc(page);
            const door = drawing.entities.find(e => e.id === doors[0].id);
            const dimension = drawing.entities.find(e => e.id === jamb.id);
            assert(near(door.position.x, x) && near(dimension.p2.x, x) && near(dimension.p1.x, -75),
              'Jamb and door at ' + x + ': ' + JSON.stringify([door.position, dimension.p1, dimension.p2]));
          };
          const key = async k => { await page.keyboard.press(k); await waitRaf(page); };
          await clickWorld(1000 + 900 / Math.sqrt(2), 900 / Math.sqrt(2));
          for (const input of ['MOVE', '0,0', '500,0']) await submitCli(page, input);
          await checkJamb(1500);
          await esc();
          await key('Control+z');
          await checkJamb(1000);
          await key('Control+y');
          await checkJamb(1500);
          await key('Control+z');
          await key('Control+z');
          assert((await dims()).length === 2, 'Undo must restore the original dimension count');
          return 'Typed, clicked and FROM doors all have their hinge on the point, openings around them';
        });

      await recordStep('Change hinge side in Properties', 'Pick the swing arc, flip, Undo, Redo, save and reopen F2D',
        'The hinge goes to the opposite jamb in one step. All four openings stay put.', async () => {
          await esc();
          for (const x of [960, 1940]) {
            for (const input of ['DIMLINEAR', '0,-75', x + ',-75', [x / 2, -x / 2].join(',')]) await submitCli(page, input);
            await esc();
          }
          const jambs = (await dims()).slice(-2);
          const props = page.locator('[data-side-panel="props"]');
          if (!await props.isVisible()) await page.keyboard.press('Control+1');
          await props.waitFor({ state: 'visible', timeout: 5000 });
          await waitRaf(page);
          const before = await getActiveDoc(page);
          const door = before.entities.find(e => e.type === 'insert');
          const holes = doc => doc.entities.find(e => e.type === 'mline').openings;
          const original = JSON.stringify(holes(before));
          assert(holes(before).length === 4, 'Expected one opening per door');
          const check = async (stage, flipped, shift = 0) => {
            const doc = await getActiveDoc(page);
            const d = doc.entities.find(e => e.id === door.id);
            const expected = holes(before).map(o => o.insertId === door.id ? { ...o, offsetAlong: o.offsetAlong + shift } : o);
            assert(near(d.position.x, (flipped ? 1900 : 1000) + shift) && near(d.position.y, 0) &&
              !!d.dynamicValues?.flipX === flipped && JSON.stringify(holes(doc)) === (shift ? JSON.stringify(expected) : original),
              `${stage}: hinge ${JSON.stringify(d.position)}, opening ${JSON.stringify(holes(doc)?.find(o => o.insertId === d.id))}`);
            for (const [i, { id }] of jambs.entries()) {
              const dim = doc.entities.find(e => e.id === id);
              const ref = dim?.assocRef2;
              assert(ref?.entityId === door.id && ref.pointRole === 'jamb' &&
                near(ref.jambPoint.x, jambs[flipped ? 1 - i : i].assocRef2.jambPoint.x) &&
                near(dim.p1.x, 0) && near(dim.p2.x, [960, 1940][i] + shift),
                `${stage}: dimension ${id} at ${dim?.p2.x}, reference ${JSON.stringify(ref)}`);
            }
          };
          await check('Before', false);
          await clickWorld(1000 + 900 / Math.sqrt(2), 900 / Math.sqrt(2));
          const flip = props.getByLabel('Flip Hinge Side', { exact: true });
          const depth = (await summary()).undoDepth;
          await flip.click({ timeout: 5000 });
          await waitRaf(page);
          assert((await summary()).undoDepth === depth + 1, 'One hinge edit must add one undo step');
          await check('Flip', true);
          await flip.click();
          await waitRaf(page);
          await check('Flip back', false);
          await flip.click();
          await waitRaf(page);
          await check('Flip again', true);
          await esc();
          await page.keyboard.press('Control+z');
          await waitRaf(page);
          await check('Undo', false);
          await page.keyboard.press('Control+y');
          await waitRaf(page);
          await check('Redo', true);

          await page.evaluate(() => {
            Object.defineProperty(window, 'showSaveFilePicker', {
              configurable: true,
              value: async ({ suggestedName }) => (await navigator.storage.getDirectory()).getFileHandle(suggestedName, { create: true }),
            });
          });
          await page.getByTestId('cli-input').press('Control+Shift+s');
          await page.getByTestId('save-as-filename-input').fill('hinge');
          await page.getByTestId('save-as-fmt-f2d').click();
          await page.getByTestId('save-as-confirm-btn').click();
          await page.locator('.doc-tab.active[title^="hinge.f2d"]:not([title*="*"])').waitFor({ timeout: 10000 });
          const bytes = await page.evaluate(async () => {
            const file = await (await navigator.storage.getDirectory()).getFileHandle('hinge.f2d');
            return Array.from(new Uint8Array(await (await file.getFile()).arrayBuffer()));
          });
          const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByTestId('ribbon-open').click()]);
          await chooser.setFiles([{ name: 'reopened-hinge.f2d', mimeType: 'application/octet-stream', buffer: Buffer.from(bytes) }]);
          await page.locator('.doc-tab.active[title^="reopened-hinge"]').waitFor({ timeout: 10000 });
          await check('Reopen', true);
          await esc();
          await clickWorld(1900 - 900 / Math.sqrt(2), 900 / Math.sqrt(2));
          for (const input of ['MOVE', '0,0', '500,0']) await submitCli(page, input);
          await check('Move after reopen', true, 500);
          return 'Hinge 1000 → 1900 → 1000 → 1900, jambs 960/1940 through F2D reopen and 1460/2440 after MOVE';
        });

      assert(!guards.telemetry.pageErrors.length && !guards.telemetry.consoleErrors.length, 'Console/page errors');
    } finally {
      await context.close();
    }
  },
};
