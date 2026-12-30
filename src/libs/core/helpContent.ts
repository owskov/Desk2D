import { getTauriInvoke } from './appPreferences';
import { isLinetypeWord } from './linetypeWords';
import {
  getLocalizedPowerEditGroupTitle,
  getLocalizedPowerEditLabel,
  POWER_EDIT_RIBBON_GROUPS,
  POWER_EDIT_TOOLS,
} from './powerEditCatalog';
import { localizeCommandMeta, previousCommandLabels, type CommandMeta } from './commands';
import {
  getRibbonTabLabel,
  getVisibleRibbonTabs,
  isCommandVisibleInUi,
  isFeatureEnabled,
  type FeatureGroupId,
} from './featureRegistry';
import { SCRIPTING_HELP_ARTICLES } from './helpScripting';
import { HELP_COMMAND_VIDEO_SPECS, HELP_TASK_VIDEO_SPECS, HELP_WORKFLOW_VIDEO_SPECS } from './helpVideoCatalog';
import { foldSearchText, foldSearchVariants } from './helpButtons';
import { type AppLanguage, getLoadedHelpLocale, trFmt, trUi } from './i18n';

export type HelpArticleCategory =
  | 'getting-started'
  | 'drafting'
  | 'editing'
  | 'layers-blocks'
  | 'files-plot'
  | 'desktop-tips';

export interface HelpArticle {
  id: string;
  category: HelpArticleCategory;
  categoryLabel: string;
  title: string;
  summary: string;
  keywords: readonly string[];
  steps: readonly string[];
  tips?: readonly string[];
  relatedCommands?: readonly string[];
  /** Hide the whole article unless at least one of these feature groups is enabled. */
  requiresFeatures?: readonly FeatureGroupId[];
  /** Title/summary used when Preview features are hidden (avoids naming preview tools). */
  coreTitle?: string;
  coreSummary?: string;
  /**
   * Translations kept with a build-gated article (e.g. desktop-only AI), so the shared Help bundles
   * of the browser edition never contain it. Used when the language bundle has no entry for the article.
   */
  inlineTranslations?: Partial<Record<AppLanguage, { title: string; summary: string; steps: readonly string[]; tips?: readonly string[] }>>;
}

export interface HelpShortcut {
  keys: string;
  action: string;
  context: string;
  keywords: readonly string[];
}

export interface HelpVideoTutorial {
  /** Short redirect slug served at https://desk2d.com/v/<slug>. */
  slug: string;
  /** Canonical redirect URL (https://desk2d.com/v/<slug>). */
  url: string;
  category: HelpArticleCategory;
  categoryLabel: string;
  title: string;
  summary: string;
  duration: string;
  /** Short note about multi-language audio and subtitles on YouTube. */
  langNote: string;
  keywords: readonly string[];
  relatedCommands: readonly string[];
  /**
   * The one command this film teaches (canonical name, e.g. 'LINE'). Academy Mode shows the film when the user
   * starts that command. Only one-command guides set it; at most one film per command (helpVideoLinks.test.ts).
   */
  academyCommand?: string;
  /** Ribbon-only dialog with its own guide, without a command-line entry. */
  academyButton?: 'WORKINGDRAWING';
  /** Matching HelpArticle IDs that link directly to this tutorial. */
  articleIds: readonly string[];
  /** Highlight as recommended starting walkthrough. */
  featured?: boolean;
  /** Hide unless at least one of these feature groups is enabled. */
  requiresFeatures?: readonly FeatureGroupId[];
}

export interface HelpSearchResults {
  query: string;
  articles: HelpArticle[];
  videos: HelpVideoTutorial[];
  commands: CommandMeta[];
  shortcuts: HelpShortcut[];
  totalMatches: number;
}

export const HELP_CATEGORY_LABELS: Record<HelpArticleCategory, string> = {
  'getting-started': 'Getting Started',
  drafting: 'Precision & Drafting',
  editing: 'Drawing & Editing',
  'layers-blocks': 'Layers, Blocks & Annotation',
  'files-plot': 'Files, Layouts & PDF Plot',
  'desktop-tips': 'Desktop App, Performance & FAQ',
};

export const HELP_QUICK_TOPICS: readonly string[] = [
  'DWG',
  'Zoom',
  'OSNAP',
  'Layers',
  'Blocks',
  'Dimensions',
  'PDF Plot',
  'Shortcuts',
  'Autosave',
  'File Associations',
];


/**
 * The Power Edit guide lists every Ribbon tool as "Group › Label (CMD): when to use it". The steps are built
 * from the Ribbon catalog, so each language reuses the Ribbon's own translated group titles, labels and tooltips
 * instead of a second copy in the Help bundles (#217 B1).
 */
export const POWER_EDIT_HELP_ARTICLE_ID = 'power-edit-tools';
export function powerEditHelpSteps(lang: AppLanguage = 'en'): string[] {
  return POWER_EDIT_RIBBON_GROUPS.flatMap((g) => g.columns.flat().map((t) =>
    `${getLocalizedPowerEditGroupTitle(g, lang)} › ${getLocalizedPowerEditLabel(t, lang)} (${t.cmd}): ${trUi(t.when, lang, 'powerEditWhen')}`));
}

/** Help articles whose steps are derived from a UI catalog rather than listed in the Help bundles. */
function derivedHelpSteps(art: HelpArticle, lang: AppLanguage): readonly string[] | null {
  if (art.id !== POWER_EDIT_HELP_ARTICLE_ID) return null;
  const en = powerEditHelpSteps('en');
  const local = powerEditHelpSteps(lang);
  // Map by text, so a step list filtered for hidden features keeps its order and length.
  const byEnglish = new Map(en.map((step, i) => [step, local[i]] as const));
  return art.steps.map((step) => byEnglish.get(step) ?? step);
}

