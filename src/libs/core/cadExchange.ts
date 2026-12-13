import type { CadEntity, TextStyle, XrefEntity } from './types';

type Face = Pick<TextStyle, 'fontFamily' | 'bold' | 'italic' | 'strokeFont'>;
const faceKey = (style: Face) => [style.fontFamily, +style.bold, +style.italic, style.strokeFont || 'none'].join('/');
function fontName(file: string) {
  const name = file.split(/[\\/]/).pop()?.trim() ?? '';
  return /^[^<>:"/\\|?*\x00-\x1f]{1,180}\.(?:shx|ttf|ttc|otf)$/i.test(name) ? name : '';
}
function safeFamily(family?: string) {
  return family && !/[\\/:<>\x00-\x1f]/.test(family) ? family.trim().slice(0, 120) : '';
}

export function importedFont(file: string, family: string | undefined, face: Face): Pick<TextStyle, 'sourceFont'> {
  const name = fontName(file);
  if (!name) return {};
  return { sourceFont: { file: name, family: safeFamily(family), signature: faceKey(face) } };
}

export function originalFont(ts: TextStyle) {
  const source = ts.sourceFont;
  if (!source || faceKey(ts) !== source.signature || typeof source.file !== 'string') return undefined;
  const file = fontName(source.file);
  if (!file) return undefined;
  const family = typeof source.family === 'string' && !/\.shx$/i.test(file) ? safeFamily(source.family) : '';
  return { file, family };
}

/** Bake only ByLayer values when binding a reference. Never mutate the linked snapshot. */
export function boundXrefChild(ref: XrefEntity, child: CadEntity): CadEntity | null {
  const overrides = ref.layerOverrides;
  if (!overrides || !Object.prototype.hasOwnProperty.call(overrides, child.layer)) return child;
  const style = overrides[child.layer];
  if (!style) return child;
  if (style.visible === false) return null;
  return {
    ...child,
    ...(child.color === 'BYLAYER' && style.color
      ? { color: style.color, colorAci: undefined, sourceTrueColor: undefined } : {}),
    linetype: child.linetype === 'BYLAYER' ? style.linetype ?? child.linetype : child.linetype,
    lineweight: child.lineweight === -1 ? style.lineweight ?? child.lineweight : child.lineweight,
  };
}
