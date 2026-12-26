import type { BlockConnectionPin, BlockDefinition, CadEntity } from './types';
import type { ExpandedSymbolItem } from './v4SymbolLibrary';

// Original line drawings in local millimetres. Keep the insertion point at the pipe axis,
// the joint indicated by the leader, or the centre of a plan marker.
function drawing(name: string, color = 'BYBLOCK') {
  const entities: CadEntity[] = [];
  const base = () => ({
    id: name + '-' + entities.length, layer: '0', color, linetype: 'BYLAYER' as const,
    lineweight: -1, ltscale: 1, visible: true,
  });
  const path = (...xy: number[]) => {
    const vertices = [];
    for (let i = 0; i < xy.length; i += 2) vertices.push({ x: xy[i], y: xy[i + 1] });
    const closed = xy[0] === xy.at(-2) && xy[1] === xy.at(-1);
    if (closed) vertices.pop();
    entities.push({ ...base(), type: 'polyline', vertices, closed });
  };
  const circle = (x: number, y: number, radius: number) => {
    entities.push({ ...base(), type: 'circle', center: { x, y }, radius });
  };
  const block: BlockDefinition = { name, basePoint: { x: 0, y: 0 }, entities, units: 'mm' };
  return { path, circle, block };
}

export const weldNames = {
  'WELD-FILLET': 'Fillet Weld Symbol',
  'WELD-V': 'V butt weld',
  'WELD-I': 'Square butt weld',
  'WELD-Y': 'Single V weld with root face',
};
type WeldId = keyof typeof weldNames;

export function weldBlock(id: WeldId, both = false, around = false): BlockDefinition {
  const { path, circle, block } = drawing(id + (both ? '-BOTH' : '') + (around ? '-RING' : ''));
  path(0, 0, 4.5, 2, 2, 4.5, 0, 0);
  path(0, 0, 12, 12, 48, 12);
  if (around) circle(12, 12, 2);
  block.attDefs = [];
  // Single reference line (system B). The arrow side is below it.
  for (const sign of both ? [-1, 1] : [-1]) {
    const y = 12 + sign * 7;
    switch (id) {
      case 'WELD-FILLET': path(26, 12, 26, y, 33, 12); break;
      case 'WELD-V': path(25, y, 29, 12, 33, y); break;
      case 'WELD-I': path(27, y, 27, 12); path(31, y, 31, 12); break;
      case 'WELD-Y': path(29, 12, 29, 12 + sign * 3); path(25, y, 29, 12 + sign * 3, 33, y); break;
    }
    const suffix = sign < 0 ? '' : '_OTHER';
    const field = { height: 2.8, defaultValue: '', align: 'center' as const };
    const baseline = 12 + sign * 4 - 1.4;
    const fillet = id === 'WELD-FILLET';
    block.attDefs.push(
      { ...field, tag: (fillet ? 'A' : 'S') + suffix, prompt: fillet ? 'a' : 's', position: { x: 20, y: baseline } },
      { ...field, tag: 'LENGTH' + suffix, prompt: 'Length', position: { x: 41, y: baseline } },
    );
  }
  return block;
}

export function weldOptions(name?: string) {
  const id = (Object.keys(weldNames) as WeldId[]).find(key => name === key || name?.startsWith(key + '-'));
  if (!id || !name || !/^(?:-BOTH)?(?:-RING)?$/.test(name.slice(id.length))) return null;
  return { id, both: name.includes('-BOTH'), around: name.includes('-RING') };
}

type Draw = (pen: ReturnType<typeof drawing>) => void;
function pipe(key: string, name: string, draw: Draw, halfWidth = 14): ExpandedSymbolItem {
  const id = 'PIPE-' + key;
  const pen = drawing(id);
  draw(pen);
  const pin = (id: string, x: number, y: number, direction: BlockConnectionPin['direction']) =>
    ({ id, name: id.toUpperCase(), position: { x, y }, direction });
  pen.block.connectionPins = halfWidth
    ? [pin('in', -halfWidth, 0, 'left'), pin('out', halfWidth, 0, 'right')]
    : [pin('in', 0, -14, 'down')];
  return { id, category: 'Plumbing', name, tags: ['pipe', 'heating', 'p&id'], description: name, block: pen.block };
}

const valves: Draw = ({ path }) => {
  path(-14, 0, -10, 0); path(10, 0, 14, 0);
  path(-10, -6, -10, 6, 0, 0, -10, -6); path(10, -6, 10, 6, 0, 0, 10, -6);
};

function marker(id: string, name: string, draw: Draw): ExpandedSymbolItem {
  const fire = id.startsWith('FIRE-');
  const pen = drawing(id, fire ? '#dc3038' : id === 'EXIT-HERE' ? '#2372dd' : '#009663');
  if (id !== 'EXIT-HERE' && id !== 'EXIT-ARROW') pen.path(-10,-10, 10,-10, 10,10, -10,10, -10,-10);
  draw(pen);
  return { id, category: 'Annotation', name, tags: [fire ? 'fire' : 'escape', 'safety', 'plan'], description: name, block: pen.block };
}

function exit(direction: 'Left' | 'Right' | 'Ahead') {
  return marker('EXIT-' + direction.toUpperCase(), 'Emergency exit ' + direction.toLowerCase(), ({ path, circle }) => {
    const d = direction === 'Left' ? -1 : 1;
    path(-8*d,-8, -8*d,8, -1*d,8, -1*d,5);
    circle(-2*d, 3.5, 1.3);
    path(-2*d,2, -4*d,-2, -7*d,-5);
    path(-4*d,-2, -1*d,-3, 0,-7);
    path(-6*d,0, -4*d,2, -2*d,1, 0,-1);
    if (direction === 'Ahead') {
      path(5,-5, 5,6); path(2,2, 5,6, 8,2);
    } else {
      path(2*d,0, 8*d,0); path(5*d,3, 8*d,0, 5*d,-3);
    }
  });
}

