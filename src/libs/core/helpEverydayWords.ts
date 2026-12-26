import type { AppLanguage } from './i18n';

/**
 * Everyday words for F1 Help search: what people type when they do not know the CAD name.
 * Each entry is [phrase, commands]; the first command is the best answer, the rest are »Did you mean«.
 * A phrase matches the whole query, a whole-word part of it, or (from 3 letters) its beginning.
 *
 * Danish and English are filled in. The other languages have their slot so translators can add their
 * own words (groups are there in all 13); until then their users still find tools by
 * button text, name, command and description, and by the English words below.
 */
export type EverydayWordList = ReadonlyArray<readonly [string, readonly string[]]>;

const DA: EverydayWordList = [
  ['runde hjørner', ['FILLET', 'CHAMFER']],
  ['rundt hjørne', ['FILLET', 'CHAMFER']],
  ['afrund hjørne', ['FILLET', 'CHAMFER']],
  ['afrunde', ['FILLET']],
  ['bløde hjørner', ['FILLET']],
  ['skrå hjørne', ['CHAMFER', 'FILLET']],
  ['skære hjørne af', ['CHAMFER', 'FILLET']],
  ['fas', ['CHAMFER']],
  ['gem som dwg', ['SAVEAS', 'DWGOUT', 'SAVE']],
  ['gem dwg', ['SAVEAS', 'DWGOUT', 'SAVE']],
  ['gem som dxf', ['SAVEAS', 'DXFOUT']],
  ['gem som', ['SAVEAS', 'SAVE']],
  ['gem under nyt navn', ['SAVEAS']],
  ['gem en kopi', ['SAVEAS', 'DUPLICATETAB']],
  ['gem som pdf', ['PLOT', 'EXPORTALLPDF']],
  ['mål', ['DIMLINEAR', 'SMARTDIM', 'DIST']],
  ['målsæt', ['DIMLINEAR', 'SMARTDIM', 'DIMALIGNED']],
  ['målsætning', ['DIMLINEAR', 'SMARTDIM', 'DIMALIGNED']],
  ['sæt mål på', ['DIMLINEAR', 'SMARTDIM']],
  ['måle afstand', ['DIST', 'MEASUREGEOM']],
  ['mål afstand', ['DIST', 'MEASUREGEOM']],
  ['hvor langt', ['DIST', 'MEASUREGEOM']],
  ['hvor stort', ['AREA', 'DIST']],
  ['udskriv', ['PLOT', 'EXPORTALLPDF']],
  ['udskriv pdf', ['PLOT', 'EXPORTALLPDF']],
  ['print', ['PLOT']],
  ['lav pdf', ['PLOT', 'EXPORTALLPDF']],
  ['oprydning', ['PURGE', 'OVERKILL', 'LASERCLEAN']],
  ['ryd op', ['PURGE', 'OVERKILL', 'LASERCLEAN']],
  ['rydde op', ['PURGE', 'OVERKILL', 'LASERCLEAN']],
  ['fjern dubletter', ['OVERKILL', 'PURGE']],
  ['laser', ['DXFOUT', 'LASERCLEAN', 'NEST', 'AILASER']],
  ['laserskærer', ['DXFOUT', 'LASERCLEAN', 'NEST', 'AILASER']],
  ['laserskæring', ['DXFOUT', 'LASERCLEAN', 'NEST', 'AILASER']],
  ['klip', ['TRIM', 'EXTEND']],
  ['klip af', ['TRIM']],
  ['skær af', ['TRIM']],
  ['fjern stykke', ['TRIM', 'ERASE']],
  ['gør længere', ['EXTEND', 'LENGTHEN']],
  ['parallel linje', ['OFFSET']],
  ['parallel kopi', ['OFFSET']],
  ['slet', ['ERASE']],
  ['viskelæder', ['ERASE']],
  ['fortryd', ['UNDO']],
  ['skravér', ['HATCH']],
  ['udfyld', ['HATCH', 'GRADIENT']],
  ['fyld', ['HATCH', 'GRADIENT']],
  ['skriv tekst', ['TEXT', 'MTEXT']],
  ['spejlvend', ['MIRROR']],
  ['drej', ['ROTATE']],
  ['større', ['SCALE']],
  ['mindre', ['SCALE']],
  ['forstør', ['SCALE']],
  ['se hele tegningen', ['ZE']],
  ['vis alt', ['ZE']],
  ['firkant', ['RECTANG']],
  ['hul', ['CIRCLE', 'BOLTHOLES']],
  ['huller', ['BOLTHOLES', 'CIRCLE']],
  ['ny tegning', ['NEW']],
  ['åbn tegning', ['OPEN']],
  ['dør', ['TOOLPALETTES', 'WALLOPENING']],
  ['vindue', ['TOOLPALETTES', 'WALLOPENING']],
  ['væg', ['MLINE', 'WALLOPENING']],
  ['vægge', ['MLINE', 'WALLOPENING']],
  ['eksportér', ['DWGOUT', 'DXFOUT', 'PLOT']],
  ['billede', ['PNG', 'IMAGEATTACH']],
  // gruppe-navn-01: groups.
  ['gruppe', ['GROUP', 'UNGROUP']],
  ['grupper', ['GROUP', 'UNGROUP']],
  ['gruppér', ['GROUP']],
  ['gruppenavn', ['GROUP']],
  ['saml objekter', ['GROUP']],
];

