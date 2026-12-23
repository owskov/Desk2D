import { describe, expect, it } from 'vitest';
import { findDuplicateKeys } from './jsonDuplicateKeys';

// Raw text: JSON.parse (and a normal JSON import) would already have dropped the duplicate.
const CATALOGS = import.meta.glob<string>('../../locales/**/*.json', { eager: true, query: '?raw', import: 'default' });

describe('duplicate JSON keys', () => {
  it('finds a key that occurs twice in one object, also nested, but not the same key in two objects', () => {
    expect(findDuplicateKeys('{"a": 1, "b": 2, "a": 3}')).toEqual([{ key: 'a', path: '$' }]);
    expect(findDuplicateKeys('{"x": {"k": "1", "k": "2"}, "y": {"k": "3"}}')).toEqual([{ key: 'k', path: '$.x' }]);
    expect(findDuplicateKeys('{"l": [{"k": 1}, {"k": 2}]}')).toEqual([]);
    expect(findDuplicateKeys('{"a": "x,\\"a\\": 1", "b": ["a", "a"]}')).toEqual([]);
  });

  it('no UI or Help catalog has a duplicate key (two branches adding the same key merge silently)', () => {
    expect(Object.keys(CATALOGS).length).toBeGreaterThanOrEqual(26);
    const found = Object.entries(CATALOGS).flatMap(([file, text]) => {
      const dups = findDuplicateKeys(text);
      return dups.length ? [`${file}: ${dups.map((d) => `${d.path} ${JSON.stringify(d.key)}`).join(', ')}`] : [];
    });
    expect(found).toEqual([]);
  });
});
