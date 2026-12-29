import { trFmt, trUi, hasUiKey, type AppLanguage } from './i18n';
import { LENGTHEN_EXACT_LOG_LINES } from './lengthenText';

// #297: the fixed English result lines the command runner writes ("<CMD>: …") are shown in the UI language in the
// command history and the outcome bar. The engine keeps writing English, so scripts, MCP and tests read the same
// text. Command names and the options and keywords the user types (FREEZE, Show/Delete/Keep, R/F/A/S) stay;
// numbers, units and names users gave (layers, blocks, patterns) are copied unchanged into the {placeholders}.
// Lines with a count get a singular and a plural key.

type Fill = (value: string, lang: AppLanguage) => string;
export type Template = readonly [RegExp, string | ((m: RegExpExecArray) => string), readonly string[], Readonly<Record<string, Fill>>?];

export const NUM = '(-?\\d+(?:\\.\\d+)?(?:e[+-]?\\d+)?)';
const re = (source: string, flags = '') => new RegExp(`^${source}$`, flags);
const one = (n: string, singular: string, plural: string) => (n === '1' ? singular : plural);

/** "(removed 2 invalidated constraint(s))" and its PEDIT variants, as a translated fragment. */
const removedFragment = (kind: 'invalidated' | 'replaced' | 'joined'): Fill => (n, lang) => {
  const [singular, plural] = {
    invalidated: ['removed 1 invalidated constraint', 'removed {count} invalidated constraints'],
    replaced: ['removed 1 constraint on replaced vertices', 'removed {count} constraints on replaced vertices'],
    joined: ['removed 1 constraint on joined entities', 'removed {count} constraints on joined entities'],
  }[kind];
  return trFmt(one(n, singular, plural), { count: n }, lang, 'log');
};
const REMOVED = ' \\(removed (\\d+) invalidated constraint\\(s\\)\\)';

