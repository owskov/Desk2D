import React, { useState } from 'react';
import { CadDocument, createId, SectionStyle } from '@core/index';
import { parsePatFile } from '@geom/index';
import { NumberInput } from './NumberInput';
import { useUiI18n } from './UiLanguageContext';

/**
 * Section styles (SECTIONSTYLE) inside Annotate › Styles & CTB, so all drawing styles live in one place
 * instead of the shared CNC/Block/Symbol studio (AGENTS.md §7.3/§7.4).
 */
export const SectionStylesPanel: React.FC<{
  doc: CadDocument;
  selectedCount: number;
  onCommitDoc: (patch: (d: CadDocument) => CadDocument, pushUndo?: boolean) => void;
  onLog: (lines: string[]) => void;
  onAssignToSelection: (style: SectionStyle) => void;
  onPickObjects?: () => void;
}> = ({ doc, selectedCount, onCommitDoc, onLog, onAssignToSelection, onPickObjects }) => {
  const { tr } = useUiI18n();
  const [name, setName] = useState(`Section ${(doc.sectionStyles?.length ?? 0) + 1}`);
  const [stroke, setStroke] = useState('#38bdf8');
  const [fill, setFill] = useState('#38bdf8');
  const [lw, setLw] = useState(0.35);
  const [patText, setPatText] = useState('');
  const [msg, setMsg] = useState('');
  const styles = doc.sectionStyles ?? [];

  return (
    <div className="section-style-fields" style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: 10 }}>
      <p className="prop-hint" style={{ margin: 0 }}>
        {tr("A section style gives closed areas (as in a cut view) a fill colour and outline. 1) Save a style. 2) Assign it to closed objects — select them first, or use “Select Objects on Canvas →”.")}
      </p>
      <div className="grid-2">
        <label>{tr("Style Name")}<input type="text" value={name} onChange={(e) => setName(e.target.value)} /></label>
        <label>{tr("Line Weight (mm)")}<NumberInput step={0.05} min={0} value={lw} onChange={(e) => setLw(Math.max(0, Number(e.target.value)))} /></label>
        <label>{tr("Outline Colour")}<input type="color" value={stroke} onChange={(e) => setStroke(e.target.value)} /></label>
        <label>{tr("Fill Colour")}<input type="color" value={fill} onChange={(e) => setFill(e.target.value)} /></label>
        <button
          type="button"
          className="btn-secondary span-2"
          data-commit=""
          onClick={() => {
            const st: SectionStyle = { id: createId('sec'), name: name.trim() || 'Section', strokeColor: stroke, lineweight: lw, fillColor: fill, fillOpacity: 0.3 };
            onCommitDoc((d) => ({ ...d, sectionStyles: [...(d.sectionStyles ?? []), st] }), true);
            onLog([`SECTIONSTYLE: Saved section style "${st.name}".`]);
            setMsg(`Saved "${st.name}". Now assign it below.`);
            setName(`Section ${styles.length + 2}`);
          }}
        >
          {tr("+ Save Section Style")}
        </button>
      </div>

      <div>
        <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 8, marginBottom: 6 }}>
          <strong style={{ fontSize: 12 }}>{tr("Assign to")} {selectedCount} {tr("selected object(s)")}</strong>
          {onPickObjects && (
            <button type="button" className="mini-btn accent" style={{ flex: '0 0 auto' }} onClick={() => {
                // Picking needs the Model tab (canvas clicks pan in a layout): explain instead of closing.
                if (doc.activeSpace !== 'model') {
                  setMsg('Switch to the Model tab to pick objects on the canvas.');
                  return;
                }
                onPickObjects();
              }}>
              {tr("Select Objects on Canvas →")}
            </button>
          )}
        </div>
        {styles.length === 0 ? (
          <p className="prop-hint" style={{ margin: 0 }}>{tr("No section styles yet — save one above.")}</p>
        ) : (
          styles.map((st) => (
            <div key={st.id} className="layer-card" style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
              <span>
                <span style={{ display: 'inline-block', width: 10, height: 10, borderRadius: 2, background: st.fillColor ?? st.strokeColor, border: `2px solid ${st.strokeColor}`, marginRight: 6 }} />
                <strong>{st.name}</strong> · {st.lineweight} mm
              </span>
              <button
                type="button"
                className="mini-btn accent"
                style={{ flex: '0 0 auto' }}
                disabled={selectedCount === 0}
                title={selectedCount === 0 ? 'Select closed objects first (or use “Select Objects on Canvas →”)' : `Assign to ${selectedCount} object(s) and close`}
                onClick={() => onAssignToSelection(st)}
              >
                {tr("Assign &amp; Close")}
              </button>
            </div>
          ))
        )}
      </div>

      <details>
        <summary style={{ cursor: 'pointer', fontSize: 12 }}>{tr("Import a custom .PAT hatch pattern")}</summary>
        <textarea rows={3} value={patText} onChange={(e) => setPatText(e.target.value)} style={{ width: '100%', fontFamily: 'monospace', marginTop: 6 }} />
        <button
          type="button"
          className="mini-btn"
          onClick={() => {
            const parsed = parsePatFile(patText);
            if (parsed.length === 0) {
              setMsg('No valid *PATTERN definitions found in the .PAT text.');
              return;
            }
            const room = Math.max(0, 256 - (doc.customHatchPatterns?.length ?? 0));
            const toAdd = parsed.slice(0, room);
            if (toAdd.length === 0) {
              setMsg('Custom .PAT pattern limit reached (max 256 per drawing).');
              return;
            }
            onCommitDoc((d) => ({ ...d, customHatchPatterns: [...(d.customHatchPatterns ?? []), ...toAdd].slice(0, 256) }), true);
            onLog([`SECTIONSTYLE: Imported ${toAdd.length} custom .PAT hatch pattern(s).`]);
            setMsg(`Imported ${toAdd.map((p) => p.name).join(', ')}.`);
          }}
        >
          {tr("Import .PAT Pattern(s)")}
        </button>
      </details>
      {msg && <div style={{ fontSize: 12, color: 'var(--accent)' }}>{msg}</div>}
    </div>
  );
};
