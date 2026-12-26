import { describe, expect, it } from 'vitest';
import { SPELL_DICT_MANIFEST } from './spellDictManifest';
import { SPELL_DICT_SOURCE } from './spellDictSource';

type Dirent = { name: string; isDirectory: () => boolean };
const fsModule = 'node:fs';
const fs = (await import(/* @vite-ignore */ fsModule)) as {
  readFileSync: (p: string, enc: 'utf8') => string;
  readdirSync: (p: string, o: { withFileTypes: true }) => Dirent[];
};
const ROOT = new URL('../../../', import.meta.url);
const at = (rel: string) => decodeURIComponent(new URL(rel, ROOT).pathname).replace(/^\/([A-Za-z]:)/, '$1');

describe('spell dictionary manifest (startup-cleanup-sprog-01)', () => {
  it('the manifest the app loads holds no web address, so none reaches the browser bundle', () => {
    expect(JSON.stringify(SPELL_DICT_MANIFEST)).not.toMatch(/https?:|\/\/[a-z0-9-]+\./i);
    expect(SPELL_DICT_MANIFEST.file).toBe('dictionaries/en-12dicts-2of4brif.txt');
  });

  it('source and license of the word list stay in the source code', () => {
    expect(SPELL_DICT_SOURCE).toMatchObject({
      name: '12Dicts 2of4brif (International English inflected word list)',
      url: 'https://raw.githubusercontent.com/en-wl/wordlist/5ef55f9c42730ebe4394a78b77855468a6f15dd2/alt12dicts/2of4brif.txt',
      tag: 'rel-2020.12.07',
      commit: '5ef55f9c42730ebe4394a78b77855468a6f15dd2',
      license: 'Public Domain',
    });
    const notice = fs.readFileSync(at('public/dictionaries/LICENSE-12DICTS.txt'), 'utf8');
    expect(notice).toContain(`Upstream URL: ${SPELL_DICT_SOURCE.url}`);
    expect(notice).toContain(`Upstream SHA-256: ${SPELL_DICT_SOURCE.sha256}`);
  });

  it('no app code imports the source file', () => {
    const hits: string[] = [];
    const walk = (rel: string) => {
      for (const e of fs.readdirSync(at(rel), { withFileTypes: true })) {
        const p = `${rel}/${e.name}`;
        if (e.isDirectory()) walk(p);
        else if (/\.(ts|tsx)$/.test(e.name) && !/\.test\.tsx?$/.test(e.name) && /(from|import)\s*\(?\s*['"][^'"]*spellDictSource['"]/.test(fs.readFileSync(at(p), 'utf8'))) {
          hits.push(p);
        }
      }
    };
    walk('src');
    expect(hits).toEqual([]);
  });
});
