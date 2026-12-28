import { describe, expect, it } from 'vitest';
import { pt } from '@geom/index';
import {
  createBlankDocument,
  getFeatureForCommand,
  getIsoLink,
  isCommandInPreview,
  isCommandVisibleInUi,
  isIsoLinkMember,
  isoLinkDisplayText,
  isoLinkMemberIds,
  makeBaseProps,
  RIBBON_COMMAND_LOCATIONS,
  syncIsoLinks,
  type CadDocument,
  type CadEntity,
} from '@core/index';
import { commandHistoryLine } from '@core/commandDisplay';
import {
  computeCommandPreview,
  handleCommandInput,
  handleCommandPoint,
  isObjectPickStep,
  startCommand,
  type ActiveCommandState,
  type CommandActionResult,
} from './commandRunner';
import { isoLinkAction, isoLinkBlockedManage } from './isoLinkCommands';

function add(doc: CadDocument, e: Partial<CadEntity> & { id: string; type: CadEntity['type'] }): CadEntity {
  const ent = { ...makeBaseProps(doc), ...e } as CadEntity;
  doc.entities.push(ent);
  return ent;
}

function plate(): CadDocument {
  const doc = createBlankDocument('IsoLinkCmd', 'mm');
  add(doc, { id: 'b', type: 'line', p1: pt(0, 0), p2: pt(100, 0) });
  add(doc, { id: 'r', type: 'line', p1: pt(100, 0), p2: pt(100, 50) });
  add(doc, { id: 'h1', type: 'circle', center: pt(25, 25), radius: 5 });
  return doc;
}

const input = (st: ActiveCommandState, text: string, doc: CadDocument) => handleCommandInput(st, text, doc, null, 1);

/** Apply a command result the way the app does (patch + the commit sync). */
function apply(doc: CadDocument, res: CommandActionResult): CadDocument {
  expect(res.docPatch).toBeDefined();
  return syncIsoLinks(doc, res.docPatch!(doc)).doc;
}

function placeLinked(doc: CadDocument): CadDocument {
  let res = startCommand('ISOLINK', doc, new Set(['b', 'r', 'h1']));
  res = input(res.nextState!, '', doc); // Iso Top
  expect(res.nextState?.mode).toBe('PLACE');
  return apply(doc, handleCommandPoint(res.nextState!, pt(300, 0), doc, 1));
}

/** AGENTS.md §7: every step offers chips or accepts Enter, never a dead end. */
function expectNoDeadEnd(st: ActiveCommandState | null | undefined) {
  expect(st).toBeTruthy();
  expect(st!.prompt.length).toBeGreaterThan(10);
}

describe('ISOLINK — registry, Ribbon and Preview gating', () => {
  it('is a Preview command on the Power Edit tab, hidden in Core mode', () => {
    expect(getFeatureForCommand('ISOLINK').id).toBe('linked_iso_views');
    expect(isCommandInPreview('ISOLINK')).toBe(true);
    expect(isCommandVisibleInUi('ISOLINK', false)).toBe(false);
    expect(isCommandVisibleInUi('ISOLINK', true)).toBe(true);
    expect(RIBBON_COMMAND_LOCATIONS.ISOLINK).toEqual([{ location: 'poweredit', feature: 'linked_iso_views' }]);
  });
});

