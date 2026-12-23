import ribbonSource from '../../components/Ribbon.tsx?raw';
import { beforeAll, describe, expect, it } from 'vitest';
import { HELP_ARTICLES, HELP_SHORTCUTS, HELP_VIDEO_TUTORIALS, POWER_EDIT_HELP_ARTICLE_ID } from './helpContent';
import { getRibbonTabLabel, RIBBON_TAB_DISPLAY_INFO, type RibbonTabId } from './featureRegistry';
import { getLocalizedPowerEditGroupTitle, POWER_EDIT_RIBBON_GROUPS } from './powerEditCatalog';
import { getLoadedHelpLocale, loadAppLanguage, loadHelpLocale, trBi, trUi, type AppLanguage } from './i18n';

/**
 * F1 Help must send the user to Ribbon tabs, groups and buttons that exist in their language (beta.33 renamed
 * `ribbonTab::Output`/`Power Edit` in Danish, but the Help kept "Output" and "Avanceret").
 *
 * The check needs no list to maintain: the English Help (helpContent.ts) names tabs, groups and buttons in
 * English, and the localized Help is aligned with it by article id and step index. Wherever an English Help line
 * names one, the localized line must contain its name exactly as the Ribbon shows it in that language — read from
 * the UI locale keys (`ribbonTab::*`, group titles, button labels) and Ribbon.tsx itself.
 */

const LANGS: readonly AppLanguage[] = ['da', 'de', 'es', 'fr', 'it', 'nl', 'no', 'pl', 'pt', 'sv', 'tr', 'zh'];
const TAB_IDS = Object.keys(RIBBON_TAB_DISPLAY_INFO) as RibbonTabId[];

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** English phrasing that names a Ribbon tab: "Output tab", "Output ›", "Open Output -> …", "Output / Tools →". */
function englishTabMentions(text: string): RibbonTabId[] {
  const found: RibbonTabId[] = [];
  for (const id of TAB_IDS) {
    const label = escapeRe(RIBBON_TAB_DISPLAY_INFO[id].labelEn);
    const asTab = new RegExp(
      `(?<![\\w-])${label}(?=(?: Ribbon)? tabs?\\b| Tools\\b|\\s*(?:›|->|→)|\\s/\\s\\w+\\s*(?:›|->|→))` +
        `|\\btabs? \\(.*(?<![\\w-])${label}(?![\\w-]).*\\)` +
        `|\\b(?:on|from) the ${label} tab\\b`,
    );
    if (asTab.test(text)) found.push(id);
  }
  return found;
}

interface GroupTitle { en: string; label: (lang: AppLanguage) => string }

