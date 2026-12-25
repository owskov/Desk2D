import { beforeAll, describe, expect, it } from 'vitest';
import { createBlankDocument, type CadDocument, type CadEntity } from '@core/types';
import { commandHistoryLine } from '@core/commandDisplay';
import { loadAppLanguage, SUPPORTED_APP_LANGUAGES, tUi, UI_TRANSLATIONS, type AppLanguage } from '@core/i18n';
import { placementBlockedReason } from './annotatePlacement';
import { startCommand, handleCommandPoint, handleCommandInput } from './commandRunner';

beforeAll(async () => {
  await Promise.all(
    SUPPORTED_APP_LANGUAGES.filter((l): l is Exclude<AppLanguage, 'en'> => l !== 'en').map((l) => loadAppLanguage(l)),
  );
});

function makeSheetDoc(): CadDocument {
  const doc = createBlankDocument();
  const sheetText: CadEntity = {
    id: 'paper-txt-1',
    type: 'text',
    layer: '0',
    color: 'BYLAYER',
    linetype: 'BYLAYER',
    lineweight: -1,
    ltscale: 1,
    position: { x: 50, y: 40 },
    text: 'SHEET TITLE',
    height: 5,
    rotation: 0,
    align: 'left',
  };
  const sheetBlock: CadEntity = {
    id: 'paper-ins-1',
    type: 'insert',
    layer: '0',
    color: 'BYLAYER',
    linetype: 'BYLAYER',
    lineweight: -1,
    ltscale: 1,
    blockName: 'TITLE_BLK',
    position: { x: 20, y: 20 },
    scaleX: 1,
    scaleY: 1,
    rotation: 0,
  };
  doc.blocks = {
    TITLE_BLK: {
      name: 'TITLE_BLK',
      basePoint: { x: 0, y: 0 },
      entities: [
        {
          id: 'blk-ln-1',
          type: 'line',
          layer: '0',
          color: 'BYLAYER',
          linetype: 'BYLAYER',
          lineweight: -1,
          ltscale: 1,
          p1: { x: 0, y: 0 },
          p2: { x: 40, y: 0 },
        },
      ],
    },
  };
  doc.layouts = [
    {
      ...doc.layouts[0],
      id: 'layout-1',
      name: 'Layout1',
      paperEntities: [sheetText, sheetBlock],
    },
  ];
  doc.activeSpace = 'layout-1';
  return doc;
}

describe('Fix A: Paper Space MTEXT guard, LIST on sheet, and FR/i18n Model button name', () => {
  it('LIST reports selected paperEntities on a layout sheet instead of an empty report', () => {
    const doc = makeSheetDoc();
    const res = startCommand('LIST', doc, new Set(['paper-ins-1']));
    const logs = res.logs ?? [];
    expect(logs.length).toBeGreaterThan(1);
    expect(logs.join('\n')).toContain('TITLE_BLK');
  });

  it('LIST verb-first on a layout sheet picks paperEntities and reports them', () => {
    const doc = makeSheetDoc();
    const started = startCommand('LIST', doc, new Set());
    expect(started.nextState?.mode).toBe('SELECT');
    const picked = handleCommandPoint(started.nextState!, { x: 52, y: 42 }, doc, 5);
    expect(picked.nextState?.entityIds).toContain('paper-txt-1');
    const finished = handleCommandInput(picked.nextState!, '', doc, null, 5);
    const logs = finished.logs ?? [];
    expect(logs.join('\n')).toContain('SHEET TITLE');
  });

  it('placementBlockedReason blocks MTEXT/modal placement while Paper Space is active', () => {
    const doc = makeSheetDoc();
    expect(placementBlockedReason(doc)).toMatch(/Model tab/);
    expect(placementBlockedReason({ ...doc, activeSpace: 'model' })).toBeNull();
  });

  it('Paper Space rejection message matches the localized Model tab button name in every language (incl. French "Objet")', () => {
    const enLine = 'Paper Space is active ("Layout1"): "TEXT" targets Model Space geometry. Switch to Model Space (click "Model" or type MSPACE) first.';
    const frShown = commandHistoryLine(enLine, 'fr');
    expect(frShown).toContain('Objet');
    expect(frShown).not.toContain('Modèle');

    for (const lang of SUPPORTED_APP_LANGUAGES) {
      const tabName = tUi('status.model', lang);
      const shown = commandHistoryLine(enLine, lang);
      expect(shown, `${lang} commandHistoryLine should reference "${tabName}"`).toContain(tabName);

      const catalog = UI_TRANSLATIONS[lang] as Record<string, string> | undefined;
      if (!catalog) continue;
      for (const [key, value] of Object.entries(catalog)) {
        if ((key.includes('Model tab') || key.includes('click "Model"') || key.includes('"Model" tab')) && typeof value === 'string') {
          expect(value, `${lang}.json key "${key}" should reference "${tabName}"`).toContain(tabName);
        }
      }
    }
  });
});
