/**
 * The one word list for what a layer or block name says it holds: cut, hole, engraving, bend, dimension, text,
 * centre line or construction line, in all 13 app languages (laser-lagnavne-01).
 *
 * Laser Clean, Laser Studio, AI → Laser, 2D Nesting, CNC, the Pre-Export Check and the SVG/DXF cutting files all
 * read names through `cutLayerNames.ts` and `laser/layerRoles.ts`, which build their sets from this list. Kept free of
 * imports, because the core library loads it.
 *
 * Words are compared after `canonicalCadToken`: lower case, accents dropped (KESİM = kesim, GRAVAÇÃO = gravacao), but
 * å, ä, ö and ü kept, because Danish, Swedish, German and Turkish write those without accents as aa, ae, oe and ue
 * (listed where they are used). A word is only listed when it means nothing else in another app language; the
 * doubtful ones are named at the end of this file.
 */

export type LayerWordRole = 'cut' | 'hole' | 'engrave' | 'bend' | 'dimension' | 'text' | 'centerline' | 'construction';

export const LAYER_WORD_LANGS = ['en', 'da', 'de', 'sv', 'no', 'nl', 'fr', 'es', 'it', 'pt', 'pl', 'tr', 'zh'] as const;
export type LayerWordLang = (typeof LAYER_WORD_LANGS)[number];

export interface LayerWords {
  /** A whole token of the name (`TEKST-1`, `AM_7_DIM_ISO`, `Lineas_auxiliares`). Chinese words may be part of a longer name. */
  words?: readonly string[];
  /** Only when it is the whole name, ignoring numbers and paper sizes (`FOLD`, `A3_AXE`): also a common part name. */
  whole?: readonly string[];
  /** Long compounds that also count inside another word (`PLADE_BUKKELINJER2`). */
  inside?: readonly string[];
  /**
   * Cut words that also name a section view (CORTE, COUPE, SNIT): they say cut only when no other word in the name
   * says what the layer is, like the hole words.
   */
  weak?: readonly string[];
}

