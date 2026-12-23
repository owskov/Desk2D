import { formatUi, trFmt, type AppLanguage } from './i18n';

/**
 * PDFCLIP texts and option keywords in every app language.
 *
 * The engine writes English text from the templates below. The command bar and history show the same
 * template from the UI locale files with the option keywords of the current language. The parser accepts
 * the keywords of every language and the English ones, so typed commands and scripts keep working when
 * the language changes. The keywords live here, not in the lazily loaded locale files, because the parser
 * must know all of them before a language is loaded.
 */
export type PdfClipKeyword = 'OFF' | 'NEXT' | 'PREV' | 'PAGE' | 'UNLOCK';

interface KeywordWords {
  readonly off: string;
  readonly next: string;
  readonly prev: string;
  readonly pageWord: string;
  readonly unlock: string;
}

export const PDFCLIP_KEYWORDS: Readonly<Record<AppLanguage, KeywordWords>> = {
  en: { off: 'OFF', next: 'NEXT', prev: 'PREV', pageWord: 'PAGE', unlock: 'UNLOCK' },
  da: { off: 'FJERN', next: 'NÆSTE', prev: 'FORRIGE', pageWord: 'SIDE', unlock: 'OPLÅS' },
  de: { off: 'ENTFERNEN', next: 'NÄCHSTE', prev: 'VORHERIGE', pageWord: 'SEITE', unlock: 'ENTSPERREN' },
  es: { off: 'QUITAR', next: 'SIGUIENTE', prev: 'ANTERIOR', pageWord: 'PÁGINA', unlock: 'DESBLOQUEAR' },
  fr: { off: 'RETIRER', next: 'SUIVANTE', prev: 'PRÉCÉDENTE', pageWord: 'PAGE', unlock: 'DÉVERROUILLER' },
  it: { off: 'RIMUOVI', next: 'SUCCESSIVA', prev: 'PRECEDENTE', pageWord: 'PAGINA', unlock: 'SBLOCCA' },
  nl: { off: 'VERWIJDER', next: 'VOLGENDE', prev: 'VORIGE', pageWord: 'PAGINA', unlock: 'ONTGRENDEL' },
  pl: { off: 'USUŃ', next: 'NASTĘPNA', prev: 'POPRZEDNIA', pageWord: 'STRONA', unlock: 'ODBLOKUJ' },
  pt: { off: 'REMOVER', next: 'PRÓXIMA', prev: 'ANTERIOR', pageWord: 'PÁGINA', unlock: 'DESBLOQUEAR' },
  sv: { off: 'TABORT', next: 'NÄSTA', prev: 'FÖREGÅENDE', pageWord: 'SIDA', unlock: 'LÅSUPP' },
  no: { off: 'FJERN', next: 'NESTE', prev: 'FORRIGE', pageWord: 'SIDE', unlock: 'LÅSOPP' },
  tr: { off: 'KALDIR', next: 'SONRAKİ', prev: 'ÖNCEKİ', pageWord: 'SAYFA', unlock: 'KİLİDİAÇ' },
  zh: { off: '删除', next: '下一页', prev: '上一页', pageWord: '页码', unlock: '解锁' },
};

const WORD_KEYWORD: Readonly<Record<keyof KeywordWords, PdfClipKeyword>> = {
  off: 'OFF', next: 'NEXT', prev: 'PREV', pageWord: 'PAGE', unlock: 'UNLOCK',
};

/** Case, accents and spaces do not matter: "næste", "Seite", "sonraki" and "ta bort" all match. */
export function foldPdfClipWord(word: string): string {
  return word.trim().toUpperCase().normalize('NFD').replace(/\p{M}/gu, '').replace(/\s+/g, '');
}

const KEYWORD_BY_WORD: ReadonlyMap<string, PdfClipKeyword> = (() => {
  const map = new Map<string, PdfClipKeyword>([['REMOVE', 'OFF'], ['CLEAR', 'OFF'], ['P', 'PAGE']]);
  for (const words of Object.values(PDFCLIP_KEYWORDS)) {
    for (const [slot, keyword] of Object.entries(WORD_KEYWORD) as Array<[keyof KeywordWords, PdfClipKeyword]>) {
      map.set(foldPdfClipWord(words[slot]), keyword);
    }
  }
  return map;
})();

export function pdfClipKeyword(input: string): PdfClipKeyword | null {
  return KEYWORD_BY_WORD.get(foldPdfClipWord(input)) ?? null;
}

/** "PAGE 2", "SIDE 2", "P 2" or a bare "2". Null when the input names no page. */
export function pdfClipPageNumber(input: string): number | null {
  const text = input.trim();
  if (/^\d+$/.test(text)) return parseInt(text, 10);
  const m = /^(.+?)\s+(\d+)$/s.exec(text);
  return m && pdfClipKeyword(m[1]) === 'PAGE' ? parseInt(m[2], 10) : null;
}

/** Anything PDFCLIP itself answers, so a typed command name can end it instead. */
export function isPdfClipInput(input: string): boolean {
  return pdfClipKeyword(input) !== null || pdfClipPageNumber(input) !== null;
}

