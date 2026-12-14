import React, { useEffect, useRef } from 'react';
import { startupUnits, type StartupPreferences } from '@core/startupPreferences';

interface Props {
  value: StartupPreferences;
  onChange: (p: StartupPreferences) => void;
}

export function StartupFields({value, onChange, compact}: Props & {compact?: boolean}) {
  const da = value.language === 'da';
  return <div className="startup-fields">
    <label>{da ? 'Ved opstart' : 'Start with'}
      <select value={value.drawing} onChange={e => onChange({...value, drawing:e.target.value === 'blank' ? 'blank' : 'sample'})}>
        <option value="sample">{da ? 'Eksempeltegning' : 'Sample drawing'}</option>
        <option value="blank">{da ? 'Tom tegning' : 'Blank drawing'}</option>
      </select>
    </label>
    <label>{da ? 'Tema' : 'Theme'}
      <select value={value.theme} onChange={e => onChange({...value, theme:e.target.value === 'light' ? 'light' : 'dark'})}>
        <option value="dark">{da ? 'Mørkt' : 'Dark'}</option><option value="light">{da ? 'Lyst' : 'Light'}</option>
      </select>
    </label>
    <label>{da ? 'Sprog' : 'Language'}
      <select value={value.language} onChange={e => onChange({...value, language:e.target.value === 'da' ? 'da' : 'en'})}>
        <option value="en">English</option><option value="da">Dansk</option>
      </select>
    </label>
    <label>{da ? 'Enhed i nye tegninger' : 'New drawing units'}
      <select value={value.units} onChange={e => onChange({...value, units:e.target.value as StartupPreferences['units']})}>
        {startupUnits.filter(u => !compact || u === 'mm' || u === 'in' || u === value.units).map(u => <option key={u} value={u}>{u === 'mm' ? 'mm · A3 / A4' : u === 'in' ? 'in · Letter / Arch D' : u}</option>)}
      </select>
    </label>
  </div>;
}

export function QuickSetup({value, onChange, onAccept, onDismiss}: Props & {onAccept: () => void; onDismiss: () => void}) {
  const box = useRef<HTMLDivElement>(null);
  const da = value.language === 'da';
  useEffect(() => {
    const outside = (e: Event) => !box.current?.contains(e.target as Node);
    const click = (e: PointerEvent) => { if (outside(e)) onDismiss(); };
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { if (!outside(e)) e.stopImmediatePropagation(); onDismiss(); }
      else if (outside(e) && e.key !== 'Tab') onDismiss();
    };
    window.addEventListener('pointerdown',click,true);
    window.addEventListener('keydown',key,true);
    return () => {
      window.removeEventListener('pointerdown',click,true);
      window.removeEventListener('keydown',key,true);
    };
  },[onDismiss]);
  return <div className="quick-setup" role="dialog" aria-labelledby="quick-title" ref={box} onKeyDown={e=>e.stopPropagation()}>
    <h3 id="quick-title">{da ? 'Kom godt i gang' : 'Quick setup'}</h3>
    <p>{da ? 'Du kan ændre dine valg i Indstillinger.' : 'You can change these defaults in Settings.'}</p>
    <StartupFields compact value={value} onChange={onChange}/>
    <div className="quick-actions">
      <button className="btn-secondary" onClick={onDismiss}>{da ? 'Spring over' : 'Skip'}</button>
      <button className="btn-primary" onClick={onAccept}>{da ? 'Start tegning' : 'Start drawing'}</button>
    </div>
  </div>;
}
