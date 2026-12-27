import type { AppLanguage } from './i18n';

/**
 * Everyday words for making a line dashed (stregtype-indgang-01): dashed, dotted, hidden edge, centerline and linetype
 * in all 13 languages. They lead to the Linetype choice (LINETYPE) both in F1 Help search and on the Command Line.
 * Kept in their own list, so the general F1 word lists (helpEverydayWords.ts) can change without touching them.
 *
 * The codes other programs and files use (DASHED, HIDDEN …) are found in every language.
 */

/** Words for a centre line also name the command that draws one (CENTERLINE), as »Did you mean«. */
const CENTER = Symbol('center');
type Word = string | readonly [string, typeof CENTER];

const CODES: readonly Word[] = ['dashed', 'dashed2', 'hidden', 'dashdot', 'phantom', 'continuous', 'ltype', 'linetype'];

const WORDS: Readonly<Record<AppLanguage, readonly Word[]>> = {
  en: ['line type', 'line style', 'dashed line', 'dotted', 'dotted line', 'hidden line', 'hidden edge', 'broken line',
    'stippled', 'dash dot', 'dash-dot', ['centerline', CENTER], ['center line', CENTER], ['centre line', CENTER], ['centreline', CENTER]],
  da: ['stregtype', 'linjetype', 'stiplet', 'stiplede', 'stiplet streg', 'stiplet linje', 'prikket', 'prikket streg',
    'prikket linje', 'skjult kant', 'skjulte kanter', 'skjult linje', 'streg-prik', 'stregprik', 'linjestil', 'stregstil',
    ['centerlinje', CENTER], ['centerstreg', CENTER], ['midterlinje', CENTER]],
  de: ['linientyp', 'linienart', 'linienstil', 'gestrichelt', 'gestrichelte linie', 'strichlinie', 'gepunktet',
    'gepunktete linie', 'punktlinie', 'verdeckte kante', 'verdeckte linie', 'strichpunktlinie', 'strichpunkt',
    ['mittellinie', CENTER]],
  es: ['tipo de línea', 'tipo de linea', 'estilo de línea', 'discontinua', 'línea discontinua', 'linea discontinua',
    'línea de trazos', 'punteada', 'línea punteada', 'arista oculta', 'línea oculta', 'trazo y punto',
    ['eje de simetría', CENTER], ['línea de eje', CENTER]],
  fr: ['type de ligne', 'style de ligne', 'pointillé', 'pointillés', 'ligne pointillée', 'tirets', 'ligne en tirets',
    'ligne discontinue', 'arête cachée', 'ligne cachée', 'trait mixte', 'trait-point',
    ["trait d'axe", CENTER], ["ligne d'axe", CENTER]],
  it: ['tipo di linea', 'tipo linea', 'stile linea', 'tratteggiata', 'linea tratteggiata', 'punteggiata',
    'linea punteggiata', 'spigolo nascosto', 'linea nascosta', 'tratto-punto', 'linea tratto punto',
    ["linea d'asse", CENTER], ['linea di mezzeria', CENTER]],
  nl: ['lijntype', 'lijnsoort', 'lijnstijl', 'gestreept', 'gestreepte lijn', 'stippellijn', 'gestippeld',
    'gestippelde lijn', 'verborgen rand', 'verborgen lijn', 'streep-punt', 'streeppuntlijn',
    ['hartlijn', CENTER], ['middellijn', CENTER]],
  no: ['linjetype', 'strektype', 'linjestil', 'stiplet', 'stiplede', 'stiplet linje', 'prikket', 'prikket linje',
    'skjult kant', 'skjult linje', 'strek-prikk', 'strekprikk', ['senterlinje', CENTER], ['midtlinje', CENTER]],
  pl: ['rodzaj linii', 'typ linii', 'styl linii', 'kreskowa', 'linia kreskowa', 'przerywana', 'linia przerywana',
    'kropkowa', 'linia kropkowa', 'linia punktowa', 'krawędź niewidoczna', 'linia niewidoczna', 'kreska-kropka',
    ['linia osiowa', CENTER], ['oś symetrii', CENTER]],
  pt: ['tipo de linha', 'estilo de linha', 'tracejada', 'linha tracejada', 'pontilhada', 'linha pontilhada',
    'aresta oculta', 'linha oculta', 'traço-ponto', 'traço ponto', ['linha de centro', CENTER], ['linha de eixo', CENTER]],
  sv: ['linjetyp', 'linjestil', 'streckad', 'streckad linje', 'prickad', 'prickad linje', 'dold kant', 'dold linje',
    'streck-punkt', 'streckpunkt', ['centrumlinje', CENTER], ['mittlinje', CENTER]],
  tr: ['çizgi tipi', 'çizgi türü', 'çizgi stili', 'kesikli', 'kesikli çizgi', 'noktalı', 'noktalı çizgi', 'gizli kenar',
    'gizli çizgi', 'çizgi-nokta', ['eksen çizgisi', CENTER], ['merkez çizgisi', CENTER]],
  zh: ['线型', '虚线', '点线', '隐藏线', '点划线', '线条样式', '线条类型', ['中心线', CENTER]],
};

function entries(lang: AppLanguage): ReadonlyArray<readonly [string, readonly string[]]> {
  const seen = new Set<string>();
  const out: Array<readonly [string, readonly string[]]> = [];
  for (const w of [...(WORDS[lang] ?? []), ...CODES]) {
    const [phrase, center] = typeof w === 'string' ? [w, false] : [w[0], true];
    if (seen.has(phrase)) continue;
    seen.add(phrase);
    out.push([phrase, center ? ['LINETYPE', 'CENTERLINE'] : ['LINETYPE']]);
  }
  return out;
}

/** F1 Help: [phrase, commands] like the other everyday words; LINETYPE is the best answer. */
export const LINETYPE_EVERYDAY_WORDS: Readonly<Record<AppLanguage, ReadonlyArray<readonly [string, readonly string[]]>>> =
  Object.fromEntries((Object.keys(WORDS) as AppLanguage[]).map((lang) => [lang, entries(lang)])) as Record<
    AppLanguage,
    ReadonlyArray<readonly [string, readonly string[]]>
  >;

const upperCache = new Map<AppLanguage, readonly string[]>();
function upperPhrases(lang: AppLanguage): readonly string[] {
  let list = upperCache.get(lang);
  if (!list) {
    list = (LINETYPE_EVERYDAY_WORDS[lang] ?? LINETYPE_EVERYDAY_WORDS.en).map(([p]) => p.toUpperCase());
    upperCache.set(lang, list);
  }
  return list;
}

/**
 * Command Line: true when `query` is one of these words in `lang` (or English), a whole word of one, or (from 3
 * letters) the beginning of one. Only offers the Linetype choice in the suggestions; it never runs a command by itself.
 */
export function isLinetypeWord(query: string, lang: AppLanguage = 'en'): boolean {
  const q = query.trim().toUpperCase().replace(/\s+/g, ' ');
  if (!q) return false;
  const lists = lang === 'en' ? [upperPhrases('en')] : [upperPhrases(lang), upperPhrases('en')];
  for (const list of lists) {
    for (const p of list) {
      if (p === q) return true;
      if (q.length >= 3 && p.startsWith(q)) return true;
      if (q.includes(' ') && (` ${q} `).includes(` ${p} `)) return true;
    }
  }
  return false;
}
