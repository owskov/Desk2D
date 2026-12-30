import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

/**
 * Every film a user can click in Academy Mode and in F1 Help opens the right, public YouTube video.
 *
 * The app only knows desk2d.com/v/<slug>. This section clicks each poster and each "Watch on YouTube" button with
 * the mouse, takes the address the app hands to the browser, and resolves it with the repository's own Cloudflare
 * function (website/functions/v/[slug].js with its targets.js). Nothing is fetched from desk2d.com/v/ or YouTube: any
 * request to either is blocked and fails the section. The video id must then be the one in youtube.json, public on
 * the Desk2D channel in the saved list (website/content/youtube-verified.json, `check:videos -- --import`), as long
 * as the duration on the card, and for Academy its YouTube title must name the command. A slug the function does
 * not know falls back to the channel, whose home page plays another film: that is what a user saw under
 * "How to Use LINE" while desk2d.com lagged the app.
 */
const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const readJson = (rel) => JSON.parse(fs.readFileSync(path.join(REPO, rel), 'utf8'));

/** Ribbon tab and button for each command film; OSNAP is started with its status-bar button. */
const RIBBON = {
  LINE: ['Home', /^Line$/], PLINE: ['Home', /^Pline$/], CIRCLE: ['Home', /^Circle$/], RECTANG: ['Home', /^Rect$/],
  ELLIPSE: ['Home', /^Ellipse$/], POINT: ['Home', /^Point$/], HATCH: ['Home', /^Hatch$/],
  MOVE: ['Home', /^Move$/], COPY: ['Home', /^Copy$/], MIRROR: ['Home', /^Mirror$/], SCALE: ['Home', /^Scale$/],
  EXTEND: ['Home', /^Extend$/], OFFSET: ['Home', /^Offset$/], FILLET: ['Home', /^Fillet$/], CHAMFER: ['Home', /^Chamfer$/],
  ARRAY: ['Home', /^Array$/], JOIN: ['Home', /^Join$/], EXPLODE: ['Home', /^Explode$/], DIVIDE: ['Home', /^Divide$/],
  ALIGN: ['Home', /^Align$/], GROUP: ['Home', /^Group$/], TEXT: ['Home', /^Text$/], LEADER: ['Home', /^Leader$/],
  FIND: ['Home', /^Find$/], DIMLINEAR: ['Home', /^Dim$/], DIST: ['Home', /^Dist$/], QSELECT: ['Home', /^QSelect$/],
  BLOCK: ['Insert', /^Create Block$/], INSERT: ['Insert', /^Insert Block$/], PDFATTACH: ['Insert', /^PDF Attach$/], STDPART: ['Insert', /^Parts & Steel$/],
  GEAR: ['Insert', /^Spur Gear$/], XLINE: ['Home', /^XLine$/, 'ribbon-draw-more'], RAY: ['Home', /^Ray$/, 'ribbon-draw-more'], DONUT: ['Home', /^Donut$/, 'ribbon-draw-more'],
  REVCLOUD: ['Annotate', /^RevCloud$/], SMARTDIM: ['Annotate', /^Smart Dimension$/], DIMALIGNED: ['Annotate', /^Aligned$/],
  DIMANGULAR: ['Annotate', /^Angular$/], CENTERMARK: ['Annotate', /^CtrMark$/], CENTERLINE: ['Annotate', /^CtrLine$/],
  VIEW: ['View', /^Named Views$/], UCS: ['View', /^2D UCS$/], HIDEOBJECTS: ['View', /^Hide Obj$/],
  COUNT: ['Tools', /^Count$/], AUDIT: ['Tools', /^Audit & Fix$/],
  LASSO: ['Power Edit', /^Lasso$/], FENCE: ['Power Edit', /^Fence$/], BURST: ['Power Edit', /^Burst Block$/],
  DWGOUT: ['Output', /^Export DWG$/], DXFOUT: ['Output', /^Export DXF$/], LAYOUT: ['Output', /^Sheets$/],
};