const LINES: ReadonlySet<string> = new Set([
  'TEXTSCR: Expanded Command History opened (press F2 or type GRAPHSCR to close).',
  'GRAPHSCR: Returned to Graphics Screen (press F2 or type TEXTSCR to reopen).',
  'LAYON: All layers turned On and Thawed.',
  'PLACETABLE: Nothing to place.',
  'PLACETABLE: Cancelled — no table placed.',
  'PLACETABLE: Click on the canvas or type x,y for the top-left corner (Esc cancels).',
  'PLACEBLOCK: Switch to Model Space before placing blocks or symbols.',
  'PLACEBLOCK: Skipped — OSNAP pulled this click onto an identical symbol already there. Zoom in, or press F3 to turn OSNAP off.',
  'PLACEBLOCK: Kept current rotation.',
  'PLACEBLOCK: Kept current scale.',
  'PLACEBLOCK: Cancelled.',
  'PLACEBLOCK: Click on the canvas or type x,y. R = rotate 90°, F = flip, A = angle, S = scale, Enter/Esc = done.',
  'LIST: No object here. Drag a box or type W for two corners.',
  'LIST: Select at least one object. Esc cancels.',
  'SUBTRACT: That is the shape you cut FROM (picked first). Click the hole(s), or Esc to start over.',
  'CIRCLE (TTR): Click a line, circle, or arc.',
  'CIRCLE (TTR): Could not resolve tangent geometry.',
  'CIRCLE: Radius/diameter must be greater than 0.',
  'DONUT: Inside diameter must be 0 or greater.',
  'DONUT: Outside diameter must be greater than 0.',
  'ARC (Continue): No previous line or arc to continue from.',
  'ARC (Continue): Could not construct tangent arc to point.',
  'ARC (SER): Radius too small for chord distance.',
  'RECTANG: Width and height must be greater than 0.',
  'POLYGON: Edge length must be > 0.',
  'POLYGON: Enter a whole number of sides from 3 to 128.',
  'ELLIPSE: Major and minor axis radii must be greater than 0.',
  'ELLIPSE: Arc is already on. Click the center, or type E to start from an axis end.',
  'ELLIPSE: The end angle must differ from the start angle.',
  'ELLIPSE: Axis endpoint cleared.',
  'MLINE: Wall width must be a positive number.',
  'PLINE: Place at least 3 points to close the polyline.',
  'PLINE: Click a point or enter coordinates, e.g. 10,20.',
  'PLINE: Line mode is already on. Type C to close.',
  'PLINE: Line mode is already on. Click the next point.',
  'PLINE: Arc mode is already on. Type L for lines or C to close.',
  'PLINE: Arc mode is already on. Type L for lines.',
  'PLINE: Zero-length segment ignored — specify a distinct next point.',
  'PLINE: Enter a width of 0 or more.',
  'EXPLODE: The polyline width is not kept; lines and arcs have no width.',
  'PLINE: Enter a radius greater than 0.',
  'PLINE: Enter an included angle between -360 and 360, not 0.',
  'PLINE: The center must be away from the current point.',
  'PLINE: Pick the second point away from the current point.',
  'PLINE: That endpoint is more than twice the radius away. Pick a nearer point or type R for a larger radius.',
  'PLINE: The three points are on one line. Pick an end point off that line.',
  'PLINE: Radius, Center, Angle and Second point are arc choices. Type A for arc first.',
  'SPLINE: Fit point ignored — it is the same as the previous point.',
  'XLINE: Pick a through point away from the first point.',
  'RAY: Pick a through point away from the start point.',
  'M2P: Mid Between 2 Points — pick or type two points.',
  'FROM: Pick base point, then enter relative offset @dx,dy.',
  'ROTATE: Pick a different second point to define a direction.',
  'ROTATE: Pick a direction away from the base point.',
  'ROTATE: Pick the first reference point, or type the reference angle in degrees.',
  'ROTATE: Pick the second reference point, or type the reference angle in degrees.',
  'ROTATE: Copy mode active (originals will be preserved).',
  'ROTATE: Pick the base point. Esc cancels.',
  'ROTATE: Click a direction or enter the new absolute angle. Esc cancels.',
  'ROTATE: Click a direction or enter a relative angle. Esc cancels.',
  'SCALE: Pick a point away from the base point.',
  'SCALE: Pick two different points.',
  'SCALE: Length must be greater than 0.',
  'SCALE: Pick the first reference point, or enter the reference length.',
  'SCALE: Pick the second reference point, or enter the reference length.',
  'SCALE: Enter the new length, click from the base point, or choose Points (P).',
  'SCALE: Pick the first point of the new length.',
  'SCALE: Pick the second point of the new length.',
  'SCALE: First reference point cleared.',
  'SCALE: Reference length cleared.',
  'SCALE: Returned to scale factor.',
  'SCALE: Returned to new length.',
  'SCALE: First point of new length cleared.',
  'SCALE: Base point cleared.',
  'SCALE: Copy mode active (originals will be preserved).',
  'SCALE: Scale factor must be greater than 0.',
  'EXTEND: This is a block. Edit the block or use EXPLODE first.',
  'OFFSET: This is a block. Edit the block or use EXPLODE first.',
  'TRIM: This is a block. Edit the block or use EXPLODE first.',
  'OFFSET: No object at click point.',
  'OFFSET: Cannot offset this entity or distance too large.',
  'OFFSET: Source shape crosses itself — offset skipped.',
  'OFFSET: No room left at this distance.',
  'TRIM: No object here — click a segment to trim.',
  'TRIM: No object here — click a curve as the cutting boundary.',
  'TRIM: Selection confirmed. Click the segment to trim.',
  'EXTEND: Selection confirmed. Click near an open end.',
  'TRIM: All objects are already cutting edges — click the segment to trim (Esc cancels).',
  'TRIM: Pick a curve as the cutting boundary.',
  'TRIM: Cutting boundary set — click the segment to trim.',
  'TRIM: Click a different object to trim against the boundary.',
  'TRIM: Object is on a locked layer.',
  'TRIM: Parametric FIX constraint prevents trimming anchored object.',
  'TRIM: This object cannot be trimmed — click a line, arc, circle, ellipse, polyline, or spline.',
  'TRIM: A closed curve needs two cutting intersections.',
  'TRIM: Chosen boundary does not cross this object.',
  'TRIM: Trimming ELLIPSE entities is not supported directly — use ELLIPSEARC or edit via grips.',
  'TRIM: No cutting intersections found on clicked entity.',
  'TRIM: Rejected because retained parametric constraints could not be satisfied.',
  'TRIM: Trimmed object.',
  'TRIM: Split object into 2 pieces.',
  'TRIM: Opened closed curve.',
  'TRIM: Trimmed to chosen boundary.',
  'TRIM: Nothing along the drag could be trimmed.',
  'EXTEND: No object here — click near the end of an open curve to extend.',
  'EXTEND: No object here — click a curve as the boundary.',
  'EXTEND: All objects are already boundaries — click near an open end to extend (Esc cancels).',
  'EXTEND: Pick a curve as the boundary.',
  'EXTEND: Boundary set — click near an open end to extend.',
  'EXTEND: Click a different object to extend to the boundary.',
  'EXTEND: Object is on a locked layer.',
  'EXTEND: Parametric FIX constraint prevents extending anchored object.',
  'EXTEND: Closed objects have no open end to extend.',
  'EXTEND: This object cannot be extended — click an open line, arc, ellipse arc, polyline, or spline.',
  'EXTEND: This end does not reach the chosen boundary.',
  'EXTEND: No boundary edge found along extension path.',
  'EXTEND: Rejected because retained parametric constraints could not be satisfied.',
  'EXTEND: Extended object to boundary.',
  'EXTEND: Extended to chosen boundary.',
  'EXTEND: Nothing along the drag could be extended.',
  'FILLET: Object is on a locked layer.',
  'FILLET (Polyline): Click a Polyline to round all corners.',
  'FILLET (Polyline): Parametric FIX constraint prevents filleting anchored polyline.',
  'FILLET (Polyline): Rejected because retained parametric constraints could not be satisfied.',
  'FILLET: Click a Line, Arc, or Circle entity (or choose Polyline option).',
  'FILLET: Already selected. Pick a different line, arc, or circle.',
  'FILLET: Parametric FIX constraint prevents filleting anchored line.',
  'FILLET: Parametric FIX constraint prevents filleting anchored object.',
  'FILLET: Rejected because retained parametric constraints could not be satisfied.',
  'FILLET: Select two lines, arcs, or circles, or choose Polyline option.',
  'FILLET: Radius 0 cannot make a sharp corner on a circle — set a radius greater than 0.',
  'FILLET: The arcs already meet — nothing changed.',
  'FILLET: Sharp corner created.',
  'FILLET (Polyline): No rounded corners to make sharp — polyline unchanged.',
  // FILLET / CHAMFER on two edges of one polyline, and Esc after the first pick (bank-f-049).
  'FILLET: Pick a straight edge of the polyline.',
  'FILLET: Pick a second edge of the same polyline.',
  'FILLET: Pick an edge that meets the first one at a corner.',
  'FILLET: First pick cleared. Press Esc again to leave FILLET.',
  'CHAMFER: Pick a straight edge of the polyline.',
  'CHAMFER: Pick a second edge of the same polyline.',
  'CHAMFER: Pick an edge that meets the first one at a corner.',
  'CHAMFER: The corner is already sharp — nothing changed.',
  'CHAMFER: First pick cleared. Press Esc again to leave CHAMFER.',
  'CHAMFER: Object is on a locked layer.',
  'CHAMFER: Please click a Line entity.',
  'CHAMFER: Parametric FIX constraint prevents chamfering anchored line.',
  'CHAMFER: Lines are parallel.',
  'CHAMFER: Rejected because retained parametric constraints could not be satisfied.',
  'STRETCH: No stretchable vertices inside crossing window. Drag a crossing window over vertices to stretch.',
  'BREAK: Object is on a locked layer.',
  'BREAK: Select a line, polyline, circle, or arc.',
  'BREAK: Select a line, polyline, circle, arc, ellipse, or spline.',
  'BREAK: Pick two different points farther apart on the closed curve.',
  'BREAK: Parametric FIX constraint prevents breaking anchored object.',
  'BREAK: Object unchanged. Pick two different points or split between the endpoints.',
  'BREAK: Select one object at a time — click the object to break.',
  'AREA: Click a closed circle, polyline, ellipse, region or hatch.',
  'AREA: Object is not a closed boundary.',
  'AREA: Pick at least three corners before pressing Enter, or Esc to cancel.',
  'MEASUREGEOM: Done.',
  'MEASUREGEOM (Radius): Click a circle, arc or curved segment.',
  'MEASUREGEOM (Radius): That polyline segment is straight. Click a circle, arc or curved segment.',
  'MEASUREGEOM (Angle): Click a line, polyline segment or arc, or choose Vertex (V).',
  'MEASUREGEOM (Angle): Pick two points distinct from the vertex.',
  'LENGTHEN: Object is on a locked layer.',
  'LENGTHEN: Parametric FIX constraint prevents lengthening anchored object.',
  'LENGTHEN: Click a Line or Arc.',
  'LENGTHEN: Click an open line, arc, polyline, or spline.',
  'LENGTHEN: Closed objects cannot be lengthened — use BREAK first to open it.',
  'LENGTHEN: New length must be greater than zero.',
  'LENGTHEN: Arc cannot be lengthened to a full circle.',
  'LENGTHEN: This spline cannot be lengthened accurately and was left unchanged.',
  'LENGTHEN: Rejected because retained parametric constraints could not be satisfied.',
  ...LENGTHEN_EXACT_LOG_LINES,
  'CENTERMARK: Click a circle or arc, including one in a block.',
  'CENTERMARK: Added center cross lines.',
  'CENTERLINE: Click a line or straight polyline segment, including one in a block.',
  'CENTERLINE: Added centerline bisector.',
  'DIMARC: Click an Arc entity.',
  'DIMARC: That polyline segment is straight. Click an arc or a curved segment.',
  'DIMARC: That region edge is straight. Click a curved edge or a rounded corner, or use DIMLINEAR.',
  'DIMARC: You clicked inside the region, not on a curved edge. Click directly on a curved outer edge or a rounded corner.',
  'DIMARC: That curve is not circular (e.g. an ellipse, spline or stretched edge). Click a circular arc or rounded corner, or measure it with DIMLINEAR.',
  'DIMARC: A straight line has no arc length. Click an arc or a rounded corner, or use DIMLINEAR.',
  'DIMARC: A full circle has no arc endpoints. Click an open arc or a rounded corner, or use DIMDIAMETER.',
  'AUDIT: Kept the objects — nothing deleted.',
  'AUDIT: Type Show, Delete or Keep (Enter = Show).',
  'AUDIT: Nothing deleted — the listed objects are gone or now on locked layers.',
  'BLOCK: Cancelled (select at least 1 object to create a block).',
  'PEDIT: Parametric FIX constraint prevents modifying anchored polyline.',
  'PEDIT: Polyline is already closed.',
  'PEDIT: Polyline is already open.',
  'PEDIT: Operation rejected because retained parametric constraints could not be satisfied.',
  'PEDIT: Polyline closed.',
  'PEDIT: Polyline opened.',
  'PEDIT: Applied circular arc Fit curve to polyline.',
  'PEDIT: Parametric FIX constraint prevents smoothing anchored polyline.',
  'PEDIT: Smoothed polyline using Chaikin Spline subdivision.',
  'PEDIT: Decurved polyline (removed arc bulges).',
  'PEDIT: Parametric FIX constraint prevents joining anchored polyline.',
  'PEDIT: No touching segments found to join.',
  'PEDIT: Joined touching segments into polyline.',
]);

