// Cloudflare Pages Function: POST /api/track
// Consent-gated, first-party website analytics & opt-in in-app update statistics collector (Cloudflare Free Tier).
// Stores minimal anonymous event records in R2 (ANALYTICS_BUCKET / FEEDBACK_BUCKET under analytics/YYYY-MM-DD/HH/).
// Never stores IP addresses, raw User-Agent strings, city/GPS data, drawing data, or personal identifiers.

const MAX_BODY_BYTES = 2048;
const MAX_SUMMARY_BODY_BYTES = 4096;

const WEBSITE_EVENTS = new Set([
  'pageview',
  'cta_launch_app',
  'cta_download',
  'youtube_click',
  'lang_switch',
  'consent_accept',
]);

const APP_UPDATE_EVENTS = new Set([
  'app_update_started',
  'app_update_completed',
  'app_update_failed',
]);

// Optional, explicitly enabled metrics. Never mix survey responses with ordinary
// activity, site session, version, country or other client attributes.
const progressKeys = new Set((
  'monthly preview_week preview_month preview_initial friction start active weekly return_0 return_1 return_7 return_28 value_0 value_1 value_7 value_28 ' +
  'minutes min_5 min_30 min_60 min_120 heavy_week repeat_week first_week_repeat first_week_heavy ' +
  'result activated later first_5 first_15 first_30 first_plus areas_1 areas_2 areas_3 ' +
  'preview setup_done setup_skip blank sample own_file recovered chat mcp guide edit nesting laser plot compare exercise ' +
  'export_ok download_start export_cancel export_fail fail_dxf fail_dwg fail_pdf fail_other too_large ' +
  'web store desktop small medium large wide'
).split(' '));
const groupedKeys = new Set(['start','return_7','value_7','first_week_repeat','first_week_heavy']);
function cleanProgress(body,now,country) {
  const {day,startWeek,sector,purpose,counts,receipt}=body;
  const today=Math.floor(now.getTime()/86400000);
  if(body.schema!==1 || !Number.isInteger(day) || day>today || day<today-7 ||
    !Number.isInteger(startWeek)||startWeek<20000||startWeek>day||(startWeek+3)%7!==0||
    typeof receipt!=='string'||!/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(receipt)||
    !counts || typeof counts!=='object' || Array.isArray(counts)||!Object.keys(counts).length) return null;
  const base={event:'app_progress',schema:1,day,startWeek,counts};
  if(body.channel!==undefined){
    if(sector!==undefined||purpose!==undefined||typeof body.channel!=='string'||
      !(body.channel==='web'||ALLOWED_BUNDLE_KINDS.has(body.channel))||
      !Object.entries(counts).every(([k,n])=>['active','preview','friction','export_fail'].includes(k)&&Number.isSafeInteger(n)&&n>0&&n<=9999))return null;
    return {event:'app_progress',schema:1,day,counts,channel:body.channel,country};
  }
  if(sector!==undefined){
    if(!['building','design','metal','wood','electrical','landscape','education','other','unknown'].includes(sector))return null;
    if(purpose!==undefined){
      if(!['work','personal','study','mixed'].includes(purpose)||counts.answer!==1||Object.keys(counts).length!==1)return null;
      return {...base,sector,purpose};
    }
    if(sector==='unknown'||day-startWeek>19||!Object.entries(counts).every(([k,n])=>groupedKeys.has(k)&&n===1))return null;
    return {...base,sector};
  }
  if(purpose!==undefined||!Object.entries(counts).every(([k,n])=>progressKeys.has(k)&&Number.isInteger(n)&&n>0&&n<=(k==='minutes'?1440:9999)))return null;
  return base;
}

const APP_USAGE_EVENTS = new Set([
  'app_progress',
  'app_active_ping',
  'app_usage_summary',
]);

const APP_ALLOWED_EVENTS = new Set([
  ...APP_UPDATE_EVENTS,
  ...APP_USAGE_EVENTS,
]);

const ALLOWED_EVENTS = new Set([
  ...WEBSITE_EVENTS,
  ...APP_ALLOWED_EVENTS,
]);

const WEBSITE_ORIGINS = new Set([
  'https://desk2d.com',
  'https://www.desk2d.com',
]);

const APP_ONLY_ORIGINS = new Set([
  'https://app.desk2d.com',
  // Packaged Desk2D Tauri desktop app origins (Windows WebView2 & macOS/Linux WebKit)
  'http://tauri.localhost',
  'https://tauri.localhost',
  'tauri://localhost',
]);

