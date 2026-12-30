import { parseOpacity } from './svgOpacity';

// Split declarations at top-level semicolons and sheets also at rule ends. Keep strings intact
// and separate tokens across comments so "trans/**/form" cannot become a key.
export function* cssStatements(style: string, stylesheet = false): Generator<string> {
  const closers: string[] = [];
  let quote = '', prefix = '', start = 0;
  for (let i = 0; i < style.length; i++) {
    const c = style[i];
    if (c === '\\') { i++; continue; }
    if (quote) {
      if (c === quote || c === '\n' || c === '\r' || c === '\f') quote = '';
      continue;
    }
    if (c === '"' || c === "'") { quote = c; continue; }
    if (c === '/' && style[i + 1] === '*') {
      const end = style.indexOf('*/', i + 2);
      // Keep boundaries for nested selectors too. Declaration parsing
      // separates identifiers even if a hex escape consumes one space.
      prefix += style.slice(start, i) + (stylesheet ? '/**/' : '  ');
      start = end < 0 ? style.length : end + 2;
      i = start - 1;
      continue;
    }
    if (c === '(' || c === '[' || c === '{') {
      closers.push(c === '(' ? ')' : c === '[' ? ']' : '}');
    } else if (c === closers[closers.length - 1]) {
      closers.pop();
      if (stylesheet && c === '}' && !closers.length) {
        yield prefix + style.slice(start, i + 1);
        prefix = '';
        start = i + 1;
      }
    } else if (c === ';' && !closers.length) {
      yield prefix + style.slice(start, i);
      prefix = '';
      start = i + 1;
    }
  }
  yield prefix + style.slice(start);
}

// An unsupported visibility or paint rule must never turn a partial import into a cut file.
export const UNRESOLVED_DISPLAY = Symbol('unresolved SVG display');
export const DISPLAY_WARNING = 'Desk2D cannot tell which shapes the CSS shows. Save a copy with only the visible shapes and import it again.';

interface Element {
  tag: string;
  selectorTag?: string;
  attrs: Record<string, string>;
  parent?: Element;
}

interface Compound {
  tag?: string;
  ids: string[];
  classes: string[];
  direct: boolean;
}

interface Rule {
  parts: Compound[];
  priority: number;
  declarations: Declaration[];
  order: number;
}

// Each selector has at most 64 components. Reserve a separate base-100
// digit for types, classes, IDs, inline style and importance.
const CLASS = 100, ID = 10_000, INLINE = 1_000_000, IMPORTANT = 100_000_000;
const DISPLAY_VALUE = /^(none|inline|block|inline-block|list-item|contents|flex|inline-flex|grid|inline-grid|table|inline-table|flow-root|inherit|initial|unset|revert)$/i;

// Decode only after splitting statements. Escaped punctuation belongs to
// the identifier and must never turn into a selector or declaration separator.
function decodeName(text: string): string {
  if (!text.includes('\\')) return text;
  return text.replace(/\\(?:([a-f\d]{1,6})(?:\r\n|[ \t\r\n\f])?|([^\r\n\f]))/gi, (_, hex, char) => {
    const code = hex ? parseInt(hex, 16) : char.charCodeAt(0);
    if (!code || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) throw UNRESOLVED_DISPLAY;
    const decoded = String.fromCodePoint(code);
    if (!/^[\w-]$/.test(decoded)) throw UNRESOLVED_DISPLAY;
    return decoded;
  });
}

interface Declaration {
  property: string;
  value: string;
  important: boolean;
}

export const CASCADED = /^(display|visibility|opacity|fill-opacity|stroke-opacity|fill|stroke|color|stroke-width|transform|transform-origin|transform-box|r|cx|cy)$/;
const CIRCLE_LENGTH = /^(r|cx|cy)$/;
const AFFECTS_CIRCLE = /\b(?:r|cx|cy)\s*(?:\/\*\*\/\s*)*:/i;
const AFFECTS_PAINT = /(?:display|visibility|opacity|fill|stroke(?:-width)?|color|transform(?:-origin|-box)?|\ball)\s*(?:\/\*\*\/\s*)*:|\\/i;

