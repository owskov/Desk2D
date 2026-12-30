import { describe, expect, it } from 'vitest';

interface NodeFs {
  mkdirSync: (p: string, opts?: { recursive?: boolean }) => void;
  writeFileSync: (p: string, data: string, enc?: string) => void;
  readFileSync: (p: string, enc: 'utf8') => string;
  mkdtempSync: (prefix: string) => string;
  rmSync: (p: string, opts?: { recursive?: boolean; force?: boolean }) => void;
}
interface NodeOs {
  tmpdir: () => string;
}
interface NodePath {
  join: (...parts: string[]) => string;
}
interface SyncModule {
  formatDuration: (totalSeconds: number) => string;
  comparePublishedCatalog: (args: {
    published: Array<Record<string, unknown>>;
    youtubeJson: { videos: Array<Record<string, unknown>> };
    youtubeVerifiedJson: { videos: Record<string, { public: boolean }> };
    helpSlugs: Set<string>;
  }) => {
    ok: boolean;
    publicCount: number;
    scheduledCount: number;
    shortCount: number;
    missingAny: Array<{ slug: string }>;
  };
  insertIntoHelpCatalogSource: (src: string, cmdSnippets: string[], taskSnippets: string[]) => string;
  syncRepoCatalog: (args: {
    repoRoot: string;
    items: Array<Record<string, unknown>>;
    write: boolean;
    today?: string;
  }) => {
    ok: boolean;
    scheduledCount: number;
    missingAny: Array<{ slug: string }>;
    written: { youtube: number; help: number; verified: number };
  };
}

async function loadModules() {
  const fsMod = 'node:fs';
  const osMod = 'node:os';
  const pathMod = 'node:path';
  const syncMod = '../../../scripts/sync-help-videos.mjs';
  const [fs, os, path, sync] = (await Promise.all([
    import(/* @vite-ignore */ fsMod),
    import(/* @vite-ignore */ osMod),
    import(/* @vite-ignore */ pathMod),
    import(/* @vite-ignore */ syncMod),
  ])) as [NodeFs, NodeOs, NodePath, SyncModule];
  return { fs, os, path, sync };
}

function makeFixtureRepo(fs: NodeFs, path: NodePath, root: string) {
  fs.mkdirSync(path.join(root, 'website', 'content'), { recursive: true });
  fs.mkdirSync(path.join(root, 'website', 'functions', 'v'), { recursive: true });
  fs.mkdirSync(path.join(root, 'src', 'libs', 'core'), { recursive: true });

  fs.writeFileSync(
    path.join(root, 'website', 'content', 'youtube.json'),
    `${JSON.stringify(
      {
        channel: { url: 'https://www.youtube.com/channel/UCePlCw9bOBNfLISWrZNSdoQ', handle: 'Desk2D' },
        videos: [
          {
            id: 'cmd-line',
            status: 'live',
            youtubeId: 'rP0XaAF9BwA',
            duration: '0:59',
          },
        ],
      },
      null,
      2,
    )}\n`,
  );

  fs.writeFileSync(
    path.join(root, 'website', 'content', 'youtube-verified.json'),
    `${JSON.stringify(
      {
        $comment: 'test',
        videos: {
          rP0XaAF9BwA: {
            slug: 'cmd-line',
            title: 'LINE Command',
            seconds: 59,
            public: true,
            channelId: 'UCePlCw9bOBNfLISWrZNSdoQ',
            checked: '2026-12-24',
          },
        },
      },
      null,
      2,
    )}\n`,
  );

  fs.writeFileSync(
    path.join(root, 'src', 'libs', 'core', 'helpVideoCatalog.ts'),
    [
      'export const HELP_COMMAND_VIDEO_SPECS = [',
      '  commandFilm({',
      "    slug: 'cmd-line',",
      '  }),',
      '];',
      '',
      'export const HELP_TASK_VIDEO_SPECS = [',
      '  taskFilm(6, {',
      "    slug: 'sample-task',",
      '  }),',
      '];',
      '',
    ].join('\n'),
  );
}