describe('ISOLINK — verb-first and noun-first creation with a ghost', () => {
  it('verb-first: asks for objects on the canvas, then projection, then places a following ghost', () => {
    const doc = plate();
    const st = startCommand('ISOLINK', doc, new Set());
    expect(st.nextState?.mode).toBe('SELECT');
    expect(st.docPatch).toBeUndefined();
    let res = handleCommandPoint(st.nextState!, pt(50, 0), doc, 1);
    expect(res.nextState?.entityIds).toEqual(['b']);
    res = handleCommandPoint(res.nextState!, pt(30, 25), doc, 1);
    expect(res.nextState?.entityIds).toEqual(['b', 'h1']);
    res = input(res.nextState!, '', doc);
    expect(res.nextState?.mode).toBe('MODE');
    expect(res.nextState?.options.map((o) => o.keyword)).toEqual(['TOP', 'LEFT', 'RIGHT', 'DIMETRIC', 'CABINET', 'CAVALIER', 'CYLINDER']);
    res = input(res.nextState!, 'RIGHT', doc);
    expect(res.nextState?.mode).toBe('PLACE');
    expect(isObjectPickStep(res.nextState!)).toBe(false); // OSNAP on while placing
    const ghost = computeCommandPreview(res.nextState!, pt(400, 100), doc);
    expect(ghost?.entities.length).toBe(2);
    const placed = handleCommandPoint(res.nextState!, pt(400, 100), doc, 1);
    expect(placed.nextState).toBeNull();
    expect(placed.pushUndo).toBe(true);
    const next = apply(doc, placed);
    expect(next.isoLinks).toHaveLength(1);
    expect(next.isoLinks![0].mode).toBe('iso-right');
    expect([...placed.selection!]).toEqual(isoLinkMemberIds(next, next.isoLinks![0].id));
  });

  it('noun-first: selected originals go straight to the projection; Enter places beside the originals', () => {
    const doc = plate();
    let res = startCommand('ISOLINK', doc, new Set(['b', 'r', 'h1']));
    expect(res.nextState?.mode).toBe('MODE');
    res = input(res.nextState!, 'CYLINDER', doc);
    expect(res.nextState?.mode).toBe('CYLR');
    res = input(res.nextState!, '', doc);
    expect(res.nextState?.mode).toBe('PLACE');
    const next = apply(doc, input(res.nextState!, '', doc));
    const link = next.isoLinks![0];
    expect(link.mode).toBe('cylinder');
    const view = next.entities.filter((e) => isIsoLinkMember(e));
    const minX = Math.min(...view.flatMap((e) => (e.type === 'polyline' ? e.vertices.map((v) => v.x) : [])));
    expect(minX).toBeGreaterThan(100); // beside, not on top of the originals
  });

  it('unprojectable selection ends with a clear message (no silent success)', () => {
    const doc = plate();
    add(doc, { id: 'hx', type: 'hatch', boundaries: [[pt(0, 0), pt(1, 0), pt(1, 1)]], pattern: 'SOLID', scale: 1, angle: 0 } as never);
    let res = startCommand('ISOLINK', doc, new Set(['hx']));
    res = input(res.nextState!, 'TOP', doc);
    expect(res.nextState).toBeNull();
    expect(res.docPatch).toBeUndefined();
    expect(res.logs?.join(' ')).toMatch(/cannot be projected/);
  });
});

