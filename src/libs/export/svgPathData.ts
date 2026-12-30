// Both readers set lastIndex before consuming a number.
export const PATH_NUMBER = /[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/y;

const arity: Record<string, number> = { M: 2, L: 2, H: 1, V: 1, C: 6, S: 4, Q: 4, T: 2, A: 7, Z: 0 };
export const UNRESOLVED_PATH = 'unresolved';

// An empty string explicitly suppresses the attribute. Undefined leaves the
// previous declaration in force. Defer unresolved values until a drawn path
// actually uses one (including a path in a clip or a referenced definition).
export function cssPath(value: string): string | undefined {
  if (/^(none|initial|unset|revert)$/i.test(value)) return '';
  const match = /^path\([ \t\r\n\f]*(?:"([^"\r\n\f]*)"|'([^'\r\n\f]*)')[ \t\r\n\f]*\)$/i.exec(value);
  if (!match) {
    if (/^(inherit|revert-layer)$/i.test(value) || /\b(?:var|env|attr|if)\(/i.test(value)) return UNRESOLVED_PATH;
    // At EOF CSS can close an unfinished string or function implicitly.
    if (/^path\(/i.test(value) && (!value.includes(')') || value.includes('\\'))) return UNRESOLVED_PATH;
    return;
  }
  const data = match[1] ?? match[2];
  if (validCssPath(data)) return data;
}

// SVG attributes can draw the prefix before an error. CSS rejects the entire
// declaration. Check the grammar before cascading, without allocating segments
// for losing declarations or expanding implicit repetitions.
function validCssPath(data: string): boolean {
  let pos = 0;
  const space = () => {
    while (pos < data.length && /[ \t\r\n]/.test(data[pos])) pos++;
  };
  space();
  if (pos === data.length) return true;
  if (data[pos] !== 'M' && data[pos] !== 'm') return false;
  let command = '';
  while (pos < data.length) {
    if (/[a-zA-Z]/.test(data[pos])) {
      command = data[pos++].toUpperCase();
      space();
      if (command === 'Z') continue;
    }
    const count = arity[command];
    if (!count) return false;
    for (let i = 0; i < count; i++) {
      if (command === 'A' && (i === 3 || i === 4)) {
        if (data[pos] !== '0' && data[pos] !== '1') return false;
        pos++;
      } else {
        PATH_NUMBER.lastIndex = pos;
        const token = PATH_NUMBER.exec(data);
        if (!token || /\.(?:[eE]|$)/.test(token[0]) || !Number.isFinite(Math.fround(Number(token[0])))) return false;
        pos = PATH_NUMBER.lastIndex;
      }
      space();
      // Chromium consumes one optional separator after each argument,
      // including before an explicit command or the end of the string.
      if (data[pos] === ',') { pos++; space(); }
    }
  }
  return true;
}
