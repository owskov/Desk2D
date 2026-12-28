import { waitForAutosaveRevision } from './browser.mjs';
import { assert } from './runner.mjs';

// A second document must see the exact write before the crash. This is an
// IPC barrier, not a durability claim: recovery is checked after relaunch.
export async function crashAfterHeartbeat(page, origin, instanceId, offset) {
  if (!/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(origin) || new URL(origin).origin !== origin ||
      new URL(page.url()).origin !== origin) throw new Error('Expected the local recovery page');
  const context = page.context();
  const observer = await context.newPage();
  try {
    const url = origin + '/heartbeat-check.html';
    const session = await context.newCDPSession(observer);
    await session.send('Network.setBypassServiceWorker', { bypass: true });
    await observer.route(url, (route) => route.fulfill({ contentType: 'text/html', body: '<!doctype html>' }));
    await observer.goto(url);
    const seed = { origin, instanceId, time: Date.now() + offset, key: 'free2dcad_autosave_live_v3' };
    await page.evaluate(({ origin, instanceId, time, key }) => {
      if (location.origin !== origin) throw new Error('Recovery origin changed');
      const map = JSON.parse(localStorage.getItem(key) || '{}');
      map[instanceId] = time;
      localStorage.setItem(key, JSON.stringify(map));
    }, seed);
    await observer.waitForFunction(({ origin, instanceId, time, key }) => {
      if (location.origin !== origin) throw new Error('Observer origin changed');
      return JSON.parse(localStorage.getItem(key) || '{}')[instanceId] === time;
    }, seed, { timeout: 5000 });
  } finally {
    await observer.close();
  }
  const cdp = await context.newCDPSession(page);
  const crashed = page.waitForEvent('crash', { timeout: 5000 });
  void cdp.send('Page.crash').catch(() => {}); // The target may disappear before acknowledging.
  await crashed;
}

/**
 * Shared Tier 1 storage integrity check (reused directly by `run-mutants.mjs` for M13_AUTOSAVE_CORRUPT!).
 */
export const tier1StorageChecks = {
  async checkLocalStorageAutosaveIntegrity(page, { origin, expectedCircleRadius = 33 }) {
    if (!/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(origin) || new URL(origin).origin !== origin ||
        new URL(page.url()).origin !== origin) throw new Error('Expected the local recovery page');
    const ack = await waitForAutosaveRevision(page, 1, 'localStorage', 15000);
    assert(ack.backend === 'localStorage', 'Expected localStorage backend for small drawing');
    const valid = await page.evaluate(({ origin, instanceId, radius }) => {
      if (location.origin !== origin) throw new Error('Recovery origin changed');
      const slot = localStorage.getItem('free2dcad_autosave_inst_' + instanceId);
      if (!slot) return false;
      try {
        const entities = JSON.parse(slot)?.document?.entities;
        return Array.isArray(entities) && entities.length === 1 && entities[0]?.type === 'circle' &&
          Math.abs(entities[0].radius - radius) < 1e-3;
      } catch {
        return false;
      }
    }, { origin, instanceId: ack.instanceId, radius: expectedCircleRadius });
    assert(valid, 'Autosave payload in localStorage is corrupted');
    return ack;
  },
};
