import React, { useEffect, useRef, useState } from 'react';
import { type AppLanguage, trBi } from '@core/i18n';

/** Normalise "#F00", "f00", "#ff0000" → "#ff0000"; returns null when not a hex colour. */
export function normalizeHexColor(raw: string): string | null {
  const t = raw.trim().replace(/^#/, '').toLowerCase();
  if (/^[0-9a-f]{6}$/.test(t)) return `#${t}`;
  if (/^[0-9a-f]{3}$/.test(t)) return `#${t[0]}${t[0]}${t[1]}${t[1]}${t[2]}${t[2]}`;
  return null;
}

/**
 * Colour swatch + editable hex text. The native colour picker alone shows no value and cannot be
 * typed into (or automated); the text field shows the exact hex and accepts typing/pasting.
 */
export const ColorHexInput: React.FC<{
  value: string;
  onChange: (hex: string) => void;
  label: string;
  swatches?: Array<{ name: string; color: string }>;
  swatchPlaceholder?: string;
}> = ({ value, onChange, label, swatches, swatchPlaceholder = 'Pick from layer…' }) => {
  const [draft, setDraft] = useState(value);
  const focusedRef = useRef(false);
  useEffect(() => {
    if (!focusedRef.current) setDraft(value);
  }, [value]);
  const valid = normalizeHexColor(draft) !== null;
  return (
    <span style={{ display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' }}>
      <input
        type="color"
        aria-label={`${label} (picker)`}
        value={normalizeHexColor(value) ?? '#000000'}
        onChange={(e) => onChange(e.target.value)}
        style={{ width: 32, flex: '0 0 32px', padding: 0 }}
      />
      <input
        type="text"
        aria-label={`${label} (hex)`}
        value={draft}
        spellCheck={false}
        maxLength={7}
        onFocus={() => {
          focusedRef.current = true;
        }}
        style={{ width: 80, flex: '0 0 80px', fontFamily: 'monospace', ...(valid ? {} : { borderColor: 'var(--red, #ef4444)' }) }}
        onChange={(e) => {
          setDraft(e.target.value);
          // Commit full 6-digit colours while typing; 3-digit shorthand only on blur/Enter (so typing
          // "#123456" is never cut short at "#123").
          if (/^#?[0-9a-f]{6}$/i.test(e.target.value.trim())) onChange(normalizeHexColor(e.target.value)!);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') (e.currentTarget as HTMLInputElement).blur();
        }}
        onBlur={() => {
          focusedRef.current = false;
          const hex = normalizeHexColor(draft);
          if (hex && hex !== value) onChange(hex);
          setDraft(hex ?? value);
        }}
      />
      {swatches && swatches.length > 0 && (
        <select
          aria-label={`${label} (from layer)`}
          value=""
          onChange={(e) => {
            if (e.target.value) onChange(e.target.value);
          }}
          style={{ flex: '1 1 90px', minWidth: 0 }}
        >
          <option value="">{swatchPlaceholder}</option>
          {swatches.map((s) => (
            <option key={`${s.name}-${s.color}`} value={normalizeHexColor(s.color) ?? s.color}>
              {s.name} ({s.color})
            </option>
          ))}
        </select>
      )}
    </span>
  );
};

/**
 * Plain-language help + exact hex colour fields shown above the CTB/STB rule form (PLOTSTYLE).
 * Kept outside the form rows so the shared numeric-field rollout on `fix/annotate-gdt-preview-ux`
 * (which fixes the pen-weight inputs) merges without touching the same lines.
 */
export const PlotStyleHelpRow: React.FC<{
  uiLang?: AppLanguage;
  isStbMode: boolean;
  layers: ReadonlyArray<{ name: string; color: string }>;
  srcColor: string | null;
  outColor: string;
  onSrcColor: (hex: string) => void;
  onOutColor: (hex: string) => void;
}> = ({ uiLang, isStbMode, layers, srcColor, outColor, onSrcColor, onOutColor }) => {
  const da = uiLang === 'da';
  const t = (en: string, dk: string) => trBi(en, dk, uiLang);
  return (
    <div className="span-2" data-testid="plotstyle-help" style={{ display: 'flex', flexDirection: 'column', gap: 6, marginBottom: 4 }}>
      <p className="prop-hint" style={{ margin: 0 }}>
        {isStbMode
          ? t(
              'A named style (STB) gives objects a colour and pen width on paper. At 50% ink strength, the colour prints lighter.',
              'En navngiven stil (STB) giver objekter en farve og pennetykkelse på papir. Ved 50 % farvestyrke udskrives farven lysere.',
            )
          : t(
              'A pen rule (CTB) maps a screen colour to a colour and pen width on paper. At 50% ink strength, the colour prints lighter.',
              'En penneregel (CTB) giver en skærmfarve en bestemt farve og pennetykkelse på papir. Ved 50 % farvestyrke udskrives farven lysere.',
            )}
      </p>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'center', fontSize: 11 }}>
        {srcColor !== null && (
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
            {t('Screen colour', 'Skærmfarve')}
            <ColorHexInput
              label={t('Screen colour', 'Skærmfarve')}
              value={srcColor}
              onChange={onSrcColor}
              swatches={layers.map((l) => ({ name: l.name, color: l.color }))}
              swatchPlaceholder={t('Pick from layer…', 'Vælg fra lag…')}
            />
          </span>
        )}
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
          {t('Colour on paper', 'Farve på papir')}
          <ColorHexInput label={t('Colour on paper', 'Farve på papir')} value={outColor} onChange={onOutColor} />
        </span>
      </div>
    </div>
  );
};
