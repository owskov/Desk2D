import type { BlockDefinition } from './types';
import type { DimDecimalSeparator } from './dimDecimalSeparator';

// Include palette conflict suffixes, but leave the historic fieldless symbol alone.
export function isSurfaceFinish(block: BlockDefinition | undefined): boolean {
  return !!block?.attDefs && /^SURFACE-FINISH(?:-ANY|-KEEP)?(?:_\d+)?$/i.test(block.name)
    && block.attDefs.some(a => a.tag === 'ROUGHNESS');
}

export function roughnessText(value: string, separator: DimDecimalSeparator = '.'): string {
  return value.replace(/(\d)[.,](?=\d)/g, '$1' + separator);
}