function secondsOf(duration) {
  return String(duration).split(':').map(Number).reduce((total, p) => total * 60 + p, 0);
}

/** slug → academyCommand from the Help catalog source (the test lab runs plain Node, not TypeScript). */
function academyCommands() {
  const src = fs.readFileSync(path.join(REPO, 'src/libs/core/helpVideoCatalog.ts'), 'utf8');
  const out = new Map();
  for (const block of src.split('commandFilm({').slice(1)) {
    const slug = /slug: '([a-z0-9-]+)'/.exec(block)?.[1];
    const cmd = /academy(?:Command|Button): '([A-Z0-9]+)'/.exec(block.split('}),')[0])?.[1];
    if (slug && cmd) out.set(slug, cmd);
  }
  return out;
}

/** Slugs of the films helpVideoCatalog.ts only includes in builds with AI-agent (MCP) support. */
function mcpOnlyFilms() {
  const src = fs.readFileSync(path.join(REPO, 'src/libs/core/helpVideoCatalog.ts'), 'utf8');
  const start = src.indexOf('__DESK2D_ENABLE_MCP__');
  const gated = start >= 0 ? src.slice(start, src.indexOf(': [])', start)) : '';
  return [...gated.matchAll(/slug: '([a-z0-9-]+)'/g)].map((m) => m[1]);
}