describe('sync-help-videos offline catalog checker & writer', () => {
  it('formats durations accurately', async () => {
    const { sync } = await loadModules();
    expect(sync.formatDuration(48)).toBe('0:48');
    expect(sync.formatDuration(60)).toBe('1:00');
    expect(sync.formatDuration(67)).toBe('1:07');
  });

  it('rejects a public ID paired with the wrong command even when both slugs exist', async () => {
    const { sync } = await loadModules();
    const result = sync.comparePublishedCatalog({
      published: [{ kind: 'command', command: 'SELZERO', youtubeId: 'Mwy01PwxkoE', isPublic: true, isShort: false }],
      youtubeJson: { videos: [
        { id: 'cmd-line', status: 'live', youtubeId: 'Mwy01PwxkoE' },
        { id: 'cmd-selzero', status: 'live', youtubeId: 'rP0XaAF9BwA' },
      ] },
      youtubeVerifiedJson: { videos: { Mwy01PwxkoE: { public: true } } },
      helpSlugs: new Set(['cmd-line', 'cmd-selzero']),
    });
    expect(result.ok).toBe(false);
    expect(result.missingAny.map(m => m.slug)).toEqual(['cmd-selzero']);
  });

  it('refuses to write a second target for a published slug', async () => {
    const { fs, os, path, sync } = await loadModules();
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'desk2d-video-conflict-'));
    try {
      makeFixtureRepo(fs, path, tmp);
      const catalog = path.join(tmp, 'website', 'content', 'youtube.json');
      const original = fs.readFileSync(catalog, 'utf8');
      const items = [{ slug: 'cmd-line', youtubeId: 'Mwy01PwxkoE', isPublic: true, isShort: false }];
      expect(() => sync.syncRepoCatalog({ repoRoot: tmp, items, write: true })).toThrow(/Conflicting video/);
      expect(fs.readFileSync(catalog, 'utf8')).toBe(original);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('flags missing public full-length videos and ignores scheduled videos and Shorts', async () => {
    const { sync } = await loadModules();
    const result = sync.comparePublishedCatalog({
      published: [
        { slug: 'cmd-line', youtubeId: 'rP0XaAF9BwA', isPublic: true, isShort: false },
        { slug: 'cmd-circle', youtubeId: 'FouBKSYWhJk', isPublic: true, isShort: false },
        { slug: 'cmd-dist', youtubeId: 'w9izTDINzkk', isPublic: false, isShort: false },
        { slug: 'private-guide', isPublic: false, isShort: false, status: 'private' },
        { slug: 'cmd-circle-short', youtubeId: 'PovUt5pbRLU', isPublic: true, isShort: true },
      ],
      youtubeJson: { videos: [{ id: 'cmd-line', status: 'live', youtubeId: 'rP0XaAF9BwA' }] },
      youtubeVerifiedJson: { videos: { rP0XaAF9BwA: { public: true } } },
      helpSlugs: new Set(['cmd-line']),
    });

    expect(result.ok).toBe(false);
    expect(result.publicCount).toBe(2);
    expect(result.scheduledCount).toBe(2);
    expect(result.shortCount).toBe(1);
    expect(result.missingAny.map((m) => m.slug)).toEqual(['cmd-circle']);
  });

  it('writes missing command and task videos idempotently and passes check afterwards', async () => {
    const { fs, os, path, sync } = await loadModules();
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'desk2d-sync-videos-'));
    try {
      makeFixtureRepo(fs, path, tmp);
      const items = [
        {
          kind: 'command',
          command: 'CIRCLE',
          slug: 'cmd-circle',
          youtubeId: 'FouBKSYWhJk',
          youtubeTitle: 'CIRCLE (C): Radius, Diameter, 2P/3P | Free 2D CAD',
          seconds: 54,
          isPublic: true,
          isShort: false,
          siteCategory: 'drafting',
          helpCategory: 'editing',
          commands: ['CIRCLE'],
          keywords: ['circle', 'c', 'cirkel', 'kreis'],
          articleIds: ['drawing-geometry'],
          en: {
            title: 'How to Use CIRCLE (C)',
            summary: 'Draw circles by radius, diameter, 2P and 3P.',
          },
          da: {
            title: 'Sådan bruger du CIRCLE (C)',
            summary: 'Tegn cirkler med radius, diameter, 2P og 3P.',
          },
        },
        {
          kind: 'task',
          slug: 'laser-vent-cover',
          youtubeId: '9WX18gCTwMo',
          youtubeTitle: 'Laser Vent Cover: Offset & 5-Slot Array DXF | Free 2D CAD',
          seconds: 36,
          isPublic: true,
          isShort: false,
          siteCategory: 'laser',
          helpCategory: 'editing',
          commands: ['OFFSET', 'ARRAY', 'DXFOUT'],
          keywords: ['vent', 'cover', 'offset', 'array'],
          articleIds: ['editing-modifying'],
          en: {
            title: 'Laser Vent Cover: Offset & 5-Slot Array DXF',
            summary: 'Offset a mounting border, array 5 slots and export DXF.',
          },
          da: {
            title: 'Ventilationsrist: Offset & 5 spalter (DXF)',
            summary: 'Forskyd en montagekant, lav 5 spalter med ARRAY, og eksportér DXF.',
          },
        },
        {
          kind: 'command',
          command: 'DIST',
          slug: 'cmd-dist',
          youtubeId: 'w9izTDINzkk',
          seconds: 50,
          isPublic: false,
          isShort: false,
        },
      ];

      const before = sync.syncRepoCatalog({ repoRoot: tmp, items, write: false });
      expect(before.ok).toBe(false);
      expect(before.missingAny).toHaveLength(2);
      expect(before.scheduledCount).toBe(1);

      const written = sync.syncRepoCatalog({ repoRoot: tmp, items, write: true, today: '2026-12-25' });
      expect(written.written).toEqual({ youtube: 2, help: 2, verified: 2 });

      const after = sync.syncRepoCatalog({ repoRoot: tmp, items, write: false });
      expect(after.ok).toBe(true);
      expect(after.missingAny).toEqual([]);

      // Idempotent second write makes no changes.
      const second = sync.syncRepoCatalog({ repoRoot: tmp, items, write: true, today: '2026-12-25' });
      expect(second.written).toEqual({ youtube: 0, help: 0, verified: 0 });

      const yt = JSON.parse(fs.readFileSync(path.join(tmp, 'website', 'content', 'youtube.json'), 'utf8'));
      expect(yt.videos.map((v: { id: string }) => v.id)).toEqual(['cmd-line', 'cmd-circle', 'minute-laser-vent-cover']);

      const targets = fs.readFileSync(path.join(tmp, 'website', 'functions', 'v', 'targets.js'), 'utf8');
      expect(targets).toContain('"cmd-circle": "https://www.youtube.com/watch?v=FouBKSYWhJk"');
      expect(targets).toContain('"laser-vent-cover": "https://www.youtube.com/watch?v=9WX18gCTwMo"');

      const helpSrc = fs.readFileSync(path.join(tmp, 'src', 'libs', 'core', 'helpVideoCatalog.ts'), 'utf8');
      expect(helpSrc).toContain("slug: 'cmd-circle'");
      expect(helpSrc).toContain("academyCommand: 'CIRCLE'");
      expect(helpSrc).toContain("slug: 'laser-vent-cover'");
      expect(helpSrc).not.toContain('cmd-dist');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('preserves existing formatting when inserting into helpVideoCatalog.ts', async () => {
    const { sync } = await loadModules();
    const src = 'export const HELP_COMMAND_VIDEO_SPECS = [\r\n];\r\nexport const HELP_TASK_VIDEO_SPECS = [\r\n];\r\n';
    const next = sync.insertIntoHelpCatalogSource(src, ["  commandFilm({\n    slug: 'cmd-join',\n  }),"], []);
    expect(next).toContain("slug: 'cmd-join'");
    expect(next).toContain('\r\n');
  });
});
