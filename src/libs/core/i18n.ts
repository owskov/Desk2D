import type { PreferenceStorageLike } from './appPreferences';

export type AppLanguage = 'en' | 'da';

export const APP_LANGUAGE_STORAGE_KEY = 'desk2d_ui_language_v1';
export const DEFAULT_APP_LANGUAGE: AppLanguage = 'en';

export const UI_TRANSLATIONS: Record<AppLanguage, Record<string, string>> = {
  en: {
    'app.subtitle': '2D CAD Studio',
    'tab.home': 'Home',
    'tab.annotate': 'Annotate',
    'tab.parametric': 'Parametric',
    'tab.blocks': 'Blocks',
    'tab.view': 'View',
    'tab.manage': 'Manage',
    'tab.express': 'Express',
    'tab.file': 'File',
    'group.draw': 'Draw',
    'group.modify': 'Modify',
    'group.annotation': 'Annotation',
    'group.layers': 'Layers',
    'group.blocks': 'Blocks & XREF',
    'group.cam': 'CAM & Niche',
    'panel.layers': 'Layers',
    'panel.properties': 'Properties',
    'panel.noSelection': 'No objects selected',
    'cli.placeholder': 'Type command or coordinates (e.g. LINE, CIRCLE, @100,0, @50<45)...',
    'cli.ready': 'Command:',
    'cli.history.title': 'Command History (F2)',
    'cli.history.expand': 'Expand Command History (F2)',
    'cli.history.collapse': 'Collapse Command History (F2)',
    'cli.history.copy': 'Copy',
    'cli.history.copied': 'Copied',
    'cli.history.clear': 'Clear',
    'cli.history.empty': 'No command history yet.',
    'cli.hint.prefix': 'Type',
    'cli.hint.or': 'or',
    'cli.hint.tooltipPrefix': 'Command line',
    'settings.commandHints.title': 'Command & Ribbon Learning Hints',
    'settings.commandHints.desc': 'Highlight matching Ribbon icons when typing commands, and show command & alias tips (e.g. Line / L) in the Command Line when clicking tools.',
    'ribbon.customize.title': 'Customize Top Menu Tabs',
    'ribbon.customize.buttonTitle': 'Customize top menu tabs (show/hide)',
    'ribbon.customize.subtitle': 'Choose which tool tabs appear in the top menu bar. Commands always remain available in the Command Line.',
    'ribbon.customize.showAll': 'Show all',
    'ribbon.customize.lastTabHint': 'At least one tab must remain visible',
    'settings.ribbonTabs.title': 'Top Menu / Ribbon Tabs',
    'settings.ribbonTabs.desc': 'Turn individual tool tabs on or off in the top menu bar. Hidden tabs can still be accessed anytime via the Command Line or re-enabled here.',
    'status.model': 'Model',
    'status.grid': 'GRID',
    'status.snap': 'SNAP',
    'status.ortho': 'ORTHO',
    'status.polar': 'POLAR',
    'status.osnap': 'OSNAP',
    'status.otrack': 'OTRACK',
    'status.dyn': 'DYN',
    'status.lwt': 'LWT',
    'status.lang': 'Language',
    'dialog.close': 'Close dialog',
    'dialog.cancel': 'Cancel',
    'dialog.apply': 'Apply',
    'dialog.plot.title': 'Plot & Export Vector PDF',
    'dialog.plot.tiled': '1:1 Tiled / Poster Print (multi-sheet)',
    'dialog.plot.ocg': 'Include toggleable CAD Layers (PDF OCG)',
    'dialog.plot.pdfa': 'Archival Metadata (XMP + sRGB ICC)',
    'dialog.plot.overlap': 'Sheet Overlap (mm)',
    'dialog.plot.cropMarks': 'Registration & Cut Marks',
    'dialog.plot.download': 'Download Vector PDF',
    'dialog.imagetrace.title': 'Image Tracer — Raster to Vector (IMAGETRACE)',
    'dialog.points.title': 'Import ASCII / CSV Points (IMPORTPOINTS)',
    'dialog.sheetset.title': 'Multi-File Sheet Set Manager (SHEETSET)',
    'dialog.stdpart.title': 'ISO / DIN Standard Parts & Gears (STDPART)',
    'dialog.datalink.title': 'CSV / Excel Data Link (DATALINK)',
    'dialog.isoproj.title': '2D Isometric / Oblique / Cylinder Projection (ISOPROJECT)',
    'lang.switched': 'UI language switched to English (international CAD commands remain active).',
  },
  da: {
    'app.subtitle': '2D CAD-studie',
    'tab.home': 'Start',
    'tab.annotate': 'Annotation',
    'tab.parametric': 'Parametrisk',
    'tab.blocks': 'Blokke',
    'tab.view': 'Visning',
    'tab.manage': 'Styring',
    'tab.express': 'Ekspres',
    'tab.file': 'Filer',
    'group.draw': 'Tegn',
    'group.modify': 'Rediger',
    'group.annotation': 'Mål & Tekst',
    'group.layers': 'Lag',
    'group.blocks': 'Blokke & XREF',
    'group.cam': 'CAM & Niche',
    'panel.layers': 'Lagstyring',
    'panel.properties': 'Egenskaber',
    'panel.noSelection': 'Ingen objekter valgt',
    'cli.placeholder': 'Skriv kommando eller koordinater (f.eks. LINE, CIRCLE, @100,0, @50<45)...',
    'cli.ready': 'Kommando:',
    'cli.history.title': 'Kommandohistorik (F2)',
    'cli.history.expand': 'Udvid kommandohistorik (F2)',
    'cli.history.collapse': 'Skjul kommandohistorik (F2)',
    'cli.history.copy': 'Kopiér',
    'cli.history.copied': 'Kopieret',
    'cli.history.clear': 'Ryd',
    'cli.history.empty': 'Ingen kommandohistorik endnu.',
    'cli.hint.prefix': 'Skriv',
    'cli.hint.or': 'eller',
    'cli.hint.tooltipPrefix': 'Kommandolinje',
    'settings.commandHints.title': 'Kommando- og Ribbon-læringshints',
    'settings.commandHints.desc': 'Fremhæv matchende Ribbon-ikoner når du skriver kommandoer, og vis kommando- og aliastips (f.eks. Line / L) i kommandolinjen ved klik på værktøjer.',
    'ribbon.customize.title': 'Tilpas værktøjsmenuen i toppen',
    'ribbon.customize.buttonTitle': 'Tilpas topmenu-faner (tænd/sluk)',
    'ribbon.customize.subtitle': 'Tænd eller sluk for hvilke værktøjsfaner der vises i toppen. Alle kommandoer virker fortsat i kommandolinjen.',
    'ribbon.customize.showAll': 'Vis alle',
    'ribbon.customize.lastTabHint': 'Mindst én fane skal være synlig',
    'settings.ribbonTabs.title': 'Værktøjsmenu i toppen (faner)',
    'settings.ribbonTabs.desc': 'Tænd eller sluk for de enkelte værktøjsfaner i toppen. Skjulte faner kan stadig bruges via kommandolinjen eller slås til igen her.',
    'status.model': 'Model',
    'status.grid': 'GITTER',
    'status.snap': 'SNAP',
    'status.ortho': 'ORTO',
    'status.polar': 'POLAR',
    'status.osnap': 'OSNAP',
    'status.otrack': 'OTRACK',
    'status.dyn': 'DYN',
    'status.lwt': 'LWT',
    'status.lang': 'Sprog',
    'dialog.close': 'Luk dialog',
    'dialog.cancel': 'Annuller',
    'dialog.apply': 'Anvend',
    'dialog.plot.title': 'Plot & Eksportér Vektor-PDF',
    'dialog.plot.tiled': '1:1 Plakat- / Fliseprint (flere ark)',
    'dialog.plot.ocg': 'Medtag tænd/sluk CAD-lag (PDF OCG)',
    'dialog.plot.pdfa': 'Arkiv-metadata (XMP + sRGB ICC)',
    'dialog.plot.overlap': 'Ark-overlap (mm)',
    'dialog.plot.cropMarks': 'Pasmærker & skæremærker',
    'dialog.plot.download': 'Hent Vektor-PDF',
    'dialog.imagetrace.title': 'Billedsporing — Raster til Vektor (IMAGETRACE)',
    'dialog.points.title': 'Importér ASCII / CSV-punkter (IMPORTPOINTS)',
    'dialog.sheetset.title': 'Multi-fil Sheet Set Manager (SHEETSET)',
    'dialog.stdpart.title': 'ISO / DIN-normdele & Tandhjul (STDPART)',
    'dialog.datalink.title': 'CSV / Excel Data Link (DATALINK)',
    'dialog.isoproj.title': '2D Isometrisk / Skrå / Cylinder-projektion (ISOPROJECT)',
    'lang.switched': 'Brugerfladesprog skiftet til Dansk (internationale CAD-kommandoer virker fortsat).',
  },
};

