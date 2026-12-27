import { beforeAll, describe, expect, it } from 'vitest';
import { loadAppLanguage, SUPPORTED_APP_LANGUAGES, tUi } from '@core/i18n';
import { parseDxf } from '@dxf/index';
import {
  fillLinkedImages,
  isPictureFileName,
  linkedImageNames,
  matchBatchPicturesForDoc,
  matchLinkedImageTarget,
  missingImageFiles,
  pictureFileKey,
  pictureMimeType,
  planOpenTogether,
  unmatchedBatchPictures,
} from './imageExchange';

/**
 * billednavn-dxf-01: a DXF and its picture file chosen together in File > Open (or dropped, or given to the desktop
 * app) opened with a placeholder, and the picture was placed loose in the drawing open before. The three ways now
 * plan the files alike: drawings first, then pictures; a picture is matched to the IMAGEs by its name only, without
 * case, also with æ, ø, å and 图, and whichever way the system writes å. Synthetic DXF only.
 */

const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACgAAAAUCAIAAABwJOjsAAAAL0lEQVR42mO4syWKbCRHAWIYtXjU4lGLRy0m32KbKLKRHAVo1OJRi0ctHrWYbAQAu1EXHQF3KLYAAAAASUVORK5CYII=';

/** An R2007 (UTF-8) DXF with one IMAGE per given picture path, each 40 × 20 px at x = 100 · n. */
function dxfWithPictures(paths: string[]): string {
  const rows: Array<[number, string | number]> = [
    [0, 'SECTION'], [2, 'HEADER'], [9, '$ACADVER'], [1, 'AC1021'], [9, '$INSUNITS'], [70, 4], [0, 'ENDSEC'],
    [0, 'SECTION'], [2, 'ENTITIES'],
    ...paths.flatMap((_, n): Array<[number, string | number]> => [
      [0, 'IMAGE'], [5, `A${n}1`], [100, 'AcDbEntity'], [8, '0'], [100, 'AcDbRasterImage'], [90, 0],
      [10, 100 * n], [20, 0], [30, 0], [11, 1], [21, 0], [31, 0], [12, 0], [22, 1], [32, 0], [13, 40], [23, 20],
      [340, `B${n}2`], [70, 3], [280, 0], [281, 50], [282, 50], [283, 0],
    ]),
    [0, 'ENDSEC'],
    [0, 'SECTION'], [2, 'OBJECTS'],
    ...paths.flatMap((p, n): Array<[number, string | number]> => [
      [0, 'IMAGEDEF'], [5, `B${n}2`], [100, 'AcDbRasterImageDef'], [90, 0], [1, p], [10, 40], [20, 20], [11, 1], [21, 1], [280, 1], [281, 0],
    ]),
    [0, 'ENDSEC'], [0, 'EOF'],
  ];
  return rows.map(([code, value]) => `${String(code).padStart(3)}\n${value}`).join('\n') + '\n';
}

const shown = (doc: ReturnType<typeof parseDxf>) => doc.entities.filter((e) => e.type === 'image' && e.dataUrl).length;