const ALLOWED_TRIGGERS = new Set(['manual', 'auto']);
const ALLOWED_RUNTIMES = new Set(['tauri', 'web', 'desktop-loopback', 'unknown']);
const ALLOWED_BUNDLE_KINDS = new Set([
  'nsis',
  'msi',
  'dmg',
  'appimage',
  'deb',
  'msix',
  'portable',
  'pwa',
  'unknown',
]);
const ALLOWED_OS = new Set(['windows', 'macos', 'linux', 'ios', 'android', 'chromeos', 'unknown']);
const ALLOWED_ARCH = new Set(['x64', 'arm64', 'unknown']);
const ALLOWED_ERROR_CODES = new Set([
  'offline',
  'busy',
  'unsaved-work',
  'other-instances',
  'other-sessions',
  'instance-probe-failed',
  'sw-not-ready',
  'download-failed',
  'install-failed',
  'check-failed',
  'generic',
]);

const ALLOWED_USAGE_FEATURE_GROUPS = new Set([
  'core_drafting',
  'nesting_2d',
  'sheet_unfold',
  'nesting_remnant',
  'parametric_constraints',
  'sketch_dimensions',
  'cam_nesting',
  'split_parts',
  'symbol_library',
  'advanced_blocks_xref',
  'regions_boolean_curves',
  'annotation_styles_qa',
  'advanced_annotate_gdt',
  'automation_scripting',
  'experimental_ai',
  'compare_data_qa',
  'power_edit_tools',
  'sheets_publish_packaging',
  'dxf_engrave_filename',
  'view_drafting_aids',
  'dxf_laser_cleanup',
  'ai_laser',
  'ai_laser_studio',
  'academy_mode',
  'find_blocks',
  'laser_box_maker',
  'laser_heal',
]);

const ALLOWED_USAGE_OPEN_FORMATS = new Set([
  'dwg', 'dxf', 'f2d', 'dwt', 'f2dt', 'svg', 'pdf', 'ai', 'image', 'csv', 'other',
]);

const ALLOWED_USAGE_EXPORT_FORMATS = new Set([
  'dwg', 'dxf', 'f2d', 'dwt', 'svg', 'pdf', 'png', 'gcode', 'zip', 'csv', 'html', 'other',
]);

const ALLOWED_USAGE_HELP_ARTICLES = new Set([
  'getting-started-overview',
  'new-open-save',
  'navigation-zoom-pan',
  'selection-modes',
  'coordinates-input',
  'osnap-precision',
  'drawing-geometry',
  'regions-fills-curves',
  'editing-modifying',
  'layers-properties',
  'blocks-xrefs',
  'find-blocks',
  'symbol-library-domain-tools',
  'dimensions-annotation',
  'tables-formulas',
  'dimension-value-place',
  'parametric-constraints',
  'layouts-plotting-pdf',
  'sheets-publish-package',
  'scripting-automation',
  'scripts-console',
  'scripts-scr',
  'scripts-lisp',
  'scripts-js',
  'command-aliases',
  'compare-bom-review',
  'autosave-recovery',
  'desktop-associations-faq',
  'dynamic-parametric-constraints',
  'sketch-dimensions',
  '2d-sheet-nesting',
  'sheet-unfold',
  'nesting-remnant',
  'engrave-file-name',
  'finger-joint-box',
  'dxf-laser-cleanup',
  'cnc-cam-workflow',
  'v5-studio-production-tools',
  'split-parts-to-files',
  'power-edit-tools',
  'ai-to-laser-studio',
  'laser-heal',
  'ai-agent-connect',
  'scripts-ai',
  'academy-mode',
]);

