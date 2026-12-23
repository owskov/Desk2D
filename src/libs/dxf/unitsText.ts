/**
 * The DXF/DWG readers' unit messages in the UI language (pure, no reader import).
 *
 * The readers keep writing English into `doc.settings` (it is saved and read by MCP and tests). These helpers
 * read that text back and build the same sentence from the `units::` catalog keys when it is shown.
 */
import { trFmt, type AppLanguage } from '../core/i18n';

export const UNITS_CTX = 'units';

const KEYS = new Set<string>();
const key = (k: string): string => {
  KEYS.add(k);
  return k;
};

function unitsText(k: string, lang: AppLanguage, vars: Record<string, string | number> = {}): string {
  return trFmt(k, vars, lang, UNITS_CTX);
}

/** The unit names `unsupportedInsunitsReason` writes, plus its fallback "code N". */
const UNIT_NAME_KEYS = new Set(
  [
    'miles', 'kilometres', 'microinches', 'mils', 'yards', 'ångström', 'nanometres', 'micrometres', 'decimetres',
    'decametres', 'hectometres', 'gigametres', 'astronomical units', 'light years', 'parsecs',
  ].map(key),
);
const UNIT_CODE = key('code {code}');

const UNSUPPORTED = key(
  'The {format} declares its units as {unit} ($INSUNITS {code}), which Desk2D cannot convert — re-export it in mm, cm, m, inch or feet. Nothing was changed.',
);
const UNSUPPORTED_ON_OPEN = key(
  'Warning: "{file}" — The {format} declares its units as {unit} ($INSUNITS {code}), which Desk2D cannot convert — re-export it in mm, cm, m, inch or feet. Laser Cleanup asks you to resolve the unit declaration.',
);
const DWG_INCHES = key('Units not declared by INSUNITS — read as inches from LUNITS; check the size before cutting.');
const DWG_MM = key('The DWG does not declare units — read as millimetres; check the size before cutting.');
const DXF_ASSUMED = key('The DXF does not declare units — read as {units}; check the size before cutting.');
const DXF_INFERRED = key('units not declared by $INSUNITS — read as {units} from $MEASUREMENT/$LUNITS; check the size before cutting');

function unitName(name: string, lang: AppLanguage): string {
  const code = /^code (-?\d+)$/.exec(name);
  if (code) return unitsText(UNIT_CODE, lang, { code: code[1] });
  return UNIT_NAME_KEYS.has(name) ? unitsText(name, lang) : name;
}

const DECLARES = String.raw`The (DXF|DWG) declares its units as (.+?) \(\$INSUNITS (-?\d+)\), which Desk2D cannot convert — re-export it in mm, cm, m, inch or feet\.`;
const RE_UNSUPPORTED = new RegExp(`^${DECLARES} Nothing was changed\\.$`);
const RE_ON_OPEN = new RegExp(`^Warning: "(.*)" — ${DECLARES} Laser Cleanup asks you to resolve the unit declaration\\.$`, 's');
const RE_DXF_ASSUMED = /^The DXF does not declare units — read as (\S+); check the size before cutting\.$/;
const RE_DXF_INFERRED = /^units not declared by \$INSUNITS — read as (\S+) from \$MEASUREMENT\/\$LUNITS; check the size before cutting$/;

/** A reader unit message in `lang`. Any other text is returned unchanged. Unit symbols (mm, in…) stay as written. */
export function readerUnitsMessage(text: string, lang: AppLanguage): string {
  if (lang === 'en' || !text) return text;
  if (text === DWG_INCHES || text === DWG_MM) return unitsText(text, lang);
  let m = RE_UNSUPPORTED.exec(text);
  if (m) return unitsText(UNSUPPORTED, lang, { format: m[1], unit: unitName(m[2], lang), code: m[3] });
  m = RE_DXF_ASSUMED.exec(text);
  if (m) return unitsText(DXF_ASSUMED, lang, { units: m[1] });
  m = RE_DXF_INFERRED.exec(text);
  if (m) return unitsText(DXF_INFERRED, lang, { units: m[1] });
  return text;
}

/** The history line App writes when a drawing with unsupported declared units is opened, or null. */
export function readerUnitsHistoryLine(line: string, lang: AppLanguage): string | null {
  if (lang === 'en' || !line.startsWith('Warning: "')) return null;
  const m = RE_ON_OPEN.exec(line);
  return m ? unitsText(UNSUPPORTED_ON_OPEN, lang, { file: m[1], format: m[2], unit: unitName(m[3], lang), code: m[4] }) : null;
}

/** Every catalog key of this module, without the `units::` prefix. */
export function readerUnitsTextKeys(): string[] {
  return [...KEYS];
}
