import type { Point2D } from '@geom/index';
import type { CadDocument, CadEntity, ParametricConstraint } from '../core/types';
import { readAppLanguage, trUi, type AppLanguage } from '../core/i18n';
import { evalParamExpr, resolveParameters } from './expressions';

/**
 * Plain-language (English / Danish) names, descriptions and messages for parametric constraints.
 * Engine logs default to the user's UI language (`readAppLanguage()`), UI components pass their `uiLang`.
 */

type Kind = ParametricConstraint['kind'];

export const CONSTRAINT_KIND_NAMES: Partial<Record<AppLanguage, Record<Kind, string>>> & { en: Record<Kind, string>; da: Record<Kind, string> } = {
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

export const CONSTRAINT_KIND_HELP: Partial<Record<AppLanguage, Record<Kind, string>>> & { en: Record<Kind, string>; da: Record<Kind, string> } = {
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
    angle: 'Locks the angle of one line or the angle between two lines. At a shared corner, use the inside angle.',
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
    angle: 'Låser vinklen på en streg eller mellem to streger. I et fælles hjørne bruges den indvendige vinkel.',
  },
};

const MESSAGES: Partial<Record<AppLanguage, Record<string, string>>> & { en: Record<string, string>; da: Record<string, string> } = {
  en: {
    autoNone: 'No new constraints needed — the selection is already described (or nothing lines up exactly).',
    autoEmpty: 'Nothing to constrain: draw lines, arcs or circles first.',
    autoConflict: 'The found constraints conflict with existing constraints; nothing was added.',
    autoApplied: 'Added {n} constraints and solved ({implied} implied/duplicate ones skipped).',
    'autoApplied#n1': 'Added 1 constraint and solved ({implied} implied/duplicate ones skipped).',
    autoFloatingRounds:
      '{n} circles are not tied to the outline — Auto Constrain never guesses positions. Use Horizontal/Vertical Distance from an edge to the centre.',
    'autoFloatingRounds#n1':
      '1 circle is not tied to the outline — Auto Constrain never guesses positions. Use Horizontal/Vertical Distance from an edge to the centre.',
    delPrompt:
      'DELCONSTRAINT: Click the objects whose constraints you want to remove (Enter when done) — or type ALL to delete all {n} constraints:',
    delNothing: 'DELCONSTRAINT: The drawing has no constraints.',
    delAllConfirmPrompt: 'DELCONSTRAINT: Delete ALL {n} constraints in the drawing? Type YES to confirm (Enter/Esc cancels):',
    delAllDone: 'DELCONSTRAINT: Deleted all {n} constraints (Ctrl+Z restores them).',
    'delAllDone#n1': 'DELCONSTRAINT: Deleted the only constraint (Ctrl+Z restores it).',
    delSome: 'DELCONSTRAINT: Removed {n} constraints from {m} objects.',
    'delSome#n1': 'DELCONSTRAINT: Removed 1 constraint from {m} objects.',
    'delSome#m1': 'DELCONSTRAINT: Removed {n} constraints from 1 object.',
    'delSome#n1m1': 'DELCONSTRAINT: Removed 1 constraint from 1 object.',
    delNone: 'DELCONSTRAINT: The selected objects have no constraints.',
    delCancelled: 'DELCONSTRAINT: Cancelled — nothing deleted.',
    conflictWith: 'Cannot satisfy this together with: {list}.',
    conflictFix: 'Remove one of them, or change the value.',
    conflictAmong: 'Cannot satisfy this together with the rules already on these objects: {list}. Nothing changed.',
    conflictBetween: 'These constraints contradict each other: {list}.',
    rolledBack: 'The drawing was left unchanged.',
    fixedBlocks: '{what} is Fixed (locked) — the solver may not move it. Remove the Fixed lock or dimension another object.',
    unstable: 'The constraints cannot all be satisfied at once with this value (the shape would collapse or jump).',
    redundantSkip: 'Already determined by existing constraints — nothing added.',
    dofNone: 'No constraints in the drawing.',
    dofSummary: '{full} fully defined · {under} can still move · {over} over-defined.',
    dofUnder: 'Can still move: {list}.',
    dofOver: 'Over-defined / in conflict: {list}.',
    dofMarked: 'The colours show them on the drawing; choose "Select" to select {what}.',
    dofWhatOver: 'the over-defined objects (red)',
    dofSelOver: 'Select over-defined ({n})',
    dofSelUnder: 'Select movable ({n})',
    dofDone: 'Done',
    dofPrompt: 'DOFCHECK: select the listed objects, or Enter to finish:',
    dofWhatUnder: 'the objects that can still move (light blue)',
    dcValue: '{cmd} ({label}): type a number, a variable (e.g. width) or a formula (width/2) <{val}> — Enter keeps it:',
    dcValueOrSecond: '{cmd} ({label}): type a number, a variable (e.g. width) or a formula <{val}>, or click a second object:',
    dcSecond: '{cmd}: click the second object for {label}:',
    gcFirst: '{cmd}: select the object that stays for {label}:',
    gcSecond: '{cmd}: select the object to adjust for {label}:',
    gcNext: '{cmd}: select the object that stays for the next {label} (Esc/Enter to finish):',
    lockChip: 'Keep {val}',
    gcClickOne: '{cmd}: click an object to make it {label} (Esc/Enter to finish):',
    dcFirst: '{cmd}: click the first object for {label}:',
    dcCompatible: '{cmd}: Click a compatible object for {label}.',
    dcCircle: '{cmd}: click a circle or arc for {label}:',
    figPickOne: '{cmd}: the selection does not show which edge you mean, so nothing has been added yet. Click the edge for {label}:',
    figPickFirst: '{cmd}: the selection does not show which edges or points you mean, so nothing has been added yet. Click the first object for {label}:',
    dcZeroEdge: '{cmd}: this edge measures 0 for {label}. Click the second object to measure to:',
    figHeight: 'height, left edge',
    figWidth: 'width, bottom edge',
    gcFixClick: '{cmd}: click near an end to lock only that point, or elsewhere on an object to lock all of it (Esc/Enter to finish):',
    needRound: '"{kind}" requires a Circle or Arc (you picked: {type}).',
    needEdge: '"{kind}" requires a Line or Polyline (you picked: {type}).',
    needEdgeOrRound: '"{kind}" requires lines, polylines, circles or arcs (you picked: {type}).',
    cannotApply: '"{kind}" cannot be applied to {type}.',
    needCount: '"{kind}" needs at least {n} objects.',
    'needCount#n1': '"{kind}" needs at least 1 object.',
    symAxis: 'The symmetry axis (3rd object) must be a line or polyline (you picked: {type}).',
    singleDist: '"{kind}" on one object needs a line, arc or polyline — or pick 2 objects.',
    equalMix: '"Equal" needs two circles/arcs or two lines — not a mix.',
    tangentRound: '"Tangent" needs at least one circle or arc.',
    hiddenLayer: 'The object is on a hidden or frozen layer ("{layer}").',
    lockedLayer: 'The object is on locked layer "{layer}". Unlock the layer first.',
    badParamName: 'Invalid variable name "{name}" — use letters, digits or _ and start with a letter (e.g. width).',
    paramError: 'Variable problem: {errors}',
    badFormula: '"{expr}" is not a number, a known variable or a valid formula.{known}',
    mustBePositive: '{what} must be greater than 0 (got {v}).',
    needValue: 'Type a value, a variable or a formula for this dimension.',
    valueUpdated: 'Updated {what} to {v} and solved.',
    removedOne: 'Removed "{what}".',
    duplicateRule: '{what} already exists on the picked objects.',
    fixedCount: 'Objects kept in place by Fix: {n}.',
    fixKept: 'The object was kept in place: it is locked with Fix.',
    gripHeldBy: "Nothing changed: {list} hold this point, so the figure stays where it is. Change the value to resize it, or use Move to move the whole figure.",
    "gripHeldBy#n1": "Nothing changed: {list} holds this point, so the figure stays where it is. Change the value to resize it, or use Move to move the whole figure.",
    gripHeldFull: "Nothing changed: the figure is fully bound, so this grip cannot move it. Use Move to move the whole figure.",
    andWord: "and",
    gripChangeVar: "Change {name}",
    gripChangeDim: "Change dimension",
    gripNoChange: "Nothing changed: the constraints keep this object where it is.",
    redundantOn: "{what} on {obj} is already determined by existing constraints — nothing added.",
    holesUnbound: "Still not bound to the outline: {n} holes ({list}), shown on the drawing.",
    "holesUnbound#n1": "Still not bound to the outline: 1 hole ({list}), shown on the drawing.",
    holesAllBound: "All holes are bound to the outline.",
    edgeBetween: "edge {a} – {b}",
    peditPick: 'PEDIT: Select a polyline on the drawing.',
    peditReverse: 'Reverse',
    peditReversed: 'PEDIT: Reversed polyline vertex order.',
    gripCollapse: 'Grip edit ignored: constrained geometry cannot collapse to zero length or radius.',
    knownVars: ' Known variables: {list}.',
    resolveAll: 'Re-solved: {ok}/{total} constraints satisfied.',
    resolveMismatch: 'Re-solved {ok}/{total}: {what} shows {actual}, but the parameter requires {expected}.',
    collapseRejected: 'Edit rejected: constrained geometry cannot collapse to zero length or radius.',
    editRejected: 'Edit rejected: constrained geometry could not be satisfied.',
    budgetSkipped: ' ({n} candidates skipped after solve budget)',
    'budgetSkipped#n1': ' (1 candidate skipped after solve budget)',
    pickTarget: '{label}: click {target} on the drawing ({n}/{min}):',
    pickReady: '{label}: {n} object(s) picked — click {target} or press Enter to apply:',
    tOnly: 'the object',
    tFirst: 'the 1st object',
    tSecond: 'the 2nd object',
    tAxis: 'an optional 3rd object (symmetry axis)',
    tThird: 'an optional 3rd object',
    chipApply: 'Apply Now',
    chipCancel: 'Cancel',
    pickNone: '{label}: nothing here — click directly on a matching object.',
    pickLocked: '{label}: the object is on a locked layer.',
    pickAgain: '{label}: already picked — click another object.',
    pickInvalid: '{label}: {reason} Pick another object.',
    pickedType: '{label}: picked a {type}.',
    pickApplied: '{label}: added to {n} objects and solved.',
    'pickApplied#n1': '{label}: added to 1 object and solved.',
    pickHelp: 'Click the objects on the drawing; Enter applies, Esc cancels.',
    pickCancelled: 'Cancelled — drawing unchanged.',
    pickModel: 'Switch to Model Space before adding constraints.',
    pickTrace: 'Exit Trace review mode before adding constraints.',
    delSomeConfirm: 'DELCONSTRAINT: delete {n} constraint(s) on the {m} selected object(s)?',
    delPickedPrompt: 'DELCONSTRAINT: {m} object(s) picked ({n} constraint(s)) — click more, or Enter to remove them:',
    dofLegend: 'Colours: green = fully defined · light blue = can still move · red = over-defined.',
    gcNeedCompatible: '{cmd}: click an object that can take {label}.',
    gcConflictSkipped: 'Conflicting rule — nothing added.',
    gcAppliedNext: '{cmd}: added {label} (click the next object, or Esc/Enter to finish).',
    gcDistinct: '{cmd}: pick a second, different object.',
    gcAxis: '{cmd}: click the symmetry axis line (or press Enter for the midpoint axis):',
    gcMidAxis: 'Midpoint axis',
    gcApplied: '{cmd}: added {label} and solved.',
    gcSymMid: '{cmd}: added Symmetric about the midpoint axis and solved.',
    cmdFinished: '{cmd}: finished.',
    cmdCancelled: '{cmd}: cancelled.',
    dcOtherSecond: '{cmd}: that object is already picked as the first object, so nothing changed. Click a different second object, or press Esc to cancel.',
    dcSecondFirst: '{cmd}: no second object is picked yet, so nothing changed. Click the second object first, or press Esc to cancel.',
    dcPickLocked: '{cmd}: that object is on locked layer "{layer}", so nothing changed. Unlock the layer or click another object (Esc cancels).',
    dcPickUnsupported: '{cmd}: {label} cannot be used on {type}, so nothing changed. Click a line, polyline edge, circle edge, arc or point (Esc cancels).',
    dcPickCircleRim: '{cmd}: clicked inside a circle, so nothing was selected. Click the circle edge or its centre, or press Esc to cancel.',
    dcPickNothingFirst: '{cmd}: nothing was selected here. Click directly on a line, polyline edge, circle edge, arc or point (Esc cancels).',
    dcPickNothingSecond: '{cmd}: nothing was selected here, so nothing changed. Click directly on the second object edge, or press Esc to cancel.',
    dcPositive: '{cmd}: type a value greater than 0 (or a formula).',
    dcBadOrConflict: 'Invalid formula or conflicting rule.',
    dcApplied: '{cmd}: set {label} = {v} and solved.',
    dcCornerOpens: 'This value would pull apart a corner where objects meet, so nothing was changed. Try a value closer to the current one.',
    dcFilletTooBig: 'With this radius the arc no longer fits between its lines, so nothing was changed. Try a smaller value.',
    dcCurvedSegment: '{cmd}: click the curved segment of the polyline (or a circle or arc) for {label}:',
    rotateRulesRemoved: '{cmd}: {n} Horizontal/Vertical rule(s) no longer fit the turned objects and were removed. Press Ctrl+Z to undo.',
    mirrorRulesRemoved: '{cmd}: {n} rule(s) did not fit the mirrored objects and were removed. Press Ctrl+Z to undo.',
    scaleRulesScaled: '{cmd}: {n} dimension(s) on the scaled objects were multiplied by {k}, so the objects keep their new size. Press Ctrl+Z to undo.',
    sdEnterValue: 'Type a value, for example 50 (or a variable or formula).',
    sdPositive: 'A length must be greater than 0. Type a larger value.',
    sdRadiusPositive: 'A radius must be greater than 0. Type a larger value.',
    sdDiameterPositive: 'A diameter must be greater than 0. Type a larger value.',
    sdAngleRange: 'An angle must be greater than 0° and less than 180°. Type another value.',
    sdParallel: 'The two lines are parallel, so there is no angle between them. Click a line that is not parallel.',
    sdAlreadyDetermined:
      'Other rules already fix this value, so it was added as a driven dimension in parentheses. It shows the value but does not change it.',
    sdDeterminedCannotChange:
      'Other rules already fix this value, so this dimension cannot change it. Delete one of those dimensions or rules first, or keep this one as a driven dimension (in parentheses).',
    sdEdgeGone: 'The object was deleted in the meantime. Click another line, edge, circle or arc.',
    sdAddedDriven: 'Added as a driven dimension in parentheses. It shows the value but does not change it.',
    sdNotEdgeDim:
      'Only a dimension on one line, polyline edge, circle or arc, or an angle between two straight edges, can drive the geometry.',
    sdLocked: 'The object is on a locked layer. Unlock the layer and try again.',
    sdPoints: 'Point distance',
    sdGap: 'Parallel distance',
    sdBoxDistance: 'Distance',
    sdFirstPoint: 'Click the first endpoint, vertex, point or centre.',
    sdSecondPoint: 'Click the second endpoint, vertex, point or centre.',
    sdFirstLine: 'Click the first straight edge for a perpendicular distance.',
    sdSecondLine: 'Click a parallel edge on a different line.',
    sdNeedParallel: 'Choose a distinct parallel edge. For intersecting lines, choose Angle.',
    sdAmbiguous: 'Choose two distinct, unambiguous locations. Zoom in or pick away from overlapping objects.',
    sdPlaceDistance: 'Place the driving distance. Click where the dimension line should go.',
    sdValueDistance: 'Driving distance <{val}>. Enter applies it. Esc cancels.',
    sdPick: 'SKETCHDIM: Click a line, a polyline edge, a circle or an arc, or choose a distance below:',
    sdPickInSelection: 'SKETCHDIM: Click the edge or arc of the selected polyline that you want to dimension:',
    sdPlace: 'SKETCHDIM: Place the length ({orient}) or choose a distance or Angle:',
    sdPlaceRadius: 'SKETCHDIM: Click where the radius dimension goes, or choose Diameter:',
    sdPlaceDiameter: 'SKETCHDIM: Click where the diameter dimension goes, or choose Radius:',
    sdPlaceAngle: 'SKETCHDIM: Move the mouse into the angle you want to dimension, and click to place it:',
    sdValue: 'SKETCHDIM: Type the length in the box and press Enter <{val}>. Enter keeps it, Esc goes back:',
    sdValueRadius: 'SKETCHDIM: Type the radius in the box and press Enter <{val}>. Enter keeps it, Esc goes back:',
    sdValueDiameter: 'SKETCHDIM: Type the diameter in the box and press Enter <{val}>. Enter keeps it, Esc goes back:',
    sdValueAngle: 'SKETCHDIM: Type the angle in degrees in the box and press Enter <{val}>. Enter keeps it, Esc goes back:',
    sdValueWait: 'SKETCHDIM: Type the value in the box and press Enter, or press Esc to go back and click another object.',
    sdRepick: 'SKETCHDIM: The dimension was not added. Click another object, or press Esc to finish.',
    sdOrientZero: 'SKETCHDIM: In that direction this edge measures 0, so the dimension stays ({orient}).',
    dcFigureOrEdge: '{cmd}: Enter {label} <{val}> or click an edge:',
    sdNoEdge: 'SKETCHDIM: There is no line, circle or arc here. Click directly on a line, a polyline edge, a circle or an arc.',
    sdUnsupported: 'SKETCHDIM: Sketch dimensions work on lines, polylines, circles and arcs. Click one of those.',
    sdArcSegment: 'SKETCHDIM: That polyline segment is curved. Click a straight edge, or use Radius on the Parametric tab.',
    sdTooShort: 'SKETCHDIM: That edge has no length. Click another edge.',
    sdNotInSelection:
      'SKETCHDIM: Only the selected polyline can be dimensioned now. Click one of its edges, or press Esc and start Sketch Dim with nothing selected.',
    sdApplied: 'SKETCHDIM: {what} = {v}. The geometry follows the dimension. Click the next object, or press Esc to finish.',
    sdDrivenApplied: 'SKETCHDIM: {msg} Click the next object, or press Esc to finish.',
    sdFailed: 'SKETCHDIM: {msg}',
    sdAligned: 'aligned',
    sdHorizontal: 'horizontal',
    sdVertical: 'vertical',
    sdChipAligned: 'Aligned',
    sdChipHorizontal: 'Horizontal',
    sdChipVertical: 'Vertical',
    sdChipRadius: 'Radius',
    sdChipDiameter: 'Diameter',
    sdChipDriven: 'Add as driven',
    sdEditUpdated: 'SKETCHDIM: {what} = {v}. The geometry follows the dimension.',
    sdMadeDriving: 'SKETCHDIM: The dimension now drives the geometry ({what} = {v}).',
    sdMakeDriven: 'Make driven',
    sdMadeDriven: 'SKETCHDIM: The dimension is now driven (in parentheses). It shows the value but no longer changes the geometry.',
    sdBlockerDim: 'the dimension “{what}”',
    sdBlockerRule: 'the rule “{what}” on the {obj}',
    sdListOr: '{a} or {b}',
    sdConflict:
      'This value cannot be used because of {list} (marked in red on the drawing). Change or delete it first, or choose Add as driven.',
    sdConflictEdit:
      'This value cannot be used because of {list} (marked in red on the drawing). Change or delete it first, or choose Make driven.',
    sdConflictDriven:
      'This dimension cannot drive the geometry because of {list} (marked in red on the drawing). Change or delete it first, or keep this dimension driven.',
    sdCornerOpens:
      'This value would pull apart a corner where objects meet, so nothing was changed. Try a value closer to the current one, or keep the dimension driven (in parentheses).',
    sdFilletTooBig:
      'With this radius the arc no longer fits between its lines, so nothing was changed. Try a smaller value, or keep the dimension driven (in parentheses).',
    sdOtherEdgesChanged:
      'To keep the corners together, edges you did not dimension changed length too. Press Ctrl+Z to undo.',
    sdBoxLength: 'Length',
    sdBoxRadius: 'Radius',
    sdBoxDiameter: 'Diameter',
    sdBoxAngle: 'Angle',
    sdBoxAria: 'Dimension value',
    sdBoxHintPlace: 'ƒx drives geometry. Enter applies the value. Esc goes back.',
    sdBoxHintDriving: 'ƒx Driving dimension. Enter applies the value. Esc closes.',
    sdBoxHintDriven: 'Driven dimension (in parentheses). Type a value to let it drive the geometry.',
    sdBoxHintPlain: 'Ordinary dimension. Type a value to drive the geometry. Esc closes.',
    openedParams: 'PARAMETERS: opened Parameters & constraints.',
    openedGeomBuilder: 'GEOMCONSTRAINT: opened the constraint Builder (geometric rules).',
    openedDimBuilder: 'DIMCONSTRAINT: opened the constraint Builder (dimensions).',
    inferOn: 'CONSTRAINTINFER: ON — new lines get matching rules (horizontal, vertical …) and badges while you draw (hold Ctrl to skip).',
    inferOff: 'CONSTRAINTINFER: OFF.',
    traceBlocked: '{cmd}: Trace review is active — exit Trace to edit constraints on the base drawing.',
    pickNeedsModel: 'CONSTRAINT: Switch to Model Space before applying 2D constraints.',
    pickInBedit: 'CONSTRAINT: Block Editor is active ("{name}") — close it before adding drawing-level constraints.',
    solvedHealthy: 'The sketches that can be solved were solved; old rules that were already broken were left unchanged.',
    editKeptBroken: 'Edit applied; old rules that were already broken were left unsolved.',
    solverPartial: 'Solver: {ok}/{total} rules satisfied (largest error {err}).',
    editNearest: 'The objects could not be placed exactly where you put them: the rules only allow a position {d} away, so the nearest one was used. Press Ctrl+Z to undo.',
    gcEllipseSkipped: '{cmd}: {n} selected ellipses were skipped, because an ellipse cannot take rules yet. Click a line, circle, arc, polyline or point.',
    'gcEllipseSkipped#n1': '{cmd}: the selected ellipse was skipped, because an ellipse cannot take rules yet. Click a line, circle, arc, polyline or point.',
    gcEllipseClicked: '{cmd}: an ellipse cannot take rules yet. Click a line, circle, arc, polyline or point.',
    gcConcentricKept: '{cmd}: the arc stays in its outline, so the other object moved to its centre.',
    gcConcentricTear: '{cmd}: refused, because an arc would be pulled loose from the outline it sits in. Nothing changed. Pick a free circle or arc as one of the two.',
    gcCircleCentre: '{cmd}: joined to the centre of the circle, not to its edge. There is no rule yet for a point on a circle. Press Ctrl+Z to undo.',
    rulesRemovedWith: '{cmd}: {n} rules on these objects were removed as well. Press Ctrl+Z to undo.',
    'rulesRemovedWith#n1': '{cmd}: 1 rule on these objects was removed as well. Press Ctrl+Z to undo.',
  },
  da: {
    autoNone: 'Ingen nye bindinger nødvendige — markeringen er allerede beskrevet (eller intet flugter præcist).',
    autoEmpty: 'Intet at binde: tegn først linjer, buer eller cirkler.',
    autoConflict: 'De fundne bindinger er i konflikt med eksisterende bindinger; intet blev tilføjet.',
    autoApplied: 'Tilføjede {n} bindinger og regnede om ({implied} overflødige/dubletter sprunget over).',
    'autoApplied#n1': 'Tilføjede 1 binding og regnede om ({implied} overflødige/dubletter sprunget over).',
    autoFloatingRounds:
      '{n} cirkler er ikke bundet til omridset — Auto-bind gætter aldrig positioner. Brug Vandret/Lodret afstand fra en kant til centrum.',
    'autoFloatingRounds#n1':
      '1 cirkel er ikke bundet til omridset — Auto-bind gætter aldrig positioner. Brug Vandret/Lodret afstand fra en kant til centrum.',
    delPrompt:
      'DELCONSTRAINT: Klik på de objekter, hvis bindinger skal fjernes (Enter når du er færdig) — eller skriv ALLE for at slette alle {n} bindinger:',
    delNothing: 'DELCONSTRAINT: Tegningen har ingen bindinger.',
    delAllConfirmPrompt: 'DELCONSTRAINT: Slet ALLE {n} bindinger i tegningen? Skriv JA for at bekræfte (Enter/Esc fortryder):',
    delAllDone: 'DELCONSTRAINT: Slettede alle {n} bindinger (Ctrl+Z henter dem igen).',
    'delAllDone#n1': 'DELCONSTRAINT: Slettede den eneste binding (Ctrl+Z henter den igen).',
    delSome: 'DELCONSTRAINT: Fjernede {n} bindinger fra {m} objekter.',
    'delSome#n1': 'DELCONSTRAINT: Fjernede 1 binding fra {m} objekter.',
    'delSome#m1': 'DELCONSTRAINT: Fjernede {n} bindinger fra 1 objekt.',
    'delSome#n1m1': 'DELCONSTRAINT: Fjernede 1 binding fra 1 objekt.',
    delNone: 'DELCONSTRAINT: De valgte objekter har ingen bindinger.',
    delCancelled: 'DELCONSTRAINT: Fortrudt — intet slettet.',
    conflictWith: 'Kan ikke opfyldes sammen med: {list}.',
    conflictFix: 'Fjern en af dem, eller ret værdien.',
    conflictAmong: 'Kan ikke opfyldes sammen med de bindinger, der allerede sidder på objekterne: {list}. Intet er ændret.',
    conflictBetween: 'Disse bindinger modsiger hinanden: {list}.',
    rolledBack: 'Tegningen er uændret.',
    fixedBlocks: '{what} er Fast (låst) — solveren må ikke flytte den. Fjern låsen eller sæt målet på et andet objekt.',
    unstable: 'Bindingerne kan ikke opfyldes samtidig med denne værdi (formen ville klappe sammen eller springe).',
    redundantSkip: 'Er allerede bestemt af eksisterende bindinger — intet tilføjet.',
    dofNone: 'Ingen bindinger i tegningen.',
    dofSummary: '{full} helt bestemt · {under} kan stadig flytte sig · {over} overbestemt.',
    dofUnder: 'Kan stadig flytte sig: {list}.',
    dofOver: 'Overbestemt / i konflikt: {list}.',
    dofMarked: 'Farverne viser dem på tegningen; vælg "Markér" for at markere {what}.',
    dofWhatOver: 'de overbestemte objekter (røde)',
    dofSelOver: 'Markér overbestemte ({n})',
    dofSelUnder: 'Markér bevægelige ({n})',
    dofDone: 'Færdig',
    dofPrompt: 'DOFCHECK: markér de nævnte objekter, eller Enter for at afslutte:',
    dofWhatUnder: 'de objekter, der stadig kan flytte sig (lyseblå)',
    dcValue: '{cmd} ({label}): skriv et tal, en variabel (fx bredde) eller en formel (bredde/2) <{val}> — Enter beholder den:',
    dcValueOrSecond: '{cmd} ({label}): skriv et tal, en variabel (fx bredde) eller en formel <{val}>, eller klik på et objekt mere:',
    dcSecond: '{cmd}: klik på det andet objekt til {label}:',
    gcFirst: '{cmd}: vælg det objekt, der bliver stående, til {label}:',
    gcSecond: '{cmd}: vælg det objekt, der skal tilpasses, til {label}:',
    gcNext: '{cmd}: vælg det objekt, der bliver stående, til næste {label} (Esc/Enter afslutter):',
    lockChip: 'Behold {val}',
    gcClickOne: '{cmd}: klik på et objekt for at gøre det {label} (Esc/Enter afslutter):',
    dcFirst: '{cmd}: klik på det første objekt til {label}:',
    dcCompatible: '{cmd}: Klik på et objekt, der kan bruges til {label}.',
    dcCircle: '{cmd}: klik på en cirkel eller bue til {label}:',
    figPickOne: '{cmd}: markeringen viser ikke, hvilken kant du mener, så intet er tilføjet endnu. Klik på kanten til {label}:',
    figPickFirst: '{cmd}: markeringen viser ikke, hvilke kanter eller punkter du mener, så intet er tilføjet endnu. Klik på det første objekt til {label}:',
    dcZeroEdge: '{cmd}: denne kant måler 0 til {label}. Klik på det andet objekt, der skal måles til:',
    figHeight: 'højden, venstre kant',
    figWidth: 'bredden, nederste kant',
    gcFixClick: '{cmd}: klik nær et endepunkt for kun at låse det punkt, eller et andet sted på objektet for at låse det hele (Esc/Enter afslutter):',
    needRound: '"{kind}" kræver en cirkel eller bue (du valgte: {type}).',
    needEdge: '"{kind}" kræver en linje eller polylinje (du valgte: {type}).',
    needEdgeOrRound: '"{kind}" kræver linjer, polylinjer, cirkler eller buer (du valgte: {type}).',
    cannotApply: '"{kind}" kan ikke bruges på {type}.',
    needCount: '"{kind}" kræver mindst {n} objekter.',
    'needCount#n1': '"{kind}" kræver mindst 1 objekt.',
    symAxis: 'Symmetriaksen (3. objekt) skal være en linje eller polylinje (du valgte: {type}).',
    singleDist: '"{kind}" på ét objekt kræver en linje, bue eller polylinje — eller vælg 2 objekter.',
    equalMix: '"Lige store" kræver to cirkler/buer eller to linjer — ikke en blanding.',
    tangentRound: '"Tangent" kræver mindst én cirkel eller bue.',
    hiddenLayer: 'Objektet ligger på et skjult eller frosset lag ("{layer}").',
    lockedLayer: 'Objektet ligger på det låste lag "{layer}" (locked layer). Lås laget op først.',
    badParamName: 'Ugyldigt variabelnavn "{name}" — brug bogstaver, tal eller _ og start med et bogstav (fx bredde).',
    paramError: 'Problem med variabel: {errors}',
    badFormula: '"{expr}" er hverken et tal, en kendt variabel eller en gyldig formel.{known}',
    mustBePositive: '{what} skal være større end 0 (værdien er {v}).',
    needValue: 'Skriv en værdi, en variabel eller en formel for dette mål.',
    valueUpdated: 'Ændrede {what} til {v} og regnede om.',
    removedOne: 'Fjernede "{what}".',
    duplicateRule: '{what} findes allerede på de valgte objekter.',
    fixedCount: 'Holdt på plads af Fix: {n}.',
    fixKept: 'Objektet blev holdt på plads: det er låst med Fix.',
    gripHeldBy: "Intet er ændret: {list} holder punktet, så figuren bliver liggende. Ret værdien for at ændre størrelsen, eller brug Flyt for at flytte hele figuren.",
    "gripHeldBy#n1": "Intet er ændret: {list} holder punktet, så figuren bliver liggende. Ret værdien for at ændre størrelsen, eller brug Flyt for at flytte hele figuren.",
    gripHeldFull: "Intet er ændret: figuren er fuldt bundet, så grebet kan ikke flytte den. Brug Flyt for at flytte hele figuren.",
    andWord: "og",
    gripChangeVar: "Ret {name}",
    gripChangeDim: "Ret målet",
    gripNoChange: "Intet er ændret: bindingerne holder objektet, hvor det er.",
    redundantOn: "{what} på {obj} er allerede bestemt af eksisterende bindinger — intet tilføjet.",
    holesUnbound: "Stadig ikke bundet til omridset: {n} huller ({list}), vist på tegningen.",
    "holesUnbound#n1": "Stadig ikke bundet til omridset: 1 hul ({list}), vist på tegningen.",
    holesAllBound: "Alle huller er bundet til omridset.",
    edgeBetween: "kant {a} – {b}",
    peditPick: 'PEDIT: Vælg en polylinje på tegningen.',
    peditReverse: 'Vend retning',
    peditReversed: 'PEDIT: Polylinjens punktorden er vendt.',
    gripCollapse: 'Grebet blev ignoreret: bundet geometri må ikke klappe sammen til længde eller radius 0.',
    knownVars: ' Kendte variabler: {list}.',
    resolveAll: 'Regnet om: {ok}/{total} bindinger opfyldt.',
    resolveMismatch: 'Regnet om ({ok}/{total}): {what} viser {actual}, men parameteren kræver {expected}.',
    collapseRejected: 'Ændringen er afvist: bundet geometri må ikke klappe sammen til længde eller radius 0.',
    editRejected: 'Ændringen er afvist: bindingerne kunne ikke opfyldes.',
    budgetSkipped: ' ({n} forslag sprunget over pga. tidsgrænsen)',
    'budgetSkipped#n1': ' (1 forslag sprunget over pga. tidsgrænsen)',
    pickTarget: '{label}: klik på {target} på tegningen ({n}/{min}):',
    pickReady: '{label}: {n} objekt(er) valgt — klik på {target} eller tryk Enter for at anvende:',
    tOnly: 'objektet',
    tFirst: 'det 1. objekt',
    tSecond: 'det 2. objekt',
    tAxis: 'evt. et 3. objekt (symmetriakse)',
    tThird: 'evt. et 3. objekt',
    chipApply: 'Anvend nu',
    chipCancel: 'Fortryd',
    pickNone: '{label}: intet her — klik direkte på et passende objekt.',
    pickLocked: '{label}: objektet ligger på et låst lag.',
    pickAgain: '{label}: allerede valgt — klik på et andet objekt.',
    pickInvalid: '{label}: {reason} Vælg et andet objekt.',
    pickedType: '{label}: valgte en {type}.',
    pickApplied: '{label}: tilføjet på {n} objekter og regnet om.',
    'pickApplied#n1': '{label}: tilføjet på 1 objekt og regnet om.',
    pickHelp: 'Klik på objekterne på tegningen; Enter anvender, Esc fortryder.',
    pickCancelled: 'Fortrudt — tegningen er uændret.',
    pickModel: 'Skift til modelrummet før du tilføjer bindinger.',
    pickTrace: 'Afslut Trace-gennemgang før du tilføjer bindinger.',
    delSomeConfirm: 'DELCONSTRAINT: slet {n} binding(er) på de {m} valgte objekt(er)?',
    delPickedPrompt: 'DELCONSTRAINT: {m} objekt(er) valgt ({n} binding(er)) — klik flere, eller Enter for at fjerne dem:',
    dofLegend: 'Farver: grøn = helt bestemt · lyseblå = kan stadig flytte sig · rød = overbestemt.',
    gcNeedCompatible: '{cmd}: klik på et objekt der kan få {label}.',
    gcConflictSkipped: 'Reglen er i modstrid — intet tilføjet.',
    gcAppliedNext: '{cmd}: tilføjede {label} (klik på det næste objekt, eller Esc/Enter for at afslutte).',
    gcDistinct: '{cmd}: vælg et andet, forskelligt objekt.',
    gcAxis: '{cmd}: klik på symmetriaksen (eller tryk Enter for midteraksen):',
    gcMidAxis: 'Midterakse',
    gcApplied: '{cmd}: tilføjede {label} og regnede om.',
    gcSymMid: '{cmd}: tilføjede Symmetrisk om midteraksen og regnede om.',
    cmdFinished: '{cmd}: færdig.',
    cmdCancelled: '{cmd}: fortrudt.',
    dcOtherSecond: '{cmd}: objektet er allerede valgt som første objekt, så intet blev ændret. Klik på et andet objekt, eller tryk Esc for at fortryde.',
    dcSecondFirst: '{cmd}: der er ikke valgt et andet objekt endnu, så intet blev ændret. Klik først på det andet objekt, eller tryk Esc for at fortryde.',
    dcPickLocked: '{cmd}: objektet ligger på det låste lag "{layer}", så intet blev ændret. Lås laget op, eller klik på et andet objekt (Esc fortryder).',
    dcPickUnsupported: '{cmd}: {label} kan ikke bruges på {type}, så intet blev ændret. Klik på en linje, polylinjekant, cirkelkant, bue eller et punkt (Esc fortryder).',
    dcPickCircleRim: '{cmd}: du klikkede inde i en cirkel, så intet blev valgt. Klik på cirklens kant eller dens centrum, eller tryk Esc for at fortryde.',
    dcPickNothingFirst: '{cmd}: intet objekt her. Klik direkte på en linje, polylinjekant, cirkelkant, bue eller et punkt (Esc fortryder).',
    dcPickNothingSecond: '{cmd}: intet objekt her, så intet blev ændret. Klik direkte på det andet objekts kant, eller tryk Esc for at fortryde.',
    dcPositive: '{cmd}: skriv en værdi større end 0 (eller en formel).',
    dcBadOrConflict: 'Ugyldig formel eller modstridende regel.',
    dcApplied: '{cmd}: satte {label} = {v} og regnede om.',
    dcCornerOpens: 'Værdien ville rive et hjørne fra hinanden, hvor objekter mødes, så intet er ændret. Prøv en værdi tættere på den nuværende.',
    dcFilletTooBig: 'Med denne radius kan buen ikke længere være mellem sine linjer, så intet er ændret. Prøv en mindre værdi.',
    dcCurvedSegment: '{cmd}: klik på polylinjens buede stykke (eller en cirkel eller bue) til {label}:',
    rotateRulesRemoved: '{cmd}: {n} regel(er) om vandret eller lodret passede ikke længere til de drejede objekter og er fjernet. Tryk Ctrl+Z for at fortryde.',
    mirrorRulesRemoved: '{cmd}: {n} regel(er) passede ikke til de spejlede objekter og er fjernet. Tryk Ctrl+Z for at fortryde.',
    scaleRulesScaled: '{cmd}: {n} mål på de skalerede objekter er ganget med {k}, så objekterne beholder deres nye størrelse. Tryk Ctrl+Z for at fortryde.',
    sdEnterValue: 'Skriv en værdi, fx 50 (eller en variabel eller formel).',
    sdPositive: 'En længde skal være større end 0. Skriv en større værdi.',
    sdRadiusPositive: 'En radius skal være større end 0. Skriv en større værdi.',
    sdDiameterPositive: 'En diameter skal være større end 0. Skriv en større værdi.',
    sdAngleRange: 'En vinkel skal være større end 0° og mindre end 180°. Skriv en anden værdi.',
    sdParallel: 'De to linjer er parallelle, så der er ingen vinkel mellem dem. Klik på en linje, der ikke er parallel.',
    sdAlreadyDetermined:
      'Andre regler bestemmer allerede denne værdi, så målet er sat på som et drevet mål i parentes. Det viser værdien, men ændrer den ikke.',
    sdDeterminedCannotChange:
      'Andre regler bestemmer allerede denne værdi, så målet kan ikke ændre den. Slet først et af de andre mål eller regler, eller behold dette som et drevet mål (i parentes).',
    sdEdgeGone: 'Objektet er slettet i mellemtiden. Klik på en anden linje, kant, cirkel eller bue.',
    sdAddedDriven: 'Sat på som drevet mål i parentes. Det viser værdien, men ændrer den ikke.',
    sdNotEdgeDim:
      'Kun et mål på én linje, polylinjekant, cirkel eller bue, eller en vinkel mellem to lige kanter, kan styre geometrien.',
    sdLocked: 'Objektet ligger på et låst lag. Lås laget op, og prøv igen.',
    sdPoints: 'Punktafstand',
    sdGap: 'Parallelafstand',
    sdBoxDistance: 'Afstand',
    sdFirstPoint: 'Klik på første endepunkt, hjørne, punkt eller centrum.',
    sdSecondPoint: 'Klik på andet endepunkt, hjørne, punkt eller centrum.',
    sdFirstLine: 'Klik på den første lige kant for at måle vinkelret afstand.',
    sdSecondLine: 'Klik på en parallel kant på en anden linje.',
    sdNeedParallel: 'Vælg en anden parallel kant. Vælg Vinkel, hvis linjerne krydser hinanden.',
    sdAmbiguous: 'Vælg to forskellige, entydige steder. Zoom ind, eller klik fri af overlappende objekter.',
    sdPlaceDistance: 'Placér den styrende afstand ved at klikke, hvor mållinjen skal ligge.',
    sdValueDistance: 'Styrende afstand <{val}>. Enter anvender den. Esc annullerer.',
    sdPick: 'SKETCHDIM: Klik på en kant, cirkel eller bue, eller vælg afstand nedenfor:',
    sdPickInSelection: 'SKETCHDIM: Klik på den kant eller bue af den valgte polylinje, der skal have et mål:',
    sdPlace: 'SKETCHDIM: Placér længden ({orient}), eller vælg afstand eller Vinkel:',
    sdPlaceRadius: 'SKETCHDIM: Klik, hvor radiusmålet skal ligge, eller vælg Diameter:',
    sdPlaceDiameter: 'SKETCHDIM: Klik, hvor diametermålet skal ligge, eller vælg Radius:',
    sdPlaceAngle: 'SKETCHDIM: Før musen ind i den vinkel, der skal have mål, og klik for at placere det:',
    sdValue: 'SKETCHDIM: Skriv længden i feltet, og tryk Enter <{val}>. Enter beholder den, Esc går tilbage:',
    sdValueRadius: 'SKETCHDIM: Skriv radius i feltet, og tryk Enter <{val}>. Enter beholder den, Esc går tilbage:',
    sdValueDiameter: 'SKETCHDIM: Skriv diameteren i feltet, og tryk Enter <{val}>. Enter beholder den, Esc går tilbage:',
    sdValueAngle: 'SKETCHDIM: Skriv vinklen i grader i feltet, og tryk Enter <{val}>. Enter beholder den, Esc går tilbage:',
    sdValueWait: 'SKETCHDIM: Skriv værdien i feltet, og tryk Enter, eller tryk Esc for at gå tilbage og klikke på et andet objekt.',
    sdRepick: 'SKETCHDIM: Målet blev ikke sat på. Klik på et andet objekt, eller tryk Esc for at afslutte.',
    sdOrientZero: 'SKETCHDIM: I den retning måler kanten 0, så målet forbliver ({orient}).',
    dcFigureOrEdge: '{cmd}: Angiv {label} <{val}>, eller klik på en kant:',
    sdNoEdge: 'SKETCHDIM: Der er ingen linje, cirkel eller bue her. Klik direkte på en linje, en polylinjekant, en cirkel eller en bue.',
    sdUnsupported: 'SKETCHDIM: Skitsemål virker på linjer, polylinjer, cirkler og buer. Klik på en af dem.',
    sdArcSegment: 'SKETCHDIM: Det stykke af polylinjen er buet. Klik på en lige kant, eller brug Radius på fanen Parametrisk.',
    sdTooShort: 'SKETCHDIM: Den kant har ingen længde. Klik på en anden kant.',
    sdNotInSelection:
      'SKETCHDIM: Nu kan kun den markerede polylinje få mål. Klik på en af dens kanter, eller tryk Esc og start Skitsemål uden markering.',
    sdApplied: 'SKETCHDIM: {what} = {v}. Geometrien følger målet. Klik på det næste objekt, eller tryk Esc for at afslutte.',
    sdDrivenApplied: 'SKETCHDIM: {msg} Klik på det næste objekt, eller tryk Esc for at afslutte.',
    sdFailed: 'SKETCHDIM: {msg}',
    sdAligned: 'justeret',
    sdHorizontal: 'vandret',
    sdVertical: 'lodret',
    sdChipAligned: 'Justeret',
    sdChipHorizontal: 'Vandret',
    sdChipVertical: 'Lodret',
    sdChipRadius: 'Radius',
    sdChipDiameter: 'Diameter',
    sdChipDriven: 'Tilføj som drevet',
    sdEditUpdated: 'SKETCHDIM: {what} = {v}. Geometrien følger målet.',
    sdMadeDriving: 'SKETCHDIM: Målet styrer nu geometrien ({what} = {v}).',
    sdMakeDriven: 'Gør drevet',
    sdMadeDriven: 'SKETCHDIM: Målet er nu drevet (i parentes). Det viser værdien, men ændrer ikke længere geometrien.',
    sdBlockerDim: 'målet »{what}«',
    sdBlockerRule: 'reglen »{what}« på {obj}',
    sdListOr: '{a} eller {b}',
    sdConflict:
      'Værdien kan ikke bruges på grund af {list} (vist med rødt på tegningen). Ret eller slet først det markerede, eller vælg Tilføj som drevet.',
    sdConflictEdit:
      'Værdien kan ikke bruges på grund af {list} (vist med rødt på tegningen). Ret eller slet først det markerede, eller vælg Gør drevet.',
    sdConflictDriven:
      'Målet kan ikke styre geometrien på grund af {list} (vist med rødt på tegningen). Ret eller slet først det markerede, eller behold målet som drevet.',
    sdCornerOpens:
      'Værdien ville rive et hjørne fra hinanden, hvor objekter mødes, så intet er ændret. Prøv en værdi tættere på den nuværende, eller behold målet som drevet (i parentes).',
    sdFilletTooBig:
      'Med denne radius kan buen ikke længere være mellem sine linjer, så intet er ændret. Prøv en mindre værdi, eller behold målet som drevet (i parentes).',
    sdOtherEdgesChanged:
      'Hjørnerne er holdt samlet, men derfor har andre kanter også fået ny længde, selv om du ikke har målsat dem. Tryk Ctrl+Z for at fortryde.',
    sdBoxLength: 'Længde',
    sdBoxRadius: 'Radius',
    sdBoxDiameter: 'Diameter',
    sdBoxAngle: 'Vinkel',
    sdBoxAria: 'Målets værdi',
    sdBoxHintPlace: 'ƒx styrer geometrien. Enter anvender værdien. Esc går tilbage.',
    sdBoxHintDriving: 'ƒx Styrende mål. Enter anvender værdien. Esc lukker.',
    sdBoxHintDriven: 'Drevet mål (i parentes). Skriv en værdi for at lade det styre geometrien.',
    sdBoxHintPlain: 'Almindeligt mål. Skriv en værdi for at styre geometrien. Esc lukker.',
    openedParams: 'PARAMETERS: åbnede Parametre og bindinger.',
    openedGeomBuilder: 'GEOMCONSTRAINT: åbnede binding-byggeren (geometriske regler).',
    openedDimBuilder: 'DIMCONSTRAINT: åbnede binding-byggeren (mål).',
    inferOn: 'CONSTRAINTINFER: TIL — nye linjer får passende regler (vandret, lodret …) og mærker mens du tegner (hold Ctrl for at springe over).',
    inferOff: 'CONSTRAINTINFER: FRA.',
    traceBlocked: '{cmd}: Trace-gennemgang er aktiv — afslut Trace for at ændre bindinger i grundtegningen.',
    pickNeedsModel: 'BINDING: Skift til Model Space før du tilføjer 2D-bindinger.',
    pickInBedit: 'BINDING: Blokeditoren er aktiv ("{name}") — luk den før du tilføjer bindinger til tegningen.',
    solvedHealthy: 'De skitser der kan løses, blev regnet om; gamle regler der allerede var brudt, blev ikke ændret.',
    editKeptBroken: 'Ændringen er gennemført; gamle regler der allerede var brudt, blev ikke løst.',
    solverPartial: 'Løser: {ok}/{total} regler opfyldt (største fejl {err}).',
    editNearest: 'Objekterne kunne ikke placeres præcist, hvor du satte dem: reglerne tillader kun en placering {d} derfra, så den nærmeste blev brugt. Tryk Ctrl+Z for at fortryde.',
    gcEllipseSkipped: '{cmd}: {n} valgte ellipser blev sprunget over, fordi en ellipse endnu ikke kan få regler. Klik på en linje, cirkel, bue, polylinje eller et punkt.',
    'gcEllipseSkipped#n1': '{cmd}: den valgte ellipse blev sprunget over, fordi en ellipse endnu ikke kan få regler. Klik på en linje, cirkel, bue, polylinje eller et punkt.',
    gcEllipseClicked: '{cmd}: en ellipse kan endnu ikke få regler. Klik på en linje, cirkel, bue, polylinje eller et punkt.',
    gcConcentricKept: '{cmd}: buen bliver i sin kontur, så det andet objekt blev flyttet til dens centrum.',
    gcConcentricTear: '{cmd}: afvist, fordi en bue ville blive revet løs fra den kontur, den sidder i. Intet er ændret. Vælg en fri cirkel eller bue som en af de to.',
    gcCircleCentre: '{cmd}: samlet med cirklens centrum, ikke med dens kant. Der findes endnu ingen regel for et punkt på en cirkel. Tryk Ctrl+Z for at fortryde.',
    rulesRemovedWith: '{cmd}: {n} regler på disse objekter blev også fjernet. Tryk Ctrl+Z for at fortryde.',
    'rulesRemovedWith#n1': '{cmd}: 1 regel på disse objekter blev også fjernet. Tryk Ctrl+Z for at fortryde.',
  },
};

