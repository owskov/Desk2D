import { bboxUnion, isBBoxValid } from '@geom/index';
import { type CadDocument, type CadEntity, type LayoutConfig, type CircleEntity } from './types';
import { createId, entityBBox, makeBaseProps } from './entityOps';
import { autoDimensionDocument } from './partDimensions';
import { drawingBaseName, paperSheetSizeMm } from './paperSheet';
import { mmPerUnit } from './v4SymbolLibrary';
import { sheetDetails, type SheetDetail } from './sheetDetails';

export const papers = ['A4','A3','A2','A1','A0'] as const;
export const denominators = [0.1,0.2,0.5,1,2,2.5,5,10,20,25,50,100,200,500,1000];
export const scaleLabel = (d:number) => d < 1 ? (1/d)+':1' : '1:'+d;
export interface SheetProfile {
  company: string;
  paper: 'auto' | typeof papers[number];
  orientation: 'auto' | 'portrait' | 'landscape';
  scale: number;
  holeTable: 'always' | 'never' | 'auto';
  strategy: 'auto' | 'baseline' | 'chain';
  precision: number;
  paperTextMm: number;
  material: string;
  tolerance: string;
}
export interface SheetOptions extends Partial<SheetProfile> {
  title?: string;
  revision?: string;
  drawingNumber?: string;
  layer?: string;
}
export const defaultSheet: SheetProfile = {
  company:'',paper:'auto',orientation:'auto',scale:0,holeTable:'auto',strategy:'auto',
  precision:2,paperTextMm:3.5,material:'',tolerance:'',
};

export function validateSheet(o:SheetOptions) {
  const p={...defaultSheet,...o};
  if (!['auto',...papers].includes(p.paper) || !['auto','portrait','landscape'].includes(p.orientation) ||
      !['auto','always','never'].includes(p.holeTable) || !['auto','baseline','chain'].includes(p.strategy))
    throw new Error('Choose a listed paper, orientation, hole table and dimension method.');
  if (p.scale!==0 && !denominators.includes(p.scale)) throw new Error('Select Auto or a listed scale denominator.');
  if (!Number.isInteger(p.precision) || p.precision<0 || p.precision>8) throw new Error('Precision must be 0 to 8.');
  if (![2.5,3.5,5].includes(p.paperTextMm)) throw new Error('Select 2.5, 3.5 or 5 mm text on paper.');
  for (const [k,v] of Object.entries({company:p.company,material:p.material,tolerance:p.tolerance,
    drawingNumber:p.drawingNumber??'',revision:p.revision??'',title:p.title??''})) {
    if (typeof v!=='string' || /[\r\n\0]/.test(v) || v.length>64) throw new Error(k+' must be one line of up to 64 characters.');
  }
  return p;
}

type Row = [string,string,string,string];
function detailRows(holes:CircleEntity[], details:SheetDetail[], origin:{x:number;y:number}, precision:number) {
  const fmt=(v:number)=>String(Number(v.toFixed(precision)));
  const rows: Row[]=[];
  for(const h of [...holes].sort((a,b)=>a.center.y-b.center.y || a.center.x-b.center.x || a.radius-b.radius)) {
    rows.push(['H'+(rows.length+1),fmt(h.center.x-origin.x),fmt(h.center.y-origin.y),'Ø'+fmt(2*h.radius)]);
  }
  for(const d of details) {
    const p=d.kind==='chamfer'?d.corner:d.center;
    const label=d.kind==='radius'?'Arc':d.kind==='slot'?'Slot':'Clip';
    const value=d.kind==='radius'?'R'+fmt(d.radius):d.kind==='chamfer'?fmt(d.dx)+' × '+fmt(d.dy):
      fmt(d.width)+' × '+fmt(d.length)+' / '+fmt(d.angle)+'°';
    rows.push([label,fmt(p.x-origin.x),fmt(p.y-origin.y),value]);
  }
  return rows;
}