describe('billednavn-dxf-01: drawings and picture files opened together', () => {
  beforeAll(async () => {
    await Promise.all(SUPPORTED_APP_LANGUAGES.map(loadAppLanguage));
  });
  it('matches a picture by its name only, without case, with æøå and 图 written either way', () => {
    expect(pictureFileKey('C:\\Tegninger\\SCAN.PNG')).toBe('scan.png');
    expect(pictureFileKey('billeder/Grund_Æblehave.png')).toBe('grund_æblehave.png');
    // A Mac gives å as a + combining ring; the DXF has the single letter.
    expect(pictureFileKey('Ga\u030ard.jpg')).toBe(pictureFileKey('GÅRD.JPG'));
    expect(pictureFileKey('平面图.png')).toBe('平面图.png');
    const doc = parseDxf(dxfWithPictures(['D:\\Kunde\\Ga\u030ard.jpg', 'images/平面图.PNG']), 'a.dxf');
    expect(missingImageFiles(doc).map((n) => n.normalize('NFC'))).toEqual(['Gård.jpg', '平面图.PNG']);
    expect(linkedImageNames(doc)).toEqual(new Set([pictureFileKey('gård.jpg'), '平面图.png']));
    expect(fillLinkedImages(doc, 'GÅRD.JPG', PNG).filled).toBe(1);
    expect(fillLinkedImages(doc, '平面图.png', PNG).filled).toBe(1);
  });

  it('opens drawings first in either order chosen, then the pictures', () => {
    const names = ['scan.png', 'plan.dxf', 'Foto.JPEG', 'site.dwg'];
    const plan = planOpenTogether(names, (n) => n);
    expect(plan.ordered).toEqual(['plan.dxf', 'site.dwg', 'scan.png', 'Foto.JPEG']);
    expect([...plan.pictures.keys()]).toEqual(['scan.png', 'foto.jpeg']);
    expect(planOpenTogether(['plan.dxf', 'scan.png'], (n) => n).ordered).toEqual(planOpenTogether(['scan.png', 'plan.dxf'], (n) => n).ordered);
    expect(['a.png', 'b.jpg', 'c.jpeg', 'd.webp', 'e.gif', 'f.BMP'].every(isPictureFileName)).toBe(true);
    expect(['a.dxf', 'b.dwg', 'c.f2d', 'd.pdf', 'e.svg', 'png'].some(isPictureFileName)).toBe(false);
    // The desktop app gives a picture as bytes: its type comes from the name.
    expect(['A.PNG', 'b.jpg', 'c.JPEG', 'd.bmp', 'plan.dxf'].map(pictureMimeType)).toEqual(['image/png', 'image/jpeg', 'image/jpeg', 'image/bmp', '']);
  });

  it('two different files of one name are never guessed; the same file twice is one picture', () => {
    type F = { name: string; size: number };
    const a: F = { name: 'logo.png', size: 10 };
    const b: F = { name: 'LOGO.png', size: 99 };
    const same = (x: F, y: F) => x.size === y.size;
    const twice = planOpenTogether([a, { ...a }], (f) => f.name, same);
    expect(twice.pictures.get('logo.png')).toBe(a);
    expect(twice.ambiguous.size).toBe(0);
    const unclear = planOpenTogether([a, b, { name: 'plan.dxf', size: 1 }], (f) => f.name, same);
    expect(unclear.pictures.has('logo.png')).toBe(false);
    expect([...unclear.ambiguous]).toEqual(['logo.png']);
    expect(unclear.ordered[0].name).toBe('plan.dxf');
  });

  it('each picture shows in every drawing that links to it, and only in the IMAGEs of its own name', () => {
    const a = parseDxf(dxfWithPictures(['scan.png', 'logo.png']), 'a.dxf');
    const b = parseDxf(dxfWithPictures(['SCAN.PNG', 'stamp.png']), 'b.dxf');
    const plan = planOpenTogether(['a.dxf', 'b.dxf', 'scan.png', 'stamp.png'], (n) => n);
    const fill = (doc: typeof a) => [...plan.pictures.keys()].reduce((d, key) => fillLinkedImages(d, key, PNG).doc, doc);
    const [fa, fb] = [fill(a), fill(b)];
    expect(shown(fa)).toBe(1);
    expect(missingImageFiles(fa)).toEqual(['logo.png']);
    expect(shown(fb)).toBe(2);
    expect(missingImageFiles(fb)).toEqual([]);
    // Each picture kept its own IMAGE: the same place and link as read.
    expect(fb.entities.map((e) => e.type === 'image' && [e.file, e.position.x])).toEqual([['SCAN.PNG', 0], ['stamp.png', 100]]);
  });

  it('the opening note says which picture is missing and how to show it; two files of one name are explained', () => {
    for (const lang of SUPPORTED_APP_LANGUAGES) {
      for (const key of ['imageLink.open.one', 'imageLink.open.many', 'imageLink.openTwice']) {
        const text = tUi(key, lang);
        expect(text, `${lang} ${key}`).not.toBe(key);
        expect(text, `${lang} ${key}`).toContain('{names}');
        expect(text, `${lang} ${key}`).not.toMatch(/AutoCAD|BricsCAD|DraftSight|LibreCAD|QCAD|Autodesk/i);
      }
      // The way on: drop it onto the drawing, or choose it with IMAGEATTACH.
      expect(tUi('imageLink.open.one', lang), lang).toContain('IMAGEATTACH');
      expect(tUi('imageLink.open.many', lang), lang).toContain('IMAGEATTACH');
    }
    expect(tUi('imageLink.open.one', 'en')).toBe('The image {names} is shown as a placeholder: its picture file was not opened with the drawing. To show it, drop the picture file onto the drawing, or choose it with Insert › Image (IMAGEATTACH).');
  });

  it('billede-til-kollega D2: pictures opened alongside a drawing that match no frame are reported as unmatched, never placed on another tab', () => {
    const withDrawing = planOpenTogether(['plan.dxf', 'matched.png', 'wrong.png', 'extra.JPG'], (n) => n);
    expect(withDrawing.hasDrawings).toBe(true);
    const used = new Set([pictureFileKey('matched.png')]);
    expect(unmatchedBatchPictures(withDrawing, used, (n) => n)).toEqual(['wrong.png', 'extra.JPG']);

    // Standalone picture(s) without any drawing still have hasDrawings = false so they open normally.
    const picsOnly = planOpenTogether(['photo.png', 'other.jpg'], (n) => n);
    expect(picsOnly.hasDrawings).toBe(false);
    expect(unmatchedBatchPictures(picsOnly, new Set(), (n) => n)).toEqual([]);

    // Ambiguous names are reported by imageLink.openTwice when wanted by a drawing, or as unmatched when no drawing wants them.
    const a = { name: 'dup.png', size: 10 };
    const b = { name: 'DUP.png', size: 99 };
    const amb = planOpenTogether([{ name: 'plan.dxf', size: 1 }, a, b], (f) => f.name, (x, y) => x.size === y.size);
    expect(amb.hasDrawings).toBe(true);
    expect(unmatchedBatchPictures(amb, new Set(['dup.png']), (f) => f.name)).toEqual([]);
    expect(unmatchedBatchPictures(amb, new Set(), (f) => f.name)).toEqual(['dup.png']);

    // All 13 locales must have imageLink.unmatched.one and .many with proper placeholders and formality.
    for (const lang of SUPPORTED_APP_LANGUAGES) {
      for (const key of ['imageLink.unmatched.one', 'imageLink.unmatched.many']) {
        const text = tUi(key, lang);
        expect(text, `${lang} ${key}`).not.toBe(key);
        expect(text, `${lang} ${key}`).toContain('{names}');
        expect(text, `${lang} ${key}`).toContain('IMAGEATTACH');
        if (key.endsWith('.many')) expect(text, `${lang} ${key}`).toContain('{n}');
        expect(text, `${lang} ${key}`).not.toMatch(/AutoCAD|BricsCAD|DraftSight|LibreCAD|QCAD|Autodesk/i);
      }
    }
    expect(tUi('imageLink.unmatched.one', 'de')).toMatch(/Ziehen Sie|verwenden Sie/);
    expect(tUi('imageLink.unmatched.one', 'fr')).toMatch(/Déposez|utilisez/);
    expect(tUi('imageLink.unmatched.one', 'nl')).toMatch(/Sleep |gebruik /);
    expect(tUi('imageLink.unmatched.one', 'es')).toMatch(/Arrastre|use /);
    expect(tUi('imageLink.unmatched.one', 'pt')).toMatch(/Arraste|use /);
    expect(tUi('imageLink.unmatched.one', 'it')).toMatch(/Trascina|usa /);
  });

  it('never fills two different paths of the same filename from one bare file, uses visible paths when given, and still fills repeated same-path links (incl. XREF)', () => {
    const PNG_B = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
    const conflictDoc = parseDxf(dxfWithPictures(['left/scan.png', 'right/scan.png']), 'conflict.dxf');

    // Bare filename "scan.png": must refuse to guess and leave both placeholders missing.
    expect(matchLinkedImageTarget(conflictDoc, 'scan.png')).toEqual({ kind: 'ambiguous' });
    const bareTry = fillLinkedImages(conflictDoc, 'scan.png', PNG);
    expect(bareTry.filled).toBe(0);
    expect(bareTry.ambiguous).toBe(true);
    expect(shown(bareTry.doc)).toBe(0);
    expect(missingImageFiles(bareTry.doc)).toEqual(['scan.png']);

    // Unrelated folder "other/scan.png" must also stay ambiguous, never guessing either left or right.
    expect(matchLinkedImageTarget(conflictDoc, 'other/scan.png')).toEqual({ kind: 'ambiguous' });
    expect(fillLinkedImages(conflictDoc, 'other/scan.png', PNG).filled).toBe(0);

    // Visible folder path matches ONLY its own link (Windows backslash & case-insensitive too).
    expect(matchLinkedImageTarget(conflictDoc, 'C:\\Project\\LEFT\\SCAN.PNG')).toEqual({ kind: 'path', linkKey: 'left/scan.png' });
    const leftFilled = fillLinkedImages(conflictDoc, 'C:\\Project\\LEFT\\SCAN.PNG', PNG);
    expect(leftFilled.filled).toBe(1);
    expect(leftFilled.ambiguous).toBe(false);
    expect(leftFilled.doc.entities.map((e) => e.type === 'image' && Boolean(e.dataUrl))).toEqual([true, false]);

    // Bare "scan.png" afterwards is STILL ambiguous because the drawing links scan.png on two different paths.
    const bareAfter = fillLinkedImages(leftFilled.doc, 'scan.png', PNG_B);
    expect(bareAfter.filled).toBe(0);
    expect(bareAfter.ambiguous).toBe(true);

    // Visible path "right/scan.png" fills the second slot with its own distinct data.
    const bothFilled = fillLinkedImages(leftFilled.doc, 'right/scan.png', PNG_B);
    expect(bothFilled.filled).toBe(1);
    expect(bothFilled.ambiguous).toBe(false);
    expect(bothFilled.doc.entities.map((e) => e.type === 'image' && e.dataUrl)).toEqual([PNG, PNG_B]);

    // Same path used twice (even with different slashes/case): fills both as before.
    const repeatDoc = parseDxf(dxfWithPictures(['left/scan.png', 'LEFT\\SCAN.PNG']), 'repeat.dxf');
    expect(matchLinkedImageTarget(repeatDoc, 'scan.png')).toEqual({ kind: 'basename', key: 'scan.png' });
    const repeatRes = fillLinkedImages(repeatDoc, 'scan.png', PNG);
    expect(repeatRes.filled).toBe(2);
    expect(repeatRes.ambiguous).toBe(false);

    // XREF image conflict: left/scan.png in model and right/scan.png inside an XREF.
    const modelDoc = parseDxf(dxfWithPictures(['left/scan.png']), 'host.dxf');
    const xrefImgDoc = parseDxf(dxfWithPictures(['right/scan.png']), 'sub.dxf');
    modelDoc.entities.push({
      id: 'x1',
      type: 'xref',
      layer: '0',
      color: 'BYLAYER',
      linetype: 'BYLAYER',
      lineweight: -1,
      ltscale: 1,
      name: 'sub',
      fileName: 'sub.dxf',
      opacity: 1,
      loaded: true,
      position: { x: 0, y: 0 },
      scaleX: 1,
      scaleY: 1,
      rotation: 0,
      entities: xrefImgDoc.entities,
    });
    expect(fillLinkedImages(modelDoc, 'scan.png', PNG).filled).toBe(0);
    expect(fillLinkedImages(modelDoc, 'scan.png', PNG).ambiguous).toBe(true);
    const xrefRight = fillLinkedImages(modelDoc, 'right/scan.png', PNG_B);
    expect(xrefRight.filled).toBe(1);
    expect(xrefRight.ambiguous).toBe(false);
    expect(shown(xrefRight.doc)).toBe(0); // model left/scan.png untouched
    const xrefEnt = xrefRight.doc.entities.find((e) => e.type === 'xref');
    expect(xrefEnt && xrefEnt.type === 'xref' && xrefEnt.entities[0].type === 'image' && xrefEnt.entities[0].dataUrl).toBe(PNG_B);

    // planOpenTogether keeps path-qualified files in picturesByPath even when basenames collide.
    const plan = planOpenTogether(['conflict.dxf', 'left/scan.png', 'right/scan.png'], (n) => n);
    expect(plan.picturesByPath.get('left/scan.png')).toBe('left/scan.png');
    expect(plan.picturesByPath.get('right/scan.png')).toBe('right/scan.png');
  });

  it('repro t48-folder-1-right: single right/scan.png link with pack/left/scan.png + pack/right/scan.png picks pack/right/scan.png and never guesses on tie or non-match', () => {
    const rightOnly = parseDxf(dxfWithPictures(['right/scan.png']), 'right-only.dxf');

    // Exact repro: left listed first, right listed second -> must pick pack/right/scan.png, never pack/left/scan.png!
    const picked = matchBatchPicturesForDoc(rightOnly, 'scan.png', ['pack/left/scan.png', 'pack/right/scan.png']);
    expect(picked.ambiguous).toBe(false);
    expect(picked.matched).toEqual([{ candidate: 'pack/right/scan.png', linkKey: 'right/scan.png' }]);

    // Two candidates BOTH matching right/scan.png -> tie, must refuse to guess!
    const tied = matchBatchPicturesForDoc(rightOnly, 'scan.png', ['a/right/scan.png', 'b/right/scan.png']);
    expect(tied.ambiguous).toBe(true);
    expect(tied.matched).toEqual([]);

    // Two candidates where NEITHER matches right/scan.png -> must refuse to guess!
    const none = matchBatchPicturesForDoc(rightOnly, 'scan.png', ['pack/a/scan.png', 'pack/b/scan.png']);
    expect(none.ambiguous).toBe(true);
    expect(none.matched).toEqual([]);

    // Bare link in drawing (scan.png) with two chosen files -> cannot disambiguate, must refuse to guess!
    const bareLinkDoc = parseDxf(dxfWithPictures(['scan.png']), 'bare.dxf');
    const bareMulti = matchBatchPicturesForDoc(bareLinkDoc, 'scan.png', ['pack/left/scan.png', 'pack/right/scan.png']);
    expect(bareMulti.ambiguous).toBe(true);
    expect(bareMulti.matched).toEqual([]);
  });
});
