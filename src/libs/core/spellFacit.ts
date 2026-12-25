/**
 * Benchmark answer key (facit) for Desk2D Drawing Spell Checker (SPELL).
 *
 * Created before upgrading the dictionary (Step B) so before/after accuracy is
 * measured on the exact same words and typos:
 *  - 320 common English words from real technical/engineering drawing notes
 *  - 110 typical English spelling errors with expected corrections
 *  - CAD terms, command names, materials, measurements, part numbers & abbreviations
 */

export interface SpellTypoCase {
  typo: string;
  expected: readonly string[];
}

/**
 * Measured baseline of the original inline dictionary (~760 words + naive suffix stripping)
 * on this facit before any dictionary or algorithm changes (Step B):
 *  - Common technical-note words (495): 41 accepted (8.3%), 454 falsely flagged (91.7%)
 *  - Typical English typos (110): 104 caught (94.5%), 6 missed (Weldding, boltting, mountted, millling, cuting, deburrred);
 *    78/110 (70.9%) got the expected correction in suggestions (77/110 as #1), 26 caught typos had missing/wrong suggestions.
 *  - CAD/domain tokens (130): 65 accepted (50.0%), 65 falsely flagged (50.0%).
 */
export const SPELL_BASELINE_BEFORE_FIX = {
  commonWordsTotal: 495,
  commonWordsAccepted: 41,
  commonWordsFalsePositives: 454,
  typosTotal: 110,
  typosCaught: 104,
  typosMissed: ['Weldding', 'boltting', 'mountted', 'millling', 'cuting', 'deburrred'] as const,
  typosWithExpectedSuggestion: 78,
  typosWithExpectedTop1: 77,
  domainTokensTotal: 130,
  domainTokensAccepted: 65,
  domainTokensFalsePositives: 65,
} as const;

