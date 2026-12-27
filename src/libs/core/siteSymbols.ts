import type { BlockDefinition, CadDocument, CadEntity, CadUnit, LayoutConfig } from './types';
import type { ExpandedSymbolItem } from './v4SymbolLibrary';
import { docUnitToMm } from './paperSheet';

// Plan objects use metres. Annotations use millimetres on paper.
function drawing(name: string, units: CadUnit = 'm') {
  const entities: CadEntity[] = [];
  const base = () => ({
    id: 'site_' + name + '_' + entities.length, layer: '0', color: 'BYBLOCK',
    linetype: 'BYLAYER' as const, lineweight: -1, ltscale: 1, visible: true,
  });
  const path = (closed: boolean, ...xy: number[]) => {
    const vertices = [];
    for (let i = 0; i < xy.length; i += 2) vertices.push({ x: xy[i], y: xy[i + 1] });
    entities.push({ ...base(), type: 'polyline', vertices, closed });
  };
  const circle = (x: number, y: number, radius: number) =>
    entities.push({ ...base(), type: 'circle', center: { x, y }, radius });
  const label = (x: number, y: number, text: string) =>
    entities.push({ ...base(), type: 'text', position: { x, y }, text, height: 3, rotation: 0, align: 'center' });
  const block: BlockDefinition = { name, units, basePoint: { x: 0, y: 0 }, entities };
  return { path, circle, label, block };
}

function north(compass: boolean) {
  const { path, circle, block } = drawing(compass ? 'NORTH-ARROW' : 'SITE-NORTH', 'mm');
  if (compass) {
    circle(0, 0, 8);
    path(false, -9, 0, 9, 0);
    path(false, 0, -9, 0, 10);
    path(true, -3.4, -4, 0, 10, 3.4, -4, 0, -1);
  } else {
    path(true, 0, 10, -4, -9, 0, -5, 4, -9);
    path(false, 0, 10, 0, -5);
    for (let i = 0; i < 10; i++) path(false, 0, 7 - i * 1.25, -(3 + i * 1.25) * 4 / 19, 7 - i * 1.25);
  }
  path(false, -1.6, 12, -1.6, 16, 1.6, 12, 1.6, 16);
  return block;
}

function tree(id: string, radius: number, evergreen = false) {
  const { block, circle, path } = drawing(id);
  const points: number[] = [];
  for (let i = 0; i < 64; i++) {
    const a = i * Math.PI / 32;
    const r = radius * (evergreen ? (i % 4 === 0 ? 1 : .53) : [1, .95, .82, .95][i % 4]);
    points.push(r * Math.cos(a), r * Math.sin(a));
    if (i % 8 === 0) path(false, 0, 0, .74 * r * Math.cos(a), .74 * r * Math.sin(a));
  }
  path(true, ...points);
  circle(0, 0, radius / 12);
  return block;
}

function vehicle(id: string, width: number, length: number, cab: number) {
  const { block, path } = drawing(id);
  const w = width / 2, h = length / 2, y = h - cab;
  path(true, -w, -h + .16, -w + .16, -h, w - .16, -h, w, -h + .16,
    w, h - .28, w - .22, h, .22 - w, h, -w, h - .28);
  path(true, .1 - w, h - .55, w - .1, h - .55, w - .27, y, .27 - w, y);
  if (id === 'SITE-CAR') {
    path(true, .27 - w, y, w - .27, y, w - .27, -h + 1.1, .27 - w, -h + 1.1);
    path(false, .27 - w, -h + 1.1, .13 - w, .58 - h, w - .13, .58 - h, w - .27, 1.1 - h);
    for (const x of [-w, w]) path(false, x, 0, x * .7, 0);
  } else {
    path(true, .1 - w, y - .6, w - .1, y - .6, w - .1, .15 - h, .1 - w, .15 - h);
    path(false, -w, y - .45, w, y - .45);
  }
  return block;
}