const ALLOWED_USAGE_COMMANDS = new Set([
  '-LAYER', 'ACADEMY', 'AICHAT', 'AICONNECT', 'AIIMPORT', 'AILASER', 'AISCRIPT', 'ALIASEDIT', 'ALIGN', 'APPLOAD', 'ARC', 'ARCTEXT',
  'AREA', 'ARRAY', 'ARRAYEDIT', 'ATTDEF', 'ATTEDIT', 'ATTSYNC', 'AUDIT', 'AUTOCONSTRAINT',
  'AUTOWIRENUM', 'BATCHEXPORT', 'BCLOSE', 'BEDIT', 'BLEND', 'BLOCK', 'BOLTHOLES', 'BOUNDARY', 'BREAK',
  'BREAKATPOINT', 'BSAVE', 'BURST', 'CAL', 'CALIBRATE', 'CANNOSCALE', 'CENTERLINE', 'CENTERMARK',
  'CETRANSPARENCY', 'CHAMFER', 'CHECKUPDATE', 'CIRCLE', 'CLOSE', 'CLOSEALL', 'CLOSEOTHERS',
  'CONSTRAINTINFER', 'COPY', 'COPYCLIP', 'COUNT', 'CUTCLIP', 'CUTLIST', 'DATAEXTRACTION',
  'DATALINK', 'DCANGLE', 'DCDIAMETER', 'DCDISTANCE', 'DCHORIZ', 'DCRADIUS', 'DCVERT',
  'DEFAULTAPPS', 'DELCONSTRAINT', 'DIMALIGNED', 'DIMANGULAR', 'DIMARC', 'DIMAUTOSPACE',
  'DIMBASELINE', 'DIMBREAK', 'DIMCONSTRAINT', 'DIMCONTINUE', 'DIMDIAMETER', 'DIMINSPECT',
  'DIMJOGGED', 'DIMLINEAR', 'DIMORDINATE', 'DIMRADIUS', 'DIMSPACE', 'DIMSTYLE', 'DIST',
  'DIVIDE', 'DOFCHECK', 'DOGBONE', 'DONUT', 'DRAWORDER', 'DUPLICATETAB', 'DWGCOMPARE', 'DWGOUT',
  'DWGOUTMODERN', 'DXFOUT', 'DYNBLOCKEDITOR', 'DYNMODE', 'ELLIPSE', 'ELLIPSEARC', 'ENGRAVETEXT',
  'ERASE', 'ETRANSMIT', 'EXPLODE', 'EXPORTALLPDF', 'EXTEND', 'FEEDBACK', 'FENCE', 'FIELD',
  'FILLET', 'FILLETRAD', 'FIND', 'FINDBLOCKS', 'FINGERBOX', 'FLATTEN', 'GCCOINCIDENT', 'GCCOLLINEAR', 'GCCONCENTRIC',
  'GCEQUAL', 'GCFIX', 'GCHORIZONTAL', 'GCODEOUT', 'GCPARALLEL', 'GCPERPENDICULAR', 'GCSMOOTH',
  'GCSYMMETRIC', 'GCTANGENT', 'GCVERTICAL', 'GEAR', 'GEOMCONSTRAINT', 'GEOMDOCTOR', 'GOTOURL',
  'GRADIENT', 'GRANULARUNDO', 'GRAPHSCR', 'GRID', 'GROUP', 'HATCH', 'HATCHLEAKS', 'HELP',
  'HIDEOBJECTS', 'HPGAPTOL', 'ID', 'IMAGEATTACH', 'IMAGECLIP', 'IMAGETRACE', 'IMPORTPOINTS',
  'IMPORTREDLINES', 'INSERT', 'INTERSECT', 'ISOLATEOBJECTS', 'ISOPLANE', 'ISOPROJECT', 'JOIN',
  'JSRUN', 'KERFCOMP', 'LANGUAGE', 'LASERCLEAN', 'LASERHEAL', 'LASSO', 'LAYDEL', 'LAYER', 'LAYERSTATE',
  'LAYFRZ', 'LAYISO', 'LAYLCK', 'LAYMCUR', 'LAYMRG', 'LAYOFF', 'LAYON', 'LAYOUT', 'LAYTHW',
  'LAYULK', 'LAYUNISO', 'LEADER', 'LENGTHEN', 'LINE', 'LINETYPE', 'LISP_RUN', 'LIST', 'LWT', 'MATCHPROP',
  'MEASURE', 'MEASUREGEOM', 'MIDLINE', 'MIRROR', 'MLEADERALIGN', 'MLINE', 'MOVE', 'MSPACE',
  'MSTRETCH', 'MTEXT', 'MVIEW', 'NCOPY', 'NEST', 'NESTREMNANT', 'NEW', 'NORTHARROW', 'OFFSET', 'OOPS', 'OPTIONS',
  'ORTHO',
  'OSNAP', 'OTRACK', 'OVERKILL', 'PAGESETUP', 'PAN', 'PARAMETERS', 'PASTECLIP', 'PASTEORIG', 'PDFATTACH',
  'PDFCLIP', 'PDFIMPORT', 'PDMODE', 'PDSIZE', 'PEDIT', 'PERSISTSEL', 'PLACEBLOCK', 'PLINE', 'PLOT', 'PLOTSTYLE',
  'POINT', 'POLAR', 'POLYGON', 'PREEXPORTAUDIT', 'PROPERTIES', 'PSPACE', 'PUBLISH', 'PURE2D',
  'PURGE', 'QDIM', 'QSELECT', 'RAY', 'RECTANG', 'REDO', 'REGEN', 'REGION', 'RENAME', 'RENAMEANONBLOCKS',
  'RENAMEDWG', 'RESTORECORNER', 'REVCLOUD', 'REVERSE', 'ROOMTAG', 'ROTATE', 'SAVE', 'SAVEALL',
  'SAVEAS', 'SAVEGIT', 'SCALE', 'SCALEBAR', 'SCRIPT', 'SECTIONSTYLE', 'SELCLOSED', 'SELDUPLICATES', 'SELECT',
  'SELECTALL', 'SELECTSIMILAR', 'SELLAYER', 'SELOPENCRV', 'SELZERO', 'SHAREVIEWER', 'SHEETSET',
  'SIMPLIFYCURVES', 'SKETCH', 'SKETCHDIM', 'SLOT', 'SLOTEQUAL', 'SMARTDIM', 'SPELL', 'SPIRAL', 'SPLINE', 'SPLINECV',
  'SPLINEDIT', 'SPLITPARTS', 'STDPART', 'STRETCH', 'STROKEFONT', 'STYLE', 'SUBTRACT',
  'SUPERHATCH', 'SVGIMPORT', 'SVGOUT', 'SYMOFFSET', 'TABLE', 'TCASE', 'TCOUNT', 'TEMPLATE',
  'TEXT', 'TEXTSCR', 'TILEDPLOT', 'TOLERANCE', 'TOOLPALETTES', 'TRACE', 'TRIM', 'TXTEXP', 'UCS',
  'UNDO', 'UNFOLD', 'UNGROUP', 'UNION', 'UNISOLATEOBJECTS', 'UNITS', 'UNITSWITCH', 'VIEW', 'VPLAYER',
  'VPORTS', 'WALLOPENING', 'WBLOCK', 'WIPEOUT', 'WIRECONNECT', 'WIREREPORT', 'WORKSHEET',
  'XATTACH', 'XBIND', 'XCLIP', 'XLINE', 'XREF', 'ZA', 'ZE', 'ZOOM', 'ZW',
]);

