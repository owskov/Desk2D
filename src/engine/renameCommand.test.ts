import { beforeAll, describe, expect, it } from 'vitest';
import { commandHistoryLine, commandPrompt } from '@core/commandDisplay';
import {
  createBlankDocument,
  isCommandVisibleInUi,
  loadAppLanguage,
  makeBaseProps,
  resolveCommandName,
  SUPPORTED_APP_LANGUAGES,
  type AppLanguage,
  type CadDocument,
  type InsertEntity,
} from '@core/index';
import { handleCommandInput, isCommandTextStep, startCommand, type CommandActionResult } from './commandRunner';

beforeAll(async () => {
  await Promise.all(SUPPORTED_APP_LANGUAGES.filter((l) => l !== 'en').map((l) => loadAppLanguage(l)));
});

function drawing(): CadDocument {
  const doc = createBlankDocument('R', 'mm');
  doc.blocks.MANOMETR = { name: 'MANOMETR', basePoint: { x: 0, y: 0 }, entities: [] };
  doc.blocks['DØR'] = { name: 'DØR', basePoint: { x: 0, y: 0 }, entities: [] };
  doc.layers.push({ name: 'WALLS', color: '#ffffff', linetype: 'CONTINUOUS', lineweight: 0.25, visible: true, frozen: false, locked: false, printable: true });
  doc.entities = [{ ...makeBaseProps(doc), id: 'i1', type: 'insert', blockName: 'MANOMETR', position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0, layer: 'WALLS' } as InsertEntity];
  return doc;
}

/** Runs the typed answers through the command line like a user would, applying the drawing change at the end. */
function run(doc: CadDocument, answers: string[], selected: string[] = []): { doc: CadDocument; logs: string[]; last: CommandActionResult } {
  let res = startCommand('RENAME', doc, new Set(selected));
  const logs = [...(res.logs ?? [])];
  for (const a of answers) {
    expect(res.nextState, `waiting for "${a}"`).not.toBeNull();
    res = handleCommandInput(res.nextState!, a, doc, null, 1);
    logs.push(...(res.logs ?? []));
    if (res.docPatch) doc = res.docPatch(doc);
  }
  return { doc, logs, last: res };
}

describe('RENAME command (F16–F23)', () => {
  it('RENAME and REN are commands in Core', () => {
    expect(resolveCommandName('RENAME')).toBe('RENAME');
    expect(resolveCommandName('ren')).toBe('RENAME');
    expect(isCommandVisibleInUi('RENAME', false)).toBe(true);
  });

  it('renames a block with a letter-case-only change in one undoable step', () => {
    const { doc, logs, last } = run(drawing(), ['B', 'manometr', 'Manometr']);
    expect(last.pushUndo).toBe(true);
    expect(last.nextState).toBeNull();
    expect(Object.keys(doc.blocks)).toEqual(['Manometr', 'DØR']);
    expect((doc.entities[0] as InsertEntity).blockName).toBe('Manometr');
    expect(logs.at(-1)).toBe('RENAME: Renamed block "MANOMETR" to "Manometr".');
  });

  it('noun-first: a selected insert starts at its block, Enter takes it', () => {
    const start = startCommand('RENAME', drawing(), new Set(['i1']));
    expect(start.nextState?.prompt).toBe('RENAME: Old block name <MANOMETR>:');
    const { doc } = run(drawing(), ['', 'Manometr P1'], ['i1']);
    expect(Object.keys(doc.blocks)).toContain('Manometr P1');
  });

  it('names may hold spaces: the name steps are free text', () => {
    const start = startCommand('RENAME', drawing(), new Set(['i1']));
    expect(isCommandTextStep(start.nextState)).toBe(true);
  });

  it('refuses a taken name in another spelling and an invalid name, and asks again', () => {
    const doc0 = drawing();
    const taken = run(doc0, ['B', 'MANOMETR', 'dør']);
    expect(taken.logs.at(-1)).toBe('RENAME: The name "dør" is already used by "DØR". Type another name.');
    expect(taken.last.nextState?.prompt).toBe('RENAME: New name for block "MANOMETR":');
    expect(taken.doc).toBe(doc0);
    const bad = run(doc0, ['B', 'MANOMETR', 'a/b']);
    expect(bad.logs.at(-1)).toMatch(/^RENAME: A name cannot be empty/);
    expect(bad.doc).toBe(doc0);
  });

  it('renames a layer and keeps layer 0', () => {
    const { doc } = run(drawing(), ['L', 'walls', 'Walls']);
    expect(doc.layers.map((l) => l.name)).toContain('Walls');
    expect(doc.entities[0].layer).toBe('Walls');
    const zero = run(drawing(), ['L', '0', 'Base']);
    expect(zero.logs.at(-1)).toBe('RENAME: "0" keeps its name. Choose another layer.');
  });

  it('an unknown kind or old name explains what to type', () => {
    expect(run(drawing(), ['X']).logs.at(-1)).toBe('RENAME: Type B (Block), L (Layer), T (Text style) or D (Dimension style).');
    expect(run(drawing(), ['B', 'Nope']).logs.at(-1)).toBe('RENAME: No block named "Nope". Type a name from the list.');
    const bare = drawing();
    bare.blocks = {};
    bare.textStyles = [];
    expect(run(bare, ['B']).logs.at(-1)).toBe('RENAME: The drawing has no named blocks yet.');
    expect(run(bare, ['T']).logs.at(-1)).toBe('RENAME: The drawing has no text styles yet.');
  });

  it('shows every prompt and message in all 13 languages, names unchanged', () => {
    const lines = [
      'RENAME: Rename [Block/Layer/Text style/Dimension style] <Block>:',
      'RENAME: Old block name <Manometr>:',
      'RENAME: New name for layer "Walls":',
      'RENAME: Renamed text style "NOTAT" to "Notat".',
      'RENAME: No dimension style named "X". Type a name from the list.',
      'RENAME: "0" keeps its name. Choose another layer.',
      'RENAME: The name "dør" is already used by "DØR". Type another name.',
      'RENAME: A name cannot be empty, start with * or contain < > / \\ " : ; ? * | , = or `. Type another name.',
      'RENAME: Save or close the Block Editor (BEDIT) first, then rename.',
      'RENAME: The drawing has no named blocks yet.',
      'RENAME: The drawing has no text styles yet.',
    ];
    for (const lang of SUPPORTED_APP_LANGUAGES.filter((l): l is Exclude<AppLanguage, 'en'> => l !== 'en')) {
      for (const line of lines) {
        const shown = line.endsWith(':') ? commandPrompt({ prompt: line, name: 'RENAME' }, lang) : commandHistoryLine(line, lang);
        expect(shown, `${lang}: ${line}`).not.toBe(line);
        expect(shown.startsWith('RENAME: '), `${lang}: ${shown}`).toBe(true);
      }
      expect(commandHistoryLine('RENAME: Renamed block "MANOMETR" to "Manometr".', lang)).toMatch(/MANOMETR.*Manometr/);
    }
  });
});
