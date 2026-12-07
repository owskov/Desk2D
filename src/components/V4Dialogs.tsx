import React, { useEffect, useMemo, useRef, useState } from 'react';
import { NumberInput } from './NumberInput';
import { isBBoxValid, parsePatFile, Point2D, pt } from '@geom/index';
import {
  addDynamicBlockParam,
  BlockDefinition,
  CadDocument,
  createId,
  detectHardwareCapabilities,
  dispatchWorkerOrFallback,
  ExpandedSymbolCategory,
  parseLffFont,
  recordRecentSymbolIds,
  searchSymbolLibrary,
  SectionStyle,
  StrokeFontFamily,
} from '@core/index';
import { SymbolSvgPreview } from './SymbolPreview';
import {
  METRIC_FASTENER_TABLE,
  METRIC_SIZES,
  MetricSize,
  PARAMETRIC_STANDARD_PART_COUNT,
  searchParametricStandardParts,
  StandardPartKind,
} from '@niche/index';
import { applyJsPluginDelta, runSandboxedJsPlugin, tryApplyJsPluginDelta } from '@scripting/index';

export type V4StudioTab = 'dynblock' | 'styles' | 'js';

interface V4StudioDialogProps {
  doc: CadDocument;
  selectedIds: ReadonlySet<string>;
  initialTab?: V4StudioTab;
  onApplyDoc: (
    updater: (d: CadDocument) => CadDocument,
    logMsg: string,
    nextSelection?: Set<string>,
    onOutcome?: (applied: boolean) => void,
  ) => void;
  onStartPlaceSymbol?: (block: BlockDefinition, displayName: string, scale: number, rotDeg: number) => void;
  onOpenStandardParts?: (kind?: StandardPartKind) => void;
  onZoomExtents?: () => void;
  onZoomWindow?: (p1: Point2D, p2: Point2D) => void;
  onDownloadText: (fileName: string, content: string, mime?: string) => void;
  onOpenNesting?: () => void;
  onClose: () => void;
}

const DEFAULT_JS_SNIPPET = `// Desk2D Sandboxed JS Macro Example (FR-045)
// Available: cad.addLine, cad.addCircle, cad.addRect, cad.addPolyline, cad.addText, cad.getEntities, cad.translate, cad.rotate, cad.scale, cad.log
cad.setLayer("0");
const r = 40;
for (let i = 0; i < 6; i++) {
  const a = (i * Math.PI * 2) / 6;
  cad.addCircle(Math.cos(a) * r, Math.sin(a) * r, 4);
}
cad.addCircle(0, 0, r + 15);
cad.log("Generated 6-bolt flange pattern!");
`;

/**
 * The unified Symbol Library browser now lives in `SymbolLibraryPanel.tsx` (one UI shared by the
 * docked TOOLPALETTES palette and any embedded host); re-exported here for existing imports.
 */
import { SymbolLibraryBrowser } from './SymbolLibraryPanel';
export { SymbolLibraryBrowser };

