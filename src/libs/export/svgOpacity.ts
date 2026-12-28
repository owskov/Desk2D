// Invalid declarations do not participate in the cascade. An unresolved
// declaration does, but must stop import if it wins (e.g. a CSS variable).
export const unresolvedOpacity = Symbol('unresolved opacity');
const invalid = Symbol('invalid opacity');
const literal = /^[+-]?(?:\d*\.\d+|\d+)(?:e[+-]?\d+)?%?$/i;

// Exact fractions distinguish cancellation from intentionally faint paint.
// Bound both exponent expansion and intermediate products on untrusted input.
interface Fraction {
  n: bigint;
  d: bigint;
}

const magnitudeLimit = 1n << 16384n;

function fraction(n: bigint, d: bigint): Fraction {
  if (!d || n >= magnitudeLimit || n <= -magnitudeLimit || d >= magnitudeLimit || d <= -magnitudeLimit) {
    throw unresolvedOpacity;
  }
  return d < 0n ? { n: -n, d: -d } : { n, d };
}

function decimal(word: string): Fraction {
  const [digits, exponent = '0'] = word.split('e');
  const dot = digits.indexOf('.');
  const shift = Number(exponent) - (dot < 0 ? 0 : digits.length - dot - 1);
  if (Math.abs(shift) > 4096) throw unresolvedOpacity;
  const n = BigInt(digits.replace('.', ''));
  const factor = 10n ** BigInt(Math.abs(shift));
  return shift < 0 ? fraction(n, factor) : fraction(n * factor, 1n);
}

const lesser = (a: Fraction, b: Fraction) => a.n * b.d < b.n * a.d ? a : b;
const greater = (a: Fraction, b: Fraction) => a.n * b.d > b.n * a.d ? a : b;

interface Quantity {
  value: Fraction;
  percent: boolean;
}

function normalized({ value: { n, d }, percent }: Quantity): number | typeof unresolvedOpacity {
  if (n <= 0n) return 0;
  if (percent) d *= 100n;
  if (n >= d) return 1;
  if (d <= BigInt(Number.MAX_SAFE_INTEGER)) return Number(n) / Number(d);
  // Convert the ratio once, even when its numerator or denominator would
  // overflow a double alone. Never turn positive paint into a silent zero.
  const scale = d.toString().length - n.toString().length + 20;
  const digits = n * 10n ** BigInt(scale) / d;
  return Number(digits + 'e-' + scale) || unresolvedOpacity;
}

/** CSS number or percentage. Keep units until the end and clamp only once. */
export function parseOpacity(input: string): number | typeof unresolvedOpacity | undefined {
  if (literal.test(input)) {
    const n = input.endsWith('%') ? Number(input.slice(0, -1)) / 100 : Number(input);
    if (!Number.isFinite(n) || (n === 0 && !input.startsWith('-') && /[1-9]/.test(input.split(/e/i, 1)[0]))) {
      return unresolvedOpacity;
    }
    return Math.min(1, Math.max(0, n));
  }
  if (input.includes('\\')) return unresolvedOpacity;
  if (!input.includes('(')) return;
  if (input.length > 4096) return unresolvedOpacity;
  const text = input.toLowerCase();
  // These depend on external context or math outside this parser's subset.
  if (/\b(?:var|env|attr|round|mod|rem|sin|cos|tan|asin|acos|atan|atan2|pow|sqrt|hypot|log|exp|abs|sign|progress|sibling-index|sibling-count|random)\(/.test(text)
      || /\b(?:infinity|nan|pi|e)\b/.test(text)) return unresolvedOpacity;
  if (!/^(?:calc|min|max|clamp)\(/.test(text)) return;
  // Division of like dimensions can yield a valid number (e.g. 1em / 2px).
  // Resolving such units requires a CSS layout context.
  if (text.includes('/') && /\d[a-z]{2}/.test(text)) return unresolvedOpacity;

  const token = /[+-]?(?:\d*\.\d+|\d+)(?:e[+-]?\d+)?%?|(?:calc|min|max|clamp)?\(/y;
  let pos = 0;
  function spaces() {
    while (pos < text.length && /\s/.test(text[pos])) pos++;
  }
  function atom(depth: number): Quantity {
    if (depth > 32) throw unresolvedOpacity;
    spaces();
    token.lastIndex = pos;
    const word = token.exec(text)?.[0];
    if (!word) throw invalid;
    pos = token.lastIndex;
    if (!word.endsWith('(')) {
      const percent = word.endsWith('%');
      return { value: decimal(percent ? word.slice(0, -1) : word), percent };
    }
    const first = sum(depth + 1);
    const args = [first.value];
    while (text[pos] === ',') {
      pos++;
      const next = sum(depth + 1);
      if (first.percent !== next.percent) throw invalid;
      args.push(next.value);
    }
    if (text[pos++] !== ')') throw invalid;
    if (word === 'min(') first.value = args.reduce(lesser);
    else if (word === 'max(') first.value = args.reduce(greater);
    else if (word === 'clamp(') {
      if (args.length !== 3) throw invalid;
      first.value = greater(args[0], lesser(args[1], args[2]));
    } else if (args.length !== 1) throw invalid;
    return first;
  }
  function product(depth: number) {
    const left = atom(depth);
    spaces();
    while (text[pos] === '*' || text[pos] === '/') {
      const op = text[pos++];
      const right = atom(depth);
      const a = left.value, b = right.value;
      if (op === '*') {
        if (left.percent && right.percent) throw invalid;
        left.value = fraction(a.n * b.n, a.d * b.d);
        left.percent ||= right.percent;
      } else {
        if (right.percent && !left.percent) throw invalid;
        left.value = fraction(a.n * b.d, a.d * b.n);
        if (right.percent) left.percent = false;
      }
      spaces();
    }
    return left;
  }
  function sum(depth: number) {
    const left = product(depth);
    while (text[pos] === '+' || text[pos] === '-') {
      if (!/\s/.test(text[pos - 1]) || !/\s/.test(text[pos + 1])) throw invalid;
      const op = text[pos++];
      const right = product(depth);
      if (left.percent !== right.percent) throw invalid;
      const a = left.value, b = right.value;
      left.value = fraction(a.n * b.d + (op === '+' ? b.n : -b.n) * a.d, a.d * b.d);
    }
    return left;
  }
  try {
    const result = atom(0);
    if (pos === text.length) return normalized(result);
  } catch (reason) {
    if (reason === unresolvedOpacity) return unresolvedOpacity;
    if (reason !== invalid) throw reason;
  }
}
