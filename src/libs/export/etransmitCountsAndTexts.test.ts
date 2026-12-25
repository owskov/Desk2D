import { beforeAll, describe, expect, it } from 'vitest';
import {
  createBlankDocument,
  loadAppLanguage,
  makeBaseProps,
  SUPPORTED_APP_LANGUAGES,
  type CadDocument,
  type ImageEntity,
  type XrefEntity,
} from '../core';
import { historyLineCount, writtenHistoryLine } from '../core/historyMessage';
import { createETransmitPackageWithListing } from './zipPackager';
import { packageLossNotice } from '../../components/PackageExportDialog';

const PNG_1X1 =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

function readZipEntries(zip: Uint8Array): { eocdCount: number; entries: Map<string, Uint8Array> } {
  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  let eocdOffset = -1;
  for (let i = zip.length - 22; i >= 0; i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) throw new Error('Missing ZIP EOCD');
  const eocdCount = view.getUint16(eocdOffset + 10, true);
  const dec = new TextDecoder();
  const entries = new Map<string, Uint8Array>();
  let pos = 0;
  while (pos + 30 <= zip.length && view.getUint32(pos, true) === 0x04034b50) {
    const size = view.getUint32(pos + 18, true);
    const nameLen = view.getUint16(pos + 26, true);
    const extraLen = view.getUint16(pos + 28, true);
    const name = dec.decode(zip.subarray(pos + 30, pos + 30 + nameLen));
    const dataStart = pos + 30 + nameLen + extraLen;
    entries.set(name, zip.subarray(dataStart, dataStart + size));
    pos = dataStart + size;
  }
  return { eocdCount, entries };
}

function makeImage(doc: CadDocument, id: string, name: string, dataUrl = PNG_1X1): ImageEntity {
  return {
    ...makeBaseProps(doc),
    id,
    type: 'image',
    position: { x: 0, y: 0 },
    width: 100,
    height: 80,
    rotation: 0,
    opacity: 1,
    dataUrl,
    name,
    file: name,
  };
}

function makeXref(doc: CadDocument, id: string, name: string, fileName: string): XrefEntity {
  return {
    ...makeBaseProps(doc),
    id,
    type: 'xref',
    name,
    fileName,
    position: { x: 20, y: 30 },
    scaleX: 1,
    scaleY: 1,
    rotation: 0,
    opacity: 1,
    loaded: true,
    entities: [
      {
        ...makeBaseProps(doc),
        id: `${id}_l1`,
        type: 'line',
        p1: { x: 0, y: 0 },
        p2: { x: 50, y: 0 },
      },
    ],
  };
}

