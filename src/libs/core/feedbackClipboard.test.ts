import { describe, expect, it } from 'vitest';
import {
  extractClipboardImageFiles,
  formatPastedScreenshotName,
  guessPreviewImageMime,
  isPreviewableImageFile,
  MAX_FEEDBACK_EXTRA_FILES,
  readClipboardImagesViaAsyncApi,
} from '@core/index';
import { buildFeedbackZipBundle } from '@export/index';

const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x01, 0x02]);
const JPEG_BYTES = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
const WEBP_BYTES = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x00, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50]);

describe('feedback clipboard image paste helpers', () => {
  it('generates clean timestamped filenames and dedupes multiple pastes in the same second', () => {
    const fixed = new Date(2026, 11, 8, 13, 45, 9); // 2026-12-08 13:45:09 local
    expect(formatPastedScreenshotName('image/png', [], fixed)).toBe('pasted-screenshot-20261208-134509.png');
    expect(formatPastedScreenshotName('image/jpeg', [], fixed)).toBe('pasted-screenshot-20261208-134509.jpg');
    expect(formatPastedScreenshotName('image/webp', [], fixed)).toBe('pasted-screenshot-20261208-134509.webp');

    const first = 'pasted-screenshot-20261208-134509.png';
    expect(formatPastedScreenshotName('image/png', [first], fixed)).toBe('pasted-screenshot-20261208-134509-2.png');
    expect(
      formatPastedScreenshotName('image/png', [first.toUpperCase(), 'pasted-screenshot-20261208-134509-2.png'], fixed),
    ).toBe('pasted-screenshot-20261208-134509-3.png');
  });

  it('does NOT intercept plain text or non-image clipboard payloads', () => {
    const textOnly = extractClipboardImageFiles({
      items: [
        { kind: 'string', type: 'text/plain', getAsFile: () => null },
        { kind: 'string', type: 'text/html', getAsFile: () => null },
      ],
    });
    expect(textOnly).toEqual([]);

    const pdfOnly = extractClipboardImageFiles({
      items: [
        {
          kind: 'file',
          type: 'application/pdf',
          getAsFile: () => new File([new Uint8Array([0x25, 0x50, 0x44, 0x46])], 'doc.pdf', { type: 'application/pdf' }),
        },
      ],
    });
    expect(pdfOnly).toEqual([]);
    expect(extractClipboardImageFiles(null)).toEqual([]);
    expect(extractClipboardImageFiles(undefined)).toEqual([]);
  });

  it('extracts PNG, JPEG, and WebP clipboard items with clean deduped names and intact bytes', async () => {
    const fixed = new Date(2026, 11, 8, 9, 5, 3);
    const pngFile1 = new File([PNG_BYTES], 'image.png', { type: 'image/png' });
    const pngFile2 = new File([PNG_BYTES], 'image.png', { type: 'image/png' });
    const jpgFile = new File([JPEG_BYTES], 'snip.jpeg', { type: 'image/jpeg' });
    const webpFile = new File([WEBP_BYTES], 'capture.webp', { type: 'image/webp' });

    const files = extractClipboardImageFiles(
      {
        items: [
          { kind: 'string', type: 'text/plain', getAsFile: () => null },
          { kind: 'file', type: 'image/png', getAsFile: () => pngFile1 },
          { kind: 'file', type: 'image/png', getAsFile: () => pngFile2 },
          { kind: 'file', type: 'image/jpeg', getAsFile: () => jpgFile },
          { kind: 'file', type: 'image/webp', getAsFile: () => webpFile },
        ],
      },
      [],
      fixed,
    );

    expect(files.map((f) => f.name)).toEqual([
      'pasted-screenshot-20261208-090503.png',
      'pasted-screenshot-20261208-090503-2.png',
      'pasted-screenshot-20261208-090503.jpg',
      'pasted-screenshot-20261208-090503.webp',
    ]);
    expect(new Uint8Array(await files[0].arrayBuffer())).toEqual(PNG_BYTES);
    expect(new Uint8Array(await files[2].arrayBuffer())).toEqual(JPEG_BYTES);
    expect(new Uint8Array(await files[3].arrayBuffer())).toEqual(WEBP_BYTES);
  });

  it('falls back to clipboardData.files when items list is absent', () => {
    const fixed = new Date(2026, 11, 8, 10, 0, 0);
    const files = extractClipboardImageFiles(
      {
        files: [
          new File([PNG_BYTES], 'clipboard.png', { type: 'image/png' }),
          new File([new Uint8Array([1, 2])], 'notes.txt', { type: 'text/plain' }),
        ],
      },
      [],
      fixed,
    );
    expect(files).toHaveLength(1);
    expect(files[0].name).toBe('pasted-screenshot-20261208-100000.png');
  });

  it('handles async navigator.clipboard.read() cleanly across success, denied, empty, and unsupported cases', async () => {
    const fixed = new Date(2026, 11, 8, 14, 22, 33);

    // Unsupported runtime
    const unsupported = await readClipboardImagesViaAsyncApi(null, [], fixed);
    expect(unsupported.files).toEqual([]);
    expect(unsupported.error).toMatch(/Ctrl\+V/i);

    // Permission denied
    const denied = await readClipboardImagesViaAsyncApi(
      {
        read: async () => {
          throw new Error('NotAllowedError');
        },
      },
      [],
      fixed,
    );
    expect(denied.files).toEqual([]);
    expect(denied.error).toMatch(/Ctrl\+V/i);

    // Text-only clipboard
    const textOnly = await readClipboardImagesViaAsyncApi(
      {
        read: async () => [
          {
            types: ['text/plain'],
            getType: async () => new Blob(['hello'], { type: 'text/plain' }),
          },
        ],
      },
      [],
      fixed,
    );
    expect(textOnly.files).toEqual([]);
    expect(textOnly.error).toMatch(/No image found/i);

    // Multi-representation item (image/bmp + image/png) picks preferred image/png once and dedupes existing names
    const ok = await readClipboardImagesViaAsyncApi(
      {
        read: async () => [
          {
            types: ['text/html', 'image/bmp', 'image/png'],
            getType: async (t) => {
              expect(t).toBe('image/png');
              return new Blob([PNG_BYTES], { type: 'image/png' });
            },
          },
        ],
      },
      ['pasted-screenshot-20261208-142233.png'],
      fixed,
    );
    expect(ok.error).toBeUndefined();
    expect(ok.files).toHaveLength(1);
    expect(ok.files[0].name).toBe('pasted-screenshot-20261208-142233-2.png');
    expect(new Uint8Array(await ok.files[0].arrayBuffer())).toEqual(PNG_BYTES);
  });

  it('identifies previewable raster images accurately and packages pasted screenshots into feedback ZIP bundles', async () => {
    expect(MAX_FEEDBACK_EXTRA_FILES).toBe(4);
    expect(isPreviewableImageFile('pasted-screenshot-20261208-134509.png')).toBe(true);
    expect(isPreviewableImageFile('photo.JPG')).toBe(true);
    expect(guessPreviewImageMime('capture.webp')).toBe('image/webp');
    expect(isPreviewableImageFile('drawing.dwg')).toBe(false);
    expect(isPreviewableImageFile('bundle.zip')).toBe(false);

    const fixed = new Date(2026, 11, 8, 15, 0, 0);
    const [pasted] = extractClipboardImageFiles(
      {
        items: [{ kind: 'file', type: 'image/png', getAsFile: () => new File([PNG_BYTES], 'image.png', { type: 'image/png' }) }],
      },
      [],
      fixed,
    );
    const bundle = buildFeedbackZipBundle({
      meta: {
        kind: 'bug',
        category: 'ui-crash',
        title: 'Screenshot paste test',
        description: 'Pasted a snip directly via Ctrl+V',
        source: 'in-app',
        includeDiagnostics: false,
        attachedFiles: [],
        createdAt: '2026-12-08T15:00:00.000Z',
      },
      diagnostics: null,
      extraFiles: [{ name: pasted.name, bytes: new Uint8Array(await pasted.arrayBuffer()) }],
    });
    expect(bundle.includedFiles.map((f) => f.name)).toContain('extra-pasted-screenshot-20261208-150000.png');
    expect(bundle.summaryMarkdown).toContain('extra-pasted-screenshot-20261208-150000.png');
  });
});
