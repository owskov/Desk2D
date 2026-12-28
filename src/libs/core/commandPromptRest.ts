// oversaet-prompter-rest: the command prompts that F9 (commandPromptText.ts) left in English, with the same
// `prompt.*` catalog path and placeholders: {v} a number, {o} an [option list], {d} a <default>, {t} a name or
// value that stays as written, {w} an English word or phrase shown with PROMPT_WORDS (or its history line part).
// Variants the engine writes as separate sentences (e.g. "keeps"/"replaces originals") get one key each.

/** English instruction template → catalog key. The English catalog value is the template itself. */
export const PROMPT_KEYS_REST: ReadonlyArray<readonly [key: string, template: string]> = [
  // TCOUNT
  ["prompt.tcount.objectPickNumbering", "(1 object) · {w0} ({t0}): Pick a numbering below, or type prefix,start,step (optional: digits,suffix,x|y):"],
  ["prompt.tcount.objectsPickNumbering", "({v0} objects) · {w0} ({t0}): Pick a numbering below, or type prefix,start,step (optional: digits,suffix,x|y):"],
  // STROKEFONT
  ["prompt.strokefont.textFontEditable", "({v0} text): font {t0} · editable copy kept on hidden layer \"STROKEFONT-SOURCE\" — press Enter to convert:"],
  ["prompt.strokefont.textFontNo", "({v0} text): font {t0} · no editable copy — press Enter to convert:"],
  ["prompt.strokefont.textsFontEditable", "({v0} texts): font {t0} · editable copy kept on hidden layer \"STROKEFONT-SOURCE\" — press Enter to convert:"],
  ["prompt.strokefont.textsFontNo", "({v0} texts): font {t0} · no editable copy — press Enter to convert:"],
  // WORKSHEET
  ["prompt.worksheet.rowSAll", "{v0} row(s) — all objects. Click where the table goes, or choose {o0}:"],
  ["prompt.worksheet.rowSAll2", "{v0} row(s) — all objects. Click where the table goes:"],
  ["prompt.worksheet.rowSObjects", "{v0} row(s) — objects on the current layer. Click where the table goes, or choose {o0}:"],
  ["prompt.worksheet.rowSObjects2", "{v0} row(s) — objects on the current layer. Click where the table goes:"],
  ["prompt.worksheet.rowSGeometry", "{v0} row(s) — geometry only (no dimensions or text). Click where the table goes, or choose {o0}:"],
  ["prompt.worksheet.rowSGeometry2", "{v0} row(s) — geometry only (no dimensions or text). Click where the table goes:"],
  // DIMSCALE
  ["prompt.dimscale.enterOverall", "Enter overall dimension scale factor (current {v0}):"],
  // DIMAUTOSPACE
  ["prompt.dimautospace.dimensionSNeed", "{v0} dimension(s) need spacing or have crossing extension lines (ghost shows the result: shorter inside, longer outside). Move them all outward, or pick which ones:"],
  // place (any command)
  ["prompt.place.clickEdgeArrow", "Click the edge for the arrow tip, or type x,y:"],
  ["prompt.place.clickWhereGoes", "Click where the {w0} goes (Esc cancels):"],
  ["prompt.place.clickPlaceOsnap", "Click to place the {w0} (OSNAP on), or type x,y. Esc cancels:"],
  // DIMINSPECT
  ["prompt.diminspect.dimensionPressEnter", "({v0} dimension): {w0} · \"{t0}\" · {t1} — press Enter to apply, or type label,rate (e.g. KONTROL,{v1}%):"],
  ["prompt.diminspect.dimensionsPressEnter", "({v0} dimensions): {w0} · \"{t0}\" · {t1} — press Enter to apply, or type label,rate (e.g. KONTROL,{v1}%):"],
  // ARCTEXT
  ["prompt.arctext.outsideHeightPress", "Outside · {w0} · height {v0} — press Enter to place, or choose an option / type a height:"],
  ["prompt.arctext.insideHeightPress", "Inside · {w0} · height {v0} — press Enter to place, or choose an option / type a height:"],
  ["prompt.arctext.typeTextPlace", "Type the text to place along the arc, then press Enter:"],
  // ATTEDIT
  ["prompt.attedit.clickBlockWhose", "Click the block whose values you want to edit:"],
  // XCLIP
  ["prompt.xclip.clickXrefImage", "Click the Xref (or image) to clip:"],
  ["prompt.xclip.clickBlockXrefImage", "Click the block, Xref or image to clip:"],
  // IMAGECLIP
  ["prompt.imageclip.clickImageXref", "Click the image (or Xref) to clip:"],
  // IMAGEATTACH / PDFATTACH on the cursor (billede-placering-01, engine/underlayPlacement.ts)
  ["prompt.underlay.corner", "Click the corner of \"{t0}\" (OSNAP on), or type x,y · Enter = middle of the view · Esc cancels:"],
  ["prompt.underlay.width", "Drag or type the width of \"{t0}\" <{v0}> · Enter keeps it · Esc cancels:"],
  // XBIND
  ["prompt.xbind.clickXrefBind", "Click the Xref to bind into this drawing:"],
  // WBLOCK
  ["prompt.wblock.clickBlockSheet", "Click the block on the sheet to save as a file (Esc = cancel):"],
  // XBIND
  ["prompt.xbind.insertMergeLayers", "Insert to merge layers, or Bind to prefix them:"],
  // clip (any command)
  ["prompt.clip.pickFirstCorner", "Pick first corner of clip boundary (or {o0} to remove clip):"],
  ["prompt.clip.pickFirstCornerBlock", "Pick first corner of a rectangular clip boundary, or {o0}:"],
  ["prompt.clip.pickFirstCornerXref", "Pick first corner of clip boundary, or {o0} (or {o1} to remove clip):"],
  ["prompt.clip.polygonFirst", "Click the first corner of the clip polygon:"],
  ["prompt.clip.polygonNext", "Click the next corner of the clip polygon ({v0} so far), or {o0}:"],
  // WBLOCK
  ["prompt.wblock.objectPickBase", "({v0} object): Pick the base point the new file will use as {v1},{v2} (Enter = {v3},{v4}):"],
  ["prompt.wblock.objectsPickBase", "({v0} objects): Pick the base point the new file will use as {v1},{v2} (Enter = {v3},{v4}):"],
  ["prompt.wblock.clickObjectsSave", "Click the objects to save (click again to deselect), then press Enter:"],
  // ATTDEF
  ["prompt.attdef.clickWhereNew", "Click where the new field \"{t0}\" goes on the block (Esc = cancel):"],
  ["prompt.attdef.clickWhereFree", "Click where the field \"{t0}\" goes on the drawing (Esc = cancel):"],
  ["prompt.attdef.nextFreeField", "Next field: type NAME or NAME=default, or press Enter when done:"],
  // DYNBLOCKEDITOR
  ["prompt.dynblockeditor.clickBlockPlace", "Click the block to place the \"{t0}\" grip (above side moves):"],
  ["prompt.dynblockeditor.clickBlockPlace2", "Click the block to place the \"{t0}\" grip (right side moves):"],
  ["prompt.dynblockeditor.clickBlockPlace3", "Click the block to place the {w0} \"{t0}\":"],
  // XATTACH
  ["prompt.xattach.clickPlacePress", "Click to place \"{t0}\", or press Enter for {v0},{v1}. Scale {v2}, rotation {v3}°."],
  // ATTDEF
  ["prompt.attdef.addedNextField", "Added \"{t0}\". Next field for \"{t1}\": type NAME or NAME=default (Enter = done):"],
  // XATTACH
  ["prompt.xattach.enterScaleFactor", "Enter scale factor <{v0}>:"],
  ["prompt.xattach.enterRotationAngle", "Enter rotation angle in degrees <{v0}>:"],
  // BOLTHOLES
  ["prompt.boltholes.clickEdgeEach", "Click the edge of each hole or drag a box around the holes, then press Enter:"],
  // CUTLIST
  ["prompt.cutlist.noClosedPanels", "No closed panels found — {w0}. Close them with Geometry Doctor? {o0} <{d0}>:"],
  ["prompt.cutlist.materialThicknessBirch", "{w0}. Material and thickness ({t0}) <{t1}>, e.g. \"Birch {v0}\":"],
  // A box keeps its own thickness and leaves the material open, so the default is a number only (<6>).
  ["prompt.cutlist.thicknessOnlyBirch", "{w0}. Material and thickness ({t0}) <{v1}>, e.g. \"Birch {v0}\":"],
  ["prompt.cutlist.clickWherePlace", "({t0}): Click where to place the table (top-left corner) {o0}:"],
  // DOGBONE
  ["prompt.dogbone.tBoneEnter", "({w0}, T-bone, {w1}): Enter your router bit diameter ({t0}) — a round relief this size is cut into each corner so square parts fit snugly:"],
  ["prompt.dogbone.tBoneEnterDef", "({w0}, T-bone, {w1}): Enter your router bit diameter ({t0}) <{v0}> — a round relief this size is cut into each corner so square parts fit snugly:"],
  ["prompt.dogbone.dogBoneEnter", "({w0}, dog-bone, {w1}): Enter your router bit diameter ({t0}) — a round relief this size is cut into each corner so square parts fit snugly:"],
  ["prompt.dogbone.dogBoneEnterDef", "({w0}, dog-bone, {w1}): Enter your router bit diameter ({t0}) <{v0}> — a round relief this size is cut into each corner so square parts fit snugly:"],
  ["prompt.dogbone.selectClosedPockets", "Select the closed pockets, slots or part outlines to relieve (click, W/C window, Enter when done):"],
  // PLACETABLE
  ["prompt.placetable.clickWhereTop", "Click where the top-left corner of the {w0} goes (or type x,y) — Esc cancels:"],
  // DATAEXTRACTION
  ["prompt.dataextraction.clickObjectsDrag", "Click objects or drag a box around them, then press Enter to continue:"],
  // BLOCK
  ["prompt.block.selectObjectsInclude", "Select objects to include in block (click to pick, Enter when done):"],
  // PAN
  ["prompt.pan.dragCanvasPan", "Drag canvas to pan viewport (Esc or Enter to exit)"],
  // SELECT
  ["prompt.select.clickObjectsEnter", "Click objects or enter {o0} (Enter when done):"],
  // GROUP
  ["prompt.group.selectAtLeast", "Select at least two objects, then press Enter:"],
  // UNGROUP
  ["prompt.ungroup.selectGroupedObjects", "Select grouped objects, then press Enter:"],
  // UCS
  ["prompt.ucs.specifyNewOrigin", "Specify new origin point or {o0}:"],
  // BOUNDARY
  ["prompt.boundary.pickInternalPoint", "Pick internal point inside any enclosed region of lines/arcs/polylines:"],
  // WIPEOUT
  ["prompt.wipeout.specifyFirstCorner", "Specify first corner point of masking polygon (or {o0}):"],
  // LENGTHEN
  ["prompt.lengthen.modeDeltaClick", "Mode=Delta (+{v0}). Click open line, arc, polyline, or spline near end or {o0}:"],
  // CENTERMARK
  ["prompt.centermark.selectCircleArc", "Select circle or arc to add center mark (Esc to finish):"],
  // CENTERLINE
  ["prompt.centerline.selectFirstLine", "Select first line:"],
  // EXPLODE
  ["prompt.explode.clickPolylineBlock", "Click a polyline, block, dimension, or hatch to explode (or type ALL):"],
  // JOIN
  ["prompt.join.selectAtLeast", "Select at least {v0} connected lines, arcs, or open polylines (Enter when done):"],
  // PEDIT
  ["prompt.pedit.enterOption", "Enter option {o0}:"],
  // POLYGON
  ["prompt.polygon.enterNumberSides", "Enter number of sides <{v0}>, {o0}, or click center:"],
  // SPLINE
  ["prompt.spline.specifyFirstFit", "Specify first fit point or {o0}:"],
  // XLINE
  ["prompt.xline.specifyPoint", "Specify point or {o0}:"],
  // POINT
  ["prompt.point.specifyPointLocation", "Specify point location (Esc to finish):"],
  // DONUT
  ["prompt.donut.specifyCenterPoint", "Specify center point (Inner Ø={v0}, Outer Ø={v1}) or {o0}:"],
  // REVCLOUD
  ["prompt.revcloud.specifyFirstPoint", "Specify first point of revision cloud:"],
  // MIRROR
  ["prompt.mirror.specifyFirstPoint", "Specify first point of mirror line:"],
  // CHAMFER
  ["prompt.chamfer.dDSelect", "(D{v0}={v1}, D{v2}={v3}) Select first line or {o0}:"],
  // STRETCH
  ["prompt.stretch.specifyFirstCorner", "Specify first corner of crossing window around vertices to stretch:"],
  // BREAK
  ["prompt.break.selectLinePolyline", "Select line, polyline, circle, arc, ellipse, or spline to break:"],
  // MATCHPROP
  ["prompt.matchprop.selectSourceObject", "Select source object:"],
  // ALIGN
  ["prompt.align.selectObjectsAlign", "Select objects to align (click to pick, Enter when done):"],
  ["prompt.align.specifyFirstSource", "Specify first source point:"],
  // TEXT
  ["prompt.text.specifyStartPoint", "Specify start point (Height={v0}) or {o0}:"],
  // LEADER
  ["prompt.leader.specifyArrowheadPoint", "Specify arrowhead point:"],
  // ID
  ["prompt.id.specifyPointInspect", "Specify point to inspect:"],
  // -LAYER
  ["prompt.layer.enterOption", "Enter an option {o0} <{d0}>:"],
  // LIST
  ["prompt.list.clickObjectsDrag", "Click objects or drag a box. Enter lists, Esc cancels."],
  // POLYGON
  ["prompt.polygon.sidesSpecifyCenter", "({v0} sides) Specify center of polygon or {o0}:"],
  // M2P
  ["prompt.m2p.specifySecondPoint", "Specify second point of midpoint:"],
  // FROM
  ["prompt.from.enterOffsetDx", "Enter offset (@dx,dy) or pick offset point:"],
  // POLYGON
  ["prompt.polygon.sidesEdgeSpecify", "({v0} sides, Edge) Specify second endpoint of edge:"],
  ["prompt.polygon.sidesCircumscribedSpecify", "({v0} sides, Circumscribed) Specify radius or {o0}:"],
  ["prompt.polygon.sidesInscribedSpecify", "({v0} sides, Inscribed) Specify radius or {o0}:"],
  // ELLIPSE
  ["prompt.ellipse.specifyEndpointMajor", "Specify endpoint of major axis:"],
  ["prompt.ellipse.specifyDistanceOther", "Specify distance to other axis:"],
  // ELLIPSE Axis end and Arc (tegn-pline-ellipse-01)
  ["prompt.ellipse.axisEnd", "Specify axis endpoint of ellipse or {o0}:"],
  ["prompt.ellipse.arcAxisEnd", "Specify axis endpoint of elliptical arc or {o0}:"],
  ["prompt.ellipse.arcCenter", "Specify center of elliptical arc or {o0}:"],
  ["prompt.ellipse.otherEnd", "Specify other endpoint of axis:"],
  ["prompt.ellipse.startAngle", "Specify start angle:"],
  ["prompt.ellipse.endAngle", "Specify end angle:"],
  // SPLINE
  ["prompt.spline.specifyNextFit", "Specify next fit point or {o0} (Enter to finish):"],
  // XLINE
  ["prompt.xline.specifyThroughPoint", "Specify through point:"],
  ["prompt.xline.specifyAnotherThrough", "Specify another through point (Esc to finish):"],
  // REVCLOUD
  ["prompt.revcloud.specifyNextPoint", "Specify next point or {o0} (Enter to finish):"],
  // MIRROR
  ["prompt.mirror.specifySecondPoint", "Specify second point of mirror line:"],
  ["prompt.mirror.eraseSourceObjects", "Erase source objects? {o0} <{d0}>:"],
  // -ARRAY typed prompts (array-fra-script-01)
  ["prompt.arraycli.type", "Enter array type {o0} <{d0}>:"],
  ["prompt.arraycli.rows", "Enter the number of rows <{v0}>:"],
  ["prompt.arraycli.columns", "Enter the number of columns <{v0}>:"],
  ["prompt.arraycli.rowDistance", "Enter the distance between rows <{v0}>:"],
  ["prompt.arraycli.columnDistance", "Enter the distance between columns <{v0}>:"],
  ["prompt.arraycli.center", "Specify center point of array:"],
  ["prompt.arraycli.count", "Enter the number of items in the array <{v0}>:"],
  ["prompt.arraycli.fill", "Specify the angle to fill, negative for clockwise <{v0}>:"],
  ["prompt.arraycli.rotate", "Rotate arrayed objects? {o0} <{d0}>:"],
  ["prompt.arraycli.path", "Select the path curve (line, arc, circle, polyline or spline):"],
  ["prompt.arraycli.method", "Enter method {o0} <{d0}>:"],
  ["prompt.arraycli.pathCount", "Enter the number of items along the path <{v0}>:"],
  ["prompt.arraycli.pathDistance", "Enter the distance between items <{v0}>:"],
  ["prompt.arraycli.align", "Align items to the path? {o0} <{d0}>:"],
  // CHAMFER
  ["prompt.chamfer.dDSelect2", "(D{v0}={v1}, D{v2}={v3}) Select second line:"],
  // STRETCH
  ["prompt.stretch.noVerticesInside", "No vertices inside window — specify first corner of crossing window:"],
  ["prompt.stretch.objectSSelected", "({v0} object(s) selected) Specify base point:"],
  ["prompt.stretch.specifyOppositeCorner", "Specify opposite corner of stretch window:"],
  ["prompt.stretch.objectSSpecify", "({v0} object(s)) Specify second point of displacement:"],
  // BREAK
  ["prompt.break.specifySecondBreak", "Specify second break point (or click same point to split):"],
  ["prompt.break.specifySecondOrFirst", "Specify second break point or {o0}:"],
  ["prompt.break.specifyFirstBreak", "Specify first break point:"],
  ["prompt.break.specifySecondOnly", "Specify second break point:"],
  // MATCHPROP
  ["prompt.matchprop.sourceClickDestination", "Source=\"{t0}\" ({t1}). Click destination objects (Esc to finish):"],
  // ALIGN
  ["prompt.align.specifyFirstDestination", "Specify first destination point:"],
  ["prompt.align.specifySecondSource", "Specify second source point:"],
  ["prompt.align.specifySecondDestination", "Specify second destination point:"],
  ["prompt.align.scaleObjectsBased", "Scale objects based on alignment points? {o0} <{d0}>:"],
  // DIVIDE
  ["prompt.divide.enterNumberEqual", "Enter number of equal segments or {o0}:"],
  // MEASURE
  ["prompt.measure.enterSegmentLength", "Enter segment length interval or {o0}:"],
  // TEXT
  ["prompt.text.typeTextString", "Type text string in command line and press Enter:"],
  // tekst-i-drejet-ucs-01: TEXT asks height, then rotation; UCS Z and Origin; PDMODE and PDSIZE.
  ["prompt.text.specifyHeightDefault", "Specify height <{v0}>:"],
  ["prompt.text.specifyRotationOfText", "Specify rotation angle of text <{v0}>:"],
  ["prompt.ucs.rotationAboutZ", "Specify rotation angle about Z axis <{v0}>:"],
  ["prompt.ucs.newOriginDefault", "Specify new origin point <{v0},{v1}>:"],
  ["prompt.pdmode.enterNewValue", "Enter new value for PDMODE <{v0}>:"],
  ["prompt.pdsize.enterNewValue", "Enter new value for PDSIZE <{v0}>:"],
  // LEADER
  ["prompt.leader.specifyNextLanding", "Specify next landing point or press Enter to type callout text:"],
  ["prompt.leader.specifyLandingPoint", "Specify landing point:"],
  // DIST
  ["prompt.dist.specifySecondPoint", "Specify second point:"],
  // AREA
  ["prompt.area.pickAtLeast", "({v0}/{v1}) Pick at least three corners:"],
  ["prompt.area.ptsSpecifyNext", "({v0} pts) Specify next corner point (Enter to calculate):"],
  // WIPEOUT
  ["prompt.wipeout.ptsSpecifyNext", "({v0} pts) Specify next corner or {o0} (Enter to finish):"],
  // UCS
  ["prompt.ucs.specifyPointAlong", "Specify point along new +X axis (or press Enter for {v0}°):"],
  // CENTERLINE
  ["prompt.centerline.selectSecondLine", "Select second line:"],
  // -LAYER
  ["prompt.layer.enterNameNew", "Enter name for new layer (becomes current):"],
  ["prompt.layer.enterNameList", "Enter name list for new layer(s):"],
  ["prompt.layer.enterLayerName", "Enter layer name to make current:"],
  ["prompt.layer.enterColorName", "Enter color ({v0}{v1} or name):"],
  ["prompt.layer.enterLayerName2", "Enter layer name(s) to turn ON:"],
  ["prompt.layer.enterLayerName3", "Enter layer name(s) to turn OFF:"],
  ["prompt.layer.enterLayerName4", "Enter layer name(s) to freeze:"],
  ["prompt.layer.enterLayerName5", "Enter layer name(s) to thaw:"],
  ["prompt.layer.enterLayerName6", "Enter layer name(s) to lock:"],
  ["prompt.layer.enterLayerName7", "Enter layer name(s) to unlock:"],
  ["prompt.layer.enterPlotPreference", "Enter plot preference {o0} <{d0}>:"],
  ["prompt.layer.enterLayerName8", "Enter layer name(s) for color {t0} <{v0}>:"],
  ["prompt.layer.enterLayerName9", "Enter layer name(s) for plot=Plot <{v0}>:"],
  ["prompt.layer.enterLayerName10", "Enter layer name(s) for plot=No <{v0}>:"],
  // BOLTHOLES
  ["prompt.boltholes.clickEdgeEach2", "Click the edge of each hole or drag a box around the holes, then press Enter (Esc cancels):"],
  // CHAMFER
  ["prompt.chamfer.enterSecondChamfer", "Enter second chamfer distance <{v0}>:"],
  ["prompt.chamfer.dDSelect3", "(D{v0}={v1}, D{v2}={v3}) Select first line:"],
  // LEADER
  ["prompt.leader.enterCalloutText", "Enter callout text and press Enter:"],
  // M2P
  ["prompt.m2p.specifyFirstPoint", "Specify first point of midpoint:"],
  // UCS
  ["prompt.ucs.enterZAxis", "Enter Z-axis rotation angle in degrees:"],
  // LENGTHEN
  ["prompt.lengthen.enterDeltaLength", "Enter delta length (positive or negative):"],
  ["prompt.lengthen.enterPercentage", "Enter percentage (e.g. {v0} or {v1}):"],
  ["prompt.lengthen.enterDesiredTotal", "Enter desired total length:"],
  ["prompt.lengthen.modeDeltaClick2", "Mode=delta ({v0}). Click open line, arc, polyline, or spline near end to lengthen:"],
  ["prompt.lengthen.modePercentClick", "Mode=percent ({v0}). Click open line, arc, polyline, or spline near end to lengthen:"],
  ["prompt.lengthen.modeTotalClick", "Mode=total ({v0}). Click open line, arc, polyline, or spline near end to lengthen:"],
  // POLYGON
  ["prompt.polygon.sidesEdgeSpecify2", "({v0} sides, Edge) Specify first endpoint of edge:"],
  ["prompt.polygon.sidesCircumscribedSpecify2", "({v0} sides, Circumscribed) Specify radius:"],
  ["prompt.polygon.sidesInscribedSpecify2", "({v0} sides, Inscribed) Specify radius:"],
  // XLINE
  ["prompt.xline.horizontalSpecifyThrough", "(Horizontal) Specify through point:"],
  ["prompt.xline.verticalSpecifyThrough", "(Vertical) Specify through point:"],
  ["prompt.xline.enterAngleDegrees", "Enter angle in degrees:"],
  ["prompt.xline.angleSpecifyThrough", "(Angle={v0}°) Specify through point:"],
  // DONUT
  ["prompt.donut.specifyInsideDiameter", "Specify inside diameter <{v0}>:"],
  ["prompt.donut.specifyOutsideDiameter", "Specify outside diameter <{v0}>:"],
  ["prompt.donut.enterInsideDiameter", "Enter inside diameter:"],
  ["prompt.donut.enterOutsideDiameter", "Enter outside diameter (current {v0}):"],
  ["prompt.donut.enterOutsideDiameter2", "Enter outside diameter:"],
  ["prompt.donut.specifyCenterPoint2", "Specify center point (Inner Ø={v0}, Outer Ø={v1}):"],
  // HATCH
  ["prompt.hatch.islandPickInternal", "(Island={t0}) Pick internal point:"],
  ["prompt.hatch.enterCustomPat", "Enter custom .PAT pattern name:"],
  ["prompt.hatch.enterPatternName", "Enter pattern name (SOLID, CROSS, NET, ... or loaded .PAT):"],
  ["prompt.hatch.patternPickInternal", "(Pattern={t0}) Pick internal point:"],
  // -HATCH P <pattern> in a script or on the command line: the scale and the angle (script-svar-01).
  ["prompt.hatch.patternScale", "Specify a scale for the pattern <{v0}>:"],
  ["prompt.hatch.patternAngle", "Specify an angle for the pattern <{v0}>:"],
  // The first HATCH step (commandRunner HATCH start). The [option list] shows the chip words, like every other prompt.
  ["prompt.hatch.pickInternalPatternIsland", "Pick internal point (Pattern={t0}, Island={t1}, GapTol={t2}) or {o0}:"],
  // CHAMFER
  ["prompt.chamfer.enterFirstChamfer", "Enter first chamfer distance:"],
  // DIVIDE
  ["prompt.divide.blockEnterNumber", "(Block={v0}) Enter number of equal segments:"],
  // MEASURE
  ["prompt.measure.blockEnterSegment", "(Block={v0}) Enter segment length interval:"],
  // PEDIT
  ["prompt.pedit.specifyNewGlobal", "Specify new global width ({v0} = default):"],
  // TEXT
  ["prompt.text.enterTextHeight", "Enter text height:"],
  ["prompt.text.specifyCenterPoint", "Specify center point (Height={v0}):"],
  ["prompt.text.specifyStartPoint2", "Specify start point (Height={v0}):"],
  // AREA
  ["prompt.area.selectClosedObject", "Select closed object (circle, polyline, ellipse, region, hatch):"],
  // ENGRAVE
  ["prompt.engrave.clickInsidePart", "Click inside the part to place \"{t0} / {t1}\" (rot {v0}°) {o0}:"],
  ["prompt.engrave.clickInsidePart2", "Click inside the part to place \"{t0}\" (rot {v0}°) {o0}:"],
  // NESTREMNANT
  ["prompt.nestremnant.clickOutlineRemnant", "Click the outline of the remnant (closed polyline, circle or region), or click inside it. Esc cancels."],
  // CALIBRATE
  ["prompt.calibrate.pickFirstPoint", "({w0}): Pick the first point of a distance you know:"],
  // pick (any command)
  ["prompt.pick.click", "Click {w0}:"],
  ["prompt.pick.selectClickW", "Select {w0} (click, or W / C for a window), then Enter:"],
  // SELLAYER
  ["prompt.sellayer.clickObjectLayer", "Click an object on the layer, or choose a layer (Enter = \"{v0}\"):"],
  // SPLINEDIT
  ["prompt.splinedit.controlPointsClosed", "(Control points, closed): Choose how to edit the spline:"],
  ["prompt.splinedit.controlPointsOpen", "(Control points, open): Choose how to edit the spline:"],
  ["prompt.splinedit.fitPointsClosed", "(Fit points, closed): Choose how to edit the spline:"],
  ["prompt.splinedit.fitPointsOpen", "(Fit points, open): Choose how to edit the spline:"],
  // GOTOURL
  ["prompt.gotourl.linkOpenRemove", "Link is {t0} — Open it, Remove it, or type a new web address:"],
  ["prompt.gotourl.typeWebAddress", "Type the web address to attach (e.g. https://example.com):"],
  // ISOPROJECT
  ["prompt.isoproject.objectChooseProjection", "({v0} object): Choose projection (Enter = Iso Top):"],
  ["prompt.isoproject.objectsChooseProjection", "({v0} objects): Choose projection (Enter = Iso Top):"],
  // PURE2D
  ["prompt.pure2d.choose", "Flatten this drawing once (Enter) or also flatten future DXF/DWG imports?"],
  ["prompt.pure2d.enforcePureD", "\"Enforce pure {v0}D\" is ON (future DXF/DWG imports are flattened). Apply again (Enter) or turn Off:"],
  // ARRAYEDIT
  ["prompt.arrayedit.clickAnyObject", "Click any object of an array made with Array:"],
  // SELECTSIMILAR
  ["prompt.selectsimilar.selectedSameRefine", "{v0} selected (same {w0}). Refine, or Enter to finish:"],
  // NCOPY
  ["prompt.ncopy.fromClickBase", "({v0} of {v1} from {t0}): Click a base point:"],
  // CALIBRATE
  ["prompt.calibrate.pickSecondPoint", "Pick the second point of the known distance:"],
  ["prompt.calibrate.measuredTypeTrue", "(measured {v0} {t0}): Type the TRUE distance between the two points:"],
  // NCOPY
  ["prompt.ncopy.objectSChosen", "{v0} object(s) chosen — click more objects inside the block, or Enter when done:"],
  ["prompt.ncopy.specifySecondPoint", "Specify second point (where the copy goes):"],
  // SPLINEDIT
  ["prompt.splinedit.controlPointsFit", "{v0} control points → {v1} fit points. Apply conversion?"],
  // CALIBRATE
  ["prompt.calibrate.scaleBy", "Scale {w0} by ×{t0}? {o0}:"],
  // ISOPROJECT
  ["prompt.isoproject.cylinderCylinderRadius", "(Cylinder): Cylinder radius <{v0}>:"],
  // SIMPLIFYCURVES (simplify-tolerance-01)
  ["prompt.simplifycurves.pointsWithin", "{v0} → {v1} points within {t0} {t1}. Type another tolerance, or press Enter to apply:"],
  ["prompt.simplifycurves.nothingWithin", "Nothing to remove within {t0} {t1}. Type a larger tolerance, or press Enter to finish:"],
  // NCOPY
  ["prompt.ncopy.clickObjectsInside", "Click objects inside {t0} ({v0} chosen), Enter when done:"],
  // ISOPROJECT
  ["prompt.isoproject.clickWherePlace", "({w0}): Click to place the projection or press Esc to cancel:"],
  // MVIEW
  ["prompt.mview.placedClickFirst", "({w0}, {v0} placed): Click the first corner, or type a scale (50 = 1:50, 5:1 enlarges):"],
  ["prompt.mview.placedClickOpposite", "({w0}, {v0} placed): Click the opposite corner (Esc to finish):"],
  ["prompt.mview.clickFirstCorner", "({w0}): Click the first corner, or type a scale (50 = 1:50, 5:1 enlarges):"],
  ["prompt.mview.clickOppositeCorner", "({w0}): Click the opposite corner (Esc to finish):"],
  // VPLAYER
  ["prompt.vplayer.viewportChooseLayer", "· Viewport {v0}: Choose a layer to show or hide:"],
  ["prompt.vplayer.clickViewportEnter", "Click a viewport or enter its number:"],
  // WIRECONNECT
  ["prompt.wireconnect.clickFirstPin", "({w0}): Click the FIRST pin (pin ends light up) · Enter/Esc = done:"],
  ["prompt.wireconnect.clickFirstPin2", "Click the FIRST pin (pin ends light up) · Enter/Esc = done:"],
  ["prompt.wireconnect.noNewAutomatic", "No new automatic connection found. Click a pin on a selected symbol · Enter/Esc = done:"],
  ["prompt.wireconnect.clickFirstPin3", "Click the FIRST pin, or Enter = closest pins ({t0}:{t1} → {t2}:{t3}) · Esc = cancel:"],
  ["prompt.wireconnect.fromClickSecond", "(from {t0}:{t1}): Click the SECOND pin · Enter/Esc = stop (this wire is not drawn):"],
  // AUTOWIRENUM
  ["prompt.autowirenum.ownNumbersKept", "Wire numbers you set yourself: {v0} (kept). Enter = renumber the others ({v1}), or choose {o0}:"],
  // WIREREPORT
  ["prompt.wirereport.clickWhereWire", "Click where the wire list table goes (its top-left corner) · Esc = cancel:"],
  // REGION
  ["prompt.region.clickClosedShapes", "Click closed shapes to make filled areas. Enter to confirm — this run keeps originals:"],
  ["prompt.region.clickClosedShapes2", "Click closed shapes to make filled areas. Enter to confirm — this run replaces originals:"],
  ["prompt.region.pickedClickMore", "({v0} picked): Click more shapes or press Enter to create regions — this run keeps originals:"],
  ["prompt.region.pickedClickMore2", "({v0} picked): Click more shapes or press Enter to create regions — this run replaces originals:"],
  // SUBTRACT
  ["prompt.subtract.stepClickShape", "step {v0} of {v1}: Click the shape to cut FROM — this run keeps originals:"],
  ["prompt.subtract.stepClickShape2", "step {v0} of {v1}: Click the shape to cut FROM — this run replaces originals:"],
  ["prompt.subtract.stepClickShape3", "step {v0} of {v1}: Click the shape(s) to remove from it (holes), Enter when done — this run keeps originals:"],
  ["prompt.subtract.stepClickShape4", "step {v0} of {v1}: Click the shape(s) to remove from it (holes), Enter when done — this run replaces originals:"],
  ["prompt.subtract.stepRemoveClick", "step {v0} of {v1} ({v2} to remove): Click more or press Enter to subtract — this run keeps originals:"],
  ["prompt.subtract.stepRemoveClick2", "step {v0} of {v1} ({v2} to remove): Click more or press Enter to subtract — this run replaces originals:"],
  // boolean (any command)
  ["prompt.boolean.clickAtLeast", "Click at least {v0} closed shape(s) to combine into one, Enter when done — this run keeps originals:"],
  ["prompt.boolean.clickAtLeast2", "Click at least {v0} closed shape(s) to combine into one, Enter when done — this run replaces originals:"],
  ["prompt.boolean.clickAtLeast3", "Click at least {v0} closed shape(s) to keep only their overlap, Enter when done — this run keeps originals:"],
  ["prompt.boolean.clickAtLeast4", "Click at least {v0} closed shape(s) to keep only their overlap, Enter when done — this run replaces originals:"],
  ["prompt.boolean.clickAtLeast5", "Click at least {v0} more closed shape(s) to combine into one, Enter when done — this run keeps originals:"],
  ["prompt.boolean.clickAtLeast6", "Click at least {v0} more closed shape(s) to combine into one, Enter when done — this run replaces originals:"],
  ["prompt.boolean.clickAtLeast7", "Click at least {v0} more closed shape(s) to keep only their overlap, Enter when done — this run keeps originals:"],
  ["prompt.boolean.clickAtLeast8", "Click at least {v0} more closed shape(s) to keep only their overlap, Enter when done — this run replaces originals:"],
  // SUPERHATCH
  ["prompt.superhatch.pickedClickObjects", "({v0} picked): Click the objects that make up ONE item (e.g. a plant or a tile), Enter to use them:"],
  // constraint (any command)
  ["prompt.constraint.removeApplyNew", "Remove \"{w0}\" and apply the new constraint, or type a new value:"],
  ["prompt.constraint.removeApplyNew2", "Remove \"{w0}\" and apply the new constraint:"],
  // GRADIENT
  ["prompt.gradient.hoverInsideArea", "({w0}): Hover inside an area to preview. Click to fill, Enter to finish:"],
  // SKETCH
  ["prompt.sketch.clickedPointS", "{v0} clicked point(s) — click the next point, or press Enter to finish this line:"],
  ["prompt.sketch.holdLeftMouse", "Hold the left mouse button and drag to draw freehand ({t0} stroke(s) so far). Esc or Enter when done:"],
  // ELLIPSEARC
  ["prompt.ellipsearc.partEllipseStep", "(part of an ellipse) step {v0} of {v1}: Click the centre:"],
  ["prompt.ellipsearc.stepClickEnd", "step {v0} of {v1}: Click the end of the long (major) axis:"],
  ["prompt.ellipsearc.stepClickSet", "step {v0} of {v1}: Click to set the short (minor) radius:"],
  ["prompt.ellipsearc.stepClickWhere", "step {v0} of {v1}: Click where the arc starts (counter-clockwise from here):"],
  ["prompt.ellipsearc.stepClickWhere2", "step {v0} of {v1}: Click where the arc ends:"],
  // BLEND
  ["prompt.blend.clickNearFirst", "Click near the first open curve end. Replaces curves of equal width with one polyline."],
  ["prompt.blend.clickNearFirst2", "Click near the first open curve end. Adds a blend spline."],
  ["prompt.blend.hoverAtSecond", "Hover at the second curve end to preview, then click. Replaces curves of equal width with one polyline."],
  ["prompt.blend.hoverAtSecond2", "Hover at the second curve end to preview, then click. Adds a blend spline."],
  // SUPERHATCH
  ["prompt.superhatch.clickInsideArea", "({t0}): Click inside an area to fill — the preview shows the result. {t1} area(s) filled. Enter when done:"],
  ["prompt.superhatch.clickInsideArea2", "({t0}): Click inside an area to fill — the preview shows the result. Enter when done:"],
  ["prompt.superhatch.clickObjectsThat", "Click the objects that make up ONE item (e.g. a plant or a tile), Enter to use them:"],
  // CANNOSCALE
  ["prompt.cannoscale.paperHeight", "Fixed paper height: {v0}. Text following {t0}: {v1}. Choose a scale or set paper height for text and dimensions."],
  ["prompt.cannoscale.currentAnnotativeObject", "Current {t0}. {v0} annotative object follows this scale. Pick a scale or make text annotative:"],
  ["prompt.cannoscale.currentAnnotativeObjects", "Current {t0}. {v0} annotative objects follow this scale. Pick a scale or make text annotative:"],
  // AUDIT
  ["prompt.audit.objectCannotBe", "{v0} object cannot be drawn. {o0} <{d0}>:"],
  ["prompt.audit.objectsCannotBe", "{v0} objects cannot be drawn. {o0} <{d0}>:"],
  // SPLINEDIT
  ["prompt.splinedit.cvClosedChoose", "(CV, Closed): Choose {o0}:"],
  ["prompt.splinedit.cvOpenChoose", "(CV, Open): Choose {o0}:"],
  ["prompt.splinedit.fitClosedChoose", "(Fit, Closed): Choose {o0}:"],
  ["prompt.splinedit.fitOpenChoose", "(Fit, Open): Choose {o0}:"],
  // TCASE
  ["prompt.tcase.chooseCaseTransformation", "Choose case transformation {o0}:"],
  // ARCTEXT
  ["prompt.arctext.clickArcWrite", "Click the arc to write along:"],
  // MLEADERALIGN
  ["prompt.mleaderalign.leadersClickVertical", "({v0} leaders): Click the vertical line to align the text ends to, or press Enter to use the first leader (X={v1}):"],
  // GOTOURL
  ["prompt.gotourl.enterHyperlinkUrl", "Enter hyperlink URL for selected object (current: none):"],
  // SPLINECV
  ["prompt.splinecv.controlPointSpline", "(control-point spline: the curve is pulled towards the points but does not pass through them): Click the first control point:"],
  // BREAKATPOINT
  ["prompt.breakatpoint.pickObjectSplit", "Pick object and split point:"],
  ["prompt.breakatpoint.selectObject", "Select object to split:"],
  ["prompt.breakatpoint.specifySplitPoint", "Specify split point:"],
  // DIMBREAK
  ["prompt.dimbreak.automaticallyBreakCrossings", "Automatically break crossings on {v0} selected dimension, or click the first dimension line for a manual gap:"],
  ["prompt.dimbreak.automaticallyBreakCrossings2", "Automatically break crossings on {v0} selected dimensions, or click the first dimension line for a manual gap:"],
  // LASSO
  ["prompt.lasso.crossingClickVertices", "(Crossing): Click vertices of selection lasso or {o0} (Enter to apply):"],
  // FENCE
  ["prompt.fence.clickVerticesSelection", "Click vertices of selection fence (Enter to apply):"],
  // points (any command)
  ["prompt.points.pointSPick", "{v0} point(s) — pick next point or press Enter:"],
  // clip (any command)
  ["prompt.clip.pickOppositeCorner", "Pick opposite corner of rectangular clip boundary:"],
  // SPIRAL
  ["prompt.spiral.numberTurns", "Number of turns <{v0}>:"],
  // SKETCH
  ["prompt.sketch.smoothingScreenPixels", "Smoothing in screen pixels — larger gives fewer points <{d0}>:"],
  // LASSO
  ["prompt.lasso.windowPtsClick", "(Window · {v0} pts): Click vertices or Enter to apply:"],
  ["prompt.lasso.crossingPtsClick", "(Crossing · {v0} pts): Click vertices or Enter to apply:"],
  // SYMOFFSET
  ["prompt.symoffset.distanceEachSide", "(distance {v0} to each side, open ends): Type a new distance, choose ends, or click the line to offset:"],
  // MIDLINE
  ["prompt.midline.specifyMidpointCenter", "Specify midpoint center of line:"],
  // SLOTEQUAL
  ["prompt.slotequal.slotsEnterTarget", "({v0} slots): Enter target slot width:"],
  // RESTORECORNER
  ["prompt.restorecorner.pickFilletArc", "Pick a fillet arc or chamfer line to restore its sharp corner:"],
  // FILLETRAD
  ["prompt.filletrad.enterNewFillet", "Enter new fillet radius:"],
  ["prompt.filletrad.pickRememberedSmart", "Pick a remembered smart fillet arc to update its radius:"],
  ["prompt.filletrad.typeOrPick", "Type a radius for the next FILLET <{v0}>, or pick a fillet arc to change its radius:"],
  // MSTRETCH
  ["prompt.mstretch.specifyFirstCorner", "Specify first corner of crossing window #{v0} (press Enter when done selecting windows):"],
  // ARRAYEDIT
  ["prompt.arrayedit.enterRowsColumns", "({v0}): Enter rows,columns,row spacing,column spacing — e.g. {v1},{v2},{v3},{v4} (current):"],
  ["prompt.arrayedit.enterCountFill", "({v0}): Enter count,fill angle — e.g. {v1},{v2} (current):"],
  ["prompt.arrayedit.pickAnyMember", "Pick any member of an associative array to edit:"],
  // HPGAPTOL
  ["prompt.hpgaptol.enterHatchBoundary", "Enter hatch boundary gap tolerance <{v0}>:"],
  // UNITSWITCH
  ["prompt.unitswitch.currentChooseTarget", "(current: {t0}): Choose target unit {o0}:"],
  // VPLAYER
  ["prompt.vplayer.layoutSelectViewport", "(Layout {t0}): Select viewport index {o0}:"],
  ["prompt.vplayer.layoutVpEnter", "(Layout {t0}, VP {v0}): Enter layerName,color{o0} (e.g. \"WALLS,#ef{v1}\" or \"DIM,,hide\"):"],
  // CALIBRATE
  ["prompt.calibrate.pickFirstReference", "Pick first reference point on imported PDF/image/selection:"],
  // MIDLINE
  ["prompt.midline.specifyOneEndpoint", "Specify one endpoint (mirrored symmetrically across center):"],
  // ARRAYEDIT
  ["prompt.arrayedit.rectangularEnterRows", "(rectangular): Enter rows,columns,row spacing,column spacing — e.g. {v0},{v1},{v2},{v3}:"],
  ["prompt.arrayedit.enterCountFill2", "({v0}): Enter count,fill angle — e.g. {v1},{v2}:"],
  // MSTRETCH
  ["prompt.mstretch.specifyOppositeCorner", "Specify opposite corner of crossing window #{v0}:"],
  ["prompt.mstretch.windowSObject", "({v0} window(s), {v1} object(s)): Specify corner of window #{v2} or press Enter/DONE to move:"],
  ["prompt.mstretch.specifyDisplacementDestination", "Specify displacement destination point:"],
  // CALIBRATE
  ["prompt.calibrate.pickSecondReference", "Pick second reference point:"],
  ["prompt.calibrate.measuredEnterTrue", "(measured {v0}): Enter true target distance:"],
  // SLOT
  ["prompt.slot.enterSlotWidth", "Enter slot width:"],
  // MSTRETCH
  ["prompt.mstretch.windowsObjectS", "({v0} windows, {v1} object(s)): Specify base point:"],
  // WORKSHEET
  ["prompt.worksheet.editEnterRow", "EDIT: Enter row,column,new value — column {v0} = Type, {v1} = Layer (e.g. \"{v2},{v3},WALLS\"):"],
  ["prompt.worksheet.specifyTextHeight", "Specify text height <{v0}>:"],
  // VPLAYER
  ["prompt.vplayer.layoutVpEnter2", "(Layout {t0}, VP {v0}): Enter layerName,color{o0}:"],
  // SLOT
  ["prompt.slot.arcWidthSpecify", "(Arc, width {v0}): Specify arc center:"],
  ["prompt.slot.arcWidthSpecify2", "(Arc, width {v0}): Specify arc slot start center:"],
  ["prompt.slot.arcWidthSpecify3", "(Arc, width {v0}): Specify arc slot end:"],
  ["prompt.slot.widthSpecifyFirst", "(width {v0}): Specify first slot center:"],
  ["prompt.slot.widthSpecifySecond", "(width {v0}): Specify second slot center:"],
  // SYMOFFSET
  ["prompt.symoffset.distanceEachSide2", "(distance {v0} to each side, straight caps): Click another line, or Enter / Esc to finish:"],
  ["prompt.symoffset.distanceEachSide3", "(distance {v0} to each side, round caps): Click another line, or Enter / Esc to finish:"],
  ["prompt.symoffset.distanceEachSide4", "(distance {v0} to each side, open ends): Click another line, or Enter / Esc to finish:"],
  ["prompt.symoffset.distanceEachSide5", "(distance {v0} to each side, straight caps): Type a new distance, choose ends, or click the line to offset:"],
  ["prompt.symoffset.distanceEachSide6", "(distance {v0} to each side, round caps): Type a new distance, choose ends, or click the line to offset:"],
  // ISOPROJECT
  ["prompt.isoproject.chooseProjectionEnter", "Choose projection {o0} or Enter for Iso-Top:"],
  // UNDO
  ["prompt.undo.controlEnterOption", "CONTROL Enter an option {o0} <{d0}>:"],
  ["prompt.undo.autoEnterMode", "AUTO Enter mode {o0} <{d0}>:"],
  // GEOMDOCTOR
  ["prompt.geomdoctor.willFixRed", "({w0}) will fix: {w1} Red dashed lines are removed; the preview shows the repaired outlines. Apply? {o0} <{d0}>:"],
  // KERFCOMP
  ["prompt.kerfcomp.enterKerfWidth", "({w0}): Enter the kerf ({t0}) — the width the laser/plasma burns away; for a router it is the bit diameter (e.g. {v0} = a {v1} mm bit). Toolpaths go on layer {t1} (outer outlines +½ kerf, holes −½ kerf); your outlines stay unchanged:"],
  ["prompt.kerfcomp.enterKerfWidthDef", "({w0}): Enter the kerf ({t0}) <{v0}> — the width the laser/plasma burns away; for a router it is the bit diameter (e.g. {v1} = a {v2} mm bit). Toolpaths go on layer {t1} (outer outlines +½ kerf, holes −½ kerf); your outlines stay unchanged:"],
  // DIMJOGGED
  ["prompt.dimjogged.clickPointSelected", "Click a point on the selected circle's rim:"],
  ["prompt.dimjogged.clickPointSelected2", "Click a point on the selected arc's rim:"],
];