export const HELP_ARTICLES: readonly HelpArticle[] = [
  {
    id: 'getting-started-overview',
    category: 'getting-started',
    categoryLabel: HELP_CATEGORY_LABELS['getting-started'],
    title: 'Workspace Overview & Getting Started',
    summary: 'Learn the main areas of the 2D CAD workspace: Ribbon tabs, drawing tabs, canvas, Properties, Layers, Command Line, and Status Bar.',
    keywords: ['start', 'overview', 'workspace', 'ribbon', 'ui', 'interface', 'beginner', 'intro', 'tabs', 'command line', 'keep selected', 'keep selection', 'point size'],
    steps: [
      'Use the top Quick Access bar to create a new blank drawing (+ New), open a DWG/DXF/F2D file, save, export DWG/PDF, or undo/redo.',
      'Switch Ribbon tabs (Home, Insert, Annotate, Parametric, View, Tools, Power Edit, Output) to access all 2D drafting tools, or type any command or alias directly in the bottom Command Line.',
      'Open multiple drawings simultaneously in the Drawing Tabs bar above the viewport. In the tab where you open a command panel, Ctrl+Z and Ctrl+Y only undo and redo changes made since it opened. Close the panel to reach earlier changes. Other tabs keep their own history.',
      'Inspect or edit selected geometry on the left Properties panel and manage layers on the right Layer Properties Manager. With several objects of the same kind selected (six holes, all texts), Properties shows their shared sizes: one change sets them all as one Undo step, and Filter narrows a mixed selection to one type.',
      'Closed a side panel? It leaves a slim Properties or Layers tab on the screen edge — click it to bring the panel back. In the panel header, the pin button switches between pinned (docked) and auto-hide (slides out when you point at the edge tab), and the arrows button moves the panel to the other side.',
      'Toggle drafting aids (GRID, SNAP, ORTHO, POLAR, OSNAP, OTRACK, DYN, LWT, ISO) and switch between Model Space and Paper Space layouts along the bottom Status Bar.',
    ],
    tips: [
      'Ctrl+1 shows or hides Properties and moves keyboard focus into the panel when opening; your panel layout (side, pinned or auto-hide) is remembered on this computer.',
      'Use Arrow keys, Home, and End to move between Ribbon tabs, open Drawing Tabs, and open File or Status Bar menus; press Esc to close a menu and return focus to its button.',
      'Press Enter or Spacebar when idle to repeat your last CAD command.',
      'Press Up on the Command Line to go back through your earlier commands one at a time (inside a command it goes through your earlier answers, such as points). Down goes forward again and brings back what you were typing.',
      'Press Esc at any time to cancel the active command or clear the current selection.',
      'Settings (⚙ Settings or OPTIONS) has three choices for how you work: Keep objects selected after a command (PERSISTSEL) leaves objects selected after Move, Scale and similar commands; Undo changes only the drawing (GRANULARUNDO) keeps your view, current layer and object snap when you undo; Point size (PDSIZE) sets how big points are drawn. You can also type PDSIZE, PERSISTSEL or GRANULARUNDO, and the last two say whether they are now on or off.',
    ],
    relatedCommands: ['LINE', 'UNITS', 'LAYER', 'PROPERTIES', 'ZOOM'],
  },
  {
    id: 'new-open-save',
    category: 'files-plot',
    categoryLabel: HELP_CATEGORY_LABELS['files-plot'],
    title: 'Creating, Opening & Saving Drawings (DWG, DXF, F2D, PDF, Illustrator (.ai), SVG)',
    summary: 'Open binary .DWG, .DXF, .F2D, .DWT templates, vector PDFs, Adobe Illustrator (.ai), or SVG files, configure your default file format, and save cleanly.',
    keywords: ['new', 'open', 'save', 'dwg', 'dxf', 'f2d', 'dwt', 'template', 'import', 'export', 'pdf', 'ai', 'illustrator', 'aiimport', 'ai import', 'illustrator import', '.ai', 'svg', 'laser', 'drag', 'drop', 'default format', 'ctrl+n', 'ctrl+s', 'ctrl+o'],
    steps: [
      'Create a blank drawing with +, + New, Ctrl+N (App Mode), Alt+N (Web Mode), or the NEW / QNEW command. Use the arrow next to + or File › New from Template to pick a blank template (such as the empty 1:50 floor plan sheet or the 1:1 parts and workshop template in mm), open a .dwt/.f2dt template file, or open a sample drawing. A drawing started from a template opens as a new untitled drawing and asks for a file name on first Save so the template is never overwritten. Each template shows its unit, scale, and intended use before you choose it. After you pick a template, Desk2D briefly shows the active scale and active layer, and the Status Bar scale (1:1, 1:50, …) stays in sync with dimensions and text.',
      'Quick setup lets you choose a blank template (including the empty 1:50 floor plan sheet in mm) or a sample drawing, theme, language and units. It returns at startup until you select “Don’t show the welcome screen at startup” and confirm. Skip or Esc keeps only the language you chose and discards the other choices. Use Home → Welcome to reopen it (there, Esc cancels without saving), or Settings → Startup & defaults. Clear the checkbox and save to show it at startup again. The unit default only affects new drawings. Use UNITS for the current drawing.',
      'New drawings are saved as lossless Desk2D files (.f2d), which keep dimensions and hatches. Opened DWG and DXF files keep their own format. To start new drawings as .dwg or .dxf instead, choose Settings (⚙ Settings or OPTIONS) -> Default New Drawing File Type.',
      'Open existing files with Ctrl+O, Open Files…, Insert → PDF Import / SVG Import, or by dragging and dropping .dwg, .dxf, .f2d, .dwt, .pdf, .svg, or raster images directly onto the canvas. When you open or import a PDF, a small window asks for the page (or all pages side by side) and the drawing scale (1:1, 1:50 … or another 1:N). Desk2D suggests a clearly labelled drawing scale. If the scale is unclear or several scales are shown, choose one before importing. Check a known length afterwards, and click Calibrate Scale in the message to correct it from two points whose distance you know.',
      'File › Save All puts all open drawings in one ZIP. A drawing you have not changed is copied exactly as it was opened, and the command history names the files. To go on later, open that ZIP with Ctrl+O or drag it onto the canvas: each drawing opens in its own tab. Only the .dwg, .dxf and .f2d files in it are opened. A damaged, password-protected or very large ZIP opens nothing and says why.',
      'SVG import reads percentages and units on individual values. The import message counts objects skipped because a length could not be read.',
      'PDF and SVG imports keep solid fills and holes as hatches. Strokes stay separate. The summary counts omitted backgrounds, letter shapes, patterns and gradients.',
      'For shapes without a stroke, choose filled areas, cutting outlines or both. Drawing and cutting tools remember separate choices. Scripts and MCP keep fills and existing strokes without prompting.',
      'Import Adobe Illustrator (.ai) artwork via Insert → Illustrator Import (AIIMPORT) or drag-and-drop.',
      'On Windows, Ctrl+S can save a verified DXF, R2000 DWG or F2D in place. If conversion could discard data, use a new name. Ctrl+Shift+S opens Save As. File → Restore previous version opens a local backup in a new tab. Older copies are pruned on save after 30 days or when over the storage limit (4 GiB by default). Keep independent backups.',
      'For DXFs with tables or leaders, Save can keep the original records intact while you edit simple model geometry. If an edit cannot be verified, the original stays untouched. Choose Save As to create a separate copy.',
      'Press Ctrl+S (or Save) to save in the drawing’s active format (Save never silently switches format). After every DWG, DXF, SVG, PDF, or G-code export, a short summary names the file, format and version, and key details (such as hidden layers included as off or tiled sheet counts), with longer details in the expandable Details list. Quick export from the top bar or File menu suggests a separate _export file name for opened external drawings so originals are not overwritten, PDF prints get distinct file names per area, tiling, or scale, and Save As DXF from .f2d states what the tab is bound to and what DXF cannot save.',
      'When Save or Save As starts a download, check the file in your downloads folder. Press Enter while “Download verified” has focus, or choose “Not yet” to keep the unsaved mark. For a DXF with linked images, use eTransmit to include the image files in a ZIP or save a separate DXF with links only.',
      'In the browser edition, File › Recent Drawings and the Welcome card list the drawings you opened or saved, newest first. In Edge and Chrome one click opens the file itself; otherwise Desk2D opens the local copy it keeps in this browser and says so. If a file was moved or deleted, you choose between the local copy and Open Files…. Your own templates appear under New from Template › My Templates. × removes one line, and Clear list deletes the list and its local copies. Nothing is sent anywhere. Once the list has a drawing or template, later starts show Welcome back instead of Quick setup; Quick setup… opens the settings.',
    ],
    tips: [
      'DWG saves use R2000. In the Windows desktop app, Save As can make a verified 2018 copy using an installed CAD Core Console (accoreconsole.exe). Keep the .f2d for editable Desk2D data.',
      'AIIMPORT preserves Adobe Illustrator layers (Cut, Engrave, Score…), recognizes smooth circular arcs/circles for laser cutting, and supports both PDF-compatible CS+ and legacy PostScript .ai files. In Illustrator, keep "Create PDF Compatible File" enabled when saving.',
      'Use Laser Studio (Tools → Laser Studio or AILASER) to automatically turn complex .ai files into 100% laser-cut-ready DXF/SVG files (auto-close gaps, route internal open details to SCORE, merge overlapping cuts, add stencil bridges to floating islands, and fit smooth arcs).',
      'Use TEMPLATE (DWT) to save your company layers, text styles, dim styles, and title blocks as a reusable template.',
      'When you choose another startup drawing in Home → Welcome and click Save settings, the result bar offers New drawing now. It opens a new tab; the drawing you have open stays as it is, also with unsaved work.',
      'Output › Parts, Laser & Nesting › Laser file (DXF). Select an outline to save just that part with its holes, engraving and text, or choose Whole drawing. The same window lets you keep dimensions and sheets with your own content. By default all sheets and dimensions, even inside blocks, are left out. Automatic sheets alone cause no question.',
      'The first time, Quick setup has Blank Metric (mm) chosen, so you start on an empty sheet. The sample floor plan is one click away under Sample Drawings: Architectural Floor Plan (mm). A start drawing you chose before stays as it is.',
    ],
    relatedCommands: ['NEW', 'SAVE', 'DWGOUT', 'DXFOUT', 'PDFIMPORT', 'AIIMPORT', 'AILASER', 'SVGIMPORT', 'TEMPLATE'],
  },
  {
    id: 'navigation-zoom-pan',
    coreTitle: 'Zooming, Panning & Named Views',
    coreSummary: 'Move effortlessly across small mechanical parts and 400-meter factory floor layouts using mouse navigation and Zoom Extents.',
    category: 'getting-started',
    categoryLabel: HELP_CATEGORY_LABELS['getting-started'],
    title: 'Zooming, Panning & Split Viewports',
    summary: 'Move effortlessly across small mechanical parts and 400-meter factory floor layouts using mouse navigation, Zoom Extents, and tiled VPORTS.',
    keywords: ['zoom', 'pan', 'extents', 'window', 'scroll', 'wheel', 'middle', 'mouse', 'navigate', 'viewport', 'vports', 'large drawing', 'fit'],
    steps: [
      'Scroll the mouse wheel up or down to zoom smoothly around the cursor position.',
      'Hold the middle mouse button and drag to pan the view (or run the PAN command and drag with the left mouse button).',
      'Double-click the middle mouse button — or type ZE / click the zoom % button on the Status Bar — to run Zoom Extents and fit the entire drawing.',
      'Type ZW (Zoom Window) and click two corners to zoom tightly into a specific detail.',
      'Type Z, then O and pick objects to zoom to them, or P to return to the previous view. Even a part 0.001 mm wide can fill the screen; very far from 0,0 the Command Line says when the coordinates stop the zoom.',
      'Use VPORTS on the View tab to split Model Space into 2 or 4 independent viewports (e.g. full extents alongside a detail view).',
    ],
    tips: [
      'On very large millimeter layouts (hundreds of meters wide), Zoom Extents automatically scales down to 0.00001x zoom so the full floor plan always fits.',
      'Use VIEW to save and restore named camera bookmarks inside a drawing.',
      'The first few times a new object is partly out of view, click Show whole object below the drawing to see the whole part. If the new detail would be too small, Show new object zooms to that detail instead.',
    ],
    relatedCommands: ['ZOOM', 'PAN', 'VPORTS', 'VIEW', 'REGEN'],
  },
  {
    id: 'selection-modes',
    coreTitle: 'Selecting Objects: Window, Crossing & Quick Select',
    coreSummary: 'Select single objects, groups, rectangular regions, or filter objects by layer and type.',
    category: 'editing',
    categoryLabel: HELP_CATEGORY_LABELS['editing'],
    title: 'Selecting Objects: Window, Crossing, Lasso & Quick Select',
    summary: 'Select single objects, groups, rectangular regions, freehand lassos, or filter objects by layer and type.',
    keywords: ['select', 'selection', 'window', 'crossing', 'blue', 'green', 'box', 'lasso', 'fence', 'shift', 'group', 'qselect', 'similar', 'deselect'],
    steps: [
      'Click any entity directly to select it. Hold Shift while clicking to add or remove items from the selection.',
      'Click empty space and drag Left-to-Right for a blue Window box (selects only objects completely inside the box).',
      'Click empty space and drag Right-to-Left for a green Crossing box (selects objects inside or touching the box).',
      'At a step that picks one object, for example in FILLET, CHAMFER, OFFSET, TRIM or EXTEND, type L for the last object, P for the previous selection or x,y for a point on the object, instead of clicking. ALL is refused there with a reason, because the step needs one object. Where the command has its own option with the same letter, the option wins: FILLET P is Polyline, OFFSET L is Layer and LENGTHEN P is Percent.',
      'Use QSELECT to filter entities by type, layer, or color.',
      'Use SELECTSIMILAR to select matching objects automatically.',
      'Use GROUP to keep related objects together (UNGROUP takes the group apart). A new group gets a number, or the name you type after GROUP (GROUP Sofa); Properties shows the name and the number of objects, and you can change the name there. To select one object of a selected group, click it again or double-click it.',
      'Use LASSO or FENCE for irregular selection boundaries.',
    ],
    tips: [
      'Press Ctrl+A to select all visible unlocked entities in Model Space, or Esc to clear selection.',
    ],
    relatedCommands: ['QSELECT', 'SELECTSIMILAR', 'LASSO', 'FENCE', 'GROUP'],
  },
  {
    id: 'coordinates-input',
    category: 'drafting',
    categoryLabel: HELP_CATEGORY_LABELS['drafting'],
    title: 'Exact Coordinates, Relative & Polar Input, and Custom UCS',
    summary: 'Type exact CAD coordinates or distances while drawing lines, circles, arcs, moves, and copies.',
    keywords: ['coordinates', 'coord', 'absolute', 'relative', 'polar', 'angle', 'distance', 'direct distance', 'ucs', 'wcs', 'origin', 'dynamic input', 'f12', 'comma', 'decimal', 'fraction', 'inch'],
    steps: [
      'Before you press Enter, a gold ring shows the point you typed. An arrow at the edge points to it outside the view. Clear the input to follow the mouse again.',
      'Absolute coordinates: type X,Y (for example 100,50) to place a point relative to the origin (0,0).',
      'Relative coordinates: prefix with @ (for example @50,25) to measure from the previous point.',
      'Polar coordinates: type @distance<angle in degrees CCW (for example @120<45).',
      'Direct Distance Entry: point the cursor along an Ortho, Polar, or OTrack alignment guide and type a single number (for example 60 or 250), then press Enter — including for the center of CIRCLE and the first point of draw commands.',
      'Comma on the command line: by default a comma separates x and y, so 12,5 is the point x=12, y=5 (type 12.5 for a number). In Settings you can choose Decimal mark (12,5) instead: then 12,5 is a number and a point is typed 10,5;20. The first time you type 12,5 where one number is expected, Desk2D asks with Decimal mark pre-selected (Enter uses 12.5; Esc keeps the text). When Separates x and y is chosen, a comma-pair is refused with a hint on steps that only accept one number. @ and < work with both choices; scripts, LISP and AI commands always read a comma as x,y.',
      'Fractions in inch and foot drawings: 6-3/4 and 6 3/4 are 6.75 and 3/4 is 0.75, also in 14-1/2,-1, @6-3/4<0, @1-1/2,2-1/4 and in the number fields of Properties and dialogs. On the command line Space ends a whole number such as 14 like Enter in every unit, so type fractions with a hyphen such as 6-3/4 or 14-1/2,-1 (a space also works in the field at the cursor and when pasting). If you accidentally press Space between a whole number and a fraction in inches or feet, Desk2D stops the fraction, keeps your text on the line and shows how to undo and write it with a hyphen (press Enter again to use the fraction as typed). In inch and foot drawings, use 16", 1\', 1\'4". In millimetre drawings 100-3/4 is 100 minus 3/4 (type 100+3/4 for 100.75). The command history says which number was used.',
      'Angles are degrees and read the same way in every drawing unit: 45-1/2 is 45 minus 1/2 = 44.5 (type 45+1/2 for 45.5) on the command line, at the cursor, in @10<45-1/2 and in scripts, and the command history says so. The angle fields of Properties and dialogs do not take 45-1/2; type 44.5. There is no angle lock with <45: type the length and the angle together (@10<45).',
      'Use UCS to move or rotate the working coordinate origin for angled wings or rotated sub-assemblies; click the UCS button in the Status Bar to reset to WCS. UCS Z 30 turns it 30°, UCS O moves the origin, UCS P goes back one step and UCS W returns to World. What you draw follows the UCS, typed or clicked: rectangles, polygons, construction lines, hatch patterns, text, leaders, blocks and arrays. DWG and DXF files keep the UCS. Type * before a point (*400,0) for world coordinates.',
    ],
    tips: [
      'Keep DYN (F12) enabled to see live length and angle readouts for lines, or Width and Height in drawing units for RECTANG (press Tab to switch fields and Enter to draw).',
    ],
    relatedCommands: ['UCS', 'UNITS', 'ID', 'DIST'],
  },
  {
    id: 'osnap-precision',
    coreTitle: 'Object Snaps (OSNAP), Ortho, Polar & Grid',
    category: 'drafting',
    categoryLabel: HELP_CATEGORY_LABELS['drafting'],
    title: 'Object Snaps (OSNAP), Ortho, Polar, Grid & Isometric Mode',
    summary: 'Snap accurately to endpoints, midpoints, centers, intersections, perpendiculars, tangents, and alignment guides.',
    keywords: ['osnap', 'snap', 'endpoint', 'midpoint', 'center', 'quadrant', 'intersection', 'perpendicular', 'tangent', 'nearest', 'insertion', 'extension', 'parallel', 'ortho', 'polar', 'otrack', 'grid', 'isometric', 'isoplane', 'isocircle', 'isodraft', 'f3', 'f7', 'f8', 'f9', 'f10', 'f11'],
    steps: [
      'Press F3 (or click OSNAP in the Status Bar) to toggle 2D Object Snaps. Click the caret (▾) beside OSNAP to enable or disable individual snap modes (END, MID, CEN, QUA, INT, PER, TAN, EXT, PAR, INS, NOD, NEA).',
      'Press F8 for ORTHO (locks movement to 0°/90°/180°/270°) or F10 for POLAR tracking at configurable increments (15°, 30°, 45°, 90°). Active status bar toggles are highlighted with a solid fill, each switch logs one short line (including when ORTHO turns off POLAR or vice versa), and status bar menus close on Esc, clicking outside, or starting a command.',
      'Press F11 for OTRACK to hover over existing snap points and acquire temporary alignment guides — move along a guide, type a distance and press Enter to place a point (such as a CIRCLE center or LINE start) at that exact offset.',
      'Press F7 to toggle the visual grid and F9 for Grid Snap.',
      'Press F5 (or Ctrl+E / ISOPLANE) to toggle Isometric Snap and cycle between Top, Right, and Left isoplanes.',
      'Turn on ISODRAFT, then choose Isocircle (I) in ELLIPSE. Pick the center, then enter a radius or choose diameter (D). F5 changes the plane before placement.',
    ],
    tips: [
      'You can toggle drafting aids transparently mid-command by pressing F3/F7/F8/F9/F10/F11/F12 or typing \'ORTHO / \'OSNAP.',
    ],
    relatedCommands: ['OSNAP', 'ORTHO', 'POLAR', 'GRID', 'SNAP', 'OTRACK', 'ISOPLANE'],
  },
  {
    id: 'drawing-geometry',
    category: 'editing',
    categoryLabel: HELP_CATEGORY_LABELS['editing'],
    title: 'Drawing 2D Geometry: Lines, Polylines, Arcs, Circles, Splines & Hatches',
    summary: 'Create technical geometry with standard 2D CAD commands and aliases.',
    keywords: ['draw', 'line', 'polyline', 'pline', 'circle', 'arc', 'rectangle', 'rectang', 'polygon', 'ellipse', 'spline', 'hatch', 'hatchleaks', 'gap', 'leak', 'gradient', 'mline', 'wipeout', 'revcloud', 'donut', 'xline', 'ray', 'point'],
    steps: [
      'LINE (L) draws individual line segments; PLINE (PL) draws one connected polyline of lines and arcs. After the first point, Width (W) or Halfwidth (H) sets the start and end width of the next segments (a wide arrow: W 2 2, then W 6 0 for the head). Arc (A) draws arcs that continue the line; in arc mode Radius (R), Center (CE), Angle (AN) and Second pt (S) shape the next arc. U removes the last segment.',
      'CIRCLE (C) supports Center-Radius, Diameter, 2P, 3P, and TTR; ARC (A) draws 3-point or center-based circular arcs.',
      'RECTANG (REC), POLYGON (POL), ELLIPSE (EL), and SPLINE create closed profiles and smooth NURBS curves. In RECTANG, Width and Height fields appear at the cursor after the first corner (Tab switches fields, Enter draws, unsigned values follow the cursor, minus sets the direction). ELLIPSE starts from the center; type E to start from one end of an axis, or A for an elliptical arc that then asks for a start and an end angle.',
      'SPLINECV draws splines by placing control vertices.',
      'HATCH (H, BH) fills closed boundaries with standard CAD patterns (SOLID, ANSI31, ANSI32, ANSI37, CROSS, AR-BRICK, AR-CONC, HEX, etc.) and stays associative when boundaries move. If you erase part of a multi-piece boundary or copy only part of it with the hatch, the hatch keeps its shape and only that boundary loses its link. OOPS restores the link with the erased pieces. In HATCH settings, search Building materials by name. At the default scale and zero angle, mineral wool fits a rectangular layer up to 600 mm thick and at least twice as long as it is thick. If a chosen scale is too dense for a large area, the pattern is shown uniformly thinned across the full area while keeping your chosen scale, and HATCH suggests a fitting scale.',
      'HATCHLEAKS (Insert › Fills & Regions › Hatch Leaks) marks open boundary gaps directly on the canvas with each gap size in the drawing unit and lets you step through them with zoom; free ends such as centre lines are ignored, and if objects are selected only the selection is checked. Press Esc, edit the drawing or start another command to clear the marks.',
      'Import .PAT files in SECTIONSTYLE.',
      'GRADIENT fills the area you click inside with a smooth two-colour gradient (same area detection as HATCH).',
      'Use MLINE for parallel double walls, WIPEOUT to mask underlying geometry, and REVCLOUD for revision markup clouds (Annotate tab, next to Leader).',
      'Hatch size: in the hatch settings (HATCH › Settings) the real size of the pattern stands under the field, in the drawing unit, for example "Lines 5 mm apart" or "Squares 200 × 200 mm". Choose Size in the drawing to type that size directly, or Size on paper and a sheet scale such as 1:200 to type how large it is printed (in mm, or inches in inch and foot drawings). The pattern scale follows and is what the drawing saves. Patterns without one size (AR-CONC, HEX, ZIGZAG, GRASS) show no number and use the scale. When you open Settings after hatching an area and the scale is still the drawing\'s default, it suggests a clean scale that reads well in that area; Use suggestion sets it for the next hatches.',
      'Open Home › Draw · More curves for Donut (DONUT — set inside and outside diameters, then stamp filled rings with OSNAP until Enter or Esc), XLine (XLINE — infinite construction lines), and Ray (RAY — one-way construction rays).',
    ],
    relatedCommands: ['LINE', 'PLINE', 'CIRCLE', 'ARC', 'RECTANG', 'SPLINE', 'DONUT', 'XLINE', 'RAY', 'HATCH', 'HATCHLEAKS', 'MLINE'],
  },
  {
    id: 'regions-fills-curves',
    category: 'editing',
    categoryLabel: HELP_CATEGORY_LABELS['editing'],
    title: 'Regions, 2D Booleans, SuperHatch, Gradient & Specialty Curves',
    summary: 'Cut holes and combine shapes, fill areas with tiles, plants or your own items and a material count, and draw freehand, spirals and smooth curves.',
    keywords: ['region', 'union', 'subtract', 'intersect', 'boolean', 'hole', 'superhatch', 'tiles', 'paving', 'plants', 'material list', 'gradient', 'freehand', 'sketch', 'spiral', 'helix', 'blend', 'ellipse arc', 'cv spline'],
    steps: [
      'A region is a filled, closed 2D area (holes allowed). REGION turns closed polylines, circles, ellipses and closed splines into regions; AREA measures them.',
      'UNION combines shapes, INTERSECT keeps only their overlap. Start the command and click the shapes (or select first), then press Enter.',
      'SUBTRACT cuts holes: click the base shape first, then the holes, and press Enter. If the order would leave an empty result, Subtract returns to the first step so you can pick again.',
      'The Done button tells you what happens to the picked shapes. Turn on "Keep originals" to add the result and retain those shapes for this operation. Each new operation starts with "Replace originals".',
      'SUPERHATCH (Insert › Fills & Regions › SuperHatch) fills an area with items: blocks in the drawing, symbols from the library, or your own geometry (Your own geometry › Pick Objects on Canvas — a block is made for you).',
      'Choose Joint (gap between items) or Centre-to-centre spacing in drawing units, Grid / Running bond / ⅓ bond, rotation, and what happens at the edge: cut items (tiles), only whole items, or every item whose centre is inside (plants). Ctrl+click several items to mix them.',
      'Click inside areas on the drawing: holes and islands are left empty, the preview shows the result first, and the command line lists the count (whole + cut) and the area — use "Copy material list" in the dialog for a spreadsheet.',
      'GRADIENT uses the same area detection as HATCH: the dashed outline shows what will be filled, holes are kept, and the fill follows its boundary when the shape is edited. Colours and angle are on the Gradient tab of the Hatch & Gradient settings.',
      'Home › Draw · More curves: Donut (filled ring), XLine (infinite construction line), Ray (one-way construction ray), Freehand (SKETCH — hold the mouse button and drag), CV Spline (control-point spline), Ellip Arc (part of an ellipse), Blend (smooth transition between open curve ends) and Spiral (flat 2D spiral with turns and direction).',
      'Blend adds a tangent spline by default. Choose "Result: Joined polyline" to replace two curves of equal width with one editable path of that width. The joined path takes its display properties from the first curve. Spline portions are approximated by polyline segments.',
    ],
    tips: [
      'When layer 0 is current, fills use HATCH. Freehand, CV Spline, Ellip Arc and Spiral use a visible, unlocked current layer or fall back to CURVES. If CURVES is unavailable, they use a numbered CURVES layer. Blend takes the layer of the first curve.',
      'A SuperHatch fill is one group: click one item to select the whole fill. In DXF, whole items stay block references and cut items are exported clipped.',
      'Aliases: REG, UNI, SUB, SU, ISECT, IN, GD, SHATCH, FREEHAND, HELIX, ELA, SPLCV, BLD.',
    ],
    relatedCommands: ['REGION', 'UNION', 'SUBTRACT', 'INTERSECT', 'SUPERHATCH', 'GRADIENT', 'SKETCH', 'SPLINECV', 'ELLIPSEARC', 'BLEND', 'SPIRAL'],
    requiresFeatures: ['regions_boolean_curves'],
  },
  {
    id: 'editing-modifying',
    category: 'editing',
    categoryLabel: HELP_CATEGORY_LABELS['editing'],
    title: 'Modifying Geometry: Move, Copy, Trim, Extend, Fillet, Offset, Array & Grips',
    summary: 'Edit existing drawings quickly with full CAD modify commands and live grip dragging.',
    keywords: ['edit', 'modify', 'move', 'copy', 'rotate', 'mirror', 'scale', 'stretch', 'trim', 'extend', 'fillet', 'chamfer', 'offset', 'break', 'join', 'explode', 'array', 'grip', 'grips', 'erase', 'oops', 'matchprop', 'overkill', 'pedit', 'draw order', 'draworder', 'front', 'back', 'behind', 'above', 'under', 'fill behind text', 'hatch behind text', 'covers text'],
    steps: [
      'Transform selected objects with MOVE (M), COPY (CO), ROTATE (RO), MIRROR (MI), SCALE (SC), ALIGN (AL), and STRETCH (S). MIRROR, COPY and ROTATE with Copy report how many copies lie exactly on top of existing objects on the same layer. The copies stay in the drawing until you undo the operation with Ctrl+Z.',
      'In TRIM and EXTEND, all visible objects are cutting edges or boundaries right away — click a segment or open end (or type x,y) to edit immediately. Use Pick boundary (B) to limit the next edit to one chosen edge, or drag across segments in TRIM to trim several in one Undo step.',
      'In TRIM, use Pick boundary to limit the next cut to one contour. This helps when the original and an offset both cross the same circle.',
      'Clean up intersections with TRIM (TR), EXTEND (EX), FILLET (F), CHAMFER (CHA), BREAK (BR — on Home › Modify next to Trim), and JOIN (J). DIVIDE (DIV) does not cut objects — it places evenly spaced points or blocks along a curve. JOIN reports whether each polyline is closed or open, lists circles and other non-joinable objects separately, marks any real gap on the drawing, and offers one-click closing or joining for gaps up to 5 mm.',
      'TRIM and BREAK also work on ellipses, ellipse arcs, and open or closed splines; STRETCH moves one endpoint of an arc while keeping the other end and the arc height, and the dimensions and hatches on that arc follow it; JOIN merges collinear lines into one line and cocircular arcs into one arc; and LENGTHEN works on open polylines (keeping an end arc’s center and radius) and open splines.',
      'Use BREAKATPOINT to split a line, polyline, arc, ellipse arc, or spline at one exact point: select one object (or preselect it first), then pick the split point with OSNAP. In BREAK, choose First point (F) after picking an object to place both break points with OSNAP.',
      'After TRIM or BREAK, dimensions follow the original ends. If you cut off an end, the dimension follows the new end. The cut list counts each remaining piece at its own length.',
      "Create parallel geometry with OFFSET (O) — copies go on the source object's layer by default (switch to Current layer on the command line if needed; your choice is remembered) — or make patterned copies with ARRAY (Rectangular, Polar, or Path). In ARRAY, Undo, Ctrl+Z or U steps back through panel changes and then clears the selection. Close the panel to undo earlier work. OFFSET and SYMOFFSET show a yellow warning if a side has no room or splits into several parts.",
      'Select any entity when idle to reveal blue Grips; click a grip to stretch endpoints, centers, or radii directly.',
      'Use MATCHPROP (MA) to copy layer/color/linetype between objects and OVERKILL to remove duplicate overlapping lines.',
      'Choose which object lies on top with Draw Order (DRAWORDER): select the objects, right-click and choose Bring to Front, Send to Back, Bring Above Objects… or Send Under Objects…, or click Home → Modify → Draw Order. Above and Under ask you to click the objects to compare with, then press Enter. Example: select a hatch that covers a text and choose Send to Back.',
      'ERASE (E) works both ways: select objects first and press Delete or ERASE, or start ERASE first, click or drag a window/crossing box to add objects (hold Shift while clicking or dragging a box to remove), then press Enter, right-click, or click Erase to delete them together in one Undo step (Esc cancels). Use OOPS to restore the last erased objects. After PURGE, OOPS also restores missing blocks and layers. If a block name is in use for different content, the restored block gets a new name.',
      'Ctrl+V and right-click Paste put the copied objects on the cursor with object snap: click or type x,y for the lower-left corner of the copy, or press Esc to paste nothing. PASTEORIG pastes objects copied in another drawing at the coordinates they were copied from. Pasted dimensions use the receiving drawing’s format. UNITSWITCH converts sizes and tolerances. Check any text you typed yourself. In Settings, convert the whole drawing, or match sizes only if you already used SCALE.',
      'FILLET and CHAMFER also work on a rectangle or closed polyline: pick two of its edges to round or bevel the corner between them (radius 0 makes it sharp again). FILLETRAD with a number sets the radius of the next FILLET; pick a fillet arc instead to change only that arc.',
      'FILLET also rounds between a line and a circle, two arcs, an arc and a circle, or two circles (circles are not trimmed; lines and arcs are trimmed or extended to the tangent point).',
      'Objects on locked layers are not changed. If everything you chose is on a locked layer, the command names the layer and offers to unlock it; if only some objects are locked, it works on the rest and says how many it skipped.',
      'In SCALE, choose Reference (R) to type the old length or click two points to measure it (including the base point), then type the new length, click from the base point, or choose Points (P) to measure the new length between two points. Undo (U or Ctrl+Z) steps back inside the command.',
    ],
    relatedCommands: ['MOVE', 'COPY', 'TRIM', 'EXTEND', 'BREAK', 'DIVIDE', 'FILLET', 'OFFSET', 'ARRAY', 'OVERKILL', 'MATCHPROP', 'PASTEORIG', 'DRAWORDER'],
  },
  {
    id: 'layers-properties',
    coreSummary: 'Organize drawings cleanly with the Layer Properties Manager and ByLayer inheritance.',
    category: 'layers-blocks',
    categoryLabel: HELP_CATEGORY_LABELS['layers-blocks'],
    title: 'Layers, Colors, Linetypes, Lineweights & Properties',
    summary: 'Organize drawings cleanly with the Layer Properties Manager, ByLayer inheritance, and Layer States.',
    keywords: ['layer', 'layers', 'color', 'linetype', 'dashed', 'dotted', 'hidden', 'centerline', 'centre line', 'line type', 'linetype scale', 'ltscale', 'lineweight', 'lwt', 'freeze', 'thaw', 'lock', 'unlock', 'isolate', 'hide', 'show', 'bylayer', 'properties', 'purge', 'layerstate'],
    steps: [
      'Open the Layer Properties Manager (LA or Layers button) to create layers, set the active layer, and assign default color, linetype, lineweight, and plot visibility. + Add keeps the current layer, shown at the top of the panel. To draw on another layer, click ○ next to it, double-click its name or click Make current in the notice.',
      'Use the layer toggles to turn layers On/Off (☀), Freeze/Thaw (❄), Lock/Unlock (🔒), or Isolate a single layer (◎ / LAYISO). Restore isolated layers with LAYUNISO (or the Restore layers button on the status bar) — previously off layers stay off and your previous active layer is restored unless you switched layers in the meantime. If the previous layer was deleted, the command line names the replacement. Outside isolation, Show All next to the layer counts turns on and thaws all layers in one undo step. Individually hidden objects stay hidden.',
      'Keep entity color, linetype, and lineweight set to BYLAYER so changing a layer updates all objects on it consistently.',
      "A DXF or DWG you open keeps its own linetypes: each is drawn with the file's own pattern, also when Desk2D does not know its name, and saving writes it back under its own name. Choose another linetype in Properties or Layers, and your choice is saved instead.",
      'A linetype with text or shapes in it (for example GAS_LINE or ZIGZAG) is shown here without them, and opening the file says so. Saving as DXF keeps it as in the file; saving as DWG writes it as before, without the text or shapes.',
      'Home › Layers & Blocks › Linetype makes lines dashed, dotted, hidden edges or centre lines; the list draws each linetype. Select lines first to change them, or choose with nothing selected for the next lines you draw. ByLayer, the usual choice, follows the layer. If a dashed line still looks solid, it is shorter than one dash or the pattern is too small at this zoom: zoom in, or change LT Scale in Properties.',
      'Toggle LWT on the Status Bar to preview real millimeter lineweights on screen.',
      'Run PURGE to remove unused layers, blocks, and styles from heavy imported drawings.',
      'Insert › Rename (RENAME) gives a block, layer, text style or dimension style a new name, and everything that uses it follows in one Undo step. Names keep the letters you type: Walls stays Walls, and Walls and WALLS count as the same name.',
      'The current layer cannot be frozen; making a frozen layer current thaws it. The filter in the Layers panel finds the layers whose names begin with the text you type; * stands for any characters and ? for one (E-* finds every layer that begins with E-).',
      'Layer commands (LAYMCUR, LAYFRZ, LAYOFF, LAYLCK, LAYULK, LAYISO) work both ways: select an object first, or start the command and click objects on the drawing (including inside blocks and Xrefs). LAYFRZ and LAYOFF accept multiple clicks until Enter or Esc in one Undo step. The current layer is never turned off silently (LAYOFF asks Yes/No) or frozen. LAYON turns on off layers only without thawing frozen layers; LAYTHW thaws frozen layers only.',
      '× in the layer list deletes a layer. If it has objects, you are asked first: the question says how many there are and whether they are hidden or locked, and you choose Move and delete layer, Delete layer and objects, or Cancel. Objects inside blocks and on sheets count too, and one Ctrl+Z undoes it. LAYDEL asks the same on the command line (Enter = Cancel). In the list, a layer that is off has a struck-through ☀, a frozen or locked layer has a framed button, and a layer that is off or frozen has a dashed outline and an italic name.',
    ],
    relatedCommands: ['LAYER', 'LINETYPE', 'LAYMCUR', 'LAYOFF', 'LAYON', 'LAYFRZ', 'LAYTHW', 'LAYLCK', 'LAYULK', 'LAYISO', 'LAYUNISO', 'PROPERTIES', 'PURGE', 'LAYERSTATE', 'RENAME'],
  },
  {
    id: 'blocks-xrefs',
    coreTitle: 'Blocks: Create & Insert Reusable Components',
    coreSummary: 'Reuse standard components by storing them as blocks and placing them anywhere in your drawing.',
    category: 'layers-blocks',
    categoryLabel: HELP_CATEGORY_LABELS['layers-blocks'],
    title: 'Blocks, Dynamic Blocks, Attributes & External References (XREF)',
    summary: 'Reuse standard components, edit block definitions in place with BEDIT, and attach external DWG/DXF references.',
    keywords: ['block', 'blocks', 'insert', 'bedit', 'wblock', 'dynamic block', 'grip', 'stretch', 'attribute', 'field', 'attdef', 'attedit', 'attsync', 'burst', 'explode', 'xref', 'xattach', 'xclip', 'clip', 'clip block', 'xbind', 'anonymous', 'ncopy', 'symbol'],
    steps: [
      'Select objects and run BLOCK (B) to store a reusable block definition with a base point, then place instances with INSERT (I). A standard part or symbol drawn in mm is proposed at the scale that gives its real size in an inch, cm or m drawing; a scale you type is used as typed.',
      'Insert › Block Editor (BEDIT) › Edit Geometry in Canvas opens the block. You can draw, erase or move a field label on the canvas. Save Block (BSAVE) updates every copy. Add Grips (DYNBLOCKEDITOR) adds stretch, flip or rotate grips. Click the block where the grip should go. The preview shows what moves.',
      'Insert › Add Field (ATTDEF) places a shared field on the block using its text height. Without a block, the field is placed on the drawing and shows its name; select it with the drawing and use BLOCK to make it a field of the block. INSERT asks for the values before you place the copy, and in a small box at each further copy (Enter keeps the last values). Edit Values (ATTEDIT) or Properties changes the value on one copy and adds a missing value automatically. Sync Fields (ATTSYNC) previews which copies will gain or lose fields before you apply the update. In BEDIT, use ATTDEF to add a field. Select a field and edit its default value and prompt in Properties. BSAVE keeps existing values. ATTSYNC applies the block’s field positions and formatting to imported copies.',
      'WBlock saves a block (with its fields and grips), selected objects or the whole drawing as a .DWG file (R2000 format, opens in other CAD programs); without a selection it asks what to save, the base point and the file name. When reopened in Desk2D, a selection or drawing keeps Fix and distance constraints. Include every object in a constraint. A warning before saving lists any losses.',
      'Insert › Attach Xref (XATTACH) lets you click where the file goes or press Enter for 0,0. Clip Block / Xref (XCLIP) and Bind Xref (XBIND) prompt you to pick a reference when nothing is selected. In Bind Xref, choose Insert to merge its layers into yours or Bind to keep its layers separate. Name Blocks (RENAMEANONBLOCKS) lets you name *U… blocks from other CAD programs. Different files with the same name get separate rows. If Reload All skips them, reload each from its own row.',
      'Clip Block / Xref (XCLIP or CLIP) clips external references, ordinary blocks and images. If nothing is selected, click the object first — the topmost object under the pointer is picked and its type and name are shown. If the object already has a clip, choose New boundary, Polygonal, Off/On (the whole object shows and the boundary is kept), Delete or Frame; the old clip stays intact until the new one is finished, and Esc or Ctrl+Z restores it exactly. Clipped blocks show a dashed frame, ✂ mark and status in Properties like Xrefs (hidden in PDF and PDF preview). Rectangular clip boundaries follow a rotated UCS and are kept in .f2d, DXF and DWG.',
      'EXPLODE opens a block one level at a time: its own objects become loose objects, and each block inside it stays a block that you can explode next.',
      'The layers of each Xref are listed at the bottom of the Layers panel as name|layer, one group per Xref (click the group to open it). Turn them off, freeze them or change their colour, linetype and lineweight in this drawing without changing the Xref file; they cannot be made current, renamed or deleted, and your own layer A never affects the Xref\'s A. The same file attached several times is one Xref, so Reload File, Unload and Bind apply to every insertion, and Insert › Xrefs › Reload All… reloads several files at once.',
    ],
    relatedCommands: ['BLOCK', 'INSERT', 'BEDIT', 'ATTDEF', 'ATTEDIT', 'ATTSYNC', 'DYNBLOCKEDITOR', 'WBLOCK', 'XREF', 'XATTACH', 'XCLIP', 'XBIND', 'RENAMEANONBLOCKS', 'RENAME', 'NCOPY', 'BURST'],
  },
  {
    id: 'find-blocks',
    requiresFeatures: ['find_blocks'],
    category: 'layers-blocks',
    categoryLabel: HELP_CATEGORY_LABELS['layers-blocks'],
    title: 'Find Blocks: Turn Repeated Geometry into Blocks',
    summary: 'Select one copy of geometry that repeats, for example an exploded block in an imported DXF or DWG. Desk2D finds every exact copy and turns them all into inserts of one new block.',
    keywords: ['find blocks', 'findblocks', 'repeated', 'identical', 'copies', 'duplicate', 'exploded', 'explode', 'convert', 'block', 'blocks', 'insert', 'dxf', 'dwg', 'import', 'search'],
    steps: [
      'Insert › Find Blocks (FINDBLOCKS): select one copy of the repeated geometry first, or start Find Blocks, click the objects of one copy or drag a window around it, and press Enter.',
      'Desk2D finds every exact copy, including moved and rotated ones, and highlights them. The command line shows how many copies were found.',
      'Press Enter or click Create Block to use the suggested name, or type a name and press Enter. The selection and every copy become inserts of the new block, and the inserts stay selected. Undo (Ctrl+Z) restores the loose geometry in one step. Esc before that changes nothing.',
      'Tolerance (T) sets how far points may differ, in drawing units. The default is one millionth of the size of the selection, at least 0.00001. When no copies are found, Find Blocks suggests a ten times larger tolerance.',
    ],
    tips: [
      'Copies must match exactly: the same lines, polylines, arcs, circles, ellipses and points with the same size, layer, colour and linetype. Mirrored or scaled copies are not converted. Text, hatches, dimensions and blocks cannot be compared yet.',
      'Hidden objects, objects on locked layers and objects used by constraints, associative dimensions, hatches or arrays are not changed.',
    ],
    relatedCommands: ['FINDBLOCKS', 'BLOCK', 'INSERT', 'EXPLODE', 'BEDIT'],
  },
  {
    id: 'symbol-library-domain-tools',
    requiresFeatures: ['symbol_library'],
    category: 'layers-blocks',
    categoryLabel: HELP_CATEGORY_LABELS['layers-blocks'],
    title: 'Symbol Library, Wall Openings, Room Tags & Electrical Wires',
    summary: 'Stamp many doors, windows, furniture and electrical symbols fast from the docked Symbol Library, cut wall openings, tag rooms and draw numbered wires with a wire list.',
    keywords: ['Ra', 'roughness', 'weld', 'symbol', 'symbols', 'library', 'palette', 'toolpalettes', 'door', 'window', 'furniture', 'electrical', 'wall', 'opening', 'room', 'tag', 'area', 'wire', 'wires', 'csv', 'designation', 'floor plan'],
    steps: [
      'Search for heating or welding. Before placing a weld, enter a (fillet) or s and the length. Choose both sides or all around as needed.',
      'Insert tab -> Symbol Library (TOOLPALETTES) opens a docked palette that stays open: pick a category or search, then click a symbol. It follows the cursor with live preview and OSNAP — click to stamp, keep clicking for more. Home -> Floor Plan -> Door / Window opens it directly on Doors & Windows; Wall (MLINE) in the same group draws walls as a double line (type W for the thickness).',
      'Site plan (SCALEBAR, NORTHARROW) — Choose the plot scale in the model. On a sheet, select a fixed-scale viewport. The bar follows its scale. Point north with two clicks or enter an angle. Set the number of parking spaces before placing the row.',
      'Search for Ra, choose a surface mark and click an edge or arc. Pick a value or type Ra, Rz or an N grade. Enter keeps it for the next copy. Double-click the mark to edit it.',
      'While placing, press R to rotate 90° (Shift+R the other way) and F to flip. Click another symbol in the palette to switch without stopping. Enter or Esc finishes; a second Esc closes the palette.',
      'Symbols are drawn at real size and converted to your drawing units automatically (a 90 cm door becomes 900 in a mm drawing). Each tile shows the size; use Size % for other sizes. Recent and ★ Favorites keep your common symbols one click away. Choose Width (W) to change the wall thickness. Start or end a partition on a wall to join them. Click a wall, or type a point on it, to set a door or window there and cut its opening; the point is its insertion point (a door\'s hinge), as the preview shows. Ctrl+Z undoes both. Edit either width in the palette. A 900 mm door needs a 980 mm opening with the frame. F flips it to the other side of that point. Switching symbols resets the scale and angle.',
      'Home -> Floor Plan -> Wall Opening (WALLOPENING): click a door or window placed on a wall — the wall is found automatically, the door is centred in it and a square opening is cut. On MLINE walls the opening follows the door on MOVE and closes when the door is deleted. Walls drawn with LINE/PLINE get a one-time cut of both faces; when several parallel lines run along the door you click the wall face and then the other face (parallel wall/cavity lines between the two faces are cut across the opening too). Room Tag measures to the wall faces: any line drawn from wall to wall (a partition, a worktop line) splits the room.',
      'DXF and DWG exports keep MLINE openings as fixed wall geometry. Keep a Desk2D .f2d project to keep the link between the wall and its door or window.',
      'Home -> Floor Plan -> Room Area Tag (ROOMTAG): type a room name and click inside the room, or select a closed room outline first and type its name. Narrow door openings up to 1200 mm (converted to the drawing unit) are closed in the area calculation without adding lines, so neighboring rooms are not included silently; the answer names the opening width and offers one click (Include next room) to measure across it. Wide or ambiguous openings (such as an open-plan kitchen-living passage or multiple openings to the same room) measure the whole area and note the opening; use Opening width (W) to adjust the limit. The name and area use the same readable paper height across all rooms at the drawing’s scale (wrapping or moving outside with a leader when a room is narrow, instead of shrinking) and are placed on layer A-ROOM. Keep clicking to tag more rooms. With automatic detection, visible boundary geometry such as a drawn column can reduce the measured area. Hide furniture and floor-pattern layers to exclude their geometry from detection. To measure the full area enclosed by a closed outline, select it and choose Use outline area before typing the name.',
      'Annotate -> Connect Wire (WIRECONNECT): pin ends light up under the cursor; click the first pin, then the second. A dashed preview shows the route. A pin can connect to several different pins. If the two pins already share a wire, the tool shows its number and lets you pick a different second pin. Wires get unique numbers (W001 …) shown on the drawing. They go on the current layer when you have made a layer of your own current, for example Wires; otherwise on layer E-WIRE, and the history says which. Electrical symbols are designated automatically (F1, S1, H1 …); a contact placed after a relay coil gets the coil\'s designation (K1). Terminal numbers (A1-A2, 13-14) are shown at the pins and turn and mirror with the symbol; change a contact\'s terminals in Properties › Block Attributes, for example to 23-24. New wire numbers are as tall as the symbols\' designations and sit clear of symbols and other numbers; numbers already on a drawing stay as they are.',
      'Annotate -> Wire List (WIREREPORT) shows every wire in a table with designations, lets you download a CSV, or places the list as a table on the drawing (click where it goes). Click ✎ next to a number (or double-click the number) to type the number the electrician wires by; the drawing shows it at once, and the same number on two wires gives a warning, not a refusal. Renumber (AUTOWIRENUM) numbers the wires in drawing order and keeps the numbers you set yourself; it says how many are kept, and Renumber all wires numbers every wire again. One Ctrl+Z undoes it.',
      'Annotate → Wires → Make Rail (MAKERAIL) · Connect Wire (WIRECONNECT). Name a line or draw a rail with two clicks. Run MAKERAIL again to rename it. Click a rail and a pin in either order. A filled dot marks a connection. A crossing alone does not connect. The wire list shows the rail first.',
    ],
    tips: [
      'Typing another command while Wall Opening or Connect Wire waits simply finishes the tool and starts the new command. In Room Tag, typed text is the room name: press Enter or Esc first.',
      'Select two electrical symbols first and run Connect Wire: click the pins you want, or press Enter to join the closest free pins.',
      'My Blocks keeps your own blocks on this computer for every drawing. In the Symbol Library open Save blocks from this drawing to My Blocks, tick the blocks you want and choose Save. Only ticked blocks are saved, each with the blocks inside it, its fields, layers and unit. If My Blocks already has a different block with that name, Desk2D asks whether to replace it or keep both.',
      'Right after Create Block, the bar under the command line offers Save to My Blocks. One click saves the new block there, with no dialog. Desk2D only asks when My Blocks already has a different block with the same name.',
      'To use a block from another drawing, open Insert Block and choose Fetch blocks from a file…. Pick a DWG, DXF or .f2d file, tick the blocks you want and fetch them. The blocks inside them, their fields and layers come along, at the right size for this drawing\'s unit. Your drawing stays open, nothing is placed yet, and one Undo removes the fetched blocks. Then choose Place on Canvas →.',
    ],
    relatedCommands: ['TOOLPALETTES', 'SCALEBAR', 'NORTHARROW', 'WALLOPENING', 'ROOMTAG', 'MAKERAIL', 'WIRECONNECT', 'WIREREPORT', 'AUTOWIRENUM', 'MLINE'],
  },
  {
    id: 'dimensions-annotation',
    coreTitle: 'Dimensions, Text & Leaders',
    coreSummary: 'Annotate drawings accurately with associative dimensions, multi-line text, and leaders.',
    category: 'layers-blocks',
    categoryLabel: HELP_CATEGORY_LABELS['layers-blocks'],
    title: 'Dimensions, Text, Leaders, Tables & GD&T Tolerances',
    summary: 'Annotate drawings accurately with associative dimensions, multi-line text, leaders, formula tables, and geometric tolerances.',
    keywords: ['dimension', 'dim', 'linear', 'aligned', 'angular', 'radius', 'diameter', 'bolt', 'pitch circle', 'center mark', 'dimstyle', 'dimlunit', 'feet', 'inches', 'fractions', 'dimscale', 'annotative', 'paper height', 'style', 'spell', 'spellcheck', 'text', 'mtext', 'leader', 'mleader', 'table', 'bom', 'formula', 'csv', 'tolerance', 'gdt', 'arctext', 'scale'],
    steps: [
      'In Model, select dimensions, text, leaders or tables. In Properties, turn on Same height on paper at every scale and enter the height once. Older Annotative text keeps its original size until you turn this on.',
      'Annotate → Smart Dimension (SMARTDIM) previews dimensions for one flat part in Model without changing your zoom or adding unwanted centre lines. Select the outline and holes first, or start SMARTDIM and pick them when prompted; warnings appear only for what you selected. Dimension text follows the active dimension style and drawing scale. From datum (Baseline) measures from the left and bottom edges, Chain from the previous centre. Apply or Enter adds editable dimensions; Esc cancels and Ctrl+Z undoes. If all dimensions are already in place or you are on a layout, the result bar offers to undo Smart Dimension, pick another part, or switch to Model. Align rotated parts first. Check references, slots, radii, cutouts and tolerances separately. You can also select a region created with REGION, SUBTRACT, UNION or INTERSECT.',
      'Annotate → Working Drawing fits a complete part to a sheet. Start in Model, optionally selecting the outline and all holes. Check the preview and warnings, choose a local sheet profile or enter the material and tolerance, then choose Create sheet. Use Plot for PDF or Save As for DXF. Undo removes the sheet and new dimensions together.',
      'Auto uses a hole table for crowded positions and curved ends without straight reference edges. A virtual lower left is the corner of the bounding box. Confirm the machining datum separately. P rows follow a closed stepped outline. Slots show width × total length and angle from X. Clips show horizontal × vertical legs at the original corner. Update tables after edits.',
      'Working Drawing → Drawing assistant compares the model with a previous open tab. Select up to ten example tabs to suggest common presentation settings. Review them, choose Use suggested style and save a named profile for reuse. Standards are prompts for local checks. Verify specifications and datum references with the designer.',
      'Company template and references controls the frame, sheet language, note and dimension style. A chosen XY origin forces a table using signed offsets along the drawing axes. P rows follow outline vertices in order. Each line on a bend layer gets one B row: its distance from the reference edge, where it starts and ends, and its length. Enter direction, angle and inside radius under Bend lines; an empty value prints as ?. Bend allowance is not calculated. Detail suggestions use Model coordinates.',
      'Annotate → Bolt Holes (BOLTHOLES) adds center marks and a pitch circle to a hole pattern in one step. On a bolt pattern, Both draws the pitch circle through the hole centers, a radial centerline through each hole and a horizontal and a vertical main centerline through the center, as on a technical drawing. Center marks puts a plain cross on each hole. Several patterns in one selection, for example two flanges, each get their own pitch circle and centerlines. Select the holes first, or start the tool and click the holes or drag a box, then press Enter. The preview shows the result: choose Both, Center marks or Pitch circle, click a hole to add or remove it, and press Enter to apply. A center bore in the middle is left out of the pitch circle. When the holes are not on one circle, the tool says which hole is off and adds no pitch circle. Everything goes on the CENTER layer, and Ctrl+Z undoes it in one step.',
      'Create associative dimensions with DIMLINEAR (DLI), DIMALIGNED (DAL), DIMANGULAR (DAN), DIMRADIUS (DRA), DIMDIAMETER (DDI), and DIMORDINATE (DOR). For DIMANGULAR, click two lines (including polyline segments, lines in blocks, or lines that do not touch) and move the cursor into the quadrant you want for an angle under 180°, click an arc to measure the arc angle, or click a corner with snap (or press Enter) to use three points including angles over 180° with a clear live value preview. DIMDIAMETER and DIMRADIUS also measure round holes, curved outer edges and rounded corners of regions (including after saving and reopening in .f2d, DXF or DWG), with Center and Quadrant OSNAP on the hole.',
      'Select dimensions before or after DIMEDIT → O. Enter a direction, pick two points or choose an axis (30°, 90°, 150°). P restores perpendicular lines.',
      'Select dimensions and set the tolerance, signed deviations, decimals or a fit such as H7 in Properties. The measured value stays linked to the geometry. Use ↶ to restore a field from the style. DIMSTYLE opens the selected dimension’s style. Save without activating keeps the current style for new dimensions. Decimal Mark writes dimension text as 12.5 or 12,5; only the way the number is written changes, not its value. A DXF or DWG drawing you open keeps its own choice, also when you save it again. Hand-written dimension text stays as typed.',
      'Check English drawing notes for typos with the live SPELL panel — the English dictionary loads only when you open SPELL (and works offline in the installed app). CAD commands, materials, measurements, part numbers, abbreviations, tables and generated fields are skipped, and texts in other languages are noted instead of flagged. Click any flagged word to zoom to it on canvas, pick a suggestion, type your own fix, ignore it, or add it to your persistent custom dictionary; objects on locked layers stay read-only and Ctrl+Z undoes any fix.',
      'Place single-line TEXT (DT), wrapped multi-line MTEXT (MT), or callout leaders with LEADER / MLEADER (leaders pointing left automatically place their text to the left of the landing point so the line stops cleanly before the text). TEXT asks for the start point, the height and the rotation: Enter keeps each proposal, and words typed at once become the text. MTEXT asks for the placement point first (click with OSNAP or type coordinates), then opens an empty text box; leaving it empty or pressing Esc creates nothing. New leaders use the active text style (STYLE) and can be restyled in Properties or from STYLE.',
      'Use ARCTEXT to place text along an arc. At a height or rotation prompt, U goes back one step. In the text field, U is a letter and Ctrl+Z undoes the last edit.',
      'Insert BOM schedules with TABLE (supports live formulas such as =SUM(C2:C4), decimal commas or points, unambiguous units and thousands separators such as 12,5 mm or 1.250,00, ";" or "," between arguments, #VALUE! on unreadable cells, and CSV import via DATALINK). Table formulas do not convert units. Mixing mm and cm or MPa and mPa gives #VALUE!, even when multiplying or dividing. TOLERANCE opens a GD&T frame builder: pick the characteristic symbol, diameter, tolerance, material condition and datum references from menus. Add control rows to build a stacked frame; the preview shows every cell before placement.',
      'TABLE, FIELD, TOLERANCE and DATALINK place on the canvas: after the dialog the object follows the cursor as a ghost with OSNAP, click to place (or type x,y), Esc cancels. In FIELD, the shortcut buttons insert the field at the cursor without erasing text you have already typed. A GD&T frame can draw a leader arrow — click the hole or edge first, then where the frame goes.',
      'QDIM, DIMSPACE, DIMINSPECT, MLEADERALIGN, TCOUNT and STROKEFONT work with or without a selection: with nothing selected they ask you to pick objects on the canvas and press Enter. QDIM then shows the chained dimensions as a ghost until you click where the dimension line goes. ARCTEXT, DIMJOGGED and DIMBREAK need one object: click it (no Enter needed), or select it first; DIMJOGGED previews live as you pick the override centre and text location.',
      'Annotate › Dim, Leader & Data Tools: Dim Break (DIMBREAK, click on a dimension for a manual gap, or choose Automatic to break crossings in the selected dimensions or all visible dimensions). Auto Space (DIMAUTOSPACE) keeps shorter dimensions inside longer ones and moves crowded text or crossing extension lines outward; it previews changes before applying to the whole drawing. Inspect Dim (DIMINSPECT) chooses label, rate and shape; Align Leaders (MLEADERALIGN) aligns to a clicked line; Number Items (TCOUNT) places each number Before, After or Replace existing text (defaulting to Before for names and Replace when all picked texts are numbers or empty, with a live example before applying; field texts become plain text, blocks use their first visible attribute, and objects on locked layers are skipped) and Worksheet (WORKSHEET) uses drawing geometry. Engrave Text (STROKEFONT) keeps an editable copy on a hidden layer.',
      'New dimensions go on the layer where the drawing keeps its dimensions, or on the current layer when you made a layer current for them (an empty layer or one with only dimensions or text). In Dim Styles, Layer for new dimensions chooses Automatic, Current layer or a named layer. When a dimension does not go on the current layer, the result bar names the layer and offers Move to current layer.',
      'Double-click a text, multiline text, dimension, leader or table to type its new text in Properties. Enter or leaving the field saves it as one undo step; Esc keeps the old text. A text inside a block, such as a title block from another program, opens its field, or the Block Editor on that text; BSAVE saves the block as one undo step. Find & Replace says how many matches are inside blocks and replaces them too when you tick Include text in blocks.',
      'New blank metric (mm) drawings start with 2.5 mm dimension text and matching arrows, and Quick setup also offers centimetres (cm) and metres (m). Changing units in an empty drawing updates dimensions, text, grid and default lengths automatically. If dimensions already exist, use Match sizes to adjust text and arrows. Switching between inches and feet without conversion keeps coordinates and displays measurements in the new unit. Type DIMSCALE on the command line to set the overall dimension scale. Before PDF export, Plot warns when dimensions would print too small or too large on paper and offers a one-click scale fix. New text follows DIMSCALE. Plot checks notes, curved text, leaders and tables too. Adjust dimensions and standard text together or explicitly include custom heights. Ctrl+Z undoes the change. Before you click, Plot says which other sheets the fix also changes and how high their text becomes. If one scale cannot suit every sheet, Plot offers to change only the dimensions printed on this sheet, in one Undo step; dimensions also shown on another sheet or on a locked layer stay as they are.',
      "In inch and foot drawings, enter 16'-0\" or 5/16\" on the command line, at the cursor or in Properties. Finish with Enter. In DIMSTYLE, choose Architectural for feet and inches or Fractional for inches, then set the precision and check the preview. DIMLUNIT 4 and 5 select the same formats. Change a single dimension in Properties.",
      'Hole counts created by Smart Dimension (such as 2x Ø12) stay linked to their holes. Deleting a hole, changing its size, moving it outside the part, or adding an identical hole inside the same part updates the count immediately on screen and in PDF, DXF and DWG (with one hole left showing Ø12 without 1x), and Undo restores it. If a hole changes to a new size or moves outside the part, Desk2D notifies you with a one-click button to dimension it. Counts you edit yourself and counts in imported files are never changed silently; if a count clearly disagrees with the drawing, Pre-Export Check and the PDF dialog show a warning you can fix or skip.',
      'When you move, stretch, rotate or scale geometry in an opened drawing whose dimensions are not linked, the result bar tells you how many dimensions did not follow and offers Show. The dimensions themselves are not changed. Before PDF export, Pre-Export Check also warns about such dimensions, but only for changes made since the drawing was opened. After saving and reopening, check the dimensions yourself.',
    ],
    relatedCommands: ['SMARTDIM', 'BOLTHOLES', 'DIMEDIT', 'DIMLINEAR', 'DIMALIGNED', 'DIMRADIUS', 'DIMSTYLE', 'DIMLUNIT', 'DIMSCALE', 'MTEXT', 'LEADER', 'TABLE', 'TOLERANCE', 'QDIM', 'DIMBREAK', 'DIMINSPECT', 'TCOUNT'],
  },
  {
    id: 'tables-formulas',
    category: 'layers-blocks',
    categoryLabel: HELP_CATEGORY_LABELS['layers-blocks'],
    title: 'Tables & Formula Errors (#VALUE!, #ERR!)',
    summary: 'Edit table cells and formulas in Properties, read decimal commas and units, and fix #VALUE!, #ERR!, #CIRC! and #DIV/0! errors.',
    keywords: ['table', 'tables', 'bom', 'parts list', 'formula', 'formulas', 'value', '#value!', 'err', '#err!', 'circ', '#circ!', 'div/0', '#div/0!', 'error', 'sum', 'average', 'min', 'max', 'count', 'units', 'decimal', 'comma', 'csv'],
    steps: [
      'Double-click any cell of a table in the drawing (or select the table and open Properties with Ctrl+1) to edit its text or formulas. Enter or leaving the field saves the edit as one Undo step; Esc keeps the previous value.',
      'Formulas start with = and support SUM, AVERAGE, MIN, MAX, COUNT, cell references such as C2 or C2:C5, arithmetic (+, -, *, /), and ";" or "," between arguments. Use ";" between arguments when a formula contains decimal commas (for example =SUM(15,5; 4,5)).',
      'Numbers with a decimal comma (such as 15,5 or 15,5 mm) or a decimal point (15.5) work in every language. Unambiguous thousands separators (1.250,00 or 1,250.00 or 1 250,50) are read automatically. Ambiguous values with a single separator and three trailing digits (such as 1,234 or 1.234) show #VALUE! so a saved file never changes meaning between languages.',
      'Table formulas do not convert units automatically. Cells in the same formula must share one unit (for example all mm) or have no units. Mixing mm and cm, or entering text in a numeric cell, shows #VALUE!.',
      'When a cell shows #VALUE!, #ERR!, #CIRC! or #DIV/0!, hover or select the table to see the exact cause, which cell triggered it and how to fix it right beside the cell and in Properties. These explanations appear only on screen and are never printed or saved into the file. Before exporting a PDF, Plot warns if any table cell still shows an error and offers a one-click jump to that cell without blocking printing.',
      'With Preview features enabled, insert new tables with TABLE or import CSV/Excel spreadsheets with DATALINK.',
    ],
    tips: [
      '#VALUE! means mixed units, text instead of a number, or an ambiguous value like 1,234. #ERR! means an invalid formula, a unit written inside the formula (such as =12 cm), an unknown function, or a reference to a cell outside the table. #CIRC! means formulas point to each other. #DIV/0! means division by zero.',
    ],
    relatedCommands: ['PROPERTIES', 'PLOT', 'TABLE', 'DATALINK'],
  },
  {
    id: 'dimension-value-place',
    coreTitle: 'Move a Dimension Value or Put It Outside',
    coreSummary: 'Place the value of a dimension where you want it, for example outside the dimension line, and put it back with one click.',
    category: 'layers-blocks',
    categoryLabel: HELP_CATEGORY_LABELS['layers-blocks'],
    title: 'Move a Dimension Value or Put It Outside',
    summary: 'Place the value of a dimension where you want it, for example outside the dimension line, and put it back with one click.',
    keywords: ['dimension', 'dim', 'value', 'dimension value', 'dimension text', 'move value', 'move text', 'outside', 'arrows outside', 'put value back', 'reset', 'grip', 'leader', 'narrow', 'dimtedit', 'dimtmove', 'dimatfit', 'linear', 'aligned', 'angular', 'arc length', 'measurement number', 'number', 'value back in place', 'move dimension text'],
    steps: [
      'Select a linear, aligned, angle or arc length dimension. A grip sits on its value.',
      'Click the grip on the value, then click where the value should go, for example outside the dimension line. Esc cancels and Ctrl+Z undoes.',
      'In DIMSTYLE, When the value is moved chooses what happens: The dimension line follows the value, A line leads to the value, or The value stands alone, without a line. Save & Set Current DimStyle uses the choice for every dimension with that style. It also counts for values that have no room between the extension lines and stand outside by themselves.',
      'To put the value back in the middle of the dimension line, select the dimension and choose Put value back in place in Properties.',
      'When there is too little room between the extension lines, the arrows go outside by themselves, and the value too if it does not fit. Dimensions with room look as before.',
      'The value stays where you put it when you save as DXF or DWG and open the file again, in PDF and SVG, and after MOVE, ROTATE, SCALE, MIRROR, STRETCH and undo.',
      'A radius or diameter whose arrow lies beyond the end of its arc gets a thin extension arc from the arc\'s nearer end to the arrow, so you can see what is measured. It follows the extension lines of the dimension style and is printed and saved with the dimension.',
      'When STRETCH moves a rounded corner, linked radius and diameter values keep their distance from it, even if you placed them by hand. Radius, diameter and jogged radius lines leave a gap around the value.',
    ],
    relatedCommands: ['DIMSTYLE', 'DIMLINEAR', 'DIMALIGNED', 'DIMANGULAR', 'DIMARC', 'PROPERTIES'],
  },
  {
    id: 'parametric-constraints',
    coreTitle: 'Measuring Distances, Areas & Coordinates',
    coreSummary: 'Measure distances, angles, areas, and point coordinates instantly.',
    category: 'drafting',
    categoryLabel: HELP_CATEGORY_LABELS['drafting'],
    title: '2D Parametric Constraints, Measurements & BOM Extraction',
    summary: 'Lock geometric relationships between entities and measure distances, areas, and object counts instantly.',
    keywords: ['parametric', 'constraint', 'constraints', 'coincident', 'parallel', 'perpendicular', 'equal', 'fix', 'distance', 'dist', 'area', 'measure', 'quick measure', 'measuregeom', 'count', 'bom', 'dataextraction', 'calc', 'calculator'],
    steps: [
      'Use the Parametric tab to apply live 2D constraints (Coincident, Parallel, Perpendicular, Horizontal, Vertical, Equal, Concentric, Tangent, Fix) and manage variables in PARAMETERS.',
      'Start Measure (MEASUREGEOM) on the View tab to switch between Distance (D), Radius (R), Angle (A), Area (AR), and live Quick hover clearances (Q) — including rotated UCS, objects inside blocks, and layout viewports at true model scale — until you press Esc or choose Exit (X).',
      'Run DIST (DI) for point-to-point distance/angle, AREA (AA) for perimeter and area, ID for point coordinates, and CAL for the built-in QuickCalc expression calculator.',
      'Use COUNT to tally blocks and geometry across the drawing, or DATAEXTRACTION (DX) to export a structured CSV / BOM table.',
    ],
    relatedCommands: ['DIST', 'AREA', 'MEASUREGEOM', 'COUNT', 'DATAEXTRACTION', 'CAL', 'PARAMETERS'],
  },
  {
    id: 'layouts-plotting-pdf',
    coreTitle: 'Vector PDF Plotting & Export',
    coreSummary: 'Export crisp vector PDF, SVG, or PNG files from your drawing.',
    category: 'files-plot',
    categoryLabel: HELP_CATEGORY_LABELS['files-plot'],
    title: 'Paper Space Layouts, Viewports (MVIEW) & Vector PDF Plotting',
    summary: 'Prepare scaled print sheets in Paper Space and export crisp vector PDF, SVG, PNG, or eTransmit packages.',
    keywords: ['layout', 'paper space', 'pspace', 'mspace', 'mview', 'viewport', 'plot', 'print', 'pdf', 'publish', 'scale', 'monochrome', 'title block', 'svg', 'png', 'etransmit', 'zip'],
    steps: [
      'Use + next to Model to add a sheet. Click a viewport to set its scale. Double-click inside or use MSPACE to pan by dragging or scrolling at a fixed scale. Double-click outside, press Esc or use PSPACE to leave. Edit geometry on the Model tab. Confirm any cropping before downloading a PDF.',
      'Switch from Model to a Layout tab (e.g. Layout1 / Layout2) in the bottom Status Bar to preview your sheet with borders and title block.',
      'Use LAYOUT and MVIEW to configure paper size (A4–A0, ANSI/Arch), orientation, scale (5:1, 1:1, 1:50, 1:100, Fit), monochrome plot style, and multiple scaled viewports.',
      'Press Ctrl+P or run PLOT to export a crisp, searchable vector PDF directly from the browser or desktop app. Opening Plot from Model always starts on Model with Plot area (Whole drawing, Selection, or Pick window on canvas — Esc cancels only the window pick and returns with your choices kept), Fit or a standard scale (1:1, 1:2, 1:5, 1:10, 1:20, 1:50, 1:100) or any custom scale, and Margins (Standard 10 mm or Full page 0 mm for true 1:1 edge-to-edge sheets without Desk2D’s outer border), even when the drawing also has layout sheets with viewports. Opening Plot from a layout sheet starts on that sheet, and the Print source switcher at the top switches between Model and any sheet without closing the dialog while keeping your choices. Use Pen table (CTB/STB) in the same dialog to toggle your active pen table or jump to Plot Styles and back in one click. 1:1 Tiled / Poster Print shows the total sheet count before exporting, warns when a drawing would take many sheets, and offers a one-click scale that fits on one sheet. Opening Plot from Model also flags tiny, empty or off-paper sheet viewports with Fit view to sheet (one Ctrl+Z restores it). When dimension text is already legible and only arrowheads are tiny, the one-click fix enlarges the arrows alone with an Undo button right in the dialog. Live Page Preview follows your active CTB/STB pen table, Monochrome, and Grayscale settings. Auto-darken light colors only darkens pale lines, text and line hatch patterns (solid fills and gradients keep their lightness, except Color 7 which stays dark on paper), and Monochrome prints area fills as grayscale so room labels stay legible; your own CTB and STB rules always win. At a fixed scale the dialog warns when the drawing would fall off the sheet or under the title block and fixes it in one click: Full page (0 mm margin), turn the sheet, a larger sheet or a smaller scale. Each pre-export item it names opens the Pre-Export Check on that item; ‹ Back to PDF dialog returns with your choices kept. Downloading a PDF remembers your choices without changing the drawing. Use Update Layout Sheet to save them in the drawing. The PDF is named after the drawing and the sheet (Drawing_Sheet_A4.pdf). From Model, a fixed scale and an area are added to the name (Drawing_area_1-2_A4.pdf), and black and white adds _mono. In an inch drawing the dialog shows paper sizes, sizes and warnings in inches and starts on Letter or Tabloid (ANSI B) by the size of the drawing; a paper you chose or saved stays. After Pick window on canvas, Add Layout Sheet gives the sheet one viewport that shows exactly that window at the chosen scale (with Fit, the largest standard scale that shows all of it), and the warning only counts what would really be cut off.',
      'Use PUBLISH to export multiple layouts together, or ETRANSMIT to bundle DWG, DXF, F2D, raster underlays, and a manifest into one ZIP archive.',
      'File › Export All as PDF… (EXPORTALLPDF) exports all open drawings: every sheet you have set up always keeps its own paper size and orientation, while the fallback paper applies only to drawings without sheets. When a single drawing is selected, the output file defaults to that drawing’s own name.',
      'On a sheet, the bar at the top says you are drawing on the sheet, and the status bar shows the cursor in mm on the paper and the number of objects on the sheet. Click any object of the sheet (text, line, circle, cloud, block) to select it, hold down Shift and click to add or remove one. Delete or ERASE removes it from the sheet only, Ctrl+Z brings it back, a double-click edits a text or a block field, and LIST and Properties show it. The model is never changed from the sheet; edit it on the Model tab.',
      'You can also write and draw directly on a sheet: LINE, PLINE, RECTANG, CIRCLE, TEXT, MTEXT, REVCLOUD and INSERT work in mm on the paper, with preview and object snap, and text starts 3.5 mm high. Use it for a revision note, a revision cloud or a stamp. A note at the bottom of the paper keeps Desk2D\'s title block. Dimensions, hatches, tables and TRIM or EXTEND stay on the Model tab; the message has a button that takes you there.',
      'You can also change what is on a sheet. Drag on empty paper to select with a box, as on the Model tab: from left to right it takes what is wholly inside, from right to left what the box touches. MOVE, COPY and ROTATE work on the selection, and a grip of a selected object can be dragged, or clicked and then clicked again at the new place. Objects on a locked layer stay where they are. To pan the sheet, drag with the middle button or hold down Space and drag.',
      'In a new metric drawing, Plot starts on the smallest A sheet the drawing fits on at a common scale (1:1, 1:2, 1:5, 1:10 …), and the title block shows that scale. A sheet or scale you chose yourself is never changed.',
      'SVGOUT · This SVG is for viewing. It may include dimensions and leaders. Do not send it directly to a cutter.',
    ],
    relatedCommands: ['LAYOUT', 'MVIEW', 'PLOT', 'PUBLISH', 'SVGOUT', 'PNG', 'ETRANSMIT'],
  },
  {
    id: 'sheets-publish-package',
    requiresFeatures: ['sheets_publish_packaging'],
    category: 'files-plot',
    categoryLabel: HELP_CATEGORY_LABELS['files-plot'],
    title: 'Sheets, Viewports, Publish & Package (Output › Sheets & Publish)',
    summary: 'Make print sheets with scaled viewports, hide layers per viewport, publish several sheets to one PDF, and package or exchange the drawing.',
    keywords: ['sheet', 'layout', 'viewport', 'mview', 'vplayer', 'vp freeze', 'page setup', 'publish', 'sheet set', 'index table', 'plotstyle', 'ctb', 'stb', 'pen table', 'etransmit', 'zip', 'template', 'dwt', 'f2dt', 'dwg', 'git'],
    steps: [
      'Output › Sheets & Publish › Sheets (LAYOUT) lists your sheets. Desk2D starts every drawing with two automatic sheets; rename one or add a viewport and it becomes your own. Double-click a sheet tab to rename it. Ctrl+Z undoes the rename and Ctrl+Y restores it. A title you typed stays the same. Otherwise the title block shows your sheet name, or the drawing name if the sheet still has its default name. In FIELD, choose Sheet name for the current space. Right-click a sheet tab to copy the sheet or move it one place. You can also use the buttons in Sheets. Drag a tab to the line or press Ctrl+Shift+←/→ to move it. The title block shows the sheet position in the drawing. Plot, Publish and Export All use the same title. A PDF with one sheet has that title in its properties. For several sheets from one drawing, the PDF title is the drawing name.',
      'MVIEW places a viewport with the mouse: click two corners on the sheet. Corners snap to the sheet edge, margin, title block and other viewports. Type 50 for 1:50, 5:1 for an enlarged detail or FIT for automatic scale; ARRANGE fills the sheet with even viewports. Enter or Esc ends.',
      'VPLAYER hides or shows a layer in one viewport only: type the layer name (e.g. FURNITURE). Type it again to show it. Works from Model Space too — Desk2D switches to the sheet.',
      'PAGESETUP sets paper size, orientation, scale, margins (Standard 10 mm or Full page 0 mm), title block, sheet title, drawing number, revision and material. Double-click Desk2D\'s title block on a sheet to open these fields with the title ready to type. PLOTSTYLE sets the pen table: screen colour → paper colour and pen thickness.',
      'PUBLISH saves the sheets you tick as one PDF (with PDF layers). SHEETSET does the same across several drawings, numbers the sheets and can place an index table on the canvas. Each drawing keeps its own Drawn by; Author / studio fills in only sheets without one. When dimensions on a ticked sheet would print too small or too large, Publish names the sheet, its scale and the text height on paper. The PDF can still be saved; Fix in Plot → opens Plot for that sheet.',
      'Package & Exchange: ETRANSMIT makes a ZIP with the drawing, DXF, pen tables and a file list; TEMPLATE saves a .dwt (DWG template) and optionally a .f2dt; SAVEGIT saves a text format for version control (never commits); DWGOUTMODERN saves DWG + DXF and shows the DWG version written.',
    ],
    tips: [
      'Every export shows what it wrote (files, sizes, DWG version) — nothing downloads silently.',
      'Open a .dwt or .f2dt with Open to start a new drawing from the template.',
      'Print border next to each viewport in Sheets decides whether the frame around the view is in the PDF and the print. New viewports start with it off. Sheets saved earlier and received DXF or DWG files keep their frame, unless it is on a layer that does not print, such as DEFPOINTS. What the viewport shows always prints, and on screen the frame stays visible so you can still pick it.',
      'In Page Setup or Plot, clear Print sheet border to omit the outer frame without changing the title block, margins or scale.',
    ],
    relatedCommands: ['LAYOUT', 'MVIEW', 'VPLAYER', 'PAGESETUP', 'PLOTSTYLE', 'PUBLISH', 'SHEETSET', 'ETRANSMIT', 'TEMPLATE', 'SAVEGIT', 'DWGOUTMODERN', 'LAYERSTATE'],
  },
  {
    id: 'scripting-automation',
    requiresFeatures: ['automation_scripting'],
    category: 'desktop-tips',
    categoryLabel: HELP_CATEGORY_LABELS['desktop-tips'],
    title: 'CAD LISP (.lsp), Batch Scripts (.scr), DWG Compare & Audit',
    summary: 'Automate repetitive drafting tasks, compare drawing revisions visually, and repair damaged imports.',
    keywords: ['lisp', 'cadlisp', 'appload', 'script', 'scr', 'macro', 'automation', 'compare', 'dwgcompare', 'revision', 'trace', 'audit', 'recover', 'alias', 'aliasedit'],
    steps: [
      'Type any CAD LISP expression starting with ( directly in the Command Line. For longer code use the Script Console (Tools → LISP, Run Script or JS Macro) — see “Scripts & Macros: repeat work automatically”.',
      'Use DWGCOMPARE to visually overlay two drawings (red/green differences + revision clouds) and inspect changes between revisions.',
      'Use TRACE to add non-destructive review markups on top of a protected base drawing without modifying original geometry.',
      'Customize your own command shortcuts with ALIASEDIT and run AUDIT to check and repair drawing database integrity.',
    ],
    relatedCommands: ['APPLOAD', 'SCRIPT', 'DWGCOMPARE', 'TRACE', 'ALIASEDIT', 'AUDIT'],
  },
  {
    id: 'compare-bom-review',
    requiresFeatures: ['compare_data_qa'],
    category: 'desktop-tips',
    categoryLabel: HELP_CATEGORY_LABELS['desktop-tips'],
    title: 'Compare Revisions, Count, Parts List (BOM) & Client Review',
    summary: 'See what changed between two revisions, count blocks, make a parts list with quantities, check a drawing before export, and collect client comments.',
    keywords: ['compare', 'dwgcompare', 'revision', 'moved', 'count', 'bom', 'parts list', 'stykliste', 'dataextraction', 'csv', 'attributes', 'trace', 'review', 'redline', 'markup', 'shareviewer', 'importredlines', 'preexportaudit', 'preflight', 'audit'],
    steps: [
      'Tools › DWG Compare: open both revisions and click Compare; the dialog suggests which drawing is older from the revision, the date saved in the file, the file date or the opening order, asks when nothing tells, and Swap turns the order round. Red − = removed, green + = added, blue → = moved, orange Δ = changed (before → after; click a line in the list of changes to zoom to it), counted from the older to the newer drawing. The result card stays beside the drawing with filters, Export CSV and "Copy added objects" (skips duplicates and zero-length lines). "Save clouds in drawing" keeps the change clouds as revision clouds on their own layer, REVISION_CLOUDS: one Ctrl+Z removes them, they are saved in F2D, DXF and DWG, and they never go into a cutting file. With only one drawing open, "Open drawing to compare →" keeps Compare open and compares with the drawing you pick; drawings in different units are compared at their real size.',
      'Tools › Count: counts the whole drawing or your selection, warns about blocks stacked on top of each other ("Select the extra copies" then Delete), and places a count table where you click. Blocks inside other blocks are counted too: a row shows e.g. "STOOL 4 (1 in the drawing, 3 inside other blocks)", and Select picks the loose copies and the blocks that hold the others.',
      'Tools › Parts List (BOM): one row per block with Qty and one column per attribute (e.g. item number). Choose rows, block types and columns, then Download CSV (use ";" for Danish/European Excel) or place the table on the canvas with ghost preview and object snaps. "Count blocks inside other blocks" is on by default: a block that holds others (e.g. a kitchen island) keeps its own row, and each block inside it is counted once in its own row, so nothing is counted twice. Turn it off to list only the blocks placed directly in the drawing. Count, the parts list, its table and the CSV give the same numbers. Objects on hidden or frozen layers are not counted, also inside blocks, unless you tick "Include objects on hidden layers". Within each block name, a field with a different non-empty value on every copy is listed together. Other differences create separate rows. The placed table follows block edits.',
      'Tools › Pre-Export Check → Clean & prepare previews repairs, overlapping lines and optional same-layer Join (0.001 mm). Apply once, undo with Ctrl+Z. Review any remaining issues before DXF export. The check lists drawing errors, zero-length objects, height (Z) values, loose line ends, overlapping dimensions and stacked copies — each with "Select & zoom" and a fix. Audit & Fix asks before it deletes anything (Ctrl+Z undoes). Opened from the PDF dialog, it names the item to check and offers ‹ Back to PDF dialog with your choices kept. For laser and CNC, open ends and double paths follow the same rules as Laser Studio, with one click to Laser Studio to clean them up; a drawing that does not look like cut work, such as a floor plan, gets one short note instead. AUDIT checks the file structure and reports cutting issues separately for the drawing or selection. PREEXPORTAUDIT locates problems before export and opens Laser Studio to review and clean up paths. LASERCLEAN previews what a cleanup profile would remove or join in one or more files. On a sheet, cleanup affects only the model and keeps the sheet open. Esc cancels the preview. In a review trace, confirming exits the trace and keeps its comments.',
      'View › Review Trace: a red comment layer on top of the drawing; the drawing itself never changes. Tools › Share for Review saves an offline HTML page for your client; their saved .json comes back with Import Markups as a new (inactive) review layer. The page is in the app language, and the file is saved only on your computer: nothing is sent. Only tick the comments you want to share. Leave all unchecked to share just the drawing.',
    ],
    relatedCommands: ['DWGCOMPARE', 'COUNT', 'DATAEXTRACTION', 'PREEXPORTAUDIT', 'AUDIT', 'TRACE', 'SHAREVIEWER', 'IMPORTREDLINES'],
  },
  {
    id: 'autosave-recovery',
    category: 'desktop-tips',
    categoryLabel: HELP_CATEGORY_LABELS['desktop-tips'],
    title: 'Autosave, Crash Recovery & Large DWG Performance',
    summary: 'Understand how multi-window autosave protects your work and how the 2D engine keeps 140,000+ entity DWGs responsive.',
    keywords: ['autosave', 'recovery', 'crash', 'restore', 'indexeddb', 'storage', 'quota', 'performance', 'slow', 'lag', 'fps', 'heavy', 'large', 'rds', 'multi-window'],
    steps: [
      'Every open window has its own isolated autosave slot (safe for multiple tabs and Windows RDS multi-user servers).',
      'Small and medium drawings autosave rapidly to browser storage; large drawings (4,000+ top-level entities or 12,000+ block entities) automatically switch to asynchronous IndexedDB autosave so typing and panning never stall. Recovery copies are also written immediately when the window loses focus, is hidden, or when you request to close it.',
      'In the installed desktop app, closing the window with unsaved changes, an open Block Editor, or a running script asks whether to Save, Close without saving, or Stay (Esc stays). If nothing is unsaved, the window closes right away.',
      'If a window closes unexpectedly with unsaved changes, your next launch shows the unsaved drawings first on the start card: click Restore all, or Restore on one line. Nothing is deleted unless you choose Discard and confirm; the button in the Drawing Tabs bar shows the list again.',
      'Large drawings use a 2D spatial BVH index, style-batched Canvas2D rendering, frustum culling, and dual-layer canvas updates so hovering, snapping, panning, and zooming stay smooth.',
    ],
    tips: [
      'Remember to save finished work to disk with Ctrl+S — browser autosave is designed for crash recovery, not permanent archiving.',
    ],
    relatedCommands: ['SAVE', 'PURGE', 'OVERKILL', 'REGEN'],
  },
  {
    id: 'desktop-associations-faq',
    category: 'desktop-tips',
    categoryLabel: HELP_CATEGORY_LABELS['desktop-tips'],
    title: 'Windows Desktop App, Web Mode & Default File Associations',
    summary: 'Switch between dedicated App Mode and Browser Web Mode, install Start Menu shortcuts, and open .DWG/.DXF files by double-clicking in Explorer.',
    keywords: ['windows', 'desktop', 'app', 'web', 'shortcut', 'start menu', 'default app', 'association', 'associations', 'explorer', 'double click', 'microsoft store', 'store', 'open with', 'set default', 'ctrl+n', 'ctrl+w', 'port', 'offline', 'faq', 'troubleshooting'],
    steps: [
      'App Mode (Desk2D-App.cmd) opens a frameless dedicated window on local port 42741 where Ctrl+N, Ctrl+W, and Ctrl+S are handled directly by the CAD editor instead of your browser.',
      'Web Mode (Desk2D-Web.cmd) opens Desk2D as a standard browser tab on local port 42740 (use Alt+N for a new blank drawing tab).',
      'To open .dwg, .dxf, .f2d, and .dwt files directly from Windows Explorer, open Settings (⚙ Settings or OPTIONS) -> Windows Default App & File Associations, tick the file types and click Set as default. Each row shows which program opens that type today.',
      'Microsoft Store version: Windows only lets you choose default apps yourself. Click Open Windows Settings (it opens on Desk2D\'s Default apps page), click a file type such as .dxf, choose Desk2D, then Set default. The status in Desk2D updates when you come back.',
      'Microsoft Store version: updates install automatically through Microsoft Store. To update right away, open Microsoft Store -> Library -> Get updates.',
      'No Administrator rights are needed for the in-app "Set as default": it registers file types for your Windows user. The MSI installer additionally registers Desk2D for all users of the PC; Windows still asks each user to confirm the default in Settings.',
      'Desk2D updates automatically by default: new versions download in the background and install when you close Desk2D or start it with no drawing open — never over unsaved edits. Change it (Automatic, Ask me first, or Off) via Settings (OPTIONS) -> App Updates & Privacy, or check right away with the CHECKUPDATE (UPDATE) command. The window title shows the open drawing and your Desk2D version.',
      'Update checks can show a message for your version. Alt+M moves to it. Esc hides it until the next start. You can also hide it permanently on this device. The Microsoft Store edition receives no messages.',
      'When you close the last App Mode window, the local loopback backend automatically shuts down after 30 seconds of inactivity.',
    ],
    tips: [
      'If a file still opens in another program, Windows wants you to confirm the change: click Open Windows Settings, choose Desk2D for that file type, then Set default.',
      'Anonymous update statistics (OS, version, country, region and time zone — never drawings or IP address) are a separate, optional checkbox; automatic updates work without them.',
      'Installer version: to switch a file type back, untick it and click Apply changes: it goes back to the program it used before. If you picked Desk2D for it in Windows Settings, change it there instead (Default apps -> Set a default for a file type).',
    ],
    relatedCommands: ['OPTIONS', 'CHECKUPDATE', 'NEW', 'SAVE', 'DWGOUT'],
  },
  {
    id: 'dynamic-parametric-constraints',
    requiresFeatures: ['parametric_constraints'],
    category: 'drafting',
    categoryLabel: HELP_CATEGORY_LABELS.drafting,
    title: 'Dynamic Parametric Constraints While Drawing (CONSTR / F6)',
    summary: 'Infer geometric & dimensional constraints live as you sketch, drag grips with real-time solving, and click badges directly on canvas to edit or remove constraints.',
    keywords: ['constraint', 'constraints', 'parametric', 'infer', 'dynamic', 'dof', 'horizontal', 'vertical', 'perpendicular', 'parallel', 'tangent', 'coincident', 'concentric', 'equal', 'fix', 'f6'],
    steps: [
      'Toggle Live Constraints (CONSTR) on the Status Bar, the Parametric Ribbon tab, or press F6 (or type CONSTRAINTINFER).',
      'Draw with LINE, PLINE, RECTANG, CIRCLE, or ARC — live inference badges (H, V, ⊥, ∥, T, ●, ◎) preview and magnetically align geometry as you move the cursor.',
      'Hold Ctrl while drawing to temporarily suspend constraint inference for a single pick.',
      'Type an exact length, radius, diameter, or rectangle dimensions to auto-attach a driving dimension (Auto-Dim toggle). Auto Constrain is different: it adds the shape rules existing geometry already follows, without duplicates. Ends that almost meet, less than 5% of the shorter edge apart, are joined too.',
      'Click a constraint badge on canvas to select it and press Delete to remove just that one; click a dimension badge again to edit its value. Many rules on one spot fold into a "+N" badge.',
      'Parameters (Parametric tab) lists variables and every constraint with the object it sits on: edit a variable in the table and the drawing updates beside the panel; click a row to select that constraint on the canvas.',
      'A dimension value can be a number, a variable (width) or a formula (width/2 + 10). When a new rule conflicts, the message names the rule in the way and offers to remove it in one click.',
      'Delete Constr (DELCONSTRAINT) removes the constraints of the objects you pick; deleting all of them asks for confirmation first. DOF Check names the objects that can still move or have too many rules (red/blue on the canvas); its chips select them when you want to.',
    ],
    tips: [
      'Constrained geometry is color-coded by degrees of freedom: light blue = can still move, green = fully defined, red = over-defined/conflict (toggle with Badges).',
      'New dimensions and shape rules keep the first picked object in place, and the prompt says which one stays. Concentric never pulls an arc out of its outline: the free circle moves instead.',
      'Drag grips on constrained shapes to watch connected lines and arcs flex in real time.',
      'Dimensions made with Dim Constraint, DCHORIZ, DCVERT, DCDISTANCE or Auto-Dim only show on screen. To print and export them, click Show sketch dimensions as dimensions in Parameters & constraints or in Check Drawing Before Export: each one becomes a drawing dimension that still drives the shape, and one Ctrl+Z undoes it.',
    ],
    relatedCommands: ['CONSTRAINTINFER', 'GCHORIZONTAL', 'GCVERTICAL', 'GCPERPENDICULAR', 'DCDISTANCE', 'DIMCONSTRAINT', 'PARAMETERS', 'AUTOCONSTRAINT', 'DELCONSTRAINT', 'DOFCHECK'],
  },
  {
    id: 'sketch-dimensions',
    requiresFeatures: ['sketch_dimensions'],
    category: 'drafting',
    categoryLabel: HELP_CATEGORY_LABELS.drafting,
    title: 'Sketch Dimensions: Draw Roughly, Then Dimension (SKETCHDIM)',
    summary: 'Draw a rough outline, then click an edge, a circle, an arc or two lines, place the dimension and type the value: the dimension drives the geometry. Driven dimensions are shown in parentheses.',
    keywords: ['sketch', 'sketchdim', 'distance', 'parallel', 'points', 'driving', 'driven', 'dimension', 'inventor', 'parametric', 'length', 'radius', 'diameter', 'angle', 'reference'],
    steps: [
      'Turn on Show Preview / Experimental Features in Settings, open the Parametric tab and click Sketch Dim (or type SKETCHDIM).',
      'Draw the shape roughly first with LINE, PLINE, RECTANG, CIRCLE or ARC. The sizes do not need to be right.',
      'Choose Point distance for two endpoints, polyline vertices, points or centres. Choose Parallel distance for the perpendicular gap between two parallel straight edges. Click each in turn, then click to place the dimension.',
      'Driving dimensions show ƒx beside the value on the canvas. Ordinary dimensions have no marker. Reference dimensions show the value in parentheses.',
      'Length: click a line or a straight polyline edge. A dimension follows the cursor: click where the dimension line goes (OSNAP works). Aligned, Horizontal and Vertical on the command line switch what is measured.',
      'Radius or diameter: Click the centre or rim of a circle, an arc or a curved polyline segment. Click where the dimension goes. Radius and Diameter on the command line switch between R and Ø.',
      'Click a line, choose Angle, then click a second straight edge that is not parallel. Move into the desired angle and click to place it.',
      'Type the value in the box in the dimension and press Enter: the geometry changes at once. Both 12,5 and 12.5 work. Enter without a new value keeps the current value. Esc in the box goes back so you can click another object; Esc again ends the tool.',
      'If other dimensions or rules are in the way, the box names them in plain words and outlines them in red on the drawing. Change or delete that one first, or click Add as driven to keep the new dimension in parentheses.',
      'Double-click a dimension later to type a new value. Ctrl+Z undoes one dimension or one change at a time. Select a dimension and press Delete to remove it together with its rule.',
    ],
    tips: [
      'Select one line, circle or arc before you click Sketch Dim to go straight to placing its dimension. Select two parallel lines for their distance or two intersecting lines for their angle. Select one polyline to pick only its edges and arcs.',
      'A radius on a curved polyline segment keeps the segment\'s bend: the two end points move so the arc gets the new radius.',
      'DWG and DXF files get the solved geometry and the dimensions as ordinary dimensions. The driving rules are saved in .f2d.',
    ],
    relatedCommands: ['SKETCHDIM', 'DCDISTANCE', 'DCRADIUS', 'DCDIAMETER', 'DCANGLE', 'PARAMETERS', 'DOFCHECK', 'LINE', 'PLINE', 'CIRCLE'],
  },
  {
    id: '2d-sheet-nesting',
    category: 'files-plot',
    categoryLabel: HELP_CATEGORY_LABELS['files-plot'],
    title: '2D Sheet Nesting Studio (NEST)',
    summary: 'Pack closed 2D parts onto stock sheets with multi-file batch import, an Excel-style parts spreadsheet, grain/rotation controls, and per-sheet DXF export.',
    keywords: ['nest', 'nesting', 'sheet', 'layout', 'parts', 'batch', 'dxf', 'dwg', 'svg', 'grain', 'kerf', 'laser', 'plasma', 'plywood', 'spreadsheet', 'sheets only'],
    steps: [
      'Open Output -> 2D Nesting (or type NEST / NESTING in the Command Line).',
      'Use geometry from the current drawing or import multiple .dxf, .dwg, .svg, or .f2d part files in one batch directly inside Nesting Studio.',
      'Select the outer outline to include holes, engraving, bend lines and text according to the layer settings. An island inside a hole is a separate part.',
      'Sizes are measured along and across the grain. Without fixed grain, the drawing axes are used, as in the cut list.',
      'Edit quantities, allowed rotations, grain lock, priority, and sheet dimensions/margins in the Excel-style parts table. A part with a fixed grain (Properties › Cut list part, or Fixed grain direction in the Box Maker) lies with its grain parallel to the sheet’s grain: a 0° part turns 0° or 180°, a 90° part 90° or 270°. Choose Sheet grain along X (the default) or along Y; the window shows how many parts have a fixed grain. A part that cannot lie that way is left out with the reason, and your own rotation on a row still wins, with a visible warning. Plates that carry their own thickness, such as a 6 mm and a 3 mm box, are nested on separate sheets, and each part row shows its thickness.',
      'Run background true-shape nesting (internal bolt holes stay locked to their parent part), then Export Sheet DXF per sheet or click Apply to Drawing.',
      'NEST uses the original outlines, even when you select only cutter paths. Run KERFCOMP on the packed parts before GCODEOUT.',
      'After Apply to Drawing the originals stay where they are, so a file of the whole drawing would cut every part twice. For the laser choose Sheets only: the button after Apply, Export DXF/DWG/SVG (also typed as DXFOUT, DWGOUT and SVGOUT), DWG + DXF, Send as ZIP, Batch Export, WBLOCK, Plot and Publish PDF offer it. Sheets only is kept for this nest; Whole drawing applies to that one file only, and the question says what else it holds that must not be cut (dimensions, DEFPOINTS, Plot-off and helper layers). After Sheets only a notice names, by layer, what is not in the file; to keep lines that belong to a part, choose Keep as marking for their layer in 2D Nesting. Split Parts splits the parts on the sheets. Save and Save As still keep the whole drawing. Nesting the same parts again replaces the earlier nest when its sheets are untouched, with a message and Undo; when the earlier sheets were changed by hand or only some of their parts are in the new nest, the window asks first and offers Replace the earlier nest. Objects you drew yourself and nests of other parts always stay. Replace takes only the earlier copies of the parts you nest again; sheets that still hold other parts stay.',
      'Sheet export blocked. CAM paths can cut an edge twice or miss a cut. Recalculating does not unlock export. Before cutting older files, check each layer for missing or duplicate paths and markings. DXF and DWG files saved by Desk2D keep the sheet origins, materials and linked kerf paths when reopened. If objects changed in another program and Desk2D reports removed data, check the sheets and materials and rebuild toolpaths before cutting. Older files without this data need the original .f2d drawing.',
      'In a DXF or DWG without placement tags, identical parts with the same quantity text may already be laid out. Each counts once. For four selected parts marked ×6, keep 4 or choose “Use ×6 for each” to make 24.',
      'Check before cutting in the nesting window counts lines and arcs drawn twice (they would be cut twice) and removes them in one click (Remove duplicates). It shows each outline that does not close with the reason, and leaves a title block or drawing frame out of the nest (Nest it as a part brings it back). Export Sheet DXF writes one DXF per sheet, zeroed at 0,0, in one ZIP. A remnant sheet (its layer, block or a text inside it says REMNANT, OFFCUT, RESTPLADE …) comes in unticked and marked "remnant sheet": Nest on this remnant → nests the other parts on it, and Nest it as a part brings it back. Only whole words count, and nothing is guessed from the shape. A plate that an earlier nesting in the drawing used as its remnant sheet is marked the same way.',
      'Parts use nearby or inside text or the block name (ambiguous text keeps the part number, and you can rename any part inline) and stay in drawing order. Sheet DXF keeps each part\'s original layers and colors (such as CUT and HOLES) by default, puts the sheet edge on NEST_SHEET and labels on NEST_LABELS as separate options you can turn off, and keeps single-layer NESTED as an option. The Sheets only (DXF) shortcut after Apply uses the same 0,0 coordinates without overlapping sheets. Quantities, label visibility, sheet size, gap, Fill Sheet, and layer choices are remembered when you reopen for the same parts, and you are told if the parts changed.',
      'When parts lie on multiple material or thickness layers (such as STEEL_3MM and ALU_5MM), Nesting Studio shows a Material column and asks once whether to nest each material on its own sheet or all together (hole, bend, and engraving layers inside parts are not treated as separate materials). In separate-sheets mode, sheet tabs, Overview PDF, DXF files, Apply to Drawing, and Remnant nesting stay separated per material, exported filenames include the material name and never overwrite consecutive exports, text like "ST-01 x2", "2 x ST-01", "ST-03 ×3", or "2 stk." suggests part quantities (dimensions like 40x20 are ignored), round discs pick up text labels like other parts, and bend or engraving layer banners show the active choice, scale their counts with part quantities, and keep dashed linetypes in exported DXF files. A note such as “A-01, 5 pcs, bend 90°” suggests 5. If the quantity could belong to several parts, check the marked rows and enter the quantities.',
      'Nesting Studio fills the browser window with a narrow border and shows a Sheet Overview listing each sheet’s material, thickness, size, parts, utilization, and scrap, plus totals by material (sheet count, area, and parts) and any unplaced parts. Identical sheets are grouped into one row with their sheet numbers (such as "Sheet 1–4 (identical)"); every sheet keeps one number across all materials, the same in the tabs, drawing, PDF, CSV and DXF file names; click a row or use Arrow keys and Enter to inspect that sheet large. Export PDF includes this overview on page 1, Export CSV downloads the same overview formatted for Excel, and part labels shrink, fall back to a part number explained in the overview, or are omitted so they never overflow a part.',
    ],
    relatedCommands: ['NEST', 'DXFOUT', 'OVERKILL', 'JOIN', 'BOUNDARY'],
  },
  {
    id: 'sheet-unfold',
    requiresFeatures: ['sheet_unfold'],
    category: 'files-plot',
    categoryLabel: HELP_CATEGORY_LABELS['files-plot'],
    title: "Unfold sheet (UNFOLD)",
    summary: "Flat pattern with bend lines",
    keywords: ["Unfold sheet","Bend allowance","Bend deduction from outside dimensions","K = 0.44 is a starting point. Check it with a test bend on your machine and material.","Bend labels","K","BA","BD"],
    steps: ["On Output, choose Unfold sheet. Select a profile or enter the lengths to the virtual sharp corners. Angles are changes in direction.","Enter thickness, inside radius and width. For each bend choose K, BA or BD. Click to place. R rotates the part and Esc ends placement."],
    tips: ["Flat length","Nesting carries BEND with CUT. Laser file omits BEND. Keep the source profile out of the cutting file by exporting only the nested sheets."],
    relatedCommands: ['UNFOLD', 'PLINE', 'NEST', 'LASERFILE'],
  },
  {
    id: 'nesting-remnant',
    requiresFeatures: ['nesting_remnant'],
    category: 'files-plot',
    categoryLabel: HELP_CATEGORY_LABELS['files-plot'],
    title: 'Nest on a Remnant (NESTREMNANT)',
    summary: 'Use a leftover plate as the sheet: pick any closed outline on the canvas (a skewed offcut, an L-shaped rest or a plate with holes) and nest parts inside it with edge margin, gap, kerf and rotation.',
    keywords: ['remnant', 'offcut', 'leftover', 'scrap', 'rest', 'plate', 'irregular sheet', 'nest', 'nesting', 'laser', 'plasma', 'cnc', 'margin', 'kerf'],
    steps: [
      'Click Output -> Nest on Remnant (or type NESTREMNANT). In 2D Nesting, a remnant drawn among the parts also offers Nest on this remnant ->.',
      'Click the outline of the remnant on the canvas, or click inside it. With objects already selected, the largest selected closed outline is the remnant and the other selected objects are the parts.',
      'The Nesting Studio opens with Nest on: Remnant. Closed contours inside the remnant (holes, earlier cut-outs) are kept free. Set quantities, Gap, Margin and Kerf as usual.',
      'Check the preview and the Remnant used figure, then click Apply to Drawing: the parts are placed on the remnant itself in one Undo step.',
    ],
    tips: [
      'Margin is measured square to every edge of the remnant and every cut-out, so slanted and curved edges get the same clearance as straight ones.',
      'An open outline is explained in the Studio; when only the closing segment is missing, Close Outline fixes it in one click. Use Pick Objects on Canvas -> to choose another remnant without losing your settings.',
      'Parts that do not fit stay listed as unplaced with the reason. The remnant is never extended with extra sheets.',
    ],
    relatedCommands: ['NESTREMNANT', 'NEST', 'JOIN', 'BOUNDARY'],
  },
  {
    id: 'engrave-file-name',
    category: 'files-plot',
    categoryLabel: HELP_CATEGORY_LABELS['files-plot'],
    title: 'Engrave File Name into DXF Parts (ENGRAVETEXT)',
    summary: 'Put the file name, part of it, or free text inside each part as single-line engraving text on its own layer and pen colour — for the open drawing or a batch of 100+ DXF files, reviewed file by file before anything is saved.',
    keywords: ['engrave', 'engraving', 'file name', 'filename', 'label', 'part number', 'laser', 'batch', 'dxf', 'pen', 'layer', 'stroke font', 'single line', 'marking'],
    steps: [
      'Open Output -> Engrave Name (or type ENGRAVETEXT / ENGRAVE). Select a part first to limit the text to that part; otherwise the largest closed contour of the open drawing is used.',
      'For several signs in the open drawing, choose One text per part. Type a name in each numbered row or paste one column into a row. The list runs left to right, then top to bottom. Click a part in the preview to edit its name. The arrows change which part gets each line. A missing or extra line blocks the operation.',
      'Largest fit finds a common height for the list. Enter a different height to see which parts cannot take it. Apply to Drawing adds all names in one Undo step. The drawing tab remembers the height, placement, font and output choice.',
      'Under Rules & Output pick the engraving layer, pen number (colour), single-line font, Placement rule (Auto or any corner/edge such as Bottom-Left), text height, minimum height, sub-line %, margin and rotation. Save it as a preset for the next time.',
      'Use Filename rules (+ Trim left, + Trim right, + Replace) to extract part of each file name — e.g. 1_1234-rev3_dex2.dxf → 1234-rev3 by trimming left at the 1st "_" from left and right at the 1st "_" from right. Use "Add to all files" to append, prepend or stack batch-wide text (e.g. "charge 41235") after or below the text, or customise the template with tokens like {base|after:_|beforeLast:_}, {part:_:1}, {re:\\d+}, {n:3}.',
      'Click + Add Files or + Add Folder (or drop files) to add a batch. Each row shows the file name, the text that will be engraved (edit it in place), the sub line, height, fit and warnings.',
      'Browse with the arrow keys or Prev/Next and compare Before / After. Click anywhere on the preview (or drag in After) to place the engraving for that file; Rotate 90°, Auto place, exact X / Y and per-file height (H) are under the preview.',
      'For the open drawing click Apply to Drawing (updates in place, one Undo step) or Place on Canvas to click the position yourself with ghost preview and object snaps (a red box is not placed; R rotates, Esc cancels and brings the batch back). Apply to Drawing also works on any uploaded batch file to add the engraved part to the open drawing in one Undo step. When you add batch files, the open drawing row is unticked for Save automatically. Click Save to export the ticked batch files: nothing is written before that, originals are never overwritten without asking, and a report (CSV/JSON) is included.',
    ],
    tips: [
      'Text that does not fit at the minimum height, or that has no closed contour, is marked "To check" and is not saved until you move it or change the settings. Any ticked rows that cannot be saved are listed with their reason both before Save (with a Show first jump button) and after Save.',
      'Choose "Exploded lines" when the laser/CAM software does not read TEXT entities. TEXT uses the matching SHX single-line font (simplex.shx, romans.shx …).',
      'Replace old engraving removes text and identified Desk2D engraving strokes in the part. Untagged lines and polylines are kept, including strokes from older exports.',
      'The engraving layer is kept separate from the cutting layer, so the machine can map it to a marking pen. If a drawing already has its cut contour on that layer, the row is blocked until you pick another layer. A frame on a layer named for engraving (ENGRAVE, ETCH …) is a mark, not a cut, and does not block the row. The engraving takes the colour of an existing layer unless you type a pen number. The H field shows the height the text really gets, and the row says whether Save writes text or lines.',
      'The built-in single-line fonts are capitals only, so the text is shown and written in capitals. Characters the font cannot draw block the row until the text is edited.',
    ],
    relatedCommands: ['ENGRAVETEXT', 'NEST', 'DXFOUT', 'JOIN'],
    requiresFeatures: ['dxf_engrave_filename'],
  },
  {
    id: 'ai-to-laser-studio',
    requiresFeatures: ['ai_laser_studio'],
    category: 'files-plot',
    categoryLabel: HELP_CATEGORY_LABELS['files-plot'],
    title: 'Laser Studio — DXF, Illustrator (.ai), SVG and PDF Files to Laser-Ready Files (AILASER)',
    summary: 'Prepare .ai, SVG, PDF or CAD drawings for laser cutting. Cleanup can remove duplicate paths, close gaps and simplify curves within the selected tolerance. Compare Before and After before applying or exporting.',
    keywords: ['ai', 'illustrator', 'ai → laser', 'ailaser', 'laser', 'cut', 'score', 'engrave', 'stencil', 'bridge', 'tab', 'island', 'overlap', 'union', 'gap', 'arc', 'r12', 'svg', 'lightburn', 'batch', 'changes', 'difference', 'diff', 'compare', 'laser studio', 'illustrator → laser', 'dxf', 'otwory', 'agujeros'],
    steps: [
      'Open Tools → Laser Studio (or type AILASER / AILASERSTUDIO). With a drawing open or objects selected it loads immediately; on an empty drawing click + Add files or drop one or more .dxf/.ai/.svg/.pdf files.',
      'Compare Before and After side by side or with the swipe slider. Show changes (on by default) keeps everything that stayed the same in After in its CUT/SCORE/ENGRAVE colour (red, blue, green) and draws what changed on top — removed double cuts (dashed, ✕), closed gaps and joined segments (○), paths moved to SCORE/ENGRAVE (◇), repaired or merged contours (□), added bridge tabs (■) and spots that still need attention (▲) — each with its own colour, line style and symbol. Smoothed paths (curves refitted as arcs, dotted) are a category too. Click a legend chip to hide or show a category; turn Show changes off to hide the highlights. In Before, the legend also explains the problem marks found in the original: floating islands (dashed purple), open ends (red dots) and crossings (orange rings).',
      'Click any line in the change summary (for example "Removed 1 duplicate…") to zoom Before and After to exactly where it happened; click it again to jump to the next spot (1/3, 2/3 …). Press Esc or Fit full to clear the highlighted spot and zoom out.',
      'Inspect the scoreboard (Open cuts, Crossings, Islands, Fitted arcs, Nodes, Size in mm) and override any Illustrator layer role directly (Auto / CUT / SCORE / ENGRAVE / Ignore).',
      'Choose a preset (Auto Cut + Score, Cut Only, or Preserve Exact Curves), adjust bridge width, gap tolerance, curve tolerance (default 0.03 mm), or optional target width in mm.',
      'Click Apply to Drawing to replace the active canvas with clean CUT/SCORE/ENGRAVE layers in one Undo step (Ctrl+Z), or click Save to export laser-ready DXF R12, DXF R2000, or 1:1 mm SVG (single file or batch ZIP + CSV/JSON report).',
    ],
    tips: [
      'Open paths inside a closed outline can go to SCORE for marking instead of cutting.',
      'Laser-Heal can remove dust strokes and micro-holes below the limits you set and replace thin straight slits with a SCORE line. If only dust remains to remove, Apply deletes it from the drawing or selection. Ctrl+Z restores it. Empty results cannot be saved.',
      'Floating inner islands (depth ≥ 2 inside a cutout hole) are automatically anchored with crisp opposing stencil bridges (tabs) so nothing falls out during cutting. Islands that cannot reach the edge of the hole get a bridge to a neighbouring island that is already held (Hold inner islands via neighbours, on by default).',
      'Smooth tangent arc fitting replaces heavy splines and dense micro-segments with true circular arcs (<= 0.03 mm chord error), ensuring fast, scorch-free G02/G03 laser cutting in both DXF R12 and SVG.',
      'Smoothed paths (curves refitted as arcs) usually touch almost every path, so that category starts hidden in Show changes — unless smoothing is the only change to the geometry of that file. Click its chip to see which curves were refitted.',
      'The badge shows ✓ Laser-ready only when nothing needs checking (import or cleanup warnings); otherwise it reads ⚠ Laser-ready — check warnings, matching the Check status in the file list.',
      'Kerf toolpaths made in CNC / CAM are cut instead of their outline, never both, and the kerf set here is not added to them again; the details say which kerf is used. If an outline changed after its toolpath was made, the file is not made until you click Make the toolpaths again.',
      'Layer names are read in all 13 app languages. A layer named for holes (HOLES, HULLER, OTWORY, AGUJEROS …) is always cut, even when it is drawn green or blue. A layer whose name says nothing (KONTROLA_QC) gets a yellow warning with Cut, Engrave and Leave out: the badge shows ⚠ and the file is neither saved nor applied until you choose, and the choice holds for every file in the list, Save and Apply to Drawing. Default names in .ai, SVG and PDF artwork (Layer 1) follow their colour as before.',
    ],
    relatedCommands: ['AILASER', 'AIIMPORT', 'LASERCLEAN', 'NEST', 'DXFOUT', 'SVGOUT'],
  },
  {
    id: 'academy-mode',
    requiresFeatures: ['academy_mode'],
    category: 'getting-started',
    categoryLabel: HELP_CATEGORY_LABELS['getting-started'],
    title: 'Academy Mode — the short video for the command you start (ACADEMY)',
    summary: 'Academy shows short videos for commands such as LINE beside the drawing. You can practise offline without playing a video.',
    keywords: ['academy', 'academy mode', 'learning', 'learning mode', 'learn', 'video', 'film', 'tutorial', 'guide', 'lær', 'læring', 'undervisning', 'kursus'],
    steps: [
      'Turn Academy on or off in View → Academy or Settings. Try LINE on a blank sheet. Click two points and press Enter to finish.',
      'Start a command as usual, from a Ribbon button or by typing it (for example L for LINE). The command runs normally; a slim column beside the drawing (never on top of it) shows the poster and title of its short guide video.',
      'Click the poster to watch the video. It opens on YouTube in a separate browser window; if your browser does not allow that, it opens in a new tab as before. Nothing is loaded from YouTube before you click.',
      'Choose how the column shows at the bottom of it. Pop out by itself (standard): it waits as a slim strip at the edge, opens by itself when you start a command with a video, and folds again for a command without one. It never opens under the mouse pointer or while you hold a mouse button; it waits until you move away. Always: it stays open. Manually: it stays a strip until you click it.',
      'Drag the left edge of the open column to make it wider or narrower, or use − and + at the bottom. With the keyboard, Tab to the edge and use ← and →. The drawing stays where it is, and the width is remembered.',
      'Click › to fold the column to the slim strip; click the strip to unfold it. Esc first cancels a running command or clears the selection; the next Esc in the drawing folds the open column (in Always it stays open). ✕, or Esc inside the column, closes it and turns Academy Mode off, so View → Academy no longer looks pressed; click View → Academy to open it again.',
      'Commands without a short guide of their own show a neutral note instead of a video. Turn Academy Mode off again with View → Academy or in Settings.',
    ],
    tips: [
      'The panel never takes the keyboard: Esc in the drawing cancels the running command first, and objects you selected first stay selected.',
      'The videos are the same as in F1 Help under Videos, so a search there finds every command video too. Laser Clean and Nest on Remnant are in Output. When saving a laser DXF, choose whether to include dimensions.',
    ],
    relatedCommands: ['ACADEMY', 'HELP', 'OPTIONS'],
  },
  {
    id: 'quick-band',
    requiresFeatures: ['quick_band'],
    category: 'getting-started',
    categoryLabel: HELP_CATEGORY_LABELS['getting-started'],
    title: 'Quick Bar — your recent and most used commands one click away (QUICKBAR)',
    summary: 'A Preview row of icon buttons right below the Ribbon in three groups: Recently used, Most used and Suggested next. Each button has the same icon as in the Ribbon; point at it to see its name.',
    keywords: ['quick bar', 'quickbar', 'recent', 'recently used', 'most used', 'favourites', 'suggestions', 'next', 'hurtigbånd', 'senest brugte', 'mest brugte', 'forslag'],
    steps: [
      'Turn on Settings → Show Preview / Experimental Features and click Save: the Quick Bar appears right below the Ribbon. Click View → Quick Bar, or type QUICKBAR, to hide it and show it again. Your choice is remembered.',
      'Recently used shows the commands you started last, newest first. On a narrow screen it shows fewer buttons rather than smaller ones. A command that already stands in Most used or Suggested next is not shown here a second time.',
      'Most used starts with the commands most people use and changes to your own once you have used a command five times. It is worked out when the bar appears, so the buttons never change places while you work.',
      'Suggested next, in its own framed group, shows four commands that often come next: after a line for example Offset, Trim, Dim and Fillet. When you have done the same thing three times after a command, your own habit comes first. With objects selected it shows the same commands as the right-click menu. A command already in Most used is marked there with a dashed frame instead of being shown twice.',
      'Point at a button, or move to it with Tab and the arrow keys, to see its name, how to type it and why it is suggested. Click it to start the command, as in the Ribbon.',
      'The ⋯ button at the right end turns Suggested next off or on and clears the history; the arrow beside it hides the bar. When it is hidden it takes no space.',
    ],
    tips: [
      'The buttons stay still while the pointer is over the bar or a button has focus; they change shortly after you move away.',
      'The history holds only command names and counts and stays on this computer. It is never sent and is not part of the usage statistics. Settings → Clear history empties it at once.',
    ],
    relatedCommands: ['QUICKBAR', 'OPTIONS', 'HELP'],
  },
  {
    id: 'laser-heal',
    requiresFeatures: ['laser_heal'],
    category: 'files-plot',
    categoryLabel: HELP_CATEGORY_LABELS['files-plot'],
    title: 'Laser-Heal — Kerf-Based Action Plan in Laser Studio (LASERHEAL)',
    summary: 'Preview feature: a plan in Laser Studio, based on your laser cut width (kerf), that finds tiny loose bits, small gaps, holes too small to cut, lines drawn twice, very sharp tips, curves with too many points, thin slits and loose inner parts. Each rule shows what it found, the recommended value and your value, and the result goes into your drawing in one Undo step.',
    keywords: ['laserheal', 'heal', 'laser-heal', 'kerf', 'dust', 'micro-hole', 'notch', 'slit', 'plan', 'laser', 'ailaser', 'gap', 'bridge', 'corner'],
    steps: [
      'Laser-Heal is a Preview feature: turn on Settings → Show Preview / Experimental Features. Then open Output → Laser-Heal (under Export DXF) or Tools → Laser Studio, or type LASERHEAL. The action plan appears in Laser Studio under the file list.',
      'With no files yet, the studio shows three short steps. If your open drawing has something to clean, it offers Clean the open drawing. Otherwise add your file with + Add Files… (.ai, .svg, .pdf, .dxf, .dwg) or drop it on the list.',
      'Read the plan under the file list. Set the kerf (laser cut width, typically 0.1–0.3 mm): every rule gets a recommended value from it. Each rule shows how many spots it found, the recommendation and Your value — untick a rule to skip it or type your own value. Nothing in the drawing changes yet. Ctrl+Z in the studio undoes your last plan change, one step at a time, and never touches the drawing.',
      'The preset also sets the matching ticks in the plan; gap, curve and bridge values are edited in the plan. When a plan rule also sets a field under Rules & Output, both places say so. Your settings are kept for next time on this computer; Default settings brings back the starting values.',
      'Click Apply plan to drawing to put the result in your drawing as CUT/SCORE/ENGRAVE layers in one Undo step (Ctrl+Z) — the view zooms to the result. A file you added is placed beside the existing drawing. The studio steps aside so you can check the result: Back to… brings the studio back, Close the studio ends. Or click Save to write new laser files — DXF R12, DXF R2000 or 1:1 mm SVG (one file, or a ZIP + CSV/JSON report for several) — without changing your drawing.',
    ],
    tips: [
      'The rules: remove tiny loose bits, close small gaps, remove holes too small to cut, remove lines drawn twice or on top of others, round off very sharp tips (under 20°) and tiny notches on straight-edged outlines, smooth curves with too many points, turn thin straight slits into one SCORE line, and hold loose inner parts with small bridges. Click a Found number to zoom to its spots. What do the numbers mean? explains every number in the overview.',
      'CUT/CUT counts crossings between cut outlines. ENGRAVE/CUT warns if engraving may be lost in a cutout. Check the drawing before cutting. Saving does not move the engraving.',
      'Yellow marks show both closed gaps and joins. For example, two gaps and one join make three marks.',
    ],
    relatedCommands: ['LASERHEAL', 'AILASER', 'AIIMPORT', 'LASERCLEAN'],
  },
  {
    id: 'dxf-laser-cleanup',
    requiresFeatures: ['dxf_laser_cleanup'],
    category: 'files-plot',
    categoryLabel: HELP_CATEGORY_LABELS['files-plot'],
    title: 'DXF Laser Cleanup — one drawing or a batch (LASERCLEAN)',
    summary: 'Remove title block, texts, dimensions, bend lines, countersink and thread symbols, centre lines and hatches so only cut geometry is left — for the open drawing or 100+ DXF/DWG files with a list, notes and before/after review before you save.',
    keywords: ['laser', 'laserclean', 'dxfclean', 'clean', 'cleanup', 'rens', 'batch', 'cut', 'cutting', 'title block', 'tegningshoved', 'dimension', 'bend', 'bukkelinje', 'countersink', 'undersænkning', 'thread', 'gevind', 'sheet metal', 'r12'],
    steps: [
      'Open Output -> Laser Clean (or type LASERCLEAN / DXFCLEAN). With objects selected only the selection is cleaned; with nothing selected the whole open drawing is listed. After 2D Nesting the open drawing is cleaned Sheets only (the packed parts with their engraving), without the originals, sheet frames and remnant; choose Whole drawing to clean everything.',
      'Click + Add Files… or + Add Folder… (or drop files/folders on the window) to clean many DXF/DWG files at once — nothing is written yet.',
      'Browse the list with ↑/↓ (or Prev/Next) and compare Before/After side by side or with the slider; removed objects are shown dashed in colour per category, red dots mark open contours.',
      'Type a note in the Note column, untick Save for files you want to skip, and use Exceptions to switch a rule off or on for one file only.',
      'Under Rules & Output choose a profile, switch rules on/off, set Keep layers / Also remove layers / colours, contour joining and output (DXF R12 or R2000, one layer and colour); save your own profile.',
      'Save one DXF directly with the _laser suffix. Multiple files or a CSV/JSON report use ZIP. Switch from Selection to Whole drawing above the list. After Apply to Drawing, save a laser DXF without unused blocks and layers from the result bar.',
      'If a file has the wrong unit declaration and its coordinates already represent millimetres, choose Correct source units to mm in Exceptions for that file.',
      'Click Apply to Drawing on the open drawing to remove the cleaned objects in one Undo step (Ctrl+Z), or on an uploaded batch file to add its cleaned geometry to the open drawing in one Undo step. Any ticked files that cannot be saved are listed with their reason both before and after Save.',
    ],
    tips: [
      'Rules marked ◆ use geometry heuristics (frame detection, countersink, thread ¾-arc, bend lines, centre marks) — check the after-preview and use Exceptions if one is wrong.',
      'Unsure cases mark the file “Check”: countersink rings or thread arcs without a CSK/M8 callout at that hole, a single line across a hole, closed shapes in a dashed/centre linetype or on a frozen layer. The Conservative profile switches all geometry guessing off and only uses layer/block names, object types and linetypes.',
      'Kept cut geometry is never moved or scaled; loose segments are only joined when their end points are closer than the join tolerance (default 0.001 mm).',
      'A line or arc that lies partly on top of another cut is cut back, so each edge is cut once; the shape of the part does not change. Loose stubs with a free end no longer than the join tolerance (at most 1 mm) are removed; small holes and closed contours always stay. Notes layers in all 13 languages (NOTES, NOTITIES, NOTIZEN …) are left out.',
      'If a file ends with “No cut geometry left”, add its part layer to Keep layers or switch the matching rule off for that file.',
      'One drawing with many parts? Split it first with Split Parts (SPLITPARTS) and save the parts as DXF files, then drop those files into Laser Clean.',
      'To keep bend lines as markings, clear Bend lines under Remove or add the bend layer to Keep layers. They are never cut: they stay on their own layer (BEND, or the layer’s own name) in After, after Apply to Drawing and in the saved DXF, so the cutting program can skip that layer. If an object on a bend layer is not a straight line, Laser Clean asks whether it is a bend line or a cut before you save.',
      'Above the file list Laser Clean shows which layers are cut, engraved and left out, for all files at once. It reads layer names in all 13 app languages, also without accents. A cut layer with a name it does not know is marked ⚠: choose Cut, Engrave or Leave out with one click. The saved file puts all cut layers on one cut layer; Apply to Drawing keeps their names. Files with such a layer are listed under To check, and searching for the layer name finds them.',
    ],
    relatedCommands: ['LASERCLEAN', 'SPLITPARTS', 'NEST', 'DXFOUT', 'OVERKILL', 'JOIN'],
  },
  {
    id: 'finger-joint-box',
    requiresFeatures: ['laser_box_maker'],
    category: 'files-plot',
    categoryLabel: HELP_CATEGORY_LABELS['files-plot'],
    title: 'Finger-Joint Box for Laser & CNC (FINGERBOX)',
    summary: 'Make the 5 or 6 plates of a finger-joint box from its inside or outside size, material thickness, kerf and finger width. The plates are closed, kerf-compensated outlines, laid out without overlap and ready for NEST and DXF export.',
    keywords: ['box', 'box maker', 'finger joint', 'finger', 'fingerbox', 'boxgen', 'laserbox', 'laser', 'cnc', 'kerf', 'plywood', 'mdf', 'tab', 'slot', 'joint', 'lid'],
    steps: [
      'Open Output -> Box Maker (or type BOX / FINGERBOX / BOXGEN).',
      'Choose whether the size is the inside size (the space in the box) or the outside size, and enter width (X), depth (Y) and height (Z).',
      'Enter the material thickness, the kerf (the width your laser beam or bit removes, e.g. 0.15 mm for a CO2 laser in 3 mm plywood) and the finger width. Each edge gets an odd number of equal fingers close to that width; the summary shows the actual widths. For wood or veneer, tick Fixed grain direction (wood): every plate then gets grain 0°, and NEST lays it along the sheet’s grain. It is off by default and remembered; leave it off for MDF, acrylic and card, so the plates may turn freely and use less sheet.',
      'Tick With lid for a closed box with 6 plates, or untick it for an open box with 5 plates. The preview updates as you type; a value that does not work is marked red with a message that says what to change.',
      'Click Place on Canvas →, move the mouse and click to place the plates (OSNAP works, or type x,y). Press R (or Rotate 90°) to turn the next copy 90°. Placement stays on: click again for another box, then press Enter, Esc or Done to finish. Esc before the first click returns to the dialog with your values. Each copy is one Undo step (Ctrl+Z).',
      'The plates of the last copy stay selected: open NEST to nest them on your sheet, or export DXF/SVG for the laser. The plates keep the names from the dialog, their thickness and the kerf in CUTLIST and NEST. The cut list shows the finished size and the cut size (finished size + kerf) in separate columns, and KERFCOMP and CNC / CAM Studio cut the plates as drawn, without adding the kerf again.',
    ],
    tips: [
      'The outlines already include the kerf: tabs are drawn one kerf wider and slots one kerf narrower, so both are exactly the finger width after cutting. Set the kerf offset in your laser software to 0.',
      'Measure the kerf with a test cut: cut a 20 mm square, measure it and use 20 minus the measured size. A joint that is too loose needs a larger kerf, a joint that is too tight a smaller one.',
      'For a CNC router, add corner reliefs with Dog-bones (DOGBONE) so the square slot corners fit.',
      'The plates are closed polylines on the current layer. Use NEST for the plates or save a laser DXF. Choose whether to include dimensions. Cut List requires Preview.',
    ],
    relatedCommands: ['FINGERBOX', 'NEST', 'DOGBONE', 'DXFOUT', 'SVGOUT'],
  },
  {
    id: 'cnc-cam-workflow',
    category: 'files-plot',
    categoryLabel: HELP_CATEGORY_LABELS['files-plot'],
    requiresFeatures: ['cam_nesting'],
    title: 'CNC / Laser Workflow: Clean → Dog-bones → Kerf → G-code (Preview)',
    summary: 'Prepare closed part outlines for a router, laser or plasma cutter in four steps, then simulate the toolpath and export G-code. Every step works on the selection, or on the whole drawing when nothing is selected.',
    keywords: ['cnc', 'cam', 'router', 'laser', 'plasma', 'gcode', 'g-code', 'kerf', 'dogbone', 'dog-bone', 'tbone', 'geometry doctor', 'cut list', 'cutlist', 'grbl', 'toolpath', 'plywood'],
    steps: [
      'Open the Output tab -> CNC, Laser & Nesting group. The buttons follow the workflow: Geometry Doctor, Dog-bones, Kerf Offset, CNC / CAM (G-code) and Cut List.',
      '1. Geometry Doctor (GEOMDOCTOR) — use it first, especially on DXF files from other programs: joins loose lines into closed outlines, closes tiny gaps, removes duplicate and zero-length lines and repeated corner points. Rectangles and polygons stay sharp. Review the repaired outlines and the red dashed objects marked for removal, then choose Apply or Cancel. Ctrl+Z undoes it.',
      '2. Dog-bones (DOGBONE) — router only, before the kerf step: select closed outlines, then type your bit diameter (e.g. 4, 6, or 1/4"). Your bit diameter is remembered across Dog-bones, Kerf Offset, and CNC / CAM Studio. Auto corners (default) gives holes and pockets a relief in every corner and part outlines only in their inside corners — outside corners are never cut. Skip this step for laser or plasma. Loose lines and arcs join as in KERFCOMP (0.05 mm). Reliefs are part of the outline. Ctrl+Z restores the original outline or loose pieces. Dimensions follow the outline. Edges in different groups stay separate. Check any constraints listed before continuing. Below 90°, choose dog-bone instead of T-bone.',
      '3. Kerf Offset (KERFCOMP) — before G-code: the cutter removes a strip of material (the kerf): a laser about 0.15 mm, plasma about 1.2 mm, a router its full bit diameter (mm or inches). Toolpaths are written to layer CAM_KERF (outer outlines +½ kerf, holes −½ kerf); your outlines stay unchanged and running it again replaces the old paths in one Undo step while keeping your selection. In the studio the router kerf follows the selected bit.',
      '4. CNC / CAM (GCODEOUT) — last: choose what to cut (selected parts or all parts), a library bit or Custom diameter (mm or in), machine, sheet thickness, cut depth, depth per pass, feed F, spindle S and holding tabs. The studio states where X0 Y0 and Z0 (top surface of the material) lie, compares cut depth with sheet thickness (with a one-click through-cut button), shows the cut direction (climb or conventional), warns clearly with a one-click fix if any cutout would be left out (such as dog-bone corners made for a smaller bit), and asks you to confirm the bit and cut depth before saving. Confirm again after changes or reopening the studio. Reapply step 3 if the bit no longer matches the toolpaths. Simulate Toolpath shows the path (scroll to zoom, drag to pan) and the estimated machine time; Export G-code (.nc) writes curves as G2/G3 arcs, includes a controller-specific spindle spin-up dwell (G4) when spindle RPM > 0, and uses the kerf toolpaths automatically. For a laser or plasma, export DXF/SVG after step 3 instead.',
      'Cut List (CUTLIST) — when planning material: choose material and thickness, then click where to place the table. Holes inside a panel are counted for that panel, and open outlines get a one-click Geometry Doctor fix. Name parts and set quantity and grain direction in the Properties panel (Cut list part). Panels from the Box Maker keep their own names and thickness, and the material stays open unless you type one. Type CSV (or click Save CSV) to save the cut list as a CSV file that opens right in Excel in your language; Properties › Export Table CSV saves a placed cut-list table the same way. With plates of different thicknesses (a 6 mm and a 3 mm box), the cut list names every thickness, and a material you type goes to the plates of the thickness you type, e.g. "Birch 6". The file uses semicolons and decimal commas when the app language or the language of your PC uses a decimal comma, otherwise commas and decimal points; the message after saving names the format and has one click to save the other one. If a panel needs a stock choice, select or enter both material and thickness to save CSV directly. Check each row before cutting.',
    ],
    tips: [
      'Choose a corner, the center or drawing zero. Check XY travel and the numbered paths. Green marks show tabs. For large through cutouts, choose two tabs or explicitly allow loose pieces. Enter the sheet thickness so tab height is measured from the underside, even when cutting deeper.',
      'Always dry-run new G-code above the sheet (Z raised) before the first real cut, and check zero point, feed and spindle speed for your material. With Box Maker plates, match the cutter to their kerf. Step 3 offsets only the other parts.',
      'G-code is written in mm (G21) for metric drawings and in inches (G20) for inch drawings, with a controller-safe header comment at the top listing the tool, diameter, cut depth, pass count and unit. Without controller radius compensation, closed contours always cut in fixed climb-milling direction (clockwise outer profiles, counter-clockwise inner holes; conventional when right-side compensation is selected) without changing the drawing.',
      'Order matters: clean → dog-bones → kerf → G-code. Dog-bones added after the kerf step make the kerf toolpaths out of date (Studio blocks export until you apply the kerf again); G-code before the kerf cuts parts half a kerf too small.',
      'After 2D Nesting each sheet gets its own file with X0 Y0 at the lower-left corner of the sheet; several files come in one ZIP. The export warns about open path ends and paths the bit would cut twice.',
      'DXF and SVG cut files and the sheet files after 2D Nesting follow the same rule as the G-code: if an outline or the cutter changed after the kerf step, even by 0.01 mm, the file is not saved, and the message offers one click to make the toolpaths again.',
      'Text on a marking or engraving layer is not cut: CNC / CAM cuts lines only. When you select such text, the studio and the export message say so. Turn it into lines with TXTEXP, or write it as engraving text (ENGRAVETEXT).',
    ],
    relatedCommands: ['GEOMDOCTOR', 'DOGBONE', 'KERFCOMP', 'GCODEOUT', 'CUTLIST', 'NEST'],
  },
  {
    id: 'v5-studio-production-tools',
    coreTitle: 'Image Tracing, 1:1 Tiled Print, PDF Underlays & ISO Parts',
    coreSummary: 'Trace attached blueprints, print 1:1 multi-sheet posters with crop marks, import survey points, attach live PDF underlays, and insert ISO/DIN standard parts.',
    category: 'files-plot',
    categoryLabel: HELP_CATEGORY_LABELS['files-plot'],
    title: 'Image Tracing, 1:1 Tiled Print, PowerTrim, Sheet Sets, ISO Parts & Extended CAM',
    summary: 'Trace attached blueprints, print 1:1 multi-sheet posters with crop marks, PowerTrim by dragging, import CSV/XLSX tables & points, attach live PDF underlays, import .ctb/.stb plot styles, project 2D views, insert ISO/DIN standard parts, and simulate CNC G-code.',
    keywords: ['imagetrace', 'tracebitmap', 'tiled', 'poster', 'powertrim', 'importpoints', 'csv', 'ocg', 'pdf/a', 'language', 'danish', 'pdfattach', 'pdfclip', 'ctb', 'stb', 'sheetset', 'isoproject', 'datalink', 'xlsx', 'excel', 'mtext', 'stdpart', 'steel', 'hea', 'heb', 'ipe', 'upn', 'rhs', 'shs', 'chs', 'gear', 'iso', 'din', 'cam', 'g41', 'g81', 'g83', 'simulator'],
    steps: [
      'IMAGETRACE (TRACEBITMAP) converts attached IMAGEATTACH raster blueprints into closed vector polylines with live threshold and arc-fitting controls.',
      'TILEDPLOT (or the 1:1 Tiled Print checkbox in PLOT) splits full-scale drawings across multiple A4/A3/Letter sheets with overlap margins and corner registration marks; enable PDF OCG Layers or Archival XMP + sRGB ICC Profile in the same dialog.',
      'During TRIM, hold the left mouse button and drag across unwanted segments for PowerTrim freehand trimming (hold Shift to extend instead).',
      'IMPORTPOINTS loads CSV/TXT survey coordinates as POINT, PLINE, or labeled points.',
      'DATALINK links .csv, .tsv, or Excel .xlsx sheets to a CAD table. Choose the text height before placing it. When the browser supports direct file access, reopen Data Link and choose Read Changes from Linked File during the same session.',
      'PDFATTACH inserts a live multi-page PDF underlay with OSNAP snapping. PDF Clip (PDFCLIP, Insert tab) clips it to a rectangle: click the underlay, then pick 2 corners. Next Page and Prev Page change the page as often as needed before you clip, and Enter finishes. Remove Clip removes the clip. If the underlay is on a locked layer, Unlock Layer unlocks it. The message after attaching has a Calibrate Scale button: pick two points whose distance you know to give the underlay its true size.',
      'PLOTSTYLE imports and exports standard .ctb and named .stb files.',
      'SHEETSET combines multiple .f2d/.dxf files into one auto-numbered package with TOC index table and merged PDF export.',
      'ISOPROJECT projects 2D geometry into Isometric, Dimetric, Cabinet, Cavalier, or Cylindrical views with exact circle-to-ellipse conversion.',
      'STDPART / GEAR inserts parametric ISO/DIN bolts, nuts, washers, holes, and involute spur gears. HEA · HEB · IPE · UPN · SHS · RHS · CHS. Choose a steel section and size in STDPART. For tubes, the last number is the wall thickness. EN 10210 and EN 10219 use different corner radii. Place the centre on the drawing, press R to rotate and click again for another copy. Esc or Enter finishes.',
      'LANGUAGE switches the user interface to the next of the 13 languages while all international CAD commands stay active.',
      'An image from IMAGEATTACH is dimmed on screen so the lines you draw on top stay visible. To see a photo or logo at full strength, as it prints, select it and clear Show as underlay in Properties.',
      'IMAGEATTACH (Insert › Image) hangs the picture on the cursor. Click its corner (OSNAP on), then drag or type the width; Enter keeps the size offered. A = angle, S = scale, R = +90°, Esc cancels. Pictures chosen or dropped together are placed one after another. Without a mouse, type x,y and a width, or press Enter twice for the middle of the view.',
      'PDFATTACH places the PDF page the same way: it hangs on the cursor at true size, you click its corner and drag or type the width. After Image Clip or PDF Clip, the grips and the blue frame sit on the clipped edge.',
      'IMPORTPOINTS shows the first five points read with their number, X, Y and Z and the delimiter found. If the columns look wrong, choose another delimiter (also pipe, slash or any other character) or another coordinate format; the list updates at once.',
    ],
    relatedCommands: ['IMAGETRACE', 'TILEDPLOT', 'TRIM', 'IMPORTPOINTS', 'PDFATTACH', 'PDFCLIP', 'PLOTSTYLE', 'SHEETSET', 'ISOPROJECT', 'DATALINK', 'STDPART', 'GEAR', 'GCODEOUT', 'LANGUAGE'],
  },
  {
    id: 'linked-iso-views',
    requiresFeatures: ['linked_iso_views'],
    category: 'editing',
    categoryLabel: HELP_CATEGORY_LABELS['editing'],
    title: 'Linked Iso Views (ISOLINK, Preview)',
    summary: 'Make an iso view that stays linked to its 2D originals: move, stretch, scale, fillet, trim or delete the originals, or add a hole, and the view updates in the same Ctrl+Z step.',
    keywords: ['isolink', 'linked iso', 'associative', 'live link', 'iso view', 'isometric', 'isoproject', 'projection', 'break link'],
    steps: [
      'Turn on Settings -> Show Preview / Experimental Features, open the Power Edit tab and click Linked Iso View in the Power Draw group, under Iso Projection (or type ISOLINK).',
      'Select the originals first, or click the button first, click the originals on the canvas and press Enter.',
      'Choose a projection (Iso Top, Iso Left, Iso Right, Dimetric, Cabinet, Cavalier or Cylinder). The view follows the mouse: click to place it, or press Enter to put it beside the originals.',
      'Edit the originals as usual: the view updates in the same undo step. Pieces made by Trim, Break or Fillet become originals automatically. To move the whole view, click any of its lines (that selects the whole view) and use Move; it stays linked.',
      'Click any line of the view and then Linked Iso View (or start Linked Iso View and click the view) to Switch projection, Add originals (for example a new hole), Remove originals, Select originals, Select view or Break link.',
      'Editing only part of a linked view is undone with a message and the same choices appear. Break link turns the view into ordinary geometry.',
    ],
    tips: [
      'The projection origin is fixed, so a new or moved hole never makes the rest of the view jump. Moving all originals together leaves the view where it is.',
      'Blocks can be originals: saving a change in the Block Editor updates the linked views.',
      'DXF, DWG and PDF exports contain plain 2D geometry only; the link itself is saved in .f2d drawings.',
      'Linked iso views are illustrations and are left out of cutting. To use one as geometry, select it and choose Break link. Break the link before putting an iso view in a block. Its lines can then be cut.',
      'A dimension on the view measures the drawn (projected) length, not the true length of the original. It follows the view when the originals change.',
    ],
    relatedCommands: ['ISOLINK', 'ISOPROJECT', 'MOVE', 'STRETCH', 'FILLET', 'TRIM', 'BEDIT', 'DIMLINEAR'],
  },
  ...SCRIPTING_HELP_ARTICLES,
  {
    id: 'split-parts-to-files',
    category: 'files-plot',
    categoryLabel: HELP_CATEGORY_LABELS['files-plot'],
    title: 'Split Parts',
    requiresFeatures: ['split_parts'],
    summary: 'Automatically split customer sheets containing multiple parts into separate DXF/DWG/F2D/SVG files while deleting or moving material & quantity text into free custom property fields.',
    keywords: [
      'split', 'splitparts', 'parts', 'separate parts', 'split into parts', 'order sheet', 'multi-part', 'emner', 'opdel', 'del op i emner',
      'material', 'quantity', 'antal', 'custom property', 'provenu', 'dwgprops', 'customer profile', 'bom', 'zip', 'laser', 'cnc',
    ],
    steps: [
      'Open a multi-part drawing or order sheet (or click Output / Tools → Split Parts, or type SPLITPARTS / SPLIT) and optionally drop external customer DXF/DWG/F2D/SVG files straight into the studio.',
      'Drawing frames and title blocks are held out by default and shown at the top with a 1-click button to include them again; holes stay inside their owning part, sheet-wide material/thickness notes apply to parts without their own, and ambiguous part text asks for a choice before export. Review the part and piece counts, edit name, quantity, material or thickness in the list, and inspect parts on the map (scroll to zoom, drag background to pan, click a row or use ↑/↓ for a close-up, Esc returns to all parts).',
      'Under Detection & Rules, tune grouping (Auto Contours + Holes, Proximity Clusters, Block Inserts, or By Layer), layer filters, text search direction, and parsing mode (Smart Auto DK/EN/DE, Delimiter, or Custom Regex) — then save reusable Customer Profiles.',
      'Under Properties & Export, choose whether material & quantity text next to parts should be deleted completely, deleted from cutting geometry and moved into your chosen free custom property field (stored in DXF $CUSTOMPROPERTY and F2D customProperties), or moved onto an engraving layer.',
      'Customize the filename template (e.g. {part}_{material}_{thickness}_{qty}x), origin alignment (0,0), and export as a ZIP archive with Excel BOM CSV, save directly to a local folder, or open split parts as Desk2D tabs.',
    ],
    tips: [
      'Select whole parts with their holes before opening Split Parts. Only their labels appear. Each tab uses the export filename. Removing a subset deletes the checked parts and their labels from the original after confirmation. Save copies first. Ctrl+Z restores everything in one step.',
      'When you open a split DXF or F2D file back in Desk2D with nothing selected, its free custom property fields appear in the Properties Inspector under Custom Properties.',
      'Use Save as Customer Profile and Export/Import JSON to standardize splitting rules across different customers.',
      'Drag the divider between the map and the parts list (or focus it and use ←/→) to give the map more room; double-click it to reset. Untick Close-up to hide the close-up panel.',
      'A part marked "Outline not closed (gap …)" has lines that stop up to 0.5 mm short of closing, so holes inside it are split off as separate parts. Click Show to zoom to the gap, then Close gap (or Close all gaps at the top) to draw a straight line across exactly that gap: the holes join the plate and the line is exported. Undo (or Ctrl+Z) removes it again. Nothing is closed unless you click.',
      'For laser cutting, drop the exported part DXF files into Laser Clean (LASERCLEAN) to strip title blocks, dimensions, bend lines and symbols — with a list, notes and before/after review for all parts at once.',
    ],
    relatedCommands: ['SPLITPARTS', 'LASERCLEAN', 'NEST', 'BATCHEXPORT', 'DXFOUT', 'PROPERTIES'],
  },
  {
    id: 'power-edit-tools',
    category: 'editing',
    categoryLabel: HELP_CATEGORY_LABELS.editing,
    title: 'Power Edit Tools: When to Use Each One',
    summary: 'Power Edit tab › Power Select, Power Modify, Power Draw, Text, Blocks & Links and Cleanup & Scale — what each tool does and when it helps.',
    keywords: ['power edit', 'lasso', 'fence', 'similar', 'duplicates', 'zero', 'reverse', 'direction', 'oops', 'unerase', 'slot', 'calibrate', 'scale pdf', 'simplify', 'flatten', 'z', 'iso', 'projection', 'ncopy', 'nested', 'burst', 'hyperlink', 'url', 'spline', 'fit', 'cv', 'array edit', 'fillet radius'],
    requiresFeatures: ['power_edit_tools'],
    // Plain English text, not powerEditHelpSteps('en'): a module-level trUi call keeps the whole UI catalog,
    // including desktop-only AI labels, in the browser CAD Worker bundle (verify-release-frontend clean).
    steps: POWER_EDIT_RIBBON_GROUPS.flatMap((g) => g.columns.flat().map((t) => `${g.title} › ${t.label} (${t.cmd}): ${t.when}`)),
    tips: [
      'Every tool works both ways: select objects first and click the button, or click the button first and pick the objects on the canvas when asked.',
      'Calibrate Scale never scales the whole drawing silently: choose objects (or Whole drawing explicitly) and confirm the previewed result with Apply.',
      'Simplify Curves asks for a tolerance in the drawing unit and shows the new line on top of the old one with the number of points before and after. Type another value to try it, Enter applies, Esc changes nothing. The new line never lies further from the old one than the tolerance; corners, true arcs and edges shared with other lines stay.',
      'Edit Spline previews a fit approximation and shows how many editing grips it needs before you apply it. Cancel keeps the original control points.',
      'Iso Projection and Copy Nested follow the mouse as a ghost — click to place, or press Enter to put the projection beside the original.',
    ],
    relatedCommands: POWER_EDIT_TOOLS.map((t) => t.cmd),
  },
  // Only in builds that include AI-agent (MCP) support; the clean v1 build drops the whole guide.
  ...((typeof __DESK2D_ENABLE_MCP__ !== 'undefined' ? __DESK2D_ENABLE_MCP__ : true)
    ? [
        {
          id: 'ai-agent-connect',
          requiresFeatures: ['experimental_ai'] as const,
          category: 'desktop-tips' as const,
          categoryLabel: HELP_CATEGORY_LABELS['desktop-tips'],
          title: 'Connect an AI Agent — let Claude, Codex, Antigravity or Cursor work in Desk2D (AICONNECT)',
          summary: 'Connect the AI app you already use to Desk2D on this computer, then ask it in plain words to make drawings ready for laser cutting, add dimensions or draw a part while you watch.',
          keywords: ['ai', 'agent', 'ai agent', 'mcp', 'aichat', 'aiconnect', 'connect', 'forbind', 'claude', 'codex', 'antigravity', 'cursor', 't3', 'assistant', 'automation', 'batch', 'folder'],
          steps: [
            'In Settings, turn on Show Preview / Experimental Features. Open AI on the top bar or type AICHAT. Install Codex, Claude Code or the Antigravity CLI, use Login and then Refresh. Your provider can receive prompts, images and drawing data.',
            'Choose Desk2D Only, Desk2D + Web for online research or Full Agent for provider tools and integrations. Use Settings for model, effort and the reference library. Full Agent can access files outside the shared folder under the client’s own permissions.',
            'Use + Profile to save standards, editions, units, dimension types, layer, text height and precision. A standard name guides the assistant. Check requirements against the applicable edition.',
            'Choose Guide me, enter CIRCLE and use Point, CLI or Demo. CLI fills the command bar without running it. Demo uses a separate example. Escape dismisses the guide.',
            'Select parts or attach a sketch. Pick a folder only when needed and allow new files for exports. Use Stop to end the task.',
            'Use Drawings to share a conversation across selected tabs. Paste a folder path into a message and confirm the folder for this job. Allow new files to save copies.',
            'To share this drawing with a connected local client, choose Share with external AI and paste the one-time message into that client.',
            'For a persistent external connection, use the desktop installer outside the Microsoft Store. Open File -> Connect AI Agent… or Tools -> AI Agent (or type AICONNECT / MCP). This needs the installed desktop app.',
            'Choose whether Desk2D shows its window while the agent works or stays in the background, and whether the AI app may use Desk2D without asking you before every step.',
            'Click Connect next to your AI app (Claude Code, Claude Desktop, Codex, Antigravity or Cursor). Desk2D adds itself to that app\'s settings and keeps a safety copy; Remove takes it out again.',
            'Another AI app? Click Copy message and paste the message into that app: it adds Desk2D by itself.',
            'Start a new chat in the AI app and ask for what you need, naming Desk2D — for example: Use Desk2D to make all drawings in the folder C:\\Jobs ready for cutting.',
            'To check the connection, paste the message from Copy connection test into a new chat. The agent should report whether its Desk2D window is visible or hidden.',
            'Use Ctrl+Z to undo edits to the open drawing. This does not undo file exports or folder jobs.',
          ],
          tips: [
            'Work on a whole folder is written to a new "desk2d-output" folder next to your files; an existing file is only replaced when the agent explicitly asks Desk2D to, which it is told to do only when you asked.',
            'Use "Limit what the agent may do with files" in the dialog when the agent should only read and write drawings in one folder, or only look at files without saving any.',
            'If the AI app writes its own script instead of using Desk2D, repeat the request and say "use Desk2D".',
          ],
          relatedCommands: ['AICONNECT', 'AICHAT'],
        },
        {
          id: 'scripts-ai',
          requiresFeatures: ['experimental_ai'] as const,
          category: 'desktop-tips' as const,
          categoryLabel: HELP_CATEGORY_LABELS['desktop-tips'],
          title: 'AI help for scripts and macros (AISCRIPT)',
          summary: 'Describe in your own words what a .scr script, LISP program or JavaScript macro should do. An AI app on this PC writes it in the Script Console; you check it and decide whether to run it.',
          keywords: ['ai', 'aiscript', 'scriptai', 'ai script', 'generate', 'write script', 'macro', 'lisp', 'scr', 'javascript', 'ollama', 'lm studio', 'local ai', 'skriv script'],
          steps: [
            'Desktop app only: in Settings, turn on Show Preview / Experimental Features. Then click Tools → AI Script, type AISCRIPT, or click ✨ Write with AI… in Scripts & Macros.',
            'The first time, connect a local AI app: install Ollama or LM Studio, download a model (e.g. ollama pull qwen2.5-coder:7b), choose it under AI settings, click Test connection and Save. Only addresses on this PC (localhost) are used.',
            'Pick the language tab (.scr, LISP or JavaScript), describe the task, e.g. “Draw 6 holes Ø12 in a row with 50 mm spacing”, and click Write script (or press Enter). Esc or Stop cancels while the AI writes.',
            'The suggestion appears in the editor with a short explanation and notes on anything that needs a second look. Nothing runs by itself: click Run to run it, Edit to change the code first, or Discard to get your earlier code back.',
            'One Ctrl+Z undoes the whole run of an AI script. File commands (save, export, open, plot) and UNDO in an AI script are skipped and listed in the result.',
            'If the run stops with an error, click Send error to AI: the AI gets the code and the error message and writes a corrected suggestion.',
          ],
          tips: [
            'Sent to the AI app: your description, the units, layer names and the number and types of objects (and of the selection). Text in the drawing, file names and paths are not sent.',
            'Text in a drawing could try to steer an AI. The AI is told to treat drawing data as data only, it cannot run anything, and you always see the script before it runs.',
            'Select objects first if the script should work on them, e.g. “number the selected circles”.',
          ],
          relatedCommands: ['AISCRIPT', 'APPLOAD', 'SCRIPT', 'JSRUN'],
          inlineTranslations: {
            da: {
              title: 'AI-hjælp til scripts og makroer (AISCRIPT)',
              summary: 'Beskriv med dine egne ord, hvad et .scr-script, et LISP-program eller en JavaScript-makro skal gøre. En AI-app på denne pc skriver det i Script Console; du kontrollerer det og bestemmer, om det skal køres.',
              steps: [
                'Kun i desktopappen: Slå Show Preview / Experimental Features til under Indstillinger. Klik så på Værktøjer → AI-script, skriv AISCRIPT, eller klik på ✨ Skriv med AI… i Scripts & makroer.',
                'Første gang forbinder du en lokal AI-app: Installér Ollama eller LM Studio, hent en model (fx ollama pull qwen2.5-coder:7b), vælg den under AI-indstillinger, klik på Test forbindelse og Gem. Kun adresser på denne pc (localhost) bruges.',
                'Vælg sprogfanen (.scr, LISP eller JavaScript), beskriv opgaven, fx “Tegn 6 huller Ø12 på række med 50 mm mellemrum”, og klik på Skriv script (eller tryk Enter). Esc eller Stop afbryder, mens AI\'en skriver.',
                'Forslaget står i editoren med en kort forklaring og noter om det, der bør kigges efter. Intet kører af sig selv: Klik på Kør for at køre det, Ret for at ændre koden først, eller Kassér for at få din tidligere kode tilbage.',
                'Ét Ctrl+Z fortryder hele kørslen af et AI-script. Filkommandoer (gem, eksport, åbn, plot) og UNDO i et AI-script springes over og står i resultatet.',
                'Stopper kørslen med en fejl, så klik på Send fejlen til AI: AI\'en får koden og fejlbeskeden og skriver et rettet forslag.',
              ],
              tips: [
                'Sendes til AI-appen: din beskrivelse, enhederne, lagnavne og antal og typer af objekter (og af markeringen). Tekst i tegningen, filnavne og stier sendes ikke.',
                'Tekst i en tegning kan forsøge at styre en AI. AI\'en får besked om kun at behandle tegningsdata som data, den kan ikke køre noget, og du ser altid scriptet, før det kører.',
                'Markér objekter først, hvis scriptet skal arbejde på dem, fx “nummerér de valgte cirkler”.',
              ],
            },
          },
        },
      ]
    : []),
];