const EN: EverydayWordList = [
  ['round corners', ['FILLET', 'CHAMFER']],
  ['round corner', ['FILLET', 'CHAMFER']],
  ['rounded corners', ['FILLET', 'CHAMFER']],
  ['round off', ['FILLET']],
  ['bevel', ['CHAMFER', 'FILLET']],
  ['cut corner', ['CHAMFER', 'FILLET']],
  ['save as dwg', ['SAVEAS', 'DWGOUT', 'SAVE']],
  ['save dwg', ['SAVEAS', 'DWGOUT', 'SAVE']],
  ['save as dxf', ['SAVEAS', 'DXFOUT']],
  ['save as', ['SAVEAS', 'SAVE']],
  ['save a copy', ['SAVEAS', 'DUPLICATETAB']],
  ['save as pdf', ['PLOT', 'EXPORTALLPDF']],
  ['dimension', ['DIMLINEAR', 'SMARTDIM', 'DIMALIGNED']],
  ['dimensions', ['DIMLINEAR', 'SMARTDIM', 'DIMALIGNED']],
  ['measure', ['DIMLINEAR', 'DIST', 'SMARTDIM']],
  ['measure distance', ['DIST', 'MEASUREGEOM']],
  ['how far', ['DIST', 'MEASUREGEOM']],
  ['how big', ['AREA', 'DIST']],
  ['print', ['PLOT', 'EXPORTALLPDF']],
  ['print pdf', ['PLOT', 'EXPORTALLPDF']],
  ['make pdf', ['PLOT', 'EXPORTALLPDF']],
  ['cleanup', ['PURGE', 'OVERKILL', 'LASERCLEAN']],
  ['clean up', ['PURGE', 'OVERKILL', 'LASERCLEAN']],
  ['remove duplicates', ['OVERKILL', 'PURGE']],
  ['laser', ['DXFOUT', 'LASERCLEAN', 'NEST', 'AILASER']],
  ['laser cutter', ['DXFOUT', 'LASERCLEAN', 'NEST', 'AILASER']],
  ['laser cutting', ['DXFOUT', 'LASERCLEAN', 'NEST', 'AILASER']],
  ['cut off', ['TRIM']],
  ['cut away', ['TRIM']],
  ['remove piece', ['TRIM', 'ERASE']],
  ['make longer', ['EXTEND', 'LENGTHEN']],
  ['parallel line', ['OFFSET']],
  ['parallel copy', ['OFFSET']],
  ['delete', ['ERASE']],
  ['remove', ['ERASE']],
  ['undo', ['UNDO']],
  ['fill', ['HATCH', 'GRADIENT']],
  ['write text', ['TEXT', 'MTEXT']],
  ['flip', ['MIRROR']],
  ['turn', ['ROTATE']],
  ['bigger', ['SCALE']],
  ['smaller', ['SCALE']],
  ['resize', ['SCALE']],
  ['see whole drawing', ['ZE']],
  ['zoom all', ['ZE']],
  ['fit to screen', ['ZE']],
  ['square', ['RECTANG']],
  ['box', ['RECTANG']],
  ['hole', ['CIRCLE', 'BOLTHOLES']],
  ['holes', ['BOLTHOLES', 'CIRCLE']],
  ['new drawing', ['NEW']],
  ['open drawing', ['OPEN']],
  ['door', ['TOOLPALETTES', 'WALLOPENING']],
  ['window', ['TOOLPALETTES', 'WALLOPENING']],
  ['wall', ['MLINE', 'WALLOPENING']],
  ['walls', ['MLINE', 'WALLOPENING']],
  ['export', ['DWGOUT', 'DXFOUT', 'PLOT']],
  ['picture', ['PNG', 'IMAGEATTACH']],
  // gruppe-navn-01: groups.
  ['group', ['GROUP', 'UNGROUP']],
  ['groups', ['GROUP', 'UNGROUP']],
  ['group name', ['GROUP']],
];

