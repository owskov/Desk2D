// Shared Cloudflare Pages `_headers` semantics for serve.mjs (local preview) and build.mjs (audit).
//   - every rule whose path pattern matches applies ("*" matches anything, also "/");
//   - duplicate header names from several matching rules are joined with ", ";
//   - "! Name" in a matching rule removes that header coming from the other matching rules.

export function parseHeaders(text) {
  const rules = [];
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim() || line.trim().startsWith('#')) continue;
    if (!/^\s/.test(line)) {
      const pattern = line.trim();
      rules.push({ pattern, re: new RegExp('^' + pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*') + '$'), headers: [] });
    } else if (line.trim().startsWith('!')) {
      rules.at(-1).headers.push([line.trim().slice(1).trim().toLowerCase(), null]);
    } else {
      const i = line.indexOf(':');
      rules.at(-1).headers.push([line.slice(0, i).trim().toLowerCase(), line.slice(i + 1).trim()]);
    }
  }
  return rules;
}

// Rules and their lines are applied in FILE ORDER: a "!" only removes what earlier matching rules set,
// so a broad "/*" rule placed after a specific one would be joined onto it again (as on Cloudflare).
export function effectiveHeaders(rules, pathname) {
  const out = new Map();
  for (const rule of rules) {
    if (!rule.re.test(pathname)) continue;
    for (const [k, v] of rule.headers) {
      if (v === null) out.delete(k);
      else out.set(k, out.has(k) ? `${out.get(k)}, ${v}` : v);
    }
  }
  return out;
}

// Parse one CSP value; reports duplicate directives (browsers ignore the second one silently).
export function parseCsp(value) {
  const directives = new Map();
  const duplicates = [];
  for (const part of value.split(';')) {
    const [name, ...sources] = part.trim().split(/\s+/);
    if (!name) continue;
    const key = name.toLowerCase();
    if (directives.has(key)) duplicates.push(key);
    else directives.set(key, sources);
  }
  return { directives, duplicates };
}
