/**
 * Offer a path from the current user message only. This is a label for a
 * confirmation, never a grant. Do not probe the filesystem while typing or
 * fall back to a parent directory if the chosen directory does not exist.
 */
export function suggestedFolder(message: string): string | undefined {
  const starts = [...message.matchAll(/(?:^|[\s("'“‘=])([A-Za-z]:[\\/](?![\\/])|\/(?!\/))/gu)];
  if (starts.length !== 1) return;
  const [prefix, root] = starts[0];
  const before = prefix.slice(0, -root.length);
  const close = ({ '"': '"', "'": "'", '“': '”', '‘': '’' } as Record<string, string>)[before];
  const line = message.slice(starts[0].index! + before.length).split(/[\r\n]/, 1)[0];
  let path: string;
  if (close) {
    const end = line.indexOf(close);
    if (end < 0) return;
    path = line.slice(0, end);
  } else {
    // A word such as "Save" inside a directory name is not an instruction
    // when more path components follow it.
    const leaf = Math.max(line.lastIndexOf('/'), line.lastIndexOf('\\')) + 1;
    const end = /[,;:!?]\s+|\s+(?:[-–—]\s+|(?:og\s+|and\s+)?(?:målsæt|lav|tegn|rens|gør|gem|konvertér|konverter|åbn|find|vis|list|clean|dimension|create|make|save|open|convert|prepare|process|export)(?:\s|$))/iu;
    path = (line.slice(0, leaf) + line.slice(leaf).split(end, 1)[0]).trim().replace(/[.,;:!?]+$/, '');
    if (before === '(') path = path.replace(/\)$/, '');
  }
  path = path.replace(/[\\/]+$/, '');
  if (path.length <= root.length || /[\u202a-\u202e\u2066-\u2069]/u.test(path) || /[\u0000-\u001f<>"|?*]|(?:^|[\\/])\.{1,2}(?:[\\/]|$)/u.test(path)) return;
  if (/\.(?:dwg|dxf|dwt|f2d|svg|pdf|ai|png|jpe?g|webp|txt|csv)$/i.test(path)) return;
  return path;
}
