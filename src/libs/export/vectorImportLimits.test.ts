import { expect, it, vi } from 'vitest';
import { importAiToCadDocument } from './aiImporter';
import { detectPdfPageScale, importPdfToCadDocument } from './pdfImporter';

// Keep ordinary unit runs small while exercising the real interpreters and page selection.
vi.mock('./vectorImportLimits', async (original) => ({
  ...await original<typeof import('./vectorImportLimits')>(),
  VECTOR_IMPORT_ENTITIES: 2,
}));

const encode = (s: string) => new TextEncoder().encode(s);
const line = '1 1 m 2 2 l S\n';
function pdf(count: number) {
  const content = line.repeat(count);
  return encode(`%PDF-1.6
1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj
2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj
3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Contents 4 0 R >> endobj
4 0 obj << /Length ${content.length} >> stream
${content}endstream
endobj
trailer << /Root 1 0 R >>
%%EOF`);
}

it('allows the last object and refuses the entire next import in all three readers', async () => {
  const readers = [
    (n: number) => importPdfToCadDocument(pdf(n)),
    (n: number) => importAiToCadDocument(pdf(n)),
    (n: number) => importAiToCadDocument(encode('%!PS-Adobe-3.0\n' + line.repeat(n))),
  ];
  for (const read of readers) {
    expect((await read(1)).doc.entities).toHaveLength(1);
    expect((await read(2)).doc.entities).toHaveLength(2);
    await expect(read(3)).rejects.toThrow(/500000 objects.*split/i);
  }
  await expect(detectPdfPageScale(pdf(3), 1)).rejects.toThrow(/500000 objects.*split/i);
  await expect(importPdfToCadDocument(pdf(2), 'two.pdf', { pages: [1, 1] })).rejects.toThrow(/500000 objects/i);
});