export const V4StudioDialog: React.FC<V4StudioDialogProps> = ({
  doc,
  selectedIds,
  initialTab = 'dynblock',
  onApplyDoc,
  onStartPlaceSymbol,
  onOpenStandardParts,
  onZoomExtents,
  onZoomWindow,
  onDownloadText,
  onOpenNesting,
  onClose,
}) => {
  const [tab, setTab] = useState<V4StudioTab>(initialTab);

  const hw = useMemo(() => detectHardwareCapabilities(), []);
  const mountedRef = useRef(true);
  const liveDocRef = useRef(doc);
  liveDocRef.current = doc;
  const jsJobRef = useRef(0);
  const jsAbortRef = useRef<AbortController | null>(null);

  const cardRef = useRef<HTMLDivElement>(null);
  const openerRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    openerRef.current = document.activeElement as HTMLElement | null;
    const card = cardRef.current;
    const getVisibleFocusable = () =>
      card
        ? Array.from(
            card.querySelectorAll<HTMLElement>(
              'input:not([type="hidden"]):not([disabled]), select:not([disabled]), textarea:not([disabled]), button:not([disabled])',
            ),
          ).filter((el) => {
            const st = window.getComputedStyle(el);
            return st.display !== 'none' && st.visibility !== 'hidden' && el.offsetParent !== null;
          })
        : [];
    if (card) {
      const focusable = getVisibleFocusable();
      const firstPreferred = focusable.find((el) => el.tagName !== 'BUTTON') ?? focusable[0] ?? card;
      firstPreferred.focus();
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Tab' || !card) return;
      const items = getVisibleFocusable();
      if (items.length === 0) return;
      const first = items[0];
      const last = items[items.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    };
    card?.addEventListener('keydown', onKeyDown);
    return () => {
      card?.removeEventListener('keydown', onKeyDown);
      if (openerRef.current && document.contains(openerRef.current)) {
        openerRef.current.focus();
      }
      openerRef.current = null;
      mountedRef.current = false;
      jsJobRef.current++;
      jsAbortRef.current?.abort();
    };
  }, []);

  // Dynamic Block Authoring state
  const blockNames = Object.keys(doc.blocks);
  const [selBlock, setSelBlock] = useState(blockNames[0] ?? '');
  const [paramName, setParamName] = useState('Width');
  const [paramKind, setParamKind] = useState<'stretch' | 'flip' | 'rotate' | 'visibility'>('stretch');
  const [paramAxis, setParamAxis] = useState<'x' | 'y'>('x');
  const [gripX, setGripX] = useState(20);
  const [gripY, setGripY] = useState(0);
  const [visStatesRaw, setVisStatesRaw] = useState('Default,Compact');
  const [linkTag, setLinkTag] = useState('');

  // Section Styles, .PAT & Stroke Font state
  const [styleName, setStyleName] = useState('Concrete Cut');
  const [styleStroke, setStyleStroke] = useState('#e2e8f0');
  const [styleFill, setStyleFill] = useState('#475569');
  const [styleLw, setStyleLw] = useState(0.35);
  const [patInput, setPatInput] = useState('*MYDIAG, 45-deg custom\n45, 0,0, 0,10');
  const [lffInput, setLffInput] = useState('# LetterSpacing: 2\n[0041]\n0,0;3,9;6,0\n1,3;5,3');
  const [activeStrokeFam, setActiveStrokeFam] = useState<StrokeFontFamily | 'none'>('simplex');
  const [styleMsg, setStyleMsg] = useState('');

  // JS Plugin state
  const [jsCode, setJsCode] = useState(DEFAULT_JS_SNIPPET);
  const [jsBusy, setJsBusy] = useState(false);
  const [jsLogs, setJsLogs] = useState<string[]>([]);
  const [jsError, setJsError] = useState<string | null>(null);

  const totalSymbolCount = useMemo(
    () => searchSymbolLibrary('', 'All', doc.paletteFolders).length + PARAMETRIC_STANDARD_PART_COUNT,
    [doc.paletteFolders],
  );

  const activeBlock = selBlock ? doc.blocks[selBlock] : undefined;

  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <div
        ref={cardRef}
        className="modal-card"
        role="dialog"
        aria-modal="true"
        aria-label="Desk2D Studio"
        tabIndex={-1}
        style={{ width: 780, maxWidth: '94vw', maxHeight: '86vh', overflow: 'auto' }}
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <div>
            <h3 style={{ margin: 0 }}>Desk2D Studio</h3>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close dialog" title="Close (Esc)">✕</button>
        </div>

        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 12 }}>
          {(
            [
              ['dynblock', 'Dynamic Block Editor'],
              ['styles', '.PAT & LFF Import'],
              ['js', 'JS Plugin Console'],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              className={`mini-btn ${tab === id ? 'accent' : ''}`}
              onClick={() => setTab(id)}
            >
              {label}
            </button>
          ))}
        </div>

        {tab === 'dynblock' && (
          <div style={{ display: 'grid', gap: 10 }}>
            {blockNames.length === 0 ? (
              <p style={{ opacity: 0.75 }}>No block definitions in this drawing yet. Create a block with BLOCK (B) or insert a symbol first.</p>
            ) : (
              <>
                <label>
                  Block Definition:
                  <select value={selBlock} onChange={(e) => setSelBlock(e.target.value)}>
                    {blockNames.map((b) => <option key={b} value={b}>{b}</option>)}
                  </select>
                </label>
                {activeBlock && (
                  <>
                    <label style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <input
                        type="checkbox"
                        checked={Boolean(activeBlock.autoWipeout)}
                        onChange={(e) => {
                          const checked = e.target.checked;
                          onApplyDoc(
                            (d) => {
                              const cur = d.blocks[selBlock];
                              if (!cur) return d;
                              return { ...d, blocks: { ...d.blocks, [selBlock]: { ...cur, autoWipeout: checked } } };
                            },
                            `DYNBLOCKEDITOR: Auto-Wipeout ${checked ? 'enabled' : 'disabled'} for "${selBlock}".`,
                          );
                        }}
                      />
                      Auto-Wipeout background mask behind block (FR-026)
                    </label>

                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr 1fr', gap: 8 }}>
                      <input value={paramName} onChange={(e) => setParamName(e.target.value)} placeholder="Parameter name" />
                      <select value={paramKind} onChange={(e) => setParamKind(e.target.value as 'stretch' | 'flip' | 'rotate' | 'visibility')}>
                        <option value="stretch">Stretch Grip</option>
                        <option value="flip">Flip Grip</option>
                        <option value="rotate">Rotate Grip</option>
                        <option value="visibility">Visibility State</option>
                      </select>
                      <select value={paramAxis} onChange={(e) => setParamAxis(e.target.value as 'x' | 'y')}>
                        <option value="x">X Axis</option>
                        <option value="y">Y Axis</option>
                      </select>
                      <input value={linkTag} onChange={(e) => setLinkTag(e.target.value)} placeholder="Linked Attr Tag (opt)" />
                    </div>
                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 2fr', gap: 8 }}>
                      <label>Grip X<NumberInput value={gripX} onChange={(e) => setGripX(Number(e.target.value))} /></label>
                      <label>Grip Y<NumberInput value={gripY} onChange={(e) => setGripY(Number(e.target.value))} /></label>
                      {paramKind === 'visibility' && (
                        <label>
                          States (comma-separated)
                          <input value={visStatesRaw} onChange={(e) => setVisStatesRaw(e.target.value)} />
                        </label>
                      )}
                    </div>
                    <button
                      type="button"
                      data-commit=""
                      className="mini-btn accent"
                      onClick={() => {
                        const states =
                          paramKind === 'visibility'
                            ? Object.fromEntries(
                                visStatesRaw
                                  .split(',')
                                  .map((s) => s.trim())
                                  .filter(Boolean)
                                  .map((s, idx) => [
                                    s,
                                    activeBlock.entities.map((_, ei) => ei).filter((ei) => idx === 0 || ei % 2 === 0),
                                  ]),
                              )
                            : undefined;
                        onApplyDoc(
                          (d) =>
                            addDynamicBlockParam(
                              d,
                              selBlock,
                              {
                                name: paramName,
                                kind: paramKind,
                                axis: paramAxis,
                                position: pt(gripX, gripY),
                                ...(states ? { states } : {}),
                              },
                              linkTag.trim()
                                ? {
                                    tag: linkTag.trim().toUpperCase(),
                                    prop:
                                      paramKind === 'rotate'
                                        ? 'extraRotation'
                                        : paramKind === 'visibility'
                                          ? 'visibilityState'
                                          : paramAxis === 'y'
                                            ? 'stretchY'
                                            : 'stretchX',
                                  }
                                : undefined,
                            ),
                          `DYNBLOCKEDITOR: Added ${paramKind} parameter "${paramName}" to "${selBlock}".`,
                        );
                      }}
                    >
                      + Add Dynamic Parameter
                    </button>
                    <div style={{ fontSize: 12, opacity: 0.8 }}>
                      Existing parameters: {(activeBlock.dynamicParams ?? []).map((p) => `${p.name} (${p.kind} @ ${p.position.x},${p.position.y})`).join(', ') || 'None'}
                    </div>
                  </>
                )}
              </>
            )}
          </div>
        )}

        {tab === 'styles' && (
          <div style={{ display: 'grid', gap: 10 }}>
            <p className="prop-hint" style={{ margin: 0 }}>
              Section styles and text stroke fonts are managed in <strong>Annotate › Styles &amp; CTB</strong> (SECTIONSTYLE / STYLE).
              This tab only imports custom .PAT hatch patterns and checks .LFF stroke fonts.
            </p>
            <label>
              Import Custom `.PAT` Hatch Pattern:
              <textarea rows={3} value={patInput} onChange={(e) => setPatInput(e.target.value)} style={{ width: '100%', fontFamily: 'monospace' }} />
            </label>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <button
                type="button"
                className="mini-btn"
                onClick={() => {
                  const parsed = parsePatFile(patInput);
                  if (parsed.length === 0) {
                    setStyleMsg('No valid *PATTERN definitions found in .PAT text.');
                    return;
                  }
                  const existingCount = doc.customHatchPatterns?.length ?? 0;
                  const available = Math.max(0, 256 - existingCount);
                  if (available === 0) {
                    setStyleMsg('Custom .PAT pattern limit reached (max 256 patterns per document).');
                    return;
                  }
                  const toAdd = parsed.slice(0, available);
                  onApplyDoc(
                    (d) => ({ ...d, customHatchPatterns: [...(d.customHatchPatterns ?? []), ...toAdd].slice(0, 256) }),
                    `SECTIONSTYLE: Imported ${toAdd.length} custom .PAT hatch pattern(s).`,
                    undefined,
                    (applied) => {
                      if (!mountedRef.current) return;
                      setStyleMsg(applied ? `Imported ${toAdd.map((p) => p.name).join(', ')}.` : 'Could not import .PAT pattern(s) (blocked or unchanged).');
                    },
                  );
                }}
              >
                Import .PAT Pattern(s)
              </button>
              <button
                type="button"
                className="mini-btn"
                onClick={() => {
                  const parsedFont = parseLffFont(lffInput, 'custom_lff');
                  const glyphCount = Object.keys(parsedFont.glyphs).length;
                  setStyleMsg(`Validated .LFF stroke font: ${glyphCount} glyph(s) parsed cleanly (letterSpacing=${parsedFont.letterSpacing.toFixed(2)}).`);
                }}
              >
                Validate .LFF Stroke Font
              </button>
            </div>
            <textarea rows={3} value={lffInput} onChange={(e) => setLffInput(e.target.value)} style={{ width: '100%', fontFamily: 'monospace', fontSize: 11 }} />
            {styleMsg && <div style={{ fontSize: 12, color: 'var(--accent)' }}>{styleMsg}</div>}
          </div>
        )}

        {tab === 'js' && (
          <div style={{ display: 'grid', gap: 8 }}>
            <textarea
              rows={10}
              value={jsCode}
              onChange={(e) => setJsCode(e.target.value)}
              style={{ width: '100%', fontFamily: 'ui-monospace, Consolas, monospace', fontSize: 12 }}
            />
            <div style={{ display: 'flex', gap: 8 }}>
              <button
                type="button"
                className="mini-btn accent"
                disabled={jsBusy || !hw.workerSupported}
                title={hw.workerSupported ? undefined : 'Sandboxed JS plugins require Web Worker isolation (unavailable in this browser).'}
                onClick={() => {
                  const jobId = ++jsJobRef.current;
                  const snapDoc = doc;
                  const codeSnap = jsCode;
                  jsAbortRef.current?.abort();
                  const ctrl = new AbortController();
                  jsAbortRef.current = ctrl;
                  setJsBusy(true);
                  setJsError(null);
                  void dispatchWorkerOrFallback(
                    { kind: 'plugin', doc: snapDoc, sourceCode: codeSnap },
                    () => runSandboxedJsPlugin(codeSnap, snapDoc),
                    { timeoutMs: 10000, signal: ctrl.signal, dedicatedWorker: true, allowFallbackOnError: false },
                  )
                    .then(({ result: res, usedWorker }) => {
                      if (!mountedRef.current || jsJobRef.current !== jobId) return;
                      setJsLogs(res.logs);
                      if (!res.ok) {
                        setJsError(res.error ?? 'Plugin error');
                      } else {
                        const check = tryApplyJsPluginDelta(liveDocRef.current, res, snapDoc);
                        if (!check.applied) {
                          setJsError(check.conflictReason ?? 'Plugin result discarded due to concurrent drawing edits.');
                        } else {
                          onApplyDoc(
                            (d) => applyJsPluginDelta(d, res, snapDoc),
                            `JSRUN${usedWorker ? ' (Worker)' : ''}: Executed sandboxed JS plugin (${res.addedEntities?.length ?? res.createdIds.length} objects created, ${res.stepsExecuted} steps).`,
                            undefined,
                            (applied) => {
                              if (!mountedRef.current || jsJobRef.current !== jobId) return;
                              setJsError(
                                applied
                                  ? null
                                  : 'Plugin result discarded: drawing changed while plugin was running.',
                              );
                            },
                          );
                        }
                      }
                    })
                    .catch((err: unknown) => {
                      if (!mountedRef.current || jsJobRef.current !== jobId) return;
                      setJsError(err instanceof Error ? err.message : String(err));
                    })
                    .finally(() => {
                      if (mountedRef.current && jsJobRef.current === jobId) setJsBusy(false);
                    });
                }}
              >
                {!hw.workerSupported
                  ? 'JS Plugins Require Web Worker (Unavailable)'
                  : jsBusy
                    ? 'Running Plugin in Worker...'
                    : 'Run Sandboxed JS Plugin (Worker / CSP-Safe)'}
              </button>
              {jsBusy && (
                <button
                  type="button"
                  className="mini-btn"
                  onClick={() => {
                    jsJobRef.current++;
                    jsAbortRef.current?.abort();
                    setJsBusy(false);
                    setJsError('Plugin execution cancelled by user.');
                  }}
                >
                  Cancel
                </button>
              )}
            </div>
            {jsError && <div style={{ color: 'var(--red)', fontSize: 12 }}>{jsError}</div>}
            {jsLogs.length > 0 && (
              <pre style={{ background: 'rgba(0,0,0,0.25)', padding: 8, fontSize: 11, margin: 0 }}>
                {jsLogs.join('\n')}
              </pre>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