/** 320 everyday English words commonly used in technical drawing notes. */
export const FACIT_COMMON_TECHNICAL_WORDS: readonly string[] = [
  // K6 reported false positives
  'according', 'brushed', 'main', 'history', 'powder',
  // Finishes, coatings & surface treatments
  'coated', 'treatment', 'matte', 'gloss', 'satin', 'black', 'grey', 'gray', 'silver', 'blue',
  'green', 'yellow', 'orange', 'red', 'color', 'colour', 'degrease', 'prime', 'paint', 'epoxy',
  'polyester', 'urethane', 'enamel', 'lacquer', 'varnish', 'undercoat', 'topcoat', 'clearcoat', 'adhesion', 'hardness',
  'textured', 'smooth', 'wrinkle', 'metallic', 'opaque', 'translucent', 'transparent', 'frosted', 'sandblasted', 'mirrored',
  'reflective', 'conductive', 'insulating', 'resistant', 'blasted', 'washed', 'rinsed', 'dried', 'baked', 'cured',
  'annealed', 'hardened', 'tempered', 'quenched', 'carburized', 'nitrided', 'tumbled', 'pickled', 'oiled', 'waxed',
  // General drawing notes & instructions
  'notes', 'unless', 'otherwise', 'indicated', 'stated', 'permitted', 'prohibited', 'forbidden', 'optional', 'mandatory',
  'recommended', 'suggested', 'preferred', 'alternate', 'alternative', 'equivalent', 'similar', 'identical', 'opposite', 'reverse',
  'ensure', 'prevent', 'damage', 'sharp', 'burrs', 'clean', 'prior', 'subsequent', 'initial', 'primary',
  'secondary', 'auxiliary', 'spare', 'backup', 'reserve', 'temporary', 'permanent', 'removable', 'replaceable', 'movable',
  'portable', 'stationary', 'manual', 'automatic', 'remote', 'central', 'proposed', 'future', 'revised', 'modified',
  'updated', 'reviewed', 'designed', 'engineered', 'fabricated', 'assembled', 'commissioned', 'serviced', 'repaired', 'discarded',
  'recycled', 'stored', 'packed', 'shipped', 'delivered', 'accepted', 'rejected', 'quarantined', 'signed', 'verified',
  'released', 'obsolete', 'critical', 'important', 'caution', 'danger', 'notice', 'attention', 'remark', 'comment',
  // Project, QA, shipping & documentation
  'inspection', 'shipping', 'handling', 'packaging', 'delivery', 'vendor', 'supplier', 'customer', 'client', 'batch',
  'serial', 'code', 'stamp', 'sticker', 'barcode', 'certificate', 'warranty', 'guarantee', 'compliance', 'hazard',
  'overview', 'background', 'purpose', 'scope', 'method', 'process', 'instruction', 'guideline', 'handbook', 'catalog',
  'catalogue', 'brochure', 'datasheet', 'legend', 'index', 'callout', 'balloon', 'chart', 'graph', 'page',
  'piece', 'pieces', 'items', 'parts', 'changes', 'approval', 'request', 'confirm', 'confirmation', 'checked',
  // Mechanical parts & hardware
  'handle', 'knob', 'grip', 'wheel', 'crank', 'pedal', 'button', 'badge', 'plaque', 'nameplate',
  'spring', 'belt', 'chain', 'spindle', 'hub', 'drum', 'disc', 'disk', 'cone', 'sphere',
  'cube', 'prism', 'wedge', 'arm', 'link', 'elbow', 'tee', 'union', 'nipple', 'ferrule',
  'orifice', 'port', 'inlet', 'overflow', 'bypass', 'supply', 'exhaust', 'intake', 'suction', 'discharge',
  'filter', 'vessel', 'chamber', 'chassis', 'stand', 'support', 'boss', 'cavity', 'blind', 'key',
  'cord', 'switch', 'relay', 'sensor', 'hose', 'pipe', 'bar', 'ring', 'roller', 'guide',
  'rail', 'latch', 'swivel', 'slide', 'tighten', 'loosen', 'attach', 'fasten', 'unlock', 'balance',
  'calibrate', 'inspect', 'leak', 'visual', 'functional', 'thermal', 'optical', 'chemical', 'magnetic', 'static',
  // Geometry, shapes, sizes & spatial terms
  'thick', 'thin', 'wide', 'narrow', 'shallow', 'inner', 'upper', 'rear', 'plane', 'zone',
  'region', 'average', 'actual', 'target', 'margin', 'spacing', 'interference', 'fit', 'loose', 'tight',
  'shrink', 'angled', 'sloped', 'curved', 'oval', 'hexagonal', 'octagonal', 'triangular', 'conical', 'spherical',
  'solid', 'sealed', 'vented', 'shielded', 'grounded', 'isolated', 'protected', 'exposed', 'flush', 'proud',
  'recessed', 'protruding', 'overhanging', 'supported', 'suspended', 'cantilevered', 'anchored', 'bolted', 'pinned', 'glued',
  'pressed', 'tapered', 'stepped', 'flanged', 'ribbed', 'perforated', 'corrugated', 'fine', 'medium', 'heavy',
  'extra', 'compact', 'tall', 'quarter', 'triple', 'dual', 'neither', 'various', 'many', 'few',
  'least', 'greater', 'smaller', 'higher', 'among', 'behind', 'regarding', 'concerning', 'preceding', 'excluding',
  // Materials, media & environments
  'carbon', 'titanium', 'magnesium', 'plastic', 'nylon', 'silicone', 'foam', 'ceramic', 'paper', 'fabric',
  'leather', 'cork', 'stone', 'mortar', 'plaster', 'membrane', 'foil', 'tape', 'adhesive', 'lubricant',
  'oil', 'coolant', 'solvent', 'water', 'gas', 'steam', 'vacuum', 'ambient', 'indoor', 'outdoor',
  'marine', 'coastal', 'dry', 'wet', 'humid', 'hot', 'cold', 'warm', 'cool', 'freezing',
  'boiling', 'food', 'medical', 'industrial', 'commercial', 'residential', 'public', 'private', 'workshop', 'warehouse',
  // Measurements, physics & defects
  'rate', 'volume', 'mass', 'weight', 'density', 'force', 'stress', 'strain', 'moment', 'power',
  'energy', 'speed', 'velocity', 'frequency', 'voltage', 'resistance', 'capacity', 'rating', 'class', 'grade',
  'series', 'version', 'variant', 'custom', 'special', 'overall', 'net', 'gross', 'raw', 'semi',
  'allowance', 'shrinkage', 'camber', 'twist', 'warp', 'bow', 'distortion', 'cracking', 'porosity', 'spatter',
  'slag', 'rust', 'oxidation', 'staining', 'discoloration', 'scratch', 'dent', 'nick', 'burr', 'parting',
  'ejector', 'gate', 'runner', 'flame', 'retardant', 'pure', 'sterile', 'factory', 'plant', 'facility',
  'site', 'yard', 'dock', 'bay', 'aisle', 'space', 'exit', 'emergency', 'fire', 'smoke',
  'alarm', 'sprinkler', 'lighting', 'data', 'voice', 'network', 'board', 'box', 'tray', 'trap',
  'clock', 'timer', 'counter', 'display', 'screen', 'indicator', 'lamp', 'beacon', 'buzzer', 'horn',
];

