import { describe, expect, it } from 'vitest';
import { COMMAND_CATALOG, getVisibleHelpVideos, HELP_VIDEO_TUTORIALS, searchHelpContent } from './index';
import { HELP_COMMAND_VIDEO_SPECS, HELP_TASK_VIDEO_SPECS } from './helpVideoCatalog';

// The three video lists must agree: website/content/youtube.json (desk2d.com/videos/), the generated
// /v/<slug> redirects in website/functions/v/targets.js, and the F1 Help video list.
interface YoutubeVideo {
  id: string;
  slug?: string;
  status: string;
  youtubeId?: string;
  commands?: string[];
}

async function readRepoFile(fromRoot: string): Promise<string> {
  const fsModule = 'node:fs'; // node-only module, kept out of the browser type set
  const { readFileSync } = (await import(/* @vite-ignore */ fsModule)) as {
    readFileSync: (file: URL, encoding: 'utf8') => string;
  };
  return readFileSync(new URL(`../../../${fromRoot}`, import.meta.url), 'utf8');
}

/** Same derivation as the /v/ redirect generator in website/build.mjs. */
function redirectSlug(v: YoutubeVideo): string {
  return String(v.slug || v.id || '')
    .trim()
    .toLowerCase()
    .replace(/^minute-/, '')
    .replace(/-3min$/, '');
}

async function loadLists() {
  const youtube = JSON.parse(await readRepoFile('website/content/youtube.json')) as { videos: YoutubeVideo[] };
  const live = youtube.videos.filter((v) => v.status === 'live');
  const targetsSrc = await readRepoFile('website/functions/v/targets.js');
  const frozen = /VIDEO_TARGETS = Object\.freeze\((\{[\s\S]*?\})\);/.exec(targetsSrc);
  if (!frozen) throw new Error('VIDEO_TARGETS not found in website/functions/v/targets.js');
  const targets = JSON.parse(frozen[1]) as Record<string, string>;
  delete targets.channel;
  return { live, targets };
}

const sorted = (values: Iterable<string>) => [...values].sort();