describe('ISOLINK — 1-click actions on a linked view', () => {
  it('noun-first: a selected linked view opens Switch / Add / Remove / Select originals / Select view / Break / Done', () => {
    const doc = placeLinked(plate());
    const ids = isoLinkMemberIds(doc, doc.isoLinks![0].id);
    const res = startCommand('ISOLINK', doc, new Set([ids[0]]));
    expect(res.nextState?.mode).toBe('MANAGE');
    expect(res.nextState?.options.map((o) => o.keyword)).toEqual(['SWITCH', 'ADD', 'REMOVE', 'ORIGINALS', 'VIEW', 'BREAK', 'DONE']);
    expectNoDeadEnd(res.nextState);
  });

  it('verb-first: clicking a linked view in the pick step opens its actions', () => {
    const doc = placeLinked(plate());
    const member = doc.entities.find((e) => isIsoLinkMember(e) && e.type === 'line')!;
    const st = startCommand('ISOLINK', doc, new Set()).nextState!;
    const p = member.type === 'line' ? { x: (member.p1.x + member.p2.x) / 2, y: (member.p1.y + member.p2.y) / 2 } : pt(0, 0);
    const res = handleCommandPoint(st, p, doc, 1);
    expect(res.nextState?.mode).toBe('MANAGE');
  });

  it('Switch projection, Add a hole, Remove an original and Break link each take one choice and one undo step', () => {
    let doc = placeLinked(plate());
    const linkId = doc.isoLinks![0].id;
    const manage = () => startCommand('ISOLINK', doc, new Set([isoLinkMemberIds(doc, linkId)[0]])).nextState!;

    let res = input(manage(), 'SWITCH', doc);
    expect(res.nextState?.mode).toBe('SWITCH');
    res = input(res.nextState!, 'LEFT', doc);
    doc = apply(doc, res);
    expect(getIsoLink(doc, linkId)!.mode).toBe('iso-left');

    add(doc, { id: 'h2', type: 'circle', center: pt(70, 25), radius: 4 });
    res = input(manage(), 'ADD', doc);
    expect(res.nextState?.mode).toBe('ADD');
    expect(isObjectPickStep(res.nextState!)).toBe(true);
    res = handleCommandPoint(res.nextState!, pt(74, 25), doc, 1);
    expect(res.nextState?.entityIds).toEqual(['h2']);
    doc = apply(doc, input(res.nextState!, '', doc));
    expect(getIsoLink(doc, linkId)!.sourceIds).toContain('h2');

    res = input(manage(), 'REMOVE', doc);
    res = handleCommandPoint(res.nextState!, pt(30, 25), doc, 1);
    doc = apply(doc, input(res.nextState!, 'APPLY', doc));
    expect(getIsoLink(doc, linkId)!.sourceIds).not.toContain('h1');

    res = input(manage(), 'ORIGINALS', doc);
    expect([...res.selection!].sort()).toEqual([...getIsoLink(doc, linkId)!.sourceIds].sort());

    res = input(manage(), 'BREAK', doc);
    doc = apply(doc, res);
    expect(doc.isoLinks).toBeUndefined();
    expect(doc.entities.some((e) => e.isoLinkId)).toBe(false);
  });

  it('removing every original is refused with guidance and stays in the actions (no dead end)', () => {
    const doc = placeLinked(plate());
    const linkId = doc.isoLinks![0].id;
    let res = input(startCommand('ISOLINK', doc, new Set([isoLinkMemberIds(doc, linkId)[0]])).nextState!, 'REMOVE', doc);
    for (const p of [pt(50, 0), pt(100, 25), pt(30, 25)]) res = handleCommandPoint(res.nextState!, p, doc, 1);
    res = input(res.nextState!, '', doc);
    expect(res.docPatch).toBeUndefined();
    expect(res.nextState?.mode).toBe('MANAGE');
    expect(res.logs?.join(' ')).toMatch(/at least one original/);
  });

  it('Done / Enter leaves the link unchanged', () => {
    const doc = placeLinked(plate());
    const res = input(startCommand('ISOLINK', doc, new Set([isoLinkMemberIds(doc, doc.isoLinks![0].id)[0]])).nextState!, '', doc);
    expect(res.nextState).toBeNull();
    expect(res.docPatch).toBeUndefined();
  });
});