const ALLOWED_USAGE_WORKFLOWS = new Set([
  'nesting', 'camStudio', 'laserClean', 'engrave', 'splitParts',
  'v4Studio', 'v5Studio', 'plot', 'batchExport', 'package',
  'compare', 'extract', 'block', 'insert', 'superhatch',
  'table', 'find', 'views', 'palettes', 'scripting', 'aiLaser',
]);

const ALLOWED_USAGE_FRICTION_KEYS = new Set([
  'import_failed_dwg',
  'import_failed_dxf',
  'import_failed_svg',
  'import_failed_pdf',
  'import_failed_other',
  'import_unsupported_type',
  'cli_unknown_cmd',
  'command_rejected',
]);

const ALLOWED_USAGE_INPUT_SOURCES = new Set(['ribbon', 'cli', 'shortcut', 'help', 'menu']);
// Academy Mode (F-061): turned on, chosen view, popped out by itself, opened by a click, Play, and a film that
// could not get its own window. Fixed words only: never a film, command or address.
const ALLOWED_USAGE_ACADEMY_KEYS = new Set(['on', 'dynamic', 'always', 'manual', 'popout', 'open', 'play', 'fallback']);
const ALLOWED_USAGE_THEMES = new Set(['dark', 'light']);
const ALLOWED_USAGE_UNITS = new Set(['mm', 'cm', 'm', 'in', 'ft']);
const ALLOWED_USAGE_SIZES = new Set(['empty', 'xs', 's', 'm', 'l', 'xl']);
const USAGE_MAP_CATEGORIES = ['g', 'c', 'of', 'ef', 'h', 'so', 'sd', 'se', 'in', 'ac'];
const MAX_USAGE_MAP_ENTRIES = 32;
const MAX_USAGE_COUNT = 99999;
const MAX_USAGE_SAMPLE = 999;
const MAX_USAGE_NEW_REACH = 64;
const USAGE_DAY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const MAX_USAGE_DAY_PAST_DAYS = 14;
const MAX_USAGE_DAY_FUTURE_DAYS = 1;

