import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { findDuplicateKeys } from './jsonDuplicateKeys';

const LOCALES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../locales');

function duplicateKeysInDir(dir: string): Array<{ file: string; dups: Array<{ key: string; path: string }> }> {
  const found: Array<{ file: string; dups: Array<{ key: string; path: string }> }> = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) found.push(...duplicateKeysInDir(p));
    else if (entry.name.endsWith('.json')) {
      const dups = findDuplicateKeys(fs.readFileSync(p, 'utf8'));
      if (dups.length) found.push({ file: p, dups });
    }
  }
  return found;
}

describe('duplicate JSON keys', () => {
  it('finds a key that occurs twice in one object, also nested, but not the same key in two objects', () => {
    expect(findDuplicateKeys('{"a": 1, "b": 2, "a": 3}')).toEqual([{ key: 'a', path: '$' }]);
    expect(findDuplicateKeys('{"x": {"k": "1", "k": "2"}, "y": {"k": "3"}}')).toEqual([{ key: 'k', path: '$.x' }]);
    expect(findDuplicateKeys('{"l": [{"k": 1}, {"k": 2}]}')).toEqual([]);
    expect(findDuplicateKeys('{"a": "x,\\"a\\": 1", "b": ["a", "a"]}')).toEqual([]);
  });

  it('no UI or Help catalog has a duplicate key (two branches adding the same key merge silently)', () => {
    const found = duplicateKeysInDir(LOCALES).map(({ file, dups }) =>
      `${path.relative(LOCALES, file)}: ${dups.map((d) => `${d.path} ${JSON.stringify(d.key)}`).join(', ')}`);
    expect(found).toEqual([]);
  });
});
