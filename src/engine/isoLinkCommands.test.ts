import { describe, expect, it } from 'vitest';
import { pt } from '@geom/index';
import {
  createBlankDocument,
  getFeatureForCommand,
  getIsoLink,
  isCommandInPreview,
  isCommandVisibleInUi,
  isIsoLinkMember,
  isoLinkMemberIds,
  makeBaseProps,
  RIBBON_COMMAND_LOCATIONS,
  syncIsoLinks,
  type CadDocument,
  type CadEntity,
} from '@core/index';
import {
  computeCommandPreview,
  handleCommandInput,
  handleCommandPoint,
  isObjectPickStep,
  startCommand,
  type ActiveCommandState,
  type CommandActionResult,
} from './commandRunner';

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
  it('noun-first: a selected linked view opens Switch / Add / Remove / Select / Break / Done', () => {
    const doc = placeLinked(plate());
    const ids = isoLinkMemberIds(doc, doc.isoLinks![0].id);
    const res = startCommand('ISOLINK', doc, new Set([ids[0]]));
    expect(res.nextState?.mode).toBe('MANAGE');
    expect(res.nextState?.options.map((o) => o.keyword)).toEqual(['SWITCH', 'ADD', 'REMOVE', 'ORIGINALS', 'BREAK', 'DONE']);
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