export function paramLang(lang?: AppLanguage): AppLanguage {
  return lang ?? readAppLanguage();
}

/**
 * The singular variant of a message when its count is 1 (oversaet-rest-kommandoer-01): `key#n1` for {n} = 1,
 * `key#m1` for {m} = 1 and `key#n1m1` for both. Without such a variant the message itself is used.
 */
function countedKey(key: string, vars?: Record<string, string | number>): string {
  if (!vars) return key;
  const ones = ['n', 'm'].filter((name) => vars[name] !== undefined && Number(vars[name]) === 1);
  const variant = ones.length ? `${key}#${ones.map((name) => `${name}1`).join('')}` : '';
  return variant && MESSAGES.en[variant] ? variant : key;
}

export function paramMsg(messageKey: string, vars?: Record<string, string | number>, lang?: AppLanguage): string {
  const l = paramLang(lang);
  const key = countedKey(messageKey, vars);
  const enBase = MESSAGES.en[key] ?? key;
  let text: string;
  if (l === 'en') {
    text = enBase;
  } else {
    const tr = trUi(enBase, l, 'param');
    text = tr !== enBase ? tr : (MESSAGES[l]?.[key] ?? enBase);
  }
  if (vars) for (const [k, v] of Object.entries(vars)) text = text.split(`{${k}}`).join(String(v));
  return text;
}

