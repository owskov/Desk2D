import type { CadDocument } from './types';

// maal-paa-valgt-lag-01: the layer chosen for new dimensions travels as the drawing variable DIMLAYER. Measured in
// AutoCAD LT 2027's console: the value is kept in the drawing, in DXF and DWG as a DICTIONARYVAR object named DIMLAYER
// in the AcDbVariableDictionary of the named object dictionary (100 DictionaryVariables, 280 0, 1 value). "." means
// the current layer; a drawing that never set it has no entry. Desk2D's Automatic writes no entry.

export const VARIABLE_DICTIONARY = 'AcDbVariableDictionary';
export const DIM_LAYER_VARIABLE = 'DIMLAYER';
const MAX_LAYER_NAME = 255;

/** DIMLAYER from a file's dictionaries (handle → entries) and DICTIONARYVAR values (handle → value), if set. */
export function fileDimLayer(
  dictionaries: ReadonlyMap<string, ReadonlyArray<readonly [string, string]>>,
  variables: ReadonlyMap<string, string>,
  decode: (raw: string) => string = (raw) => raw,
): string | undefined {
  for (const entries of dictionaries.values()) {
    const varDict = entries.find(([name]) => name.toLowerCase() === VARIABLE_DICTIONARY.toLowerCase());
    if (!varDict) continue;
    const ref = dictionaries.get(varDict[1])?.find(([name]) => name.toUpperCase() === DIM_LAYER_VARIABLE);
    const raw = ref ? variables.get(ref[1]) : undefined;
    const value = raw === undefined ? '' : decode(raw.trim()).slice(0, MAX_LAYER_NAME);
    return value || undefined;
  }
  return undefined;
}

/** The DIMLAYER value to write, or null for Automatic (no entry). */
export function dimLayerToWrite(doc: CadDocument): string | null {
  const value = doc.settings.dimLayer?.trim();
  return value ? value.slice(0, MAX_LAYER_NAME) : null;
}