export const USAGE_SUMMARY_ALLOWLISTS = Object.freeze({
  g: ALLOWED_USAGE_FEATURE_GROUPS,
  c: ALLOWED_USAGE_COMMANDS,
  of: ALLOWED_USAGE_OPEN_FORMATS,
  ef: ALLOWED_USAGE_EXPORT_FORMATS,
  h: ALLOWED_USAGE_HELP_ARTICLES,
  so: ALLOWED_USAGE_WORKFLOWS,
  sd: ALLOWED_USAGE_WORKFLOWS,
  se: ALLOWED_USAGE_FRICTION_KEYS,
  in: ALLOWED_USAGE_INPUT_SOURCES,
  ac: ALLOWED_USAGE_ACADEMY_KEYS,
});

const STRICT_SEMVER_RE =
  /^[vV]?((?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*))*)?)(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;

function classifyOrigin(request, env) {
  const origin = request.headers.get('Origin');
  if (!origin) return { origin: null, kind: 'none' };
  if (WEBSITE_ORIGINS.has(origin)) return { origin, kind: 'website' };
  if (APP_ONLY_ORIGINS.has(origin)) return { origin, kind: 'app' };
  if (env?.ALLOW_LOCAL_DEV === 'true' && /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/i.test(origin)) {
    return { origin, kind: 'dev' };
  }
  return { origin: null, kind: 'disallowed' };
}

function headers(origin) {
  const h = new Headers({
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Vary': 'Origin',
  });
  if (origin) {
    h.set('Access-Control-Allow-Origin', origin);
    h.set('Access-Control-Allow-Methods', 'POST, OPTIONS');
    h.set('Access-Control-Allow-Headers', 'Content-Type');
    h.set('Access-Control-Max-Age', '86400');
  }
  return h;
}

function cleanPath(v) {
  const s = String(v || '/').trim();
  if (!s.startsWith('/')) return '/';
  return s.split('?')[0].split('#')[0].slice(0, 120) || '/';
}

function cleanLabel(v) {
  return String(v || '')
    .trim()
    .replace(/[^a-zA-Z0-9._:/ -]/g, '')
    .slice(0, 80);
}

function cleanReferrerHost(v) {
  const raw = String(v || '').trim();
  if (!raw) return '';
  try {
    const u = new URL(raw);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
    return u.hostname.toLowerCase().slice(0, 100);
  } catch {
    return '';
  }
}

function cleanSessionId(v) {
  const s = String(v || '').trim();
  return /^[a-f0-9]{8,32}$/i.test(s) ? s.toLowerCase() : '';
}

const ALLOWED_LANGS = new Set(['en', 'da', 'de', 'es', 'fr', 'it', 'nl', 'pl', 'pt', 'sv', 'no', 'tr', 'zh']);

function cleanLang(v) {
  const s = String(v || '').trim().toLowerCase();
  return ALLOWED_LANGS.has(s) ? s : '';
}

function cleanViewportBucket(w) {
  const n = Number(w);
  if (!Number.isFinite(n) || n <= 0) return 'unknown';
  if (n < 640) return 'mobile';
  if (n < 1024) return 'tablet';
  return 'desktop';
}

function cleanEnum(v, allowedSet, fallback = 'unknown') {
  const s = String(v || '').trim().toLowerCase();
  return allowedSet.has(s) ? s : fallback;
}

function cleanSemver(v) {
  if (typeof v !== 'string') return '';
  const trimmed = v.trim();
  if (!trimmed || trimmed.length > 64) return '';
  const m = STRICT_SEMVER_RE.exec(trimmed);
  if (!m) return '';
  return m[1].length <= 48 ? m[1] : '';
}

function cleanCountry(v) {
  const s = String(v || '').trim().toUpperCase();
  return /^[A-Z]{2}$/.test(s) ? s : '';
}

function cleanRegion(v) {
  if (v === null || v === undefined) return '';
  const s = String(v)
    .trim()
    .replace(/[^A-Za-z0-9 _-]/g, '')
    .replace(/\s+/g, ' ')
    .slice(0, 40);
  return s;
}

function cleanTimezone(v) {
  if (v === null || v === undefined) return '';
  const s = String(v).trim();
  if (!s || s.length > 64) return '';
  return /^[A-Za-z_]+(?:\/[A-Za-z0-9_+-]+){0,2}$/.test(s) ? s : '';
}

function isAllowedUsageKey(cat, key) {
  if (typeof key !== 'string' || !key || key.length > 40) return false;
  switch (cat) {
    case 'g':
      return ALLOWED_USAGE_FEATURE_GROUPS.has(key);
    case 'c':
      return ALLOWED_USAGE_COMMANDS.has(key);
    case 'of':
      return ALLOWED_USAGE_OPEN_FORMATS.has(key);
    case 'ef':
      return ALLOWED_USAGE_EXPORT_FORMATS.has(key);
    case 'h':
      return ALLOWED_USAGE_HELP_ARTICLES.has(key);
    case 'so':
    case 'sd':
      return ALLOWED_USAGE_WORKFLOWS.has(key);
    case 'se':
      return ALLOWED_USAGE_FRICTION_KEYS.has(key);
    case 'in':
      return ALLOWED_USAGE_INPUT_SOURCES.has(key);
    case 'ac':
      return ALLOWED_USAGE_ACADEMY_KEYS.has(key);
    default:
      return false;
  }
}

function cleanUsageCountMap(cat, raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const entries = [];
  for (const [k, v] of Object.entries(raw)) {
    if (!isAllowedUsageKey(cat, k)) continue;
    // Reject booleans, arrays, and strings (only strict finite positive numbers)
    if (typeof v !== 'number' || !Number.isFinite(v) || v < 1) continue;
    entries.push([k, Math.min(MAX_USAGE_COUNT, Math.floor(v))]);
  }
  if (entries.length === 0) return null;
  entries.sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  const out = Object.create(null);
  for (const [k, count] of entries.slice(0, MAX_USAGE_MAP_ENTRIES)) {
    out[k] = count;
  }
  return out;
}

function cleanUsageContext(raw) {
  const obj = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const sample = typeof obj.sample === 'number' && Number.isFinite(obj.sample) && obj.sample >= 1
    ? Math.min(MAX_USAGE_SAMPLE, Math.floor(obj.sample))
    : 0;
  return {
    preview: obj.preview === true,
    theme: cleanEnum(obj.theme, ALLOWED_USAGE_THEMES, 'dark'),
    units: cleanEnum(obj.units, ALLOWED_USAGE_UNITS, 'mm'),
    size: cleanEnum(obj.size, ALLOWED_USAGE_SIZES, 'empty'),
    sample,
  };
}

function cleanUsageDay(raw, serverUtcDay) {
  if (typeof raw !== 'string') return serverUtcDay;
  const trimmed = raw.trim();
  const m = USAGE_DAY_RE.exec(trimmed);
  if (!m) return serverUtcDay;
  const parsedMs = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  const check = new Date(parsedMs);
  if (Number.isNaN(parsedMs) || check.toISOString().slice(0, 10) !== trimmed) return serverUtcDay;
  const serverMs = Date.parse(`${serverUtcDay}T00:00:00.000Z`);
  const diffDays = Math.round((parsedMs - serverMs) / 86_400_000);
  if (diffDays < -MAX_USAGE_DAY_PAST_DAYS || diffDays > MAX_USAGE_DAY_FUTURE_DAYS) return serverUtcDay;
  return trimmed;
}

function cleanUsageNewReach(raw, summaryRecord) {
  if (!Array.isArray(raw)) return null;
  const seen = new Set();
  const out = [];
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const colon = item.indexOf(':');
    if (colon <= 0) continue;
    const cat = item.slice(0, colon);
    const key = item.slice(colon + 1);
    if (!USAGE_MAP_CATEGORIES.includes(cat)) continue;
    if (!isAllowedUsageKey(cat, key)) continue;
    // Only retain nr tokens whose key actually appears in the sanitized summaryRecord[cat]
    if (!summaryRecord[cat] || !Object.prototype.hasOwnProperty.call(summaryRecord[cat], key)) continue;
    const token = `${cat}:${key}`;
    if (seen.has(token)) continue;
    seen.add(token);
    out.push(token);
    if (out.length >= MAX_USAGE_NEW_REACH) break;
  }
  return out.length > 0 ? out : null;
}

