import {defaultSheet, validateSheet, type SheetProfile} from './workingDrawing';
import type {AppLanguage} from './i18n';

const key='desk2d.sheetProfiles.v1';
const languageKey='desk2d.sheetLanguage.v1';

// A new sheet starts in the app language when the sheet has that language (Danish),
// otherwise in English. A language the user picked in the dialog wins on this device.
// Saved profiles keep their own language, and the engine default stays English.
export function initialSheetLanguage(app:AppLanguage):SheetProfile['language'] {
  try {
    const saved=localStorage.getItem(languageKey);
    if(saved==='da' || saved==='en') return saved;
  } catch { /* no storage: use the app language */ }
  return app==='da'?'da':'en';
}
export function rememberSheetLanguage(language:string) {
  if(language!=='da' && language!=='en') return;
  try { localStorage.setItem(languageKey,language); } catch { /* the choice still applies to this sheet */ }
}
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