// Paper entities are ordinary DXF lines and text. Keep the plot and drawing
// on the same millimetre grid, including when model coordinates use inches.
function sheetGraphics(doc:CadDocument,layout:LayoutConfig,options:SheetProfile,rows:Row[],circular:boolean,
  perColumn:number,colWidth:number,layer:string) {
  const {pw,ph}=paperSheetSizeMm(layout);
  const items:CadEntity[]=[];
  const base=()=>({...makeBaseProps(doc),layer,color:'#172331',linetype:'CONTINUOUS' as const,lineweight:0.25,transparency:0});
  function line(x:number,y:number,u:number,v:number) {
    items.push({...base(),type:'line',p1:{x,y},p2:{x:u,y:v}});
  }
  function text(x:number,y:number,value:string,w:number,height=2.5,bold=false) {
    const size=Math.min(height,w/(Math.max(1,value.length)*0.86));
    if(size<2.49) throw new Error('Text is too long for this sheet. Shorten “'+value+'” or choose a larger paper size.');
    items.push({...base(),type:'text',text:value,height:size,rotation:0,align:'left',position:{x,y},bold});
  }
  const right=pw-10,top=ph-10;
  line(10,10,right,10);line(right,10,right,top);line(right,top,10,top);line(10,top,10,10);
  const width=pw-20;
  const cell=(x:number,y:number,w:number,label:string,v:string)=>{
    if(x>10)line(x,y,x,y+14);
    text(x+2,y+9,label,w-4);
    text(x+2,y+2.5,v||'—',w-4,3.5,true);
  };
  line(10,24,right,24);line(10,38,right,38);
  cell(10,24,width*.46,'PART',layout.title);
  cell(10+width*.46,24,width*.32,'COMPANY',options.company);
  cell(10+width*.78,24,width*.22,'SCALE / UNIT',scaleLabel(layout.scale)+' / '+doc.settings.units);
  cell(10,10,width*.28,'DRAWING',layout.drawingNumber);
  cell(10+width*.28,10,width*.12,'REV',layout.revision);
  cell(10+width*.40,10,width*.30,'MATERIAL',options.material);
  cell(10+width*.70,10,width*.30,'TOLERANCE',options.tolerance);
  for(let offset=0;offset<rows.length;offset+=perColumn){
    const x=right-(Math.ceil(rows.length/perColumn)-offset/perColumn)*colWidth;
    const group=rows.slice(offset,offset+perColumn);
    const bottom=top-16-7*group.length;
    line(x,bottom,x,top);
    line(x,top-9,x+colWidth,top-9);
    text(x+2,top-6,'XY / '+(circular?'centre':'lower left')+' / '+doc.settings.units,colWidth-4,3,true);
    const widths=[14,(colWidth-14)*.23,(colWidth-14)*.23,(colWidth-14)*.54];
    const headings: Row=['Ref','X','Y','Size'];
    [headings,...group].forEach((row,i)=>{
      const y=top-16-i*7;
      line(x,y,x+colWidth,y);
      let left=x;
      row.forEach((value,j)=>{
        if(i===0 && j>0) line(left,bottom,left,top-9);
        text(left+1.5,y+2,value,widths[j]-3,2.5,i===0);
        left+=widths[j];
      });
    });
  }
  return items;
}