describe('Help videos stay in sync with youtube.json and the /v/ redirects', () => {
  it('lists every live youtube.json video in Help and in targets.js, and nothing else', async () => {
    const { live, targets } = await loadLists();
    const youtubeSlugs = sorted(live.map(redirectSlug));
    const helpSlugs = sorted(HELP_VIDEO_TUTORIALS.map((v) => v.slug));

    expect(new Set(helpSlugs).size, 'duplicate Help video slug').toBe(helpSlugs.length);
    expect(helpSlugs, 'Help video list vs live videos in website/content/youtube.json').toEqual(youtubeSlugs);
    expect(
      sorted(Object.keys(targets)),
      'website/functions/v/targets.js is stale: run `npm --prefix website run build`',
    ).toEqual(youtubeSlugs);
  });

  it('redirects each /v/ slug to the YouTube id given in youtube.json', async () => {
    const { live, targets } = await loadLists();
    for (const v of live) {
      expect(v.youtubeId, `${v.id} youtubeId`).toMatch(/^[A-Za-z0-9_-]{11}$/);
      expect(targets[redirectSlug(v)], `/v/${redirectSlug(v)}`).toBe(`https://www.youtube.com/watch?v=${v.youtubeId}`);
    }
  });

  it('shows every command film in the released Core Help with its command', async () => {
    const { live } = await loadLists();
    const core = getVisibleHelpVideos(false);
    for (const spec of HELP_COMMAND_VIDEO_SPECS) {
      const shown = core.find((v) => v.slug === spec.slug);
      expect(shown, `${spec.slug} visible with Preview features off`).toBeDefined();
      expect(shown?.relatedCommands, `${spec.slug} related commands`).toEqual(spec.relatedCommands);
      const site = live.find((v) => redirectSlug(v) === spec.slug);
      expect(site?.commands ?? [], `${spec.slug} commands in youtube.json`).toEqual([...spec.relatedCommands]);
    }
  });

  it('finds the MOVE, CHAMFER and EXTEND films in English and Danish searches', () => {
    const cases: Array<[string, string]> = [
      ['move', 'cmd-move'],
      ['flyt', 'cmd-move'],
      ['chamfer', 'cmd-chamfer'],
      ['affasning', 'cmd-chamfer'],
      ['extend', 'cmd-extend'],
      ['forlæng', 'cmd-extend'],
    ];
    for (const [query, slug] of cases) {
      const res = searchHelpContent(query, COMMAND_CATALOG, false);
      expect(res.videos[0]?.slug, `top video for "${query}"`).toBe(slug);
    }
  });

  it('shows every Core task film in the released Core Help, and the Preview ones only with Preview on', async () => {
    const { live } = await loadLists();
    const core = getVisibleHelpVideos(false);
    const preview = getVisibleHelpVideos(true);
    for (const spec of HELP_TASK_VIDEO_SPECS) {
      const site = live.find((v) => redirectSlug(v) === spec.slug);
      expect(site?.commands ?? [], `${spec.slug} commands in youtube.json`).toEqual([...spec.relatedCommands]);
      expect(preview.some((v) => v.slug === spec.slug), `${spec.slug} visible with Preview features on`).toBe(true);
      const shown = core.find((v) => v.slug === spec.slug);
      if (spec.requiresFeatures) {
        expect(shown, `${spec.slug} hidden with Preview features off`).toBeUndefined();
      } else {
        expect(shown?.relatedCommands, `${spec.slug} commands visible in Core`).toEqual(spec.relatedCommands);
      }
    }
  });

  it('finds a selection of the task films in English and Danish searches', () => {
    const cases: Array<[string, string]> = [
      ['stair railing', 'stair-baluster-divide'],
      ['gelænder', 'stair-baluster-divide'],
      ['keyway dxf', 'spur-gear-keyway-dxf'],
      ['kilenot', 'spur-gear-keyway-dxf'],
      ['evacuation', 'fire-evac-plan'],
      ['flugtvejsplan', 'fire-evac-plan'],
      ['isometric', 'isometric'],
      ['isometrisk', 'isometric'],
      ['shelf pins', 'cabinet-shelf-pins-array'],
      ['hyldehuller', 'cabinet-shelf-pins-array'],
      ['booth', 'expo-booth-plan'],
      ['messestand', 'expo-booth-plan'],
      ['inch', 'marine-imperial-mm'],
      ['tommer', 'marine-imperial-mm'],
      ['bathroom', 'bathroom-vanity-rotate-move'],
      ['badeværelse', 'bathroom-vanity-rotate-move'],
      ['cctv', 'cctv-plan-count-bom'],
      ['overvågning', 'cctv-plan-count-bom'],
      ['layer state', 'layerstate'],
      ['LAYERSTATE', 'cmd-layerstate'],
      ['vent cover', 'sheet-vent-cover-offset-array'],
      ['ventilationsrist', 'sheet-vent-cover-offset-array'],
      ['dn100', 'gasket-bolt-circle'],
      ['flangetætning', 'gasket-bolt-circle'],
    ];
    for (const [query, slug] of cases) {
      const res = searchHelpContent(query, COMMAND_CATALOG, false);
      expect(res.videos[0]?.slug, `top video for "${query}"`).toBe(slug);
    }
    expect(searchHelpContent('kerf', COMMAND_CATALOG, true).videos[0]?.slug, 'kerf with Preview on').toBe('kerfgcode');
    expect(searchHelpContent('kerf', COMMAND_CATALOG, false).videos.map((v) => v.slug)).not.toContain('kerfgcode');
  });

  it('finds CIRCLE, JOIN, EXPLODE, FILLET and other new command films in Danish, English and German searches', () => {
    const commandCases: Array<[string, string]> = [
      ['CIRCLE', 'cmd-circle'],
      ['JOIN', 'cmd-join'],
      ['EXPLODE', 'cmd-explode'],
      ['FILLET', 'cmd-fillet'],
      ['BLOCK', 'cmd-block'],
      ['PLINE', 'cmd-pline'],
      ['DIMALIGNED', 'cmd-dimaligned'],
      ['ALIGN', 'cmd-align'],
      ['LEADER', 'cmd-leader'],
      ['GROUP', 'cmd-group'],
      ['DIVIDE', 'cmd-divide'],
      ['CENTERLINE', 'cmd-centerline'],
      ['FIND', 'cmd-find'],
      ['VIEW', 'cmd-view'],
      ['XLINE', 'cmd-xline'],
      ['DONUT', 'cmd-donut'],
      ['UCS', 'cmd-ucs'],
      ['GEAR', 'cmd-gear'],
      ['STDPART', 'cmd-stdpart'],
      ['POINT', 'cmd-point'],
      ['RAY', 'cmd-ray'],
      ['COUNT', 'cmd-count'],
      ['BURST', 'cmd-burst'],
      ['FENCE', 'cmd-fence'],
      ['LASSO', 'cmd-lasso'],
      ['HIDEOBJECTS', 'cmd-hideobjects'],
      ['AUDIT', 'cmd-audit'],
      ['PDFATTACH', 'cmd-pdfattach'],
    ];
    for (const lang of ['da', 'en', 'de'] as const) {
      for (const [cmd, slug] of commandCases) {
        const res = searchHelpContent(cmd, COMMAND_CATALOG, false, lang);
        expect(res.videos.some((v) => v.slug === slug), `${lang} search "${cmd}" includes ${slug}`).toBe(true);
        expect(res.videos[0]?.slug, `${lang} top video for "${cmd}"`).toBe(slug);
      }
    }
    // Everyday localized terms also surface the right command guides.
    expect(searchHelpContent('cirkel', COMMAND_CATALOG, false, 'da').videos[0]?.slug).toBe('cmd-circle');
    expect(searchHelpContent('Kreis', COMMAND_CATALOG, false, 'de').videos[0]?.slug).toBe('cmd-circle');
    expect(searchHelpContent('afrunding', COMMAND_CATALOG, false, 'da').videos[0]?.slug).toBe('cmd-fillet');
    expect(searchHelpContent('abrunden', COMMAND_CATALOG, false, 'de').videos[0]?.slug).toBe('cmd-fillet');
  });
});
