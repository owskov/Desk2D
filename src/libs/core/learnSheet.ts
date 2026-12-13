import type { CadDocument } from './types';
import { resolveDimStyle } from './entityOps';
import { mmPerUnit } from './v4SymbolLibrary';
import { papers, validateSheet, workingSheetId, type SheetProfile } from './workingDrawing';

// Each input drawing gets one vote. A heavily annotated example must not
// drown out the others. Never copy part data, tolerances, datums or free text.
function majority<T>(values:T[]):T|undefined {
  const counts=new Map<T,number>();
  for (const v of values) counts.set(v,(counts.get(v)??0)+1);
  for (const [v,count] of counts) if (count>values.length/2) return v;
}

export function learnSheet(examples:CadDocument[]) {
  if(!examples.length || examples.length>10) throw new Error('Choose one to ten example drawings.');
  const samples=examples.map(doc=>{
    const settings:Partial<SheetProfile>={};
    const layout=doc.layouts.find(l=>l.id===doc.activeSpace) ??
      doc.layouts.find(l=>l.id.startsWith(workingSheetId)) ??
      doc.layouts.find(l=>l.viewports?.length || l.paperEntities?.length);
    if(layout) {
      const paper=papers.find(p=>p===layout.paperSize);
      if(paper) settings.paper=paper;
      settings.orientation=layout.orientation;
      const paperEntities=layout.paperEntities??[];
      const text=paperEntities.filter(e=>e.type==='text');
      if(text.some(e=>e.text==='EMNE')) settings.language='da';
      else if(text.some(e=>e.text==='PART')) settings.language='en';
      if(text.some(e=>/^H\d+$/.test(e.text)) && text.some(e=>e.text.startsWith('XY / '))) settings.holeTable='always';
      const frame=paperEntities.find(e=>e.type==='line' && e.p1.x===10 && e.p1.y===10);
      if(frame && [0.25,0.35,0.5].includes(Number(frame.lineweight))) settings.borderMm=Number(frame.lineweight);
    }
    const dims=doc.entities.filter(e=>e.type==='dimension');
    const styles=dims.map(d=>resolveDimStyle(d,doc));
    const tick=majority(styles.map(s=>s.tickStyle));
    if(tick) settings.tick=tick;
    const precision=majority(styles.map(s=>s.precision));
    if(precision!==undefined && precision>=0 && precision<=8) settings.precision=precision;
    const layer=majority(dims.map(d=>d.layer));
    if(layer && layer!=='0') {
      try { validateSheet({layer}); settings.layer=layer; } catch { /* unsupported layer */ }
    }
    const scale=layout?.viewports?.length===1?layout.viewports[0].scale:layout?.scale;
    if(scale && scale>0) {
      const height=majority(styles.map((s,i)=>Math.round(s.textHeight*(dims[i].dimScale??s.scale??1)*mmPerUnit(doc.settings.units)/scale*100)/100));
      if(height && [2.5,3.5,5].includes(height)) settings.paperTextMm=height;
    }
    return settings;
  });
  const settings:Partial<SheetProfile>={};
  const mixed:string[]=[];
  for(const key of new Set(samples.flatMap(s=>Object.keys(s) as (keyof SheetProfile)[]))) {
    const votes=samples.map(s=>s[key]);
    const v=majority(votes);
    if(v!==undefined) Object.assign(settings,{[key]:v});
    if(new Set(votes).size>1) mixed.push(key);
  }
  validateSheet(settings);
  return {examples:examples.length,settings,mixed};
}
