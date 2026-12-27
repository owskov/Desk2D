import assert from 'node:assert/strict';
import { startBlankDrawing, submitCli, worldToPagePoint } from '../harness/browser.mjs';

// The picker is a ribbon list, not a document change, modal or tool panel.
// Run in the page so readiness and hit testing are sampled in the same frame.
function linetypeList(waitForOpen) {
  const list = document.querySelector('[data-testid="ribbon-linetype-list"]');
  const trigger = document.querySelector('[data-testid="ribbon-linetype"][aria-expanded="true"]');
  const option = list?.querySelector('[role="option"][data-linetype="DASHED"]');
  const box = option?.getBoundingClientRect();
  const options = list?.querySelectorAll('[role="option"]').length ?? 0;
  const usable = Boolean(
    list?.id && list.getAttribute('role') === 'listbox' && trigger?.getAttribute('aria-controls') === list.id &&
    options >= 10 && box?.width && box.height && option.checkVisibility({ opacityProperty: true, visibilityProperty: true }) &&
    !option.closest(':disabled, [aria-disabled="true"], [inert]') &&
    option.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)),
  );
  if (waitForOpen) return usable;
  return { closed: !list && !trigger, usable, options };
}

export function checkLinetypeTransition(before, after) {
  assert.ok(before.closed, 'LINETYPE list was already open');
  assert.ok(after.usable, 'LINETYPE did not open a usable list');
}

// lastLogs is a sliding window. Keep earlier commands out of the check, but
// don't let a later status message hide an error from this submission.
function checkLinetypeLogs(before, after) {
  let retained = Math.min(before.length, after.length);
  while (retained && !before.slice(-retained).every((line, i) => line === after[i])) retained--;
  // getStateSummary exposes only the last ten strings, without event IDs.
  // An identical full window can hide a whole new cycle. Fail closed for
  // this command, without blaming it for an unrelated old diagnostic.
  if (retained === 10 && before.length === after.length) {
    for (const line of after) {
      assert.doesNotMatch(line, /unknown command\s*:?\s*["']?LINETYPE(?=["'\s.]|$)/i);
    }
  }
  for (const line of after.slice(retained)) assert.doesNotMatch(line, /unknown command/i);
}

export async function openSweepLinetype(page) {
  const before = await page.evaluate(linetypeList, false);
  const logs = () => page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().lastLogs);
  const previous = await logs();
  await submitCli(page, 'LINETYPE');
  const submitted = await logs();
  checkLinetypeLogs(previous, submitted);
  await page.waitForFunction(linetypeList, true, { timeout: 1500 });
  const after = await page.evaluate(linetypeList, false);
  checkLinetypeTransition(before, after);
  const finalLogs = await logs();
  checkLinetypeLogs(submitted, finalLogs);
  assert.doesNotMatch(finalLogs.at(-1) ?? '', /unknown command/i);
  return after;
}

function drawingState(page) {
  return page.evaluate(() => {
    const hooks = window.__DESK2D_TEST__;
    const s = hooks.getStateSummary();
    const doc = JSON.parse(hooks.serializeActiveProject()).document;
    return {
      entities: doc.entities, current: doc.settings.currentLinetype,
      selection: s.selectionIds, undo: s.undoDepth, redo: s.redoDepth,
    };
  });
}

function targetLineId(state) {
  assert.equal(state.entities.length, 2);
  const ids = new Set();
  for (const y of [100, 150]) {
    const line = state.entities.find(e => e.type === 'line' && e.p1.y === y);
    assert.ok(line, 'Expected a line at y=' + y);
    assert.deepEqual(line.p1, { x: 0, y }, 'Unexpected start point at y=' + y);
    assert.deepEqual(line.p2, { x: 200, y }, 'Unexpected end point at y=' + y);
    assert.equal(line.linetype, 'BYLAYER');
    assert.ok(typeof line.id === 'string' && line.id.trim() && !ids.has(line.id), 'Expected two distinct line ids');
    ids.add(line.id);
  }
  return state.entities.find(e => e.p1.y === 150).id;
}

export function checkLinetypeEdit(before, edited, restored) {
  const targetId = targetLineId(before);
  assert.deepEqual(before.selection, [targetId]);
  assert.equal(before.current, 'CONTINUOUS');
  assert.deepEqual([before.undo, before.redo], [2, 0]);
  assert.deepEqual(edited.entities, before.entities.map(e => e.id === targetId ? { ...e, linetype: 'DASHED' } : e));
  assert.equal(edited.current, before.current);
  assert.deepEqual([edited.undo, edited.redo], [before.undo + 1, 0]);
  assert.deepEqual(restored.entities, before.entities);
  assert.equal(restored.current, before.current);
  assert.deepEqual([restored.undo, restored.redo], [before.undo, 1]);
}

export async function checkSelectedLinetype(page) {
  await startBlankDrawing(page);
  for (const word of ['LINE', '0,100', '200,100', '', 'LINE', '0,150', '200,150', '', 'ZOOM', 'E']) {
    await submitCli(page, word);
  }
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  const drawn = await drawingState(page);
  const targetId = targetLineId(drawn);
  assert.deepEqual(drawn.selection, [], 'The line must not be selected before the click');
  assert.deepEqual([drawn.undo, drawn.redo], [2, 0]);

  // BYLAYER is normally omitted in saved settings. Set an explicit value
  // after drawing so an absent setting cannot pass by comparing undefined.
  if (drawn.current === undefined) {
    await openSweepLinetype(page);
    const active = await page.evaluate(() => document.querySelector(
      '[data-testid="ribbon-linetype-list"] [aria-selected="true"]',
    )?.getAttribute('data-linetype'));
    assert.equal(active, 'BYLAYER', 'Expected the default linetype for new lines');
    await page.locator('[data-testid="ribbon-linetype-list"] [data-linetype="CONTINUOUS"]').click({ timeout: 1500 });
    await page.getByTestId('ribbon-linetype-list').waitFor({ state: 'detached', timeout: 1500 });
  }
  const point = await worldToPagePoint(page, 100, 150);
  const baseline = await drawingState(page);
  assert.deepEqual(baseline, { ...drawn, current: 'CONTINUOUS' }, 'Expected explicit current linetype before selection');
  await page.mouse.click(point.x, point.y);
  await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().selectionIds.length === 1, null, { timeout: 1500 });
  const before = await drawingState(page);
  assert.deepEqual(before, { ...baseline, selection: [targetId] }, 'Click must only select the line at y=150');
  const list = await openSweepLinetype(page);
  assert.deepEqual(await drawingState(page), before, 'Opening the list must not edit the drawing or selection');
  await page.locator('[data-testid="ribbon-linetype-list"] [data-linetype="DASHED"]').click({ timeout: 1500 });
  await page.getByTestId('ribbon-linetype-list').waitFor({ state: 'detached', timeout: 1500 });
  await page.waitForFunction((depth) => window.__DESK2D_TEST__.getStateSummary().undoDepth === depth + 1, before.undo, { timeout: 1500 });
  const edited = await drawingState(page);
  await page.keyboard.press('Control+z');
  await page.waitForFunction((depth) => window.__DESK2D_TEST__.getStateSummary().undoDepth === depth, before.undo, { timeout: 1500 });
  const restored = await drawingState(page);
  checkLinetypeEdit(before, edited, restored);
  return {
    list, current: baseline.current, targetId, types: edited.entities.map(e => e.linetype),
    undo: [before.undo, edited.undo, restored.undo], redo: restored.redo,
  };
}