export function normalizeAppLanguage(raw: unknown): AppLanguage {
  if (typeof raw === 'string') {
    const clean = raw.trim().toLowerCase();
    if (clean === 'da' || clean === 'dk' || clean === 'dansk' || clean === 'danish') return 'da';
    if (clean === 'en' || clean === 'english' || clean === 'engelsk') return 'en';
  }
  return DEFAULT_APP_LANGUAGE;
}

export function tUi(key: string, lang: AppLanguage = 'en', fallback?: string): string {
  const dict = UI_TRANSLATIONS[lang] ?? UI_TRANSLATIONS.en;
  return dict[key] ?? UI_TRANSLATIONS.en[key] ?? fallback ?? key;
}

export function readAppLanguage(storage?: PreferenceStorageLike | null): AppLanguage {
  try {
    const store = storage === undefined ? (typeof window !== 'undefined' ? window.localStorage : null) : storage;
    if (!store) return DEFAULT_APP_LANGUAGE;
    return normalizeAppLanguage(store.getItem(APP_LANGUAGE_STORAGE_KEY));
  } catch {
    return DEFAULT_APP_LANGUAGE;
  }
}

export function writeAppLanguage(lang: AppLanguage, storage?: PreferenceStorageLike | null): AppLanguage {
  const norm = normalizeAppLanguage(lang);
  try {
    const store = storage === undefined ? (typeof window !== 'undefined' ? window.localStorage : null) : storage;
    store?.setItem(APP_LANGUAGE_STORAGE_KEY, norm);
  } catch {
    // ignore storage errors
  }
  return norm;
}