export const tradeSymbols: ExpandedSymbolItem[] = [
  pipe('BOILER', 'Boiler', ({ path }) => {
    path(-14,-12, 14,-12, 14,12, -14,12, -14,-12);
    path(-6,-3, -4,3, -2,0, 1,9, 6,-2, 5,-6, 0,-9, -5,-7, -6,-3);
  }),
  pipe('HEAT-PUMP', 'Heat pump', ({ path, circle }) => {
    path(-14,-12, 14,-12, 14,12, -14,12, -14,-12);
    circle(-6,0,5);
    for (const s of [-1, 1]) { path(0,0, -6,0, -6+s*3,s*4); path(-6,0, -6-s*4,s*3); }
    path(3,-9, 9,-6, 3,-3, 9,0, 3,3, 9,6, 3,9);
  }),
  pipe('RADIATOR', 'Radiator', ({ path }) => {
    path(-18,0, -15,0); path(15,0, 18,0);
    path(-15,-8, 15,-8, 15,8, -15,8, -15,-8);
    for (let x = -10; x <= 10; x += 5) path(x,-8, x,8);
  }, 18),
  pipe('CHECK', 'Check valve', ({ path }) => {
    path(-14,0, -8,0); path(-8,-7, 7,0, -8,7, -8,-7); path(7,-8, 7,8); path(7,0, 14,0);
  }),
  pipe('BALL', 'Ball valve', pen => { valves(pen); pen.circle(0,0,4); pen.path(0,4, 0,10, 9,10); }),
  pipe('RELIEF', 'Safety valve', ({ path }) => {
    path(-14,0, -6,0, 0,6, 6,0, 14,0); path(-6,0, 6,0);
    path(0,6, -3,8, 3,10, -3,12, 0,14); path(-5,14, 5,14);
  }),
  pipe('VESSEL', 'Expansion vessel', ({ path, circle }) => {
    circle(0,2,11); path(0,-14, 0,-9); path(-11,2, -6,0, 0,-1, 6,0, 11,2);
  }, 0),
  pipe('GAUGE', 'Pressure gauge', ({ path, circle }) => {
    circle(0,2,11); path(0,-14, 0,-9); circle(0,2,1); path(0,2, 5,7);
    path(-7,9, -5,7); path(0,12, 0,9); path(7,9, 6,8);
  }, 0),
  pipe('TRV', 'Thermostatic valve', pen => {
    valves(pen); pen.path(0,0, 0,7); pen.path(-6,7, 6,7, 6,13, -6,13, -6,7);
    for (const x of [-3,0,3]) pen.path(x,7, x,13);
  }),
  pipe('FLOW', 'Flow arrow', ({ path }) => { path(-14,0, 14,0); path(6,-5, 14,0, 6,5); }),
  ...(['WELD-V', 'WELD-I', 'WELD-Y'] as const).map(id => ({
    id, category: 'Mechanical' as const, name: weldNames[id], tags: ['weld', 'welding', '2553'],
    description: weldNames[id], block: weldBlock(id),
  })),
  marker('FIRE-EXTINGUISHER', 'Fire extinguisher', ({ path }) => {
    path(-5,-8, 2,-8, 2,2, 0,4, -3,4, -5,2, -5,-8);
    path(-1,4, -1,6, 3,8); path(-4,7, 3,6, 6,3, 6,-3); path(5,-6, 6,-3, 7,-6, 5,-6);
    path(-5,0, 2,0); path(-5,-4, 2,-4);
  }),
  marker('FIRE-HOSE', 'Fire hose reel', ({ path, circle }) => {
    circle(-1,1,6); circle(-1,1,3); path(-1,-5, 4,-6, 7,-3, 7,5); path(6,7, 8,7, 7,5, 6,7);
  }),
  marker('FIRE-ALARM', 'Manual fire alarm', ({ path, circle }) => {
    circle(0,1,4); path(-8,1, -5,1, -7,3); path(8,1, 5,1, 7,3);
    path(-2,-8, -2,-5, -1,-4, -1,0, 1,0, 1,-4, 4,-5, 4,-8);
    path(0,6, 0,8); path(-4,5, -6,7); path(4,5, 6,7);
  }),
  exit('Left'), exit('Right'), exit('Ahead'),
  marker('EXIT-ASSEMBLY', 'Assembly point', ({ path, circle }) => {
    for (const x of [-1,1]) {
      circle(2*x,1,1.3); path(3.5*x,-3, 3.5*x,-1, 0.5*x,-1, 0.5*x,-3);
      for (const y of [-1,1]) {
        path(8*x,8*y, 4*x,4*y); path(4*x,7*y, 4*x,4*y, 7*x,4*y);
      }
    }
  }),
  marker('EXIT-AID', 'First aid', ({ path }) => {
    path(-2,7, 2,7, 2,2, 7,2, 7,-2, 2,-2, 2,-7, -2,-7, -2,-2, -7,-2, -7,2, -2,2, -2,7);
  }),
  marker('EXIT-HERE', 'You are here', ({ path, circle }) => {
    circle(0,2,7); circle(0,2,3); path(-6,-2, 0,-10, 6,-2);
  }),
  marker('EXIT-ARROW', 'Escape direction', ({ path }) => {
    path(-10,2, 1,2, 1,6, 10,0, 1,-6, 1,-2, -10,-2, -10,2);
  }),
];
