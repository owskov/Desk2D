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
    !option.closest('[aria-disabled="true"], [inert]') &&
    option.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)),
  );
  if (waitForOpen) return usable;
  return { closed: !list && !trigger, usable, options };
}

export function checkLinetypeTransition(before, after) {
  assert.ok(before.closed, 'LINETYPE list was already open');
  assert.ok(after.usable, 'LINETYPE did not open a usable list');
}

export async function openSweepLinetype(page) {
  const before = await page.evaluate(linetypeList, false);
  await submitCli(page, 'LINETYPE');
  await page.waitForFunction(linetypeList, true, { timeout: 1500 });
  const after = await page.evaluate(linetypeList, false);
  checkLinetypeTransition(before, after);
  const last = await page.evaluate(() => window.__DESK2D_TEST__.getStateSummary().lastLogs?.at(-1));
  assert.doesNotMatch(last ?? '', /unknown command/i);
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

export function checkLinetypeEdit(before, edited, restored) {
  const [first, target] = before.entities;
  assert.equal(before.entities.length, 2);
  assert.notEqual(first.id, target.id);
  assert.deepEqual(before.selection, [target.id]);
  assert.deepEqual([before.undo, before.redo], [2, 0]);
  for (const entity of before.entities) {
    assert.equal(entity.type, 'line');
    assert.equal(entity.linetype, 'BYLAYER');
  }
  assert.deepEqual(edited.entities, [first, { ...target, linetype: 'DASHED' }]);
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
  const point = await worldToPagePoint(page, 100, 150);
  await page.mouse.click(point.x, point.y);
  await page.waitForFunction(() => window.__DESK2D_TEST__.getStateSummary().selectionIds.length === 1, null, { timeout: 1500 });
  const before = await drawingState(page);
  assert.deepEqual(before.selection, [before.entities[1]?.id], 'Select the second line');
  const list = await openSweepLinetype(page);
  await page.locator('[data-testid="ribbon-linetype-list"] [data-linetype="DASHED"]').click({ timeout: 1500 });
  await page.getByTestId('ribbon-linetype-list').waitFor({ state: 'detached', timeout: 1500 });
  await page.waitForFunction((depth) => window.__DESK2D_TEST__.getStateSummary().undoDepth === depth + 1, before.undo, { timeout: 1500 });
  const edited = await drawingState(page);
  await page.keyboard.press('Control+z');
  await page.waitForFunction((depth) => window.__DESK2D_TEST__.getStateSummary().undoDepth === depth, before.undo, { timeout: 1500 });
  const restored = await drawingState(page);
  checkLinetypeEdit(before, edited, restored);
  return { list, types: edited.entities.map(e => e.linetype), undo: [before.undo, edited.undo, restored.undo], redo: restored.redo };
}