export function visibilityValue(value: string): string {
  const decoded = decodeName(value.trim()).toLowerCase();
  if (/[\\(]/.test(decoded) || decoded === 'revert-layer') throw UNRESOLVED_DISPLAY;
  return decoded;
}

// Keep invalid declarations out of the cascade. An unsupported computed
// length should stop import only when it wins on an actual circle.
const UNRESOLVED_LENGTH = 'unresolved';
function circleLength(property: string, value: string, source: string): string | undefined {
  if (/^(initial|unset|revert)$/i.test(value)) return '0';
  if (/^(?:inherit|revert-layer)$|^(?:var|env|attr|calc|min|max|clamp)\(/i.test(value)) return UNRESOLVED_LENGTH;
  if (/\\0{0,4}3[0-9]/i.test(source)) return; // Escaped digits start identifiers.
  const token = /^([+-]?(?:\d+|\d*\.\d+)(?:e[+-]?\d+)?)(%|[a-z]+)?$/i.exec(value);
  if (!token) return;
  const n = Number(token[1]), unit = token[2]?.toLowerCase();
  // Only presentation attributes allow nonzero bare numbers.
  if (!Number.isFinite(n) || (n !== 0 && !unit) || (property === 'r' && n < 0)) return;
  if (unit === 'q') return String(n / 4) + 'mm';
  if (unit && /^(?:r?(?:em|ex|cap|ch|ic|lh)|[sld]?v(?:w|h|i|b|min|max)|cq(?:w|h|i|b|min|max))$/.test(unit)
    && unit !== 'em' && unit !== 'ex') return UNRESOLVED_LENGTH;
  if (!unit || /^(%|mm|cm|in|pt|pc|px|em|ex)$/.test(unit)) return value;
}

// Validate before comparing priorities. Invalid declarations never displace a
// valid earlier one. Keep computed opacity expressions for exact evaluation
// only if they win, including the existing error for an unresolved expression.
function declarations(style: string, circles: boolean): Declaration[] {
  const values = new Map<string, Declaration>();
  let transforms: Declaration[] | undefined;
  for (const decl of cssStatements(style)) {
    const colon = decl.indexOf(':');
    if (colon <= 0) continue;
    const property = decodeName(decl.slice(0, colon).trim()).toLowerCase();
    if (property === 'all') throw UNRESOLVED_DISPLAY;
    if (!CASCADED.test(property)) continue;
    const source = decl.slice(colon + 1).trim();
    const raw = decodeName(source);
    const value = raw.replace(/!\s*important$/i, '').trimEnd();
    const important = value !== raw;
    if (!value || (!important && values.get(property)?.important)) continue;
    // Lengths depend on the target group's viewport. Keep earlier candidates
    // until we can validate an override in that context.
    if (property === 'transform' || property === 'transform-origin') {
      (transforms ??= []).push({ property, value, important });
      continue;
    }
    const keyword = /^(inherit|initial|unset|revert)$/i.test(value);
    if (CIRCLE_LENGTH.test(property)) {
      if (!circles) continue;
      const length = circleLength(property, value, source);
      if (length === undefined) continue;
      values.set(property, { property, value: length, important });
      continue;
    }
    if (/^revert-layer$/i.test(value)) throw UNRESOLVED_DISPLAY;
    if (property === 'transform-box') {
      if (!keyword && !/^(?:fill|view|stroke|border|content)-box$/i.test(value)) continue;
    } else if (property === 'display' || property === 'visibility') {
      if (!keyword && !(property === 'display' ? DISPLAY_VALUE : /^(visible|hidden|collapse)$/i).test(value)) {
        if (/[\s(\\]/.test(value) || /^(table-|ruby|math)/i.test(value)) throw UNRESOLVED_DISPLAY;
        continue;
      }
    } else if (property.endsWith('opacity')) {
      // An escaped digit starts an identifier, not a CSS numeric token.
      if (/\\0{0,4}3[0-9]/i.test(source)) throw UNRESOLVED_DISPLAY;
      if (!keyword && parseOpacity(value) === undefined) continue;
    } else if (/\b(?:var|env|attr)\(/i.test(value)) {
      throw UNRESOLVED_DISPLAY;
    }
    values.set(property, { property, value: keyword ? value.toLowerCase() : value, important });
  }
  return transforms ? [...transforms, ...values.values()] : [...values.values()];
}

function selector(text: string) {
  if (text.length > 4096) throw UNRESOLVED_DISPLAY;
  const parts: Compound[] = [];
  let direct = false, priority = 0, count = 0;
  for (const token of text.trim().split(/(\s+|>)/)) {
    if (!token.trim()) continue;
    if (token === '>') {
      if (direct || !parts.length) throw UNRESOLVED_DISPLAY;
      direct = true;
      continue;
    }
    const part: Compound = { ids: [], classes: [], direct };
    const tokens = /([.#]?)(-?[a-zA-Z_\u0080-\uFFFF][\w\u0080-\uFFFF-]*|\*)/y;
    while (tokens.lastIndex < token.length) {
      const first = tokens.lastIndex === 0;
      const match = tokens.exec(token);
      if (!match || ++count > 64) throw UNRESOLVED_DISPLAY;
      const [, prefix, name] = match;
      if (prefix && name === '*') throw UNRESOLVED_DISPLAY;
      if (prefix === '#') { part.ids.push(name); priority += ID; }
      else if (prefix === '.') { part.classes.push(name); priority += CLASS; }
      else if (!first) throw UNRESOLVED_DISPLAY;
      else if (name !== '*') { part.tag = name; priority++; }
    }
    parts.push(part);
    direct = false;
  }
  if (!parts.length || direct) throw UNRESOLVED_DISPLAY;
  const last = parts[parts.length - 1];
  const key = last.ids.length ? '#' + last.ids[0] : last.classes.length ? '.' + last.classes[0] : last.tag ?? '*';
  return { key, parts, priority };
}

export class SvgStyleRules {
  constructor(private readonly circles: boolean) {}

  private rules = new Map<string, Rule[]>();
  private classes = new WeakMap<Element, Set<string>>();
  private order = 0;
  private budget = 4_000_000;
  hasTransforms = false;

  add(css: string, media = '', depth = 0) {
    if (/^print$/i.test(media)) return;
    if (depth > 8 || (media && !/^(?:all|screen)$/i.test(media))) {
      if (AFFECTS_PAINT.test(css) || (this.circles && AFFECTS_CIRCLE.test(css))) throw UNRESOLVED_DISPLAY;
      return;
    }
    for (const block of cssStatements(css, true)) {
      const brace = block.indexOf('{');
      if (brace < 0) continue;
      const prelude = block.slice(0, brace);
      // g/**/path is two adjacent type tokens, an invalid selector. Only
      // actual whitespace (as in g /**/path) can mean a descendant here.
      if (/[\w\u0080-\uFFFF*-](?:\/\*\*\/)+[\w\u0080-\uFFFF*-]/.test(prelude)) continue;
      const head = prelude.replaceAll('/**/', '').trim();
      const body = block.slice(brace + 1, -1);
      const condition = /^@media\s+(.+)$/is.exec(head);
      if (condition && block.endsWith('}')) {
        this.add(body, condition[1], depth + 1);
        continue;
      }
      if (/^@/.test(head) || !block.endsWith('}') || body.includes('{')) {
        if (AFFECTS_PAINT.test(block) || (this.circles && AFFECTS_CIRCLE.test(block))) throw UNRESOLVED_DISPLAY;
        continue;
      }
      const values = declarations(body, this.circles);
      if (!values.length) continue;
      if (values.some(d => d.property.startsWith('transform'))) this.hasTransforms = true;
      if (head.length > 100_000) throw UNRESOLVED_DISPLAY;
      for (const item of head.split(',')) {
        if (this.order >= 50_000) throw UNRESOLVED_DISPLAY;
        const { key, parts, priority } = selector(decodeName(item));
        const rules = this.rules.get(key) ?? [];
        rules.push({ parts, priority, declarations: values, order: ++this.order });
        this.rules.set(key, rules);
      }
    }
  }

  private classNames(node: Element) {
    let names = this.classes.get(node);
    if (!names) {
      names = new Set(node.attrs.class?.split(/[\t\n\f\r ]+/));
      this.classes.set(node, names);
    }
    return names;
  }

  // Match right to left in the original document, including definitions
  // referenced by <use>. Retry the whole child chain at each ancestor.
  private matches(parts: Compound[], node: Element | undefined, at = parts.length - 1): boolean {
    if (!node) return false;
    if (--this.budget < 0) throw UNRESOLVED_DISPLAY;
    const part = parts[at];
    if (part.tag && part.tag !== (node.selectorTag ?? node.tag)) return false;
    for (const id of part.ids) if (node.attrs.id !== id) return false;
    for (const name of part.classes) if (!this.classNames(node).has(name)) return false;
    if (!at) return true;
    if (part.direct) return this.matches(parts, node.parent, at - 1);
    for (let parent = node.parent; parent; parent = parent.parent) {
      if (this.matches(parts, parent, at - 1)) return true;
    }
    return false;
  }

  // The importer falls back to presentation attributes for each property
  // with no CSS winner. Inline specificity cannot beat a sheet !important.
  resolve(
    node: Element,
    base: Record<string, string>,
    acceptTransform?: (property: 'transform' | 'transform-origin', value: string) => boolean,
  ): Record<string, string> {
    const { attrs } = node;
    if (!this.rules.size && !attrs.style) return base;
    let best: Map<string, { priority: number; order: number; value: string }> | undefined;
    const apply = (values: Declaration[], specificity: number, order: number) => {
      for (const { property, value, important } of values) {
        // Unlike paint, a rule can have multiple transform candidates per property.
        if ((property === 'transform' || property === 'transform-origin') && --this.budget < 0) throw UNRESOLVED_DISPLAY;
        const priority = specificity + (important ? IMPORTANT : 0);
        const old = best?.get(property);
        if (!old || priority > old.priority || (priority === old.priority && order >= old.order)) {
          if ((property === 'transform' || property === 'transform-origin') && !acceptTransform?.(property, value)) continue;
          (best ??= new Map()).set(property, { priority, order, value });
        }
      }
    };
    if (this.rules.size) {
      const match = (key: string) => {
        const candidates = this.rules.get(key);
        if (!candidates) return;
        for (const rule of candidates) {
          if (this.matches(rule.parts, node)) apply(rule.declarations, rule.priority, rule.order);
        }
      };
      match('*');
      match(node.selectorTag ?? node.tag);
      if (attrs.id) match('#' + attrs.id);
      if (attrs.class) for (const name of this.classNames(node)) match('.' + name);
    }
    if (attrs.style) apply(declarations(attrs.style, node.tag === 'circle'), INLINE, this.order + 1);
    if (!best) return base;
    const style = Object.assign(Object.create(null), base);
    for (const [property, winner] of best) {
      if (CIRCLE_LENGTH.test(property)) {
        if (node.tag !== 'circle') continue;
        if (winner.value === UNRESOLVED_LENGTH) throw UNRESOLVED_DISPLAY;
      }
      style[property] = winner.value;
    }
    return style;
  }

  hidden(node: Element, style: Record<string, string>): boolean {
    const display = visibilityValue(style.display ?? node.attrs.display ?? '');
    // SVG shapes have no children to draw in their place. Containers
    // still contribute their children, including instances expanded by use.
    if (display === 'contents') return !CONTENTS_CONTAINERS.has(node.selectorTag ?? node.tag);
    return display === 'none';
  }
}

const CONTENTS_CONTAINERS = new Set(['svg', 'g', 'a', 'switch', 'symbol', 'use']);
