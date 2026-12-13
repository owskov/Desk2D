import type { CadDocument, CadEntity, LayoutConfig } from './types';
import { compareDrawings } from './analysisOps';
import { resolveDimStyle } from './entityOps';
import { mmPerUnit } from './v4SymbolLibrary';
import { isCenterGeometry } from './partCenters';

export const draftingStandards = ['DS/EN ISO 129-1','ISO 129-1','ISO 1101','ISO 5459','ISO 2768-1','ASME Y14.5'];
export const origins = ['auto','lower left','lower right','upper left','upper right','centre'] as const;
export type SheetOrigin = typeof origins[number];

export function checkStandards(names: unknown): string[] {
  if (!Array.isArray(names) || names.length > draftingStandards.length ||
      names.some(s=>!draftingStandards.includes(s))) throw new Error('Choose listed drawing standards.');
  return [...new Set<string>(names)];
}

// A local consistency check. It cannot determine design intent, datum suitability,
// a tolerance class or conformance to a published standard from geometry.
export function reviewDrawing(doc: CadDocument, standards: string[]=[], layout?: LayoutConfig) {
  const checks=checkStandards(standards);
  const warnings=new Set<string>();
  const frames: {symbol:string; datums:string[]; value:string}[]=[];
  let toleranced=0, dimensions=0, overrides=0, framesChecked=0;
  const inspect=(e:CadEntity, paper:boolean)=>{
    if (e.type==='dimension') {
      dimensions++;
      const s=resolveDimStyle(e,doc);
      if (s.linearFactor!=null && s.linearFactor!==1 || s.roundOff)
        warnings.add('Check dimension scale factors and rounding against the part.');
      if (e.textOverride?.trim() && !e.textOverride.includes('<>')) {
        overrides++;
        warnings.add('Manual dimension text can hide the measured value. Verify overrides.');
      }
      if (s.toleranceMode && s.toleranceMode!=='none') {
        toleranced++;
        const magnitudes=s.toleranceMode==='symmetrical' ? [s.toleranceUpper] : [s.toleranceUpper,s.toleranceLower];
        if (magnitudes.some(n=>n==null || !Number.isFinite(n))) warnings.add('Incomplete dimension tolerance. Check upper and lower values.');
        else if (magnitudes.some(n=>n && Number(Math.abs(n).toFixed(s.precision))===0))
          warnings.add('A tolerance needs more decimal places than the nominal dimension. Check precision on export.');
      }
      const scale=paper ? 1 : layout?.viewports?.[0]?.scale;
      if (scale && s.textHeight*(e.dimScale??s.scale??1)*(paper?1:mmPerUnit(doc.settings.units))/scale < 2.49)
        warnings.add('Dimension text below 2.5 mm on paper. Check print legibility.');
    }
    if (e.type!=='tolerance') return;
    framesChecked++;
    if (e.extraRows?.length || (e.rawRows?.length??0)>1) warnings.add('Review additional GD&T rows manually. Only the primary row was checked.');
    const refs=[e.datum1,e.datum2,e.datum3].map(d=>(d??'').trim().toUpperCase());
    const datums=refs.filter(Boolean);
    const value=e.toleranceValue.trim().replace(',','.');
    if (frames.length<40) frames.push({symbol:e.symbol,datums,value});
    if (!/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(value) || !Number.isFinite(Number(value)) || Number(value)<=0)
      warnings.add('Verify the GD&T tolerance value and any modifiers manually.');
    if (new Set(datums).size!==datums.length || refs.slice(0,datums.length).includes(''))
      warnings.add('Check repeated or skipped datum references in a GD&T frame.');
    if (['straightness','flatness','circularity','cylindricity'].includes(e.symbol) && datums.length)
      warnings.add('Check datum references on form controls.');
    if (['perpendicularity','parallelism','angularity','runout','totalRunout'].includes(e.symbol) && !datums.length)
      warnings.add('Review the missing datum reference for orientation or runout.');
  };
  doc.entities.forEach(e=>inspect(e,false));
  layout?.paperEntities?.forEach(e=>inspect(e,true));
  if (doc.entities.some(e=>e.type==='insert')) warnings.add('Inspect annotations inside blocks separately.');
  if (framesChecked) warnings.add('Confirm GD&T feature attachments and datum order against the design.');
  if (checks.some(n=>n.includes('129-1')) && !dimensions) warnings.add('No dimensions found. Check size and position coverage.');
  if (checks.includes('ISO 1101') && !framesChecked) warnings.add('No geometric tolerance frames found. Confirm whether any are needed.');
  if (checks.includes('ISO 5459')) warnings.add('Confirm the functional datum system. Table coordinates alone do not define datums.');
  if (checks.includes('ASME Y14.5') && checks.some(n=>n.includes('ISO')))
    warnings.add('Both ISO and ASME references selected. Confirm which conventions govern.');
  if (checks.length) warnings.add('Local checks only. Verify the selected standards and editions separately.');
  return {standards:checks,dimensions,overrides,toleranced,framesChecked,frames,warnings:[...warnings],reviewRequired:true};
}

// Compare model objects before adding the proposed sheet. Defer heavier comparisons
// to the dedicated Compare workflow rather than blocking a live sheet preview.
export function compareRevision(previous:CadDocument, current:CadDocument) {
  if (previous.settings.units!==current.settings.units) return {warning:'Different drawing units. Convert to the same units before comparing.'};
  if (previous.entities.length+current.entities.length>2500) return {warning:'Use Compare Drawings for larger revisions.'};
  const diff=compareDrawings(previous,current,1e-6,{detectMoves:true,dxfIdentity:'positions'});
  const describe=(e:CadEntity)=>({id:e.id,type:e.type,layer:e.layer});
  const sample=(items:CadEntity[])=>items.slice(0,12).map(describe);
  const added=diff.onlyInB.length, removed=diff.onlyInA.length, moved=diff.moved?.length??0;
  const annotation=(e:CadEntity,doc:CadDocument)=>['dimension','text','mtext','leader','tolerance','table'].includes(e.type) || isCenterGeometry(e,doc);
  const annotations={added:diff.onlyInB.filter(e=>annotation(e,current)).length,
    removed:diff.onlyInA.filter(e=>annotation(e,previous)).length};
  return {added,removed,moved,unchanged:diff.unchanged.length,annotations,
    examples:{added:sample(diff.onlyInB),removed:sample(diff.onlyInA),
      moved:diff.moved?.slice(0,12).map(p=>({...describe(p.to),dx:p.dx,dy:p.dy}))},
    summary:'Model objects vs previous: '+added+' added, '+removed+' removed, '+moved+' moved. '+
      (annotations.added+annotations.removed?'Includes '+annotations.added+' added and '+annotations.removed+' removed annotations or centre marks. ':'')+
      'Check sheet text and styles separately.',
    warning:diff.moveMatchingIncomplete?'Move matching incomplete. Check changes with Compare Drawings.':undefined};
}
