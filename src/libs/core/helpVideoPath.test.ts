import { beforeAll, describe, expect, it } from 'vitest';
import { APP_LANGUAGES, loadAppLanguage, loadHelpLocale, trUi } from './i18n';
import { getVisibleHelpArticles, getVisibleHelpVideos, HELP_VIDEO_TUTORIALS } from './helpContent';
import { pickAcademyFilm } from './academyMode';
import { getRibbonTabLabel, getVisibleRibbonTabs, isCommandInPreview } from './featureRegistry';
import { getHelpFunctions, helpVideoPath, placeText, plainButtonText } from './helpButtons';

beforeAll(async () => {
  for (const { code } of APP_LANGUAGES) {
    await loadAppLanguage(code);
    await loadHelpLocale(code);
  }
}, 60_000);

describe('The route under each guide video', () => {
  it.each(APP_LANGUAGES)('uses the current buttons and tabs in $code', ({ code: lang }) => {
    for (const showPreviewFeatures of [false, true]) {
      const ctx = { lang, showPreviewFeatures };
      const buttons = new Map(getHelpFunctions(ctx).map(fn => [fn.id, fn]));
      const videos = getVisibleHelpVideos(showPreviewFeatures, lang);
      const articles = new Set(getVisibleHelpArticles(showPreviewFeatures).map(a => a.id));
      const sheet = pickAcademyFilm('WORKINGDRAWING', showPreviewFeatures, lang);
      expect(sheet?.slug).toBe('cmd-workingdrawing');
      expect(sheet?.academyCommand).toBeUndefined();
      expect(sheet?.articleIds.some(id => articles.has(id))).toBe(true);
      if (showPreviewFeatures) expect(videos).toHaveLength(HELP_VIDEO_TUTORIALS.length);
      for (const video of videos) {
        if (!video.academyCommand) continue;
        const guide = pickAcademyFilm(video.academyCommand, showPreviewFeatures, lang);
        expect(guide?.url, video.slug).toBe(video.url);
        expect(guide?.title, video.slug).toBe(video.title);
        expect(video.articleIds.some(id => articles.has(id)), video.slug).toBe(true);
      }
      for (const video of videos) for (const narrow of [false, true]) {
        const path = helpVideoPath(video, { ...ctx, narrow }, buttons);
        expect(path, video.slug).toBeDefined();
        const { place, steps, preview } = path!;
        if (video.slug === 'cmd-workingdrawing') {
          expect(place.cmd).toBe('WORKINGDRAWING');
          expect(place.tab).toBe('annotate');
          expect(steps.at(-1)).toBe(trUi('Working Drawing', lang));
        } else expect(video.relatedCommands).toContain(place.cmd);
        if (video.academyCommand) expect(place.cmd).toBe(video.academyCommand);
        if (video.requiresFeatures?.includes('experimental_ai')) expect(place.cmd).toBe('AICONNECT');
        expect(preview).toBe(isCommandInPreview(place.cmd));
        expect(preview && !showPreviewFeatures).toBe(false);
        expect(place.mode).not.toBe(showPreviewFeatures ? 'core' : 'preview');
        expect(steps.length).toBeGreaterThan(1);
        for (const step of steps) expect(step.trim()).not.toMatch(/^$|::|[{}]|^(?:ribbon|help|cmd)\./);
        expect(steps.at(-1)).toBe(plainButtonText(placeText(place, 'label', lang)));
        if (place.tab) {
          expect(getVisibleRibbonTabs(showPreviewFeatures)).toContain(place.tab);
          expect(steps[0]).toBe(getRibbonTabLabel(place.tab, lang));
        }
      }
    }
    for (const key of ['In your app:', 'In the desktop app:', 'Preview feature']) {
      expect(trUi(key, lang).trim()).toBeTruthy();
      if (lang !== 'en') expect(trUi(key, lang)).not.toBe(key);
    }
  });

  it('points all symbol library guides to the full library, even when Insert is hidden', () => {
    const videos = HELP_VIDEO_TUTORIALS.filter(v => v.relatedCommands[0] === 'TOOLPALETTES');
    expect(videos.length).toBeGreaterThanOrEqual(6);
    for (const hiddenTabs of [[], ['insert' as const]]) {
      const ctx = { lang: 'en' as const, showPreviewFeatures: true, hiddenTabs };
      const buttons = new Map(getHelpFunctions(ctx).map(fn => [fn.id, fn]));
      for (const video of videos) {
        const path = helpVideoPath(video, ctx, buttons)!;
        expect(path.place.tab, video.slug).toBe('insert');
        expect(path.steps.at(-1)).toBe('Symbol Library');
        expect(path.hidden).toBe(hiddenTabs.length > 0);
      }
    }
  });

  it('keeps desktop-only films on the agent button when running outside the installed app', () => {
    const video = HELP_VIDEO_TUTORIALS.find(v => v.slug === 'ai-dwg-v3')!;
    const path = helpVideoPath(video, { lang: 'en', showPreviewFeatures: true }, new Map());
    expect(path).toMatchObject({ desktopOnly: true, preview: true, place: { cmd: 'AICONNECT' } });
  });

  it('uses the Output route shown in the film, unless the user hid that tab', () => {
    const video = HELP_VIDEO_TUTORIALS.find(v => v.slug === 'nest')!;
    const path = (hiddenTabs: ('output' | 'tools')[]) => {
      const ctx = { lang: 'da' as const, showPreviewFeatures: false, hiddenTabs };
      return helpVideoPath(video, ctx, new Map(getHelpFunctions(ctx).map(fn => [fn.id, fn])))!;
    };
    expect(path([]).steps).toEqual(['Eksport', 'Emner, laser og nesting', '2D Nesting']);
    expect(path(['output']).place.tab).toBe('tools');
    expect(path(['output', 'tools']).hidden).toBe(true);
  });
});
