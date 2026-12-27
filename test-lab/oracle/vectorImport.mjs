import assert from 'node:assert/strict';

export const orchard = 'pub-pdf-pdf_1_7-orchard-house-sample';
export const webPlan = 'pub-svg-svg_1_1-ai-plan-web-tspan';
export const hasVectorOracle = (file) => file.id === orchard || file.id === webPlan;

const near = (a, b) => Math.abs(a - b) < 1e-5;
const at = (p, x, y) => near(p.x, x) && near(p.y, y);

// Cyclic order matters: a bow tie has the same corners as a rectangle.
function rectangle(points, [left, bottom, right, top]) {
  const corners = [[left, bottom], [right, bottom], [right, top], [left, top]];
  return points.length === 4 && points.every((p) => !p.bulge) &&
    corners.some((_, start) => [1, -1].some((dir) =>
      points.every((p, i) => at(p, ...corners[(start + dir * i + 4) % 4]))));
}

function checkWebPlan(entities) {
  // 1020 x 840 unitless viewport at 96 dpi. Reflect SVG y about the bottom edge.
  const mm = (px) => px * 25.4 / 96;
  const box = (x1, y1, x2, y2) => [mm(x1), mm(840 - y2), mm(x2), mm(840 - y1)];
  const outer = box(0, 20, 1000, 820);
  const inner = box(20, 40, 980, 800);
  const wall = box(600, 40, 610, 800);
  const fills = entities.filter((e) => e.type === 'hatch');
  const solid = (e) => e.layer === 'walls' && e.pattern === 'SOLID' && e.color === '#222222' && e.solidOpacity === 1;
  assert.equal(entities.length, 2 + 5 + 4, 'Two areas, five strokes and four labels');
  assert.ok(fills.some((e) => solid(e) && e.loops.length === 2 &&
    rectangle(e.loops[0], outer) && rectangle(e.loops[1], inner)), 'Even-odd wall with one hole');
  assert.ok(fills.some((e) => solid(e) && e.loops.length === 1 && rectangle(e.loops[0], wall)), 'Unstroked partition');
  for (const [layer, color, bounds] of [
    ['walls', '#000000', outer], ['walls', '#000000', inner],
    ['rooms', '#999999', box(20, 40, 600, 800)], ['rooms', '#999999', box(610, 40, 980, 800)],
  ]) {
    assert.ok(entities.some((e) => e.type === 'polyline' && e.layer === layer && e.color === color &&
      e.closed && rectangle(e.vertices, bounds)), `Missing ${layer} stroke at ${bounds}`);
  }
  const door = entities.find((e) => e.type === 'polyline' && e.layer === 'doors');
  assert.ok(door && !door.closed && door.color === '#0066cc' && door.vertices.length === 3, 'Open door path');
  const [a, b, c] = door.vertices;
  assert.ok(at(a, mm(200), mm(20)) && !a.bulge && at(b, mm(200), mm(110)) &&
    near(b.bulge, -Math.tan(Math.PI / 8)) && at(c, mm(290), mm(20)), '90 px door and clockwise quarter turn');
  for (const [text, x, y] of [
    ['Living room', 310, 420], ['43.7 m²', 310, 448], ['Bedroom', 795, 420], ['28.9 m²', 795, 448],
  ]) {
    assert.ok(entities.some((e) => e.type === 'text' && e.text === text && e.layer === 'labels' &&
      e.align === 'center' && at(e.position, mm(x), mm(840 - y)) &&
      near(e.height, mm(24) * 1467 / 2048)), `Arial label: ${text}`);
  }
}

// Source paint operations per page: B counts as both a stroke and a fill.
// Six white rectangles immediately behind dimension strings on C-501 are text backgrounds.
const sheets = [
  ['G-001', 'Cover', 13, 2, 40],
  ['C-101', 'Site plan', 43, 24, 37],
  ['C-501', 'Details & section', 81, 30 - 6, 65],
  ['A-101', 'Ground floor plan', 169, 46, 77],
  ['A-201', 'Roof plan & elevations', 54, 25, 39],
  ['A-601', 'Door & window schedule', 39, 13, 63],
];

function checkOrchard(entities) {
  // Five landscape A3 sheets (including /Rotate 90 on A-201), then portrait A4.
  const pages = sheets.map(() => []);
  for (const e of entities) {
    const p = e.position ?? e.p1 ?? e.center ?? e.vertices?.[0] ?? e.points?.[0] ?? e.loops?.[0]?.[0];
    const page = Math.floor(p.x / 462);
    assert.ok(pages[page] && p.x - page * 462 <= (page === 5 ? 210 : 420), 'Outside sheet');
    pages[page].push(e);
  }
  sheets.forEach(([code, title, strokes, fills, texts], i) => {
    const es = pages[i];
    const x = i * 462; // 420 mm plus the 10% page gap at 1:1
    const a4 = i === 5;
    const labels = es.filter((e) => e.type === 'text');
    const areas = es.filter((e) => e.type === 'hatch');
    assert.equal(labels.length, texts, `${code} texts`);
    assert.equal(areas.length, fills, `${code} fills`);
    assert.equal(es.length - texts - fills, strokes, `${code} strokes`);
    assert.ok(areas.every((e) => e.pattern === 'SOLID' && e.loops.length), `${code} solid fills`);
    assert.ok(es.some((e) => e.type === 'polyline' && e.closed &&
      rectangle(e.vertices, [x + 10, 10, x + (a4 ? 200 : 410), 287])), `${code} border`);
    const band = a4 ? [x + 15, 38, x + 195, 45] : [x + 305, 66, x + 400, 75];
    assert.ok(areas.some((e) => e.color === '#1b2129' && e.loops.length === 1 &&
      rectangle(e.loops[0], band)), `${code} unstroked title band`);
    for (const [label, dx, y] of [
      ['ORCHARD HOUSE', a4 ? 18 : 308, a4 ? 40 : 69],
      [title, a4 ? 18 : 308, a4 ? 25.5 : 54],
      [code, a4 ? 98 : 308, a4 ? 25.5 : 35.5],
    ]) {
      assert.ok(labels.some((e) => e.text === label && at(e.position, x + dx, y)), `${code} label: ${label}`);
    }
  });
}

export function checkVectorImport(file, doc) {
  assert.ok(!doc.layouts?.some((l) => l.paperEntities?.length), 'Unexpected paper geometry');
  if (file.id === orchard) checkOrchard(doc.entities);
  else if (file.id === webPlan) checkWebPlan(doc.entities);
  else throw new Error('No vector oracle for ' + file.id);
}
