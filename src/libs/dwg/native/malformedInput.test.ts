import { describe, expect, it } from 'vitest';
import { BitReader, decodeCodepageBytes, DwgCodepageError } from './bits';
import { buildNativeDatabase } from './database';
import { decodeClassesSection, decodeHeaderSection } from './header';
import { readDwgSections } from './index';
import { decodeObjects } from './objects';
import { DwgFormatError, parseObjectMap, SECTION_HANDLES, SECTION_HEADER, SECTION_OBJECTS, type DwgRawSections } from './sections';

interface NodeFs {
  readFileSync(path: string): Uint8Array;
}

// The app has no Node typings, so `node:fs` is loaded through a non-literal specifier.
const fsModuleName = 'node:fs';
const fs = (await import(/* @vite-ignore */ fsModuleName)) as NodeFs;

function loadSections(file: string): DwgRawSections {
  return readDwgSections(new Uint8Array(fs.readFileSync(`test-lab/corpus/public/dwg/${file}`)));
}

function withSection(raw: DwgRawSections, name: string, data: Uint8Array): DwgRawSections {
  return { ...raw, sections: new Map(raw.sections).set(name, data) };
}

describe('native DWG reader — malformed drawings are declined, never misread', () => {
  it('rejects a block whose entity links form a cycle instead of walking it forever', () => {
    const raw = loadSections('r2000-ac1015-example.dwg');
    const headerVars = decodeHeaderSection(raw);
    const { objects } = decodeObjects(raw, decodeClassesSection(raw));
    expect(() => buildNativeDatabase(objects, headerVars, raw.version)).not.toThrow();

    const modelSpace = objects.find((o) => o.handle === Number(headerVars.BLOCK_RECORD_MSPACE.value))!;
    expect(modelSpace.name).toBe('BLOCK_HEADER');
    const reserved = new Set([modelSpace.f.first_entity, modelSpace.f.last_entity]);
    const first = objects.find((o) => o.handle === modelSpace.f.first_entity)!;
    const [a, b] = objects.filter((o) => o.isEntity && o.entmode === 2 && !reserved.has(o.handle));
    // first → a → b → a → …, with a and b posing as attribute definitions the walk steps over.
    for (const [from, to] of [[first, a], [a, b], [b, a]] as const) {
      from.nolinks = 0;
      from.next = to.handle;
    }
    a.name = 'ATTDEF';
    b.name = 'ATTDEF';
    expect(() => buildNativeDatabase(objects, headerVars, raw.version)).toThrow(DwgFormatError);
  });

  it('rejects an object map that is cut short or fails a page CRC', () => {
    const raw = loadSections('r2000-ac1015-example.dwg');
    const map = raw.sections.get(SECTION_HANDLES)!;
    const complete = parseObjectMap(map);
    expect(complete.length).toBeGreaterThan(700);

    // Only the first page (size prefix counts itself, the CRC follows): a well-formed prefix.
    const firstPage = map.subarray(0, ((map[0] << 8) | map[1]) + 2);
    expect(firstPage.length).toBeLessThan(map.length);
    expect(() => parseObjectMap(firstPage)).toThrow(DwgFormatError);

    const damaged = map.slice();
    damaged[10] ^= 0x01;
    expect(() => parseObjectMap(damaged)).toThrow(/CRC/);

    // Every decoded object carries the handle its map entry promised.
    const { objects, failed } = decodeObjects(raw, decodeClassesSection(raw));
    expect(failed).toBe(0);
    expect(objects.map((o) => o.handle)).toEqual(complete.map((entry) => entry.handle));
  });

  it('counts an R2010+ record whose handle stream is larger than the record as failed', () => {
    const raw = loadSections('r2010-ac1024-example.dwg');
    const classes = decodeClassesSection(raw);
    expect(decodeObjects(raw, classes).failed).toBe(0);

    const objects = raw.sections.get(SECTION_OBJECTS)!.slice();
    let patched = false;
    for (const entry of parseObjectMap(raw.sections.get(SECTION_HANDLES)!)) {
      const dat = new BitReader(objects, raw.version, entry.offset * 8);
      const size = dat.MS();
      const at = dat.bytePos;
      // A two-byte handle-stream size can be raised to 16383 bits without moving anything.
      if (size * 8 < 16383 && objects[at] & 0x80 && !(objects[at + 1] & 0x80)) {
        objects[at] = 0xff;
        objects[at + 1] = 0x7f;
        patched = true;
        break;
      }
    }
    expect(patched).toBe(true);
    expect(decodeObjects(withSection(raw, SECTION_OBJECTS, objects), classes).failed).toBe(1);
  });

  it('refuses non-ASCII text in a codepage it has no decoder for', () => {
    const cafe = new Uint8Array([0x43, 0x61, 0x66, 0x82]); // "Café" in DOS codepage 437
    expect(() => decodeCodepageBytes(cafe, 11)).toThrow(DwgCodepageError);
    expect(decodeCodepageBytes(cafe.subarray(0, 3), 11)).toBe('Caf');
    expect(decodeCodepageBytes(new Uint8Array([0x43, 0x61, 0x66, 0xe9]), 30)).toBe('Café');

    // The same holds inside an object: an extended-data string must fail its object, not vanish.
    const raw = { ...loadSections('r2004-ac1018-example.dwg'), codepage: 11 };
    const classes = decodeClassesSection(raw);
    const clean = decodeObjects(raw, classes);
    expect(clean.failed).toBe(0);
    const isText = (item: { code: number; value: unknown }): boolean =>
      item.code === 1000 && typeof item.value === 'string' && item.value.length >= 8;
    const target = clean.objects.find((o) => o.eed.some((group) => group.items.some(isText)))!;
    const text = target.eed.flatMap((group) => group.items).find(isText)!.value as string;
    const entry = parseObjectMap(raw.sections.get(SECTION_HANDLES)!).find((e) => e.handle === target.handle)!;

    // Records are bit-packed: find the string at any bit offset and put a CP437 "é" in front.
    const objects = raw.sections.get(SECTION_OBJECTS)!.slice();
    const head = new BitReader(objects, raw.version, entry.offset * 8);
    const endBit = head.pos + 16 + head.MS() * 8;
    let at = -1;
    for (let bit = entry.offset * 8; bit + text.length * 8 <= endBit && at < 0; bit++) {
      const probe = new BitReader(objects, raw.version, bit).bytes(text.length);
      if (text.split('').every((ch, i) => probe[i] === ch.charCodeAt(0))) at = bit;
    }
    expect(at).toBeGreaterThan(0);
    for (let k = 0; k < 8; k++) {
      const mask = 0x80 >> ((at + k) & 7);
      if ((0x82 >> (7 - k)) & 1) objects[(at + k) >> 3] |= mask;
      else objects[(at + k) >> 3] &= ~mask;
    }
    expect(decodeObjects(withSection(raw, SECTION_OBJECTS, objects), classes).failed).toBe(1);
  });

  it('reports a header section that ends inside its framing as a format error', () => {
    const raw = loadSections('r2007-ac1021-example.dwg');
    const header = raw.sections.get(SECTION_HEADER)!;
    for (const cut of [16, 18, 22, 26]) {
      expect(() => decodeHeaderSection(withSection(raw, SECTION_HEADER, header.subarray(0, cut)))).toThrow(DwgFormatError);
    }
  });
});
