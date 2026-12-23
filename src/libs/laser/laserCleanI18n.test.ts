/**
 * Laser Clean in other UI languages, through the paths that existed before the translation: the command history
 * (commandHistoryLine), the result bar after Apply (CommandOutcomeBar) and the LASERCLEAN command itself.
 * The stored lines stay English; what the user sees is in the UI language, with its own wording for 1 and more.
 */
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeAll, describe, expect, it } from 'vitest';
import { commandHistoryLine } from '../core/commandDisplay';
import { loadAppLanguage } from '../core/i18n';
import { tryStartV4Command } from '../../engine/v4Commands';
import { CommandOutcomeBar } from '../../components/CommandOutcomeBar';
import { parseDxfForLaser } from './laserCleanup';
import { laserCleanApplySummary, type LaserCleanApplyParts } from './laserCleanSummary';
import { buildDxf } from '../../../test-lab/fixtures/synthetic-laser-dxf.mjs';

const doc = parseDxfForLaser(
  buildDxf({
    layers: [{ name: 'KONTUR' }],
    entities: [
      { t: 'LINE', layer: 'KONTUR', a: [0, 0], b: [50, 0] },
      { t: 'LINE', layer: 'KONTUR', a: [50, 0], b: [50, 20] },
      { t: 'LINE', layer: 'KONTUR', a: [50, 20], b: [0, 20] },
    ],
  }),
  'synthetic.dxf',
).doc;

// Danish is bundled; the other catalogs load on demand, as in the app.
beforeAll(() => Promise.all((['de', 'zh'] as const).map((l) => loadAppLanguage(l))));

const commandLine = (selected: number): string => {
  const ids = new Set(doc.entities.slice(0, selected).map((e) => e.id));
  const res = tryStartV4Command('LASERCLEAN', doc, ids);
  expect(res?.logs).toHaveLength(1);
  return res!.logs![0];
};

const parts = (o: Partial<LaserCleanApplyParts>): LaserCleanApplyParts => ({
  removed: 2, joined: 0, bridged: 0, unitsCorrected: false, open: 0, overlaps: 0, selected: false, ...o,
});

async function readSource(file: string): Promise<string> {
  const fsModule = 'node:fs'; // node-only module, kept out of the browser type set
  const { readFileSync } = (await import(/* @vite-ignore */ fsModule)) as { readFileSync: (p: string, enc: string) => string };
  return readFileSync(file, 'utf8');
}