export async function onRequestOptions({ request, env }) {
  const { origin, kind } = classifyOrigin(request, env);
  if (kind === 'disallowed' || !origin) return new Response(null, { status: 403, headers: headers(null) });
  return new Response(null, { status: 204, headers: headers(origin) });
}

export async function onRequestPost({ request, env }) {
  const { origin: validOrigin, kind: originKind } = classifyOrigin(request, env);
  if (originKind === 'disallowed') {
    return new Response(JSON.stringify({ ok: false, error: 'origin_not_allowed' }), {
      status: 403,
      headers: headers(null),
    });
  }

  const contentLength = Number(request.headers.get('Content-Length') || '0');
  if (contentLength > MAX_SUMMARY_BODY_BYTES) {
    return new Response(JSON.stringify({ ok: false, error: 'payload_too_large' }), {
      status: 413,
      headers: headers(validOrigin),
    });
  }

  let rawText = '';
  try {
    rawText = await request.text();
  } catch {
    return new Response(JSON.stringify({ ok: false, error: 'invalid_body' }), {
      status: 400,
      headers: headers(validOrigin),
    });
  }
  const rawBytes = new TextEncoder().encode(rawText).byteLength;
  if (rawBytes > MAX_SUMMARY_BODY_BYTES) {
    return new Response(JSON.stringify({ ok: false, error: 'payload_too_large' }), {
      status: 413,
      headers: headers(validOrigin),
    });
  }

  let body;
  try {
    body = JSON.parse(rawText);
  } catch {
    return new Response(JSON.stringify({ ok: false, error: 'invalid_json' }), {
      status: 400,
      headers: headers(validOrigin),
    });
  }

  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return new Response(JSON.stringify({ ok: false, error: 'invalid_json' }), {
      status: 400,
      headers: headers(validOrigin),
    });
  }

  const event = String(body.event || '').trim();
  if (!ALLOWED_EVENTS.has(event)) {
    return new Response(JSON.stringify({ ok: false, error: 'unsupported_event' }), {
      status: 400,
      headers: headers(validOrigin),
    });
  }

  if (event !== 'app_usage_summary' && rawBytes > MAX_BODY_BYTES) {
    return new Response(JSON.stringify({ ok: false, error: 'payload_too_large' }), {
      status: 413,
      headers: headers(validOrigin),
    });
  }

  // Enforce strict origin boundary: packaged Tauri / app-only origins may ONLY emit app telemetry events.
  if (originKind === 'app' && !APP_ALLOWED_EVENTS.has(event)) {
    return new Response(JSON.stringify({ ok: false, error: 'origin_not_allowed' }), {
      status: 403,
      headers: headers(null),
    });
  }

  const now = new Date();
  const iso = now.toISOString();
  const day = iso.slice(0, 10);
  const hour = iso.slice(11, 13);
  const country = cleanCountry(request.cf?.country || request.headers.get('CF-IPCountry'));

  const isActivePing = event === 'app_active_ping';
  const isUsageSummary = event === 'app_usage_summary';
  const isAppUsageEvent = APP_USAGE_EVENTS.has(event);

  if (isActivePing) {
    const newDay = body.newDay === true;
    const newWeek = body.newWeek === true;
    const newMonth = body.newMonth === true;
    if (!newDay && !newWeek && !newMonth) {
      return new Response(JSON.stringify({ ok: false, error: 'invalid_usage_ping' }), {
        status: 400,
        headers: headers(validOrigin),
      });
    }
  }

  let record;
  if(event==='app_progress') {
    record=cleanProgress(body,now,country);
    if(!record) return new Response(JSON.stringify({ok:false,error:'invalid_progress'}),{status:400,headers:headers(validOrigin)});
  } else if (isUsageSummary) {
    const cleanCtx = cleanUsageContext(body.ctx);
    const cont = body.cont === true;
    const summaryRecord = {
      ts: iso,
      day: cleanUsageDay(body.day, day),
      event,
      runtime: cleanEnum(body.runtime, ALLOWED_RUNTIMES, 'unknown'),
      os: cleanEnum(body.os, ALLOWED_OS, 'unknown'),
      version: cleanSemver(body.version),
      lang: cleanLang(body.lang),
      cont,
      ctx: cleanCtx,
    };
    let hasAnyMap = false;
    for (const cat of USAGE_MAP_CATEGORIES) {
      const cleaned = cleanUsageCountMap(cat, body[cat]);
      if (cleaned) {
        summaryRecord[cat] = cleaned;
        hasAnyMap = true;
      }
    }
    if (!hasAnyMap && cleanCtx.sample <= 0) {
      return new Response(JSON.stringify({ ok: false, error: 'invalid_usage_summary' }), {
        status: 400,
        headers: headers(validOrigin),
      });
    }
    if (cont) {
      const cleanNr = cleanUsageNewReach(body.nr, summaryRecord);
      if (cleanNr) summaryRecord.nr = cleanNr;
    }
    record = summaryRecord;
  } else if (isActivePing) {
    record = {
      ts: iso,
      event,
      newDay: body.newDay === true,
      newWeek: body.newWeek === true,
      newMonth: body.newMonth === true,
      runtime: cleanEnum(body.runtime, ALLOWED_RUNTIMES, 'unknown'),
      bundleKind: cleanEnum(body.bundleKind, ALLOWED_BUNDLE_KINDS, 'unknown'),
      os: cleanEnum(body.os, ALLOWED_OS, 'unknown'),
      arch: cleanEnum(body.arch, ALLOWED_ARCH, 'unknown'),
      version: cleanSemver(body.version),
      lang: cleanLang(body.lang),
      country,
    };
  } else if (APP_UPDATE_EVENTS.has(event)) {
    record = {
      ts: iso,
      event,
      trigger: cleanEnum(body.trigger, ALLOWED_TRIGGERS, 'unknown'),
      runtime: cleanEnum(body.runtime, ALLOWED_RUNTIMES, 'unknown'),
      bundleKind: cleanEnum(body.bundleKind, ALLOWED_BUNDLE_KINDS, 'unknown'),
      os: cleanEnum(body.os, ALLOWED_OS, 'unknown'),
      arch: cleanEnum(body.arch, ALLOWED_ARCH, 'unknown'),
      fromVersion: cleanSemver(body.fromVersion),
      toVersion: cleanSemver(body.toVersion),
      lang: cleanLang(body.lang),
      vp: cleanViewportBucket(body.vw),
      country,
      region: cleanRegion(request.cf?.regionCode || request.cf?.region),
      timezone: cleanTimezone(request.cf?.timezone),
      ...(event === 'app_update_failed'
        ? { errorCode: cleanEnum(body.errorCode, ALLOWED_ERROR_CODES, 'generic') }
        : {}),
    };
  } else {
    record = {
      ts: iso,
      event,
      path: cleanPath(body.path),
      lang: cleanLang(body.lang),
      label: cleanLabel(body.label),
      refHost: cleanReferrerHost(body.referrer),
      sid: cleanSessionId(body.sid),
      vp: cleanViewportBucket(body.vw),
      country,
    };
  }

  const bucket = env?.ANALYTICS_BUCKET || env?.FEEDBACK_BUCKET;
  if (bucket && typeof bucket.put === 'function') {
    const rand = (globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(16).slice(2)}`).replace(/[^a-z0-9-]/gi, '');
    const keyPrefix = isActivePing ? 'ping-' : isUsageSummary ? 'usage-' : '';
    const key = event==='app_progress' ? `analytics/${day}/00/progress-${body.receipt}.json` : `analytics/${day}/${hour}/${keyPrefix}${Date.now()}-${rand.slice(0, 12)}.json`;
    try {
      await bucket.put(key, JSON.stringify(record), {
        httpMetadata: { contentType: 'application/json; charset=utf-8' },
      });
    } catch {
      if (isAppUsageEvent) {
        // Return a retryable 503 so clients do not permanently consume day/week/month period markers
        return new Response(JSON.stringify({ ok: false, error: 'storage_write_failed' }), {
          status: 503,
          headers: headers(validOrigin),
        });
      }
      // Never block or break website UX if R2 write fails transiently
    }
  } else if (isAppUsageEvent) {
    return new Response(JSON.stringify({ ok: false, error: 'storage_unavailable' }), {
      status: 503,
      headers: headers(validOrigin),
    });
  }

  return new Response(JSON.stringify({ ok: true }), {
    status: 202,
    headers: headers(validOrigin),
  });
}

export async function onRequest() {
  return new Response(JSON.stringify({ ok: false, error: 'method_not_allowed' }), {
    status: 405,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Allow': 'POST, OPTIONS',
      'Cache-Control': 'no-store',
    },
  });
}
