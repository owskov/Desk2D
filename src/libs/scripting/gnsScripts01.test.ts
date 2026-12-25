import { describe, expect, it } from 'vitest';
import { createBlankDocument, type CadDocument, type CadEntity, type TextEntity } from '@core/index';
import { startCommand, handleCommandInput, syncCommandStateWithDoc } from '../../engine/commandRunner';
import { decodeScriptFile, runAutoLisp, runCadScript } from './index';

/** gns-scripts-01: review of LISP, .scr and JS macros. Each test fails without its fix. */

const circles = (d: CadDocument) => d.entities.filter((e) => e.type === 'circle');

describe('gns-scripts-01 · runaway and very long runs stop at the time limit', () => {
  it('a LISP loop that keeps drawing stops with "Time limit" instead of running to the step limit', () => {
    const t0 = performance.now();
    const res = runAutoLisp('(setq i 0)\n(while T (command "CIRCLE" (list i 0) 1) (setq i (1+ i)))', createBlankDocument('T'), undefined, undefined, { timeLimitMs: 60 });
    expect(res.error).toMatch(/^Line 2: Time limit \(0 s\) exceeded \(possible infinite loop\)\.$/);
    expect(performance.now() - t0).toBeLessThan(3000);
  });

  it('the default limit is 10 s, the same as a JavaScript macro', () => {
    const res = runAutoLisp('(+ 1 2)', createBlankDocument('T'));
    expect(res.error).toBeUndefined();
    expect(res.lastValue).toBe(3);
  });

  it('a very long .scr stops at the line it reached and keeps what ran', () => {
    const code = Array.from({ length: 5000 }, (_, k) => `CIRCLE ${k},0 1`).join('\n');
    const res = runCadScript(code, createBlankDocument('T'), undefined, undefined, undefined, undefined, 20);
    expect(res.error).toMatch(/^Line (\d+): Time limit \(0 s\) exceeded: the script stopped at this line\. Split a very long script into smaller ones\.$/);
    const line = Number(/^Line (\d+)/.exec(res.error!)![1]);
    expect(res.commandsExecuted).toBe(line - 1);
    expect(circles(res.doc)).toHaveLength(line - 1);
  });

  it('LISP inside a .scr shares the script time limit', () => {
    const res = runCadScript('CIRCLE 0,0 1\n(while T (command "CIRCLE" (list 5 5) 1))\n', createBlankDocument('T'), undefined, undefined, undefined, undefined, 60);
    expect(res.error).toMatch(/^Line 2: CAD LISP Error: Time limit \(0 s\) exceeded \(possible infinite loop\)\.$/);
  });
});

describe('gns-scripts-01 · long LINE scripts', () => {
  it('keeping an open LINE in step with the drawing reads only its own segments, not the whole drawing', () => {
    let doc = createBlankDocument('T');
    const filler: CadEntity[] = [];
    for (let k = 0; k < 5000; k++) filler.push({ ...circles(runAutoLisp(`(command "CIRCLE" '(${k} 0) 1)`, doc).doc)[0], id: `c${k}` });
    doc = { ...doc, entities: filler };
    let res = startCommand('LINE', doc, new Set());
    let state = res.nextState!;
    for (const p of ['0,0', '10,0']) {
      res = handleCommandInput(state, p, doc, null, 5);
      if (res.docPatch) doc = res.docPatch(doc);
      state = res.nextState!;
    }
    expect(state.lineSegmentIds).toHaveLength(1);
    let reads = 0;
    const counted = new Proxy(doc.entities, {
      get(target, prop, recv) {
        if (typeof prop === 'string' && /^\d+$/.test(prop)) reads++;
        return Reflect.get(target, prop, recv);
      },
    });
    const synced = syncCommandStateWithDoc(state, { ...doc, entities: counted });
    expect(synced).toBe(state);
    expect(reads).toBeLessThan(10);
  });
});

describe('gns-scripts-01 · line endings, spaces and messages', () => {
  it('a .scr saved with old Mac line endings (CR only) runs line by line', () => {
    const res = runCadScript('LINE 0,0 100,0\r\rCIRCLE 0,0 5\r', createBlankDocument('T'));
    expect(res.error).toBeUndefined();
    expect(res.doc.entities.map((e) => e.type)).toEqual(['line', 'circle']);
  });

  it('a LISP file with CR-only line endings ends a ; comment at its line', () => {
    const res = runAutoLisp('; one hole\r(command "CIRCLE" \'(0 0) 5)\r(foo)\r', createBlankDocument('T'));
    expect(res.error).toBe('Line 3: no function definition: FOO');
    expect(circles(res.doc)).toHaveLength(1);
  });

  it('a no-break space pasted from a document separates inputs like a space, as on the command line', () => {
    const res = runCadScript('CIRCLE\u00a00,0\u00a05\n', createBlankDocument('T'));
    expect(res.error).toBeUndefined();
    expect(circles(res.doc).map((c) => (c as { radius: number }).radius)).toEqual([5]);
  });

  it('unquoted text keeps a no-break space inside the text', () => {
    const res = runCadScript('TEXT 0,0 5 0 Ø12\u00a0mm\n', createBlankDocument('T'));
    expect((res.doc.entities[0] as TextEntity).text).toBe('Ø12\u00a0mm');
  });

  it('calling a function that does not exist names it', () => {
    expect(runAutoLisp('(getenv "PATH")', createBlankDocument('T')).error).toBe('no function definition: GETENV');
    expect(runAutoLisp('(setq a 1)\n(Startapp "calc")', createBlankDocument('T')).error).toBe('Line 2: no function definition: STARTAPP');
    // A value that is not a function still says what it is.
    expect(runAutoLisp('(setq a 1)\n(a 2)', createBlankDocument('T')).error).toBe('Line 2: Not a callable function: 1');
  });
});

describe('gns-scripts-01 · loaded file encodings', () => {
  const words = 'TEXT 0,0 5 0 "Rør Ø12 æøå ÆØÅ °"';
  const u8 = (s: string) => new TextEncoder().encode(s);
  const latin1 = (s: string) => Uint8Array.from(Array.from(s, (c) => c.charCodeAt(0)));
  const utf16 = (s: string, be: boolean) => {
    const out = new Uint8Array(2 + s.length * 2);
    out.set(be ? [0xfe, 0xff] : [0xff, 0xfe]);
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i);
      out[2 + i * 2 + (be ? 1 : 0)] = c & 0xff;
      out[2 + i * 2 + (be ? 0 : 1)] = c >> 8;
    }
    return out;
  };

  it('reads UTF-8, UTF-8 with BOM, UTF-16 LE/BE with BOM and ANSI (Windows-1252) the same', () => {
    expect(decodeScriptFile(u8(words))).toBe(words);
    expect(decodeScriptFile(new Uint8Array([0xef, 0xbb, 0xbf, ...u8(words)]))).toBe(words);
    expect(decodeScriptFile(utf16(words, false))).toBe(words);
    expect(decodeScriptFile(utf16(words, true))).toBe(words);
    expect(decodeScriptFile(latin1(words))).toBe(words);
    // Windows-1252 has its own letters at 0x80–0x9F (– and € here), which Latin-1 does not.
    expect(decodeScriptFile(new Uint8Array([0x96, 0x20, 0x80]))).toBe('– €');
    expect(decodeScriptFile(new Uint8Array([0x52, 0xf8, 0x72]).buffer)).toBe('Rør');
  });
});
