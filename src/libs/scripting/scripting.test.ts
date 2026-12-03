import { describe, expect, it } from 'vitest';
import {
  CircleEntity,
  createBlankDocument,
  makeBaseProps,
  MTextEntity,
  TableEntity,
  TextEntity,
} from '@core/index';
import {
  evaluateFieldText,
  evaluateTableFormulas,
  exportTableToCsv,
  parseCsvToTableData,
  refreshDocumentFields,
  runAutoLisp,
  runCadScript,
} from './index';

describe('AutoLISP Interpreter', () => {
  it('runs defun c:concentric + repeat loop to draw 5 concentric circles via (command "CIRCLE" ...)', () => {
    const doc = createBlankDocument('LispTest');
    const code = `
      ;| Multi-line block comment:
         Draw N concentric circles |;
      (defun c:concentric (cx cy count step / i r)
        (setq i 1)
        (repeat count
          (setq r (* i step)) ; radius grows each step
          (command "CIRCLE" (list cx cy) r)
          (setq i (1+ i))
        )
        (princ (strcat "Drew " (itoa count) " circles"))
      )
      (c:concentric 50 50 5 10)
    `;

    const res = runAutoLisp(code, doc);
    expect(res.error).toBeUndefined();
    expect(res.registeredCommands).toContain('CONCENTRIC');
    expect(res.output).toEqual(['Drew 5 circles']);
    expect(res.doc.entities).toHaveLength(5);

    const radii = res.doc.entities
      .filter((e): e is CircleEntity => e.type === 'circle')
      .map((c) => c.radius);
    expect(radii).toEqual([10, 20, 30, 40, 50]);
    expect((res.doc.entities[0] as CircleEntity).center).toEqual({ x: 50, y: 50 });
  });

  it('supports polar, distance, angle, inters, and math/trig functions', () => {
    const doc = createBlankDocument();
    const code = `
      (setq p0 '(0 0))
      (setq p1 (polar p0 (/ pi 2.0) 100))
      (setq d (distance p0 p1))
      (setq a (angle p0 p1))
      (setq hit (inters '(0 0) '(10 10) '(0 10) '(10 0)))
      (list (fix (+ d 0.5)) a hit (sin (/ pi 2)) (cos 0) (atan 1 1) (sqrt 81) (expt 2 5))
    `;

    const res = runAutoLisp(code, doc);
    expect(res.error).toBeUndefined();
    const vals = res.lastValue as unknown[];
    expect(vals[0]).toBe(100);
    expect(vals[1] as number).toBeCloseTo(Math.PI / 2, 6);
    expect(vals[2]).toEqual([5, 5]);
    expect(vals[3] as number).toBeCloseTo(1, 6);
    expect(vals[4] as number).toBeCloseTo(1, 6);
    expect(vals[5] as number).toBeCloseTo(Math.PI / 4, 6);
    expect(vals[6]).toBe(9);
    expect(vals[7]).toBe(32);
  });

  it('supports setq, lists (car/cdr/cadr/caddr/caar/cons/append/nth/reverse/assoc), if, cond, and strings', () => {
    const doc = createBlankDocument();
    const code = `
      (setq lst '(10 20 30 40))
      (setq nested '((1 2) 3 4))
      (setq grade
        (cond
          ((> (cadr lst) 100) "A")
          ((= (caddr lst) 30) "B")
          (T "C")
        )
      )
      (setq res
        (if (and (listp lst) (numberp (car lst)) (not (null lst)) (boundp 'lst))
          (list
            (car lst)
            (cdr lst)
            (caar nested)
            (nth 2 lst)
            (length (append '(1 2) '(3 4)))
            (reverse '(1 2 3))
            (cdr (assoc 'b '((a . 1) (b . 2))))
            grade
            (strcase (substr "Free2dCad" 1 4))
            (rtos 3.14159 2 2)
            (atoi "42")
            (atof "12.5")
            (angtos (/ pi 2) 0 0)
          )
          nil
        )
      )
      res
    `;

    const res = runAutoLisp(code, doc);
    expect(res.error).toBeUndefined();
    const vals = res.lastValue as unknown[];
    expect(vals[0]).toBe(10);
    expect(vals[1]).toEqual([20, 30, 40]);
    expect(vals[2]).toBe(1);
    expect(vals[3]).toBe(30);
    expect(vals[4]).toBe(4);
    expect(vals[5]).toEqual([3, 2, 1]);
    expect(vals[6]).toBe(2);
    expect(vals[7]).toBe('B');
    expect(vals[8]).toBe('FREE');
    expect(vals[9]).toBe('3.14');
    expect(vals[10]).toBe(42);
    expect(vals[11]).toBe(12.5);
    expect(vals[12]).toBe('90');
  });

  it('queries CAD database with (command), (entlast), (entget), (ssget), (sslength) and supports case-insensitivity', () => {
    const doc = createBlankDocument();
    const code = `
      (COMMAND "LINE" '(0 0) '(100 0) "")
      (command "circle" '(25 25) 15)
      (setq lastId (entlast))
      (setq edata (entget lastId))
      (setq ssAll (ssget "X"))
      (setq ssCircles (ssget "X" '((0 . "CIRCLE"))))
      (list (cdr (assoc 0 edata)) (cdr (assoc 40 edata)) (sslength ssAll) (sslength ssCircles))
    `;

    const res = runAutoLisp(code, doc, { customSeed: 1 });
    expect(res.error).toBeUndefined();
    expect(res.doc.entities).toHaveLength(2);
    expect(res.lastValue).toEqual(['CIRCLE', 15, 2, 1]);
  });

  it('supports while, foreach, lambda, customEnv, and triggers infinite-loop safety guard', () => {
    const doc = createBlankDocument();

    const ok = runAutoLisp(
      `
        (setq sum 0)
        (foreach x '(1 2 3 4)
          (setq sum (+ sum ((lambda (v) (* v v)) x)))
        )
        (+ sum seed)
      `,
      doc,
      { seed: 10 },
    );
    expect(ok.error).toBeUndefined();
    expect(ok.lastValue).toBe(40); // 1 + 4 + 9 + 16 + 10

    const inf = runAutoLisp(`(setq i 0) (while T (setq i (1+ i)))`, doc);
    expect(inf.error).toBeDefined();
    expect(inf.error).toMatch(/step limit|infinite loop/i);
  });
});