const hatchDetail: Fill = (flag, lang) => trUi(flag === 'gap' ? 'HATCH detail: gap-bridged' : 'HATCH detail: associative', lang, 'log');

const TEMPLATES: readonly Template[] = [
  [/^PLINE: "(.+?)" is not a choice here\. Type (.+), or click a point or enter coordinates, e\.g\. 10,20\.$/, 'PLINE: "{input}" is not a choice here. Type {keys}, or click a point or enter coordinates, e.g. 10,20.', ['input', 'keys']],
  [/^(ORTHO|GRID|SNAP|POLAR|OSNAP|OTRACK|DYNMODE|LWT): (ON|OFF)\.$/, (m) => `{cmd}: ${m[2]}.`, ['cmd']],
  [/^(ORTHO|POLAR): ON \((ORTHO|POLAR) OFF\)\.$/, '{cmd}: ON ({other} OFF).', ['cmd', 'other']],
  [/^POLAR: ON \((\d+)°, ORTHO OFF\)\.$/, 'POLAR: ON ({deg}°, ORTHO OFF).', ['deg']],
  [/^POLAR: ON \((\d+)°\)\.$/, 'POLAR: ON ({deg}°).', ['deg']],
  [/^POLAR: (\d+)°\.$/, 'POLAR: {deg}°.', ['deg']],
  [/^LAYISO: Isolated layer (".*")\.$/s, 'LAYISO: Isolated layer {name}.', ['name']],
  [/^LAYOFF: Turned off layer (".*")\.$/s, 'LAYOFF: Turned off layer {name}.', ['name']],
  [/^PURGE: Removed (\d+) unused layer\(s\) and (\d+) unused block\(s\)\.$/,
    (m) => `PURGE: Removed ${one(m[1], '1 unused layer', '{layers} unused layers')} and ${one(m[2], '1 unused block', '{blocks} unused blocks')}.`,
    ['layers', 'blocks']],
  [/^HATCH: Filled (\d+) selected boundary loop\(s\) with (.+?)( \(associative\))?\.$/s,
    (m) => `HATCH: Filled ${one(m[1], '1 selected boundary loop', '{count} selected boundary loops')} with {pattern}${m[3] ? ' ({associative})' : ''}.`,
    ['count', 'pattern', 'associative'], { associative: (_, lang) => hatchDetail('assoc', lang) }],
  [/^HATCH: Island detection mode set to (".*")\.$/, 'HATCH: Island detection mode set to {mode}.', ['mode']],
  // skravering-areal-01: a fill moved away from a boundary that stayed keeps its shape and loses associativity.
  [/^HATCH: (\d+) hatch\(es\) kept their new shape and are no longer associative: a boundary stayed in place \(locked, frozen, off or not selected\)\.$/,
    (m) => one(m[1], 'HATCH: 1 hatch kept its new shape and is no longer associative: a boundary stayed in place (locked, frozen, off or not selected).',
      'HATCH: {count} hatches kept their new shape and are no longer associative: a boundary stayed in place (locked, frozen, off or not selected).'), ['count']],
  [/^HATCH: Active pattern set to (".*")\.$/s, 'HATCH: Active pattern set to {name}.', ['name']],
  [/^HATCH: Active custom \.PAT pattern set to (".*")\.$/s, 'HATCH: Active custom .PAT pattern set to {name}.', ['name']],
  [/^PLACEBLOCK: Block (".*") no longer exists in drawing\.$/s, 'PLACEBLOCK: Block {name} no longer exists in drawing.', ['name']],
  [re(`PLACEBLOCK: Placed (".*")(?: ([^"]+?))? at \\(${NUM}, ${NUM}\\), rot ${NUM}°, scale (.+)\\.`, 's'),
    (m) => (m[2] ? 'PLACEBLOCK: Placed {name} {designator} at ({x}, {y}), rot {angle}°, scale {scale}.' : 'PLACEBLOCK: Placed {name} at ({x}, {y}), rot {angle}°, scale {scale}.'),
    ['name', 'designator', 'x', 'y', 'angle', 'scale']],
  [re(`PLACEBLOCK: Rotation set to ${NUM}°\\.`), 'PLACEBLOCK: Rotation set to {angle}°.', ['angle']],
  [re(`PLACEBLOCK: Rotated to ${NUM}°\\.`), 'PLACEBLOCK: Rotated to {angle}°.', ['angle']],
  [/^PLACEBLOCK: Scale set to (.+)\.$/, 'PLACEBLOCK: Scale set to {scale}.', ['scale']],
  [/^PLACEBLOCK: Flipped horizontally \(scale (.+)\)\.$/, 'PLACEBLOCK: Flipped horizontally (scale {scale}).', ['scale']],
  [/^PLACEBLOCK: Finished placing (\d+) (".*") instance\(s\)\.$/s,
    (m) => one(m[1], 'PLACEBLOCK: Finished placing 1 {name} instance.', 'PLACEBLOCK: Finished placing {count} {name} instances.'), ['count', 'name']],
  [/^ARC \(([A-Z0-9]+)\): Invalid arc parameters\.$/, 'ARC ({mode}): Invalid arc parameters.', ['mode']],
  [/^ARC \(([A-Z0-9]+)\): Invalid included angle\.$/, 'ARC ({mode}): Invalid included angle.', ['mode']],
  [/^ARC \(([A-Z0-9]+)\): Chord length exceeds diameter\.$/, 'ARC ({mode}): Chord length exceeds diameter.', ['mode']],
  [re(`CIRCLE \\(TTR\\): No tangent circle of radius ${NUM} exists\\.`), 'CIRCLE (TTR): No tangent circle of radius {radius} exists.', ['radius']],
  [re(`MOVE: Displaced (\\d+) object\\(s\\) by \\(${NUM}, ${NUM}\\)\\.`),
    (m) => one(m[1], 'MOVE: Displaced 1 object by ({dx}, {dy}).', 'MOVE: Displaced {count} objects by ({dx}, {dy}).'), ['count', 'dx', 'dy']],
  [/^COPY: Placed (\d+) copied object\(s\)\.$/, (m) => one(m[1], 'COPY: Placed 1 copied object.', 'COPY: Placed {count} copied objects.'), ['count']],
  [re(`ROTATE: (Rotated|Copied & rotated) (\\d+) object\\(s\\) by ${NUM}°\\.`),
    (m) => `ROTATE: ${m[1]} ${one(m[2], '1 object', '{count} objects')} by {angle}°.`, ['', 'count', 'angle']],
  [/^ROTATE: (\d+) table\(s\) moved but not turned — tables always stay horizontal\.$/,
    (m) => one(m[1], 'ROTATE: 1 table moved but not turned — tables always stay horizontal.',
      'ROTATE: {count} tables moved but not turned — tables always stay horizontal.'), ['count']],
  [re(`SCALE: (Scaled|Copied & scaled) (\\d+) object\\(s\\) by ${NUM}x\\.`),
    (m) => `SCALE: ${m[1]} ${one(m[2], '1 object', '{count} objects')} by {factor}x.`, ['', 'count', 'factor']],
  [/^MIRROR: Mirrored (\d+) object\(s\)( \(source erased\))?\.$/,
    (m) => `MIRROR: Mirrored ${one(m[1], '1 object', '{count} objects')}${m[2] ? ' (source erased)' : ''}.`, ['count']],
  [/^ALIGN: Aligned (\d+) object\(s\)( with scaling)?\.$/,
    (m) => `ALIGN: Aligned ${one(m[1], '1 object', '{count} objects')}${m[2] ? ' with scaling' : ''}.`, ['count']],
  [/^OFFSET: Created offset copy at distance (.+)\.$/, 'OFFSET: Created offset copy at distance {distance}.', ['distance']],
  [/^OFFSET: Created (\d+) offset parts at distance (.+)\.$/, 'OFFSET: Created {count} offset parts at distance {distance}.', ['count', 'distance']],
  [re(`TRIM: Trimmed object${REMOVED}\\.`), 'TRIM: Trimmed object ({removed}).', ['removed'], { removed: removedFragment('invalidated') }],
  [re(`TRIM: Split object into 2 pieces${REMOVED}\\.`), 'TRIM: Split object into 2 pieces ({removed}).', ['removed'], { removed: removedFragment('invalidated') }],
  [re(`TRIM: Opened closed curve${REMOVED}\\.`), 'TRIM: Opened closed curve ({removed}).', ['removed'], { removed: removedFragment('invalidated') }],
  [re(`TRIM: Trimmed to chosen boundary${REMOVED}\\.`), 'TRIM: Trimmed to chosen boundary ({removed}).', ['removed'], { removed: removedFragment('invalidated') }],
  [re(`EXTEND: Extended object to boundary${REMOVED}\\.`), 'EXTEND: Extended object to boundary ({removed}).', ['removed'],
    { removed: removedFragment('invalidated') }],
  [re(`EXTEND: Extended to chosen boundary${REMOVED}\\.`), 'EXTEND: Extended to chosen boundary ({removed}).', ['removed'],
    { removed: removedFragment('invalidated') }],
  [re(`FILLET \\(Polyline\\): Radius ${NUM} is too large for polyline segments — no corners modified\\.`),
    'FILLET (Polyline): Radius {radius} is too large for polyline segments — no corners modified.', ['radius']],
  [re(`FILLET \\(Polyline\\): Rounded polyline corners with radius ${NUM}(?:${REMOVED})?\\.`),
    (m) => (m[2] ? 'FILLET (Polyline): Rounded polyline corners with radius {radius} ({removed}).' : 'FILLET (Polyline): Rounded polyline corners with radius {radius}.'),
    ['radius', 'removed'], { removed: removedFragment('invalidated') }],
  [re(`FILLET: Cannot apply radius ${NUM} \\(radius too large for segments or lines are parallel\\)\\.`),
    'FILLET: Cannot apply radius {radius} (radius too large for segments or lines are parallel).', ['radius']],
  [re(`FILLET: Cannot apply radius ${NUM} between selected line and arc\\.`), 'FILLET: Cannot apply radius {radius} between selected line and arc.', ['radius']],
  [re(`FILLET: Cannot apply radius ${NUM} between selected line and circle\\.`), 'FILLET: Cannot apply radius {radius} between selected line and circle.', ['radius']],
  [re(`FILLET: Cannot apply radius ${NUM} between selected arc and circle\\.`), 'FILLET: Cannot apply radius {radius} between selected arc and circle.', ['radius']],
  [re(`FILLET: Cannot apply radius ${NUM} between selected circles\\.`), 'FILLET: Cannot apply radius {radius} between selected circles.', ['radius']],
  [re(`FILLET: Cannot apply radius ${NUM} between selected arcs\\.`), 'FILLET: Cannot apply radius {radius} between selected arcs.', ['radius']],
  [re(`FILLET: Cannot apply radius ${NUM} — it is too large for these edges\\.`), 'FILLET: Cannot apply radius {radius} — it is too large for these edges.', ['radius']],
  [re(`FILLET: Applied radius ${NUM} between line and arc(?:${REMOVED})?\\.`),
    (m) => (m[2] ? 'FILLET: Applied radius {radius} between line and arc ({removed}).' : 'FILLET: Applied radius {radius} between line and arc.'),
    ['radius', 'removed'], { removed: removedFragment('invalidated') }],
  [re(`FILLET: Applied radius ${NUM} between line and circle(?:${REMOVED})?\\.`),
    (m) => (m[2] ? 'FILLET: Applied radius {radius} between line and circle ({removed}).' : 'FILLET: Applied radius {radius} between line and circle.'),
    ['radius', 'removed'], { removed: removedFragment('invalidated') }],
  [re(`FILLET: Applied radius ${NUM} between arc and circle(?:${REMOVED})?\\.`),
    (m) => (m[2] ? 'FILLET: Applied radius {radius} between arc and circle ({removed}).' : 'FILLET: Applied radius {radius} between arc and circle.'),
    ['radius', 'removed'], { removed: removedFragment('invalidated') }],
  [re(`FILLET: Applied radius ${NUM} between circles(?:${REMOVED})?\\.`),
    (m) => (m[2] ? 'FILLET: Applied radius {radius} between circles ({removed}).' : 'FILLET: Applied radius {radius} between circles.'),
    ['radius', 'removed'], { removed: removedFragment('invalidated') }],
  [re(`FILLET: Applied radius ${NUM} between arcs(?:${REMOVED})?\\.`),
    (m) => (m[2] ? 'FILLET: Applied radius {radius} between arcs ({removed}).' : 'FILLET: Applied radius {radius} between arcs.'),
    ['radius', 'removed'], { removed: removedFragment('invalidated') }],
  [re(`FILLET: Applied radius ${NUM}(?:${REMOVED})?\\.`),
    (m) => (m[2] ? 'FILLET: Applied radius {radius} ({removed}).' : 'FILLET: Applied radius {radius}.'), ['radius', 'removed'],
    { removed: removedFragment('invalidated') }],
  [re(`FILLET: Sharp corner created${REMOVED}\\.`), 'FILLET: Sharp corner created ({removed}).', ['removed'], { removed: removedFragment('invalidated') }],
  // FILLET Polyline with R=0 (fillet-radius-nul-01): Danish, Turkish and Chinese keep their log:: wording.
  [re(`FILLET \\(Polyline\\): Made (\\d+) rounded corner\\(s\\) sharp(?:${REMOVED})?\\.`),
    (m) => `${one(m[1], 'FILLET (Polyline): Made 1 rounded corner sharp', 'FILLET (Polyline): Made {count} rounded corners sharp')}${m[2] ? ' ({removed})' : ''}.`,
    ['count', 'removed'], { removed: removedFragment('invalidated') }],
  [re(`CHAMFER: Distance \\(${NUM}, ${NUM}\\) exceeds segment length\\.`), 'CHAMFER: Distance ({d1}, {d2}) exceeds segment length.', ['d1', 'd2']],
  [re(`CHAMFER: Applied distances \\(${NUM}, ${NUM}\\)(?:${REMOVED})?\\.`),
    (m) => (m[3] ? 'CHAMFER: Applied distances ({d1}, {d2}) ({removed}).' : 'CHAMFER: Applied distances ({d1}, {d2}).'), ['d1', 'd2', 'removed'],
    { removed: removedFragment('invalidated') }],
  [/^STRETCH: (\d+) object\(s\) selected\.$/, (m) => one(m[1], 'STRETCH: 1 object selected.', 'STRETCH: {count} objects selected.'), ['count']],
  [re(`STRETCH: Stretched (\\d+) object\\(s\\) by \\(${NUM}, ${NUM}\\)\\.`),
    (m) => one(m[1], 'STRETCH: Stretched 1 object by ({dx}, {dy}).', 'STRETCH: Stretched {count} objects by ({dx}, {dy}).'), ['count', 'dx', 'dy']],
  [/^BREAK: Resulting pieces: (\d+)\.$/, 'BREAK: Resulting pieces: {count}.', ['count']],
  [re(`DIST: Distance = ${NUM} (\\S*) \\| Angle = ${NUM}° \\| dX = ${NUM} \\| dY = ${NUM}`),
    'DIST: Distance = {distance} {unit} | Angle = {angle}° | dX = {dx} | dY = {dy}', ['distance', 'unit', 'angle', 'dx', 'dy']],
  [re(`MEASUREGEOM \\(Distance\\): Distance = ${NUM} (\\S*) \\| Angle = ${NUM}° \\| dX = ${NUM} \\| dY = ${NUM}`),
    'MEASUREGEOM (Distance): Distance = {distance} {unit} | Angle = {angle}° | dX = {dx} | dY = {dy}', ['distance', 'unit', 'angle', 'dx', 'dy']],
  [re(`MEASUREGEOM \\(Radius\\): Radius = ${NUM} (\\S*) \\| Diameter = ${NUM} (\\S*)`),
    'MEASUREGEOM (Radius): Radius = {radius} {unit} | Diameter = {diameter} {unit}', ['radius', 'unit', 'diameter']],
  [re(`MEASUREGEOM \\(Angle\\): Angle = ${NUM}°`),
    'MEASUREGEOM (Angle): Angle = {angle}°', ['angle']],
  [re(`MEASUREGEOM \\(Angle\\): Lines are parallel \\(Angle = ${NUM}°\\)\\.`),
    'MEASUREGEOM (Angle): Lines are parallel (Angle = {angle}°).', ['angle']],
  [re(`MEASUREGEOM \\(Area\\): Area = ${NUM} (\\S*)² \\| Perimeter = ${NUM} (\\S*)`),
    'MEASUREGEOM (Area): Area = {area} {unit}² | Perimeter = {perimeter} {unit}', ['area', 'unit', 'perimeter']],
  [re(`MEASUREGEOM \\(Quick\\): Area = ${NUM} (\\S*)² \\| Perimeter = ${NUM} (\\S*)`),
    'MEASUREGEOM (Quick): Area = {area} {unit}² | Perimeter = {perimeter} {unit}', ['area', 'unit', 'perimeter']],
  [re(`AREA( \\(Object\\))?: Area = ${NUM} (\\S*)² \\| Perimeter = ${NUM} (\\S*)`),
    (m) => `AREA${m[1] ? ' (Object)' : ''}: Area = {area} {unit}² | Perimeter = {perimeter} {unit}`, ['', 'area', 'unit', 'perimeter']],
  [/^LENGTHEN \((\w+)=([^)]*)\): Updated (line|arc|polyline|spline)( \(removed (\d+) invalidated constraint\(s\)\))?\.$/,
    (m) => `LENGTHEN ({mode}={value}): Updated ${m[3]}${m[4] ? ' ({removed})' : ''}.`, ['mode', 'value', '', '', 'removed'],
    { removed: removedFragment('invalidated') }],
  [/^AUDIT: Deleted (\d+) broken objects?\. Ctrl\+Z restores (?:it|them)\.$/,
    (m) => one(m[1], 'AUDIT: Deleted 1 broken object. Ctrl+Z restores it.', 'AUDIT: Deleted {count} broken objects. Ctrl+Z restores them.'), ['count']],
  [/^AUDIT: Selected (\d+) broken object\(s\) — nothing deleted\. Press Delete to remove them, or AUDIT again\.$/,
    (m) => one(m[1], 'AUDIT: Selected 1 broken object — nothing deleted. Press Delete to remove it, or AUDIT again.',
      'AUDIT: Selected {count} broken objects — nothing deleted. Press Delete to remove them, or AUDIT again.'), ['count']],
  [/^-LAYER: Active layer set to (".*")\.$/s, '-LAYER: Active layer set to {name}.', ['name']],
  [/^-LAYER: Created layer (".*") and made it current\.$/s, '-LAYER: Created layer {name} and made it current.', ['name']],
  [/^-LAYER: Created layer\(s\) (.+)\.$/s, '-LAYER: Created layer(s) {names}.', ['names']],
  [/^-LAYER: Layer (".*") not found\.$/s, '-LAYER: Layer {name} not found.', ['name']],
  [/^-LAYER: Layer (".*") already exists\. No layer created\.$/s, '-LAYER: Layer {name} already exists. No layer created.', ['name']],
  [/^-LAYER: Current layer set to (".*")\.$/s, '-LAYER: Current layer set to {name}.', ['name']],
  [/^-LAYER: Set color (\S+) on (.+)\.$/s, '-LAYER: Set color {color} on {layer}.', ['color', 'layer']],
  [/^-LAYER: Set plot=(ON|OFF) on (.+)\.$/s, (m) => `-LAYER: Set plot=${m[1]} on {layer}.`, ['', 'layer']],
  [/^-LAYER: Applied ([A-Z]+) to (.+)\.$/s, '-LAYER: Applied {mode} to {layer}.', ['mode', 'layer']],
  [/^SELECT: (\d+) object\(s\) selected\.$/, (m) => one(m[1], 'SELECT: 1 object selected.', 'SELECT: {count} objects selected.'), ['count']],
  [/^BLOCK: Selected (\d+) object\(s\) — enter block name and base point\.$/,
    (m) => one(m[1], 'BLOCK: Selected 1 object — enter block name and base point.', 'BLOCK: Selected {count} objects — enter block name and base point.'),
    ['count']],
  [/^PEDIT: Polyline (closed|opened) \(removed (\d+) invalidated constraint\(s\)\)\.$/, (m) => `PEDIT: Polyline ${m[1]} ({removed}).`, ['', 'removed'],
    { removed: removedFragment('invalidated') }],
  [/^PEDIT: Smoothed polyline using Chaikin Spline subdivision \(removed (\d+) constraint\(s\) on replaced vertices\)\.$/,
    'PEDIT: Smoothed polyline using Chaikin Spline subdivision ({removed}).', ['removed'], { removed: removedFragment('replaced') }],
  [/^PEDIT: Joined touching segments into polyline \(removed (\d+) constraint\(s\) on joined entities\)\.$/,
    'PEDIT: Joined touching segments into polyline ({removed}).', ['removed'], { removed: removedFragment('joined') }],
  [re(`PEDIT: Set polyline width = ${NUM}\\.`), 'PEDIT: Set polyline width = {width}.', ['width']],
  [re(`DONUT: Enter inside diameter or press Enter for ${NUM}\\.`), 'DONUT: Enter inside diameter or press Enter for {value}.', ['value']],
  [re(`DONUT: Enter outside diameter or press Enter for ${NUM}\\.`), 'DONUT: Enter outside diameter or press Enter for {value}.', ['value']],
  [re(`DONUT: Outside diameter must be at least the inside diameter \\(${NUM}\\)\\.`), 'DONUT: Outside diameter must be at least the inside diameter ({value}).', ['value']],
];

