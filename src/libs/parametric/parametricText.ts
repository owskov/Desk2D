import type { CadDocument, CadEntity, ParametricConstraint } from '../core/types';
import { readAppLanguage, type AppLanguage } from '../core/i18n';
import { evalParamExpr, resolveParameters } from './expressions';

/**
 * Plain-language (English / Danish) names, descriptions and messages for parametric constraints.
 * Engine logs default to the user's UI language (`readAppLanguage()`), UI components pass their `uiLang`.
 */

type Kind = ParametricConstraint['kind'];

export const CONSTRAINT_KIND_NAMES: Record<AppLanguage, Record<Kind, string>> = {
  en: {
    horizontal: 'Horizontal',
    vertical: 'Vertical',
    parallel: 'Parallel',
    perpendicular: 'Perpendicular',
    coincident: 'Join points',
    collinear: 'Collinear',
    concentric: 'Concentric',
    tangent: 'Tangent',
    equal: 'Equal size',
    symmetric: 'Symmetric',
    smooth: 'Smooth join',
    fix: 'Fixed',
    distance: 'Length / distance',
    horizontalDist: 'Horizontal distance',
    verticalDist: 'Vertical distance',
    radius: 'Radius',
    diameter: 'Diameter',
    angle: 'Angle',
  },
  da: {
    horizontal: 'Vandret',
    vertical: 'Lodret',
    parallel: 'Parallel',
    perpendicular: 'Vinkelret',
    coincident: 'Saml punkter',
    collinear: 'På linje',
    concentric: 'Samme centrum',
    tangent: 'Tangent',
    equal: 'Lige store',
    symmetric: 'Symmetrisk',
    smooth: 'Glat overgang',
    fix: 'Fast (låst)',
    distance: 'Længde / afstand',
    horizontalDist: 'Vandret afstand',
    verticalDist: 'Lodret afstand',
    radius: 'Radius',
    diameter: 'Diameter',
    angle: 'Vinkel',
  },
};

export const CONSTRAINT_KIND_HELP: Record<AppLanguage, Record<Kind, string>> = {
  en: {
    horizontal: 'Makes a line horizontal.',
    vertical: 'Makes a line vertical.',
    parallel: 'Turns the 2nd line parallel to the 1st.',
    perpendicular: 'Turns the 2nd line to 90° against the 1st.',
    coincident: 'Joins two end points into one corner.',
    collinear: 'Puts the 2nd line on the same straight line as the 1st.',
    concentric: 'Gives two circles/arcs the same centre.',
    tangent: 'Makes a line or circle touch a circle in exactly one point.',
    equal: 'Makes two lines equally long or two circles equally big.',
    symmetric: 'Mirrors two objects about a centre line (3rd pick, or Enter for the midpoint).',
    smooth: 'Joins a line and an arc/spline without a kink.',
    fix: 'Locks an object where it is, so the solver never moves it. With GCFIX, click near an end to lock only that point.',
    distance: 'Locks a length or the distance between two points.',
    horizontalDist: 'Locks the horizontal (X) distance, e.g. edge to hole centre.',
    verticalDist: 'Locks the vertical (Y) distance.',
    radius: 'Locks the radius of a circle or arc.',
    diameter: 'Locks the diameter of a circle.',
    angle: 'Locks the angle of a line, or between two lines.',
  },
  da: {
    horizontal: 'Gør en streg vandret.',
    vertical: 'Gør en streg lodret.',
    parallel: 'Drejer 2. streg parallel med 1. streg.',
    perpendicular: 'Drejer 2. streg 90° på 1. streg.',
    coincident: 'Samler to endepunkter til ét hjørne.',
    collinear: 'Lægger 2. streg på samme rette linje som 1.',
    concentric: 'Giver to cirkler/buer samme centrum.',
    tangent: 'Får en streg eller cirkel til at røre en cirkel i præcis ét punkt.',
    equal: 'Gør to streger lige lange eller to cirkler lige store.',
    symmetric: 'Spejler to objekter om en midterlinje (3. klik, eller Enter for midten).',
    smooth: 'Samler en streg og en bue/spline uden knæk.',
    fix: 'Låser et objekt, så solveren aldrig flytter det. Med GCFIX: klik nær et endepunkt for kun at låse det punkt.',
    distance: 'Låser en længde eller afstanden mellem to punkter.',
    horizontalDist: 'Låser den vandrette (X) afstand, fx kant til hulcentrum.',
    verticalDist: 'Låser den lodrette (Y) afstand.',
    radius: 'Låser radius på en cirkel eller bue.',
    diameter: 'Låser diameteren på en cirkel.',
    angle: 'Låser vinklen på en streg eller mellem to streger.',
  },
};