/** Every Ribbon group title, read from Ribbon.tsx and the Power Edit catalog, with its label per language. */
function ribbonGroupTitles(): GroupTitle[] {
  const titles: GroupTitle[] = [];
  const blocks = ribbonSource.split('className="ribbon-group-title"').slice(1).map((b) => b.slice(0, b.indexOf('</div>')));
  for (const block of blocks) {
    for (const m of block.matchAll(/\btr\("([^"]+)"\)/g)) titles.push({ en: m[1], label: (l) => trUi(m[1], l) });
    for (const m of block.matchAll(/\b(?:trBi|L)\('([^']+)', '([^']+)'/g)) {
      titles.push({ en: m[1], label: (l) => trBi(m[1], m[2], l) });
    }
    // `da ? 'Dansk' : 'English'` titles are not translated further: other languages show the English text.
    for (const m of block.matchAll(/\bda \? '([^']+)' : '([^']+)'/g)) {
      titles.push({ en: m[2], label: (l) => (l === 'da' ? m[1] : m[2]) });
    }
  }
  for (const g of POWER_EDIT_RIBBON_GROUPS) titles.push({ en: g.title, label: (l) => getLocalizedPowerEditGroupTitle(g, l) });
  // A one-word title ("Draw", "Annotate") is an ordinary word in Help prose; only check distinctive titles.
  return titles.filter((t) => /[\s&,]/.test(t.en));
}

interface ButtonLabel { en: string; cmds: string[]; label: (lang: AppLanguage) => string }

/** Ribbon button labels from Ribbon.tsx (`label="2D Nesting"` or `label={tr("Laser Clean")}`); ToolBtn translates both. */
function ribbonButtonLabels(): ButtonLabel[] {
  const byLabel = new Map<string, Set<string>>();
  for (const tag of ribbonSource.match(/<ToolBtn\b[^>]*>/g) ?? []) {
    const label = /\blabel=(?:\{tr\()?"([^"]+)"/.exec(tag)?.[1];
    if (!label) continue;
    const cmd = /\bcmd="([A-Z0-9]+)"/.exec(tag)?.[1];
    const cmds = byLabel.get(label) ?? new Set<string>();
    if (cmd) cmds.add(cmd);
    byLabel.set(label, cmds);
  }
  return [...byLabel].map(([en, cmds]) => ({ en, cmds: [...cmds], label: (l: AppLanguage) => trUi(en, l) }));
}

/**
 * An English line that names a Ribbon button: by its path ("Output -> Laser Clean", "Tools › Count"), with its
 * command ("Kerf Offset (KERFCOMP)"), or in a list of buttons ("The buttons follow the workflow: Geometry Doctor, …").
 */
function englishButtonMention(text: string, button: Pick<ButtonLabel, 'en' | 'cmds'>): boolean {
  const name = escapeRe(button.en);
  if (new RegExp(`(?:›|->|→)\\s*${name}(?![\\w-])`).test(text)) return true;
  if (button.cmds.some((cmd) => new RegExp(`(?<![\\w-])${name} \\(${cmd}\\b`).test(text))) return true;
  return /\bbuttons\b/.test(text) && new RegExp(`(?<![\\w-])${name}(?![\\w-])`).test(text);
}

/** An English line that navigates ("Output › Sheets & Publish", "the … group", "Package & Exchange: …"). */
function englishGroupMention(text: string, group: string): boolean {
  if (!text.includes(group)) return false;
  return /›|->|→|\bgroups?\b/.test(text) || text.startsWith(`${group}:`);
}

/** The localized line names the button as shown, or spells out an abbreviated label ("Laser-Berein." → "Laser-Bereinigung"). */
function mentionsLabel(local: string, label: string): boolean {
  // A label must not run on into a longer word ("Hörnfrigångar" is not the button "Hörnfrigång").
  for (let i = local.indexOf(label); i >= 0; i = local.indexOf(label, i + 1)) {
    if (label.endsWith('.') || !/^[\p{L}\p{N}]/u.test(local.slice(i + label.length))) return true;
  }
  const parts = label.split('.').map((p) => p.trim()).filter(Boolean);
  if (parts.length === 0 || !label.includes('.')) return false;
  let at = 0;
  for (const part of parts) {
    const i = local.indexOf(part, at);
    if (i < 0) return false;
    at = i + part.length;
  }
  return true;
}

/** The localized line names the tab as a word of its own: "Eksportér" is a verb, not the tab "Eksport". */
function mentionsTab(local: string, label: string): boolean {
  const latin = /[\p{Script=Latin}\p{N}]/u;
  for (let i = local.indexOf(label); i >= 0; i = local.indexOf(label, i + 1)) {
    const before = local.slice(0, i).slice(-1);
    const after = local.slice(i + label.length).slice(0, 1);
    if (!(latin.test(label.slice(0, 1)) && latin.test(before)) && !(latin.test(label.slice(-1)) && latin.test(after))) return true;
  }
  return false;
}

interface Pair { where: string; en: string; local: string }

function alignedPairs(lang: AppLanguage): Pair[] {
  const bundle = getLoadedHelpLocale(lang);
  const pairs: Pair[] = [];
  const add = (where: string, en: string | undefined, local: string | undefined) => {
    if (en && local) pairs.push({ where, en, local });
  };
  const addList = (where: string, en: readonly string[] | undefined, local: readonly string[] | undefined) => {
    if (!en || !local) return;
    if (en.length === local.length) en.forEach((line, i) => add(`${where}[${i}]`, line, local[i]));
    else add(where, en.join('\n'), local.join('\n'));
  };
  for (const art of HELP_ARTICLES) {
    const tr = bundle?.articles?.[art.id];
    if (!tr) continue;
    add(`${art.id}.title`, art.title, tr.title);
    add(`${art.id}.summary`, art.summary, tr.summary);
    add(`${art.id}.coreTitle`, art.coreTitle, tr.coreTitle);
    add(`${art.id}.coreSummary`, art.coreSummary, tr.coreSummary);
    // The Power Edit guide's steps are built from the Ribbon catalog in every language (helpContent.ts).
    if (art.id !== POWER_EDIT_HELP_ARTICLE_ID) addList(`${art.id}.steps`, art.steps, tr.steps);
    addList(`${art.id}.tips`, art.tips, tr.tips);
  }
  for (const sc of HELP_SHORTCUTS) {
    const tr = bundle?.shortcuts?.[sc.keys];
    add(`shortcut ${sc.keys}.action`, sc.action, tr?.action);
    // A shortcut's context column names the tab it belongs to when it is a tab ("Output").
    if (TAB_IDS.some((id) => RIBBON_TAB_DISPLAY_INFO[id].labelEn === sc.context)) {
      add(`shortcut ${sc.keys}.context`, `${sc.context} tab`, tr?.context ?? sc.context);
    }
  }
  // A video summary is Help text that sends the user to the Ribbon ("export straight from the Output tab"), so it
  // must use the tab names shown on screen. Video titles are the published films' titles and stay as published.
  for (const vid of HELP_VIDEO_TUTORIALS) add(`video ${vid.slug}.summary`, vid.summary, bundle?.videos?.[vid.slug]?.summary);
  return pairs;
}

describe('F1 Help names the Ribbon tabs, groups and buttons that exist in each language', () => {
  beforeAll(async () => {
    for (const lang of LANGS) {
      await loadAppLanguage(lang);
      await loadHelpLocale(lang);
    }
  });

  it('finds the tab and group mentions it guards (self-check)', () => {
    expect(englishTabMentions('Open Output -> 2D Nesting')).toEqual(['output']);
    expect(englishTabMentions('Open the Output tab -> CNC, Laser & Nesting group.')).toEqual(['output']);
    expect(englishTabMentions('Power Edit tab › Power Select')).toEqual(['poweredit']);
    expect(englishTabMentions('click Output / Tools → Split Parts')).toEqual(['tools', 'output']);
    expect(englishTabMentions('Switch Ribbon tabs (Home, Insert, Annotate, Parametric, View, Tools, Power Edit, Output) to …')).toHaveLength(8);
    expect(englishTabMentions('Under Rules & Output pick the engraving layer')).toEqual([]);
    expect(englishTabMentions('Power Edit Tools: When to Use Each One')).toEqual(['poweredit']);
    const groups = ribbonGroupTitles().map((g) => g.en);
    expect(groups).toEqual(expect.arrayContaining(['CNC, Laser & Nesting', 'Parts, Laser & Nesting', 'Sheets & Publish', 'Power Select']));
    expect(englishGroupMention('Dimensions, Text & Leaders', 'Text & Leaders')).toBe(false);
    expect(englishGroupMention('Output › Sheets & Publish › Sheets (LAYOUT)', 'Sheets & Publish')).toBe(true);
    expect(englishGroupMention('Package & Exchange: ETRANSMIT makes a ZIP', 'Package & Exchange')).toBe(true);
    const laser = { en: 'Laser Clean', cmds: ['LASERCLEAN'] };
    expect(englishButtonMention('Open Output -> Laser Clean (or type LASERCLEAN)', laser)).toBe(true);
    expect(englishButtonMention('3. Laser Clean (LASERCLEAN) — strip the title block', laser)).toBe(true);
    expect(englishButtonMention('The buttons follow the workflow: Geometry Doctor, Laser Clean and Cut List.', laser)).toBe(true);
    expect(englishButtonMention('Use Laser Clean on the parts', laser)).toBe(false);
    expect(mentionsLabel('Öffnen Sie Ausgabe → Laser-Bereinigung', 'Laser-Berein.')).toBe(true);
    expect(mentionsLabel('Öffnen Sie Ausgabe → Laser-Bereinigung', 'Laserrens')).toBe(false);
    expect(mentionsLabel('Knapparna: Hörnfrigångar (Dogbone), Kaplista', 'Hörnfrigång')).toBe(false);
    expect(mentionsLabel('Knapparna: Hörnfrigång, Kaplista', 'Hörnfrigång')).toBe(true);
    expect(mentionsTab('Eksportér din tegning direkte fra fanen Output.', 'Eksport')).toBe(false);
    expect(mentionsTab('Eksportér din tegning direkte fra fanen Eksport.', 'Eksport')).toBe(true);
    expect(mentionsTab('eksporter rett fra Utdata-fanen.', 'Utdata')).toBe(true);
    expect(mentionsTab('直接从“输出”选项卡导出', '输出')).toBe(true);
    expect(englishTabMentions('The Power Edit tab also offers SIMPLIFYCURVES')).toEqual(['poweredit']);
    expect(ribbonButtonLabels().map((b) => b.en)).toEqual(expect.arrayContaining(['2D Nesting', 'Laser Clean']));
    expect(getRibbonTabLabel('output', 'da')).not.toBe('Output');
  });

  it.each(LANGS)('%s: every tab, group and button the Help sends the user to exists in the Ribbon', (lang) => {
    const groups = ribbonGroupTitles();
    const buttons = ribbonButtonLabels();
    const problems: string[] = [];
    for (const { where, en, local } of alignedPairs(lang)) {
      for (const tab of englishTabMentions(en)) {
        const label = getRibbonTabLabel(tab, lang);
        if (!mentionsTab(local, label)) problems.push(`${where}: tab "${label}" (en "${RIBBON_TAB_DISPLAY_INFO[tab].labelEn}") missing in: ${local}`);
      }
      for (const g of groups) {
        if (!englishGroupMention(en, g.en)) continue;
        const label = g.label(lang);
        if (!local.includes(label)) problems.push(`${where}: group "${label}" (en "${g.en}") missing in: ${local}`);
      }
      // "Annotate › Dim, Leader & Data Tools" names a group, not the "Dim" button.
      const enPath = groups.reduce((text, g) => text.split(g.en).join('§'), en);
      for (const b of buttons) {
        // An article title names a topic ("Clean → Dog-bones → Kerf → G-code"), not a button to click.
        if (/\.(?:core)?[tT]itle$/.test(where)) continue;
        // "Kerf Offset" names that button, not also the "Offset" button.
        const own = buttons.reduce((text, o) => (o.en.length > b.en.length && o.en.includes(b.en) ? text.split(o.en).join('§') : text), enPath);
        if (!englishButtonMention(own, b)) continue;
        const label = b.label(lang);
        if (!mentionsLabel(local, label)) problems.push(`${where}: button "${label}" (en "${b.en}") missing in: ${local}`);
      }
    }
    expect(problems).toEqual([]);
  });
});