// HATCH pick results (#297): "HATCH: <summary>" in the history and the summary alone in the outcome bar.
const HATCH_SUMMARY_LINES: ReadonlySet<string> = new Set([
  'Boundary is open — gap marked on canvas.',
  'Open gap is too wide to bridge automatically — close the opening first.',
  'No closed boundary found around click point.',
]);
const HATCH_SUMMARY: readonly Template[] = [
  [re(`Boundary is open \\((\\d+) gaps, max ${NUM} (\\S*)\\) — gaps marked on canvas\\.`),
    'Boundary is open ({count} gaps, max {gap} {unit}) — gaps marked on canvas.', ['count', 'gap', 'unit']],
  [re(`Boundary is open \\(~${NUM} (\\S*)\\) — gap marked on canvas\\.`), 'Boundary is open (~{gap} {unit}) — gap marked on canvas.', ['gap', 'unit']],
  [re(`Open gap \\(~${NUM} (\\S*)\\) is too wide to bridge automatically — close the opening first\\.`),
    'Open gap (~{gap} {unit}) is too wide to bridge automatically — close the opening first.', ['gap', 'unit']],
];

// OVERKILL (#297): "OVERKILL (<scope>): <summary>" and the summary alone in the outcome bar (see overkillSummary).
const OVERKILL_SUMMARY: readonly Template[] = [
  [/^No duplicates or overlaps found \((\d+) objects? checked\)\.$/,
    (m) => one(m[1], 'No duplicates or overlaps found (1 object checked).', 'No duplicates or overlaps found ({count} objects checked).'), ['count']],
  [/^Removed (\d+) duplicates? and merged (\d+) overlapping lines?\.$/,
    (m) => `Removed ${one(m[1], '1 duplicate', '{removed} duplicates')} and merged ${one(m[2], '1 overlapping line', '{merged} overlapping lines')}.`,
    ['removed', 'merged']],
  [/^Removed (\d+) duplicates?\.$/, (m) => one(m[1], 'Removed 1 duplicate.', 'Removed {removed} duplicates.'), ['removed']],
  [/^Merged (\d+) overlapping lines?\.$/, (m) => one(m[1], 'Merged 1 overlapping line.', 'Merged {merged} overlapping lines.'), ['merged']],
];