export const LAYER_NAME_WORDS: Record<LayerWordRole, Partial<Record<LayerWordLang, LayerWords>>> = {
  cut: {
    en: { words: ['cut', 'cutting', 'contour', 'contours', 'outline', 'outlines', 'laser', 'profile'] },
    da: { words: ['skær', 'skaer', 'skære', 'skaere', 'skæring', 'skaering', 'udskæring', 'udskaering', 'kontur', 'konturen', 'profil'], weak: ['snit'] },
    de: { words: ['schnitt', 'schneiden', 'zuschnitt', 'laserschnitt', 'kontur', 'konturen', 'profil'] },
    sv: { words: ['skär', 'skära', 'skärning', 'skarning', 'kontur'], weak: ['snitt'] },
    no: { words: ['skjær', 'skjaer', 'skjæring', 'skjaering', 'kutt', 'kontur'], weak: ['snitt'] },
    nl: { words: ['snijden', 'snij', 'snijlijn', 'snijlijnen', 'snijcontour', 'contour'], weak: ['snit'] },
    fr: { words: ['découpe', 'découpage', 'contour', 'contours'], weak: ['coupe'] },
    es: { words: ['cortar', 'contorno', 'contornos'], weak: ['corte', 'cortes'] },
    it: { words: ['taglio', 'tagli', 'contorno', 'contorni'] },
    pt: { words: ['cortar', 'contorno', 'contornos'], weak: ['corte', 'cortes'] },
    pl: { words: ['cięcie', 'wycinanie', 'kontur', 'kontury'] },
    tr: { words: ['kesim', 'kesme', 'kontur'] },
    zh: { words: ['切割', '切割线', '轮廓'] },
  },
  hole: {
    en: { words: ['hole', 'holes'] },
    da: { words: ['hul', 'huller', 'hullet'] },
    de: { words: ['bohrung', 'bohrungen', 'loch', 'löcher', 'loecher'] },
    sv: { words: ['hål', 'hålen', 'hålet'] },
    // `hull` alone is left out (en: ship hull); the forms with an ending mean only holes.
    no: { words: ['hullene', 'hulla'] },
    nl: { words: ['gat', 'gaten'] },
    fr: { words: ['trou', 'trous', 'perçage'] },
    es: { words: ['agujero', 'agujeros'] },
    it: { words: ['foro', 'fori'] },
    pt: { words: ['furo', 'furos'] },
    pl: { words: ['otwór', 'otwory'] },
    tr: { words: ['delik', 'delikler'] },
    zh: { words: ['孔'] },
  },
  engrave: {
    en: { words: ['engrave', 'engraving', 'etch', 'etching', 'raster', 'fill', 'fills'], inside: ['engraving', 'engrave'] },
    da: { words: ['gravér', 'gravere', 'gravering'], inside: ['gravering'] },
    de: { words: ['gravur', 'gravieren', 'gravierung'] },
    sv: { words: ['gravyr', 'gravera', 'gravering'] },
    no: { words: ['gravere', 'gravering'] },
    nl: { words: ['graveren', 'graveer', 'gravure'] },
    fr: { words: ['gravure', 'graver', 'gravage'] },
    es: { words: ['grabado', 'grabados', 'grabar'] },
    it: { words: ['incisione', 'incisioni'] },
    pt: { words: ['gravação', 'gravar', 'gravura'] },
    pl: { words: ['grawerowanie', 'grawer', 'grawerunek'] },
    tr: { words: ['gravür', 'gravur'] },
    zh: { words: ['雕刻', '刻字'] },
  },
  bend: {
    en: { words: ['bend', 'bends', 'bendline', 'bendlines', 'foldline', 'foldlines', 'bendup', 'benddown', 'tangent', 'tangents'], whole: ['fold', 'folds'], inside: ['bendline', 'foldline'] },
    da: { words: ['buk', 'bukke', 'bukkelinje', 'bukkelinjer', 'bukning', 'kantbuk', 'kantbukning', 'bøj', 'bøjning', 'boejning', 'bøjelinje', 'bøjelinjer'], inside: ['bukkelinje'] },
    de: { words: ['biegelinie', 'biegelinien', 'biegen', 'biegung', 'abkantung', 'abkanten'], whole: ['biege'], inside: ['biegelinie'] },
    sv: { words: ['bockning', 'bockningslinje', 'bockningslinjer', 'bocka'], whole: ['bock'] },
    no: { words: ['bøy', 'bøying', 'boeying', 'bøyelinje', 'bøyelinjer', 'boeyelinje', 'boeyelinjer', 'kantbøy'] },
    nl: { words: ['buigen', 'buiglijn', 'buiglijnen', 'vouw', 'vouwlijn', 'vouwlijnen'] },
    fr: { words: ['pliage', 'pliure'], whole: ['pli', 'plis'] },
    es: { words: ['plegado', 'plegados', 'pliegue', 'pliegues', 'doblez'] },
    it: { words: ['piega', 'pieghe', 'piegatura'] },
    pt: { words: ['dobragem', 'dobramento'] },
    pl: { words: ['gięcie', 'gięcia', 'zagięcie', 'zagięcia'] },
    tr: { words: ['büküm', 'bukum', 'bükme', 'bukme'] },
    zh: { words: ['折弯', '折弯线', '弯折'] },
  },
  dimension: {
    en: { words: ['dim', 'dims', 'dimension', 'dimensions', 'dimensioning', 'gdt', 'leader', 'leaders'], whole: ['measure', 'tol', 'tolerance'], inside: ['dimension'] },
    da: { words: ['maal', 'mål', 'maalsaetning', 'målsætning', 'bemaal', 'bemål', 'bemaaling', 'bemåling'], inside: ['maalsaetning', 'målsætning', 'bemaaling'] },
    de: { words: ['bemassung', 'bemaßung', 'maßlinie', 'masslinie'], whole: ['mass', 'masse'], inside: ['bemassung', 'bemaßung'] },
    sv: { words: ['mått', 'måttsättning', 'mattsattning', 'måttlinje'] },
    no: { words: ['målsetting', 'maalsetting', 'dimensjon', 'dimensjoner'] },
    nl: { words: ['maatvoering', 'bemating', 'maatlijn', 'maatlijnen'], whole: ['maat'] },
    fr: { words: ['cotation', 'cotations'], whole: ['cote', 'cotes'] },
    es: { words: ['cota', 'cotas', 'acotación', 'dimensiones'] },
    it: { words: ['quotatura', 'quotature'], whole: ['quota'] },
    pt: { words: ['cota', 'cotas', 'cotagem', 'dimensão', 'dimensões'] },
    pl: { words: ['wymiar', 'wymiary', 'wymiarowanie'] },
    tr: { words: ['ölçü', 'olcu', 'ölçüler', 'olculer', 'ölçülendirme', 'olculendirme', 'boyut', 'boyutlar'] },
    zh: { words: ['尺寸', '标注', '尺寸标注'] },
  },
  // Notes layers too (NOTITIES, NOTIZEN, UWAGI …): drawing notes and their guide lines are never cut or engraved.
  text: {
    en: { words: ['text', 'texts', 'txt', 'note', 'notes', 'anno', 'annotation', 'annotations', 'attrib', 'attribute', 'bom'], whole: ['label', 'labels'] },
    da: { words: ['tekst', 'tekster', 'stykliste', 'noter', 'notater', 'bemærkninger', 'bemaerkninger'] },
    de: { words: ['beschriftung', 'texte', 'notizen', 'hinweise', 'anmerkungen', 'bemerkungen'] },
    sv: { words: ['texter', 'anteckningar', 'noteringar'] },
    no: { words: ['notater', 'merknader'] },
    nl: { words: ['teksten', 'notities', 'opmerkingen', 'aantekeningen'] },
    fr: { words: ['texte', 'textes', 'remarques'] },
    es: { words: ['texto', 'textos', 'nota', 'notas', 'anotación'] },
    it: { words: ['testo', 'nota', 'annotazioni'] },
    pt: { words: ['texto', 'textos', 'nota', 'notas', 'anotação', 'observações'] },
    pl: { words: ['teksty', 'opis', 'opisy', 'uwagi', 'notatki'] },
    tr: { words: ['metin', 'metinler', 'yazı', 'yazılar', 'notlar', 'açıklamalar'] },
    zh: { words: ['文字', '文本', '注释', '备注', '说明'] },
  },
  centerline: {
    en: { words: ['centerline', 'centerlines', 'centreline', 'centrelines', 'centermark', 'centermarks', 'centremark'], whole: ['center', 'centre', 'cl', 'axis', 'axes', 'centers', 'centres'], inside: ['centerline', 'centreline'] },
    da: { words: ['midtlinje', 'midtlinjer', 'centerlinje', 'centerlinjer'], whole: ['akse', 'akser', 'midt'], inside: ['midtlinje'] },
    de: { words: ['mittellinie', 'mittellinien'], whole: ['mitte', 'achse', 'achsen'], inside: ['mittellinie'] },
    sv: { words: ['centrumlinje', 'centrumlinjer', 'mittlinje', 'mittlinjer'], whole: ['centrum'] },
    no: { words: ['senterlinje', 'senterlinjer'] },
    nl: { words: ['hartlijn', 'hartlijnen', 'aslijn', 'aslijnen'] },
    es: { whole: ['eje', 'ejes'] },
    it: { whole: ['asse'] },
    pt: { whole: ['eixo', 'eixos'] },
    pl: { words: ['osiowa', 'osiowe'] },
    tr: { words: ['eksen', 'eksenler'] },
    zh: { words: ['中心线', '轴线'] },
  },
  construction: {
    en: { words: ['construction', 'constr', 'auxiliary', 'defpoints', 'viewport', 'vport', 'xref'], whole: ['const', 'aux', 'ref', 'reference', 'guide', 'guides', 'help'], inside: ['defpoints', 'construction'] },
    da: { words: ['hjælp', 'hjaelp', 'hjælpelinje', 'hjælpelinjer', 'hjaelpelinje', 'hjaelpelinjer'], inside: ['hjælpelinje', 'hjaelpelinje'] },
    de: { words: ['hilfslinie', 'hilfslinien'], inside: ['hilfslinie'] },
    sv: { words: ['hjälplinje', 'hjälplinjer', 'hjalplinje', 'hjalplinjer'] },
    no: { words: ['hjelpelinje', 'hjelpelinjer'] },
    nl: { words: ['hulplijn', 'hulplijnen'] },
    fr: { words: ['auxiliaire', 'auxiliaires'] },
    es: { words: ['auxiliar', 'auxiliares'] },
    it: { words: ['ausiliaria', 'ausiliarie', 'ausiliario', 'ausiliari'] },
    pt: { words: ['auxiliar', 'auxiliares'] },
    pl: { words: ['pomocnicza', 'pomocnicze'] },
    tr: { words: ['yardımcı'] },
    zh: { words: ['辅助线', '构造线'] },
  },
};

