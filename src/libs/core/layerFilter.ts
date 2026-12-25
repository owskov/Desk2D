// lagfilter-moenster (laast-lag-besked-01, UX finde-ux-20261224-2111 K2): one rule for layer filters and layer name
// lists. "E-" found any layer with E- anywhere in its name (VE-…, XREF-GRANNE-…), and "E-*" found nothing.
//
// - `*` stands for any characters and `?` for one character. A pattern with them must match the whole name, as in
//   other CAD programs: "E-*" begins with E-, "*-VAEG" ends with -VAEG, "*VAEG*" contains VAEG.
// - Plain text in a filter finds the layers whose name begins with it ("E-" = "E-*"), so the list shows exactly the
//   E- layers and nothing that only contains E-. Only when no name begins with the text does it show the names that
//   contain it, so a word from the middle of a name ("VAEG") still finds it instead of an empty list.
// - Letter case never matters, also for æ, ø, å and other letters.

const WILDCARD = /[*?]/;
const REGEX_SYNTAX = /[.+^${}()|[\]\\]/g;

export const hasLayerWildcard = (pattern: string): boolean => WILDCARD.test(pattern);

const patternCache = new Map<string, RegExp>();

function patternRegex(pattern: string): RegExp {
  let re = patternCache.get(pattern);
  if (!re) {
    const body = pattern.replace(REGEX_SYNTAX, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.');
    re = new RegExp(`^${body}$`, 'isu');
    if (patternCache.size > 200) patternCache.clear();
    patternCache.set(pattern, re);
  }
  return re;
}

/** The whole name matches the pattern (`*` any characters, `?` one); without wildcards the name must be the same. */
export function layerNameMatches(pattern: string, name: string): boolean {
  const p = pattern.trim();
  if (!p) return false;
  if (!hasLayerWildcard(p)) return p.toLowerCase() === name.toLowerCase();
  return patternRegex(p).test(name);
}

/** The items whose layer name passes the filter text (see the rule above), in their own order. */
export function filterByLayerName<T>(items: readonly T[], filter: string, nameOf: (item: T) => string): T[] {
  const q = filter.trim();
  if (!q) return [...items];
  if (hasLayerWildcard(q)) {
    const re = patternRegex(q);
    return items.filter((item) => re.test(nameOf(item)));
  }
  const lower = q.toLowerCase();
  const begins = items.filter((item) => nameOf(item).toLowerCase().startsWith(lower));
  if (begins.length > 0) return begins;
  return items.filter((item) => nameOf(item).toLowerCase().includes(lower));
}