function inCatalog(key: string, lang: AppLanguage): boolean {
  return hasUiKey(key, lang);
}

export function fill(line: string, templates: readonly Template[], lang: AppLanguage): string | null {
  for (const [pattern, template, names, fills] of templates) {
    const m = pattern.exec(line);
    if (!m) continue;
    const key = typeof template === 'string' ? template : template(m);
    if (!inCatalog(key, lang)) return null;
    const values: Record<string, string> = {};
    names.forEach((name, i) => {
      if (name && m[i + 1] !== undefined) values[name] = fills?.[name] ? fills[name](m[i + 1], lang) : m[i + 1];
    });
    return trFmt(key, values, lang, 'log');
  }
  return null;
}

function hatchCreated(line: string, lang: AppLanguage): string | null {
  const m = /^HATCH: Created (.+) hatch \((\d+) loops?(, gap-bridged)?(, associative)?\)\.$/s.exec(line);
  if (!m) return null;
  const key = `HATCH: Created {pattern} hatch (${one(m[2], '1 loop', '{count} loops')}{details}).`;
  if (!inCatalog(key, lang)) return null;
  const details = [m[3] && hatchDetail('gap', lang), m[4] && hatchDetail('assoc', lang)].filter(Boolean).map((d) => `, ${d}`).join('');
  return trFmt(key, { pattern: m[1], count: m[2], details }, lang, 'log');
}

