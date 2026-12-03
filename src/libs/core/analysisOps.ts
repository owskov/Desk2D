import { generateRevCloudVertices, intersectPrimitives, polygonArea, type Point2D } from '@geom/index';
import { createDefaultLayers, type CadDocument, type CadEntity, type EntityType, type TableEntity } from './types';
import { createId, detectEnclosedLoops, entityBBox, entityToPrimitives, getEntityMetrics } from './entityOps';
import { resolveDynamicInsertEntities } from './blockOps';
import { isEntityVisible } from './colors';

export interface DwgCompareResult { onlyInA: CadEntity[]; onlyInB: CadEntity[]; unchanged: CadEntity[]; revClouds: Point2D[][]; summary: string }
function equal(a: unknown, b: unknown, tol: number): boolean {
  if (typeof a === 'number' && typeof b === 'number') return Number.isFinite(a) && Number.isFinite(b) && Math.abs(a-b) <= tol;
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((v,i) => equal(v,b[i],tol));
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    const aa = a as Record<string, unknown>, bb = b as Record<string, unknown>;
    const keys = new Set([...Object.keys(aa), ...Object.keys(bb)]); keys.delete('id');
    return [...keys].every(k => equal(aa[k],bb[k],tol));
  }
  return a === b;
}
function compareSignature(ent: CadEntity, doc: CadDocument): unknown {
  const layer = doc.layers.find((l) => l.name === ent.layer);
  const resolvedColor = ent.color === 'BYLAYER' ? (layer?.color ?? '#e6edf3') : ent.color;
  if (ent.type === 'insert') {
    return {
      ...ent,
      __resolvedColor: resolvedColor,
      __resolvedChildren: resolveDynamicInsertEntities(ent, doc, { applyLayerVisibility: false }),
    };
  }
  return { ...ent, __resolvedColor: resolvedColor };
}
export function compareDrawings(docA: CadDocument, docB: CadDocument, tol = 1e-6): DwgCompareResult {
  const used = new Set<number>(), onlyInA: CadEntity[] = [], unchanged: CadEntity[] = [];
  const sigB = docB.entities.map((b) => compareSignature(b, docB));
  for (const a of docA.entities) {
    const sigA = compareSignature(a, docA);
    const i = sigB.findIndex((sb, j) => !used.has(j) && equal(sigA, sb, Math.max(0, tol)));
    if (i < 0) onlyInA.push(a);
    else { used.add(i); unchanged.push(a); }
  }
  const onlyInB = docB.entities.filter((_,i) => !used.has(i));
  const boxes = [...onlyInA.map(e => entityBBox(e,docA)), ...onlyInB.map(e => entityBBox(e,docB))].filter(b => [b.minX,b.maxX,b.minY,b.maxY].every(Number.isFinite)).map(b => ({...b}));
  // Merge touching or overlapping change extents, including transitive overlaps.
  for (let i=0; i<boxes.length; i++) for (let j=i+1; j<boxes.length;) { const a=boxes[i], b=boxes[j]; if (a.minX<=b.maxX+tol && a.maxX+tol>=b.minX && a.minY<=b.maxY+tol && a.maxY+tol>=b.minY) { a.minX=Math.min(a.minX,b.minX); a.minY=Math.min(a.minY,b.minY); a.maxX=Math.max(a.maxX,b.maxX); a.maxY=Math.max(a.maxY,b.maxY); boxes.splice(j,1); i=-1; break; } else j++; }
  const revClouds=boxes.map(b => { const pad=Math.max((b.maxX-b.minX+b.maxY-b.minY)*0.05,1); return generateRevCloudVertices([{x:b.minX-pad,y:b.minY-pad},{x:b.maxX+pad,y:b.minY-pad},{x:b.maxX+pad,y:b.maxY+pad},{x:b.minX-pad,y:b.maxY+pad}], Math.max(pad,1)); });
  return { onlyInA, onlyInB, unchanged, revClouds, summary: `${onlyInA.length} removed, ${onlyInB.length} added, ${unchanged.length} unchanged` };
}
export function importCompareEntities(targetDoc: CadDocument, entitiesToImport: readonly CadEntity[]): CadDocument { return {...targetDoc, entities:[...targetDoc.entities,...entitiesToImport.map(e=>({...structuredClone(e),id:createId()}))]}; }
export interface CountItem { key: string; kind: 'block' | 'entityType'; count: number; entityIds: string[]; warning?: string }
export function countDrawingObjects(doc: CadDocument): { items: CountItem[]; totalObjects: number; warnings: string[] } {
  const map = new Map<string,CountItem>(), warnings: string[] = [];
  const visibleEnts = doc.entities.filter((e) => isEntityVisible(e, doc));
  for (const e of visibleEnts) { const kind=e.type==='insert'?'block':'entityType', key=e.type==='insert'?e.blockName:e.type, mapKey=kind+':'+key; let item=map.get(mapKey); if (!item) { item={key,kind,count:0,entityIds:[]}; map.set(mapKey,item); } item.count++; item.entityIds.push(e.id);
    if (e.type==='insert') { const reasons:string[]=[]; if (!e.scaleX || !e.scaleY) reasons.push('zero-scale insert'); if (visibleEnts.some(o=>o!==e && o.type==='insert' && o.blockName===e.blockName && Math.hypot(o.position.x-e.position.x,o.position.y-e.position.y)<1e-6)) reasons.push('overlapping inserts'); if (reasons.length) { item.warning=reasons.join(', '); warnings.push(`${e.id}: ${item.warning}`); } }
  } return {items:[...map.values()],totalObjects:visibleEnts.length,warnings};
}
function table(doc: CadDocument, position: Point2D, cells: string[][]): TableEntity { const cols=cells[0]?.length ?? 0, h=doc.settings.textHeight || 1; return {id:createId(),type:'table',layer:doc.currentLayer,color:'BYLAYER',linetype:'BYLAYER',lineweight:-1,ltscale:1,position:{...position},rows:cells.length,cols,colWidths:Array(cols).fill(h*10),rowHeights:Array(cells.length).fill(h*2),cells,textHeight:h}; }
export function createCountTableEntity(doc: CadDocument, position: Point2D): TableEntity { return table(doc,position,[['Type','Name','Count'],...countDrawingObjects(doc).items.map(i=>[i.kind,i.key,String(i.count)])]); }
export interface DataExtractionRow { id:string; type:string; layer:string; color:string; length:number; area:number; blockName:string; text:string; x:number; y:number; attributes:string }
const columns: (keyof DataExtractionRow)[]=['id','type','layer','color','length','area','blockName','text','x','y','attributes'];
export function extractDrawingData(doc: CadDocument, filterTypes?: EntityType[]): DataExtractionRow[] { return doc.entities.filter(e=>!filterTypes || filterTypes.includes(e.type)).map(e=>{ const m=getEntityMetrics(e,doc), b=entityBBox(e,doc), p='position' in e ? e.position : 'center' in e ? e.center : 'p1' in e ? e.p1 : {x:b.minX,y:b.minY}; return {id:e.id,type:e.type,layer:e.layer,color:e.color,length:m.length ?? m.perimeter ?? 0,area:m.area ?? 0,blockName:e.type==='insert'?e.blockName:'',text:'text' in e?e.text:'',x:p.x,y:p.y,attributes:e.type==='insert'?JSON.stringify(e.attributes ?? {}):''}; }); }
export function dataExtractionToCsv(rows: readonly DataExtractionRow[]): string { const quote=(v:unknown)=>{const s=String(v); return /[",\r\n]/.test(s)?`"${s.replace(/"/g,'""')}"`:s;}; return [columns.join(','),...rows.map(r=>columns.map(k=>quote(r[k])).join(','))].join('\r\n'); }
export function dataExtractionToTable(rows: readonly DataExtractionRow[], doc: CadDocument, position: Point2D): TableEntity { return table(doc,position,[columns,...rows.map(r=>columns.map(k=>String(r[k])))]); }
export function auditAndRecoverDocument(doc: CadDocument, fixErrors = false): {doc:CadDocument; errorsFound:number; errorsFixed:number; issues:string[]} {
  const result=structuredClone(doc), issues:string[]=[], ids=new Set<string>(); let fixed=0;
  const issue=(s:string, repair:()=>void)=>{issues.push(s); if(fixErrors){repair(); fixed++;}};
  if (!result.layers.some(l=>l.name==='0')) issue('Missing default layer 0',()=>result.layers.push(createDefaultLayers()[0]));
  const kept:CadEntity[]=[];
  for (const e of result.entities) { if(ids.has(e.id)) issue(`Duplicate id ${e.id}`,()=>{e.id=createId();}); ids.add(e.id);
    if(!result.layers.some(l=>l.name===e.layer)) issue(`${e.id}: missing layer ${e.layer}`,()=>{e.layer='0';});
    const clean=(obj:unknown,path:string):void=>{ if(!obj || typeof obj!=='object') return; for(const [k,v] of Object.entries(obj)) { if(typeof v==='number'&&!Number.isFinite(v)) issue(`${e.id}: non-finite ${path}${k}`,()=>{(obj as Record<string,unknown>)[k]=0;}); else if(typeof v==='object') clean(v,`${path}${k}.`); } }; clean(e,'');
    if ((e.type==='circle'||e.type==='arc'||e.type==='arctext') && !(e.radius>0)) issue(`${e.id}: invalid radius`,()=>{e.radius=Math.max(Math.abs(e.radius),1e-6);});
    let remove=false; if(e.type==='insert'&&!result.blocks[e.blockName]) issue(`${e.id}: missing block ${e.blockName}`,()=>{remove=true;});
    if(e.type==='polyline'&&e.vertices.length<2 || e.type==='hatch'&&(!e.loops.length||e.loops.every(l=>l.length<3)) || e.type==='line'&&e.p1.x===e.p2.x&&e.p1.y===e.p2.y) issue(`${e.id}: empty or degenerate geometry`,()=>{remove=true;});
    if(!remove) kept.push(e);
  } if(fixErrors) result.entities=kept; return {doc:fixErrors?result:doc,errorsFound:issues.length,errorsFixed:fixed,issues};
}
export interface QuickMeasureResult { cursor:Point2D; left?:{point:Point2D;dist:number}; right?:{point:Point2D;dist:number}; up?:{point:Point2D;dist:number}; down?:{point:Point2D;dist:number}; nearestSegmentAngleDeg?:number; enclosedArea?:number }
export function computeQuickMeasure(cursor: Point2D, doc: CadDocument): QuickMeasureResult { const result:QuickMeasureResult={cursor:{...cursor}}; let nearest=Infinity; for(const e of doc.entities) { if(!isEntityVisible(e,doc)) continue; for(const prim of entityToPrimitives(e,doc)) for(const [key,dir] of [['left',{x:-1,y:0}],['right',{x:1,y:0}],['up',{x:0,y:1}],['down',{x:0,y:-1}]] as const) { for(const p of intersectPrimitives({kind:'ray',origin:cursor,dir},prim)) { const d=Math.hypot(p.x-cursor.x,p.y-cursor.y); if(!result[key]||d<result[key]!.dist) result[key]={point:p,dist:d}; if(prim.kind==='segment' && d<nearest) {nearest=d; result.nearestSegmentAngleDeg=Math.atan2(prim.p2.y-prim.p1.y,prim.p2.x-prim.p1.x)*180/Math.PI;} } } } const loops=detectEnclosedLoops(doc,cursor); if(loops?.length) result.enclosedArea=Math.max(0,polygonArea(loops[0])-loops.slice(1).reduce((n,l)=>n+polygonArea(l),0)); return result; }
