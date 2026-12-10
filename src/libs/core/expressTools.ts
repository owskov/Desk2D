import { matBlockTransform, pointInPolygon, type Point2D } from '@geom/index';
import { createId, explodeEntity, transformEntityByMatrix } from './entityOps';
import { auditAndRecoverDocument } from './analysisOps';
import type { ArcTextEntity, CadDocument, CadEntity, InsertEntity, MTextEntity, PolylineEntity, TextEntity, XrefEntity } from './types';

// Single-line font: each digit pair is a point on a 6 by 6 grid, slash separates strokes.
const font: Record<string,string> = {
 A:'06 30 66/15 55',B:'06 00 40 51 52 43 03/43 54 55 46 06',C:'60 10 01 05 16 66',D:'06 00 40 61 65 46 06',E:'60 00 06 66/03 43',F:'06 00 60/03 43',G:'60 10 01 05 16 66 63 43',H:'00 06/60 66/03 63',I:'00 60/30 36/06 66',J:'60 66 16 05',K:'00 06/60 03 66',L:'00 06 66',M:'06 00 33 60 66',N:'06 00 66 60',O:'10 50 61 65 56 16 05 01 10',P:'06 00 50 61 62 53 03',Q:'10 50 61 65 56 16 05 01 10/44 66',R:'06 00 50 61 62 53 03/33 66',S:'60 10 01 02 13 53 64 65 56 06',T:'00 60/30 36',U:'00 05 16 56 65 60',V:'00 36 60',W:'00 16 33 56 60',X:'00 66/60 06',Y:'00 33 60/33 36',Z:'00 60 06 66',
 '0':'10 50 61 65 56 16 05 01 10/05 61','1':'20 30 36/16 56','2':'00 50 61 62 06 66','3':'00 50 61 52 33/52 63 65 56 06','4':'50 03 63/50 56','5':'60 00 03 53 64 65 56 06','6':'60 10 01 05 16 56 65 64 53 03','7':'00 60 26','8':'10 50 61 52 13 01 10/13 04 05 16 56 65 64 53 13','9':'63 13 02 01 10 50 61 65 56 06',
 '+':'13 53/30 36','-':'13 53','*':'00 66/60 06/03 63','/':'06 60','.':'35 36','=':'12 52/14 54',',':'35 26',':':'31 32/35 36',';':'31 32/35 26','(':'40 21 25 46',')':'20 41 45 26','[':'40 20 26 46',']':'20 40 46 26','<':'50 13 56','>':'10 53 16','Ø':'10 50 61 65 56 16 05 01 10/06 60','°':'20 40 41 21 20','±':'12 52/30 34/06 66','%':'00 66/10 20 21 11 10/45 55 56 46 45','_':'06 66','!':'30 34/36 36','?':'00 50 61 62 33 34/36 36','&':'66 11 10 20 31 35 26 16 05 04 60','#':'20 16/50 46/02 62/04 64',
 // Nordic / German / French letters for engraving Danish text (TXTEXP).
 'Æ':'06 30 60/30 36 66/33 53/14 34','Å':'06 32 66/15 55/20 40 41 21 20','Ä':'06 32 66/15 55/10 11/50 51','Ö':'12 52 63 65 56 16 05 03 12/10 11/50 51','Ü':'02 05 16 56 65 62/10 11/50 51','É':'62 02 06 66/04 44/30 41',"'":'30 32','"':'20 22/40 42','@':'53 33 34 54 51 10 01 05 16 56',
 '×':'12 54/52 14','²':'10 40 51 13 53','³':'10 50 31 52 43 13','µ':'03 06/04 15 35 44 43/44 45 55',
};

function strokeGlyph(ch: string): string | undefined {
  if (ch === 'μ') return font['µ'];
  if (ch === '⌀') return font['Ø'];
  return font[ch] ?? font[ch.toUpperCase()];
}

/** Characters for which the engraving font has no single-stroke glyph. */
export function missingStrokeGlyphs(text: string): string[] {
  return [...new Set([...text.normalize('NFC')].filter((ch) => !/\s/u.test(ch) && !strokeGlyph(ch)))];
}

