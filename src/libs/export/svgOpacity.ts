// Invalid declarations do not participate in the cascade. An unresolved
// declaration does, but must stop import if it wins (e.g. a CSS variable).
export const unresolvedOpacity = Symbol('unresolved opacity');
const invalid = Symbol('invalid opacity');
const literal = /^[+-]?(?:\d*\.\d+|\d+)(?:e[+-]?\d+)?%?$/i;
const limit = (n: number) => Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : unresolvedOpacity;

interface Quantity {
  value: number;
  percent: boolean;
}

/** CSS number or percentage. Keep units until the end and clamp only once. */
export function parseOpacity(input: string): number | typeof unresolvedOpacity | undefined {
  if (literal.test(input)) return limit(input.endsWith('%') ? Number(input.slice(0, -1)) / 100 : Number(input));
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
      return { value: Number(percent ? word.slice(0, -1) : word), percent };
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
    if (word === 'min(') first.value = Math.min(...args);
    else if (word === 'max(') first.value = Math.max(...args);
    else if (word === 'clamp(') {
      if (args.length !== 3) throw invalid;
      first.value = Math.max(args[0], Math.min(args[1], args[2]));
    } else if (args.length !== 1) throw invalid;
    return first;
  }
  function product(depth: number) {
    const left = atom(depth);
    spaces();
    while (text[pos] === '*' || text[pos] === '/') {
      const op = text[pos++];
      const right = atom(depth);
      if (op === '*') {
        if (left.percent && right.percent) throw invalid;
        left.value *= right.value;
        left.percent ||= right.percent;
      } else {
        if (right.percent && !left.percent) throw invalid;
        left.value /= right.value;
        if (right.percent) left.percent = false;
      }
      if (!Number.isFinite(left.value)) throw unresolvedOpacity;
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
      left.value += op === '+' ? right.value : -right.value;
    }
    return left;
  }
  try {
    const result = atom(0);
    if (pos === text.length) return limit(result.percent ? result.value / 100 : result.value);
  } catch (reason) {
    if (reason === unresolvedOpacity) return unresolvedOpacity;
    if (reason !== invalid) throw reason;
  }
}