/** 110 typical English spelling mistakes in technical notes with expected suggestions. */
export const FACIT_ENGLISH_TYPOS: readonly SpellTypoCase[] = [
  // K6 reported & classic doubled-consonant / workshop typos
  { typo: 'Weldding', expected: ['Welding'] },
  { typo: 'accordng', expected: ['according'] },
  { typo: 'egdes', expected: ['edges'] },
  { typo: 'mountng', expected: ['mounting'] },
  { typo: 'dimensons', expected: ['dimensions'] },
  { typo: 'brusheed', expected: ['brushed'] },
  { typo: 'poweder', expected: ['powder'] },
  { typo: 'histroy', expected: ['history'] },
  { typo: 'boltting', expected: ['bolting'] },
  { typo: 'bendding', expected: ['bending'] },
  { typo: 'grindding', expected: ['grinding'] },
  { typo: 'weldng', expected: ['welding'] },
  { typo: 'mountted', expected: ['mounted'] },
  { typo: 'tappping', expected: ['tapping'] },
  { typo: 'millling', expected: ['milling'] },
  // Common CAD / engineering note typos
  { typo: 'tolernace', expected: ['tolerance'] },
  { typo: 'alluminum', expected: ['aluminum', 'aluminium'] },
  { typo: 'stainles', expected: ['stainless'] },
  { typo: 'chamfr', expected: ['chamfer'] },
  { typo: 'thckness', expected: ['thickness'] },
  { typo: 'driling', expected: ['drilling'] },
  { typo: 'machinng', expected: ['machining'] },
  { typo: 'assemby', expected: ['assembly'] },
  { typo: 'specfication', expected: ['specification'] },
  { typo: 'requried', expected: ['required'] },
  { typo: 'approvd', expected: ['approved'] },
  { typo: 'checkd', expected: ['checked'] },
  { typo: 'revison', expected: ['revision'] },
  { typo: 'materail', expected: ['material'] },
  { typo: 'surfce', expected: ['surface'] },
  { typo: 'fnish', expected: ['finish'] },
  { typo: 'coatng', expected: ['coating'] },
  { typo: 'galvanizd', expected: ['galvanized'] },
  { typo: 'anodizd', expected: ['anodized'] },
  { typo: 'fastner', expected: ['fastener'] },
  { typo: 'brakcet', expected: ['bracket'] },
  { typo: 'flangge', expected: ['flange'] },
  { typo: 'gaskett', expected: ['gasket'] },
  { typo: 'washerr', expected: ['washer'] },
  { typo: 'boltng', expected: ['bolting'] },
  { typo: 'cuting', expected: ['cutting'] },
  { typo: 'paintng', expected: ['painting'] },
  { typo: 'polishd', expected: ['polished'] },
  { typo: 'deburrred', expected: ['deburred'] },
  { typo: 'clearnce', expected: ['clearance'] },
  { typo: 'allignment', expected: ['alignment'] },
  { typo: 'perpendcular', expected: ['perpendicular'] },
  { typo: 'paralel', expected: ['parallel'] },
  { typo: 'horzontal', expected: ['horizontal'] },
  { typo: 'vertcal', expected: ['vertical'] },
  { typo: 'diamter', expected: ['diameter'] },
  { typo: 'raduis', expected: ['radius'] },
  { typo: 'centrline', expected: ['centerline'] },
  { typo: 'symetry', expected: ['symmetry'] },
  { typo: 'concetric', expected: ['concentric'] },
  { typo: 'cylindrcal', expected: ['cylindrical'] },
  { typo: 'rectanglar', expected: ['rectangular'] },
  { typo: 'temprature', expected: ['temperature'] },
  { typo: 'presure', expected: ['pressure'] },
  { typo: 'electrcal', expected: ['electrical'] },
  { typo: 'hydralic', expected: ['hydraulic'] },
  { typo: 'pnumatic', expected: ['pneumatic'] },
  { typo: 'maintenace', expected: ['maintenance'] },
  { typo: 'instalation', expected: ['installation'] },
  { typo: 'inspecion', expected: ['inspection'] },
  { typo: 'manufactrer', expected: ['manufacturer'] },
  { typo: 'equipmnt', expected: ['equipment'] },
  { typo: 'structral', expected: ['structural'] },
  { typo: 'archtectural', expected: ['architectural'] },
  { typo: 'componnt', expected: ['component'] },
  { typo: 'enclosre', expected: ['enclosure'] },
  { typo: 'ventlation', expected: ['ventilation'] },
  { typo: 'insulaton', expected: ['insulation'] },
  { typo: 'connecton', expected: ['connection'] },
  { typo: 'operaton', expected: ['operation'] },
  { typo: 'procedre', expected: ['procedure'] },
  { typo: 'documnt', expected: ['document'] },
  { typo: 'drawng', expected: ['drawing'] },
  { typo: 'secton', expected: ['section'] },
  { typo: 'elevaton', expected: ['elevation'] },
  { typo: 'detial', expected: ['detail'] },
  { typo: 'schedle', expected: ['schedule'] },
  { typo: 'quantty', expected: ['quantity'] },
  { typo: 'standrd', expected: ['standard'] },
  { typo: 'minmum', expected: ['minimum'] },
  { typo: 'maxmum', expected: ['maximum'] },
  { typo: 'nomnal', expected: ['nominal'] },
  { typo: 'typcial', expected: ['typical'] },
  { typo: 'aproximate', expected: ['approximate'] },
  { typo: 'seperate', expected: ['separate'] },
  { typo: 'occurence', expected: ['occurrence'] },
  { typo: 'neccessary', expected: ['necessary'] },
  { typo: 'recieve', expected: ['receive'] },
  { typo: 'acheive', expected: ['achieve'] },
  { typo: 'beleive', expected: ['believe'] },
  { typo: 'untill', expected: ['until'] },
  { typo: 'refernce', expected: ['reference'] },
  { typo: 'availble', expected: ['available'] },
  { typo: 'compatble', expected: ['compatible'] },
  { typo: 'adjustble', expected: ['adjustable'] },
  { typo: 'removble', expected: ['removable'] },
  { typo: 'replaceble', expected: ['replaceable'] },
  { typo: 'protction', expected: ['protection'] },
  { typo: 'corosion', expected: ['corrosion'] },
  { typo: 'resitant', expected: ['resistant'] },
  { typo: 'waterprof', expected: ['waterproof'] },
  { typo: 'heatng', expected: ['heating'] },
  { typo: 'coolng', expected: ['cooling'] },
  { typo: 'shieldng', expected: ['shielding'] },
  { typo: 'groundng', expected: ['grounding'] },
];

