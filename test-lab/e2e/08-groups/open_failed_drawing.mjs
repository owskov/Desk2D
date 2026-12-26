// gns-importfejl-01 (finde-fejl K1): an empty, cut-off or misnamed DWG/DXF used to give only an anonymous "Send an
// error report?" banner, and several failed files one shared banner. Each file that does not open now has its own line
// on the file card with its name and a reason, and a DXF saved with a .dwg name (or as UTF-16), or a Desk2D drawing
// saved as UTF-16, opens. Opened from the Ribbon dialog, several at once, and dropped on the window. Synthetic files and
// the public DWG corpus only; nothing touches the Windows mouse, keyboard or clipboard.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { selectLanguage } from '../select-language.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const DWG = fs.readFileSync(path.join(here, '../../corpus/public/dwg/r2000-ac1015-example.dwg'));
const DXF = ['  0', 'SECTION', '  2', 'ENTITIES',
  '  0', 'LINE', '  8', '0', ' 10', '0', ' 20', '0', ' 11', '100', ' 21', '0',
  '  0', 'CIRCLE', '  8', '0', ' 10', '50', ' 20', '40', ' 40', '20',
  '  0', 'ENDSEC', '  0', 'EOF', ''].join('\r\n');
const CUT_DXF = DXF.slice(0, DXF.indexOf('CIRCLE'));
const utf16le = (text) => Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, 'utf16le')]);
const file = (name, data, mimeType = 'application/octet-stream') => ({ name, mimeType, buffer: Buffer.isBuffer(data) ? data : Buffer.from(data) });

// Name, contents, expected reason and technical detail on the card (English).
const UNREADABLE = 'The file is not a readable drawing. Save it again as DWG or DXF in the program that created it.';
const FAILING = [
  ['tom.dwg', Buffer.alloc(0), 'The file is empty.', 'DWG · Empty file'],
  ['afkortet.dwg', DWG.subarray(0, 1500), UNREADABLE, 'DWG · Damaged or incomplete file'],
  ['noter.dwg', 'bracket 120 x 60', UNREADABLE, 'DWG · Invalid file structure'],
  ['tom.dxf', Buffer.alloc(0), 'The file is empty.', 'DXF · Empty file'],
  ['afkortet.dxf', CUT_DXF, 'The file may be incomplete.', 'DXF · Damaged or incomplete file'],
];