export function constraintKindName(kind: Kind, lang?: AppLanguage): string {
  const l = paramLang(lang);
  const enBase = CONSTRAINT_KIND_NAMES.en[kind] ?? kind;
  if (l === 'en') return enBase;
  const tr = trUi(enBase, l, 'constraintKind');
  if (tr !== enBase) return tr;
  return CONSTRAINT_KIND_NAMES[l]?.[kind] ?? enBase;
}

/** Disambiguate the shared Length / distance tool once its targets are known. */
export function dimensionTargetLabel(kind: Kind, targets: readonly CadEntity[], lang?: AppLanguage): string {
  const l = paramLang(lang);
  if (kind === 'distance') {
    if (targets.length === 2) {
      return `${trUi('Distance', l)} · ${entityTypeName(targets[0].type, l)} ↔ ${entityTypeName(targets[1].type, l)}`;
    }
    if (targets[0]?.type === 'line') return `${trUi('Length', l)} · ${entityTypeName('line', l)}`;
  }
  return constraintKindName(kind, l);
}

export function constraintKindHelp(kind: Kind, lang?: AppLanguage): string {
  const l = paramLang(lang);
  const enBase = CONSTRAINT_KIND_HELP.en[kind] ?? '';
  if (l === 'en') return enBase;
  const tr = trUi(enBase, l, 'constraintHelp');
  if (tr !== enBase) return tr;
  return CONSTRAINT_KIND_HELP[l]?.[kind] ?? enBase;
}