export function explodeTextToPolylines(entity: TextEntity | MTextEntity): PolylineEntity[] {
  const text = entity.text.normalize('NFC');
  if (missingStrokeGlyphs(text).length > 0) return [];
  const out: PolylineEntity[] = [];
  const { height, position, rotation } = entity;
  const advance = height * 0.8;
  const spacing = entity.type === 'mtext' ? entity.lineSpacing : 1.2;
  const align = entity.type === 'text' ? entity.align : undefined;
  const cs = Math.cos(rotation);
  const sn = Math.sin(rotation);
  text.split(/\r?\n/).forEach((line, row) => {
    const chars = [...line];
    const shift = align === 'center' ? -chars.length * advance / 2 : align === 'right' ? -chars.length * advance : 0;
    chars.forEach((ch, index) => {
      const glyph = strokeGlyph(ch);
      if (!glyph) return;
      for (const stroke of glyph.split('/')) {
        const vertices = stroke.split(' ').map((pair) => {
          const x = shift + index * advance + Number(pair[0]) * height / 10;
          const y = -row * height * spacing + (6 - Number(pair[1])) * height / 6;
          return { x: position.x + x * cs - y * sn, y: position.y + x * sn + y * cs };
        });
        out.push({
          id: createId(), type: 'polyline', layer: entity.layer, color: entity.color, linetype: entity.linetype,
          lineweight: entity.lineweight, ltscale: entity.ltscale, vertices, closed: false,
        });
      }
    });
  });
  return out;
}
export function burstBlockInsert(insert: InsertEntity, doc: CadDocument): CadEntity[] { const block=doc.blocks[insert.blockName]; if(!block) return []; return explodeEntity(insert,doc) ?? []; }
export type TextCase = 'upper' | 'lower' | 'sentence' | 'title' | 'toggle';
export function changeTextCase(entities: readonly CadEntity[], mode: TextCase): CadEntity[] { const convert=(s:string)=>{ switch(mode) {case 'upper':return s.toUpperCase();case 'lower':return s.toLowerCase();case 'toggle':return [...s].map(c=>c===c.toUpperCase()?c.toLowerCase():c.toUpperCase()).join('');case 'title':return s.toLowerCase().replace(/(^|\s)(\p{L})/gu,(_,a:string,b:string)=>a+b.toUpperCase());case 'sentence':return s.toLowerCase().replace(/(^|[.!?]\s+)(\p{L})/gu,(_,a:string,b:string)=>a+b.toUpperCase());} }; return entities.map(e=>{ if(e.type==='text'||e.type==='mtext'||e.type==='leader'||e.type==='arctext') return {...e,text:convert(e.text)}; if(e.type==='table') return {...e,cells:e.cells.map(row=>row.map(convert))}; return e; }); }
export function createArcTextEntity(arc: Omit<ArcTextEntity,'type'|'id'>): ArcTextEntity { return {...arc,id:createId(),type:'arctext'}; }
export interface ArcTextGlyphPlacement { char:string; position:Point2D; rotation:number }
export function computeArcTextGlyphPlacements(e: ArcTextEntity): ArcTextGlyphPlacement[] { const chars=[...e.text]; if(chars.length===0) return []; const concave=e.side==='concave', sweep=((e.endAngle-e.startAngle)%(2*Math.PI)+2*Math.PI)%(2*Math.PI), offset=e.offsetFromArc ?? 0, r=concave?e.radius-offset:e.radius+offset; return chars.map((char,i)=>{const along=sweep*(i+0.5)/chars.length, a=concave?e.startAngle+along:e.endAngle-along; return {char,position:{x:e.center.x+r*Math.cos(a),y:e.center.y+r*Math.sin(a)},rotation:concave?a+Math.PI/2:a-Math.PI/2};}); }
export function createSuperHatchPattern(doc: CadDocument, boundary: readonly Point2D[], blockName: string, spacingX: number, spacingY = spacingX): InsertEntity[] { if(boundary.length<3||!(spacingX>0)||!(spacingY>0)||!doc.blocks[blockName]) return []; const xs=boundary.map(p=>p.x), ys=boundary.map(p=>p.y), out:InsertEntity[]=[]; const minX=Math.min(...xs), maxX=Math.max(...xs), minY=Math.min(...ys), maxY=Math.max(...ys); for(let y=minY+spacingY/2;y<maxY;y+=spacingY) for(let x=minX+spacingX/2;x<maxX;x+=spacingX) if(pointInPolygon({x,y},boundary)) out.push({id:createId(),type:'insert',layer:doc.currentLayer,color:'BYLAYER',linetype:'BYLAYER',lineweight:-1,ltscale:1,blockName,position:{x,y},scaleX:1,scaleY:1,rotation:0}); return out; }
export function flattenDocument2DWithStats(doc: CadDocument): {
  doc: CadDocument;
  changedIds: string[];
  changedBlockDefs: number;
} {
  const clone = structuredClone(doc);
  const sanitize = (obj: unknown): boolean => {
    if (!obj || typeof obj !== 'object') return false;
    let mutated = false;
    if (Array.isArray(obj)) {
      for (const item of obj) {
        if (sanitize(item)) mutated = true;
      }
      return mutated;
    }
    const rec = obj as Record<string, unknown>;
    if ('z' in rec) {
      const zv = rec.z;
      delete rec.z;
      if (typeof zv === 'number' && Math.abs(zv) > 1e-9) mutated = true;
      else if (zv !== undefined && zv !== 0) mutated = true;
    }
    for (const [k, v] of Object.entries(rec)) {
      if (typeof v === 'number' && !Number.isFinite(v)) {
        rec[k] = 0;
        mutated = true;
      } else if (v && typeof v === 'object') {
        if (sanitize(v)) mutated = true;
      }
    }
    return mutated;
  };
  const changedIds: string[] = [];
  for (const e of clone.entities) {
    if (sanitize(e)) changedIds.push(e.id);
  }
  let changedBlockDefs = 0;
  for (const b of Object.values(clone.blocks ?? {})) {
    if (sanitize(b.entities)) changedBlockDefs++;
  }
  return {
    doc: changedIds.length > 0 || changedBlockDefs > 0 ? clone : doc,
    changedIds,
    changedBlockDefs,
  };
}

export function flattenDocument2D(doc: CadDocument): CadDocument {
  return flattenDocument2DWithStats(doc).doc;
}
export function copyNestedBlockEntity(parent: InsertEntity | XrefEntity, childId: string, doc: CadDocument): CadEntity | null { const block=parent.type==='insert'?doc.blocks[parent.blockName]:undefined, children=parent.type==='insert'?block?.entities:parent.entities, child=children?.find(e=>e.id===childId); if(!child) return null; const m=matBlockTransform(parent.position,parent.rotation,parent.scaleX,parent.scaleY,block?.basePoint ?? {x:0,y:0}); return {...transformEntityByMatrix(child,m),id:createId()}; }
