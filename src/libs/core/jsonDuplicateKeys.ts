// Finds object keys that occur twice in the same JSON object. JSON.parse keeps only the last one, so a key
// that two branches add to the same catalog merges without a git conflict and one translation is lost
// silently. Used by scripts/check-i18n.mjs and jsonDuplicateKeys.test.ts. No imports, so Node can load it directly.
/** Returns [{ key, path }] for every duplicate key; `path` is the JSON path of the object that holds it. */
export function findDuplicateKeys(text: string): Array<{ key: string; path: string }> {
  const dups: Array<{ key: string; path: string }> = [];
  const stack: Array<{ keys: Set<string>; path: string; isObject: boolean; index: number; pendingKey: string | null }> = [];
  let i = 0;
  const readString = (): string => {
    let out = '';
    i++; // opening quote
    while (i < text.length) {
      const c = text[i];
      if (c === '\\') { out += text.slice(i, i + 2); i += 2; continue; }
      if (c === '"') { i++; return JSON.parse('"' + out + '"'); }
      out += c; i++;
    }
    throw new Error('Unterminated string');
  };
  const childPath = (): string => {
    const top = stack[stack.length - 1];
    if (!top) return '$';
    return top.isObject ? `${top.path}.${top.pendingKey}` : `${top.path}[${top.index}]`;
  };
  let expectKey = false;
  while (i < text.length) {
    const c = text[i];
    if (c === '{' || c === '[') {
      stack.push({ keys: new Set(), path: childPath(), isObject: c === '{', index: 0, pendingKey: null });
      expectKey = c === '{';
      i++;
    } else if (c === '}' || c === ']') {
      stack.pop(); i++; expectKey = false;
    } else if (c === ',') {
      const top = stack[stack.length - 1];
      if (top && !top.isObject) top.index++;
      expectKey = !!top?.isObject;
      i++;
    } else if (c === '"') {
      const s = readString();
      const top = stack[stack.length - 1];
      if (expectKey && top?.isObject) {
        if (top.keys.has(s)) dups.push({ key: s, path: top.path });
        top.keys.add(s);
        top.pendingKey = s;
        expectKey = false;
      }
    } else {
      i++;
    }
  }
  return dups;
}