/** English words and phrases the engine puts into a prompt ({w0} …) → catalog key. */
export const PROMPT_WORDS: ReadonlyArray<readonly [key: string, template: string]> = [
  ["prompt.word.object", "object"],
  // PASTECLIP on the cursor (indsaet-med-punkt-01)
  ["prompt.word.copiedObject", "copied object"],
  ["prompt.word.copiedObjects", "{v0} copied objects"],
  ["prompt.word.gdtFrame", "GD&T frame"],
  ["prompt.word.table", "table ({v0}×{v1})"],
  ["prompt.word.linkedTable", "linked table ({v0}×{v1})"],
  ["prompt.word.boxPlates", "box plates ({v0})"],
  ["prompt.word.field", "field \"{t0}\""],
  ["prompt.word.tableName", "table"],
  ["prompt.word.countTable", "count table"],
  ["prompt.word.partsListTable", "parts list table"],
  ["prompt.word.exampleObjects", "example objects"],
  ["prompt.word.oneExampleObject", "one example object"],
  ["prompt.word.curves", "lines, arcs, polylines or splines"],
  ["prompt.word.textObjects", "text objects"],
  ["prompt.word.textMtextObjects", "TEXT or MTEXT objects"],
  ["prompt.word.blockInserts", "block inserts"],
  ["prompt.word.blocksOrXrefs", "blocks or xrefs"],
  ["prompt.word.aBlockOrXref", "a block or xref"],
  ["prompt.word.objectsToLink", "objects to link"],
  ["prompt.word.theObjectToLink", "the object to link"],
  ["prompt.word.splines", "splines"],
  ["prompt.word.aSpline", "a spline"],
  ["prompt.word.slots", "slots (made with Slot)"],
  ["prompt.word.objectsToScale", "objects to scale"],
  ["prompt.word.objectsToProject", "objects to project"],
  ["prompt.word.importedPolylines", "imported polylines to clean up"],
  ["prompt.word.round", "round"],
  ["prompt.word.angular", "angular"],
  ["prompt.word.center", "center"],
  ["prompt.word.left", "left"],
  ["prompt.word.right", "right"],
  ["prompt.word.fit", "fit"],
  ["prompt.word.type", "type"],
  ["prompt.word.layer", "layer"],
  ["prompt.word.color", "color"],
  ["prompt.word.size", "size"],
  ["prompt.word.panel", "{v0} panel"],
  ["prompt.word.panels", "{v0} panels"],
  ["prompt.word.panelsHoles", "{v0} panels (+{v1} holes counted inside panels)"],
  ["prompt.word.panelsHole", "{v0} panels (+{v1} hole counted inside panels)"],
  ["prompt.word.panelHoles", "{v0} panel (+{v1} holes counted inside panels)"],
  ["prompt.word.panelHole", "{v0} panel (+{v1} hole counted inside panels)"],
  ["prompt.word.outline", "{v0} outline"],
  ["prompt.word.outlines", "{v0} outlines"],
  ["prompt.word.everyPart", "every part in the drawing"],
  ["prompt.word.selectedObject", "{v0} selected object"],
  ["prompt.word.selectedObjects", "{v0} selected objects"],
  ["prompt.word.hole", "{v0} hole"],
  ["prompt.word.holes", "{v0} holes"],
  ["prompt.word.wire", "{v0} wire"],
  ["prompt.word.wires", "{v0} wires"],
  ["prompt.word.fitScale", "Fit"],
  // DYNBLOCKEDITOR: "the flip grip \"Name\"".
  ["prompt.word.flipGrip", "flip grip"],
  ["prompt.word.rotateGrip", "rotate grip"],
  ["prompt.word.visibilityGrip", "visibility grip"],
  // TCOUNT placement modes
  ["prompt.word.tcountBefore", "Before"],
  ["prompt.word.tcountAfter", "After"],
  ["prompt.word.tcountReplace", "Replace"],
];