export const HELP_VIDEO_BASE_URL = 'https://desk2d.com/v';
export const HELP_VIDEO_CHANNEL_URL = `${HELP_VIDEO_BASE_URL}/channel`;

const ALLOWED_EXTERNAL_HELP_HOSTS = /*#__PURE__*/ new Set([
  'desk2d.com',
  'www.desk2d.com',
  'youtu.be',
  'www.youtube.com',
  'youtube.com',
]);

/** Validate that an external Help / video URL uses HTTPS on an allowlisted Desk2D/YouTube host. */
export function isAllowedExternalHelpUrl(url: string): boolean {
  if (typeof url !== 'string') return false;
  const trimmed = url.trim();
  if (!trimmed || trimmed.length > 512 || /[\s"'`\\<>]/.test(trimmed)) return false;
  try {
    const parsed = new URL(trimmed);
    return (
      parsed.protocol === 'https:' &&
      ALLOWED_EXTERNAL_HELP_HOSTS.has(parsed.hostname.toLowerCase()) &&
      !parsed.port &&
      !parsed.username &&
      !parsed.password
    );
  } catch {
    return false;
  }
}

/**
 * Open an allowlisted Help / YouTube URL in the user's default browser.
 * In the native Tauri desktop app, delegates to the allowlisted `open_external_url`
 * Rust command; in web mode, falls back to `window.open(..., '_blank', 'noopener,noreferrer')`.
 */
export async function openExternalHelpUrl(url: string, win?: Window | null): Promise<boolean> {
  const trimmed = url.trim();
  if (!isAllowedExternalHelpUrl(trimmed)) return false;
  const targetWin = win !== undefined ? win : typeof window !== 'undefined' ? window : null;
  const tauriInvoke = getTauriInvoke(targetWin);
  if (tauriInvoke) {
    try {
      const opened = await tauriInvoke('open_external_url', { url: trimmed });
      if (opened === true) return true;
    } catch {
      // Fall back to browser window.open if running against an older desktop shell
    }
  }
  if (targetWin && typeof targetWin.open === 'function') {
    targetWin.open(trimmed, '_blank', 'noopener,noreferrer');
    return true;
  }
  return false;
}

/** Size of the separate browser window a film opens in (Academy Mode, F-061). */
export const HELP_VIDEO_WINDOW_SIZE = { width: 960, height: 600 } as const;

/**
 * Only Desk2D's own film addresses (https://desk2d.com/v/<slug>) may open in a separate window. The slug is
 * lowercase letters, digits and dashes and cannot start with a dash, so the address can never carry a
 * command-line option or a shell character on any platform. The desktop app checks the same rule in Rust.
 */
const HELP_VIDEO_WINDOW_URL_RE = /^https:\/\/(?:www\.)?desk2d\.com\/v\/[a-z0-9][a-z0-9-]{0,63}$/;

export function isHelpVideoWindowUrl(url: string): boolean {
  return typeof url === 'string' && HELP_VIDEO_WINDOW_URL_RE.test(url);
}

/**
 * `window`: a separate window opened. `browser`: the desktop app handed the film to the default browser the
 * usual way (an unknown browser, or an older desktop app). `tab`: the web browser did not allow a separate
 * window, so the film was sent to a new tab as before; whether that opened cannot be known. `failed`: nothing
 * could be opened.
 */
export type HelpVideoOpenResult = 'window' | 'browser' | 'tab' | 'failed';

function helpVideoWindowFeatures(win: Window): string {
  const { width, height } = HELP_VIDEO_WINDOW_SIZE;
  const parts = ['popup=yes', `width=${width}`, `height=${height}`];
  const sx = Number(win.screenX);
  const sy = Number(win.screenY);
  const ow = Number(win.outerWidth);
  const oh = Number(win.outerHeight);
  if ([sx, sy, ow, oh].every(Number.isFinite) && ow > 0 && oh > 0) {
    parts.push(`left=${Math.max(0, Math.round(sx + (ow - width) / 2))}`, `top=${Math.max(0, Math.round(sy + (oh - height) / 2))}`);
  }
  return parts.join(',');
}

/**
 * Open a film in a separate browser window (Academy Mode).
 *
 * Desktop: the Rust command `open_video_window` starts the user's default browser with its own new-window
 * option, or falls back to the usual default-browser open; an older desktop app without that command uses
 * `open_external_url` as before. Web: a sized pop-up window. `noopener` is not passed, because with it
 * window.open always returns null, also when the window opened, so a blocked window could not be told from an
 * opened one; instead the new window's link back to the app is cut at once (the app sends no referrer). If the
 * browser blocks the window, the film goes to a new tab exactly as before.
 */
export async function openHelpVideoWindow(url: string, win?: Window | null): Promise<HelpVideoOpenResult> {
  const trimmed = typeof url === 'string' ? url.trim() : '';
  if (!isHelpVideoWindowUrl(trimmed)) return 'failed';
  const targetWin = win !== undefined ? win : typeof window !== 'undefined' ? window : null;
  const tauriInvoke = getTauriInvoke(targetWin);
  if (tauriInvoke) {
    try {
      const how = await tauriInvoke('open_video_window', { url: trimmed });
      if (how === 'window' || how === 'browser') return how;
    } catch {
      // An older desktop app without the command: open the film the way it always did.
    }
    try {
      if ((await tauriInvoke('open_external_url', { url: trimmed })) === true) return 'browser';
    } catch {
      // Fall through: report that nothing opened rather than opening a web window inside the desktop app.
    }
    return 'failed';
  }
  if (!targetWin || typeof targetWin.open !== 'function') return 'failed';
  let popup: Window | null = null;
  try {
    popup = targetWin.open(trimmed, '_blank', helpVideoWindowFeatures(targetWin));
  } catch {
    popup = null;
  }
  if (popup) {
    try {
      popup.opener = null;
    } catch {
      // A browser that already separated the window: nothing to cut.
    }
    return 'window';
  }
  try {
    targetWin.open(trimmed, '_blank', 'noopener,noreferrer');
  } catch {
    return 'failed';
  }
  return 'tab';
}

function makeVideo(
  spec: Omit<HelpVideoTutorial, 'url' | 'categoryLabel'>,
): HelpVideoTutorial {
  return {
    ...spec,
    url: `${HELP_VIDEO_BASE_URL}/${spec.slug}`,
    categoryLabel: HELP_CATEGORY_LABELS[spec.category],
  };
}

export const HELP_VIDEO_TUTORIALS: readonly HelpVideoTutorial[] = [
  /*#__PURE__*/ makeVideo({
    slug: 'tour',
    featured: true,
    category: 'getting-started',
    title: 'Get to Know Desk2D in 3 Minutes — One Floor Plan, Six Stops',
    summary: 'Walk through the built-in floor plan: navigate the workspace, measure a wall with DIST and OSNAP, toggle layers, open F1 Help, and export a clean vector PDF.',
    duration: '3:40',
    langNote: 'Audio + subtitles in 7 languages',
    keywords: ['tour', 'overview', 'start', 'getting started', 'beginner', 'intro', 'floor plan', 'workspace', 'zoom', 'video', 'youtube', 'tutorial'],
    relatedCommands: ['ZOOM', 'DIST', 'LAYER', 'PLOT'],
    articleIds: ['getting-started-overview', 'navigation-zoom-pan'],
  }),
  /*#__PURE__*/ makeVideo({
    slug: 'measure',
    category: 'drafting',
    title: 'Measure Distance and Area',
    summary: 'Measure wall lengths and room areas directly on a drawing with DIST and AREA using object snaps for exact corners.',
    duration: '1:13',
    langNote: 'Audio + subtitles in 7 languages',
    keywords: ['measure', 'distance', 'dist', 'area', 'perimeter', 'length', 'osnap', 'inquiry', 'video', 'youtube', 'tutorial'],
    relatedCommands: ['DIST', 'AREA'],
    articleIds: ['parametric-constraints'],
  }),
  /*#__PURE__*/ makeVideo({
    slug: 'layers',
    category: 'layers-blocks',
    title: 'Open a DWG and Control Its Layers',
    summary: 'Open an incoming DWG drawing, turn off distracting layers, isolate a single layer with LAYISO, and restore everything with LAYON.',
    duration: '0:58',
    langNote: 'Audio + subtitles in 7 languages',
    keywords: ['dwg', 'layer', 'layers', 'layiso', 'layon', 'isolate', 'hide', 'show', 'visibility', 'video', 'youtube', 'tutorial'],
    relatedCommands: ['LAYER', 'LAYISO', 'LAYON'],
    articleIds: ['layers-properties'],
  }),
  /*#__PURE__*/ makeVideo({
    slug: 'pdf',
    category: 'files-plot',
    title: 'From Drawing to PDF at 1:50',
    summary: 'Plot a sharp vector PDF at an exact 1:50 scale with paper size, orientation, and title block preserved.',
    duration: '0:53',
    langNote: 'Audio + subtitles in 7 languages',
    keywords: ['pdf', 'plot', 'print', 'scale', '1:50', 'title block', 'paper', 'export', 'video', 'youtube', 'tutorial'],
    relatedCommands: ['PLOT'],
    articleIds: ['layouts-plotting-pdf'],
  }),
  /*#__PURE__*/ makeVideo({
    slug: 'draw',
    category: 'editing',
    title: 'Draw Exact Lines and Rectangles',
    summary: 'Turn on ORTHO, draw exact lengths with LINE, and place sized rooms or furniture with RECTANG.',
    duration: '1:15',
    langNote: 'Audio + subtitles in 9 languages',
    keywords: ['draw', 'line', 'rectang', 'rectangle', 'ortho', 'exact', 'coordinates', 'length', 'video', 'youtube', 'tutorial'],
    relatedCommands: ['LINE', 'RECTANG', 'ORTHO'],
    articleIds: ['drawing-geometry', 'coordinates-input'],
  }),
  /*#__PURE__*/ makeVideo({
    slug: 'offset',
    category: 'editing',
    title: 'Offset, Trim and Round Corners',
    summary: 'Create parallel edges with OFFSET, clean intersecting corners with TRIM, and round corners smoothly with FILLET.',
    duration: '1:09',
    langNote: 'Audio + subtitles in 9 languages',
    keywords: ['offset', 'trim', 'fillet', 'round', 'corner', 'radius', 'parallel', 'modify', 'video', 'youtube', 'tutorial'],
    relatedCommands: ['OFFSET', 'TRIM', 'FILLET'],
    articleIds: ['editing-modifying'],
  }),
  /*#__PURE__*/ makeVideo({
    slug: 'dims',
    category: 'layers-blocks',
    title: 'Dimension a Drawing',
    summary: 'Place linear dimensions with DIMLINEAR, chain them cleanly with DIMCONTINUE, and call out rounded corners with DIMRADIUS.',
    duration: '1:15',
    langNote: 'Audio + subtitles in 9 languages',
    keywords: ['dimension', 'dimensions', 'dim', 'dimlinear', 'dimcontinue', 'dimradius', 'annotate', 'chain', 'video', 'youtube', 'tutorial'],
    relatedCommands: ['DIMLINEAR', 'DIMCONTINUE', 'DIMRADIUS'],
    articleIds: ['dimensions-annotation'],
  }),
  /*#__PURE__*/ makeVideo({
    slug: 'hatch',
    category: 'editing',
    title: 'Hatch an Area and Find the Leak',
    summary: 'Fill closed regions with HATCH, locate tiny boundary gaps with HATCHLEAKS, and bridge small openings with HPGAPTOL.',
    duration: '1:10',
    langNote: 'Audio + subtitles in 9 languages',
    keywords: ['hatch', 'hatchleaks', 'hpgaptol', 'fill', 'pattern', 'gap', 'leak', 'boundary', 'video', 'youtube', 'tutorial'],
    relatedCommands: ['HATCH', 'HATCHLEAKS', 'HPGAPTOL'],
    articleIds: ['drawing-geometry'],
  }),
  /*#__PURE__*/ makeVideo({
    slug: 'text',
    category: 'layers-blocks',
    title: 'Add Text and Notes',
    summary: 'Label rooms with TEXT, point to details using LEADER callouts, and add multi-line notes with MTEXT.',
    duration: '1:14',
    langNote: 'Audio + subtitles in 9 languages',
    keywords: ['text', 'mtext', 'leader', 'notes', 'label', 'callout', 'annotation', 'video', 'youtube', 'tutorial'],
    relatedCommands: ['TEXT', 'MTEXT', 'LEADER'],
    articleIds: ['dimensions-annotation'],
  }),
  /*#__PURE__*/ makeVideo({
    slug: 'blocks',
    category: 'layers-blocks',
    title: 'Reuse Symbols with Blocks',
    summary: 'Turn geometry into a reusable symbol with BLOCK and stamp copies with INSERT, live ghost preview, and OSNAP.',
    duration: '1:15',
    langNote: 'Audio + subtitles in 9 languages',
    keywords: ['block', 'blocks', 'insert', 'symbol', 'reuse', 'stamp', 'library', 'video', 'youtube', 'tutorial'],
    relatedCommands: ['BLOCK', 'INSERT'],
    articleIds: ['blocks-xrefs'],
  }),
  /*#__PURE__*/ makeVideo({
    slug: 'copy',
    category: 'editing',
    title: 'Copy, Mirror and Array',
    summary: 'Duplicate items with COPY, flip symmetrical layouts with MIRROR, and space repeating elements evenly with ARRAY.',
    duration: '1:13',
    langNote: 'Audio + subtitles in 9 languages',
    keywords: ['copy', 'mirror', 'array', 'duplicate', 'flip', 'repeat', 'pattern', 'modify', 'video', 'youtube', 'tutorial'],
    relatedCommands: ['COPY', 'MIRROR', 'ARRAY'],
    articleIds: ['editing-modifying'],
  }),
  /*#__PURE__*/ makeVideo({
    slug: 'pdfimport',
    category: 'files-plot',
    title: 'Open a PDF Drawing and Measure It',
    summary: 'Import a vector PDF as editable CAD geometry with PDFIMPORT, calibrate it to full size with SCALE, and measure with DIST.',
    duration: '1:13',
    langNote: 'Audio + subtitles in 9 languages',
    keywords: ['pdfimport', 'pdf', 'import', 'scale', 'measure', 'dist', 'vector', 'open', 'video', 'youtube', 'tutorial'],
    relatedCommands: ['PDFIMPORT', 'SCALE', 'DIST'],
    articleIds: ['new-open-save'],
  }),
  /*#__PURE__*/ makeVideo({
    slug: 'export',
    category: 'files-plot',
    title: 'Send a Drawing as DWG, DXF or SVG',
    summary: 'Export your finished drawing as binary DWG, laser-ready DXF, or crisp SVG straight from the Output tab.',
    duration: '1:11',
    langNote: 'Audio + subtitles in 9 languages',
    keywords: ['export', 'dwgout', 'dxfout', 'svgout', 'dwg', 'dxf', 'svg', 'save', 'share', 'video', 'youtube', 'tutorial'],
    relatedCommands: ['DWGOUT', 'DXFOUT', 'SVGOUT'],
    articleIds: ['new-open-save', 'layouts-plotting-pdf'],
  }),
  /*#__PURE__*/ makeVideo({
    slug: 'image',
    category: 'files-plot',
    title: 'Turn a Scanned Sketch into CAD',
    summary: 'Attach a scan or photo with IMAGEATTACH, crop with IMAGECLIP, trace into polylines with IMAGETRACE, and scale to true size.',
    duration: '1:14',
    langNote: 'Audio + subtitles in 9 languages',
    keywords: ['image', 'imageattach', 'imageclip', 'imagetrace', 'scan', 'sketch', 'trace', 'bitmap', 'photo', 'video', 'youtube', 'tutorial'],
    relatedCommands: ['IMAGEATTACH', 'IMAGECLIP', 'IMAGETRACE'],
    articleIds: ['v5-studio-production-tools'],
  }),
  /*#__PURE__*/ makeVideo({
    slug: 'props',
    category: 'layers-blocks',
    title: 'Change Many Objects at Once',
    summary: 'Filter matching objects with QSELECT, edit them together in PROPERTIES, and copy styling with MATCHPROP.',
    duration: '1:14',
    langNote: 'Audio + subtitles in 9 languages',
    keywords: ['qselect', 'properties', 'matchprop', 'select', 'bulk', 'layer', 'style', 'batch', 'video', 'youtube', 'tutorial'],
    relatedCommands: ['QSELECT', 'PROPERTIES', 'MATCHPROP'],
    articleIds: ['selection-modes', 'layers-properties'],
  }),
  /*#__PURE__*/ makeVideo({
    slug: 'parts',
    category: 'files-plot',
    title: 'Insert Standard Bolts and Spur Gears',
    summary: 'Insert parametric ISO/DIN hex bolts with STDPART, place them with INSERT, and generate involute spur gears with GEAR.',
    duration: '1:16',
    langNote: 'Audio + subtitles in 9 languages',
    keywords: ['stdpart', 'gear', 'bolt', 'bolts', 'nut', 'washer', 'iso', 'din', 'spur gear', 'standard parts', 'video', 'youtube', 'tutorial'],
    relatedCommands: ['STDPART', 'INSERT', 'GEAR'],
    articleIds: ['v5-studio-production-tools'],
  }),
  /*#__PURE__*/ makeVideo({
    slug: 'edit',
    category: 'editing',
    title: 'Stretch, Scale and Align',
    summary: 'Resize shapes cleanly with STRETCH, fix drawing scale with SCALE, and align objects onto angled edges with ALIGN.',
    duration: '1:14',
    langNote: 'Audio + subtitles in 9 languages',
    keywords: ['stretch', 'scale', 'align', 'resize', 'rotate', 'angle', 'modify', 'edit', 'video', 'youtube', 'tutorial'],
    relatedCommands: ['STRETCH', 'SCALE', 'ALIGN'],
    articleIds: ['editing-modifying'],
  }),
  /*#__PURE__*/ makeVideo({
    slug: 'markup',
    category: 'layers-blocks',
    title: 'Mark Up a Drawing',
    summary: 'Highlight changes with a REVCLOUD, point straight at an issue with LEADER, and leave a clear review note with TEXT.',
    duration: '1:11',
    langNote: 'Audio + subtitles in 9 languages',
    keywords: ['markup', 'review', 'revcloud', 'cloud', 'revision', 'leader', 'text', 'redline', 'annotate', 'video', 'youtube', 'tutorial'],
    relatedCommands: ['REVCLOUD', 'LEADER', 'TEXT'],
    articleIds: ['dimensions-annotation', 'drawing-geometry'],
  }),
  /*#__PURE__*/ makeVideo({
    slug: 'tiles',
    category: 'files-plot',
    title: 'Print a Large Drawing on Several A4 Sheets',
    summary: 'Split a full-size 1:1 drawing across multiple A4 pages with overlap, alignment marks, and sheet labels using TILEDPLOT.',
    duration: '1:09',
    langNote: 'Audio + subtitles in 9 languages',
    keywords: ['tiledplot', 'tiled', 'tiles', 'poster', 'a4', 'print', 'plot', '1:1', 'template', 'full size', 'video', 'youtube', 'tutorial'],
    relatedCommands: ['TILEDPLOT'],
    articleIds: ['layouts-plotting-pdf', 'v5-studio-production-tools'],
  }),
  /*#__PURE__*/ makeVideo({
    slug: 'polyline',
    category: 'editing',
    title: 'Join, Break and Edit Polylines',
    summary: 'Merge loose lines into one closed polyline with JOIN, cut openings with BREAK, and set polyline width with PEDIT.',
    duration: '1:08',
    langNote: 'Audio + subtitles in 9 languages',
    keywords: ['polyline', 'pline', 'join', 'break', 'pedit', 'width', 'closed', 'boundary', 'edit', 'video', 'youtube', 'tutorial'],
    relatedCommands: ['JOIN', 'BREAK', 'PEDIT'],
    articleIds: ['drawing-geometry', 'editing-modifying'],
  }),
  /*#__PURE__*/ makeVideo({
    slug: 'select',
    category: 'editing',
    title: 'Find and Isolate What You Need',
    summary: 'Pick only the exact objects you need with QSELECT, hide everything else with ISOLATEOBJECTS, and restore the full drawing with UNISOLATEOBJECTS.',
    duration: '1:10',
    langNote: 'Audio + subtitles in 9 languages',
    keywords: ['select', 'qselect', 'isolate', 'isolateobjects', 'unisolateobjects', 'filter', 'hide', 'video', 'youtube', 'tutorial'],
    relatedCommands: ['QSELECT', 'ISOLATEOBJECTS', 'UNISOLATEOBJECTS'],
    articleIds: ['selection-modes', 'layers-properties'],
  }),
  /*#__PURE__*/ makeVideo({
    slug: 'points',
    category: 'files-plot',
    title: 'Import Survey Points from a CSV or TXT File',
    summary: 'Bring in survey coordinates from CSV or TXT with IMPORTPOINTS, draw boundaries directly on the points with PLINE and OSNAP, and add new points with POINT.',
    duration: '1:13',
    langNote: 'Audio + subtitles in 9 languages',
    keywords: ['points', 'survey', 'csv', 'txt', 'coordinates', 'importpoints', 'pline', 'point', 'video', 'youtube', 'tutorial'],
    relatedCommands: ['IMPORTPOINTS', 'PLINE', 'POINT'],
    articleIds: ['new-open-save', 'coordinates-input', 'v5-studio-production-tools'],
  }),
  /*#__PURE__*/ makeVideo({
    slug: 'units',
    category: 'getting-started',
    title: 'Convert an Inch Drawing to Millimeters',
    summary: 'Check drawing units with UNITS, convert the entire drawing scale cleanly with UNITSWITCH, and run quick calculations with CAL.',
    duration: '1:15',
    langNote: 'Audio + subtitles in 9 languages',
    keywords: ['units', 'unitswitch', 'inch', 'inches', 'mm', 'millimeters', 'metric', 'imperial', 'convert', 'cal', 'video', 'youtube', 'tutorial'],
    relatedCommands: ['UNITS', 'UNITSWITCH', 'CAL'],
    articleIds: ['getting-started-overview', 'coordinates-input'],
  }),
  /*#__PURE__*/ makeVideo({
    slug: 'nest',
    academyCommand: 'NEST',
    category: 'files-plot',
    title: 'Nest Parts on One Sheet and Cut Less Scrap',
    summary: 'Pack parts onto a sheet with minimal scrap using 2D Nesting (NEST) on the Output tab, check sheet utilization, and export a clean DXF.',
    duration: '1:13',
    langNote: 'Audio + subtitles in 9 languages',
    keywords: ['nest', 'nesting', 'sheet', 'scrap', 'cnc', 'laser', 'wood', 'dxf', 'pack', 'video', 'youtube', 'tutorial'],
    relatedCommands: ['NEST'],
    articleIds: ['2d-sheet-nesting'],
  }),
  /*#__PURE__*/ makeVideo({
    slug: 'deep-nestdeep',
    category: 'files-plot',
    title: '2D Nesting in Depth — Sheet Size, Gap, Rotation and DXF',
    summary: 'Walk through a multi-part workshop nesting job step by step: selection, open outlines, quantities, sheet size, gap and margin, grain rotation, and clean DXF export.',
    duration: '3:28',
    langNote: 'Audio + subtitles in 9 languages',
    keywords: ['nest', 'nesting', 'deep', 'grain', 'rotation', 'gap', 'margin', 'quantities', 'sheet', 'cnc', 'dxf', 'video', 'youtube', 'tutorial'],
    relatedCommands: ['NEST'],
    articleIds: ['2d-sheet-nesting'],
  }),
  /*#__PURE__*/ makeVideo({
    slug: 'poweredit',
    category: 'editing',
    title: 'Clean Up a Supplier DXF with Power Edit Tools',
    summary: 'Use Home → Modify → Calibrate Scale (CALIBRATE) to set a known distance in a supplier DXF. The Power Edit tab also offers SIMPLIFYCURVES for jagged PDF curves and SLOT for a missing mounting slot.',
    duration: '1:19',
    langNote: 'Audio + subtitles in 9 languages',
    keywords: ['power edit', 'poweredit', 'calibrate', 'simplifycurves', 'slot', 'cleanup', 'supplier', 'dxf', 'video', 'youtube', 'tutorial'],
    relatedCommands: ['CALIBRATE', 'SIMPLIFYCURVES', 'SLOT'],
    articleIds: ['power-edit-tools', 'editing-modifying'],
    requiresFeatures: ['power_edit_tools'],
  }),
  /*#__PURE__*/ makeVideo({
    slug: 'xref',
    category: 'layers-blocks',
    title: 'Edit Blocks & Attach XREFs',
    summary: 'Edit every copy of a block in place with BEDIT, update a single attribute with ATTEDIT, attach an external floor plan with XATTACH, and clip it cleanly with XCLIP.',
    duration: '1:18',
    langNote: 'Audio + subtitles in 9 languages',
    keywords: ['block', 'bedit', 'attedit', 'attribute', 'xref', 'xattach', 'xclip', 'reference', 'video', 'youtube', 'tutorial'],
    relatedCommands: ['BEDIT', 'ATTEDIT', 'XATTACH', 'XCLIP'],
    articleIds: ['blocks-xrefs'],
    requiresFeatures: ['advanced_blocks_xref'],
  }),
  /*#__PURE__*/ makeVideo({
    slug: 'engrave',
    category: 'files-plot',
    title: 'Batch-Engrave Part Names from Filenames on DXF Parts',
    summary: 'Strip job and year prefixes from DXF filenames with trim rules, check the auto-fitted single-line text in the fullscreen before/after slider, adjust the height per part, and export every DXF with an ENGRAVE layer using ENGRAVETEXT.',
    duration: '0:47',
    langNote: 'Audio in 4 languages + subtitles in 19',
    keywords: ['engrave', 'engravetext', 'part name', 'filename', 'trim', 'batch', 'stroke font', 'laser', 'dxf', 'video', 'youtube', 'tutorial'],
    relatedCommands: ['ENGRAVETEXT'],
    articleIds: ['engrave-file-name'],
    requiresFeatures: ['dxf_engrave_filename'],
  }),
  /*#__PURE__*/ makeVideo({
    slug: 'sheets',
    category: 'files-plot',
    title: 'Paper Space Sheets and PDF',
    summary: 'Create a clean 1:50 Paper Space sheet with LAYOUT, place viewports with MVIEW, hide layers per viewport with VPLAYER, and export with PUBLISH.',
    duration: '1:13',
    langNote: 'Audio + subtitles in 9 languages',
    keywords: ['sheets', 'paper space', 'layout', 'mview', 'viewport', 'vplayer', 'publish', 'pdf', 'video', 'youtube', 'tutorial'],
    relatedCommands: ['LAYOUT', 'MVIEW', 'VPLAYER', 'PUBLISH'],
    articleIds: ['sheets-publish-package', 'layouts-plotting-pdf'],
    requiresFeatures: ['sheets_publish_packaging'],
  }),
  /*#__PURE__*/ makeVideo({
    slug: 'parametric',
    category: 'drafting',
    title: 'Parametric 2D Constraints',
    summary: 'Resize a part without breaking its corners or hole alignment using GEOMCONSTRAINT, driving dimensions with DCDISTANCE, and live variables in PARAMETERS.',
    duration: '1:14',
    langNote: 'Audio + subtitles in 9 languages',
    keywords: ['parametric', 'constraints', 'geomconstraint', 'dcdistance', 'parameters', 'dimensions', 'solver', 'video', 'youtube', 'tutorial'],
    relatedCommands: ['GEOMCONSTRAINT', 'DCDISTANCE', 'PARAMETERS'],
    articleIds: ['parametric-constraints', 'dynamic-parametric-constraints'],
    requiresFeatures: ['parametric_constraints'],
  }),
  /*#__PURE__*/ makeVideo({
    slug: 'compare',
    category: 'layers-blocks',
    title: 'Compare Revisions & Parts List',
    summary: 'Spot removed, added and moved geometry between revisions with DWGCOMPARE, count blocks with COUNT, and export a parts list / BOM with DATAEXTRACTION.',
    duration: '1:11',
    langNote: 'Audio + subtitles in 9 languages',
    keywords: ['compare', 'dwgcompare', 'revision', 'diff', 'count', 'bom', 'parts list', 'dataextraction', 'video', 'youtube', 'tutorial'],
    relatedCommands: ['DWGCOMPARE', 'COUNT', 'DATAEXTRACTION'],
    articleIds: ['compare-bom-review'],
    requiresFeatures: ['compare_data_qa'],
  }),
  /*#__PURE__*/ makeVideo({
    slug: 'symbols',
    category: 'layers-blocks',
    title: 'Symbol Library, Smart Wall Openings and Wires',
    summary: 'Stamp scaled doors and symbols from the docked TOOLPALETTES library, cut smart WALLOPENING doors that move with the block, and route live WIRECONNECT wires.',
    duration: '1:26',
    langNote: 'Audio + subtitles in 9 languages',
    keywords: ['symbols', 'symbol library', 'toolpalettes', 'wallopening', 'door', 'wireconnect', 'electrical', 'architecture', 'video', 'youtube', 'tutorial'],
    relatedCommands: ['TOOLPALETTES', 'WALLOPENING', 'WIRECONNECT'],
    articleIds: ['symbol-library-domain-tools'],
    requiresFeatures: ['symbol_library'],
  }),
  /*#__PURE__*/ makeVideo({
    slug: 'regions',
    category: 'drafting',
    title: '2D Booleans, SuperHatch & Blend',
    summary: 'Combine and subtract shapes with REGION and SUBTRACT, count paving tiles with SUPERHATCH, add smooth GRADIENT fills, and join curved paths with BLEND.',
    duration: '1:29',
    langNote: 'Audio + subtitles in 9 languages',
    keywords: ['regions', 'boolean', 'union', 'subtract', 'intersect', 'superhatch', 'gradient', 'blend', 'curves', 'video', 'youtube', 'tutorial'],
    relatedCommands: ['REGION', 'SUBTRACT', 'SUPERHATCH', 'GRADIENT', 'BLEND'],
    articleIds: ['regions-fills-curves'],
    requiresFeatures: ['regions_boolean_curves'],
  }),
  /*#__PURE__*/ makeVideo({
    slug: 'ailaser',
    category: 'files-plot',
    title: 'Fix Illustrator (.ai) Files for Laser Cutting in 1 Click',
    summary: 'Import Adobe Illustrator (.ai) files with AIIMPORT and prepare laser-ready CUT, SCORE and ENGRAVE output in AILASER: close micro-gaps, fix overlaps, add 2 mm stencil bridges and compare before/after in fullscreen.',
    duration: '0:52',
    langNote: 'Audio in 4 languages + subtitles in 19',
    keywords: ['ai', 'illustrator', 'aiimport', 'ailaser', 'laser', 'stencil', 'bridge', 'cut', 'score', 'engrave', 'dxf', 'svg', 'video', 'youtube', 'tutorial'],
    relatedCommands: ['AIIMPORT', 'AILASER'],
    articleIds: ['ai-to-laser-studio'],
    requiresFeatures: ['ai_laser_studio'],
  }),
  /*#__PURE__*/ makeVideo({
    slug: 'splitparts',
    category: 'files-plot',
    title: 'Split One Multi-Part DXF Sheet Into Part Files',
    summary: 'Group outer contours with their inner holes, move material and quantity text into DXF properties, and export individual part files plus a CSV BOM with SPLITPARTS.',
    duration: '1:15',
    langNote: 'Audio + subtitles in 9 languages',
    keywords: ['split', 'splitparts', 'multi-part', 'sheet', 'bom', 'zip', 'dxf', 'laser', 'video', 'youtube', 'tutorial'],
    relatedCommands: ['SPLITPARTS'],
    articleIds: ['split-parts-to-files'],
    requiresFeatures: ['split_parts'],
  }),
  /*#__PURE__*/ makeVideo({
    slug: 'cam',
    category: 'files-plot',
    title: 'CNC Dogbones, Kerf Offset, Cut List and G-Code',
    summary: 'Add inside corner reliefs with DOGBONE, offset contours with KERFCOMP, generate a panel CUTLIST, and export 2D GRBL G-code with holding tabs via GCODEOUT.',
    duration: '1:33',
    langNote: 'Audio + subtitles in 9 languages',
    keywords: ['cam', 'cnc', 'dogbone', 'kerf', 'kerfcomp', 'cutlist', 'gcode', 'gcodeout', 'grbl', 'router', 'video', 'youtube', 'tutorial'],
    relatedCommands: ['DOGBONE', 'KERFCOMP', 'CUTLIST', 'GCODEOUT'],
    articleIds: ['cnc-cam-workflow'],
    requiresFeatures: ['cam_nesting'],
  }),
  /*#__PURE__*/ makeVideo({
    slug: 'scripts',
    category: 'desktop-tips',
    title: 'LISP, Scripts & JS Macros',
    summary: 'Automate repetitive 2D CAD steps with CAD LISP (APPLOAD), command scripts (SCRIPT), isolated JavaScript macros (JSRUN), and custom shortcuts (ALIASEDIT).',
    duration: '1:26',
    langNote: 'Audio + subtitles in 9 languages',
    keywords: ['lisp', 'appload', 'script', 'scripts', 'jsrun', 'javascript', 'macro', 'aliasedit', 'automation', 'video', 'youtube', 'tutorial'],
    relatedCommands: ['APPLOAD', 'SCRIPT', 'JSRUN', 'ALIASEDIT'],
    articleIds: ['scripting-automation'],
    requiresFeatures: ['automation_scripting'],
  }),
  /*#__PURE__*/ makeVideo({
    slug: 'laserclean',
    category: 'files-plot',
    title: 'Batch-Clean Customer DXF Files for Laser Cutting',
    summary: 'Strip title blocks, dimensions, bend lines, and non-cut layers across a whole batch of DXF/DWG drawings with before/after review using LASERCLEAN.',
    duration: '0:48',
    langNote: 'Audio in 4 languages + subtitles in 19',
    keywords: ['laser', 'laserclean', 'cleanup', 'batch', 'title block', 'bend lines', 'dxf', 'video', 'youtube', 'tutorial'],
    relatedCommands: ['LASERCLEAN'],
    articleIds: ['dxf-laser-cleanup'],
    requiresFeatures: ['dxf_laser_cleanup'],
  }),
  // Command and task films kept in helpVideoCatalog.ts (in sync with website/content/youtube.json).
  ...HELP_COMMAND_VIDEO_SPECS.map(makeVideo),
  ...HELP_WORKFLOW_VIDEO_SPECS.map(makeVideo),
  ...HELP_TASK_VIDEO_SPECS.map(makeVideo),
];

export const HELP_SHORTCUTS: readonly HelpShortcut[] = [
  { keys: 'F1', action: 'Open Searchable Help Center', context: 'Global', keywords: ['help', 'manual', 'docs', 'search'] },
  { keys: 'F2', action: 'Toggle Expanded Command History Window (TEXTSCR / GRAPHSCR)', context: 'Global', keywords: ['history', 'log', 'command', 'textscr', 'graphscr', 'console', 'f2'] },
  { keys: 'F3', action: 'Toggle 2D Object Snap (OSNAP)', context: 'Drafting', keywords: ['osnap', 'snap', 'endpoint', 'midpoint'] },
  { keys: 'F5 / Ctrl+E', action: 'Cycle Isometric Plane (Top / Right / Left)', context: 'Drafting', keywords: ['isoplane', 'isometric'] },
  { keys: 'F6', action: 'Toggle Dynamic Live Constraints (CONSTR)', context: 'Drafting', keywords: ['constraint', 'parametric', 'infer', 'constr'] },
  { keys: 'F7', action: 'Toggle Drawing Grid Display', context: 'Drafting', keywords: ['grid'] },
  { keys: 'F8', action: 'Toggle Ortho 90° Lock', context: 'Drafting', keywords: ['ortho', 'straight', 'perpendicular'] },
  { keys: 'F9', action: 'Toggle Grid Snap', context: 'Drafting', keywords: ['snap', 'grid'] },
  { keys: 'F10', action: 'Toggle Polar Tracking Angles', context: 'Drafting', keywords: ['polar', 'angle', 'tracking'] },
  { keys: 'F11', action: 'Toggle Object Snap Tracking (OTRACK)', context: 'Drafting', keywords: ['otrack', 'alignment', 'guide'] },
  { keys: 'F12', action: 'Toggle Dynamic Input HUD near Crosshair', context: 'Drafting', keywords: ['dyn', 'dynamic', 'hud'] },
  { keys: 'Ctrl+N (App) / Alt+N (Web)', action: 'Create New Blank Drawing Tab', context: 'File', keywords: ['new', 'blank', 'tab', 'dwg', 'dxf'] },
  { keys: 'Ctrl+O', action: 'Open .DWG / .DXF / .F2D / .PDF File', context: 'File', keywords: ['open', 'import', 'load'] },
  { keys: 'Ctrl+S', action: 'Save Current Drawing (Active Format)', context: 'File', keywords: ['save', 'export'] },
  { keys: 'Ctrl+P', action: 'Open Plot / Vector PDF Dialog', context: 'Output', keywords: ['plot', 'print', 'pdf'] },
  { keys: 'Ctrl+Z / Ctrl+Y', action: 'Undo / Redo (Steps Undo Mid-Command)', context: 'Edit', keywords: ['undo', 'redo', 'history'] },
  { keys: 'Ctrl+C / Ctrl+V', action: 'Copy / Paste Selected Geometry', context: 'Edit', keywords: ['copy', 'paste', 'clipboard'] },
  { keys: 'Ctrl+A', action: 'Select All Visible Unlocked Entities', context: 'Selection', keywords: ['select', 'all'] },
  { keys: 'Delete', action: 'Erase Selected Entities', context: 'Edit', keywords: ['delete', 'erase', 'remove'] },
  { keys: 'Esc', action: 'Cancel Active Command / Clear Selection', context: 'Global', keywords: ['cancel', 'escape', 'stop', 'clear'] },
  { keys: 'Esc (in a side panel)', action: 'Close the focused panel without stopping the current command. After editing a field in Properties, use Ctrl+1.', context: 'Panels', keywords: ['close', 'panel', 'escape', 'quickcalc', 'layers', 'properties'] },
  { keys: 'Ctrl+1', action: 'Show / Hide Properties (focuses Properties when opening)', context: 'Panels', keywords: ['properties', 'panel', 'inspector'] },
  { keys: 'Arrow Keys / Home / End', action: 'Navigate Ribbon tabs, Drawing tabs, and open menus', context: 'Navigation', keywords: ['keyboard', 'tabs', 'menu', 'arrow', 'accessibility'] },
  { keys: 'Enter / Space', action: 'Confirm Input or Repeat Last Command', context: 'Command Line', keywords: ['confirm', 'repeat', 'enter', 'space'] },
  { keys: 'Scroll Wheel', action: 'Zoom In / Out Around Cursor', context: 'Mouse', keywords: ['zoom', 'wheel', 'mouse'] },
  { keys: 'Middle Mouse Drag', action: 'Pan Viewport Smoothly', context: 'Mouse', keywords: ['pan', 'move', 'middle', 'mouse'] },
  { keys: 'Double Middle-Click', action: 'Zoom Extents (Fit Entire Drawing)', context: 'Mouse', keywords: ['zoom', 'extents', 'fit', 'mouse'] },
  { keys: 'Right-Click', action: 'Finish Command or Open Context Menu', context: 'Mouse', keywords: ['context', 'menu', 'finish', 'mouse'] },
  { keys: 'Drag L→R / R→L', action: 'Blue Window Select / Green Crossing Select', context: 'Mouse', keywords: ['window', 'crossing', 'select', 'box'] },
];

/** Plain-language UI terms (not command names) that belong to a feature group. */
const HELP_FEATURE_TERMS: ReadonlyArray<{ pattern: RegExp; feature: FeatureGroupId }> = [
  { pattern: /\bCONSTR\b/, feature: 'parametric_constraints' },
  { pattern: /\bParametric (Ribbon )?tab\b/i, feature: 'parametric_constraints' },
  { pattern: /\bconstraints?\b/i, feature: 'parametric_constraints' },
  { pattern: /\blasso/i, feature: 'power_edit_tools' },
  { pattern: /\bLayer States\b/i, feature: 'sheets_publish_packaging' },
  { pattern: /\beTransmit\b/i, feature: 'sheets_publish_packaging' },
  { pattern: /\bLISP\b/, feature: 'automation_scripting' },
  { pattern: /Laser-Heal/i, feature: 'laser_heal' },
];

const RIBBON_TAB_LABELS: Record<string, string> = {
  home: 'Home',
  insert: 'Insert',
  annotate: 'Annotate',
  parametric: 'Parametric',
  view: 'View',
  tools: 'Tools',
  poweredit: 'Power Edit',
  output: 'Output',
};

const UPPERCASE_TOKEN_RE = /\b[A-Z][A-Z0-9]{1,}\b/g;

/** Returns true if a help sentence names a command, tab, or UI term that is hidden right now. */
export function helpTextMentionsHiddenFeature(text: string, showPreviewFeatures: boolean): boolean {
  if (showPreviewFeatures) return false;
  for (const token of text.match(UPPERCASE_TOKEN_RE) ?? []) {
    if (!isCommandVisibleInUi(token, false)) return true;
  }
  for (const term of HELP_FEATURE_TERMS) {
    if (term.pattern.test(text) && !isFeatureEnabled(term.feature, false)) return true;
  }
  if (/\bTools tab\b/i.test(text) && !getVisibleRibbonTabs(false).includes('tools')) return true;
  return false;
}

function adaptHelpLine(text: string, showPreviewFeatures: boolean): string {
  if (showPreviewFeatures) return text;
  const tabs = getVisibleRibbonTabs(false).map((t) => RIBBON_TAB_LABELS[t] ?? t);
  let out = text.replace(
    /\(Home, Insert, Annotate, Parametric, View, Tools, Power Edit, Output\)/,
    `(${tabs.join(', ')})`,
  );
  if (!isCommandVisibleInUi('ISOPLANE', false)) {
    out = out.replace(/, ISO\)/, ')');
  }
  return out;
}

/**
 * Help guides and shortcuts adapted to the active feature groups, so the Help Center never
 * names Preview tools, tabs, or toggles while Preview features are hidden.
 */
export function getVisibleHelpArticles(showPreviewFeatures: boolean): HelpArticle[] {
  if (showPreviewFeatures) return [...HELP_ARTICLES];
  const visible: HelpArticle[] = [];
  for (const art of HELP_ARTICLES) {
    if (art.requiresFeatures && !art.requiresFeatures.some((f) => isFeatureEnabled(f, false))) continue;
    const keep = (line: string) => !helpTextMentionsHiddenFeature(line, false);
    const steps = art.steps.map((l) => adaptHelpLine(l, false)).filter(keep);
    if (steps.length === 0) continue;
    const tips = art.tips?.map((l) => adaptHelpLine(l, false)).filter(keep);
    visible.push({
      ...art,
      title: art.coreTitle ?? art.title,
      summary: art.coreSummary ?? art.summary,
      steps,
      tips: tips && tips.length > 0 ? tips : undefined,
      relatedCommands: art.relatedCommands?.filter((c) => isCommandVisibleInUi(c, false)),
    });
  }
  return visible;
}

export function getLocalizedHelpCategoryLabels(lang: AppLanguage = 'en'): Record<HelpArticleCategory, string> {
  if (lang === 'en') return { ...HELP_CATEGORY_LABELS };
  const bundle = getLoadedHelpLocale(lang);
  const out = {} as Record<HelpArticleCategory, string>;
  for (const [k, v] of Object.entries(HELP_CATEGORY_LABELS) as Array<[HelpArticleCategory, string]>) {
    out[k] = bundle?.categoryLabels?.[k] ?? trUi(v, lang, 'helpCategory');
  }
  return out;
}

export function getLocalizedHelpQuickTopics(lang: AppLanguage = 'en'): readonly { query: string; label: string }[] {
  const bundle = lang === 'en' ? null : getLoadedHelpLocale(lang);
  return HELP_QUICK_TOPICS.map((topic) => ({
    query: topic,
    label: lang === 'en' ? topic : (bundle?.quickTopics?.[topic] ?? trUi(topic, lang, 'helpTopic')),
  }));
}

/**
 * Core mode drops English lines that name hidden features (getVisibleHelpArticles). A full translation
 * of the same lines is filtered with the same mask, so the localized guide keeps its language instead of
 * falling back to English because the line counts differ.
 */
function coreTranslatedLines(
  source: readonly string[] | undefined,
  translated: readonly string[] | undefined,
): readonly string[] | undefined {
  if (!source || !translated || translated.length !== source.length) return undefined;
  return translated.filter((_, i) => !helpTextMentionsHiddenFeature(adaptHelpLine(source[i], false), false));
}

const HELP_TAB_LIST_TABS = ['home', 'insert', 'annotate', 'parametric', 'view', 'tools', 'poweredit', 'output'] as const;
const LOCALIZED_TAB_LIST = /\((?:[^(),]+, ){4,}[^(),]+\)|（(?:[^（）、]+、){4,}[^（）、]+）/;

/**
 * The step that lists the Ribbon tabs names them as the app shows them in `lang` (getRibbonTabLabel), and only the
 * visible ones without Preview, as adaptHelpLine does in English (Power Edit included when it is shown). A Help
 * bundle's own list can lag behind the tab names.
 */
function localizeTabListStep(englishStep: string, step: string, lang: AppLanguage, showPreviewFeatures: boolean): string {
  if (!englishStep.startsWith('Switch Ribbon tabs (')) return step;
  const tabs = showPreviewFeatures ? HELP_TAB_LIST_TABS : getVisibleRibbonTabs(false);
  const labels = tabs.map((t) => getRibbonTabLabel(t, lang));
  return step.replace(LOCALIZED_TAB_LIST, (list) => (list.startsWith('（') ? `（${labels.join('、')}）` : `(${labels.join(', ')})`));
}

function localizeHelpArticle(art: HelpArticle, lang: AppLanguage, showPreviewFeatures: boolean): HelpArticle {
  if (lang === 'en') return art;
  if (!showPreviewFeatures) {
    const source = HELP_ARTICLES.find((a) => a.id === art.id);
    const tr = getLoadedHelpLocale(lang)?.articles?.[art.id];
    // The tab list step is localized first, while its English line still lines up with it.
    const trSteps = source && tr?.steps?.length === source.steps.length
      ? tr.steps.map((step, i) => localizeTabListStep(source.steps[i], step, lang, false))
      : tr?.steps;
    const steps = coreTranslatedLines(source?.steps, trSteps);
    const tips = coreTranslatedLines(source?.tips, tr?.tips);
    if (source && tr && (steps || tips)) {
      const localized = localizeHelpArticle(art, lang, true);
      return {
        ...localized,
        title: tr.coreTitle ?? localized.title,
        summary: tr.coreSummary ?? localized.summary,
        steps: derivedHelpSteps(art, lang) ?? steps ?? art.steps,
        tips: tips && tips.length > 0 ? tips : art.tips,
      };
    }
  }
  const bundle = getLoadedHelpLocale(lang);
  const tr: { title?: string; summary?: string; steps?: readonly string[]; tips?: readonly string[]; keywords?: readonly string[];
    categoryLabel?: string; coreTitle?: string; coreSummary?: string } | undefined =
    bundle?.articles?.[art.id] ?? art.inlineTranslations?.[lang];
  const catLabel = bundle?.categoryLabels?.[art.category] ?? tr?.categoryLabel ?? art.categoryLabel;
  const derivedSteps = derivedHelpSteps(art, lang);
  if (!tr) {
    if (derivedSteps) return { ...art, categoryLabel: catLabel, steps: derivedSteps };
    return catLabel !== art.categoryLabel ? { ...art, categoryLabel: catLabel } : art;
  }
  const title = !showPreviewFeatures && tr.coreTitle ? tr.coreTitle : (tr.title ?? art.title);
  const summary = !showPreviewFeatures && tr.coreSummary ? tr.coreSummary : (tr.summary ?? art.summary);
  // Keep original English keywords merged with localized keywords so bilingual search always hits!
  const mergedKeywords = tr.keywords && tr.keywords.length > 0
    ? [...tr.keywords, ...art.keywords]
    : art.keywords;
  return {
    ...art,
    categoryLabel: catLabel,
    title,
    summary,
    keywords: mergedKeywords,
    steps: derivedSteps ?? (tr.steps && tr.steps.length === art.steps.length
      ? tr.steps.map((step, i) => localizeTabListStep(art.steps[i], step, lang, showPreviewFeatures))
      : (tr.steps && showPreviewFeatures ? tr.steps : art.steps)),
    tips: tr.tips && art.tips && tr.tips.length === art.tips.length ? tr.tips : (tr.tips && showPreviewFeatures ? tr.tips : art.tips),
  };
}

function localizeHelpShortcut(sc: HelpShortcut, lang: AppLanguage): HelpShortcut {
  if (lang === 'en') return sc;
  const bundle = getLoadedHelpLocale(lang);
  const tr = bundle?.shortcuts?.[sc.keys];
  if (!tr) return sc;
  return {
    ...sc,
    keys: tr.keys ?? sc.keys,
    action: tr.action ?? sc.action,
    context: tr.context ?? sc.context,
    keywords: tr.keywords && tr.keywords.length > 0 ? [...tr.keywords, ...sc.keywords] : sc.keywords,
  };
}

function localizeHelpVideo(vid: HelpVideoTutorial, lang: AppLanguage): HelpVideoTutorial {
  if (lang === 'en') return vid;
  const bundle = getLoadedHelpLocale(lang);
  const tr = bundle?.videos?.[vid.slug];
  const catLabel = bundle?.categoryLabels?.[vid.category] ?? tr?.categoryLabel ?? vid.categoryLabel;
  // Films without a Help bundle entry (the YouTube guides in helpVideoCatalog.ts) take their title and
  // language note from the UI catalog. youtube.json keeps the English YouTube titles.
  const title = tr?.title ?? catalogVideoTitle(vid.title, lang);
  const langNote = tr?.langNote ?? (vid.langNote ? trUi(vid.langNote, lang, 'video') : vid.langNote);
  return {
    ...vid,
    categoryLabel: catLabel,
    title,
    // Films without a Help bundle entry take their summary from the UI catalog too (`video::<summary>`).
    summary: tr?.summary ?? trUi(vid.summary, lang, 'video'),
    langNote,
    keywords: tr?.keywords && tr.keywords.length > 0 ? [...tr.keywords, ...vid.keywords] : vid.keywords,
  };
}

const COMMAND_FILM_TITLE = /^How to Use ([A-Z0-9]+) \(([A-Z0-9]+)\)$/;

/** A film title from the UI catalog (`video::<title>`), with one template for the "How to Use LINE (L)" guides. */
function catalogVideoTitle(title: string, lang: AppLanguage): string {
  const m = COMMAND_FILM_TITLE.exec(title);
  return m ? trFmt('How to Use {command} ({alias})', { command: m[1], alias: m[2] }, lang, 'video') : trUi(title, lang, 'video');
}

export function getVisibleHelpShortcuts(showPreviewFeatures: boolean, lang: AppLanguage = 'en'): HelpShortcut[] {
  const base = showPreviewFeatures
    ? [...HELP_SHORTCUTS]
    : HELP_SHORTCUTS.filter(
        (sc) =>
          !helpTextMentionsHiddenFeature(sc.action, false) &&
          !helpTextMentionsHiddenFeature(sc.keywords.join(' ').toUpperCase(), false),
      );
  return lang === 'en' ? base : base.map((sc) => localizeHelpShortcut(sc, lang));
}

export function getVisibleHelpVideos(showPreviewFeatures: boolean, lang: AppLanguage = 'en'): HelpVideoTutorial[] {
  const base: HelpVideoTutorial[] = [];
  if (showPreviewFeatures) {
    base.push(...HELP_VIDEO_TUTORIALS);
  } else {
    for (const vid of HELP_VIDEO_TUTORIALS) {
      if (vid.requiresFeatures && !vid.requiresFeatures.some((f) => isFeatureEnabled(f, false))) continue;
      if (helpTextMentionsHiddenFeature(vid.title, false) || helpTextMentionsHiddenFeature(vid.summary, false)) continue;
      base.push({
        ...vid,
        relatedCommands: vid.relatedCommands.filter((c) => isCommandVisibleInUi(c, false)),
      });
    }
  }
  return lang === 'en' ? base : base.map((vid) => localizeHelpVideo(vid, lang));
}

export function getVideosForHelpArticle(
  articleId: string,
  showPreviewFeatures: boolean,
  lang: AppLanguage = 'en',
): HelpVideoTutorial[] {
  return getVisibleHelpVideos(showPreviewFeatures, lang).filter((v) => v.articleIds.includes(articleId));
}

function scoreTokens(
  tokens: string[],
  weightedFields: Array<{ text: string; weight: number }>,
  fold: (text: string) => string = foldSearchText,
): number {
  if (tokens.length === 0) return 1;
  tokens = tokens.map(fold).filter(Boolean);
  if (tokens.length === 0) return 1;
  const expanded = weightedFields.map((field) => ({
    variants: fold === foldSearchText ? foldSearchVariants(field.text) : [fold(field.text)],
    weight: field.weight,
  }));
  let total = 0;
  for (const tok of tokens) {
    let bestForToken = 0;
    for (const field of expanded) {
      for (const text of field.variants) {
        if (!text) continue;
        if (text === tok) {
          bestForToken = Math.max(bestForToken, field.weight * 3);
        } else if (text.startsWith(tok)) {
          bestForToken = Math.max(bestForToken, field.weight * 2);
        } else if (text.includes(tok)) {
          bestForToken = Math.max(bestForToken, field.weight);
        }
      }
    }
    if (bestForToken === 0) return 0; // All search words must match (AND search)
    total += bestForToken;
  }
  return total;
}

/**
 * Multi-word full-text search across English Help guides, CAD commands/aliases, and keyboard/mouse shortcuts.
 * Ranks exact command/title hits first so queries like "zoom extents", "save dwg", or "f8" jump straight to the answer.
 */
export function searchHelpContent(
  query: string,
  commands: readonly CommandMeta[],
  showPreviewFeatures = true,
  lang: AppLanguage = 'en',
): HelpSearchResults {
  const helpArticles = getVisibleHelpArticles(showPreviewFeatures).map((a) => {
    const article = localizeHelpArticle(a, lang, showPreviewFeatures);
    const tip = studioTip(a.id, lang);
    return tip ? { ...article, tips: [...(article.tips ?? []), tip] } : article;
  });
  const helpVideos = getVisibleHelpVideos(showPreviewFeatures, lang);
  const helpShortcuts = getVisibleHelpShortcuts(showPreviewFeatures, lang);
  if (!showPreviewFeatures) {
    commands = commands.filter((c) => isCommandVisibleInUi(c.name, false));
  }
  const localizedCommands = lang === 'en' ? [...commands] : commands.map((c) => localizeCommandMeta(c, lang));
  const trimmed = query.trim();
  const tokens = trimmed
    .toLowerCase()
    .split(/[\s,/]+/)
    .filter((t) => t.length > 0);

  if (tokens.length === 0) {
    return {
      query: '',
      articles: [...helpArticles],
      videos: [...helpVideos],
      commands: localizedCommands,
      shortcuts: [...helpShortcuts],
      totalMatches: helpArticles.length + helpVideos.length + localizedCommands.length + helpShortcuts.length,
    };
  }

  const fold = foldSearchText;
  const scoredArticles: Array<{ item: HelpArticle; score: number }> = [];
  for (const art of helpArticles) {
    const score = scoreTokens(tokens, [
      { text: art.title.toLowerCase(), weight: 10 },
      { text: art.keywords.join(' ').toLowerCase(), weight: 7 },
      { text: (art.relatedCommands ?? []).join(' ').toLowerCase(), weight: 6 },
      { text: art.categoryLabel.toLowerCase(), weight: 5 },
      { text: art.summary.toLowerCase(), weight: 4 },
      { text: art.steps.join(' ').toLowerCase(), weight: 2 },
      { text: (art.tips ?? []).join(' ').toLowerCase(), weight: 2 },
    ], fold);
    if (score > 0) scoredArticles.push({ item: art, score });
  }
  scoredArticles.sort((a, b) => b.score - a.score);

  const scoredVideos: Array<{ item: HelpVideoTutorial; score: number; exactPhrase: boolean }> = [];
  const phrase = tokens.length > 1 ? fold(trimmed) : '';
  for (const vid of helpVideos) {
    const score = scoreTokens(tokens, [
      ...(vid.academyCommand ? [{ text: vid.academyCommand.toLowerCase(), weight: 12 }] : []),
      { text: vid.title.toLowerCase(), weight: 10 },
      { text: vid.keywords.join(' ').toLowerCase(), weight: 7 },
      ...vid.keywords.map((k) => ({ text: k.toLowerCase(), weight: 4 })),
      { text: vid.relatedCommands.join(' ').toLowerCase(), weight: 7 },
      { text: vid.categoryLabel.toLowerCase(), weight: 5 },
      { text: vid.summary.toLowerCase(), weight: 4 },
      { text: vid.slug.toLowerCase(), weight: 6 },
    ], fold);
    // An exact phrase ("layer state") is more specific than two partial hits in a command ("LAYERSTATE").
    if (score > 0) scoredVideos.push({ item: vid, score, exactPhrase: !!phrase && vid.keywords.some(k => fold(k) === phrase) });
  }
  scoredVideos.sort((a, b) => Number(b.exactPhrase) - Number(a.exactPhrase) || b.score - a.score);

  const scoredCommands: Array<{ item: CommandMeta; score: number }> = [];
  for (let i = 0; i < localizedCommands.length; i++) {
    const cmd = localizedCommands[i];
    const orig = commands[i];
    const aliasFields = cmd.aliases.map((a) => ({ text: a.toLowerCase(), weight: 11 }));
    const score = scoreTokens(tokens, [
      { text: cmd.name.toLowerCase(), weight: 12 },
      ...aliasFields,
      ...previousCommandLabels(cmd.name, lang).map(label => ({ text: label.toLowerCase(), weight: 8 })),
      { text: cmd.label.toLowerCase(), weight: 8 },
      { text: orig.label.toLowerCase(), weight: 7 },
      { text: cmd.category.toLowerCase(), weight: 4 },
      { text: cmd.description.toLowerCase(), weight: 3 },
      { text: orig.description.toLowerCase(), weight: 2 },
      { text: (cmd.shortcut ?? '').toLowerCase(), weight: 6 },
    ], fold);
    // Everyday words such as "make a line dashed" do not all appear in LINETYPE's own text: list it anyway,
    // as the Command Line does (linetypeWords.ts).
    if (score > 0) scoredCommands.push({ item: cmd, score });
    else if (orig.name === 'LINETYPE' && isLinetypeWord(trimmed, lang)) scoredCommands.push({ item: cmd, score: 1 });
  }
  scoredCommands.sort((a, b) => b.score - a.score);

  const scoredShortcuts: Array<{ item: HelpShortcut; score: number }> = [];
  for (const sc of helpShortcuts) {
    const score = scoreTokens(tokens, [
      { text: sc.keys.toLowerCase(), weight: 10 },
      { text: sc.action.toLowerCase(), weight: 8 },
      { text: sc.keywords.join(' ').toLowerCase(), weight: 6 },
      { text: sc.context.toLowerCase(), weight: 4 },
    ], fold);
    if (score > 0) scoredShortcuts.push({ item: sc, score });
  }
  scoredShortcuts.sort((a, b) => b.score - a.score);

  const articles = scoredArticles.map((x) => x.item);
  const videos = scoredVideos.map((x) => x.item);
  const matchedCommands = scoredCommands.map((x) => x.item);
  const shortcuts = scoredShortcuts.map((x) => x.item);

  return {
    query: trimmed,
    articles,
    videos,
    commands: matchedCommands,
    shortcuts,
    totalMatches: articles.length + videos.length + matchedCommands.length + shortcuts.length,
  };
}


// Added after translation and Core filtering to preserve the alignment of the existing translated steps.
const studioTips: Record<AppLanguage, [size: string, pan: string, shiftPan: string, full: string, print: string]> = {
  en: ['Double-click the title to maximize or restore this window. Its size is remembered. Wheel to zoom at the pointer.', 'Drag to pan.', 'Hold Shift and drag to pan.', 'F opens the full preview. Esc returns to the dialog.', 'Fit page shows the whole sheet. Preview zoom does not change the PDF or print scale.'],
  da: ['Dobbeltklik på titlen for at maksimere eller gendanne vinduet. Størrelsen huskes. Zoom med hjulet ved markøren.', 'Træk for at panorere.', 'Hold Shift nede, og træk for at panorere.', 'F viser eksemplet i fuldskærm. Esc går tilbage til dialogen.', 'Tilpas viser hele arket. Zoom ændrer hverken PDF eller udskriftsmålestok.'],
  de: ['Doppelklicken Sie zum Maximieren oder Wiederherstellen auf den Titel. Die Größe wird gespeichert. Zoomen Sie mit dem Mausrad am Zeiger.', 'Ziehen Sie zum Verschieben.', 'Halten Sie zum Verschieben die Umschalttaste (Shift) gedrückt und ziehen Sie die Maus.', 'F zeigt die Vorschau im Vollbild. Esc führt zurück zum Dialog.', 'Ganze Seite zeigt das Blatt. Der Zoom ändert weder PDF noch Druckmaßstab.'],
  es: ['Haga doble clic en el título para maximizar o restaurar la ventana. Se recuerda el tamaño. Use la rueda para ampliar donde apunta.', 'Arrastre para desplazar.', 'Mantenga pulsada la tecla Shift y arrastre para desplazar la vista.', 'F abre la vista a pantalla completa. Esc vuelve al diálogo.', 'Ajustar página muestra la hoja entera. El zoom no cambia el PDF ni la escala de impresión.'],
  fr: ['Double-cliquez sur le titre pour agrandir ou restaurer la fenêtre. La taille est mémorisée. Zoomez à la molette sous le pointeur.', 'Faites glisser pour déplacer la vue.', 'Maintenez la touche Shift enfoncée et faites glisser pour déplacer la vue.', 'F ouvre le plein écran. Échap revient à la boîte de dialogue.', 'Page entière affiche la feuille. Le zoom ne change ni le PDF ni l’échelle d’impression.'],
  it: ['Fai doppio clic sul titolo per ingrandire o ripristinare la finestra. La dimensione viene salvata. Usa la rotella per lo zoom sul puntatore.', 'Trascina per spostare la vista.', 'Tieni premuto Shift e trascina per spostare la vista.', 'F apre lo schermo intero. Esc torna alla finestra.', 'Adatta pagina mostra il foglio intero. Lo zoom non cambia il PDF o la scala di stampa.'],
  nl: ['Dubbelklik op de titel om het venster te maximaliseren of te herstellen. De grootte wordt onthouden. Zoom met het wiel bij de aanwijzer.', 'Sleep om te verschuiven.', 'Houd Shift ingedrukt en sleep om de weergave te verschuiven.', 'F opent het volledige scherm. Esc gaat terug naar het venster.', 'Pagina passend toont het hele blad. Zoomen verandert de PDF en de afdrukschaal niet.'],
  pl: ['Kliknij dwukrotnie tytuł, aby zmaksymalizować lub przywrócić okno. Rozmiar zostanie zapamiętany. Kółko powiększa widok przy wskaźniku.', 'Przeciągnij, aby przesunąć widok.', 'Przytrzymaj Shift i przeciągnij, aby przesunąć widok.', 'F włącza pełny ekran. Esc wraca do okna.', 'Dopasuj stronę pokazuje cały arkusz. Powiększenie nie zmienia pliku PDF ani skali wydruku.'],
  pt: ['Clique duas vezes no título para maximizar ou restaurar a janela. O tamanho fica guardado. Use a roda para ampliar no ponteiro.', 'Arraste para deslocar.', 'Mantenha Shift premida e arraste para deslocar a vista.', 'F abre o ecrã inteiro. Esc volta à janela.', 'Ajustar página mostra a folha inteira. O zoom não altera o PDF nem a escala de impressão.'],
  sv: ['Dubbelklicka på titeln för att maximera eller återställa fönstret. Storleken sparas. Zooma med hjulet vid pekaren.', 'Dra för att panorera.', 'Håll ned Shift och dra för att panorera.', 'F visar helskärm. Esc går tillbaka till dialogrutan.', 'Anpassa sidan visar hela arket. Zoom ändrar inte PDF eller utskriftsskala.'],
  no: ['Dobbeltklikk på tittelen for å maksimere eller gjenopprette vinduet. Størrelsen huskes. Zoom med hjulet ved pekeren.', 'Dra for å panorere.', 'Hold Shift nede og dra for å panorere.', 'F viser fullskjerm. Esc går tilbake til dialogen.', 'Tilpass side viser hele arket. Zoom endrer ikke PDF eller utskriftsmålestokk.'],
  tr: ['Pencereyi büyütmek veya geri yüklemek için başlığa çift tıklayın. Boyut kaydedilir. İşaretçide yakınlaştırmak için tekerleği kullanın.', 'Kaydırmak için sürükleyin.', 'Kaydırmak için Shift tuşunu basılı tutarak sürükleyin.', 'F tam ekranı açar. Esc iletişim kutusuna döner.', 'Sayfayı sığdır tüm sayfayı gösterir. Yakınlaştırma PDF veya baskı ölçeğini değiştirmez.'],
  zh: ['双击标题可最大化或还原窗口。窗口大小会被记住。滚动滚轮可在指针位置缩放。', '拖动可平移。', '按住 Shift 键并拖动可平移。', '按 F 全屏预览，按 Esc 返回对话框。', '适合页面可显示整张图纸。缩放不会改变 PDF 或打印比例。'],
};

function studioTip(id: string, lang: AppLanguage): string | undefined {
  const [size, pan, shiftPan, full, print] = studioTips[lang];
  switch (id) {
    case 'engrave-file-name': return [size, shiftPan, full].join(' ');
    case '2d-sheet-nesting': return size;
    case 'layouts-plotting-pdf': return [size, pan, full, print].join(' ');
    case 'finger-joint-box':
    case 'dimensions-annotation':
    case 'cnc-cam-workflow':
    case 'ai-to-laser-studio':
    case 'dxf-laser-cleanup': return [size, pan, full].join(' ');
  }
}