const MESSAGES: Record<AppLanguage, Record<string, string>> = {
  en: {
    autoNone: 'No new constraints needed — the selection is already described (or nothing lines up exactly).',
    autoConflict: 'The found constraints conflict with existing constraints; nothing was added.',
    autoApplied: 'Added {n} constraint(s) and solved ({implied} implied/duplicate ones skipped).',
    autoFloatingRounds:
      '{n} circle(s) are not tied to the outline — Auto Constrain never guesses positions. Use Horizontal/Vertical Distance from an edge to the centre.',
    delPrompt:
      'DELCONSTRAINT: Click the objects whose constraints you want to remove (Enter when done) — or type ALL to delete all {n} constraints:',
    delNothing: 'DELCONSTRAINT: The drawing has no constraints.',
    delAllConfirmPrompt: 'DELCONSTRAINT: Delete ALL {n} constraints in the drawing? Type YES to confirm (Enter/Esc cancels):',
    delAllDone: 'DELCONSTRAINT: Deleted all {n} constraints (Ctrl+Z restores them).',
    delSome: 'DELCONSTRAINT: Removed {n} constraint(s) from {m} object(s).',
    delNone: 'DELCONSTRAINT: The selected objects have no constraints.',
    delCancelled: 'DELCONSTRAINT: Cancelled — nothing deleted.',
    conflictWith: 'Cannot satisfy this together with: {list}.',
    conflictFix: 'Remove one of them, or change the value.',
    conflictBetween: 'These constraints contradict each other: {list}.',
    rolledBack: 'The drawing was left unchanged.',
    fixedBlocks: '{what} is Fixed (locked) — the solver may not move it. Remove the Fixed lock or dimension another object.',
    unstable: 'The constraints cannot all be satisfied at once with this value (the shape would collapse or jump).',
    redundantSkip: 'Already determined by existing constraints — nothing added.',
    dofNone: 'No constraints in the drawing.',
    dofSummary: '{full} fully defined · {under} can still move · {over} over-defined.',
    dofUnder: 'Can still move: {list}.',
    dofOver: 'Over-defined / in conflict: {list}.',
    dofMarked: 'Marked on the canvas: {what}.',
    dofWhatOver: 'the over-defined objects (red)',
    dofWhatUnder: 'the objects that can still move (light blue)',
    dcValue: '{cmd} ({label}): type a number, a variable (e.g. width) or a formula (width/2) <{val}> — Enter keeps it:',
    dcValueOrSecond: '{cmd} ({label}): type a number, a variable (e.g. width) or a formula <{val}>, or click a second object:',
    dcSecond: '{cmd}: click the second object for {label}:',
    gcFirst: '{cmd}: select the first object for {label}:',
    gcSecond: '{cmd}: select the second object for {label}:',
    gcNext: '{cmd}: select the first object for the next {label} (Esc/Enter to finish):',
    lockChip: 'Keep {val}',
    gcClickOne: '{cmd}: click an object to make it {label} (Esc/Enter to finish):',
    dcFirst: '{cmd}: click the first object for {label}:',
    dcCircle: '{cmd}: click a circle or arc for {label}:',
    gcFixClick: '{cmd}: click near an end to lock only that point, or elsewhere on an object to lock all of it (Esc/Enter to finish):',
    dofLegend: 'Colours: green = fully defined · light blue = can still move · red = over-defined.',
  },
  da: {
    autoNone: 'Ingen nye bindinger nødvendige — markeringen er allerede beskrevet (eller intet flugter præcist).',
    autoConflict: 'De fundne bindinger er i konflikt med eksisterende bindinger; intet blev tilføjet.',
    autoApplied: 'Tilføjede {n} binding(er) og regnede om ({implied} overflødige/dubletter sprunget over).',
    autoFloatingRounds:
      '{n} cirkel/cirkler er ikke bundet til omridset — Auto-bind gætter aldrig positioner. Brug Vandret/Lodret afstand fra en kant til centrum.',
    delPrompt:
      'DELCONSTRAINT: Klik på de objekter, hvis bindinger skal fjernes (Enter når du er færdig) — eller skriv ALLE for at slette alle {n} bindinger:',
    delNothing: 'DELCONSTRAINT: Tegningen har ingen bindinger.',
    delAllConfirmPrompt: 'DELCONSTRAINT: Slet ALLE {n} bindinger i tegningen? Skriv JA for at bekræfte (Enter/Esc fortryder):',
    delAllDone: 'DELCONSTRAINT: Slettede alle {n} bindinger (Ctrl+Z henter dem igen).',
    delSome: 'DELCONSTRAINT: Fjernede {n} binding(er) fra {m} objekt(er).',
    delNone: 'DELCONSTRAINT: De valgte objekter har ingen bindinger.',
    delCancelled: 'DELCONSTRAINT: Fortrudt — intet slettet.',
    conflictWith: 'Kan ikke opfyldes sammen med: {list}.',
    conflictFix: 'Fjern en af dem, eller ret værdien.',
    conflictBetween: 'Disse bindinger modsiger hinanden: {list}.',
    rolledBack: 'Tegningen er uændret.',
    fixedBlocks: '{what} er Fast (låst) — solveren må ikke flytte den. Fjern låsen eller sæt målet på et andet objekt.',
    unstable: 'Bindingerne kan ikke opfyldes samtidig med denne værdi (formen ville klappe sammen eller springe).',
    redundantSkip: 'Er allerede bestemt af eksisterende bindinger — intet tilføjet.',
    dofNone: 'Ingen bindinger i tegningen.',
    dofSummary: '{full} helt bestemt · {under} kan stadig flytte sig · {over} overbestemt.',
    dofUnder: 'Kan stadig flytte sig: {list}.',
    dofOver: 'Overbestemt / i konflikt: {list}.',
    dofMarked: 'Markeret på tegningen: {what}.',
    dofWhatOver: 'de overbestemte objekter (røde)',
    dofWhatUnder: 'de objekter, der stadig kan flytte sig (lyseblå)',
    dcValue: '{cmd} ({label}): skriv et tal, en variabel (fx bredde) eller en formel (bredde/2) <{val}> — Enter beholder den:',
    dcValueOrSecond: '{cmd} ({label}): skriv et tal, en variabel (fx bredde) eller en formel <{val}>, eller klik på et objekt mere:',
    dcSecond: '{cmd}: klik på det andet objekt til {label}:',
    gcFirst: '{cmd}: vælg det første objekt til {label}:',
    gcSecond: '{cmd}: vælg det andet objekt til {label}:',
    gcNext: '{cmd}: vælg det første objekt til næste {label} (Esc/Enter afslutter):',
    lockChip: 'Behold {val}',
    gcClickOne: '{cmd}: klik på et objekt for at gøre det {label} (Esc/Enter afslutter):',
    dcFirst: '{cmd}: klik på det første objekt til {label}:',
    dcCircle: '{cmd}: klik på en cirkel eller bue til {label}:',
    gcFixClick: '{cmd}: klik nær et endepunkt for kun at låse det punkt, eller et andet sted på objektet for at låse det hele (Esc/Enter afslutter):',
    dofLegend: 'Farver: grøn = helt bestemt · lyseblå = kan stadig flytte sig · rød = overbestemt.',
  },
};