export const workingSheetId = 'desk2d-working-';
export function createWorkingDrawing(doc:CadDocument, input: SheetOptions={}, selection?:ReadonlySet<string>) {
  const o=validateSheet(input);
  if (doc.layouts.some(l=>l.id.startsWith(workingSheetId)))
    throw new Error('Working drawing already exists. Open its layout, or undo creation to change the settings.');
  const units=mmPerUnit(doc.settings.units);
  const title=o.title?.trim() || drawingBaseName(doc.name.split(/[\\/]/).pop() || '');
  const plans=new Map<number,ReturnType<typeof autoDimensionDocument>>();
  const planFor=(scale:number)=>{
    const prev=plans.get(scale);
    if(prev) return prev;
    const plan=autoDimensionDocument(doc,{interactive:true,selection:selection?.size?selection:undefined,
      strategy:o.strategy,layer:o.layer,precision:o.precision,sheetTable:o.holeTable,
      textHeight:o.paperTextMm*scale/units,centerMarks:true,symmetryAxes:true});
    if(!plan.partBounds || !plan.sheetFeatures) throw new Error(plan.notes.join(' ') || 'Open one closed part in Model.');
    if(plan.partialSelection) throw new Error('Include the complete part and all holes. Clear the selection to use the whole model.');
    plans.set(scale,plan);
    return plan;
  };
  const initial=planFor(o.scale||1);
  const b=initial.partBounds!;
  const span=Math.max(b.maxX-b.minX,b.maxY-b.minY)*units;
  if (Math.min(b.maxX-b.minX,b.maxY-b.minY)<=0) throw new Error('Select a complete two-dimensional part.');
  const f=initial.sheetFeatures!;
  const {details,limited}=sheetDetails(doc,f.geometry,b);
  const rows=detailRows(f.table?f.holes:[],details,f.origin,o.precision);
  const colWidth=Math.max(84,...rows.map(row=>Math.ceil(14+Math.max(
    (Math.max(row[1].length,row[2].length)*2.15+3)/.23,(row[3].length*2.15+3)/.54))));
  const scales=o.scale?[o.scale]:denominators.filter(s=>s>=1 || span/s<=175);
  const layer='SHEET';
  const existing=doc.layers.find(l=>l.name.toUpperCase()===layer);
  if(existing && (existing.locked || existing.frozen || !existing.visible || existing.printable===false))
    throw new Error('Unlock, show and enable printing for the SHEET layer.');
  let problem='The drawing and table do not fit. Choose Auto paper and scale or fewer table rows.';
  let fallback: {plan:ReturnType<typeof planFor>;layout:LayoutConfig;fill:number}|undefined;
  for(const paperSize of papers) {
    if(o.paper!=='auto' && paperSize!==o.paper) continue;
    const candidates=[];
    for(const orientation of ['landscape','portrait'] as const) {
      if(o.orientation!=='auto' && o.orientation!==orientation) continue;
      const {pw,ph}=paperSheetSizeMm({paperSize,orientation});
      const perColumn=Math.floor((ph-10-42-16)/7);
      const width=pw-32-Math.ceil(rows.length/perColumn)*colWidth,height=ph-60;
      if(width<60)continue;
      for(const scale of scales) {
        if(span/scale>Math.max(width,height) || (!o.scale && span/scale<Math.min(32,span*10)-1e-6)) continue;
        const plan=planFor(scale);
        let bounds=plan.fitBounds??b;
        for(const e of plan.doc.entities.slice(doc.entities.length)) {
          const box=entityBBox(e,plan.doc);
          if(isBBoxValid(box))bounds=bboxUnion(bounds,box);
        }
        const w=(bounds.maxX-bounds.minX)*units/scale,h=(bounds.maxY-bounds.minY)*units/scale;
        if(w+8>width || h+8>height)continue;
        const frame={x:16,y:44,width,height};
        const camera={...doc.camera,x:(bounds.minX+bounds.maxX)/2,y:(bounds.minY+bounds.maxY)/2};
        const layout: LayoutConfig={id:workingSheetId+createId(),name:'Working drawing',paperSize,orientation,scale,
          title,author:'',revision:o.revision??'',drawingNumber:o.drawingNumber??'',monochrome:true,showTitleBlock:false,
          viewports:[{...frame,camera,scale,locked:true,frozenLayers:[],id:createId('vp')}]};
        try {
          layout.paperEntities=sheetGraphics(doc,layout,o,rows,f.circular,perColumn,colWidth,existing?.name??layer);
        } catch(err) { problem=(err as Error).message; break; }
        candidates.push({plan,layout,fill:w*h/(width*height)});
        break;
      }
    }
    if(fallback) candidates.push(fallback);
    const best=candidates.sort((a,b)=>(a.plan.quality?.unresolved.length??0)-(b.plan.quality?.unresolved.length??0) ||
      a.layout.scale-b.layout.scale || b.fill-a.fill)[0];
    if(!best)continue;
    // Prefer a full-size A3 over a reduced A4. Do not automatically
    // move to a large-format plotter just to avoid a reduction.
    if (o.paper==='auto' && paperSize==='A4' && !o.scale && best.layout.scale>1) {
      fallback=best;
      continue;
    }
    const {plan,layout}=best;
    const warnings=[...plan.warnings];
    if(limited)warnings.push('Contour too complex for detail recognition. Check manually.');
    if(details.length) warnings.push('Check detail references. Arc and slot XY are centres, clip XY is the original corner. Slot sizes are width × overall length / angle. Clips show X × Y legs.');
    if(!o.material.trim() || !o.tolerance.trim())warnings.push('Material or tolerance not supplied. Verify before production.');
    if(!plan.overall && !f.circular)warnings.push('Verify the reference edges before using positions.');
    if(doc.entities.some(e=>e.type==='dimension'))warnings.push('Existing dimensions retained. Check their printed size and placement.');
    if(selection?.size)warnings.push('Check the viewport for nearby geometry outside the selection.');
    const next:CadDocument={...plan.doc,layouts:[layout,...doc.layouts],activeSpace:layout.id};
    if(!next.layers.some(l=>l.name.toUpperCase()===layer))next.layers=[...next.layers,{name:layer,visible:true,frozen:false,locked:false,printable:true,
      color:'#172331',linetype:'CONTINUOUS',lineweight:0.25}];
    return {doc:next,layout,report:{paperSize:layout.paperSize,orientation:layout.orientation,scale:scaleLabel(layout.scale),
      units:doc.settings.units,dimensions:plan.added,holes:f.holes.length,tableRows:f.table?f.holes.length:0,
      details,centerLines:plan.centerLinesAdded??0,quality:plan.quality,warnings,reviewRequired:true}};
  }
  throw new Error(problem);
}