describe('ISOLINK — Select view and translated texts', () => {
  it('Select view selects the whole view in one click so it can be moved with Move', () => {
    const doc = placeLinked(plate());
    const linkId = doc.isoLinks![0].id;
    const members = isoLinkMemberIds(doc, linkId);
    const res = input(startCommand('ISOLINK', doc, new Set([members[0]])).nextState!, 'VIEW', doc);
    expect(res.nextState).toBeNull();
    expect(res.docPatch).toBeUndefined();
    expect([...res.selection!].sort()).toEqual([...members].sort());
    expect(res.logs?.join(' ')).toMatch(/Use Move to put the view elsewhere/);
  });

  it('every prompt and message of a full session has a Danish (and German) translation', () => {
    const lines: string[] = [];
    const rec = (r: CommandActionResult) => {
      if (r.nextState?.prompt) lines.push(r.nextState.prompt);
      for (const l of r.logs ?? []) lines.push(l);
      return r;
    };
    let doc = plate();
    let r = rec(startCommand('ISOLINK', doc, new Set()));
    r = rec(handleCommandPoint(r.nextState!, pt(50, 0), doc, 1));
    r = rec(input(r.nextState!, 'SIDEWAYS', doc));
    r = rec(input(r.nextState!, '', doc));
    r = rec(input(r.nextState!, 'NOWHERE', doc));
    r = rec(input(r.nextState!, 'CYLINDER', doc));
    r = rec(input(r.nextState!, '-3', doc));
    r = rec(input(r.nextState!, '', doc));
    doc = apply(doc, rec(input(r.nextState!, '', doc)));
    const linkId = doc.isoLinks![0].id;
    const manage = () => rec(startCommand('ISOLINK', doc, new Set([isoLinkMemberIds(doc, linkId)[0], 'h1'])));
    r = rec(handleCommandPoint(manage().nextState!, pt(0, 0), doc, 1));
    r = rec(input(r.nextState!, 'WHAT', doc));
    r = rec(input(r.nextState!, 'SWITCH', doc));
    doc = apply(doc, rec(input(r.nextState!, 'RIGHT', doc)));
    r = rec(input(manage().nextState!, 'ADD', doc));
    r = rec(handleCommandPoint(r.nextState!, pt(500, 500), doc, 1));
    r = rec(input(r.nextState!, 'FOO', doc));
    r = rec(handleCommandPoint(r.nextState!, pt(30, 25), doc, 1));
    doc = apply(doc, rec(input(r.nextState!, '', doc)));
    r = rec(input(manage().nextState!, 'ADD', doc));
    r = rec(input(r.nextState!, '', doc));
    r = rec(input(manage().nextState!, 'REMOVE', doc));
    r = rec(handleCommandPoint(r.nextState!, pt(500, 500), doc, 1));
    r = rec(handleCommandPoint(r.nextState!, pt(50, 0), doc, 1));
    doc = apply(doc, rec(input(r.nextState!, '', doc)));
    r = rec(input(manage().nextState!, 'REMOVE', doc));
    r = rec(handleCommandPoint(r.nextState!, pt(30, 25), doc, 1));
    r = rec(input(r.nextState!, '', doc));
    expect(r.logs?.join(' ')).toMatch(/at least one original/);
    r = rec(input(manage().nextState!, 'ORIGINALS', doc));
    r = rec(input(manage().nextState!, 'VIEW', doc));
    r = rec(input(manage().nextState!, 'DONE', doc));
    const broken = apply(doc, rec(input(manage().nextState!, 'BREAK', doc)));
    expect(broken.isoLinks).toBeUndefined();
    // Sync messages: partial edit of the view, deleting the view, deleting every original.
    const member = isoLinkMemberIds(doc, linkId)[0];
    const moved = { ...doc, entities: doc.entities.map((e) => (e.id === member && e.type === 'line' ? { ...e, p1: pt(e.p1.x + 5, e.p1.y) } : e)) };
    lines.push(...syncIsoLinks(doc, moved).warnings);
    lines.push(...syncIsoLinks(doc, { ...doc, entities: doc.entities.filter((e) => !isIsoLinkMember(e)) }).warnings);
    lines.push(...syncIsoLinks(doc, { ...doc, entities: doc.entities.filter((e) => !getIsoLink(doc, linkId)!.sourceIds.includes(e.id)) }).warnings);

    const isoLines = [...new Set(lines.filter((l) => l.startsWith('ISOLINK')))];
    expect(isoLines.length).toBeGreaterThan(25);
    for (const line of isoLines) {
      expect(isoLinkDisplayText(line, 'da'), line).not.toBeNull();
      expect(commandHistoryLine(line, 'da'), line).not.toBe(line);
    }
  });
});

