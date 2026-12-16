import React, { useState } from 'react';
import { blankProfile, profileError, standards, type DraftProfile } from '../libs/agent/agentPreferences';
import { useUiI18n } from './UiLanguageContext';

export function AgentProfileEditor({ initial, existing, t, done }: {
  initial?: DraftProfile; existing: DraftProfile[]; t: (da: string, en: string) => string;
  done: (value: DraftProfile | null | undefined, copy?: boolean) => void;
}) {
  const { tr } = useUiI18n();
  const [p, change] = useState(initial ?? blankProfile);
  const [confirm, remove] = useState(false);
  const [copy, duplicate] = useState(false);
  const [discard, askDiscard] = useState(false);
  const nameInput = React.useRef<HTMLInputElement>(null);
  const keepEditing = () => {
    askDiscard(false);
    requestAnimationFrame(() => nameInput.current?.focus());
  };
  const cancel = () => {
    if (copy || JSON.stringify(p) !== JSON.stringify(initial ?? blankProfile())) askDiscard(true);
    else done(undefined);
  };
  const update = (patch: Partial<DraftProfile>) => change({ ...p, ...patch });
  const errors = {
    '': '', name: t('Giv profilen et navn.', 'Name the profile.'),
    height: t('Angiv en positiv højde op til 10000.', 'Choose a positive height up to 10000.'),
    dimensions: t('Vælg mindst én måltype.', 'Select at least one dimension type.'),
    layer: t('Ugyldigt lagnavn.', 'Invalid layer name.'),
  };
  const duplicateName = existing.some(other => (copy || other !== initial) && other.name.toLowerCase() === p.name.trim().toLowerCase());
  const error = duplicateName ? t('Navnet er i brug.', 'Name already used.') : errors[profileError(p)];
  return <section className="agent-editor" data-testid="local-profile-editor"
    onKeyDown={e => { if (e.key === 'Escape') { e.stopPropagation(); if (discard) keepEditing(); else cancel(); } }}>
    <div className="local-row"><strong>{t('Tegneprofil','Drafting profile')}</strong>
      <button onClick={cancel}>{t('Annullér','Cancel')}</button></div>
    {discard && <div className="agent-notice" role="alert">
      {t('Kassér ændringer i profilen?', 'Discard profile changes?')}
      <div>
        <button autoFocus onClick={keepEditing}>{t('Fortsæt redigering','Keep editing')}</button>
        <button onClick={() => done(undefined)}>{t('Kassér','Discard')}</button>
      </div>
    </div>}
    <div className="agent-profile-fields" inert={discard}>
      <label>{t('Navn','Name')}<input data-testid="local-profile-name" ref={nameInput} autoFocus maxLength={64} value={p.name} onChange={e => update({ name: e.target.value })}/></label>
      <fieldset><legend>{t('Normer og standarder','Drafting standards')}</legend>
        {standards.map(s => <label key={s}><input type="checkbox" checked={p.standards.includes(s)}
          onChange={e => update({ standards: e.target.checked ? [...p.standards, s] : p.standards.filter(v => v !== s) })}/> {s}</label>)}
        <label>{t('Andre normer, udgave og toleranceklasse','Other standards, edition and tolerance class')}
          <textarea rows={2} maxLength={600} value={p.references} onChange={e => update({ references: e.target.value })}/></label>
        <small>{t('Normerne vejleder agenten. Vedhæft den relevante tekst for at kontrollere konkrete krav.','Standards guide the agent. Attach the relevant text to check specific requirements.')}</small>
      </fieldset>
      <fieldset><legend>{t('Automatisk målsætning','Automatic dimensioning')}</legend>
        <label>{t('Målmetode for huller','Hole positioning')}<select value={p.strategy ?? 'auto'}
          onChange={e => update({ strategy: e.target.value as DraftProfile['strategy'] })}>
          <option value="auto">{t('Automatisk','Automatic')}</option>
          <option value="baseline">{t('Fra venstre og nederste kant','Baseline from left and bottom')}</option>
          <option value="chain">{t('Kædemål','Chain dimensions')}</option>
        </select></label>
        {(['overall','holes','holePositions','centerMarks','symmetryAxes'] as const).map((field,i) => <label key={field}><input type="checkbox" checked={p[field] !== false}
          onChange={e => update({ [field]:e.target.checked })}/> {[t('Hovedmål','Overall size'), t('Huldiametre','Hole diameters'), t('Hulplaceringer','Hole positions'),
            t('Centerkryds ved hulmål','Centre marks for hole dimensions'), t('Bekræftede symmetriakser','Verified symmetry axes')][i]}</label>)}
        <label>{t('Mållag','Dimension layer')}<input data-testid="local-profile-layer" placeholder="DIMENSIONS" maxLength={80} value={p.layer} onChange={e => update({ layer: e.target.value })}/></label>
        <label>{t('Teksthøjde i tegningsenheder','Text height in drawing units')}<input inputMode="decimal" maxLength={16} placeholder={tr("Auto")} value={p.textHeight}
          onChange={e => update({ textHeight: e.target.value.replace(',', '.') })}/></label>
        <label>{t('Decimaler i målstilen','Dimension style decimals')}<select value={p.precision} onChange={e => update({ precision: e.target.value })}>
          <option value="">{t('Behold','Keep existing')}</option>{Array.from({ length: 9 }, (_, i) => <option key={i}>{i}</option>)}</select></label>
        <small>{t('Højde og decimaler gælder nye mål. Eksisterende mål beholder deres stil.','Height and decimals apply to new dimensions. Existing dimensions keep their style.')}</small>
      </fieldset>
      <label>{t('Foretrukne enheder','Preferred units')}<select value={p.units} onChange={e => update({ units: e.target.value as DraftProfile['units'] })}>
        <option value="drawing">{t('Følg tegningen','Follow drawing')}</option>{['mm','cm','m','in','ft'].map(u => <option key={u}>{u}</option>)}</select></label>
      <label>{t('Egne tegneregler','Custom drafting instructions')}<textarea rows={3} value={p.instructions} maxLength={2000}
        placeholder={t('Fx mål fra venstre kant. Spørg ved ukendte tolerancer.', 'E.g. dimension from the left edge. Ask about missing tolerances.')}
        onChange={e => update({ instructions: e.target.value })}/></label>
      <small>{t('Gemmes lokalt. Den aktive profil deles med agenten i chat og via Desk2D MCP. Undlad fortrolige oplysninger.', 'Saved locally. The active profile is shared in chat and through Desk2D MCP. Omit confidential details.')}</small>
    </div>
    <div inert={discard}>
      {error && <div role="status">{error}</div>}
      <div className="local-row">
        <button data-testid="local-profile-save" className="local-primary" disabled={!!error}
          onClick={() => done({ ...p, name: p.name.trim(), layer: p.layer.trim() }, copy)}>{t('Gem og brug','Save & use')}</button>
        {initial && !copy && <>
          <button disabled={existing.length >= 40} onClick={() => { duplicate(true); update({ name: '' }); }}>{t('Kopiér','Duplicate')}</button>
          <button onClick={() => confirm ? done(null) : remove(true)}>{confirm ? t('Bekræft slet','Confirm delete') : t('Slet','Delete')}</button>
        </>}
      </div>
    </div>
  </section>;
}
