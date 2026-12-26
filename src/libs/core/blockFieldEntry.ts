import type { Point2D } from '@geom/index';
import type { BlockAttributeDef, BlockDefinition, CadDocument, CadEntity, FreeFieldDef, TextEntity } from './types';
import { attributeDefKeys, isPaperSpaceDimension } from './entityOps';

/**
 * Block fields the user fills in when a copy is placed (INSERT dialog and the value box at each new copy), and fields
 * made before their block exists (ATTDEF on the drawing, turned into block fields by BLOCK).
 */

/** DXF/DWG group 70 bit 8: preset. The field takes its default without being asked. */
const PRESET_FLAG = 8;

export interface AskedBlockField {
  /** Key in `InsertEntity.attributes`. */
  key: string;
  tag: string;
  prompt: string;
  defaultValue: string;
  invisible: boolean;
  preset: boolean;
}

/** The fields a new copy has a value of its own for, in block order. Constant fields are never asked. */
export function askedBlockFields(blk: BlockDefinition | undefined): AskedBlockField[] {
  return attributeDefKeys(blk?.attDefs)
    .filter(({ def }) => !def.constant)
    .map(({ key, def }) => ({
      key,
      tag: def.tag,
      prompt: def.prompt && def.prompt !== def.tag ? def.prompt : def.tag,
      defaultValue: def.defaultValue,
      invisible: Boolean(def.invisible),
      preset: ((def.otherFlags ?? 0) & PRESET_FLAG) !== 0,
    }));
}

/** The fields the value box asks for at each new copy: preset fields keep their value without a question. */
export function perCopyBlockFields(blk: BlockDefinition | undefined): AskedBlockField[] {
  return askedBlockFields(blk).filter((f) => !f.preset);
}

/**
 * The values of a new copy: each field's default, with `values` typed for the asked fields on top. Undefined for a
 * block without fields (same keys as attributeDefaultValues).
 */
export function newCopyValues(
  blk: BlockDefinition | undefined,
  values?: Readonly<Record<string, string>>,
): Record<string, string> | undefined {
  const keyed = attributeDefKeys(blk?.attDefs).filter(({ def }) => !def.constant);
  if (keyed.length === 0) return undefined;
  const asked = new Set(askedBlockFields(blk).map((f) => f.key));
  return Object.fromEntries(
    keyed.map(({ key, def }) => [
      key,
      asked.has(key) && values && Object.prototype.hasOwnProperty.call(values, key) ? values[key] : def.defaultValue,
    ]),
  );
}

/** A field name as ATTDEF stores it: no spaces, upper case. */
export function cleanFieldTag(raw: string): string {
  return raw.trim().toUpperCase().replace(/\s+/g, '_');
}

/** A free ATTDEF (no block yet) as it is drawn: the field name at the field's place. */
export function freeFieldText(base: Omit<TextEntity, 'type' | 'position' | 'text' | 'height' | 'rotation' | 'align'>, def: BlockAttributeDef, origin: Point2D = { x: 0, y: 0 }): TextEntity {
  const field: FreeFieldDef = {
    tag: def.tag,
    prompt: def.prompt,
    defaultValue: def.defaultValue,
    ...(def.invisible ? { invisible: true } : {}),
    ...(def.constant ? { constant: true } : {}),
    ...(def.otherFlags ? { otherFlags: def.otherFlags } : {}),
  };
  return {
    ...base,
    ...(def.layer ? { layer: def.layer } : {}),
    ...(def.color ? { color: def.color } : {}),
    type: 'text',
    position: { x: origin.x + def.position.x, y: origin.y + def.position.y },
    text: def.tag,
    height: def.height,
    rotation: def.rotation ?? 0,
    align: def.align ?? 'left',
    ...(def.styleName ? { styleName: def.styleName } : {}),
    ...(def.widthFactor !== undefined ? { widthFactor: def.widthFactor } : {}),
    ...(def.obliqueDeg !== undefined ? { obliqueDeg: def.obliqueDeg } : {}),
    attDef: field,
  };
}

/** The block field a free ATTDEF becomes, placed relative to `basePoint`. The shown text is the field name. */
export function freeFieldDef(t: TextEntity, basePoint: Point2D = { x: 0, y: 0 }): BlockAttributeDef {
  const field = t.attDef!;
  const tag = cleanFieldTag(t.text) || cleanFieldTag(String(field.tag ?? '')) || 'TAG';
  return {
    tag,
    prompt: String(field.prompt ?? '') || tag,
    defaultValue: String(field.defaultValue ?? ''),
    position: { x: t.position.x - basePoint.x, y: t.position.y - basePoint.y },
    height: t.height,
    rotation: t.rotation ?? 0,
    ...(t.align && t.align !== 'left' ? { align: t.align } : {}),
    ...(field.invisible ? { invisible: true } : {}),
    ...(field.constant ? { constant: true } : {}),
    ...(field.otherFlags ? { otherFlags: field.otherFlags } : {}),
    ...(t.styleName ? { styleName: t.styleName } : {}),
    ...(t.widthFactor !== undefined && Math.abs(t.widthFactor - 1) > 1e-9 ? { widthFactor: t.widthFactor } : {}),
    ...(t.obliqueDeg !== undefined && Math.abs(t.obliqueDeg) > 1e-4 ? { obliqueDeg: t.obliqueDeg } : {}),
    ...(t.layer && t.layer !== '0' ? { layer: t.layer } : {}),
    ...(t.color && t.color !== 'BYLAYER' ? { color: t.color } : {}),
  };
}

export function isFreeField(e: CadEntity): e is TextEntity & { attDef: FreeFieldDef } {
  return e.type === 'text' && Boolean(e.attDef);
}

/**
 * What BLOCK makes of the chosen objects: free ATTDEFs become the block's fields (a second one with a name already
 * used is kept, as AutoCAD keeps it), everything else is the block's geometry.
 */
export function splitBlockSource(
  src: readonly CadEntity[],
  basePoint: Point2D,
  doc?: CadDocument,
): { geometry: CadEntity[]; attDefs: BlockAttributeDef[] } {
  const geometry: CadEntity[] = [];
  const attDefs: BlockAttributeDef[] = [];
  for (const e of src) {
    if (isFreeField(e)) attDefs.push(freeFieldDef(e, basePoint));
    else if (doc && e.type === 'dimension' && isPaperSpaceDimension(e, doc)) geometry.push({ ...e, blockPaperSpace: true });
    else geometry.push(e);
  }
  return { geometry, attDefs };
}

const ASK_EACH_COPY_KEY = 'desk2d.insert.askEachCopy';

/** INSERT's "ask for the values of each new copy" choice (on unless turned off). Kept on this device only. */
export function readAskEachCopy(): boolean {
  try {
    return globalThis.localStorage?.getItem(ASK_EACH_COPY_KEY) !== '0';
  } catch {
    return true;
  }
}

export function writeAskEachCopy(ask: boolean): void {
  try {
    globalThis.localStorage?.setItem(ASK_EACH_COPY_KEY, ask ? '1' : '0');
  } catch {
    // Storage blocked (private window): the choice lasts for this placement only.
  }
}
