import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Point2D, RAD2DEG } from '@geom/index';
import {
  AppLanguage,
  CadDocument,
  DrawingSettings,
  isCommandVisibleInUi,
  isFeatureEnabled,
  OsnapModes,
  tUi,
  worldToUcs,
} from '@core/index';
import { getCachedParametricDof } from '@parametric/index';

interface StatusBarProps {
  doc: CadDocument;
  cursorWorld?: Point2D;
  subscribeCursorWorld?: (listener: (pt: Point2D) => void) => () => void;
  selectedCount: number;
  activeZoom?: number;
  uiLang?: AppLanguage;
  onToggleLanguage?: () => void;
  onUpdateSettings: (patch: Partial<DrawingSettings>) => void;
  onUpdateOsnap: (patch: Partial<OsnapModes>) => void;
  onRunCommand?: (cmd: string) => void;
  onSwitchSpace: (space: 'model' | string) => void;
  onOpenUnits: () => void;
  onResetUcs: () => void;
  onZoomExtents: () => void;
  /** Show toggles for Preview feature groups (CONSTR, ISO). Defaults to true. */
  showPreviewFeatures?: boolean;
}

const ZERO_PT: Point2D = { x: 0, y: 0 };

export const StatusBar: React.FC<StatusBarProps> = React.memo(({
  doc,
  cursorWorld,
  subscribeCursorWorld,
  selectedCount,
  activeZoom,
  uiLang = 'en',
  onToggleLanguage,
  onUpdateSettings,
  onUpdateOsnap,
  onRunCommand,
  onSwitchSpace,
  onOpenUnits,
  onResetUcs,
  onZoomExtents,
  showPreviewFeatures = true,
}) => {
  const [showOsnapMenu, setShowOsnapMenu] = useState(false);
  const [showPolarMenu, setShowPolarMenu] = useState(false);
  const [showConstrMenu, setShowConstrMenu] = useState(false);
  const s = doc.settings;
  // Preview toggles stay visible if the drawing already uses them, so state is never stranded.
  const showConstrToggle =
    isFeatureEnabled('parametric_constraints', showPreviewFeatures) ||
    Boolean(s.inferConstraints) ||
    (doc.constraints?.length ?? 0) > 0;
  const showIsoToggle = isCommandVisibleInUi('ISOPLANE', showPreviewFeatures) || Boolean(s.isometricSnap);
  const constraintCount = doc.constraints?.length ?? 0;
  const dofInfo = useMemo(
    () =>
      constraintCount > 0 && (showConstrMenu || s.inferConstraints || s.showConstraints !== false)
        ? getCachedParametricDof(doc)
        : null,
    // Keyed on geometry/layers/constraints/parameters — never on `doc.camera` so pan/zoom stays zero-cost!
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [doc.entities, doc.layers, doc.constraints, doc.parameters, constraintCount, showConstrMenu, s.inferConstraints, s.showConstraints],
  );
  const dofDotColor =
    !dofInfo
      ? null
      : dofInfo.overConstrainedIds.length > 0 || dofInfo.conflictingConstraintIds.length > 0
        ? '#f87171'
        : dofInfo.underConstrainedIds.length === 0 && dofInfo.fullyConstrainedIds.length > 0
          ? '#4ade80'
          : '#38bdf8';
  const ucsCustom =
    Math.abs(doc.ucs.origin.x) > 1e-6 ||
    Math.abs(doc.ucs.origin.y) > 1e-6 ||
    Math.abs(doc.ucs.rotation) > 1e-6;
  const safePrec = Number.isFinite(s.precision) ? Math.max(0, Math.min(10, Math.round(s.precision))) : 2;
  const xSpanRef = useRef<HTMLSpanElement | null>(null);
  const ySpanRef = useRef<HTMLSpanElement | null>(null);
  const lastWorldRef = useRef<Point2D>(cursorWorld ?? ZERO_PT);
  if (cursorWorld) lastWorldRef.current = cursorWorld;

  // Imperatively update X/Y spans directly so moving the cursor triggers ZERO React re-renders!
  useEffect(() => {
    const updateDom = (pt: Point2D) => {
      lastWorldRef.current = pt;
      const disp = ucsCustom ? worldToUcs(pt, doc.ucs) : pt;
      if (xSpanRef.current) xSpanRef.current.textContent = `${ucsCustom ? 'uX:' : 'X:'} ${disp.x.toFixed(safePrec)}`;
      if (ySpanRef.current) ySpanRef.current.textContent = `${ucsCustom ? 'uY:' : 'Y:'} ${disp.y.toFixed(safePrec)}`;
    };
    updateDom(lastWorldRef.current);
    if (!subscribeCursorWorld) return undefined;
    return subscribeCursorWorld(updateDom);
  }, [subscribeCursorWorld, ucsCustom, doc.ucs, safePrec]);

  const initialDisp = ucsCustom ? worldToUcs(lastWorldRef.current, doc.ucs) : lastWorldRef.current;

  const osnapItems: Array<{ key: keyof OsnapModes; label: string }> = [
    { key: 'endpoint', label: 'Endpoint (END)' },
    { key: 'midpoint', label: 'Midpoint (MID)' },
    { key: 'center', label: 'Center (CEN)' },
    { key: 'geometricCenter', label: 'Geometric Center' },
    { key: 'quadrant', label: 'Quadrant (QUA)' },
    { key: 'intersection', label: 'Intersection (INT)' },
    { key: 'perpendicular', label: 'Perpendicular (PER)' },
    { key: 'tangent', label: 'Tangent (TAN)' },
    { key: 'extension', label: 'Extension (EXT)' },
    { key: 'parallel', label: 'Parallel (PAR)' },
    { key: 'insertion', label: 'Insertion (INS)' },
    { key: 'node', label: 'Node (NOD)' },
    { key: 'nearest', label: 'Nearest (NEA)' },
  ];

  return (
    <footer className="cad-statusbar" data-testid="statusbar">
      {/* Live World / UCS Coordinates */}
      <div className="status-coords" title={ucsCustom ? `UCS Coordinates (${(doc.ucs.rotation * RAD2DEG).toFixed(1)}°)` : 'World Coordinates (X, Y)'}>
        <span ref={xSpanRef}>{ucsCustom ? 'uX:' : 'X:'} {initialDisp.x.toFixed(safePrec)}</span>
        <span ref={ySpanRef}>{ucsCustom ? 'uY:' : 'Y:'} {initialDisp.y.toFixed(safePrec)}</span>
        <span className="status-sel-badge" data-testid="status-sel-badge">
          {selectedCount > 0 ? `${selectedCount} sel` : `${doc.entities.length} obj`}
        </span>
      </div>

      {/* Model / Paper Space Layout Tabs */}
      <div className="space-tabs">
        <button
          type="button"
          data-testid="space-tab-model"
          className={`space-tab ${doc.activeSpace === 'model' ? 'active' : ''}`}
          onClick={() => onSwitchSpace('model')}
        >
          Model
        </button>
        {doc.layouts.map((l) => (
          <button
            key={l.id}
            type="button"
            data-testid={`space-tab-${l.name}`}
            className={`space-tab ${doc.activeSpace === l.id ? 'active' : ''}`}
            onClick={() => onSwitchSpace(l.id)}
          >
            {l.name}
          </button>
        ))}
      </div>

      {/* AutoCAD Drafting Aid Toggles */}
      <div className="status-toggles">
        <button
          type="button"
          className={`st-btn ${s.gridVisible ? 'on' : ''}`}
          onClick={() => onUpdateSettings({ gridVisible: !s.gridVisible })}
          title="Display Drawing Grid (F7)"
        >
          {tUi('status.grid', uiLang)}
        </button>
        <button
          type="button"
          className={`st-btn ${s.snapEnabled ? 'on' : ''}`}
          onClick={() => onUpdateSettings({ snapEnabled: !s.snapEnabled })}
          title="Snap to Grid (F9)"
        >
          SNAP
        </button>
        <button
          type="button"
          className={`st-btn ${s.ortho ? 'on' : ''}`}
          onClick={() => onUpdateSettings({ ortho: !s.ortho, polar: s.ortho ? s.polar : false })}
          title="Restrict Cursor Orthogonally (F8)"
        >
          {tUi('status.ortho', uiLang)}
        </button>

        {/* Polar Tracking with angle popover */}
        <div className="st-pop-wrap">
          <button
            type="button"
            className={`st-btn ${s.polar ? 'on' : ''}`}
            onClick={() => onUpdateSettings({ polar: !s.polar, ortho: s.polar ? s.ortho : false })}
            title="Polar Tracking (F10)"
          >
            POLAR {s.polarAngleDeg}°
          </button>
          <button
            type="button"
            className="st-caret"
            onClick={() => {
              setShowPolarMenu((v) => !v);
              setShowOsnapMenu(false);
              setShowConstrMenu(false);
            }}
            title="Polar Angle Increment"
          >
            ▾
          </button>
          {showPolarMenu && (
            <div className="st-popover">
              <div className="st-pop-title">Polar Tracking Angle</div>
              {[15, 30, 45, 90].map((deg) => (
                <button
                  key={deg}
                  type="button"
                  className={`st-pop-opt ${s.polarAngleDeg === deg ? 'active' : ''}`}
                  onClick={() => {
                    onUpdateSettings({ polarAngleDeg: deg, polar: true, ortho: false });
                    setShowPolarMenu(false);
                  }}
                >
                  {deg}° increments ({deg}, {deg * 2}, {deg * 3}...)
                </button>
              ))}
            </div>
          )}
        </div>

        {/* OSNAP with snap mode checklist */}
        <div className="st-pop-wrap">
          <button
            type="button"
            className={`st-btn ${s.osnapEnabled ? 'on' : ''}`}
            onClick={() => onUpdateSettings({ osnapEnabled: !s.osnapEnabled })}
            title="2D Object Snap (F3)"
          >
            OSNAP
          </button>
          <button
            type="button"
            className="st-caret"
            onClick={() => {
              setShowOsnapMenu((v) => !v);
              setShowPolarMenu(false);
              setShowConstrMenu(false);
            }}
            title="Configure Object Snap Modes"
          >
            ▾
          </button>
          {showOsnapMenu && (
            <div className="st-popover osnap-pop">
              <div className="st-pop-title">Object Snap Modes (F3)</div>
              {osnapItems.map((it) => (
                <label key={it.key} className="st-check-row">
                  <input
                    type="checkbox"
                    checked={s.osnapModes[it.key]}
                    onChange={(e) => onUpdateOsnap({ [it.key]: e.target.checked })}
                  />
                  <span>{it.label}</span>
                </label>
              ))}
            </div>
          )}
        </div>

        <button
          type="button"
          className={`st-btn ${s.otrack ? 'on' : ''}`}
          onClick={() => onUpdateSettings({ otrack: !s.otrack })}
          title="Object Snap Tracking Alignment Guides (F11)"
        >
          OTRACK
        </button>
        <button
          type="button"
          className={`st-btn ${s.dynInput ? 'on' : ''}`}
          onClick={() => onUpdateSettings({ dynInput: !s.dynInput })}
          title="Dynamic Input HUD near Crosshair (F12)"
        >
          DYN
        </button>

        {/* Dynamic Live Constraints (CONSTR / F6) with Popover — Preview group only */}
        {showConstrToggle && (
        <div className="st-pop-wrap">
          <button
            type="button"
            data-testid="status-constr-toggle"
            className={`st-btn ${s.inferConstraints ? 'on' : ''}`}
            onClick={() => {
              if (onRunCommand) {
                onRunCommand('CONSTRAINTINFER');
              } else {
                const next = !s.inferConstraints;
                onUpdateSettings({
                  inferConstraints: next,
                  ...(next
                    ? {
                        showConstraints: true,
                        autoDimConstraints: s.autoDimConstraints ?? true,
                      }
                    : {}),
                });
              }
            }}
            title="Dynamic Live Constraints while Drawing (F6 · Hold Ctrl to temporarily skip)"
          >
            {dofDotColor && (
              <span
                style={{
                  display: 'inline-block',
                  width: 6,
                  height: 6,
                  borderRadius: '50%',
                  background: dofDotColor,
                  marginRight: 4,
                  verticalAlign: 'middle',
                }}
              />
            )}
            CONSTR{constraintCount > 0 ? ` (${constraintCount})` : ''}
          </button>
          <button
            type="button"
            data-testid="status-constr-menu-btn"
            className="st-caret"
            onClick={() => {
              setShowConstrMenu((v) => !v);
              setShowOsnapMenu(false);
              setShowPolarMenu(false);
            }}
            title="Configure Dynamic Constraints & DOF Status"
          >
            ▾
          </button>
          {showConstrMenu && (
            <div className="st-popover constr-pop" data-testid="status-constr-popover">
              <div className="st-pop-title">Dynamic Constraints (F6)</div>
              <label className="st-check-row">
                <input
                  type="checkbox"
                  checked={Boolean(s.inferConstraints)}
                  onChange={(e) => {
                    if (onRunCommand) {
                      onRunCommand('CONSTRAINTINFER');
                    } else {
                      onUpdateSettings({
                        inferConstraints: e.target.checked,
                        ...(e.target.checked ? { showConstraints: true, autoDimConstraints: s.autoDimConstraints ?? true } : {}),
                      });
                    }
                  }}
                />
                <span>Live Infer while drawing</span>
              </label>
              <label className="st-check-row">
                <input
                  type="checkbox"
                  checked={s.autoDimConstraints !== false}
                  onChange={(e) => onUpdateSettings({ autoDimConstraints: e.target.checked })}
                />
                <span>Auto-Dim on typed input</span>
              </label>
              <label className="st-check-row">
                <input
                  type="checkbox"
                  checked={s.showConstraints !== false}
                  onChange={(e) => onUpdateSettings({ showConstraints: e.target.checked })}
                />
                <span>Show Badges &amp; DOF Colors</span>
              </label>
              <div className="st-pop-dof">
                {dofInfo ? dofInfo.summary : 'No constraints yet. Turn Live Infer ON and draw!'}
              </div>
              {onRunCommand && (
                <div className="st-pop-actions">
                  <button
                    type="button"
                    className="st-pop-opt"
                    onClick={() => {
                      onRunCommand('AUTOCONSTRAINT');
                      setShowConstrMenu(false);
                    }}
                  >
                    Auto-Constrain Selection/All
                  </button>
                  <button
                    type="button"
                    className="st-pop-opt"
                    onClick={() => {
                      onRunCommand('PARAMETERS');
                      setShowConstrMenu(false);
                    }}
                  >
                    Parameters &amp; Solver...
                  </button>
                  {constraintCount > 0 && (
                    <button
                      type="button"
                      className="st-pop-opt"
                      onClick={() => {
                        onRunCommand('DELCONSTRAINT');
                        setShowConstrMenu(false);
                      }}
                    >
                      Clear Constraints
                    </button>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
        )}
        <button
          type="button"
          className={`st-btn ${s.showLineweights ? 'on' : ''}`}
          onClick={() => onUpdateSettings({ showLineweights: !s.showLineweights })}
          title="Show/Hide Lineweights"
        >
          LWT
        </button>
        {showIsoToggle && (
        <button
          type="button"
          className={`st-btn ${s.isometricSnap ? 'on' : ''}`}
          onClick={() => {
            const order: Array<'top' | 'right' | 'left'> = ['top', 'right', 'left'];
            const cur = s.isoplane ?? 'top';
            const next = s.isometricSnap ? order[(order.indexOf(cur) + 1) % 3] : 'top';
            onUpdateSettings({ isometricSnap: !(s.isometricSnap && cur === 'left'), isoplane: next });
          }}
          title="Isometric Grid & Isoplane (ISOPLANE)"
        >
          {s.isometricSnap ? `ISO:${(s.isoplane ?? 'top')[0].toUpperCase()}` : 'ISO'}
        </button>
        )}
        <button
          type="button"
          className={`st-btn ${(s.annotativeScale ?? 1) !== 1 ? 'on' : ''}`}
          onClick={() => {
            const scales = [1, 10, 20, 50, 100];
            const cur = s.annotativeScale ?? 1;
            onUpdateSettings({ annotativeScale: scales[(scales.indexOf(cur) + 1) % scales.length] });
          }}
          title="Annotative Scale (CANNOSCALE)"
        >
          1:{s.annotativeScale ?? 1}
        </button>
        <button
          type="button"
          className={`st-btn ${ucsCustom ? 'on' : ''}`}
          onClick={onResetUcs}
          title={ucsCustom ? 'Custom UCS active — click to reset to World (WCS)' : 'World Coordinate System (type UCS to move/rotate)'}
        >
          {ucsCustom ? `UCS ${(doc.ucs.rotation * RAD2DEG).toFixed(0)}°` : 'WCS'}
        </button>
        <button type="button" className="st-btn" onClick={onOpenUnits} title="Drawing Units & DimStyle (UN)">
          {s.units.toUpperCase()}
        </button>
        {onToggleLanguage && (
          <button
            type="button"
            className="st-btn"
            data-testid="lang-toggle-btn"
            onClick={onToggleLanguage}
            title={`${tUi('status.lang', uiLang)} (LANGUAGE: EN / DA)`}
          >
            {uiLang.toUpperCase()}
          </button>
        )}
        <button type="button" className="st-btn" onClick={onZoomExtents} title="Click for Zoom Extents">
          {Math.round((activeZoom ?? doc.camera.zoom) * 100)}%
        </button>
      </div>
    </footer>
  );
});