function fmt(n: number, prec = 2): string {
  return String(Number(n.toFixed(Math.max(0, Math.min(6, prec)))));
}

/** Plain object-type noun ("line" / "linje"). */
export function entityTypeName(type: string, lang?: AppLanguage): string {
  const l = paramLang(lang);
  const names: Record<string, [string, string]> = {
    line: ['line', 'linje'], circle: ['circle', 'cirkel'], arc: ['arc', 'bue'], polyline: ['polyline', 'polylinje'],
    point: ['point', 'punkt'], ellipse: ['ellipse', 'ellipse'], spline: ['spline', 'spline'], text: ['text', 'tekst'],
    mtext: ['text', 'tekst'], insert: ['block', 'blok'], hatch: ['hatch', 'skravering'], dimension: ['dimension', 'målsætning'],
  };
  const n = names[type];
  if (!n) return type;
  if (l === 'en') return n[0];
  const tr = trUi(n[0], l, 'entityNoun');
  return tr !== n[0] ? tr : (l === 'da' ? n[1] : n[0]);
}

/** Use position as well as size to distinguish objects of the same type. */
export function describeEntity(e: CadEntity | undefined, lang?: AppLanguage, prec = 2): string {
  const l = paramLang(lang);
  const tr = (en: string, daFallback: string) => {
    if (l === 'en') return en;
    const t = trUi(en, l, 'entityDesc');
    return t !== en ? t : (l === 'da' ? daFallback : en);
  };
  if (!e) return tr('(deleted object)', '(slettet objekt)');
  const at = (p: Point2D | undefined) => p ? ` (${fmt(p.x, prec)}, ${fmt(p.y, prec)})` : '';
  switch (e.type) {
    case 'line':
      return `${tr('Line', 'Linje')} ${fmt(Math.hypot(e.p2.x - e.p1.x, e.p2.y - e.p1.y), prec)}${at({
        x: (e.p1.x + e.p2.x) / 2,
        y: (e.p1.y + e.p2.y) / 2,
      })}`;
    case 'circle':
      return `${tr('Circle', 'Cirkel')} Ø${fmt(e.radius * 2, prec)}${at(e.center)}`;
    case 'arc':
      return `${tr('Arc', 'Bue')} R${fmt(e.radius, prec)}${at(e.center)}`;
    case 'polyline':
      return `${tr('Polyline', 'Polylinje')} (${e.vertices.length} ${tr('pts', 'pkt.')})${at(e.vertices[0])}`;
    case 'point':
      return `${tr('Point', 'Punkt')}${at(e.position)}`;
    case 'ellipse':
      return `${tr('Ellipse', 'Ellipse')}${at(e.center)}`;
    case 'spline':
      return `${tr('Spline', 'Spline')}${at(e.points[0])}`;
    default:
      return e.type;
  }
}

/** "Vandret · Linje 120" / "Længde = bredde (150) · Linje 150". */
export function describeConstraint(c: ParametricConstraint, doc: CadDocument, lang?: AppLanguage): string {
  const l = paramLang(lang);
  const byId = new Map(doc.entities.map((e) => [e.id, e]));
  const objects = [...new Set(c.entityIds)].map((id) => describeEntity(byId.get(id), l, doc.settings.precision)).join(' + ');
  const pointNoteEn = ' (one point only)';
  const pointNoteTr = l === 'en' ? pointNoteEn : trUi(pointNoteEn, l, 'entityDesc');
  const pointNote =
    c.kind === 'fix' && c.anchorPoints?.length
      ? (pointNoteTr !== pointNoteEn ? pointNoteTr : (l === 'da' ? ' (kun ét punkt)' : pointNoteEn))
      : '';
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