export function paramLang(lang?: AppLanguage): AppLanguage {
  return lang ?? readAppLanguage();
}

export function paramMsg(key: string, vars?: Record<string, string | number>, lang?: AppLanguage): string {
  const l = paramLang(lang);
  let text = MESSAGES[l][key] ?? MESSAGES.en[key] ?? key;
  if (vars) for (const [k, v] of Object.entries(vars)) text = text.split(`{${k}}`).join(String(v));
  return text;
}

export function constraintKindName(kind: Kind, lang?: AppLanguage): string {
  return CONSTRAINT_KIND_NAMES[paramLang(lang)][kind] ?? kind;
}

export function constraintKindHelp(kind: Kind, lang?: AppLanguage): string {
  return CONSTRAINT_KIND_HELP[paramLang(lang)][kind] ?? '';
}

function fmt(n: number, prec = 2): string {
  return String(Number(n.toFixed(Math.max(0, Math.min(6, prec)))));
}

/** Short, human description of an entity, e.g. "Line 120" / "Linje 120", "Circle Ø8" / "Cirkel Ø8". */
export function describeEntity(e: CadEntity | undefined, lang?: AppLanguage, prec = 2): string {
  const da = paramLang(lang) === 'da';
  if (!e) return da ? '(slettet objekt)' : '(deleted object)';
  switch (e.type) {
    case 'line':
      return `${da ? 'Linje' : 'Line'} ${fmt(Math.hypot(e.p2.x - e.p1.x, e.p2.y - e.p1.y), prec)}`;
    case 'circle':
      return `${da ? 'Cirkel' : 'Circle'} Ø${fmt(e.radius * 2, prec)}`;
    case 'arc':
      return `${da ? 'Bue' : 'Arc'} R${fmt(e.radius, prec)}`;
    case 'polyline':
      return `${da ? 'Polylinje' : 'Polyline'} (${e.vertices.length} ${da ? 'pkt.' : 'pts'})`;
    case 'point':
      return da ? 'Punkt' : 'Point';
    case 'ellipse':
      return da ? 'Ellipse' : 'Ellipse';
    case 'spline':
      return 'Spline';
    default:
      return e.type;
  }
}