/** CAD terms, command names, materials, measurements, part numbers and abbreviations that must NOT be flagged. */
export const FACIT_DOMAIN_EXCLUSIONS: readonly string[] = [
  // CAD command names (including K6-reported GRADIENT, SUPERHATCH, BLEND)
  'GRADIENT', 'SUPERHATCH', 'BLEND', 'MTEXT', 'DIMLINEAR', 'DIMALIGNED', 'DIMRADIUS', 'DIMJOGGED',
  'DIMSPACE', 'DIMBREAK', 'DIMINSPECT', 'MLEADERALIGN', 'OSNAP', 'OTRACK', 'PLINE', 'SPLINECV',
  'OVERKILL', 'WIPEOUT', 'REVCLOUD', 'TCOUNT', 'TCASE', 'XREF', 'WBLOCK', 'BEDIT', 'ATTSYNC',
  'SMARTDIM', 'BOLTHOLES', 'SKETCHDIM', 'DATALINK', 'STROKEFONT', 'FILLETRAD', 'SYMOFFSET',
  // Materials & standards
  'S235JR', 'S355J2', 'AISI304', 'AISI316L', 'EN10025', 'EN1090', '6061-T6', '5052-H32', '7075-T6',
  'PTFE', 'POM', 'HDPE', 'LDPE', 'EPDM', 'NBR', 'FKM', 'PEEK', 'UHMW', 'PA66', 'ABS', 'PMMA',
  'RAL9005', 'RAL7035', 'ISO2768', 'ISO9001', 'DIN912', 'DIN933', 'DIN125', 'ASME', 'ASTM',
  // Measurements & callouts
  '25mm', '12.5mm', '100cm', '4.5in', 'R420', 'R12.5', 'Ø12', 'M8x20', 'M10x1.5', '1:50',
  '±0.1mm', '45°', 'Ra3.2', 'Rz16', 'H7', 'g6', 'UNC', 'UNF', 'BSP', 'BSPP', 'BSPT', 'NPT',
  // Part numbers & codes
  'PN-4021A', 'DW-2026-01', 'SKF-6205', 'REV-B', 'POS-14', 'ASSY-0042', 'BOM-100', 'ITEM-07',
  // Abbreviations
  'TYP', 'MAX', 'MIN', 'REF', 'REQ', 'QTY', 'MAT', 'DWG', 'REV', 'THK', 'DIA', 'RAD', 'TOL',
  'NTS', 'UNO', 'CBORE', 'CSINK', 'SHCS', 'FHCS', 'BHCS', 'AWG', 'HVAC', 'BOM', 'CNC', 'EDM',
  'TIG', 'MIG', 'MAG', 'QC', 'QA', 'ISO', 'DIN', 'ANSI', 'JIS', 'UL', 'CE', 'IP65', 'NEMA',
];
