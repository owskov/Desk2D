/**
 * Test-only inventory of every visible button: the real Ribbon, Quick Access bar, File menu and status bar are
 * rendered on the server (react-dom/server) for each tab, mode and language, and their buttons are read back.
 * `helpPlaces.test.ts` compares the result with `src/libs/core/helpPlaces.json`, so F1 Help can never drift
 * from the Ribbon. Nothing in the app imports this module.
 */
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  type AppLanguage,
  createBlankDocument,
  getVisibleRibbonTabs,
  type RibbonTabId,
} from '@core/index';
import { Ribbon } from './Ribbon';
import { FileMenuDropdown } from './FileActionsDialogs';
import { StatusBar } from './StatusBar';
import { UiLanguageProvider } from './UiLanguageContext';
import { setRibbonInventoryMode } from './ribbonReveal';

export interface InventoryNode {
  tag: string;
  attrs: Record<string, string>;
  children: InventoryNode[];
  text: string;
  parent: InventoryNode | null;
}

const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr']);

function decode(s: string): string {
  return s
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
    .replace(/&#x27;|&#39;/g, "'").replace(/&nbsp;/g, '\u00a0').replace(/&amp;/g, '&');
}

/** Tiny parser for React's well-formed static markup. */
export function parseMarkup(html: string): InventoryNode {
  const root: InventoryNode = { tag: '#root', attrs: {}, children: [], text: '', parent: null };
  let cur = root;
  const re = /<!--[\s\S]*?-->|<\/([a-zA-Z0-9-]+)\s*>|<([a-zA-Z0-9-]+)((?:\s+[^\s=>/]+(?:="[^"]*")?)*)\s*(\/?)>|([^<]+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html))) {
    if (m[1]) {
      if (cur.parent) cur = cur.parent;
    } else if (m[2]) {
      const attrs: Record<string, string> = {};
      for (const a of (m[3] ?? '').matchAll(/([^\s=>/]+)(?:="([^"]*)")?/g)) attrs[a[1]] = decode(a[2] ?? '');
      const node: InventoryNode = { tag: m[2].toLowerCase(), attrs, children: [], text: '', parent: cur };
      cur.children.push(node);
      if (!m[4] && !VOID.has(node.tag)) cur = node;
    } else if (m[5]) {
      cur.children.push({ tag: '#text', attrs: {}, children: [], text: decode(m[5]), parent: cur });
    }
  }
  return root;
}

export function textOf(n: InventoryNode): string {
  if (n.tag === '#text') return n.text;
  if (n.tag === 'svg' || n.tag === 'select' || n.attrs['aria-hidden'] === 'true' && n.children.length === 0) return '';
  return n.children.map(textOf).join('');
}

export function walk(n: InventoryNode, fn: (n: InventoryNode) => void): void {
  fn(n);
  for (const c of n.children) walk(c, fn);
}

export function hasClass(n: InventoryNode, cls: string): boolean {
  return (n.attrs.class ?? '').split(/\s+/).includes(cls);
}

function closest(n: InventoryNode, pred: (n: InventoryNode) => boolean): InventoryNode | null {
  for (let p: InventoryNode | null = n; p; p = p.parent) if (pred(p)) return p;
  return null;
}

function iconOf(n: InventoryNode): string | undefined {
  let icon: string | undefined;
  walk(n, (c) => {
    if (!icon && c.tag === 'svg' && c.attrs['data-icon']) icon = c.attrs['data-icon'];
  });
  return icon;
}

const clean = (s: string) => s.replace(/\s+/g, ' ').trim();
/** »Blocks & Symbols (3)« and »Save All (1)« carry a live count; the place shows the name only. */
const stripCount = (s: string) => s.replace(/\s*\([^()]*\d[^()]*\)$/, '');

/** One button as the user sees it. */
export interface SeenButton {
  cmd: string;
  at: 'ribbon' | 'qat' | 'file' | 'status';
  tab?: RibbonTabId;
  /** Group title on the Ribbon; for the File menu its section heading. */
  group?: string;
  /** Title of the slide-out (▾) that holds the button. */
  slide?: string;
  slideId?: string;
  label: string;
  icon?: string;
  large?: boolean;
}

const noop = () => undefined;

function ribbonProps(lang: AppLanguage, preview: boolean, aiEnabled: boolean): Record<string, unknown> {
  const base: Record<string, unknown> = {
    doc: createBlankDocument(), activeCommand: null, canUndo: true, canRedo: true, theme: 'dark', uiLang: lang,
    defaultDrawingFormat: 'dwg', activeSaveFormat: 'dwg', showPropsPanel: false, showLayersPanel: false, showAiPanel: false,
    showPreviewFeatures: preview, aiEnabled, onOpenAgentConnect: aiEnabled ? noop : undefined, quickMeasureActive: false, welcomeConfirmed: true,
    tabCount: 1, dirtyTabCount: 0, closableSavedTabCount: 0, hiddenRibbonTabs: [],
  };
  return new Proxy(base, {
    get: (t, k) => (k in t ? t[k as string] : typeof k === 'string' && k.startsWith('on') ? noop : undefined),
    has: (t, k) => k in t || (typeof k === 'string' && k.startsWith('on')),
  });
}

function wrap(lang: AppLanguage, el: ReturnType<typeof createElement>): string {
  return renderToStaticMarkup(createElement(UiLanguageProvider, { lang, children: el }));
}

/** Group label for the place path: a slide-out title such as »Draw · More curves« names the group »Draw«. */
function groupTitle(group: InventoryNode): { title: string; slideTitle?: string; slideId?: string } {
  for (const c of group.children) {
    if (hasClass(c, 'ribbon-group-title')) return { title: stripCount(clean(textOf(c))) };
  }
  for (const c of group.children) {
    if (c.attrs['data-inventory-slideout']) {
      const t = clean(c.attrs['data-inventory-title'] ?? '');
      return { title: t.split(' · ')[0], slideTitle: t, slideId: c.attrs['data-inventory-slideout'] };
    }
  }
  return { title: '' };
}

function ribbonButtons(root: InventoryNode, tab: RibbonTabId): SeenButton[] {
  const out: SeenButton[] = [];
  walk(root, (n) => {
    if (n.tag !== 'button' || !n.attrs['data-ribbon-cmd']) return;
    const strip = closest(n, (p) => hasClass(p, 'cad-ribbon-strip'));
    if (!strip) return;
    const group = closest(n, (p) => hasClass(p, 'ribbon-group'));
    const slide = closest(n, (p) => Boolean(p.attrs['data-inventory-slideout']));
    const g = group ? groupTitle(group) : { title: '' };
    let slideTitle: string | undefined;
    let slideId: string | undefined;
    if (slide) {
      slideId = slide.attrs['data-inventory-slideout'];
      // Full title, e.g. »Draw · More curves«; Help shows the part after the group name.
      slideTitle = clean(slide.attrs['data-inventory-title'] ?? '');
    }
    out.push({
      cmd: n.attrs['data-ribbon-cmd'],
      at: 'ribbon',
      tab,
      group: g.title,
      ...(slideId ? { slide: slideTitle, slideId } : {}),
      label: clean(n.attrs['aria-label'] && !textOf(n).trim() ? n.attrs['aria-label'] : textOf(n)),
      icon: iconOf(n),
      ...(hasClass(n, 'large') ? { large: true } : {}),
    });
  });
  return out;
}

function topbarButtons(root: InventoryNode): SeenButton[] {
  const out: SeenButton[] = [];
  walk(root, (n) => {
    if (n.tag !== 'button') return;
    const cmd = n.attrs['data-ribbon-cmd'] ?? n.attrs['data-help-cmd'];
    if (!cmd || !closest(n, (p) => hasClass(p, 'cad-topbar'))) return;
    out.push({ cmd, at: 'qat', label: clean(textOf(n)), icon: iconOf(n) });
  });
  return out;
}

function fileMenuButtons(lang: AppLanguage, preview: boolean): SeenButton[] {
  const html = wrap(lang, createElement(FileMenuDropdown, {
    open: true, anchorRect: null, onClose: noop, uiLang: lang, activeSaveFormat: 'dwg', tabCount: 1, dirtyTabCount: 0,
    closableSavedTabCount: 0, hasAutosave: true, onNewBlank: noop, onOpenFiles: noop, onRestoreAutosave: noop,
    onDrawingVersions: noop, onSave: noop, onOpenSaveAs: noop, onSaveAll: noop, onSaveAllToFolder: noop,
    onSaveTemplate: noop, onOpenPlot: noop, onOpenBatchPdf: noop, onOpenBatchExport: noop,
    onOpenSplitParts: preview ? noop : undefined, onExportDwg: noop, onExportDxf: noop, onExportSvg: noop,
    onExportPng: noop, onExportETransmit: noop, onOpenAgentConnect: undefined, onOpenRename: noop,
    onDuplicateTab: noop, onCloseActiveTab: noop, onCloseOtherTabs: noop, onCloseSavedTabs: noop, onCloseAllTabs: noop,
  } as never));
  const root = parseMarkup(html);
  const out: SeenButton[] = [];
  let section = '';
  walk(root, (n) => {
    if (hasClass(n, 'file-menu-section-label')) section = clean(textOf(n));
    if (n.tag !== 'button' || !n.attrs['data-help-cmd']) return;
    const labelNode = n.children.find((c) => hasClass(c, 'file-menu-item-label'));
    out.push({ cmd: n.attrs['data-help-cmd'], at: 'file', group: section, label: stripCount(clean(textOf(labelNode ?? n))) });
  });
  return out;
}

function statusButtons(lang: AppLanguage, preview: boolean): SeenButton[] {
  const html = wrap(lang, createElement(StatusBar, {
    doc: createBlankDocument(), selectedCount: 0, uiLang: lang, onUpdateSettings: noop, onUpdateOsnap: noop,
    onRunCommand: noop, onSwitchSpace: noop, onOpenUnits: noop, onResetUcs: noop, onZoomExtents: noop,
    showPreviewFeatures: preview,
  } as never));
  const out: SeenButton[] = [];
  walk(parseMarkup(html), (n) => {
    if (n.tag !== 'button' || !n.attrs['data-help-cmd']) return;
    out.push({ cmd: n.attrs['data-help-cmd'], at: 'status', label: clean(textOf(n)) });
  });
  return out;
}

/** Every button a user can see in `lang`, with Preview features off (`core`) or on; `narrow` = below 1400 px. */
export function collectButtons(lang: AppLanguage, preview: boolean, narrow = false, aiEnabled = false): SeenButton[] {
  const out: SeenButton[] = [];
  const tabs = getVisibleRibbonTabs(preview);
  try {
    tabs.forEach((tab, i) => {
      setRibbonInventoryMode(true, tab, narrow);
      const root = parseMarkup(wrap(lang, createElement(Ribbon, ribbonProps(lang, preview, aiEnabled) as never)));
      if (i === 0) out.push(...topbarButtons(root));
      out.push(...ribbonButtons(root, tab));
    });
  } finally {
    setRibbonInventoryMode(false);
  }
  out.push(...fileMenuButtons(lang, preview), ...statusButtons(lang, preview));
  return out;
}

/** Labels and command of the canvas right-click menu, read from the CadCanvas source. */
export function contextMenuFromSource(src: string): Array<{ cmd: string; label: string }> {
  const a = src.indexOf('{/* Right-click CAD Context Menu */}');
  const b = src.indexOf('{!referenceDirection && dynamicEditor}', a);
  const blk = src.slice(a, b);
  return [...blk.matchAll(/data-help-cmd="([A-Z0-9]+)"[\s\S]*?>\s*\{__tr\("([^"]+)"\)\}/g)].map((m) => ({ cmd: m[1], label: m[2] }));
}