/** English source templates. Each one is a key in `locales/ui/*.json`. */
export const PDFCLIP_TEXT = {
  pick: 'PDFCLIP: Click the PDF underlay to clip or change pages:',
  pickHint: 'PDFCLIP: Click a PDF underlay in the drawing, or press Esc to cancel:',
  allLocked: 'PDFCLIP: Every visible PDF underlay is on a locked layer. Click the one to unlock, or press Esc to cancel:',
  locked: 'PDFCLIP: "{name}" is on the locked layer "{layer}". Unlock it with [{unlock}], or click another PDF underlay:',
  lockedOnly: 'PDFCLIP: "{name}" is on the locked layer "{layer}". Unlock it with [{unlock}], or press Esc to cancel:',
  corner1: 'PDFCLIP ({name}, p.{page}/{count}): Pick first clip corner, or [{off}/{next}/{prev}/{pageWord} <n>]:',
  corner2: 'PDFCLIP: Specify opposite rectangular clip corner:',
  pagePrompt: 'PDFCLIP ({name}): Enter page number (1–{count}):',
  start: 'PDFCLIP: Pick 2 corners to clip "{name}", type {off} to remove clip, {next}/{prev}, or {pageWord} <n> (1..{count}).',
  hidden: 'PDFCLIP: Make a PDF underlay visible and unlock or thaw its layer, then try again.',
  none: 'PDFCLIP: No PDF underlay in this drawing. Attach one with PDFATTACH.',
  miss: 'PDFCLIP: No selectable PDF underlay there. Click on or inside a PDF underlay.',
  lockedLog: 'PDFCLIP: "{name}" is on the locked layer "{layer}". Choose [{unlock}] to unlock the layer and continue.',
  unlocked: 'PDFCLIP: Unlocked layer "{layer}". Ctrl+Z locks it again.',
  pickLog: 'PDFCLIP: Click a PDF underlay in the drawing, or press Esc to cancel.',
  missing: 'PDFCLIP: Missing target PDF underlay.',
  applied: 'PDFCLIP: Applied rectangular clipping boundary to PDF underlay.',
  gone: 'PDFCLIP: Target PDF underlay no longer exists.',
  samePage: 'PDFCLIP: "{name}" is already on page {page}/{count}.',
  switched: 'PDFCLIP: Switched "{name}" to page {page}/{count}.',
  noClip: 'PDFCLIP: "{name}" has no clipping boundary.',
  removed: 'PDFCLIP: Removed clipping boundary from "{name}".',
  range: 'PDFCLIP: Page number out of range (valid: 1–{count}).',
} as const;

export type PdfClipTextKey = keyof typeof PDFCLIP_TEXT;

/** Canvas label of a PDF underlay frame. A key in `locales/ui/*.json` as well. */
export const PDF_UNDERLAY_LABEL = 'PDF: {name} (p.{page}/{count})';

const INVALID_INPUT = 'Invalid input {input} for {cmd}.';
const NUMBER_VARS: ReadonlySet<string> = new Set(['page', 'count']);

function keywordVars(lang: AppLanguage): Record<string, string> {
  return { ...PDFCLIP_KEYWORDS[lang] };
}

/** English engine text for a template. */
export function pdfClipEn(key: PdfClipTextKey, vars: Record<string, string | number> = {}): string {
  return formatUi(PDFCLIP_TEXT[key], { ...keywordVars('en'), ...vars });
}

interface Matcher { readonly template: string; readonly re: RegExp; readonly names: readonly string[] }

let matchers: Matcher[] | null = null;

function buildMatchers(): Matcher[] {
  const en = keywordVars('en');
  return Object.values(PDFCLIP_TEXT).map((template) => {
    const names: string[] = [];
    const source = template.split(/(\{\w+\})/).map((part) => {
      const name = /^\{(\w+)\}$/.exec(part)?.[1];
      if (!name) return part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      if (Object.prototype.hasOwnProperty.call(en, name)) return en[name].replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      names.push(name);
      return NUMBER_VARS.has(name) ? '(\\d+)' : '([\\s\\S]*)';
    }).join('');
    return { template, re: new RegExp(`^${source}$`), names };
  });
}

/**
 * The PDFCLIP prompt or history line in `lang`, with that language's keywords. PDF names, layer names
 * and typed text stay as written. Null for English and for text that is not a PDFCLIP message.
 */
export function pdfClipText(text: string, lang: AppLanguage): string | null {
  if (lang === 'en') return null;
  const invalid = /^Invalid input ("[\s\S]*") for PDFCLIP\.$/.exec(text);
  if (invalid) return trFmt(INVALID_INPUT, { input: invalid[1], cmd: 'PDFCLIP' }, lang);
  if (!text.startsWith('PDFCLIP')) return null;
  matchers ??= buildMatchers();
  for (const { template, re, names } of matchers) {
    const m = re.exec(text);
    if (!m) continue;
    const vars = keywordVars(lang);
    names.forEach((name, i) => { vars[name] = m[i + 1]; });
    return trFmt(template, vars, lang);
  }
  return null;
}

export function pdfUnderlayLabel(name: string, page: number, count: number, lang: AppLanguage): string {
  return trFmt(PDF_UNDERLAY_LABEL, { name, page, count }, lang);
}