describe('ISOLINK — clearer actions (UX round)', () => {
  it('after a blocked edit the prompt bar itself says why, with the link actions', () => {
    const doc = placeLinked(plate());
    const linkId = doc.isoLinks![0].id;
    const res = isoLinkBlockedManage(doc, linkId)!;
    expect(res.nextState?.mode).toBe('MANAGE');
    expect(res.nextState?.prompt).toBe('ISOLINK: Edit undone — the view follows its originals:');
    expect(res.nextState?.options.map((o) => o.keyword)).toContain('BREAK');
    expect([...res.selection!].sort()).toEqual(isoLinkMemberIds(doc, linkId).sort());
    expect(commandHistoryLine(res.nextState!.prompt, 'da')).toBe('ISOLINK: Fortrudt — visningen følger originalerne:');
    expect(isoLinkBlockedManage(doc, 'nope')).toBeNull();
  });

  it('Switch projection shows the current projection pressed', () => {
    const doc = placeLinked(plate());
    const member = isoLinkMemberIds(doc, doc.isoLinks![0].id)[0];
    const sw = input(startCommand('ISOLINK', doc, new Set([member])).nextState!, 'SWITCH', doc);
    expect(sw.nextState?.options.filter((o) => o.pressed).map((o) => o.keyword)).toEqual(['TOP']);
  });

  it('a click on one line of a view picks the whole view in a select step (MOVE), and ERASE (click, then Enter) erases the whole view', () => {
    let doc = placeLinked(plate());
    const linkId = doc.isoLinks![0].id;
    const ids = isoLinkMemberIds(doc, linkId);
    const line = doc.entities.find((e) => ids.includes(e.id) && e.type === 'line') as { p1: { x: number; y: number }; p2: { x: number; y: number } };
    const mid = pt((line.p1.x + line.p2.x) / 2, (line.p1.y + line.p2.y) / 2);
    const moveSt = startCommand('MOVE', doc, new Set()).nextState!;
    const picked = handleCommandPoint(moveSt, mid, doc, 1);
    expect([...picked.selection!].sort()).toEqual([...ids].sort());
    // ERASE selects first (one click takes the whole view) and erases on Enter, in one undo step.
    const erasePick = handleCommandPoint(startCommand('ERASE', doc, new Set()).nextState!, mid, doc, 1);
    expect(erasePick.erasedEntities).toBeUndefined();
    expect([...(erasePick.nextState?.entityIds ?? [])].sort()).toEqual([...ids].sort());
    const erase = input(erasePick.nextState!, '', doc);
    expect(erase.erasedEntities?.map((e) => e.id).sort()).toEqual([...ids].sort());
    const res = syncIsoLinks(doc, erase.docPatch!(doc));
    doc = res.doc;
    expect(doc.isoLinks).toBeUndefined();
    expect(doc.entities.map((e) => e.id).sort()).toEqual(['b', 'h1', 'r']);
    expect(res.warnings.join(' ')).toMatch(/Linked iso view deleted\. Its originals are unchanged\./);
  });
});

describe('ISOLINK — result stays visible; actions from the Properties panel; Explode hint', () => {
  it('placing and switching ask the canvas to show part and view together (only when clipped)', () => {
    const doc = plate();
    let res = startCommand('ISOLINK', doc, new Set(['b', 'r', 'h1']));
    res = input(res.nextState!, '', doc);
    const placed = input(res.nextState!, '', doc); // Enter = beside the originals
    const z = placed.zoomAction as { window: [{ x: number; y: number }, { x: number; y: number }]; onlyIfClipped: boolean };
    expect(z.onlyIfClipped).toBe(true);
    const after = apply(doc, placed);
    const xs = after.entities.flatMap((e) => (e.type === 'line' ? [e.p1.x, e.p2.x] : []));
    expect(z.window[0].x).toBeLessThanOrEqual(Math.min(...xs));
    expect(z.window[1].x).toBeGreaterThanOrEqual(Math.max(...xs));
    const linkId = after.isoLinks![0].id;
    const sw = isoLinkAction(after, linkId, 'SWITCH')!;
    expect(sw.nextState?.mode).toBe('SWITCH');
    const left = input(sw.nextState!, 'LEFT', after);
    expect(left.zoomAction).toBeDefined();
    expect(left.undoLabel).toBe('Switch iso projection');
  });

  it('the Properties panel actions run the same ISOLINK steps (Break link in one click)', () => {
    const doc = placeLinked(plate());
    const linkId = doc.isoLinks![0].id;
    const res = isoLinkAction(doc, linkId, 'BREAK')!;
    expect(apply(doc, res).isoLinks).toBeUndefined();
    expect(isoLinkAction(doc, 'gone', 'BREAK')).toBeNull();
  });

  it('EXPLODE on a linked view points to Break link', () => {
    const doc = placeLinked(plate());
    const ids = isoLinkMemberIds(doc, doc.isoLinks![0].id);
    const res = startCommand('EXPLODE', doc, new Set(ids));
    expect(res.logs?.join(' ')).toMatch(/choose Break link/);
    expect(commandHistoryLine(res.logs!.find((l) => l.startsWith('ISOLINK'))!, 'da')).toMatch(/vælg Bryd link/);
  });
});

describe('ISOLINK — leaving the actions lets go of the view', () => {
  it('Done / Enter ends the actions with an empty selection', () => {
    const doc = placeLinked(plate());
    const member = isoLinkMemberIds(doc, doc.isoLinks![0].id)[0];
    const done = input(startCommand('ISOLINK', doc, new Set([member])).nextState!, '', doc);
    expect(done.nextState).toBeNull();
    expect(done.selection?.size).toBe(0);
  });
});