describe('eTransmit K2 counts, manifest text, and in-dialog notices', () => {
  beforeAll(async () => {
    await Promise.all(SUPPORTED_APP_LANGUAGES.map(loadAppLanguage));
  });

  it('manifest Images (N) counts only real images (never counts helper text lines)', () => {
    const doc1 = createBlankDocument('Køkken plan øst', 'mm');
    doc1.entities.push(makeImage(doc1, 'img1', 'Køkken foto å.png'));

    const pkg1 = createETransmitPackageWithListing(doc1);
    const { eocdCount, entries } = readZipEntries(pkg1.zip);
    const manifest1 = new TextDecoder().decode(entries.get('Køkken plan øst_manifest.txt')!);

    expect(eocdCount).toBe(5);
    expect(pkg1.files).toHaveLength(5);
    expect(entries.size).toBe(5);
    expect(manifest1).toContain('Package files (5)');
    expect(manifest1).toContain('Images (1)\r\n');
    expect(manifest1).not.toContain('Images (2)');
    expect(manifest1).toContain('Køkken foto å.png -> images/Køkken foto å.png');
    expect(manifest1).toContain('images/');

    // Two distinct embedded images -> Images (2), never Images (3)
    const doc2 = createBlankDocument('Plan', 'mm');
    doc2.entities.push(
      makeImage(doc2, 'img1', 'foto1.png', PNG_1X1),
      makeImage(
        doc2,
        'img2',
        'foto2.png',
        'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
      ),
    );
    const pkg2 = createETransmitPackageWithListing(doc2);
    const manifest2 = new TextDecoder().decode(readZipEntries(pkg2.zip).entries.get('Plan_manifest.txt')!);
    expect(pkg2.files).toHaveLength(6);
    expect(manifest2).toContain('Package files (6)');
    expect(manifest2).toContain('Images (2)\r\n');
    expect(manifest2).not.toContain('Images (3)');

    // Unembedded placeholder image -> Images (1) and must NOT claim it is packaged in images/
    const docMissing = createBlankDocument('Missing', 'mm');
    docMissing.entities.push(makeImage(docMissing, 'imgM', 'missing.png', ''));
    const pkgMissing = createETransmitPackageWithListing(docMissing);
    const manifestMissing = new TextDecoder().decode(readZipEntries(pkgMissing.zip).entries.get('Missing_manifest.txt')!);
    expect(pkgMissing.files).toHaveLength(4);
    expect(manifestMissing).toContain('Images (1)\r\n');
    expect(manifestMissing).not.toContain('Images (2)');
    expect(manifestMissing).toContain('NOT PACKAGED');
    expect(manifestMissing).not.toContain('The DXF links each image to its file in images/');
  });

  it('manifest External references (N) keeps exact count and states XREFs are embedded as blocks, not separate files', () => {
    const doc = createBlankDocument('Køkken plan øst', 'mm');
    doc.entities.push(
      makeImage(doc, 'img1', 'Køkken foto å.png'),
      makeXref(doc, 'xr1', 'Skab detalje ø', 'Skab detalje ø.dxf'),
    );

    const pkg = createETransmitPackageWithListing(doc);
    const { eocdCount, entries } = readZipEntries(pkg.zip);
    const manifest = new TextDecoder().decode(entries.get('Køkken plan øst_manifest.txt')!);

    expect(eocdCount).toBe(5);
    expect(pkg.files).toHaveLength(5);
    expect(manifest).toContain('Package files (5)');
    expect(manifest).toContain('External references (1)\r\n');
    expect(manifest).toContain('Skab detalje ø <- Skab detalje ø.dxf');
    expect(manifest).toMatch(/embedded as blocks/i);
    expect(manifest).toMatch(/not packaged separately/i);

    // Command log count matches exact ZIP file count in EN, DA, and NO
    const logEn = historyLineCount(
      pkg.files.length,
      'ETRANSMIT: Packaged 1 file into "{zip}" ({bytes} bytes){hidden}.',
      'ETRANSMIT: Packaged {count} files into "{zip}" ({bytes} bytes){hidden}.',
      { zip: 'Køkken plan øst_eTransmit.zip', bytes: pkg.zip.length, hidden: '' },
    );
    expect(logEn).toContain('Packaged 5 files');
    expect(writtenHistoryLine(logEn, 'da')).toContain('Pakkede 5 filer');
    expect(writtenHistoryLine(logEn, 'no')).toContain('Pakket 5 filer');
  });

  it('eTransmit warning box never tells the user to "use eTransmit (ETRANSMIT)" in any language', () => {
    const docOne = createBlankDocument('Køkken plan øst', 'mm');
    docOne.entities.push(makeImage(docOne, 'img1', 'Køkken foto å.png'));

    const docMany = createBlankDocument('Køkken plan øst', 'mm');
    docMany.entities.push(
      makeImage(docMany, 'img1', 'Køkken foto å.png'),
      makeImage(docMany, 'img2', 'Detalje.png'),
    );

    const docMissing = createBlankDocument('Missing', 'mm');
    docMissing.entities.push(makeImage(docMissing, 'imgM', 'mangler.png', ''));

    for (const lang of SUPPORTED_APP_LANGUAGES) {
      const noticeOne = packageLossNotice(docOne, 'etransmit', true, lang);
      expect(noticeOne, `${lang} single image notice`).toContain('Køkken foto å.png');
      expect(noticeOne, `${lang} single image notice must not self-recommend ETRANSMIT`).not.toMatch(/ETRANSMIT|eTransmit/);
      expect(noticeOne, `${lang} single image notice should mention images/`).toContain('images/');

      const noticeMany = packageLossNotice(docMany, 'etransmit', true, lang);
      expect(noticeMany, `${lang} multi image notice`).toContain('Køkken foto å.png');
      expect(noticeMany, `${lang} multi image notice must not self-recommend ETRANSMIT`).not.toMatch(/ETRANSMIT|eTransmit/);
      expect(noticeMany, `${lang} multi image notice should mention images/`).toContain('images/');

      const noticeMissing = packageLossNotice(docMissing, 'etransmit', true, lang);
      expect(noticeMissing, `${lang} unembedded image notice`).toContain('mangler.png');
      expect(noticeMissing, `${lang} unembedded image notice must not self-recommend ETRANSMIT`).not.toMatch(/ETRANSMIT|eTransmit/);
      expect(noticeMissing, `${lang} unembedded image notice must not claim file is in images/`).not.toContain('images/');
    }

    // Outside eTransmit (DWG + DXF tab), mentioning eTransmit as an alternative remains intact
    const dwgNotice = packageLossNotice(docOne, 'dwg', false, 'en');
    expect(dwgNotice).toContain('ETRANSMIT');
  });
});
