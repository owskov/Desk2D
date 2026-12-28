import { barDimensions, parkingRow, siteAnnotation, siteScale, siteSheet } from '@core/siteSymbols';
import { weldBlock, weldOptions } from '@core/tradeSymbols';
import { isSurfaceFinish, surfaceScale } from '@core/surfaceFinish';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { CommitNumberInput, NumberInput } from './NumberInput';
import {
  BlockDefinition,
  CadDocument,
  CadUnit,
  createId,
  computeBlockLocalBounds,
  getAllBuiltInSymbols,
  describeSymbolSize,
  ExpandedSymbolCategory,
  ExpandedSymbolItem,
  readFavoriteSymbolIds,
  readRecentSymbolIds,
  recordRecentSymbolIds,
  searchSymbolLibrary,
  contactReference,
  isAuxiliaryContact,
  relayReferences,
  schematicRotation,
  splitSymbolNameAndSize,
  symbolUnitScale,
  toggleFavoriteSymbolId,
  trFmt,
} from '@core/index';
import {
  METRIC_FASTENER_TABLE,
  METRIC_SIZES,
  MetricSize,
  searchParametricStandardParts,
  StandardPartKind,
} from '@niche/index';
import { SymbolSvgPreview } from './SymbolPreview';
import { formatUi, tUi } from '../libs/core/i18n';
import { useUiI18n } from './UiLanguageContext';
import { dockCloseTitle } from './dockCloseTitle';
import { ConfirmDialog, type ConfirmDialogRequest } from './ConfirmDialog';
import { useMyBlocks } from './useMyBlocks';
import {
  applySave,
  deleteEntry,
  entryFromDrawing,
  legacyFolderEntry,
  MY_BLOCKS_FILE_NAME,
  myBlocksFileText,
  parseMyBlocksFile,
  planSave,
  previewBlock,
  readMyBlocks,
  renameEntry,
  savableBlockNames,
  saveStatusOf,
  writeMyBlocks,
  type MyBlockEntry,
  type MyBlocksWriteResult,
} from '@export/myBlocks';
import { downloadBlob } from '@core/fileDownload';
import { BlockChecklist, MB } from './BlockChecklist';

/**
 * The ONE Symbol Library UI (TOOLPALETTES / SYMBOLS / Insert › Symbol Library / BEDIT & INSERT
 * escape hatches). Tiles show a vector preview, a clear name and the real-world size in the
 * drawing's units. One click starts canvas placement (ghost + OSNAP); clicking another tile while
 * placing switches symbol without leaving placement, so many symbols take one click each.
 */

type CatKey = 'Recent' | 'Favorites' | 'All' | ExpandedSymbolCategory | 'ISOParts';

/** Catalog context of this panel's own texts (#327). */
const TF = 'tekstfejl';

const CATEGORY_TABS: Array<{ key: CatKey; label: string }> = [
  { key: 'Recent', label: 'Recent' },
  { key: 'Favorites', label: '★ Favorites' },
  { key: 'All', label: 'All' },
  { key: 'Architectural', label: 'Doors & Windows' },
  { key: 'Site', label: 'Site plan' },
  { key: 'Interior', label: 'Furniture' },
  { key: 'Plumbing', label: 'Plumbing' },
  { key: 'Electrical', label: 'Electrical' },
  { key: 'HVAC', label: 'HVAC' },
  { key: 'Mechanical', label: 'Mechanical' },
  { key: 'ISOParts', label: 'ISO Bolts & Gears' },
  { key: 'Annotation', label: 'Annotation' },
  { key: 'Custom', label: 'My Blocks' },
];

const ISO_NATIVE: CadUnit = 'mm';
const isSiteAnnotation = (id: string) => ['NORTH-ARROW', 'SITE-NORTH', 'SITE-BAR'].includes(id);
const isParking = (id?: string | null) => id?.startsWith('SITE-PARKING') || id?.startsWith('SITE-ACCESSIBLE');

/**
 * A category asked for by an entry point such as Home › Floor Plan › Door / Window. The request is
 * applied by a palette that is open, or by the next one that opens within a moment (a request that
 * could not open the palette, e.g. in Paper Space, does not change a later, unrelated opening).
 */
const SYMBOL_CATEGORY_EVENT = 'desk2d:symbol-library-category';
const SYMBOL_CATEGORY_REQUEST_MS = 3000;
let pendingSymbolCategory: { cat: CatKey; at: number } | null = null;

function peekSymbolCategoryRequest(): CatKey | null {
  if (!pendingSymbolCategory) return null;
  if (Date.now() - pendingSymbolCategory.at > SYMBOL_CATEGORY_REQUEST_MS) {
    pendingSymbolCategory = null;
    return null;
  }
  return pendingSymbolCategory.cat;
}

/** Open the Symbol Library on a given category (call before running TOOLPALETTES). */
export function requestSymbolLibraryCategory(cat: 'Architectural' | 'Site'): void {
  pendingSymbolCategory = { cat, at: Date.now() };
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(SYMBOL_CATEGORY_EVENT));
}

interface Tile {
  id: string;
  title: string;
  subtitle: string;
  block: BlockDefinition;
  nativeUnit?: CadUnit;
  sizeReal: string;
  sizeInDrawing: string | null;
  description: string;
  /** A block from an older drawing that cannot be placed: says why on the tile. */
  warning?: string;
}

export interface SymbolLibraryBrowserProps {
  doc: CadDocument;
  /** `scale` already includes the unit conversion (true real-world size) and the Size % factor */
  onPlaceSymbol: (block: BlockDefinition, displayName: string, scale: number, rotDeg: number, symbolId?: string) => void;
  /** A block an older Desk2D kept in this drawing's folder: placed with the blocks it holds (mine-blokke-valg-01). */
  onPlaceEntry?: (entry: MyBlockEntry, scale: number, rotDeg: number) => void;
  onOpenStandardParts?: (kind?: StandardPartKind) => void;
  /** Shows "Save this drawing's blocks as My Blocks"; told the outcome of each save (for the history line). */
  onSaveFolder?: (result: MyBlocksSaveResult) => void;
  /** Enter or Space on the tile of the symbol on the cursor (keyboard): end placing, as the prompt says (Esc/Enter done). */
  onDoneActive?: () => void;
  /** Block name currently on the cursor (highlights its tile) */
  activeBlockName?: string | null;
  activeScale?: number;
  /**
   * Size % changed while a symbol is on the cursor: `scale` = the absolute stamp scale for the new size
   * (replaces a typed S scale too); `ratio` only when the symbol is not a library tile.
   */
  onActiveSizeChange?: (change: { scale: number } | { ratio: number }) => void;
  /** Rotation shown in the tile previews (degrees) */
  previewRotationDeg?: number;
  /** Compact single/two-column layout for the docked palette */
  docked?: boolean;
  autoFocusSearch?: boolean;
  /** Kept for API compatibility with the Studio tab */
  showPreviewZoomSlider?: boolean;
}