export function parkingRow(accessible: boolean, count: number) {
  const n = Math.min(100, Math.max(1, Math.floor(count) || 1));
  const id = accessible ? 'SITE-ACCESSIBLE' : 'SITE-PARKING';
  const { block, path, circle } = drawing(n === 1 ? id : id + '-' + n);
  const w = accessible ? 3.5 : 2.5;
  path(false, 0, 0, 0, 5, n * w, 5, n * w, 0);
  for (let i = 0; i < n; i++) {
    if (i) path(false, i * w, 0, i * w, 5);
    const x = (i + .5) * w;
    if (accessible) {
      circle(x - .2, 3.3, .17);
      circle(x - .25, 2.25, .6);
      path(false, x - .2, 3.05, x - .1, 2.42, x + .42, 2.42, x + .7, 1.9, x + .92, 1.98);
      path(false, x - .18, 2.82, x + .35, 2.82);
    } else {
      path(false, x - .4, 1.8, x - .4, 3.2, x + .23, 3.2, x + .43, 3, x + .43, 2.68, x + .23, 2.5, x - .4, 2.5);
    }
  }
  return block;
}

function bike() {
  const { block, path } = drawing('SITE-BIKE');
  path(false, 0, -.95, 0, .95);
  for (const y of [-.95, .27]) path(true, -.035, y, .035, y, .035, y + .68, -.035, y + .68);
  path(false, -.32, .26, -.27, .38, .27, .38, .32, .26);
  path(true, -.1, -.28, .1, -.28, 0, -.02);
  path(false, -.18, -.08, .18, .08);
  return block;
}

function hedge() {
  const { block, path } = drawing('SITE-HEDGE');
  path(true, 0, 0, 3, 0, 3, .8, 0, .8);
  for (let i = 0; i < 10; i++) path(false, .3 * i, .12, .3 * i + .15, .68, .3 * i + .3, .12);
  return block;
}

function accessArrow() {
  const { block, path } = drawing('SITE-ACCESS');
  path(true, -.14, 0, .14, 0, .14, 2, .6, 2, 0, 3, -.6, 2, -.14, 2);
  return block;
}

export function barDimensions(unit: CadUnit, denominator: number) {
  const imperial = unit === 'in' || unit === 'ft';
  const labelUnit = imperial ? 'ft' : 'm';
  const mm = docUnitToMm(labelUnit);
  // Two equal intervals. Aim for 50 mm on paper and keep the labels short.
  const target = 25 * denominator / mm;
  const decade = 10 ** Math.floor(Math.log10(target));
  const step = [1, 2, 2.5, 5, 10].map(n => n * decade)
    .reduce((a, b) => Math.abs(Math.log(a / target)) <= Math.abs(Math.log(b / target)) ? a : b);
  const half = step * mm / denominator;
  const labels = ['0', String(Number(step.toPrecision(8))), Number((2 * step).toPrecision(8)) + ' ' + labelUnit];
  return { half, labels, labelUnit };
}

export function scaleBar(unit: CadUnit, denominator: number, target = 'MODEL') {
  const { half, labels, labelUnit } = barDimensions(unit, denominator || 1);
  const { block, path, label } = drawing(`D2D-SCALE-${target}-${labelUnit}-${denominator}`, 'mm');
  if (!denominator) {
    // Removed viewport or Fit: never print a plausible but false distance.
    path(true, 0, 0, 5, 9, 10, 0);
    label(5, 2, '!');
    label(19, 2, '1 : ?');
    return block;
  }
  path(true, 0, 0, 2 * half, 0, 2 * half, 2, 0, 2);
  for (let i = 0; i <= 2; i++) {
    path(false, i * half, 0, i * half, 3);
    label(i * half, 4.2, labels[i]);
  }
  for (let i = 1; i < 9; i++) path(false, 0, i / 4.5, half, i / 4.5);
  return block;
}

function site(block: BlockDefinition, name: string, ...tags: string[]): ExpandedSymbolItem {
  return { id: block.name, name, category: 'Site', block, tags, description: name, nativeUnit: block.units };
}

export const compass = site(north(true), 'Compass North Arrow', 'north');
export const siteSymbols = [
  site(north(false), 'North pointer', 'north'),
  { ...site(scaleBar('m', 200), 'Scale bar', 'scalebar'), id: 'SITE-BAR' },
  site(tree('SITE-TREE', 2.5), 'Deciduous tree', 'tree'),
  site(tree('SITE-PINE', 1.5, true), 'Conifer', 'tree'),
  site(tree('SITE-SHRUB', .6), 'Shrub'),
  site(hedge(), 'Hedge'),
  site(vehicle('SITE-CAR', 1.8, 4.5, 1.35), 'Passenger car', 'car'),
  site(vehicle('SITE-VAN', 2, 5.4, 1.25), 'Van', 'car'),
  site(vehicle('SITE-TRUCK', 2.5, 10, 1.5), 'Truck', 'car'),
  site(parkingRow(false, 1), 'Parking space', 'parking'),
  site(parkingRow(true, 1), 'Accessible parking', 'parking'),
  site(bike(), 'Bicycle'),
  site(accessArrow(), 'Access arrow'),
];

