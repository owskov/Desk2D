import { describe, expect, it } from 'vitest';
import { suggestedFolder } from './folderSuggestion';

describe('folder confirmation from the current message', () => {
  it.each([
    ['Filerne i denne sti, X:\\Nye tegninger ø\\New folder  målsæt og lav arbejdstegninger', 'X:\\Nye tegninger ø\\New folder'],
    ['Målsæt tegningerne i\nZ:\\Plader til test\\\nog lav kopier', 'Z:\\Plader til test'],
    ['List "Z:/Test/Make parts" please', 'Z:/Test/Make parts'],
    ['Læs “X:\\Test\\Blå plade” og vis mig målene', 'X:\\Test\\Blå plade'],
    ['Process /tmp/drawing samples, save copies', '/tmp/drawing samples'],
    ['X:\\Ready to Save drawings\\Plates  målsæt alle', 'X:\\Ready to Save drawings\\Plates'],
    ['X:\\Parts: clean every drawing', 'X:\\Parts'],
  ])('suggests the whole path in %s', (text, folder) => {
    expect(suggestedFolder(text)).toBe(folder);
  });

  it.each(['X:\\', '/', 'https://example.org/help', 'X:\\A and Z:\\B', 'X:\\A\\..\\B',
    'X:\\A\\one.dwg', 'X:\\A\\*.dxf', 'See "X:\\Unclosed', '\\\\host\\share', 'a relative folder',
  ])('does not suggest a broader folder for %s', text => {
    expect(suggestedFolder(text)).toBeUndefined();
  });
});