/** "Vandret · Linje 120" / "Længde = bredde (150) · Linje 150". */
export function describeConstraint(c: ParametricConstraint, doc: CadDocument, lang?: AppLanguage): string {
  const l = paramLang(lang);
  const byId = new Map(doc.entities.map((e) => [e.id, e]));
  const objects = [...new Set(c.entityIds)].map((id) => describeEntity(byId.get(id), l, doc.settings.precision)).join(' + ');
  const pointNote =
    c.kind === 'fix' && c.anchorPoints?.length ? (l === 'da' ? ' (kun ét punkt)' : ' (one point only)') : '';
  return `${constraintKindName(c.kind, l)}${pointNote}${constraintValueText(c, doc)} · ${objects}`;
}

/** " = 150" or " = bredde (150)" for dimensional constraints, "" otherwise. */
export function constraintValueText(c: ParametricConstraint, doc: CadDocument): string {
  if (c.category !== 'dimensional') return '';
  const unit = c.kind === 'angle' ? '°' : '';
  const expr = c.expression?.trim() || c.parameterName?.trim();
  const values = resolveParameters(doc.parameters ?? []).values;
  const evaluated = expr ? evalParamExpr(expr, values) : c.targetValue ?? null;
  const prec = doc.settings.precision;
  if (expr && Number.isFinite(Number(expr))) return ` = ${fmt(Number(expr), prec)}${unit}`;
  if (expr) return ` = ${expr}${evaluated !== null && Number.isFinite(evaluated) ? ` (${fmt(evaluated, prec)}${unit})` : ''}`;
  return c.targetValue !== undefined ? ` = ${fmt(c.targetValue, prec)}${unit}` : '';
}