export const HELP_EVERYDAY_WORDS: Readonly<Record<AppLanguage, EverydayWordList>> = {
  en: EN,
  da: DA,
  de: [
    // gruppe-navn-01: groups.
    ['gruppe', ['GROUP', 'UNGROUP']],
    ['gruppen', ['GROUP', 'UNGROUP']],
    ['gruppieren', ['GROUP']],
  ],
  es: [
    // gruppe-navn-01: groups.
    ['grupo', ['GROUP', 'UNGROUP']],
    ['grupos', ['GROUP', 'UNGROUP']],
    ['agrupar', ['GROUP']],
  ],
  fr: [
    // gruppe-navn-01: groups.
    ['groupe', ['GROUP', 'UNGROUP']],
    ['groupes', ['GROUP', 'UNGROUP']],
    ['grouper', ['GROUP']],
  ],
  it: [
    // gruppe-navn-01: groups.
    ['gruppo', ['GROUP', 'UNGROUP']],
    ['gruppi', ['GROUP', 'UNGROUP']],
    ['raggruppa', ['GROUP']],
  ],
  nl: [
    // gruppe-navn-01: groups.
    ['groep', ['GROUP', 'UNGROUP']],
    ['groepen', ['GROUP', 'UNGROUP']],
    ['groeperen', ['GROUP']],
  ],
  pl: [
    // gruppe-navn-01: groups.
    ['grupa', ['GROUP', 'UNGROUP']],
    ['grupy', ['GROUP', 'UNGROUP']],
    ['grupuj', ['GROUP']],
  ],
  pt: [
    // gruppe-navn-01: groups.
    ['grupo', ['GROUP', 'UNGROUP']],
    ['grupos', ['GROUP', 'UNGROUP']],
    ['agrupar', ['GROUP']],
  ],
  sv: [
    // gruppe-navn-01: groups.
    ['grupp', ['GROUP', 'UNGROUP']],
    ['grupper', ['GROUP', 'UNGROUP']],
    ['gruppera', ['GROUP']],
  ],
  no: [
    // gruppe-navn-01: groups.
    ['gruppe', ['GROUP', 'UNGROUP']],
    ['grupper', ['GROUP', 'UNGROUP']],
  ],
  tr: [
    // gruppe-navn-01: groups.
    ['grup', ['GROUP', 'UNGROUP']],
    ['gruplar', ['GROUP', 'UNGROUP']],
    ['grupla', ['GROUP']],
  ],
  zh: [
    // gruppe-navn-01: groups.
    ['组', ['GROUP', 'UNGROUP']],
    ['编组', ['GROUP', 'UNGROUP']],
  ],
};