describe('.scr Batch Script Runner', () => {
  it('draws a line, circle, and rectangle in one .scr script with comments and blank-line Enter', () => {
    const doc = createBlankDocument();
    const script = `
; Draw baseline
LINE 0,0 100,0

; Draw circle at (50, 50) radius 20
CIRCLE
50,50
20
; Draw rectangle and text with spaces
RECTANG 0,0 100,50
TEXT 10,10 "Part A"
    `;

    const res = runCadScript(script, doc);
    expect(res.error).toBeUndefined();
    expect(res.commandsExecuted).toBe(4);
    expect(res.doc.entities).toHaveLength(4);
    expect(res.doc.entities[0].type).toBe('line');
    expect(res.doc.entities[1].type).toBe('circle');
    expect(res.doc.entities[2].type).toBe('polyline');
    expect(res.doc.entities[3].type).toBe('text');
    expect((res.doc.entities[3] as TextEntity).text).toBe('Part A');
  });
});

describe('Dynamic FIELD Evaluator & Table Formula / CSV Engine', () => {
  it('evaluates AcVar, AcObjProp, and {{...}} fields and refreshes TEXT/MTEXT entities', () => {
    let doc = createBlankDocument('BracketAssembly.f2d', 'mm');
    const circle: CircleEntity = {
      ...(makeBaseProps(doc) as Omit<CircleEntity, 'type'>),
      type: 'circle',
      layer: '0',
      center: { x: 0, y: 0 },
      radius: 10,
    };
    const txt: TextEntity = {
      ...(makeBaseProps(doc) as Omit<TextEntity, 'type'>),
      type: 'text',
      position: { x: 10, y: 10 },
      text: 'placeholder',
      height: 12,
      rotation: 0,
      align: 'left',
      fieldExpr: 'File: %<\\AcVar Filename>% | Objects: %<\\AcVar EntityCount>% | Units: %<\\AcVar Units>% | Layout: %<\\AcVar Layout>%',
    };
    const mtxt: MTextEntity = {
      ...(makeBaseProps(doc) as Omit<MTextEntity, 'type'>),
      type: 'mtext',
      position: { x: 10, y: 30 },
      text: 'old',
      height: 10,
      width: 100,
      rotation: 0,
      lineSpacing: 1.35,
      fieldExpr: 'Count={{COUNT}} File={{FILENAME}} Layers=%<\\AcVar LayerCount>%',
    };
    doc = { ...doc, entities: [circle, txt, mtxt] };

    expect(evaluateFieldText('Area={{AREA}} R=%<\\AcObjProp Radius>% L=%<\\AcObjProp Length>%', doc, circle)).toBe(
      'Area=314.16 R=10.00 L=62.83',
    );
    expect(evaluateFieldText('Date=%<\\AcVar Date>%', doc)).toMatch(/^Date=\d{4}-\d{2}-\d{2}$/);

    const refreshed = refreshDocumentFields(doc);
    const updatedTxt = refreshed.entities[1] as TextEntity;
    const updatedMtxt = refreshed.entities[2] as MTextEntity;
    expect(updatedTxt.text).toBe(
      'File: BracketAssembly.f2d | Objects: 3 | Units: mm | Layout: Model',
    );
    expect(updatedMtxt.text).toBe(
      `Count=3 File=BracketAssembly.f2d Layers=${doc.layers.length}`,
    );
  });

  it('evaluates Excel-like table formulas and preserves formulas for re-evaluation after edits', () => {
    const doc = createBlankDocument();
    const table: TableEntity = {
      ...(makeBaseProps(doc) as Omit<TableEntity, 'type'>),
      type: 'table',
      position: { x: 0, y: 100 },
      rows: 5,
      cols: 4,
      colWidths: [80, 50, 50, 60],
      rowHeights: [20, 20, 20, 20, 20],
      textHeight: 10,
      cells: [
        ['Item', 'Qty', 'Price', 'Total'],
        ['Bolt', '4', '2.5', '=B2*C2'],
        ['Nut', '4', '1.5', '=B3*C3'],
        ['Washer', '8', '0.5', '=B4*C4'],
        ['Summary', '=AVG(B2:B4)', '=SUM(C2:C4)', '=(D2+D3+D4)*1.25'],
      ],
    };

    const evaluated = evaluateTableFormulas(table);
    expect(evaluated.cells[1][3]).toBe('10');
    expect(evaluated.cells[2][3]).toBe('6');
    expect(evaluated.cells[3][3]).toBe('4');
    expect(evaluated.cells[4][1]).toBe('5.333333');
    expect(evaluated.cells[4][2]).toBe('4.5');
    expect(evaluated.cells[4][3]).toBe('25'); // (10 + 6 + 4) * 1.25
    expect(evaluated.formulas?.['1,3']).toBe('=B2*C2');
    expect(evaluated.formulas?.['4,2']).toBe('=SUM(C2:C4)');

    // Edit Qty of Bolt from 4 -> 10 and re-evaluate using stored formulas
    const edited: TableEntity = {
      ...evaluated,
      cells: evaluated.cells.map((row, r) => (r === 1 ? [row[0], '10', row[2], row[3]] : [...row])),
    };
    const reEvaluated = evaluateTableFormulas(edited);
    expect(reEvaluated.cells[1][3]).toBe('25'); // 10 * 2.5
    expect(reEvaluated.cells[4][3]).toBe('43.75'); // (25 + 6 + 4) * 1.25

    // Also verify MIN, MAX, COUNT formulas
    const statsTable: TableEntity = {
      ...table,
      rows: 2,
      cols: 6,
      cells: [
        ['10', '20', '30', '=MIN(A1:C1)', '=MAX(A1:C1)', '=COUNT(A1:C1)'],
        ['', '', '', '', '', ''],
      ],
    };
    const statsOut = evaluateTableFormulas(statsTable);
    expect(statsOut.cells[0][3]).toBe('10');
    expect(statsOut.cells[0][4]).toBe('30');
    expect(statsOut.cells[0][5]).toBe('3');
  });

  it('round-trips RFC 4180 CSV import and export cleanly', () => {
    const csv = 'Part,Desc,Qty\n"M8, Bolt","Steel ""8.8"" hex",12\nNut,Standard,24\n';
    const parsed = parseCsvToTableData(csv);
    expect(parsed.rows).toBe(3);
    expect(parsed.cols).toBe(3);
    expect(parsed.cells[1][0]).toBe('M8, Bolt');
    expect(parsed.cells[1][1]).toBe('Steel "8.8" hex');
    expect(parsed.cells[2][2]).toBe('24');

    const doc = createBlankDocument();
    const table: TableEntity = {
      ...(makeBaseProps(doc) as Omit<TableEntity, 'type'>),
      type: 'table',
      position: { x: 0, y: 0 },
      rows: parsed.rows,
      cols: parsed.cols,
      colWidths: [60, 100, 40],
      rowHeights: [20, 20, 20],
      cells: parsed.cells,
      textHeight: 10,
    };

    const exported = exportTableToCsv(table);
    const reparsed = parseCsvToTableData(exported);
    expect(reparsed).toEqual(parsed);
  });
});