export default {
  id: 'help_video_links',
  title: 'Academy and F1 Help films open their own public YouTube video (poster and Watch clicks, /v/ redirect)',
  commands: ['ACADEMY', 'HELP'],
  async run(ctx) {
    const { assert, clickRibbonTab, clickRibbonTool, waitRaf } = ctx;
    const verifiedFile = path.join(REPO, 'website/content/youtube-verified.json');
    assert(fs.existsSync(verifiedFile), 'website/content/youtube-verified.json is missing: run `npm --prefix website run check:videos -- --import <videos.list file>`');
    const verified = readJson('website/content/youtube-verified.json').videos;
    const youtube = readJson('website/content/youtube.json');
    const channelId = /\/channel\/([A-Za-z0-9_-]{24})/.exec(youtube.channel.url)[1];
    const bySlug = new Map(youtube.videos.filter((v) => v.status === 'live')
      .map((v) => [String(v.slug || v.id).replace(/^minute-/, '').replace(/-3min$/, ''), v]));
    const { onRequest } = await import(pathToFileURL(path.join(REPO, 'website/functions/v/[slug].js')).href);
    const films = academyCommands();
    const places = readJson('src/libs/core/helpPlaces.json').places;
    assert(films.size >= 20, `Expected the one-command films in helpVideoCatalog.ts, found ${films.size}`);

    /** The video a /v/ URL really leads to, checked against youtube.json and youtube-verified.json. */
    const checkLanding = (slug, landed, { cmd, duration }) => {
      const id = /^https:\/\/www\.youtube\.com\/watch\?v=([A-Za-z0-9_-]{11})$/.exec(landed)?.[1];
      assert(id, `/v/${slug} landed on ${landed}, not on a video (the channel fallback shows another film)`);
      const site = bySlug.get(slug);
      assert(site && site.youtubeId === id, `/v/${slug} opened ${id}, youtube.json says ${site?.youtubeId}`);
      const yt = verified[id];
      assert(yt, `/v/${slug} → ${id} has not been checked on YouTube (youtube-verified.json)`);
      assert(yt.public === true, `/v/${slug} → ${id} is private, unlisted or deleted on YouTube`);
      assert(yt.channelId === channelId, `/v/${slug} → ${id} is on another channel`);
      assert(Math.abs(yt.seconds - secondsOf(duration)) <= 1, `/v/${slug} → ${id} is ${yt.seconds} s, the card says ${duration}`);
      if (cmd) assert(new RegExp(`\\b${cmd}\\b`).test(yt.title || ''), `/v/${slug} → "${yt.title}" is not the ${cmd} film`);
      return id;
    };

    await ctx.withAcademyPage({ viewport: { width: 1280, height: 800 }, enablePreview: true }, async ({ page, context, guards, network }) => {
      // No network for films: the address is resolved below with the repository's own function, never fetched.
      const blocked = [];
      await context.route(/^https:\/\/((www\.)?youtube\.com\/|desk2d\.com\/v\/)/, async (route) => {
        blocked.push(route.request().url());
        await route.abort();
      });
      /** Where /v/<slug> sends the browser, following the function's own redirects (none today) up to YouTube. */
      const resolve = async (url) => {
        let at = url;
        for (let hop = 0; hop < 5 && /^https:\/\/desk2d\.com\/v\//.test(at); hop++) {
          const u = new URL(at);
          const res = await onRequest({ request: new Request(u.href), params: { slug: u.pathname.split('/')[2] || '' } });
          assert(res.status === 301 || res.status === 302, `${at} answered ${res.status}, not a redirect`);
          at = new URL(res.headers.get('location'), u).href;
        }
        return at;
      };
      /**
       * Clicks `target` with the mouse and returns the address the app hands to the browser (window.open for the
       * Academy poster, the link of a Watch button) and the YouTube URL it resolves to.
       */
      const followClick = async (target) => {
        await page.evaluate(() => {
          window.__filmOpened = [];
          // Answer like a browser that allows the film window: null would mean "blocked", and the app then
          // opens a plain tab as its fallback (a second call).
          window.open = (url) => { window.__filmOpened.push(String(url)); return { opener: null, closed: false, focus() {} }; };
          if (!window.__filmLinkTrap) {
            window.__filmLinkTrap = true;
            document.addEventListener('click', (ev) => {
              const a = ev.target instanceof Element ? ev.target.closest('a[target="_blank"]') : null;
              if (a) { ev.preventDefault(); window.__filmOpened.push(a.href); }
            }, true);
          }
        });
        await target.click();
        await page.waitForFunction(() => window.__filmOpened.length === 1, null, { timeout: 3000 });
        const asked = await page.evaluate(() => window.__filmOpened[0]);
        return { asked, landed: await resolve(asked) };
      };
      await network.start();
      await ctx.startBlankViaRibbon(page);
      await ctx.recordStep('Film links', 'Settings > Preview > Academy Mode', 'Turn Academy on', async () => {
        await page.locator('[data-testid="ribbon-settings"]').click();
        const toggle = page.locator('[data-testid="settings-academy-mode-toggle"]');
        await toggle.waitFor({ state: 'visible', timeout: 4000 });
        if (!(await toggle.isChecked())) await toggle.check();
        await page.locator('.modal-footer .btn-primary').click();
        await page.waitForFunction(() => !document.querySelector('.modal-card'), null, { timeout: 3000 });
        return 'Academy Mode on';
      });

      await ctx.recordStep('Film links', 'Ribbon > command > Academy poster', `All ${films.size} command films`, async () => {
        const panel = page.locator('[data-testid="academy-panel"]');
        assert(films.get('cmd-line') === 'LINE', 'LINE must exercise the offline transition');
        const checked = [];
        for (const [slug, cmd] of films) {
          const via = RIBBON[cmd];
          if (via) {
            await clickRibbonTab(page, via[0]);
            if (via[2]) {
              await page.getByTestId(via[2]).click();
              await waitRaf(page);
              await page.locator(`[data-testid="${via[2]}-panel"] .cad-tool-btn`, { hasText: via[1] }).first().click();
            } else {
              await clickRibbonTool(page, via[1]);
            }
          } else if (cmd === 'WORKINGDRAWING') {
            await clickRibbonTab(page, 'Annotate');
            await clickRibbonTool(page, /^Working Drawing$/);
          } else if (cmd === 'OSNAP') {
            await page.locator('.st-btn').filter({ hasText: /^OSNAP$/ }).click(); // status bar, as F3
          } else {
            // Exercise the same Ribbon route Help displays, including tools inside a flyout.
            const place = places.find(p => p.cmd === cmd && p.at === 'ribbon' && p.mode !== 'core');
            assert(place, `No Ribbon route for ${cmd}`);
            await page.locator(`[data-ribbon-tab="${place.tab}"]`).click();
            // Some groups (e.g. Wiring) collapse into a flyout on narrow screens.
            if (place.slideId) await page.getByTestId(place.slideId).click();
            else if (place.narrowSlideId && await page.getByTestId(place.narrowSlideId).isVisible()) {
              await page.getByTestId(place.narrowSlideId).click();
            }
            const button = page.locator(`.cad-ribbon-strip [data-ribbon-cmd="${cmd}"]:visible`).first();
            if (cmd === 'PDFIMPORT') {
              const [picker] = await Promise.all([page.waitForEvent('filechooser'), button.click()]);
              await picker.setFiles([]);
            } else {
              await button.click();
            }
          }
          await waitRaf(page);
          const how = via ? `Ribbon ${via[0]} › ${via[1].source}` : cmd === 'OSNAP' ? 'status bar OSNAP' : `Ribbon ${cmd}`;
          const opened = await panel.waitFor({ state: 'visible', timeout: 4000 }).then(() => true, () => false);
          assert(opened, `${cmd} (${how}) showed no Academy film; typing ${cmd} shows ${slug}`);
          const shown = await panel.getAttribute('data-academy-slug');
          assert(shown === slug, `${cmd} (${how}) showed "${shown}", expected ${slug}`);
          const title = await page.getByTestId('academy-film-title').innerText();
          assert(title.toUpperCase().replace(/\s/g, '').includes(cmd) || (cmd === 'OSNAP' && /Object Snap/i.test(title)),
            `${cmd}: panel title "${title}" does not name the command`);
          // Commands that open a modal with a backdrop (GEAR, STDPART, BLOCK, FIND, VIEW, COUNT, AUDIT, QSELECT, export)
          // cover the docked Academy column while open; close the modal with its button first so the poster is clickable.
          const modalBackdrop = page.locator('.modal-backdrop').first();
          if (await modalBackdrop.isVisible().catch(() => false)) {
            // Studio dialogs have a maximize button before the close button.
            const closeBtn = modalBackdrop.locator('.modal-header button[aria-label]').last();
            if (await closeBtn.isVisible().catch(() => false)) await closeBtn.click();
            await waitRaf(page);
          }
          if (cmd === 'LINE') await network.checkLine();
          const { asked, landed } = await followClick(page.getByTestId('academy-play'));
          assert(asked === `https://desk2d.com/v/${slug}`, `${cmd}: the poster opened ${asked}, expected https://desk2d.com/v/${slug}`);
          const id = checkLanding(slug, landed, { cmd, duration: bySlug.get(slug).duration });
          checked.push(`${cmd}→${id}`);
          // Esc inside the Academy panel closes it and turns Academy Mode off, and an Esc with nothing left to cancel
          // folds it. So close any remaining dialog with its button, and cancel a running command with one Esc from
          // the command line (clicked with the mouse).
          const close = page.locator('.modal-header button[aria-label]').first();
          if (await close.isVisible().catch(() => false)) await close.click();
          await waitRaf(page);
          if (!/^Command \(/.test((await page.locator('.cli-prompt').innerText().catch(() => '')).trim())) {
            await page.getByTestId('cli-input').click();
            await page.keyboard.press('Escape');
            await waitRaf(page);
          }
        }
        return checked.join(', ');
      });

      await ctx.recordStep('Film links', 'Ribbon > Copy, then Output > Export DXF; F3', 'A button never leaves the previous film', async () => {
        const panel = page.locator('[data-testid="academy-panel"]');
        await clickRibbonTab(page, 'Home');
        await clickRibbonTool(page, /^Copy$/);
        await page.keyboard.press('Escape'); // cancels COPY; the panel stays open with the COPY film
        await waitRaf(page);
        assert((await panel.getAttribute('data-academy-slug')) === 'cmd-copy', 'COPY did not show its film');
        await clickRibbonTab(page, 'Output');
        await clickRibbonTool(page, /^Export DXF$/);
        await waitRaf(page);
        const afterExport = await panel.getAttribute('data-academy-slug').catch(() => null);
        assert(afterExport === 'cmd-dxfout', `Export DXF after COPY left "${afterExport}" in the Academy panel`);
        const close = page.locator('.modal-header button[aria-label]').first();
        if (await close.isVisible().catch(() => false)) await close.click();
        // A dialog button must replace the export guide with its own guide.
        await clickRibbonTab(page, 'Annotate');
        await clickRibbonTool(page, /^MText$/);
        await waitRaf(page);
        const afterMtext = await panel.getAttribute('data-academy-slug').catch(() => null);
        assert(afterMtext === 'cmd-mtext', `MText (Ribbon Annotate) left "${afterMtext}" in the Academy panel`);
        await page.keyboard.press('Escape');
        if (await close.isVisible().catch(() => false)) await close.click();
        await page.keyboard.press('F3');
        await waitRaf(page);
        const afterF3 = await panel.getAttribute('data-academy-slug').catch(() => null);
        await page.keyboard.press('F3'); // object snaps back as they were
        assert(afterF3 === 'cmd-osnap', `F3 left "${afterF3}" in the Academy panel, expected cmd-osnap`);
        return 'Export DXF, MText and F3 each replaced the previous film with their own guide';
      });

      await ctx.recordStep('Film links', 'Ribbon > Help > Videos > Watch on YouTube', 'Every F1 Help film', async () => {
        await page.locator('[data-testid="ribbon-help"]').click();
        await page.locator('.help-tabs button').filter({ hasText: 'Videos (' }).click();
        const cards = page.locator('.help-video-card');
        await cards.first().waitFor({ state: 'visible', timeout: 4000 });
        const count = await cards.count();
        const listed = new Set((await page.locator('.help-video-watch-btn').evaluateAll((els) => els.map((a) => a.getAttribute('href'))))
          .map((href) => String(href).split('/').pop()));
        // Builds without AI-agent (MCP) support drop the AI films, all of them together (helpVideoCatalog.ts).
        const mcpOnly = mcpOnlyFilms();
        const dropped = mcpOnly.every((slug) => !listed.has(slug)) ? new Set(mcpOnly) : new Set();
        const missing = [...bySlug.keys()].filter((slug) => !listed.has(slug) && !dropped.has(slug));
        assert(count === bySlug.size - dropped.size && missing.length === 0,
          `F1 Help (Preview on) lists ${count} films, youtube.json has ${bySlug.size} live${dropped.size ? ` (${dropped.size} AI films dropped without MCP)` : ''}; not listed: ${missing.join(', ')}`);
        const bad = [];
        for (let i = 0; i < count; i++) {
          const card = cards.nth(i);
          const watch = card.locator('.help-video-watch-btn');
          const href = await watch.getAttribute('href');
          const slug = /^https:\/\/desk2d\.com\/v\/([a-z0-9-]+)$/.exec(href || '')?.[1];
          assert(slug, `Card ${i + 1} links to ${href}`);
          await watch.scrollIntoViewIfNeeded();
          const { landed } = await followClick(watch);
          const duration = await card.locator('.help-video-duration').innerText();
          try {
            checkLanding(slug, landed, { duration });
          } catch (err) {
            bad.push(err.message);
          }
        }
        assert(bad.length === 0, `${bad.length} F1 Help film(s) open the wrong video:\n  ${bad.join('\n  ')}`);
        await page.keyboard.press('Escape');
        return `${count} Watch buttons clicked; each lands on its own public video with the card's length`;
      });

      assert(blocked.length === 0, `The app fetched film pages itself: ${blocked.slice(0, 3).join(', ')}`);
      assert(guards.telemetry.pageErrors.length === 0 && guards.telemetry.consoleErrors.length === 0,
        `Console/page errors: ${[...guards.telemetry.pageErrors, ...guards.telemetry.consoleErrors].join(' | ')}`);
    });
    return { ok: true };
  },
};
