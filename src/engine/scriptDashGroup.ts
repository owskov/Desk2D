/**
 * script-svar-01 point 3: -GROUP in a script. Create (with a name and a description), Unnamed and Explode work; the
 * options Desk2D has no answer for (Order, Add, Remove …) stop the run with words that say what to write instead.
 * GROUP without the dash keeps its selection prompt.
 */
import { createId, tableNameKey, type CadDocument } from '@core/index';
import type { ActiveCommandState } from './commandRunner';
import { askRes, invalidAnswer, isEnter, keyword, notInDrawing, refuse, selectStep, type Data, type Res, type ScriptDashHandler, type ScriptDashPayload } from './scriptDashPrompts';

/** What -GROUP says about an option it has no answer for (Order, Add, Remove, a typo …). */
const GROUP_HELP = 'in a script, -GROUP takes Create (C), Unnamed (U) or Explode (E). To group objects, write -GROUP C, the name, the description and the objects.';

const GROUP_OPTIONS = ['?', 'Order', 'Add', 'Remove', 'Explode', 'REName', 'Selectable', 'Unnamed', 'Create'];

function groupInput(state: ActiveCommandState, sd: ScriptDashPayload, raw: string, doc: CadDocument): Res {
  const name = state.name;
  if (sd.key === 'option') {
    const opt = isEnter(raw) ? 'Create' : raw.trim() === '?' ? '?' : keyword(raw, GROUP_OPTIONS);
    if (!opt) return refuse(state, raw, GROUP_HELP);
    if (opt === 'Create') return askRes(name, 'name', 'Enter a group name or [?]', {});
    if (opt === 'Unnamed') return selectStep(name, { unnamed: true }, 'objects');
    if (opt === 'Explode') return askRes(name, 'explode', 'Enter name of group to explode or [?]', {});
    return refuse(state, raw, GROUP_HELP);
  }
  if (sd.key === 'name') {
    const n = raw.trim();
    if (findGroupId(doc, n)) return refuse(state, n, `A group named "${n}" already exists.`);
    return askRes(name, 'description', 'Enter a group description', { name: n }, '');
  }
  if (sd.key === 'description') return selectStep(name, { ...sd.data, description: raw.trim() }, 'objects');
  if (sd.key === 'explode') {
    const gid = findGroupId(doc, raw.trim());
    if (!gid) return notInDrawing(state, 'Group', raw.trim());
    const info = doc.groups?.[gid];
    return {
      nextState: null,
      docPatch: (d) => {
        const groups = { ...(d.groups ?? {}) };
        delete groups[gid];
        return { ...d, groups, entities: d.entities.map((e) => (e.groupId === gid ? { ...e, groupId: undefined } : e)) };
      },
      pushUndo: true,
      logs: [`UNGROUP: Ungrouped "${info?.name ?? raw.trim()}".`],
    };
  }
  return invalidAnswer(state, raw);
}

function findGroupId(doc: CadDocument, groupName: string): string | undefined {
  const key = tableNameKey(groupName);
  return Object.entries(doc.groups ?? {}).find(([, g]) => !g.unnamed && tableNameKey(g.name) === key)?.[0];
}

function finishGroup(data: Data, doc: CadDocument): Res {
  const ids = new Set(data.picked as string[]);
  const gid = createId('grp');
  const unnamed = Boolean(data.unnamed);
  const groupName = unnamed ? `*A${Object.keys(doc.groups ?? {}).length + 1}` : String(data.name);
  const description = String(data.description ?? '');
  return {
    nextState: null,
    docPatch: (d) => ({
      ...d,
      groups: { ...(d.groups ?? {}), [gid]: { name: groupName, ...(description ? { description } : {}), ...(unnamed ? { unnamed: true } : {}) } },
      entities: d.entities.map((e) => (ids.has(e.id) ? { ...e, groupId: gid } : e)),
    }),
    pushUndo: true,
    logs: [unnamed ? `GROUP: Grouped ${ids.size} objects.` : ids.size === 1 ? `GROUP: Grouped 1 object as "${groupName}".` : `GROUP: Grouped ${ids.size} objects as "${groupName}".`],
  };
}

export const SCRIPT_DASH_GROUP: ScriptDashHandler = {
  start: (name) => askRes(name, 'option', 'Enter a group option [?/Order/Add/Remove/Explode/REName/Selectable/Unnamed/Create]', {}, 'Create'),
  input: groupInput,
  picked: (_name, data, doc) => finishGroup(data, doc),
};