export function siteSheet(doc: CadDocument) {
  return doc.activeSpace === 'model'
    ? doc.layouts.find(l => l.viewports?.length || l.scale > 0) ?? doc.layouts[0]
    : doc.layouts.find(l => l.id === doc.activeSpace);
}

export function siteScale(doc: CadDocument, index = 0) {
  const sheet = siteSheet(doc);
  const n = sheet?.viewports?.[index]?.scale ?? sheet?.scale;
  return n && n > 0 ? n : doc.activeSpace === 'model' ? 200 : 0;
}

export function siteAnnotation(doc: CadDocument, id: string, index = 0, denominator = siteScale(doc, index)) {
  const model = doc.activeSpace === 'model';
  const target = model ? 'MODEL' : viewportKey(siteSheet(doc)?.viewports?.[index]?.id);
  const block = id === 'SITE-BAR' ? scaleBar(doc.settings.units, denominator, target) : north(id === 'NORTH-ARROW');
  return { block, scale: model ? denominator / docUnitToMm(doc.settings.units) : 1 };
}


// The block name travels with native INSERTs. Keep the viewport identity through
// reorder, copy and file exchange, without relying on drawing entity handles.
function viewportKey(id?: string) {
  if (!id) return 'SHEET';
  return 'V' + Array.from(id, ch => ch.codePointAt(0)!.toString(36)).join('_');
}

export function availableSiteBlock(blocks: CadDocument['blocks'], block: BlockDefinition) {
  let name = block.name;
  for (let i = 2; blocks[name]; i++) {
    if (JSON.stringify(blocks[name].entities) === JSON.stringify(block.entities)) return blocks[name];
    name = block.name + '_' + i;
  }
  return name === block.name ? block : { ...block, name };
}

/** Keep the picked direction exact in geometry, even when the palette is narrow. */
export function displayNorthAngle(name: string | undefined, angle: number) {
  return /^(NORTH-ARROW|SITE-NORTH)(?:_\d+)?$/.test(name ?? '') ? Number(angle.toFixed(1)) : angle;
}

export function siteBlockLabel(name: string, label = 'SCALEBAR') {
  const match = /^D2D-SCALE-(?:SHEET|MODEL|V[a-z0-9_]+)-(?:m|ft)-([0-9.e+-]+)(?:_\d+)?$/.exec(name);
  return match ? label + ' 1:' + (Number(match[1]) || '?') : name;
}

export function updateSheetBars(before: CadDocument, doc: CadDocument): CadDocument {
  const unitChanged = before.settings.units !== doc.settings.units;
  if (!unitChanged && before.layouts === doc.layouts) return doc;
  let blocks = doc.blocks;
  let changed = false;
  const layouts = doc.layouts.map((sheet: LayoutConfig, index) => {
    if (!sheet.paperEntities?.length || (!unitChanged && before.layouts[index] === sheet)) return sheet;
    let dirty = false;
    const paperEntities = sheet.paperEntities.map(e => {
      if (e.type !== 'insert') return e;
      const link = /^D2D-SCALE-(SHEET|V[a-z0-9_]+)-(m|ft)-([0-9.e+-]+)(?:_\d+)?$/.exec(e.blockName);
      if (!link) return e;
      const [, target, units, old] = link;
      const vp = sheet.viewports?.find(v => viewportKey(v.id) === target);
      const n = target === 'SHEET' ? (sheet.viewports?.length ? 0 : sheet.scale) : vp?.scale ?? 0;
      if (n === Number(old) && units === (['in','ft'].includes(doc.settings.units) ? 'ft' : 'm')
          && e.scaleX === 1 && e.scaleY === 1) return e;
      const def = availableSiteBlock(blocks, scaleBar(doc.settings.units, n, target));
      if (!blocks[def.name]) blocks = { ...blocks, [def.name]: def };
      dirty = changed = true;
      return { ...e, blockName: def.name, scaleX: 1, scaleY: 1 };
    });
    return dirty ? { ...sheet, paperEntities } : sheet;
  });
  return changed ? { ...doc, layouts, blocks } : doc;
}