export default {
  id: 'open_failed_drawing',
  title: 'A DWG or DXF that does not open is named with a reason; DXF named .dwg and UTF-16 drawings open',
  commands: ['OPEN'],
  async run(ctx) {
    const { assert, recordStep, waitRaf } = ctx;
    const { page, context, guards } = await ctx.openWorkflowPage({ viewport: { width: 1280, height: 800 } });
    try {
      const pick = async (button, files) => {
        const [chooser] = await Promise.all([page.waitForEvent('filechooser', { timeout: 5000 }), button.click()]);
        await chooser.setFiles(files);
      };
      const drop = async (files) => {
        await page.evaluate(() => {
          const input = document.createElement('input');
          input.type = 'file';
          input.multiple = true;
          input.id = 'drop-source';
          input.hidden = true;
          document.body.append(input);
        });
        await page.locator('#drop-source').setInputFiles(files);
        await page.evaluate(() => {
          const source = document.querySelector('#drop-source');
          const dataTransfer = new DataTransfer();
          for (const f of source.files) dataTransfer.items.add(f);
          source.remove();
          document.querySelector('.cad-app').dispatchEvent(new DragEvent('drop', { dataTransfer, bubbles: true, cancelable: true }));
        });
      };
      const notice = page.getByTestId('file-open-notice');
      const banner = page.getByTestId('error-report-banner');
      const cardText = async () => (await notice.getByRole('alert').innerText()).replace(/\s+/g, ' ');
      const tab = (name) => page.locator('.doc-tab', { hasText: name }).first();
      const entitiesOf = async (name) => {
        await tab(name).waitFor({ timeout: 10000 });
        return (await ctx.getActiveDoc(page)).entities.length;
      };
      const history = async () => {
        await page.getByTestId('cli-history-toggle').click();
        const text = (await page.getByTestId('cli-history-expanded').innerText()).replace(/\s+/g, ' ');
        await page.getByTestId('cli-history-toggle').click();
        return text;
      };

      await recordStep('Open five damaged drawings and a DXF named .dwg together', 'Ribbon > Open (6 files)',
        'Each failure is named with its reason; the DXF opens', async () => {
          await pick(page.getByTestId('ribbon-open'), [
            ...FAILING.map(([name, data]) => file(name, data)), file('Bracket-dxf.dwg', DXF),
          ]);
          await notice.getByRole('alert').filter({ hasText: 'afkortet.dxf' }).waitFor({ timeout: 10000 });
          const count = await entitiesOf('Bracket-dxf.dwg');
          assert(count === 2, `A DXF with a .dwg name must open as DXF with its 2 objects (got ${count})`);
          await waitRaf(page);
          assert(await page.locator('.drawing-open-notice').count() === 1, 'All failed files must share one card');
          const shown = await cardText();
          assert(shown.startsWith('Could not open 5 files'), `The card must count the five files: ${shown}`);
          await notice.getByTestId('file-open-show-all').click();
          const text = await cardText();
          for (const [name, , reason, detail] of FAILING) {
            assert(text.includes(`${name} — ${reason}${reason === UNREADABLE ? '' : ' Try again with a complete copy of the original.'} (${detail})`),
              `${name} needs its own line with "${reason}" and (${detail}): ${text}`);
          }
          assert(!/LibreDWG|signature|SECTION|bracket/.test(text), `No parser text from the file on the card: ${text}`);
          assert(!await banner.isVisible(), 'The anonymous "Send an error report?" banner must not be the message');
          const actions = (await notice.locator('.sw-update-banner__actions button').allInnerTexts()).map(s => s.trim());
          assert(JSON.stringify(actions) === JSON.stringify(['Open another file…', 'Report this problem…', 'Close']),
            `The card still offers the error report, next to the other actions: ${actions.join(' · ')}`);
          const log = await history();
          assert(log.includes('Opened "Bracket-dxf.dwg"') && log.includes('DXF detected inside .dwg'),
            `The command history must say the .dwg was read as DXF: ${log.slice(-500)}`);
          for (const [name, , , detail] of FAILING)
            assert(log.includes(`Could not open "${name}" — ${detail}`), `History line for ${name}: ${log.slice(-900)}`);
          return `Card: 5 lines with name + reason; Bracket-dxf.dwg opened with ${count} objects; no error banner`;
        });

      await recordStep('Open drawings saved as UTF-16', 'Ribbon > Open (Bracket-unicode.f2d, Gusset-unicode.dxf)', 'Both open', async () => {
        await notice.getByRole('button', { name: 'Close', exact: true }).click();
        await notice.waitFor({ state: 'detached', timeout: 3000 });
        const f2d = await page.evaluate(() => window.__DESK2D_TEST__.serializeActiveProject());
        assert(f2d && f2d.includes('"entities"'), 'The Bracket drawing must serialize as .f2d');
        await pick(page.getByTestId('ribbon-open'), [
          file('Bracket-unicode.f2d', utf16le(f2d), 'application/json'), file('Gusset-unicode.dxf', utf16le(DXF), 'application/dxf'),
        ]);
        const f2dCount = await entitiesOf('Bracket-unicode.f2d');
        const dxfCount = await entitiesOf('Gusset-unicode.dxf');
        assert(f2dCount === 2, `A UTF-16 .f2d must open with its 2 objects (got ${f2dCount})`);
        assert(dxfCount === 2, `A UTF-16 .dxf must open with its 2 objects (got ${dxfCount})`);
        assert(!await notice.isVisible() && !await banner.isVisible(), 'No failure may be reported for the UTF-16 files');
        return `Bracket-unicode.f2d ${f2dCount} objects, Gusset-unicode.dxf ${dxfCount} objects`;
      });

      await recordStep('Drop two damaged DWG files on the window', 'Drag & drop (tom.dwg, afkortet.dwg)', 'Both named on the card', async () => {
        // The empty file is dropped last, so it is the latest failure.
        await drop([file(FAILING[1][0], FAILING[1][1]), file(FAILING[0][0], FAILING[0][1])]);
        await notice.getByRole('alert').filter({ hasText: 'tom.dwg' }).waitFor({ timeout: 10000 });
        const text = await cardText();
        assert(text.startsWith('Could not open 2 files') && text.includes('tom.dwg — The file is empty.') &&
          text.includes('afkortet.dwg — ' + UNREADABLE), `Dropped files need the same lines as opened ones: ${text}`);
        assert(!await banner.isVisible(), 'No anonymous error banner after a drop');
        return text.slice(0, 160);
      });

      // User Test R1 bug 2: the report takes one file. An empty file shows nothing, so it offers the cut-off one.
      await recordStep('Report the two dropped files', 'Card > Report this problem…', 'The report offers the file with contents', async () => {
        await notice.getByRole('button', { name: 'Report this problem…' }).click();
        const row = page.locator('.feedback-failed-open-row');
        await row.waitFor({ timeout: 5000 });
        const offered = (await row.innerText()).replace(/\s+/g, ' ');
        assert(offered.includes('afkortet.dwg') && !offered.includes('tom.dwg'), `The report must offer afkortet.dwg, not the empty tom.dwg: ${offered}`);
        await page.keyboard.press('Escape');
        await notice.waitFor({ timeout: 5000 });
        return offered.slice(0, 100);
      });

      // User Test R1 bug 1: a new open that replaces the card says why, and the note goes when that card is closed.
      await recordStep('Open another damaged file while the card is shown', 'Ribbon > Open (noter.dwg), then Close', 'The note says why and goes with the card', async () => {
        await pick(page.getByTestId('ribbon-open'), [file(FAILING[2][0], FAILING[2][1])]);
        await notice.getByRole('alert').filter({ hasText: 'noter.dwg' }).waitFor({ timeout: 10000 });
        const note = page.getByTestId('file-notice');
        const said = (await note.innerText()).replace(/\s+/g, ' ');
        assert(said.includes('You opened more files, so the notice about 2 files that did not open was closed.'),
          `The note must say why the earlier card closed: ${said}`);
        await notice.getByTestId('file-open-notice-dismiss').click();
        await notice.waitFor({ state: 'detached', timeout: 3000 });
        await note.waitFor({ state: 'detached', timeout: 3000 });
        return said;
      });

      await recordStep('Open an empty DWG in Danish and report it', 'Status bar > DA; Ribbon > Åbn; Card > Rapportér problemet…',
        'Danish reason; the report offers the file', async () => {
          await selectLanguage(page, 'da');
          await pick(page.getByTestId('ribbon-open'), [file('tom.dwg', Buffer.alloc(0))]);
          await notice.waitFor({ timeout: 10000 });
          const text = await cardText();
          assert(text.startsWith('Kunne ikke åbne “tom.dwg”') && text.includes('Filen er tom.') && text.includes('(DWG · Tom fil)'),
            `The Danish card must name the file and say it is empty: ${text}`);
          await notice.getByRole('button', { name: 'Rapportér problemet…' }).click();
          const row = page.locator('.feedback-failed-open-row');
          await row.waitFor({ timeout: 5000 });
          const offered = (await row.innerText()).replace(/\s+/g, ' ');
          assert(offered.includes('tom.dwg'), `The report must offer the file that failed: ${offered}`);
          await page.keyboard.press('Escape');
          await notice.waitFor({ timeout: 5000 });
          return `${text.slice(0, 80)} · report offers ${offered.slice(0, 60)}`;
        });

      assert(guards.telemetry.pageErrors.length === 0, `Page errors: ${guards.telemetry.pageErrors.join(' | ')}`);
    } finally {
      await context.close();
    }
  },
};
