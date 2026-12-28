import { beforeAll, describe, expect, it } from 'vitest';
import { createBlankDocument } from '@core/index';
import { commandHistoryLine } from '../libs/core/commandDisplay';
import { loadAppLanguage } from '../libs/core/i18n';
import { handleCommandInput, startCommand } from './commandRunner';

// tastatur-valg-01 (K7): GRANULARUNDO and PERSISTSEL say ON or OFF; PDSIZE is a command too.
beforeAll(async () => { await loadAppLanguage('da'); });

describe('Settings choices on the command line', () => {
  it('GRANULARUNDO and PERSISTSEL answer ON or OFF and switch the setting', () => {
    const doc = createBlankDocument('Choices', 'mm');
    const off = startCommand('GRANULARUNDO', doc, new Set());
    expect(off.logs?.[0]).toMatch(/^GRANULARUNDO: Now OFF\./);
    const docOff = off.docPatch!(doc);
    expect(docOff.settings.granularUndo).toBe(false);
    const on = startCommand('GRANULARUNDO', docOff, new Set());
    expect(on.logs?.[0]).toMatch(/^GRANULARUNDO: Now ON\./);
    expect(commandHistoryLine(on.logs![0], 'da')).toMatch(/^GRANULARUNDO: Nu TIL\./);
    expect(commandHistoryLine(off.logs![0], 'da')).toMatch(/^GRANULARUNDO: Nu FRA\./);
    const persist = startCommand('PERSISTSEL', doc, new Set());
    expect(persist.logs?.[0]).toMatch(/^PERSISTSEL: Now ON\./);
    expect(persist.docPatch!(doc).settings.persistentSelection).toBe(true);
    for (const line of [on.logs![0], off.logs![0], persist.logs![0]]) expect(line).not.toMatch(/Rhino/);
  });

  it('PDSIZE asks for the size and stores it', () => {
    const doc = createBlankDocument('Choices', 'mm');
    const ask = startCommand('PDSIZE', doc, new Set());
    expect(ask.nextState?.name).toBe('PDSIZE');
    const set = handleCommandInput(ask.nextState!, '-2', doc, null, 1);
    expect(set.docPatch!(doc).settings.pdsize).toBe(-2);
  });
});
