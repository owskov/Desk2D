import { describe, it, expect, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { formatProductNameFindings, scanProductNames } from './productNames.mjs';

describe('third-party CAD product names (same scan as Suite 01 1.3)', () => {
  it('app text, all UI and Help locales, CHANGELOG (Unreleased and current version) and RELEASE_NOTES name no other CAD product', () => {
    const findings = scanProductNames();
    expect(findings, formatProductNameFindings(findings)).toEqual([]);
  });

  describe('on a small stand-in repository', () => {
    let root;
    afterEach(() => root && fs.rmSync(root, { recursive: true, force: true }));

    const write = (rel, content) => {
      const f = path.join(root, rel);
      fs.mkdirSync(path.dirname(f), { recursive: true });
      fs.writeFileSync(f, content);
    };

    it('reports every finding at once with file and line, and keeps the existing exceptions', () => {
      root = fs.mkdtempSync(path.join(os.tmpdir(), 'desk2d-names-'));
      write('package.json', JSON.stringify({ version: '9.9.9-beta.1' }));
      write(
        'src/libs/core/annotationOps.ts',
        ['const a = 1;', 'const ENGLISH_WORDS = `', 'autocad drawing', '`;', "export const label = 'Open in AutoCAD';"].join('\n'),
      );
      write(
        'src/libs/core/appPreferences.ts',
        [
          'const KNOWN_HANDLER_NAMES: Record<string, string> = {',
          "  acad: 'AutoCAD',",
          "  acadlt: 'AutoCAD LT',",
          "  other: 'AutoLISP host',",
          '};',
        ].join('\n'),
      );
      write(
        'src/libs/dxf/parser.ts',
        [
          '// Reads files like AutoCAD does',
          "const SENTINEL = 'AutoCAD Binary DXF\\r\\n';",
          'runAutoLisp(code); // AutoLISP entry',
          "const t = 'Express tools'; /* AutoCAD */",
        ].join('\n'),
      );
      write('src/libs/dxf/parser.test.ts', "expect('AutoCAD').toBe('AutoCAD');");
      write('src/locales/ui/en.json', '{\n  "a": "Desk2D",\n  "b": "Like AutoCAD"\n}\n');
      write('src/locales/ui/zh.json', '{\n  "a": "AutoLISP 脚本"\n}\n');
      write('src/locales/help/de.json', '{\n  "x": "ok",\n  "y": "wie in AutoCAD"\n}\n');
      write(
        'CHANGELOG.md',
        [
          '# Changelog',
          '## [Unreleased]',
          '- Works as in AutoCAD.',
          '## [9.9.9-beta.1] - 2026-12-25',
          '- AutoLISP runs.',
          '## [9.9.8] - 2026-12-01',
          '- Old text about AutoCAD stays.',
        ].join('\n'),
      );
      write('RELEASE_NOTES.md', '# Release\n\n- Opens files from AutoCAD.\n');

      const found = scanProductNames({ repoRoot: root }).map((f) => `${f.file}:${f.line}:${f.name}`);
      expect(found).toEqual([
        'src/libs/core/annotationOps.ts:5:AutoCAD',
        'src/libs/core/appPreferences.ts:4:AutoLISP',
        'src/libs/dxf/parser.ts:4:Express tools',
        'src/locales/ui/en.json:3:AutoCAD',
        'src/locales/ui/zh.json:2:AutoLISP',
        'src/locales/help/de.json:3:AutoCAD',
        'CHANGELOG.md:3:AutoCAD',
        'CHANGELOG.md:5:AutoLISP',
        'RELEASE_NOTES.md:3:AutoCAD',
      ]);
      expect(formatProductNameFindings(scanProductNames({ repoRoot: root }))).toMatch(
        /^9 third-party CAD product name\(s\) found[\s\S]*src\/locales\/help\/de\.json:3/,
      );
    });
  });
});