const OVERKILL_HIDDEN: readonly Template[] = [
  [/^(\d+) hidden objects? (?:was|were) skipped\.$/,
    (m) => one(m[1], '1 hidden object was skipped.', '{count} hidden objects were skipped.'), ['count']],
];

const OVERKILL_Z_SKIPPED: readonly Template[] = [
  [/^(\d+) objects? (?:was|were) skipped because of height \(Z\) — run FLATTEN first\.$/,
    (m) => one(m[1], '1 object was skipped because of height (Z) — run FLATTEN first.', '{count} objects were skipped because of height (Z) — run FLATTEN first.'), ['count']],
];

/** An OVERKILL summary, with optional hidden-skipped and Z-height-skipped sentences translated on their own. */
function overkillSummaryText(text: string, lang: AppLanguage): string | null {
  let rest = text;
  const tails: string[] = [];
  const zSkip = / (\d+ objects? (?:was|were) skipped because of height \(Z\) — run FLATTEN first\.)$/.exec(rest);
  if (zSkip) {
    const t = fill(zSkip[1], OVERKILL_Z_SKIPPED, lang);
    if (t === null) return null;
    tails.unshift(t);
    rest = rest.slice(0, zSkip.index);
  }
  const hidden = / (\d+ hidden objects? (?:was|were) skipped\.)$/.exec(rest);
  if (hidden) {
    const t = fill(hidden[1], OVERKILL_HIDDEN, lang);
    if (t === null) return null;
    tails.unshift(t);
    rest = rest.slice(0, hidden.index);
  }
  const head = fill(rest, OVERKILL_SUMMARY, lang);
  if (head === null) return null;
  return tails.length ? `${head} ${tails.join(' ')}` : head;
}

