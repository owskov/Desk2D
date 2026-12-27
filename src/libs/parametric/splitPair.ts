import type { CadEntity } from '../core/types';
import { resolveCoincidentPointIndices } from './solver';

export function resolveSplitPair(a: CadEntity, b: CadEntity, center: boolean): [number, number] {
  return resolveCoincidentPointIndices(a, b, undefined, undefined, undefined, center);
}
