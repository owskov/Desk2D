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
    'settings.updates.section': 'App Updates & Auto-Update',
    'settings.updates.modeLabel': 'Update behavior',
    'settings.updates.modeNotify': 'Notify with a small top-bar button (recommended)',
    'settings.updates.modeAuto': 'Update automatically (only when no drawings have unsaved changes)',
    'settings.updates.modeOff': 'Off — never check automatically (manual check only)',
    'settings.updates.privacyHint': 'Update checks fetch a tiny static release manifest from desk2d.com with zero cookies or user IDs. Unsaved drawings are never closed automatically.',
    'settings.updates.checkBtn': 'Check for Updates…',
    'update.btn.available': 'Update',
    'update.btn.restart': 'Restart',
    'update.btn.installing': 'Updating…',
    'update.dialog.title': 'Desk2D Software Update',
    'update.dialog.currentVersion': 'Installed version',
    'update.dialog.latestVersion': 'Available version',
    'update.dialog.checking': 'Checking for updates…',
    'update.dialog.upToDate': 'You are running the latest version of Desk2D.',
    'update.dialog.availableTitle': 'A new version of Desk2D is available',
    'update.dialog.readyTitle': 'Update downloaded and ready to finish',
    'update.dialog.downloading': 'Downloading and verifying signed update…',
    'update.dialog.installing': 'Installing update and restarting Desk2D…',
    'update.dialog.unsavedWarn': 'You have unsaved drawing changes. Save your drawings before restarting so nothing is lost.',
    'update.dialog.saveAllBtn': 'Save All Drawings First',
    'update.dialog.deferredDrawing': 'Auto-update downloaded this release in the background and paused the restart because a drawing is currently open.',
    'update.dialog.actionReload': 'Update & Reload Now',
    'update.dialog.actionInstall': 'Download & Install Update',
    'update.dialog.actionRestart': 'Restart to Finish Update',
    'update.dialog.actionDownloadFallback': 'Download Latest Release',
    'update.dialog.checkAgain': 'Check Again',
    'update.dialog.skipVersion': 'Skip This Version',
    'update.dialog.fullChangelog': 'Full Changelog ↗',
    'update.dialog.autoToggle': 'Automatically update Desk2D when no drawings have unsaved changes',
    'update.dialog.channelNative': 'Native Desktop Updater (Ed25519 signature verified)',
    'update.dialog.channelWeb': 'Browser Edition (Offline PWA)',
    'update.dialog.channelDownload': 'Desktop Package Download (direct from desk2d.com)',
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
    'settings.updates.section': 'Opdateringer & auto-opdatering',
    'settings.updates.modeLabel': 'Opdateringstilstand',
    'settings.updates.modeNotify': 'Giv besked med lille knap i topbaren (anbefalet)',
    'settings.updates.modeAuto': 'Opdater automatisk (kun når ingen tegninger har ugemte ændringer)',
    'settings.updates.modeOff': 'Fra — tjek aldrig automatisk (kun manuelt tjek)',
    'settings.updates.privacyHint': 'Versionstjek henter en lille statisk udgivelsesfil fra desk2d.com uden cookies eller bruger-ID. Ugemte tegninger lukkes aldrig automatisk.',
    'settings.updates.checkBtn': 'Tjek for opdateringer…',
    'update.btn.available': 'Opdater',
    'update.btn.restart': 'Genstart',
    'update.btn.installing': 'Opdaterer…',
    'update.dialog.title': 'Desk2D-opdatering',
    'update.dialog.currentVersion': 'Installeret version',
    'update.dialog.latestVersion': 'Ny version klar',
    'update.dialog.checking': 'Tjekker for opdateringer…',
    'update.dialog.upToDate': 'Du bruger allerede den nyeste version af Desk2D.',
    'update.dialog.availableTitle': 'En ny version af Desk2D er klar',
    'update.dialog.readyTitle': 'Opdateringen er hentet og klar til at færdiggøre',
    'update.dialog.downloading': 'Henter og verificerer signeret opdatering…',
    'update.dialog.installing': 'Installerer opdatering og genstarter Desk2D…',
    'update.dialog.unsavedWarn': 'Du har ugemte ændringer i en eller flere tegninger. Gem dine tegninger før genstart, så intet går tabt.',
    'update.dialog.saveAllBtn': 'Gem alle tegninger først',
    'update.dialog.deferredDrawing': 'Auto-opdatering har hentet udgivelsen i baggrunden og sat genstart på pause, fordi du har en åben tegning.',
    'update.dialog.actionReload': 'Opdater & genindlæs nu',
    'update.dialog.actionInstall': 'Hent & installer opdatering',
    'update.dialog.actionRestart': 'Genstart for at opdatere',
    'update.dialog.actionDownloadFallback': 'Hent nyeste udgave',
    'update.dialog.checkAgain': 'Tjek igen',
    'update.dialog.skipVersion': 'Spring denne version over',
    'update.dialog.fullChangelog': 'Fuld ændringslog ↗',
    'update.dialog.autoToggle': 'Opdater Desk2D automatisk når ingen tegninger har ugemte ændringer',
    'update.dialog.channelNative': 'Indbygget Desktop-opdatering (Ed25519-signatur verificeret)',
    'update.dialog.channelWeb': 'Browser-udgave (Offline PWA)',
    'update.dialog.channelDownload': 'Desktop-hentning (direkte fra desk2d.com)',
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