function overkillLine(line: string, lang: AppLanguage): string | null {
  const m = /^OVERKILL \((whole drawing|selection, (\d+) objects?)\): (.+)$/s.exec(line);
  if (!m) return overkillSummaryText(line, lang);
  const summary = overkillSummaryText(m[3], lang);
  if (summary === null) return null;
  const key = m[2] === undefined ? 'OVERKILL (whole drawing): {summary}'
    : one(m[2], 'OVERKILL (selection, 1 object): {summary}', 'OVERKILL (selection, {count} objects): {summary}');
  return inCatalog(key, lang) ? trFmt(key, { count: m[2] ?? '', summary }, lang, 'log') : null;
}

const RESTORECORNER = ' Use RESTORECORNER to restore the sharp corner.';

/** Translation of a fixed command runner result line, or null when the line is not one of them. */
export function runnerResultLine(line: string, lang: AppLanguage): string | null {
  if (lang === 'en') return null;
  // The engine adds the RESTORECORNER hint only after "FILLET: Applied radius …" (a rounded corner it can undo).
  if (line.startsWith('FILLET: Applied radius ') && line.endsWith(RESTORECORNER)) {
    const head = runnerResultLine(line.slice(0, -RESTORECORNER.length), lang);
    return head === null ? null : `${head} ${trUi(RESTORECORNER.trim(), lang, 'log')}`;
  }
  const split = /^removed (\d+) invalidated constraint\(s\)$/.exec(line);
  if (split) return removedFragment('invalidated')(split[1], lang);
  if (LINES.has(line)) return trUi(line, lang, 'log');
  const hatch = /^HATCH: (.+)$/s.exec(line);
  const text = hatch ? hatch[1] : line;
  const summary = HATCH_SUMMARY_LINES.has(text) ? trUi(text, lang, 'log') : fill(text, HATCH_SUMMARY, lang);
  if (summary !== null) return hatch ? `HATCH: ${summary}` : summary;
  return hatchCreated(line, lang) ?? overkillLine(line, lang) ?? fill(line, TEMPLATES, lang) ?? paramLine(line, lang);
}

// CONSTRAINT and PEDIT write a parametric message (paramMsg) after the command name. It is already in the UI
// language when it was written; an English one (written before the language was changed) is looked up here.
function paramLine(line: string, lang: AppLanguage): string | null {
  const m = /^(PEDIT|CONSTRAINT(?: \(TRACE\))?): (.+)$/s.exec(line);
  if (!m) return null;
  const text = trUi(m[2], lang, 'param');
  return text === m[2] ? null : `${m[1]}: ${text}`;
}
