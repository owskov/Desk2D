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

// An unsupported display rule must never turn a partial import into a cut file.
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
  display: string;
  order: number;
}

// Each selector has at most 64 components. Reserve a separate base-100
// digit for types, classes, IDs, inline style and importance.
const CLASS = 100, ID = 10_000, INLINE = 1_000_000, IMPORTANT = 100_000_000;
const DISPLAY_VALUE = /^(none|inline|block|inline-block|list-item|contents|flex|inline-flex|grid|inline-grid|table|inline-table|flow-root|inherit|initial|unset|revert)(\s*!\s*important)?$/i;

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

function displayDeclaration(style: string) {
  let rule: { display: string; priority: number } | undefined;
  for (const decl of cssStatements(style)) {
    const colon = decl.indexOf(':');
    if (colon < 0 || decodeName(decl.slice(0, colon).trim()).toLowerCase() !== 'display') continue;
    const raw = decodeName(decl.slice(colon + 1).trim());
    const value = DISPLAY_VALUE.exec(raw);
    if (!value) {
      // Ignore plain invalid keywords, but never guess at computed values.
      if (/[\s(\\]/.test(raw) || /^(table-|ruby|math|revert-layer)/i.test(raw)) throw UNRESOLVED_DISPLAY;
      continue;
    }
    if (!rule?.priority || value[2]) rule = { display: value[1].toLowerCase(), priority: value[2] ? IMPORTANT : 0 };
  }
  return rule;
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

export class DisplayRules {
  private rules = new Map<string, Rule[]>();
  private classes = new WeakMap<Element, Set<string>>();
  private order = 0;
  private budget = 4_000_000;

  add(css: string, media = '', depth = 0) {
    if (/^print$/i.test(media)) return;
    if (depth > 8 || (media && !/^(?:all|screen)$/i.test(media))) {
      if (/display|\\/i.test(css)) throw UNRESOLVED_DISPLAY;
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
        if (/display\s*:|\\/i.test(block)) throw UNRESOLVED_DISPLAY;
        continue;
      }
      const display = displayDeclaration(body);
      if (!display) continue;
      if (head.length > 100_000) throw UNRESOLVED_DISPLAY;
      for (const item of head.split(',')) {
        if (this.order >= 50_000) throw UNRESOLVED_DISPLAY;
        const { key, parts, priority } = selector(decodeName(item));
        const rules = this.rules.get(key) ?? [];
        rules.push({ parts, priority: display.priority + priority, display: display.display, order: ++this.order });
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

  hidden(node: Element): boolean {
    const { attrs } = node;
    let best: Rule | undefined;
    if (this.rules.size) {
      const match = (key: string) => {
        const candidates = this.rules.get(key);
        if (!candidates) return;
        for (const rule of candidates) {
          if (this.matches(rule.parts, node) && (!best || rule.priority > best.priority ||
              (rule.priority === best.priority && rule.order > best.order))) best = rule;
        }
      };
      match('*');
      match(node.selectorTag ?? node.tag);
      if (attrs.id) match('#' + attrs.id);
      if (attrs.class) for (const name of this.classNames(node)) match('.' + name);
    }
    let display = best?.display;
    if (attrs.style && /display|\\/i.test(attrs.style)) {
      const inline = displayDeclaration(attrs.style);
      if (inline && (!best || inline.priority + INLINE > best.priority)) display = inline.display;
    }
    display ??= attrs.display && decodeName(attrs.display.trim()).toLowerCase();
    // SVG shapes have no children to draw in their place. Containers
    // still contribute their children, including instances expanded by use.
    if (display === 'contents') return !CONTENTS_CONTAINERS.has(node.selectorTag ?? node.tag);
    return display === 'none';
  }
}

const CONTENTS_CONTAINERS = new Set(['svg', 'g', 'a', 'switch', 'symbol', 'use']);