/**
 * Left out on purpose, because they mean something else in another app language or in the same one (laser-lagnavne-01):
 * dobra (pt bend; pl "good"), maten (nl dimensions; sv "the food"),
 * matt (sv dimension; en "matte"), hull (no hole; en ship hull), hal (sv hole without ring; da/nl "hall"),
 * testi (it texts; tr "jug"), axe (fr axis; en "axe", a part shape), assi (it axes; de slang), quote (it dimensions; en "quote"), oś/os (pl axis; da "us"),
 * middellijn (nl centre line; also "diameter"), ausschnitt (de cutout; also "detail view"), konstruktion /
 * construcción / costruzione / construção (also the building itself in architectural drawings), marking words
 * (markering is also "selection" in da/sv), not (tr note; en "not"), boy (no bend without ø; en "boy").
 */
export const LEFT_OUT_LAYER_WORDS: readonly string[] = [
  'dobra', 'axe', 'maten', 'matt', 'hull', 'hal', 'testi', 'assi', 'quote', 'os', 'middellijn', 'ausschnitt',
  'konstruktion', 'construccion', 'costruzione', 'construcao', 'markering', 'not', 'boy',
];

/**
 * A name token in the form the word list compares: lower case, accents dropped, ı → i, ł → l. The rings and dots of
 * å, ä, ö and ü stay (MÅL ≠ MAL). Tokens with only a–z, 0–9, æ, ø, å, ä, ö, ü and ß come back unchanged.
 */