export type MyBlocksSaveResult = { ok: true; count: number } | { ok: false; reason: 'quota' | 'unavailable' };

/** Library id of a My Blocks tile (`my:<entry id>`). */
export const MY_BLOCK_ID_PREFIX = 'my:';

function myBlockItem(e: MyBlockEntry): ExpandedSymbolItem {
  return {
    id: `${MY_BLOCK_ID_PREFIX}${e.id}`,
    category: 'Custom',
    name: e.name,
    tags: [e.name.toLowerCase(), 'my blocks', 'custom'],
    description: e.block.description ?? '',
    block: previewBlock(e),
    nativeUnit: e.unit,
  };
}

function readStarred(): string[] {
  try {
    return readFavoriteSymbolIds();
  } catch {
    return [];
  }
}

function readRecent(): string[] {
  try {
    return readRecentSymbolIds();
  } catch {
    return [];
  }
}

export const SymbolLibraryBrowser: React.FC<SymbolLibraryBrowserProps> = ({
  doc,
  onPlaceSymbol,
  onPlaceEntry,
  onOpenStandardParts,
  onSaveFolder,
  activeBlockName,
  activeScale,
  onActiveSizeChange,
  onDoneActive,
  previewRotationDeg = 0,
  docked = false,
  autoFocusSearch = false,
}) => {
  const { tr, lang } = useUiI18n();
  const units = doc.settings.units;
  // Built-in symbol names in the UI language ("symbol::" keys). Names of the user's own blocks stay as typed.
  const symbolTitle = (item: ExpandedSymbolItem): string => {
    if (item.id.startsWith(MY_BLOCK_ID_PREFIX)) return item.name;
    const { title } = splitSymbolNameAndSize(item.name);
    if (item.category === 'Custom') return title;
    const key = `symbol::${title}`;
    const hit = tr(key);
    return hit === key ? title : hit;
  };
  const [query, setQuery] = useState('');
  const [favorites, setFavorites] = useState<string[]>(() => readStarred());
  const [recent, setRecent] = useState<string[]>(() => readRecent());
  const [cat, setCat] = useState<CatKey>(() => peekSymbolCategoryRequest() ?? (readRecent().length > 0 ? 'Recent' : 'All'));
  useEffect(() => {
    const apply = () => {
      const requested = peekSymbolCategoryRequest();
      if (!requested) return;
      pendingSymbolCategory = null;
      setCat(requested);
      if (requested === 'Site') { setViewport(0); setModelScale(undefined); }
      setQuery('');
    };
    apply();
    window.addEventListener(SYMBOL_CATEGORY_EVENT, apply);
    return () => window.removeEventListener(SYMBOL_CATEGORY_EVENT, apply);
  }, []);
  const paper = doc.activeSpace !== 'model';
  const sheet = siteSheet(doc);
  const [viewport, setViewport] = useState(0);
  const [modelScale, setModelScale] = useState<number>();
  const [spaces, setSpaces] = useState(1);
  const vp = sheet?.viewports?.[viewport] ? viewport : 0;
  const denominator = paper ? siteScale(doc, vp) : modelScale ?? siteScale(doc);
  const isBar = activeBlockName?.startsWith('D2D-SCALE-');
  const isNorth = activeBlockName === 'NORTH-ARROW' || activeBlockName === 'SITE-NORTH';
  const [sizePct, setSizePct] = useState(100);
  const [isoSize, setIsoSize] = useState<MetricSize>('M10');
  const [isoView, setIsoView] = useState<'top' | 'side'>('top');
  const [isoLen, setIsoLen] = useState(30);
  const myBlocks = useMyBlocks();
  const myItems = useMemo(() => myBlocks.map(myBlockItem), [myBlocks]);
  const myById = useMemo(() => new Map(myBlocks.map((e) => [`${MY_BLOCK_ID_PREFIX}${e.id}`, e])), [myBlocks]);
  const [myStatus, setMyStatus] = useState<{ text: string; error: boolean } | null>(null);
  const [placeWarning, setPlaceWarning] = useState<string | null>(null);
  // Blocks that Desk2D up to beta.38 saved inside this drawing (`paletteFolders`), by tile id (`<folder id>:<name>`):
  // placed with the blocks they hold from the copy that version saved; a block whose inner blocks were never saved
  // says so on its tile instead of being placed broken.
  const legacy = useMemo(() => {
    const out = new Map<string, ReturnType<typeof legacyFolderEntry>>();
    for (const folder of doc.paletteFolders ?? []) {
      for (const name of Object.keys(folder.blocks)) out.set(`${folder.id}:${name}`, legacyFolderEntry(doc, folder, name));
    }
    return out;
  }, [doc.paletteFolders, doc.blocks, doc.settings.units]); // eslint-disable-line react-hooks/exhaustive-deps
  const legacyMissingText = (name: string, missing: readonly string[]) =>
    formatUi(tr('“{name}” cannot be placed: the blocks inside it ({blocks}) were not saved with it by an older Desk2D version. If you still have the drawing it came from, open it and save the block to My Blocks again. If not, draw the block again.', MB),
      { name, blocks: missing.join(', ') });
  const [question, setQuestion] = useState<ConfirmDialogRequest | null>(null);
  const [renaming, setRenaming] = useState<{ id: string; value: string; error?: string } | null>(null);
  // mine-blokke-valg-01: only the blocks the user ticks go to My Blocks (each with the blocks it holds).
  const [chosen, setChosen] = useState<Set<string>>(() => new Set());
  const importRef = useRef<HTMLInputElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (autoFocusSearch) searchRef.current?.focus();
  }, [autoFocusSearch]);

  useEffect(() => {
    const current = placedUnitScaleRef.current;
    if (!isBar && !isNorth && activeScale && current && current.blockName === activeBlockName) {
      setSizePct(Number((100 * activeScale / (surfaceScale(current.block, doc.dimStyle) ?? symbolUnitScale(current.nativeUnit, units))).toPrecision(8)));
    }
  }, [activeScale, activeBlockName, units, isBar, isNorth, doc.dimStyle]);
  const sizeFactor = Number.isFinite(sizePct) && sizePct > 0 ? sizePct / 100 : 1;
  const hasQuery = query.trim() !== '';

  const allStatic = useMemo(() => {
    const hits = searchSymbolLibrary(query, 'All', doc.paletteFolders, myItems, lang);
    const q = query.trim().toLowerCase();
    if (!q || lang === 'en') return hits;
    // Also find built-in symbols by their translated name ("puerta", "Tür").
    const found = new Set(hits.map((it) => it.id));
    const translated = searchSymbolLibrary('', 'All', doc.paletteFolders)
      .filter((it) => !found.has(it.id) && it.category !== 'Custom' && symbolTitle(it).toLowerCase().includes(q));
    return [...hits, ...translated];
  }, [query, doc.paletteFolders, myItems, lang]); // eslint-disable-line react-hooks/exhaustive-deps
  const isoSearch = useMemo(
    () => searchParametricStandardParts(query, { size: isoSize, view: isoView, lengthMm: isoLen }),
    [query, isoSize, isoView, isoLen],
  );

  const toTile = (item: ExpandedSymbolItem): Tile => {
    if (isSiteAnnotation(item.id)) {
      const { block } = siteAnnotation(doc, item.id, vp, denominator);
      const sizeReal = item.id === 'SITE-BAR'
        ? denominator ? barDimensions(units, denominator).labels.join(' – ') : '1 : ?'
        : '25 mm';
      return { id: item.id, title: symbolTitle(item), block, sizeReal: paper ? sizeReal : sizeReal + ' · 1:' + denominator, subtitle: item.category,
        sizeInDrawing: null, description: symbolTitle(item) };
    }
    if (item.id === 'SITE-PARKING' || item.id === 'SITE-ACCESSIBLE') {
      item = { ...item, block: parkingRow(item.id === 'SITE-ACCESSIBLE', spaces) };
    }
    const old = legacy.get(item.id);
    // An older folder block is shown (and sized) with the blocks it holds, like a My Blocks tile.
    const shownItem = old && old.missing.length === 0 ? { ...item, block: previewBlock(old.entry) } : item;
    const factor = activeBlockName && activeBlockName !== item.block.name ? 1 : sizeFactor;
    const noteScale = surfaceScale(item.block, doc.dimStyle);
    const size = describeSymbolSize(shownItem, units, noteScale === undefined ? factor
      : factor * noteScale / symbolUnitScale(item.nativeUnit, units));
    return {
      id: item.id,
      title: symbolTitle(item),
      subtitle: item.category !== 'Custom' ? item.category : item.nativeUnit ? formatUi(tr('My block · {unit}', TF), { unit: item.nativeUnit }) : 'My block · drawing units',
      block: shownItem.block,
      ...(old && old.missing.length > 0 ? { warning: legacyMissingText(item.block.name, old.missing) } : {}),
      nativeUnit: item.nativeUnit,
      sizeReal: size.real,
      sizeInDrawing: size.inDrawing,
      description: item.category === 'Site' || isSurfaceFinish(item.block) ? symbolTitle(item)
        : item.id.startsWith('ELEC-') ? tUi('symbolDescription::' + item.id, lang, item.description)
        : item.description,
    };
  };

  const isoTiles: Tile[] = useMemo(
    () =>
      isoSearch.items.map((it) => {
        const size = describeSymbolSize({ name: it.name, block: it.block, nativeUnit: ISO_NATIVE }, units, sizeFactor);
        return {
          id: it.id,
          title: it.name,
          subtitle: it.subtitle,
          block: it.block,
          nativeUnit: ISO_NATIVE,
          sizeReal: size.real,
          sizeInDrawing: size.inDrawing,
          description: it.subtitle,
        };
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [isoSearch, units, sizeFactor],
  );

  const staticTiles = useMemo(
    () => allStatic.filter(it => !paper || isSiteAnnotation(it.id)).map(toTile),
    [allStatic, units, sizeFactor, lang, activeBlockName, paper, sheet, vp, denominator, spaces, legacy, doc.dimStyle],
  ); // eslint-disable-line react-hooks/exhaustive-deps

  const counts = useMemo(() => {
    const c: Record<string, number> = { All: staticTiles.length + isoTiles.length, ISOParts: isoTiles.length };
    for (const it of allStatic) c[it.category] = (c[it.category] ?? 0) + 1;
    const byId = new Set(staticTiles.map((t) => t.id).concat(isoTiles.map((t) => t.id)));
    c.Recent = recent.filter((id) => byId.has(id)).length;
    c.Favorites = favorites.filter((id) => byId.has(id)).length;
    return c;
  }, [allStatic, staticTiles, isoTiles, recent, favorites]);
  // Stored recent IDs that no longer resolve (other drawing, older version) must not open an empty "Recent" tab
  const recentFallbackDone = useRef(false);
  useEffect(() => {
    if (recentFallbackDone.current) return;
    recentFallbackDone.current = true;
    if (cat === 'Recent' && counts.Recent === 0) setCat('All');
  }, [cat, counts.Recent]);

  // Picking an ISO size/view in the bar wins over a size/view word typed in the search ("m12 bolt")
  const handleIsoSizeChange = (nextSize: MetricSize) => {
    setIsoSize(nextSize);
    if (isoSearch.matchedSize) {
      const drop = isoSearch.matchedSize.toUpperCase();
      setQuery((prev) => prev.split(/\s+/).filter((tok) => tok.toUpperCase() !== drop).join(' '));
    }
  };
  const handleIsoViewChange = (nextView: 'top' | 'side') => {
    setIsoView(nextView);
    if (isoSearch.matchedView) {
      setQuery((prev) =>
        prev
          .split(/\s+/)
          .filter((tok) => !['top', 'plan', 'side', 'elevation', 'section'].includes(tok.toLowerCase()))
          .join(' '),
      );
    }
  };

  const shown: Tile[] = useMemo(() => {
    const byId = new Map<string, Tile>();
    for (const t of staticTiles) byId.set(t.id, t);
    for (const t of isoTiles) byId.set(t.id, t);
    if (paper) return staticTiles;
    if (cat === 'Recent') return recent.map((id) => byId.get(id)).filter((t): t is Tile => Boolean(t));
    if (cat === 'Favorites') return favorites.map((id) => byId.get(id)).filter((t): t is Tile => Boolean(t));
    if (cat === 'ISOParts') return isoTiles;
    if (cat === 'All') return [...staticTiles, ...isoTiles];
    const catIds = new Set(allStatic.filter((it) => it.category === cat).map((it) => it.id));
    const list = staticTiles.filter((t) => catIds.has(t.id));
    return cat === 'Mechanical' ? [...list, ...isoTiles] : list;
  }, [cat, staticTiles, isoTiles, allStatic, recent, favorites, paper]);

  /** Native unit of the symbol last picked here (kept while a search filter hides its tile; the scale is
   *  worked out for the drawing units at the time of the change, so a units change in between is honoured) */
  const placedUnitScaleRef = useRef<{ blockName: string; block: BlockDefinition; nativeUnit: Tile['nativeUnit'] } | null>(null);
  const unitScaleOfActive = (): number | null => {
    if (!activeBlockName) return null;
    const rec = placedUnitScaleRef.current;
    if (rec && rec.blockName === activeBlockName) return (surfaceScale(rec.block, doc.dimStyle) ?? symbolUnitScale(rec.nativeUnit, units));
    // not picked in this palette instance: look it up in the whole library (ignoring the search filter)
    const item = searchSymbolLibrary('', 'All', doc.paletteFolders, myItems).find((it) => it.block.name === activeBlockName);
    if (item) return (surfaceScale(item.block, doc.dimStyle) ?? symbolUnitScale(item.nativeUnit, units));
    const iso = isoTiles.find((t) => t.block.name === activeBlockName);
    return iso ? symbolUnitScale(iso.nativeUnit, units) : null;
  };

  const place = (t: Tile, n = denominator, index = vp, count = spaces) => {
    const old = legacy.get(t.id);
    if (old && old.missing.length > 0) {
      setPlaceWarning(legacyMissingText(old.entry.name, old.missing));
      return;
    }
    setPlaceWarning(null);
    if (isSiteAnnotation(t.id)) {
      const { block, scale } = siteAnnotation(doc, t.id, index, n);
      placedUnitScaleRef.current = null;
      setSizePct(100);
      try { setRecent(recordRecentSymbolIds([t.id])); } catch { /* storage unavailable */ }
      onPlaceSymbol(block, t.title, scale, 0, t.id);
      return;
    }
    if (t.id === 'SITE-PARKING' || t.id === 'SITE-ACCESSIBLE') {
      t = { ...t, block: parkingRow(t.id === 'SITE-ACCESSIBLE', count) };
    }
    const resetSize = placedUnitScaleRef.current && placedUnitScaleRef.current.blockName !== t.block.name;
    placedUnitScaleRef.current = { blockName: t.block.name, block: t.block, nativeUnit: t.nativeUnit };
    if (resetSize) setSizePct(100);
    const scale = Number(((surfaceScale(t.block, doc.dimStyle) ?? symbolUnitScale(t.nativeUnit, units)) * (resetSize ? 1 : sizeFactor)).toPrecision(10));
    try {
      setRecent(recordRecentSymbolIds([t.id]));
    } catch {
      // storage unavailable — placement still works
    }
    // A symbol drawn in real units keeps that unit on its block, so INSERT by name later gives the same size.
    if (old && onPlaceEntry) onPlaceEntry(old.entry, scale, 0);
    else onPlaceSymbol(t.nativeUnit && !t.block.units ? { ...t.block, units: t.nativeUnit } : t.block, t.title, scale, 0, t.id);
  };

  const toggleStar = (id: string) => {
    try {
      setFavorites(toggleFavoriteSymbolId(id));
    } catch {
      setFavorites((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
    }
  };

  // ---- My Blocks: save the drawing's blocks, rename, delete, file (kept on this computer, see @export/myBlocks)
  const writeFailedText = (reason: 'quota' | 'unavailable') =>
    reason === 'quota'
      ? tr('Not saved: there is no room left for My Blocks on this computer. Delete blocks you no longer use from My Blocks, or save them to a file.', TF)
      : tr('Not saved: this browser does not allow My Blocks to be stored on this computer.', TF);
  const write = (next: MyBlockEntry[]): MyBlocksWriteResult => writeMyBlocks(next);
  const askReplaceOrKeep = (title: string, names: string[], onChoice: (choice: 'replace' | 'keep') => void) =>
    setQuestion({
      title,
      message: formatUi(tr('My Blocks already has a different block called {names}.', TF), { names: names.map((n) => `“${n}”`).join(', ') }),
      detail: tr('Replace puts the new block in its place. Keep both adds the new block under a new name.', TF),
      confirmLabel: tr('Keep both', TF),
      secondaryLabel: tr('Replace'),
      cancelLabel: tr('Cancel'),
      onConfirm: () => onChoice('keep'),
      onSecondary: () => onChoice('replace'),
    });
  const saveDrawingBlocks = () => {
    const now = new Date().toISOString();
    const names = savableNames.filter((n) => chosen.has(n) && saveStatus[n] !== 'same');
    if (names.length === 0) return;
    const incoming = names.map((n) => entryFromDrawing(doc, n, createId('myblk'), now));
    const finish = (choice: 'replace' | 'keep') => {
      const library = readMyBlocks();
      const plan = planSave(library, incoming);
      const count = plan.fresh.length + plan.conflicts.length;
      if (count === 0) {
        setMyStatus({ text: tr('These blocks are already in My Blocks.', TF), error: false });
        return;
      }
      const result = write(applySave(library, plan, choice));
      if (!result.ok) {
        setMyStatus({ text: writeFailedText(result.reason), error: true });
        onSaveFolder?.({ ok: false, reason: result.reason });
        return;
      }
      setMyStatus({
        text: count === 1 ? tr('Saved 1 block to My Blocks. It is now in every drawing on this computer.', TF)
          : formatUi(tr('Saved {count} blocks to My Blocks. They are now in every drawing on this computer.', TF), { count }),
        error: false,
      });
      setChosen(new Set());
      onSaveFolder?.({ ok: true, count });
    };
    const plan = planSave(readMyBlocks(), incoming);
    if (plan.conflicts.length > 0) askReplaceOrKeep(tr('Block name already in My Blocks', TF), plan.conflicts.map((e) => e.name), finish);
    else finish('keep');
  };
  const commitRename = () => {
    if (!renaming) return;
    const out = renameEntry(readMyBlocks(), renaming.id, renaming.value);
    if ('error' in out) {
      const text =
        out.error === 'empty' ? tr('Type a name.', TF)
          : out.error === 'long' ? tr('Use a name with 1 to 255 characters that does not start with *.', TF)
            : out.error === 'taken' ? tr('My Blocks already has a block with that name.', TF)
              : tr('A block inside this block already has that name.', TF);
      setRenaming({ ...renaming, error: text });
      return;
    }
    const result = write(out.entries);
    if (!result.ok) {
      setRenaming({ ...renaming, error: writeFailedText(result.reason) });
      return;
    }
    setRenaming(null);
  };
  const askDelete = (entry: MyBlockEntry) =>
    setQuestion({
      title: tr('Delete from My Blocks?', TF),
      message: formatUi(tr('Delete “{name}” from My Blocks?', TF), { name: entry.name }),
      detail: tr('Drawings that already use it keep their own copy.', TF),
      confirmLabel: tr('Delete'),
      confirmTone: 'danger',
      cancelLabel: tr('Cancel'),
      onConfirm: () => {
        const result = write(deleteEntry(readMyBlocks(), entry.id));
        if (!result.ok) setMyStatus({ text: writeFailedText(result.reason), error: true });
      },
    });
  const exportMyBlocks = () => {
    const blob = new Blob([myBlocksFileText(readMyBlocks())], { type: 'application/json' });
    void downloadBlob(blob, MY_BLOCKS_FILE_NAME).then((r) => {
      if (r.saved) setMyStatus({ text: formatUi(tr('Saved My Blocks to {file}.', TF), { file: r.path ?? MY_BLOCKS_FILE_NAME }), error: false });
      else if (!r.cancelled) setMyStatus({ text: tr('My Blocks could not be saved to a file.', TF), error: true });
    });
  };
  const importMyBlocks = async (file: File) => {
    let incoming: MyBlockEntry[];
    try {
      incoming = parseMyBlocksFile(await file.text(), () => createId('myblk'));
    } catch {
      setMyStatus({ text: formatUi(tr('{file} holds no My Blocks that Desk2D can read.', TF), { file: file.name }), error: true });
      return;
    }
    const finish = (choice: 'replace' | 'keep') => {
      const library = readMyBlocks();
      const plan = planSave(library, incoming);
      const count = plan.fresh.length + plan.conflicts.length;
      if (count === 0) {
        setMyStatus({ text: tr('These blocks are already in My Blocks.', TF), error: false });
        return;
      }
      const result = write(applySave(library, plan, choice));
      setMyStatus(
        result.ok
          ? { text: count === 1 ? tr('Loaded 1 block into My Blocks.', TF) : formatUi(tr('Loaded {count} blocks into My Blocks.', TF), { count }), error: false }
          : { text: writeFailedText(result.reason), error: true },
      );
      if (result.ok) setCat('Custom');
    };
    const plan = planSave(readMyBlocks(), incoming);
    if (plan.conflicts.length > 0) askReplaceOrKeep(tr('Block name already in My Blocks', TF), plan.conflicts.map((e) => e.name), finish);
    else finish('keep');
  };
  const savableNames = useMemo(() => (onSaveFolder ? savableBlockNames(doc) : []), [onSaveFolder, doc.blocks]); // eslint-disable-line react-hooks/exhaustive-deps
  const saveStatus = useMemo(() => saveStatusOf(myBlocks, doc, savableNames), [myBlocks, savableNames, doc.layers, doc.settings.units]); // eslint-disable-line react-hooks/exhaustive-deps
  const toSave = savableNames.filter((n) => chosen.has(n) && saveStatus[n] !== 'same').length;

  const showIsoBar = (cat === 'ISOParts' || cat === 'Mechanical' || (cat === 'All' && hasQuery)) && isoTiles.length > 0;
  const hasMetric = isoSearch.items.some((i) => i.isMetricFastener);
  const preferredStdPartKind: StandardPartKind | undefined = isoSearch.items.length === 1 ? isoSearch.items[0].kind : undefined;
  const catLabel = tr(CATEGORY_TABS.find((c) => c.key === cat)?.label ?? cat, TF);

  return (
    <div className={`symlib${docked ? ' symlib-docked' : ''}`} data-testid="symbol-library">
      <input
        ref={searchRef}
        type="search"
        aria-label={tr("Search symbol library")}
        data-testid="symbol-search-input"
        className="symlib-search"
        placeholder={tr("Search: door, window, bed, socket, lamp, M10…")}
        value={query}
        onChange={(e) => {
          setQuery(e.target.value);
          if (e.target.value.trim()) setCat('All');
        }}
      />
      {!paper && <div className="symlib-cats" role="tablist" aria-label={tr("Symbol categories")}>
        {CATEGORY_TABS.filter((c) => c.key !== 'Custom' || (counts.Custom ?? 0) > 0).map((c) => (
          <button
            key={c.key}
            type="button"
            role="tab"
            aria-selected={cat === c.key}
            data-testid={`symbol-cat-${c.key}`}
            className={`symlib-cat${cat === c.key ? ' active' : ''}`}
            onClick={() => setCat(c.key)}
          >
            {tr(c.label, TF)}
            <span className="symlib-cat-count">{counts[c.key] ?? 0}</span>
          </button>
        ))}
      </div>}
      {(paper || cat === 'Site' || isNorth || isBar || (hasQuery && shown.some(t => t.id === 'SITE-BAR'))) && (
        <div className="symlib-iso-bar site-options">
          {paper ? (sheet?.viewports?.length ? (
            <label>{tr('Viewport', 'site')}
              <select data-testid="site-viewport" value={vp} onChange={e => {
                const index = Number(e.target.value);
                setViewport(index);
                const bar = staticTiles.find(t => t.id === 'SITE-BAR');
                if (isBar && bar && siteScale(doc, index)) place(bar, siteScale(doc, index), index);
                else if (isBar) onDoneActive?.();
              }}>
                {sheet.viewports.map((v, i) => <option key={v.id} value={i}>{i+1} · {v.scale ? '1:' + v.scale : '1 : ?'}</option>)}
              </select>
            </label>
          ) : <strong>{tr('Plot scale', 'site')} 1:{denominator || '?'}</strong>) : (
            <label>{tr('Plot scale', 'site')} 1:
              <CommitNumberInput data-testid="site-scale" min={0.01} max={10000000} step="any" value={denominator}
                onCommit={n => {
                  if (!n || n < .01 || n > 10000000) return;
                  setModelScale(n);
                  const tile = staticTiles.find(t => t.block.name === activeBlockName);
                  if ((isNorth || isBar) && tile) place(tile, n);
                }} />
            </label>
          )}
          {!denominator && <span role="status">{tr('Set a fixed scale on the sheet first.', 'site')}</span>}
        </div>
      )}
      {!paper && (cat === 'Site' || (hasQuery && shown.some(t => isParking(t.id))) || isParking(activeBlockName)) && (
        <label className="symlib-size-row site-options">{tr('Parking spaces in a row', 'site')}
          <CommitNumberInput value={spaces} min={1} max={100} data-testid="site-count" onCommit={v => {
            const count = Math.min(100, Math.max(1, Math.floor(v || 1)));
            setSpaces(count);
            const tile = staticTiles.find(t => t.block.name === activeBlockName);
            if (tile && ['SITE-PARKING','SITE-ACCESSIBLE'].includes(tile.id)) place(tile, denominator, vp, count);
          }} />
        </label>
      )}
      {!paper && !isNorth && !isBar && <div className="symlib-size-row">
        <label title={tr("100% = real size. Symbols are converted to your drawing units automatically.")}>
          {tr("Size")}
          <select
            aria-label={tr("Symbol size")}
            data-testid="symbol-size-select"
            value={String(sizePct)}
            onChange={(e) => {
              const next = Number(e.target.value) || 100;
              // the symbol already on the cursor gets exactly the new size right away (no re-click on its tile)
              if (activeBlockName && onActiveSizeChange && next !== sizePct) {
                const unitScale = unitScaleOfActive();
                if (unitScale !== null) onActiveSizeChange({ scale: Number((unitScale * (next / 100)).toPrecision(10)) });
                else if (sizePct > 0) onActiveSizeChange({ ratio: next / sizePct });
              }
              setSizePct(next);
            }}
          >
            {![50,75,100,125,150,200].includes(sizePct) && <option value={sizePct}>{Number(sizePct.toFixed(3))}%</option>}
            {[50, 75, 100, 125, 150, 200].map((p) => (
              <option key={p} value={p}>
                {p === 100 ? tr('100% (real size)') : `${p}%`}
              </option>
            ))}
          </select>
        </label>
        <span className="symlib-units" data-testid="symbol-drawing-units" title={tr("Drawing units (change with UNITS)")}>
          {tr("Drawing in")} <strong>{units}</strong>
        </span>
      </div>}
      {!paper && showIsoBar && (
        <div className="symlib-iso-bar" data-testid="symbol-iso-parts-bar">
          {hasMetric && (
            <>
              <label>
                {tr("Size")}
                <select
                  aria-label={tr("ISO Fastener Size")}
                  data-testid="symbol-iso-size-select"
                  value={isoSearch.effectiveSize}
                  onChange={(e) => handleIsoSizeChange(e.target.value as MetricSize)}
                >
                  {METRIC_SIZES.map((sz) => (
                    <option key={sz} value={sz}>
                      {sz} (s={METRIC_FASTENER_TABLE[sz].s} {tr("mm)")}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                {tr("View")}
                <select
                  aria-label={tr("ISO Part View")}
                  data-testid="symbol-iso-view-select"
                  value={isoSearch.effectiveView}
                  onChange={(e) => handleIsoViewChange(e.target.value as 'top' | 'side')}
                >
                  <option value="top">{tr("Top")}</option>
                  <option value="side">{tr("Side")}</option>
                </select>
              </label>
              {isoSearch.effectiveView === 'side' && (
                <label>
                  {tr("L (mm)")}
                  <NumberInput
                    aria-label={tr("ISO Fastener Length mm")}
                    min={5}
                    max={500}
                    step={5}
                    style={{ width: 54 }}
                    value={isoLen}
                    onChange={(e) => setIsoLen(Math.max(5, Number(e.target.value) || 30))}
                  />
                </label>
              )}
            </>
          )}
          {onOpenStandardParts && (
            <button type="button" data-testid="symbol-open-stdpart-btn" className="mini-btn" onClick={() => onOpenStandardParts(preferredStdPartKind)}>
              {tr("More ISO options ↗")}
            </button>
          )}
        </div>
      )}
      {!paper && onSaveFolder && (
        <details className="symlib-save">
          <summary data-testid="my-blocks-save-summary">{tr('Save blocks from this drawing to My Blocks…', MB)}</summary>
          <div className="symlib-save-body">
            <p className="symlib-save-hint">{tr('My Blocks are kept on this computer and shown in every drawing.', TF)}</p>
            {savableNames.length > 0 ? (
              <>
                <BlockChecklist
                  names={savableNames}
                  blocks={doc.blocks}
                  unit={units}
                  checked={chosen}
                  onChange={setChosen}
                  isDisabled={(n) => saveStatus[n] === 'same'}
                  note={(n) =>
                    saveStatus[n] === 'same'
                      ? { text: tr('Already in My Blocks', MB) }
                      : saveStatus[n] === 'different'
                        ? { text: tr('My Blocks has a different block with this name: you choose when you save', MB), tone: 'warn' }
                        : null}
                  legend={tr('Tick the blocks to save', MB)}
                  testId="my-blocks-save-list"
                />
                <div className="symlib-save-row">
                  <button type="button" className="mini-btn accent" data-testid="my-blocks-save-btn" disabled={toSave === 0} onClick={saveDrawingBlocks}>
                    {toSave === 0 ? tr('Save ticked blocks', MB) : toSave === 1 ? tr('Save 1 ticked block', MB) : formatUi(tr('Save {count} ticked blocks', MB), { count: toSave })}
                  </button>
                </div>
                {toSave === 0 && <p className="symlib-save-hint" data-testid="my-blocks-save-hint">{tr('Tick one or more blocks above. The blocks inside them, their fields, layers and unit come along.', MB)}</p>}
              </>
            ) : (
              <div className="symlib-save-row">
                <span className="symlib-save-hint">{tr('This drawing has no blocks of its own yet.', TF)}</span>
              </div>
            )}
            <div className="symlib-save-row">
              <button type="button" className="mini-btn" data-testid="my-blocks-export-btn" disabled={myBlocks.length === 0} onClick={exportMyBlocks}>
                {tr('Save My Blocks to a file…', TF)}
              </button>
              <button type="button" className="mini-btn" data-testid="my-blocks-import-btn" onClick={() => importRef.current?.click()}>
                {tr('Load My Blocks from a file…', TF)}
              </button>
              <input
                ref={importRef}
                type="file"
                accept=".json,application/json"
                hidden
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  e.target.value = '';
                  if (file) void importMyBlocks(file);
                }}
              />
            </div>
            {myStatus && (
              <p data-testid="my-blocks-status" role={myStatus.error ? 'alert' : 'status'} className={myStatus.error ? 'symlib-my-error' : 'symlib-save-hint'}>
                {myStatus.text}
              </p>
            )}
          </div>
        </details>
      )}
      {placeWarning && (
        <p className="symlib-my-error" role="alert" data-testid="symbol-place-warning">
          {placeWarning}
        </p>
      )}
      {shown.length === 0 ? (
        <div className="symlib-empty" data-testid="symbol-empty-state">
          <span>
            {cat === 'Recent'
              ? tr('Symbols you place show up here.', TF)
              : cat === 'Favorites'
                ? tr('Star ☆ a symbol to keep it here.', TF)
                : formatUi(tr(cat !== 'All' ? (hasQuery ? 'No symbols in {category} for "{query}".' : 'No symbols in {category}.') : (hasQuery ? 'No symbols for "{query}".' : 'No symbols.'), TF),
                  { category: catLabel, query: query.trim() })}
          </span>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            {cat !== 'All' && (
              <button type="button" className="mini-btn accent" onClick={() => setCat('All')}>
                {tr("Show all symbols")}
              </button>
            )}
            {hasQuery && (
              <button type="button" className="mini-btn" onClick={() => setQuery('')}>
                {tr("Clear search")}
              </button>
            )}
          </div>
        </div>
      ) : (
        <div className="symlib-grid" data-testid="symbol-grid" role="list" aria-label={formatUi(tr('{category} symbols', TF), { category: catLabel })}>
          {shown.map((t) => {
            const isActive = Boolean(activeBlockName) && t.block.name === activeBlockName;
            const starred = favorites.includes(t.id);
            const favoriteAction = starred ? tr('Remove from favorites') : tr('Add to favorites');
            return (
              <div key={t.id} role="listitem" className={`symlib-tile${isActive ? ' active' : ''}${t.warning ? ' has-warning' : ''}`} title={t.warning ?? t.description}>
                <button
                  type="button"
                  className="symlib-tile-main"
                  disabled={t.id === 'SITE-BAR' && !denominator}
                  data-testid={`symbol-place-${t.id}`}
                  aria-label={formatUi(tr('Place {name}, {size}'), { name: t.title, size: t.sizeInDrawing
                    ? `${t.sizeReal} (${formatUi(tr('{size} in this drawing'), { size: t.sizeInDrawing })})`
                    : t.sizeReal })}
                  aria-pressed={isActive}
                  onClick={(e) => {
                    // A key press (Enter/Space, detail 0) on the pressed tile ends placing; a mouse click keeps placing it.
                    if (isActive && e.detail === 0 && onDoneActive) onDoneActive();
                    else place(t);
                  }}
                >
                  <SymbolSvgPreview block={t.block} height={docked ? 44 : 52} rotationDeg={schematicRotation(activeBlockName, t.block.name, previewRotationDeg)} />
                  <span className="symlib-tile-title">{t.title}</span>
                  <span className="symlib-tile-size">
                    {t.sizeReal}
                    {t.sizeInDrawing && <span className="symlib-tile-conv"> = {t.sizeInDrawing}</span>}
                  </span>
                  {t.warning && (
                    <span className="symlib-tile-warn" data-testid="symbol-tile-warning">
                      ⚠ {tr('Blocks inside are missing', MB)}
                    </span>
                  )}
                </button>
                <button
                  type="button"
                  className={`symlib-star${starred ? ' on' : ''}`}
                  aria-label={`${favoriteAction} · ${t.title}`}
                  aria-pressed={starred}
                  title={favoriteAction}
                  onClick={() => toggleStar(t.id)}
                >
                  {starred ? '★' : '☆'}
                </button>
                {myById.has(t.id) && renaming?.id === myById.get(t.id)!.id ? (
                  <div className="symlib-my-rename">
                    <input
                      type="text"
                      autoFocus
                      data-testid="my-block-rename-input"
                      aria-label={formatUi(tr('New name for {name}', TF), { name: t.title })}
                      value={renaming.value}
                      maxLength={255}
                      aria-invalid={Boolean(renaming.error)}
                      onChange={(e) => setRenaming({ ...renaming, value: e.target.value, error: undefined })}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          commitRename();
                        } else if (e.key === 'Escape') {
                          e.preventDefault();
                          e.stopPropagation();
                          setRenaming(null);
                        }
                      }}
                      onBlur={() => setRenaming((r) => (r && !r.error ? null : r))}
                    />
                    {renaming.error && <span role="alert" className="symlib-my-error">{renaming.error}</span>}
                  </div>
                ) : myById.has(t.id) && cat === 'Custom' ? (
                  <div className="symlib-my-actions">
                    <button
                      type="button"
                      className="mini-btn"
                      data-testid="my-block-rename-btn"
                      aria-label={formatUi(tr('Rename {name}', TF), { name: t.title })}
                      title={tr('Rename')}
                      onClick={() => setRenaming({ id: myById.get(t.id)!.id, value: t.title })}
                    >
                      ✎
                    </button>
                    <button
                      type="button"
                      className="mini-btn"
                      data-testid="my-block-delete-btn"
                      aria-label={formatUi(tr('Delete {name} from My Blocks', TF), { name: t.title })}
                      title={tr('Delete from My Blocks', TF)}
                      onClick={() => askDelete(myById.get(t.id)!)}
                    >
                      🗑
                    </button>
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
      )}
      {question && typeof document !== 'undefined' && createPortal(<ConfirmDialog request={question} onDismiss={() => setQuestion(null)} />, document.body)}
    </div>
  );
};

export interface SymbolPalettePanelProps {
  doc: CadDocument;
  onRelayTagChange?: (tag: string) => void;
  /** Active PLACEBLOCK info (null when not placing) */
  /** `sourceName` = the library block the stamp came from (the drawing key may carry a `_2` collision suffix). */
  placing: { relayTag?: string; blockName: string; blockKey?: string; sourceName?: string; count: number; rotDeg: number; scale?: number; flipped: boolean } | null;
  onWeldChange?: (block: BlockDefinition, values: Record<string, string>) => void;
  weldValues?: Record<string, string>;
  onPlaceSymbol: SymbolLibraryBrowserProps['onPlaceSymbol'];
  onPlaceEntry?: SymbolLibraryBrowserProps['onPlaceEntry'];
  onActiveSizeChange?: SymbolLibraryBrowserProps['onActiveSizeChange'];
  onOpenStandardParts?: (kind?: StandardPartKind) => void;
  onSaveFolder?: (result: MyBlocksSaveResult) => void;
  onRotate: (deltaDeg: number) => void;
  onNorthAngle?: (angle?: number) => void;
  pickingNorth?: boolean;
  onFlip: () => void;
  onDone: () => void;
  onClose: () => void;
  /** Start a follow-up smart tool (WALLOPENING, ROOMTAG, WIRECONNECT, WIREREPORT) */
  onRunCommand?: (command: string) => void;
}

const PALETTE_FOLLOW_UP_TOOLS: ReadonlyArray<{ cmd: string; label: string; title: string }> = [
  { cmd: 'WALLOPENING', label: 'Wall Opening', title: 'Click placed doors/windows to cut their opening in the wall (WALLOPENING)' },
  { cmd: 'ROOMTAG', label: 'Room Area Tag', title: 'Click inside rooms to tag name + area (ROOMTAG)' },
  { cmd: 'WIRECONNECT', label: 'Connect Wire', title: 'Click two pin ends of Electrical symbols to draw a numbered wire (WIRECONNECT)' },
  { cmd: 'WIREREPORT', label: 'Wire List', title: 'Wire list with CSV download — place it as a table on the drawing (WIREREPORT)' },
];

/** Docked, non-blocking Symbol Library palette that stays open while you stamp symbols. */
export const SymbolPalettePanel: React.FC<SymbolPalettePanelProps> = ({
  doc,
  placing,
  onRelayTagChange,
  onWeldChange,
  weldValues = {},
  onPlaceSymbol,
  onPlaceEntry,
  onActiveSizeChange,
  onOpenStandardParts,
  onSaveFolder,
  onRotate,
  onNorthAngle,
  pickingNorth,
  onFlip,
  onDone,
  onClose,
  onRunCommand,
}) => {
  const { tr, lang } = useUiI18n();
  const symbol = placing?.sourceName;
  const relays = useMemo(() => symbol && isAuxiliaryContact(symbol) ? relayReferences(doc) : [], [doc, symbol]);
  const weld = weldOptions(symbol);
  const sizeTag = weld?.id === 'WELD-FILLET' ? 'A' : 'S';
  const sizePrefix = sizeTag.toLowerCase();
  const updateWeld = (size: string, length: string, both: boolean, around: boolean) => {
    if (!weld || !onWeldChange) return;
    const values = { [sizeTag]: size, LENGTH: length };
    if (both) Object.assign(values, { [sizeTag + '_OTHER']: size, LENGTH_OTHER: length });
    onWeldChange(weldBlock(weld.id, both, around), values);
  };
  const door = useMemo(() => {
    if (symbol !== 'DOOR-SINGLE-90' && symbol !== 'DOOR-DOUBLE-180') return null;
    const block = getAllBuiltInSymbols().find(item => item.id === symbol)?.block;
    if (!block) return null;
    const bounds = computeBlockLocalBounds(block);
    // The jambs extend beyond the leaf on both sides by the same amount.
    return { leaf: bounds.minX + bounds.maxX, opening: bounds.width };
  }, [symbol]);
  return ((
  <aside className="cad-dock-panel right-dock symbol-palette" data-testid="symbol-palette" aria-label={tr("Symbol Library")}>
    <div className="dock-header">
      <span>{tr("Symbol Library")}</span>
      <button type="button" className="dock-close" onClick={onClose} title={dockCloseTitle(tr("Symbol Library"), lang)} aria-label={tr("Close Symbol Library")}>
        ✕
      </button>
    </div>
    <div className="symbol-palette-status" data-testid="symbol-placing-bar" aria-live="polite">
      {placing ? (
        <>
          <div className="symbol-palette-status-text">
            {tr("Placing")} <strong>{placing.blockName}</strong>
            {placing.count > 0 ? ` · ${trFmt('{count} placed', { count: String(placing.count) }, lang, 'symbolPalette')}` : ''} · {placing.rotDeg}°
            {placing.flipped ? ` · ${tr('flipped', 'symbolPalette')}` : ''}
          </div>
          {relays.length > 0 && onRelayTagChange && (
            <label>
              {tr('Relay reference')} {' '}
              <select data-testid="symbol-reference" value={contactReference(doc, symbol ?? '', placing.relayTag) ?? ''}
                onChange={event => onRelayTagChange(event.target.value)}>
                <option value="">{tr('Next free number')}</option>
                {relays.map(tag => <option key={tag} value={tag}>{tag}</option>)}
              </select>
            </label>
          )}
          {weld && onWeldChange && (
            <div className="symbol-weld-fields">
              <label>{sizeTag === 'A' ? tr('Throat a') : tr('Weld size s')}
                <input data-testid="weld-size" inputMode="decimal" maxLength={5}
                  value={(weldValues[sizeTag] ?? '').replace(/^[as]/, '')}
                  onChange={e => {
                    const value = e.target.value.replace(/^[as]/i, '');
                    if (/^\d*(?:[.,]\d*)?$/.test(value)) updateWeld(value && sizePrefix + value, weldValues.LENGTH ?? '', weld.both, weld.around);
                  }} />
              </label>
              <label>{tr('Length')}
                <input data-testid="weld-length" inputMode="decimal" maxLength={6} value={weldValues.LENGTH ?? ''}
                  onChange={e => {
                    if (/^\d*(?:[.,]\d*)?$/.test(e.target.value)) updateWeld(weldValues[sizeTag] ?? '', e.target.value, weld.both, weld.around);
                  }} />
              </label>
              <label><input type="checkbox" data-testid="weld-both" checked={weld.both}
                onChange={e => updateWeld(weldValues[sizeTag] ?? '', weldValues.LENGTH ?? '', e.target.checked, weld.around)} />{tr('Both sides')}</label>
              <label><input type="checkbox" data-testid="weld-around" checked={weld.around}
                onChange={e => updateWeld(weldValues[sizeTag] ?? '', weldValues.LENGTH ?? '', weld.both, e.target.checked)} />{tr('All around')}</label>
            </div>
          )}
          {door && placing.scale && onActiveSizeChange && (
            <div className="symbol-door-sizes" key={symbol}>
              {(['leaf', 'opening'] as const).map(kind => (
                <label key={kind}>
                  {kind === 'leaf' ? tr('Door width') : tr('Opening width')} ({doc.settings.units})
                  <CommitNumberInput
                    cancelOnEscape
                    data-testid={`door-${kind}-width`}
                    value={Number((door[kind] * placing.scale!).toFixed(6))}
                    min={0.000001}
                    step="any"
                    onCommit={width => {
                      if (width && width > 0) onActiveSizeChange({ scale: width / door[kind] });
                    }}
                  />
                </label>
              ))}
            </div>
          )}
          {onNorthAngle && (symbol === 'NORTH-ARROW' || symbol === 'SITE-NORTH') && (
            <div className="symlib-size-row site-options">
              <label>{tr('Angle', 'site')} °
                <CommitNumberInput data-testid="site-angle" value={placing.rotDeg} step="any"
                  onCommit={v => { if (v !== null) onNorthAngle(v); }} />
              </label>
              <button type="button" className="mini-btn" aria-pressed={pickingNorth}
                onClick={() => onNorthAngle()}>{tr('Point north', 'site')}</button>
            </div>
          )}
          <div className="symbol-palette-actions">
            <button type="button" className="mini-btn" onClick={() => onRotate(90)} title={tr("Rotate 90° (R)")} aria-label={tr("Rotate 90 degrees (R)")}>
              ⟲ 90° <kbd>R</kbd>
            </button>
            {!symbol?.startsWith('D2D-SCALE-') && <button type="button" className="mini-btn" onClick={onFlip} title={tr("Flip / mirror (F)")} aria-label={tr("Flip (F)")}>
              {tr("⇋ Flip")} <kbd>F</kbd>
            </button>}
            <button type="button" className="mini-btn accent" onClick={onDone} title={tr("Finish placing (Enter or Esc)")}>
              {tr("Done")} <kbd>Esc</kbd>
            </button>
          </div>
          <div className="symbol-palette-hint">{pickingNorth ? tr('Click the base, then the north direction.', 'site') : tr("Click the drawing to stamp. Click another symbol to switch.")}</div>
        </>
      ) : (
        <div className="symbol-palette-hint">
          {tr("Click a symbol, then click the drawing to place it (it stays on the cursor for more).")} <kbd>R</kbd> {tr("rotates,")} <kbd>F</kbd> {tr("flips,")} <kbd>Esc</kbd> {tr("stops.")}
        </div>
      )}
    </div>
    <div className="dock-body">
      <SymbolLibraryBrowser
        doc={doc}
        docked
        autoFocusSearch
        activeBlockName={placing ? (weld?.id ?? placing.sourceName ?? placing.blockKey ?? placing.blockName) : null}
        activeScale={placing?.scale}
        previewRotationDeg={placing?.rotDeg ?? 0}
        onPlaceSymbol={onPlaceSymbol}
        onPlaceEntry={onPlaceEntry}
        onActiveSizeChange={onActiveSizeChange}
        onOpenStandardParts={onOpenStandardParts}
        onSaveFolder={onSaveFolder}
        onDoneActive={onDone}
      />
    </div>
    {doc.activeSpace === 'model' && onRunCommand && (
      <div className="symbol-palette-tools" data-testid="symbol-palette-tools" role="group" aria-label={tr("Next steps after placing symbols")}>
        <span className="symbol-palette-tools-label">{tr("Next:")}</span>
        {PALETTE_FOLLOW_UP_TOOLS.map((t) => (
          <button
            key={t.cmd}
            type="button"
            className="mini-btn"
            data-testid={`symbol-palette-tool-${t.cmd.toLowerCase()}`}
            title={tr(t.title, TF)}
            onClick={() => onRunCommand(t.cmd)}
          >
            {tr(t.label, TF)}
          </button>
        ))}
      </div>
    )}
  </aside>
));
};