describe('LASERCLEAN history lines in the UI language', () => {
  it('shows the open line from the command in Danish and German', () => {
    const line = commandLine(0);
    expect(line).toBe('LASERCLEAN: Opened DXF Laser Cleanup — add files or review the current drawing, then Save.');
    expect(commandHistoryLine(line, 'da')).toBe('LASERCLEAN: Åbnede DXF-laserrensning — tilføj filer, eller gennemse den åbne tegning, og gem derefter.');
    expect(commandHistoryLine(line, 'de')).toBe('LASERCLEAN: DXF-Laserbereinigung geöffnet — Dateien hinzufügen oder die offene Zeichnung prüfen, dann speichern.');
    expect(commandHistoryLine(line, 'en')).toBe(line);
  });

  it('says 1 selected object and 3 selected objects', () => {
    expect(commandHistoryLine(commandLine(1), 'da')).toBe('LASERCLEAN: Renser 1 valgt objekt — gennemse før/efter, og vælg derefter Anvend eller Gem.');
    expect(commandHistoryLine(commandLine(3), 'da')).toBe('LASERCLEAN: Renser 3 valgte objekter — gennemse før/efter, og vælg derefter Anvend eller Gem.');
    expect(commandHistoryLine(commandLine(1), 'de')).toBe('LASERCLEAN: 1 ausgewähltes Objekt wird bereinigt — Vorher/Nachher prüfen, dann Anwenden oder Speichern.');
    expect(commandHistoryLine(commandLine(3), 'de')).toBe('LASERCLEAN: 3 ausgewählte Objekte werden bereinigt — Vorher/Nachher prüfen, dann Anwenden oder Speichern.');
  });

  it('shows saved and deleted profile with the name as typed', async () => {
    // The studio writes exactly these lines (LaserCleanupDialog saveAsProfile / deleteProfile).
    const source = await readSource('src/components/LaserCleanupDialog.tsx');
    expect(source).toContain('onLog(`LASERCLEAN: Saved profile "${name}".`);');
    expect(source).toContain('onLog(`LASERCLEAN: Deleted profile "${target.name}".`);');
    expect(commandHistoryLine('LASERCLEAN: Saved profile "Plade 3 mm".', 'da')).toBe('LASERCLEAN: Gemte profilen "Plade 3 mm".');
    expect(commandHistoryLine('LASERCLEAN: Deleted profile "Plade 3 mm".', 'de')).toBe('LASERCLEAN: Profil "Plade 3 mm" gelöscht.');
    expect(commandHistoryLine('LASERCLEAN: Saved profile "a".', 'zh')).toBe('LASERCLEAN: 已保存配置文件 "a"。');
  });

  it('uses the singular for 1 in the Apply summary and leaves out a zero count', () => {
    const one = laserCleanApplySummary(parts({ removed: 1, joined: 1, open: 1, selected: true }));
    expect(commandHistoryLine(one, 'da')).toBe(
      'LASERCLEAN: Fjernede 1 objekt. Samlede 1 segment til konturer. ⚠ Tilbage i tegningen: 1 åben kontur. De er markeret, så du kan finde dem — Esc fjerner markeringen. Fortryd med Ctrl+Z.',
    );
    const many = laserCleanApplySummary(parts({ bridged: 2, overlaps: 3 }));
    expect(commandHistoryLine(many, 'de')).toBe(
      'LASERCLEAN: 2 Objekte entfernt. 2 Lücken mit Brückenlinien geschlossen. ⚠ In der Zeichnung verbleiben: 3 überlappende Linien/Bögen. Mit Ctrl+Z rückgängig machen.',
    );
    // English keeps the line MCP and the log read.
    expect(commandHistoryLine(many, 'en')).toBe(many);
    expect(many).toContain('0 open contour(s), 3 overlapping line(s)/arc(s).');
  });

  it('shows the download line of the studio in German', () => {
    expect(commandHistoryLine('Exported "part_7.dxf".', 'de')).toBe('"part_7.dxf" exportiert.');
    expect(commandHistoryLine('Exported "part_7.dxf".', 'da')).toBe('Eksporterede "part_7.dxf".');
  });
});

describe('Laser Clean result bar', () => {
  const render = (uiLang: 'en' | 'da', summary: string) =>
    renderToStaticMarkup(
      React.createElement(CommandOutcomeBar, {
        outcome: { id: 1, cmd: 'LASERCLEAN', summary, tone: 'warn', persistent: true, changedIds: ['a'] },
        canUndoTop: true,
        uiLang,
        onZoom: () => undefined,
        onUndo: () => undefined,
        onDismiss: () => undefined,
      }),
    );
  const left = laserCleanApplySummary(parts({ joined: 7, open: 3, overlaps: 1, selected: true }));

  it('shows ⚠ once after Apply leaves open contours (English and Danish)', () => {
    for (const lang of ['en', 'da'] as const) {
      const html = render(lang, left);
      expect((html.match(/⚠/g) ?? []).length, lang).toBe(1);
      expect(html, lang).toContain(lang === 'da' ? 'Tilbage i tegningen: 3 åbne konturer' : 'Left in the drawing: 3 open contour(s)');
    }
  });

  it('keeps ⚠ in the history line itself', () => {
    expect(commandHistoryLine(left, 'da')).toContain('⚠ Tilbage i tegningen');
    expect(left).toContain('⚠ Left in the drawing');
  });
});