export function canonicalCadToken(token: string): string {
  const lower = token.toLowerCase();
  if (/^[a-z0-9æøåäöüß]*$/.test(lower)) return lower;
  return lower
    .normalize('NFD')
    .replace(/[\u0300-\u0307\u0309\u030B-\u036F]/g, '')
    .normalize('NFC')
    .replace(/ı/g, 'i')
    .replace(/ł/g, 'l');
}

/** Every word of one role (all languages, all kinds unless `kinds` is given), in canonical form. */
export function layerWordsOf(role: LayerWordRole, kinds: ReadonlyArray<keyof LayerWords> = ['words']): string[] {
  const out: string[] = [];
  for (const lang of LAYER_WORD_LANGS) {
    const entry = LAYER_NAME_WORDS[role][lang];
    if (!entry) continue;
    for (const kind of kinds) for (const w of entry[kind] ?? []) out.push(canonicalCadToken(w));
  }
  return [...new Set(out)];
}

/** Chinese words, longest first: a Chinese name has no spaces, so the tokenizer finds these inside it (`切割层`). */
export const CJK_LAYER_WORDS: readonly string[] = (() => {
  const all = new Set<string>();
  for (const role of Object.keys(LAYER_NAME_WORDS) as LayerWordRole[]) {
    for (const w of layerWordsOf(role, ['words', 'whole', 'inside', 'weak'])) if (/\p{Script=Han}/u.test(w)) all.add(w);
  }
  return [...all].sort((a, b) => b.length - a.length);
})();
