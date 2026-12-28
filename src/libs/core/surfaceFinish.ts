import type { BlockDefinition, DimStyle } from './types';
import type { DimDecimalSeparator } from './dimDecimalSeparator';

// Include palette conflict suffixes, but leave the historic fieldless symbol alone.
export function isSurfaceFinish(block: BlockDefinition | undefined): boolean {
  return !!block?.attDefs && /^SURFACE-FINISH(?:-ANY|-KEEP)?(?:_\d+)?$/i.test(block.name)
    && block.attDefs.some(a => a.tag === 'ROUGHNESS') && block.attDefs.some(a => a.tag === 'PROCESS');
}

// DIMTXT is already in model units. Converting mm again would shrink notes a second time.
export function surfaceScale(block: BlockDefinition | undefined, style: DimStyle): number | undefined {
  if (!isSurfaceFinish(block)) return undefined;
  const h = block!.attDefs!.find(a => a.tag === 'ROUGHNESS')!.height;
  return h > 0 && style.textHeight > 0 ? style.textHeight * (style.scale || 1) / h : undefined;
}

export function roughnessText(value: string, separator: DimDecimalSeparator = '.'): string {
  return value.replace(/(\d)[.,](?=\d)/g, '$1' + separator);
}
