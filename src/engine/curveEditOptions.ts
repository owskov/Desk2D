const TRIM_BOUNDARY_KEYWORDS = new Set([
  'B', 'BOUNDARY',
  // Localized boundary/edge words across all supported UI languages
  'GRÆNSE', 'SKÆREKANT', 'AFGRÆNSNING', 'VÆLG GRÆNSE', 'VÆLG SKÆREKANT',
  'BEGRENZUNG', 'UMGRENZUNG', 'SCHNITTKANTE', 'GRENZE', 'KANTE',
  'LÍMITE', 'LIMITE', 'CONTORNO', 'BORDE',
  'FRONTIÈRE', 'FRONTIERE', 'ARÊTE', 'ARETE',
  'BORDO',
  'GRENS', 'OMTREK', 'SNIJLIJN',
  'GRENSE', 'SKJÆREKANT', 'AVGRENSNING',
  'GRANICA', 'OBWIEDNIA', 'KRAWĘDŹ', 'KRAWEDZ',
  'ARESTA',
  'GRÄNS', 'GRANS', 'SKÄRKANT', 'SKARKANT', 'KONTUR',
  'SINIR', 'SINIR SEÇ', 'KESME',
  '边界', '选择边界', '剪切边',
]);

export function isBoundaryOptionInput(raw: string): boolean {
  const key = raw.trim().toLocaleUpperCase('en-US');
  if (!key) return false;
  if (TRIM_BOUNDARY_KEYWORDS.has(key)) return true;
  // Turkish dotted/dotless İ/I normalization ("Sınır" -> "SINIR")
  const folded = key.replace(/İ/g, 'I').replace(/I\u0307/g, 'I');
  return TRIM_BOUNDARY_KEYWORDS.has(folded);
}
