import {defaultSheet, validateSheet, type SheetProfile} from './workingDrawing';

const key='desk2d.sheetProfiles.v1';
export type SavedSheet = {name:string; settings:SheetProfile};
export function readSheetProfiles(): SavedSheet[] {
  try {
    const raw:unknown=JSON.parse(localStorage.getItem(key)??'[]');
    if (!Array.isArray(raw)) return [];
    return raw.flatMap(item=>{
      if(!item || typeof item.name!=='string' || !item.settings) return [];
      try {
        const settings={...defaultSheet};
        for(const k of Object.keys(settings) as (keyof SheetProfile)[]) {
          if(Object.hasOwn(item.settings,k)) Object.assign(settings,{[k]:item.settings[k]});
        }
        validateSheet(settings);
        return [{name:item.name,settings}];
      } catch {return [];}
    });
  } catch {return [];}
}
export function storeSheetProfile(name:string, settings?:SheetProfile) {
  name=name.trim();
  if(!name || name.length>40) throw new Error('Use a profile name with 1 to 40 characters.');
  const saved=readSheetProfiles().filter(p=>p.name!==name);
  if(settings) {
    validateSheet(settings);
    saved.push({name,settings});
  }
  localStorage.setItem(key,JSON.stringify(saved));
  return saved;
}
