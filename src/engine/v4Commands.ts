import { angleBetweenPoints, BBox, bboxFromRect, dist, Point2D, pt } from '@geom/index';
import {
  autoNumberEntities,
  getPreExportCheck,
  CadDocument,
  CadEntity,
  CadUnit,
  createId,
  createLiveWorksheet,
  createMidpointLineEntity,
  createSlotEntity,
  diagnoseHatchBoundaryGaps,
  formatGapDistance,
  formatGapNumber,
  editLiveWorksheetCell,
  equalizeSlotEntities,
  explodeStrokeTextToPolylines,
  FILLETRAD_STALE_MEMORY_MSG,
  filletMemoryLockedSplit,
  findStretchAffectedIds,
  InsertEntity,
  isEntityLocked,
  isEntityVisible,
  makeBaseProps,
  multiWindowStretch,
  offsetEntitySymmetricDetailed,
  parseNumberExpr,
  pickBestEntity,
  refreshLiveWorksheet,
  resolveDimensionCollisions,
  resolveValidFilletMemory,
  RESTORECORNER_STALE_MEMORY_MSG,
  restoreFilletOrChamferCorner,
  selectByLayer,
  selectClosedCurves,
  selectDuplicateEntities,
  selectOpenCurves,
  selectZeroLengthEntities,
  parseCommandNumber,
  setViewportLayerOverride,
  stretchEntityMulti,
  switchDocumentUnits,
  hasManualDimensionText,
  trackUnlinkedDimensionsInPatch,
  type TcountPlacementMode,
  updateAssociativeArray,
  updateSmartFilletRadius,
} from '@core/index';
import { evaluateFieldText } from '@scripting/index';
import {
  analyzeParametricDof,
  curveEditPreflightFails,
  describeEntity,
  paramMsg,
  resolveCoincidentPointIndices,
} from '@parametric/index';
import { calibrateEntitiesBy2Points, simplifyImportedMicroSegments } from '@export/index';
import {
  nestParts2D,
} from '@cam/index';
import { buildTcountOptionsState, handleWorksheetPoint, startDimAutoSpace, startStrokeFont, startTcount, startWorksheet } from './annotateDataFlows';
import { startSmartDim } from './smartDim';
import {
  autoNumberWireNets,
  connectBlockPinsWithWire,
  createRoomAreaTag,
  findNearestBlockPin,
  generateElectricalCrossRefReport,
  insertSmartWallOpening,
} from '@niche/index';
import type { ActiveCommandState, CommandActionResult, CommandPointMeta, CommandPreview } from './commandRunner';
import {
  computeSymbolDomainPreview,
  handleSymbolDomainInput,
  handleSymbolDomainPoint,
  startSymbolDomainCommand,
} from './symbolDomainCommands';
import { tryComputeCamPreview, tryHandleCamCommandInput, tryHandleCamCommandPoint, tryStartCamCommand } from './camCommands';
import { handleNestRemnantInput, handleNestRemnantPoint, startNestRemnant } from './nestRemnantCommand';
import { arrayEditLogs } from '@core/arrayEditLog';
import { lockedRefusalLine, type LockedSplit } from '@core/lockedLayers';
import { historyCount, historyJoin, historyLine, historyLineCount, historyPart, type HistoryText } from '@core/historyMessage';

function lockedRefusalV4(
  state: ActiveCommandState | null,
  cmd: string,
  split: Pick<LockedSplit, 'locked' | 'layers'>,
): CommandActionResult {
  const line = lockedRefusalLine(cmd, split);
  return {
    nextState: state,
    logs: [line],
    outcome: { cmd, summary: line, tone: 'warn', zero: true, persistent: state === null, lockedLayers: [...split.layers] },
  };
}

/**
 * Start any Desk2D v4.0 command (FR-001 – FR-046). Returns `null` if handled by core/v3 runners.
 */

export function tryStartV4Command(
  cmd: string,
  doc: CadDocument,
  selectedIds: ReadonlySet<string>,
): CommandActionResult | null {
  const cam = tryStartCamCommand(cmd, doc, selectedIds);
  if (cam) return cam;
  switch (cmd) {
    // --- FR-001: Symmetric Offset ---
    case 'SYMOFFSET':
      return {
        nextState: {
          name: 'SYMOFFSET',
          step: 0,
          prompt: `SYMOFFSET (distance ${doc.settings.offsetDist} to each side, open ends): Type a new distance, choose ends, or click the line to offset:`,
          options: [
            { label: 'Line Caps', keyword: 'LINE' },
            { label: 'Arc Caps', keyword: 'ARC' },
            { label: 'Open (No Caps)', keyword: 'NONE' },
          ],
          points: [],
          numbers: [doc.settings.offsetDist],
          mode: 'NONE',
        },
        logs: [historyLine('SYMOFFSET: Offsets to BOTH sides at {distance}. Type a distance, pick Line Caps / Arc Caps / Open, then click lines; Enter or Esc finishes.', { distance: doc.settings.offsetDist })],
      };

    // --- FR-002: Midpoint Line ---
    case 'MIDLINE':
      return {
        nextState: {
          name: 'MIDLINE',
          step: 0,
          prompt: 'MIDLINE: Specify midpoint center of line:',
          options: [],
          points: [],
        },
        logs: ['MIDLINE: Pick center midpoint, then one endpoint (line extends symmetrically both ways).'],
      };

    // --- FR-004: Slot (Straight or Arc) & Slot Equalize ---
    case 'SLOT':
      return {
        nextState: {
          name: 'SLOT',
          step: 0,
          prompt: slotPrompt('STRAIGHT', doc.settings.slotWidth ?? (doc.settings.mlineWidth || 10), 0),
          options: [
            { label: 'Straight', keyword: 'S' },
            { label: 'Arc Slot', keyword: 'A' },
            { label: 'Width', keyword: 'W' },
          ],
          points: [],
          numbers: [doc.settings.slotWidth ?? (doc.settings.mlineWidth || 10)],
          mode: 'STRAIGHT',
        },
        logs: [historyLine('SLOT: Width is {width} (type W to change). Pick the first center, then the second center; type A for a curved arc slot.', { width: doc.settings.slotWidth ?? (doc.settings.mlineWidth || 10) })],
      };

    case 'SLOTEQUAL': {
      const slotIds = [...selectedIds].filter((id) => {
        const e = doc.entities.find((x) => x.id === id);
        return e?.type === 'polyline' && Boolean(e.slotMeta);
      });
      if (slotIds.length === 0) {
        return { nextState: null, logs: ['SLOTEQUAL: Select one or more SLOT polylines first.'] };
      }
      return {
        nextState: {
          name: 'SLOTEQUAL',
          step: 0,
          prompt: `SLOTEQUAL (${slotIds.length} slots): Enter target slot width:`,
          options: [],
          points: [],
          entityIds: slotIds,
        },
      };
    }

    // --- FR-006: Restore Smart Fillet/Chamfer Corner & Edit Fillet Radius ---
    case 'RESTORECORNER': {
      const candidates = [...selectedIds]
        .map((id) => doc.entities.find((x) => x.id === id))
        .filter((e): e is CadEntity => Boolean(e && (e.type === 'arc' || e.type === 'line') && e.filletMemory));
      const selEnt = candidates.find((e) => Boolean(resolveValidFilletMemory(doc, e))) ?? candidates[0];
      if (selEnt) {
        const selFillet = selEnt.id;
        const resolvePairFast = (a: CadEntity, b: CadEntity, inc: boolean): [number, number] =>
          resolveCoincidentPointIndices(a, b, undefined, undefined, undefined, inc);
        const check = restoreFilletOrChamferCorner(doc, selFillet, resolvePairFast);
        if (check.invalidMemory) {
          return { nextState: null, logs: [RESTORECORNER_STALE_MEMORY_MSG] };
        }
        if (check.blockedByLock && check.lockedSplit) {
          return lockedRefusalV4(null, 'RESTORECORNER', check.lockedSplit);
        }
        if (check.blockedByFix) {
          return {
            nextState: null,
            logs: ['RESTORECORNER: Parametric FIX constraint prevents restoring anchored corner.'],
          };
        }
        if (check.restored) {
          const targetEnt = doc.entities.find((x) => x.id === selFillet);
          const mem = targetEnt && (targetEnt.type === 'arc' || targetEnt.type === 'line') ? targetEnt.filletMemory : undefined;
          const touched = mem ? [mem.line1Id, mem.line2Id] : [];
          if (touched.length > 0 && curveEditPreflightFails(doc, check.doc, touched)) {
            return {
              nextState: null,
              logs: ['RESTORECORNER: Rejected because retained parametric constraints could not be satisfied.'],
            };
          }
        }
        return {
          nextState: null,
          docPatch: check.restored ? (d) => restoreFilletOrChamferCorner(d, selFillet, resolvePairFast).doc : undefined,
          pushUndo: check.restored,
          selection: check.restored ? new Set() : undefined,
          logs: [
            check.restored
              ? 'RESTORECORNER: Fillet or chamfer removed and sharp corner restored.'
              : 'RESTORECORNER: Both original lines must still exist to restore the corner.',
          ],
        };
      }
      return {
        nextState: {
          name: 'RESTORECORNER',
          step: 0,
          prompt: 'RESTORECORNER: Pick a fillet arc or chamfer line to restore its sharp corner:',
          options: [],
          points: [],
        },
      };
    }

    case 'FILLETRAD': {
      const candidates = [...selectedIds]
        .map((id) => doc.entities.find((x) => x.id === id))
        .filter((e): e is CadEntity => Boolean(e && e.type === 'arc' && e.filletMemory?.kind === 'fillet'));
      const selEnt = candidates.find((e) => Boolean(resolveValidFilletMemory(doc, e))) ?? candidates[0];
      if (selEnt) {
        const valid = resolveValidFilletMemory(doc, selEnt);
        if (!valid) {
          return { nextState: null, logs: [FILLETRAD_STALE_MEMORY_MSG] };
        }
        const lockedSplit = filletMemoryLockedSplit(doc, selEnt, valid.line1, valid.line2);
        if (lockedSplit.locked.length > 0) {
          return lockedRefusalV4(null, 'FILLETRAD', lockedSplit);
        }
        return {
          nextState: {
            name: 'FILLETRAD',
            step: 1,
            prompt: 'FILLETRAD: Enter new fillet radius:',
            options: [],
            points: [],
            entityIds: [selEnt.id],
          },
        };
      }
      // A number first sets the radius of the next FILLET, as the FILLETRAD setting does (K6, tegn-pline-ellipse-01).
      return {
        nextState: {
          name: 'FILLETRAD',
          step: 0,
          prompt: `FILLETRAD: Type a radius for the next FILLET <${doc.settings.filletRadius}>, or pick a fillet arc to change its radius:`,
          options: [],
          points: [],
        },
      };
    }

    // --- FR-007: Multi-Window Stretch ---
    case 'MSTRETCH':
      return {
        nextState: {
          name: 'MSTRETCH',
          step: 0,
          prompt: 'MSTRETCH: Specify first corner of crossing window #1 (press Enter when done selecting windows):',
          options: [{ label: 'Done Windows -> Move', keyword: 'DONE' }],
          points: [],
          clickPoints: [],
          entityIds: [],
          mode: 'WINDOWS',
        },
        selection: new Set(),
        logs: ['MSTRETCH: Click pairs of corners to add crossing windows, then press Enter/DONE to specify displacement.'],
      };

    // --- FR-011: Associative Array Live Edit ---
    case 'ARRAYEDIT': {
      const selArr = [...selectedIds]
        .map((id) => doc.entities.find((e) => e.id === id))
        .find((e) => Boolean(e?.arrayMeta));
      if (selArr?.arrayMeta) {
        const m = selArr.arrayMeta;
        const hint =
          m.kind === 'rect'
            ? `rows,columns,row spacing,column spacing — e.g. ${m.rows ?? 2},${m.cols ?? 2},${m.rowSpacing ?? 20},${m.colSpacing ?? 20} (current)`
            : `count,fill angle — e.g. ${m.count ?? 6},${m.fillAngleDeg ?? 360} (current)`;
        return {
          nextState: {
            name: 'ARRAYEDIT',
            step: 1,
            prompt: `ARRAYEDIT (${m.kind}): Enter ${hint}:`,
            options: [],
            points: [],
            entityIds: [selArr.id],
            mode: m.arrayId,
          },
          expectText: true,
        };
      }
      return {
        nextState: {
          name: 'ARRAYEDIT',
          step: 0,
          prompt: 'ARRAYEDIT: Pick any member of an associative array to edit:',
          options: [],
          points: [],
        },
      };
    }

    // --- FR-008: Persistent Selection Toggle ---
    case 'PERSISTSEL': {
      const next = !doc.settings.persistentSelection;
      return {
        nextState: null,
        docPatch: (d) => ({ ...d, settings: { ...d.settings, persistentSelection: next } }),
        logs: [next ? 'PERSISTSEL: Now ON. Objects stay selected after Move, Scale and similar commands.' : 'PERSISTSEL: Now OFF. The selection is cleared after Move, Scale and similar commands.'],
      };
    }

    // --- FR-009: Fast Selection Filters ---
    case 'SELLAYER': {
      const ids = selectByLayer(doc, doc.currentLayer);
      return {
        nextState: null,
        selection: new Set(ids),
        logs: [historyLineCount(ids.length, 'SELLAYER: Selected 1 object on layer "{layer}".', 'SELLAYER: Selected {count} objects on layer "{layer}".', { layer: doc.currentLayer })],
      };
    }
    case 'SELOPENCRV': {
      const ids = selectOpenCurves(doc);
      return {
        nextState: null,
        selection: new Set(ids),
        logs: [historyLineCount(ids.length, 'SELOPENCRV: Selected 1 open curve.', 'SELOPENCRV: Selected {count} open curves.')],
      };
    }
    case 'SELCLOSED': {
      const ids = selectClosedCurves(doc);
      return {
        nextState: null,
        selection: new Set(ids),
        logs: [historyLineCount(ids.length, 'SELCLOSED: Selected 1 closed curve.', 'SELCLOSED: Selected {count} closed curves.')],
      };
    }
    case 'SELDUPLICATES': {
      const ids = selectDuplicateEntities(doc);
      return {
        nextState: null,
        selection: new Set(ids),
        logs: [historyLineCount(ids.length, 'SELDUPLICATES: Selected 1 duplicate object.', 'SELDUPLICATES: Selected {count} duplicate objects.')],
      };
    }
    case 'SELZERO': {
      const ids = selectZeroLengthEntities(doc);
      return {
        nextState: null,
        selection: new Set(ids),
        logs: [historyLineCount(ids.length, 'SELZERO: Selected 1 zero-length degenerate object.', 'SELZERO: Selected {count} zero-length degenerate objects.')],
      };
    }

    // --- FR-012: Granular Undo Toggle ---
    case 'GRANULARUNDO': {
      const next = !(doc.settings.granularUndo ?? true);
      return {
        nextState: null,
        docPatch: (d) => ({ ...d, settings: { ...d.settings, granularUndo: next } }),
        logs: [next ? 'GRANULARUNDO: Now ON. Undo and Redo change only the drawing and keep your view, current layer and object snap.' : 'GRANULARUNDO: Now OFF. Undo and Redo also bring back the view, current layer and object snap.'],
      };
    }

    // --- FR-014: HPGAPTOL & Leak Diagnostics ---
    case 'HPGAPTOL':
      return {
        nextState: {
          name: 'HPGAPTOL',
          step: 0,
          prompt: `HPGAPTOL: Enter hatch boundary gap tolerance <${doc.settings.hatchGapTolerance ?? 0}>:`,
          options: [
            { label: '0 (Strict)', keyword: '0' },
            { label: '0.5', keyword: '0.5' },
            { label: '2.0', keyword: '2' },
          ],
          points: [],
        },
      };
    case 'HATCHLEAKS': {
      const hasSel = selectedIds.size > 0;
      const gaps = diagnoseHatchBoundaryGaps(doc, { selectedIds: hasSel ? selectedIds : undefined });
      const unit = doc.settings.units || 'mm';
      if (gaps.length === 0) {
        const msg = hasSel
          ? historyLine('No boundary gaps found in the selection.')
          : historyLine('No boundary gaps found — all contours are closed.');
        const logLine = hasSel
          ? historyLine('HATCHLEAKS: No boundary gaps found in the selection.')
          : historyLine('HATCHLEAKS: No boundary gaps found — all contours are closed.');
        return {
          nextState: null,
          executed: true,
          logs: [logLine],
          outcome: {
            cmd: 'HATCHLEAKS',
            summary: msg,
            tone: 'success',
            scope: hasSel ? 'selection' : 'drawing',
            zero: true,
          },
        };
      }
      const maxSize = gaps[0].size;
      const minSize = gaps[gaps.length - 1].size;
      const maxText = formatGapDistance(maxSize, unit);
      const minNum = formatGapNumber(minSize, unit);
      const maxNum = formatGapNumber(maxSize, unit);
      const summary =
        gaps.length === 1
          ? historyLine('1 boundary gap found ({size}).', { size: maxText })
          : minNum === maxNum
            ? historyLine('{count} boundary gaps found ({size}).', { count: gaps.length, size: maxText })
            : historyLine('{count} boundary gaps found ({min}–{max} {unit}).', {
                count: gaps.length,
                min: minNum,
                max: maxNum,
                unit,
              });
      const logLine =
        gaps.length === 1
          ? historyLine('HATCHLEAKS: 1 boundary gap found ({size}).', { size: maxText })
          : minNum === maxNum
            ? historyLine('HATCHLEAKS: {count} boundary gaps found ({size}).', { count: gaps.length, size: maxText })
            : historyLine('HATCHLEAKS: {count} boundary gaps found ({min}–{max} {unit}).', {
                count: gaps.length,
                min: minNum,
                max: maxNum,
                unit,
              });
      return {
        nextState: null,
        executed: true,
        logs: [logLine],
        outcome: {
          cmd: 'HATCHLEAKS',
          summary,
          tone: 'warn',
          scope: hasSel ? 'selection' : 'drawing',
          persistent: true,
          gapPoints: gaps.map((g) => g.point),
          boundaryGaps: gaps,
        },
      };
    }

    // --- FR-015: Section & Graphic Styles ---
    case 'SECTIONSTYLE':
      // Focused Section Styles tab in Annotate › Styles & CTB (not the shared CNC/Block studio).
      return {
        nextState: null,
        openDialog: 'styles',
        dialogTab: 'section',
        ...(selectedIds.size > 0 ? { selection: new Set(selectedIds) } : {}),
        logs: [historyLineCount(selectedIds.size,
          'SECTIONSTYLE: Section styles — 1 object selected for assignment.', 'SECTIONSTYLE: Section styles — {count} objects selected for assignment.')],
      };

    // --- FR-019: Parametric DOF Analysis ---
    case 'DOFCHECK': {
      const dof = analyzeParametricDof(doc);
      if ((doc.constraints?.length ?? 0) === 0) {
        return { nextState: null, logs: [historyLine('DOFCHECK: {message}', { message: paramMsg('dofNone') })] };
      }
      // Name WHICH objects are under/over-defined and mark them on the canvas (DOF colours are switched on).
      const byId = new Map(doc.entities.map((e) => [e.id, e]));
      const listOf = (ids: readonly string[]) => {
        const names = ids.slice(0, 6).map((id) => describeEntity(byId.get(id), undefined, doc.settings.precision));
        return ids.length > 6 ? `${names.join(', ')} … (+${ids.length - 6})` : names.join(', ');
      };
      const logs = [
        `DOFCHECK: ${paramMsg('dofSummary', {
          full: dof.fullyConstrainedIds.length,
          under: dof.underConstrainedIds.length,
          over: dof.overConstrainedIds.length,
        })}`,
      ];
      if (dof.overConstrainedIds.length > 0) logs.push(`DOFCHECK: ${paramMsg('dofOver', { list: listOf(dof.overConstrainedIds) })}`);
      if (dof.underConstrainedIds.length > 0) logs.push(`DOFCHECK: ${paramMsg('dofUnder', { list: listOf(dof.underConstrainedIds) })}`);
      const mark = dof.overConstrainedIds.length > 0 ? dof.overConstrainedIds : dof.underConstrainedIds;
      if (mark.length > 0) {
        logs.push(
          `DOFCHECK: ${paramMsg('dofMarked', {
            what: dof.overConstrainedIds.length > 0 ? paramMsg('dofWhatOver') : paramMsg('dofWhatUnder'),
          })}`,
        );
      }
      logs.push(`DOFCHECK: ${paramMsg('dofLegend')}`);
      // Do not select automatically: selection colour would hide the red/blue DOF colours and replace the user's
      // selection (a later DELCONSTRAINT would act on it). Offer explicit "Select …" chips instead.
      const options = [
        ...(dof.overConstrainedIds.length > 0 ? [{ label: paramMsg('dofSelOver', { n: dof.overConstrainedIds.length }), keyword: 'OVER' }] : []),
        ...(dof.underConstrainedIds.length > 0 ? [{ label: paramMsg('dofSelUnder', { n: dof.underConstrainedIds.length }), keyword: 'UNDER' }] : []),
        { label: paramMsg('dofDone'), keyword: 'DONE' },
      ];
      return {
        nextState:
          mark.length > 0
            ? {
                name: 'DOFCHECK',
                step: 1,
                prompt: paramMsg('dofPrompt'),
                options,
                points: [],
                pendingText: JSON.stringify({ over: dof.overConstrainedIds, under: dof.underConstrainedIds }),
              }
            : null,
        docPatch: (d) => ({ ...d, settings: { ...d.settings, showConstraints: true } }),
        logs,
      };
    }

    // --- FR-020: Auto-Space Colliding Dimensions ---
    case 'SMARTDIM':
      return startSmartDim(doc, selectedIds);
    case 'DIMAUTOSPACE':
      return startDimAutoSpace(doc, selectedIds);

    // --- FR-021: Auto-Numbering (TCOUNT) ---
    case 'TCOUNT':
      return startTcount(doc, selectedIds);

    // --- FR-022: Bidirectional Live Worksheet (Insert / Refresh / Edit) ---
    case 'WORKSHEET':
      return startWorksheet(doc, selectedIds);

    // --- FR-023: Single-Line Stroke Font Explode ---
    case 'STROKEFONT':
      return startStrokeFont(doc, selectedIds);

    // --- FR-024: Seamless Unit Switcher ---
    case 'UNITSWITCH':
      return {
        nextState: {
          name: 'UNITSWITCH',
          step: 0,
          prompt: `UNITSWITCH (current: ${doc.settings.units}): Choose target unit [mm/cm/m/in/ft]:`,
          options: [
            { label: 'mm', keyword: 'MM' },
            { label: 'cm', keyword: 'CM' },
            { label: 'm', keyword: 'M' },
            { label: 'in (Imperial)', keyword: 'IN' },
            { label: 'ft (Imperial)', keyword: 'FT' },
          ],
          points: [],
        },
      };

    // --- FR-029: Per-Viewport Layer Override ---
    case 'VPLAYER': {
      const layout = doc.layouts.find((l) => l.id === doc.activeSpace);
      const viewports = layout?.viewports ?? [];
      if (!layout || viewports.length === 0) {
        return { nextState: null, logs: ['VPLAYER: Switch to a Paper Space layout with a viewport first.'] };
      }
      if (viewports.length > 1) {
        return {
          nextState: {
            name: 'VPLAYER',
            step: 0,
            prompt: `VPLAYER (Layout ${layout.name}): Select viewport index [1-${viewports.length}]:`,
            options: viewports.map((_, idx) => ({ label: `VP ${idx + 1}`, keyword: String(idx + 1) })),
            points: [],
            entityIds: [layout.id],
          },
          expectText: true,
        };
      }
      return {
        nextState: {
          name: 'VPLAYER',
          step: 1,
          prompt: `VPLAYER (Layout ${layout.name}, VP 1): Enter layerName,color[,hide|show|reset] (e.g. "WALLS,#ef4444" or "DIM,,hide"):`,
          options: [
            { label: 'Reset Layer 0', keyword: '0,,reset' },
          ],
          points: [],
          entityIds: [layout.id, viewports[0].id],
        },
        expectText: true,
      };
    }

    // --- FR-030/031/033/040/043: Export & Import Actions ---
    case 'DWGOUTMODERN':
      return { nextState: null, exportAction: 'dwgModern', logs: ['DWGOUTMODERN: Exporting DWG (R2000 AC1015 binary + companion AC1015 DXF)...'] };
    case 'SVGIMPORT':
      return { nextState: null, exportAction: 'svgImport', logs: ['SVGIMPORT: Choose a vector .svg file to import into editable 2D CAD geometry...'] };
    case 'AIIMPORT':
      return { nextState: null, exportAction: 'aiImport', logs: ['AIIMPORT: Choose an Adobe Illustrator (.ai) file to import into editable 2D CAD geometry...'] };
    case 'AILASER':
      return {
        nextState: null,
        openDialog: 'aiToLaser',
        logs: [
          selectedIds.size > 0
            ? historyLineCount(selectedIds.size,
              'AILASER: Preparing 1 selected object in Laser Studio — review before/after, then Apply or Save.',
              'AILASER: Preparing {count} selected objects in Laser Studio — review before/after, then Apply or Save.')
            : 'AILASER: Opened Laser Studio — drop .dxf/.ai/.svg/.pdf files or review the current drawing, then Apply or Save.',
        ],
      };
    case 'LASERHEAL':
      return {
        nextState: null,
        openDialog: 'aiToLaser',
        logs: ['LASERHEAL: Opened Laser Studio with the Laser-Heal action plan — review the plan, then Apply plan to drawing.'],
      };
    case 'SAVEGIT':
      return { nextState: null, exportAction: 'saveCanonicalGit', logs: ['SAVEGIT: Saving deterministic Git-friendly canonical .f2d file...'] };
    case 'GCODEOUT':
      return { nextState: null, openDialog: 'camStudio', logs: ['GCODEOUT: Opened CNC / CAM Studio (clean geometry → dog-bones → kerf → G-code).'] };
    case 'SHAREVIEWER':
      return { nextState: null, exportAction: 'shareViewer', logs: ['SHAREVIEWER: Exporting standalone offline HTML redline review viewer...'] };
    case 'IMPORTREDLINES':
      return { nextState: null, exportAction: 'importRedlines', logs: ['IMPORTREDLINES: Choose the .json file your reviewer saved.'] };

    // --- FR-032: 2-Point Calibration & Curve Simplification ---
    case 'CALIBRATE':
      return {
        nextState: {
          name: 'CALIBRATE',
          step: 0,
          prompt: 'CALIBRATE: Pick first reference point on imported PDF/image/selection:',
          options: [],
          points: [],
          entityIds: selectedIds.size > 0 ? [...selectedIds] : undefined,
        },
      };
    case 'SIMPLIFYCURVES': {
      const ids = selectedIds.size > 0 ? [...selectedIds] : undefined;
      const res = simplifyImportedMicroSegments(doc, ids, 0.05);
      return {
        nextState: null,
        docPatch: res.simplifiedCount > 0 ? (d) => simplifyImportedMicroSegments(d, ids, 0.05).doc : undefined,
        pushUndo: res.simplifiedCount > 0,
        logs: [historyLineCount(res.simplifiedCount,
          'SIMPLIFYCURVES: Simplified 1 polyline, saved {vertices}.', 'SIMPLIFYCURVES: Simplified {count} polylines, saved {vertices}.', {
            vertices: historyCount(res.verticesSaved, '1 micro-vertex', '{count} micro-vertices'),
          })],
      };
    }

    case 'NEST':
      return { nextState: null, openDialog: 'nesting', logs: ['NEST: Opened 2D True-Shape Nesting Studio.'] };
    case 'NESTREMNANT':
      return startNestRemnant(doc, selectedIds);
    case 'UNFOLD':
      return { nextState: null, openDialog: 'unfold' };
    case 'FINGERBOX':
      return {
        nextState: null,
        openDialog: 'fingerBox',
        logs: ['FINGERBOX: Opened the finger-joint box generator — enter the size, material and kerf, then Place on Canvas.'],
      };
    case 'LASERCLEAN':
      return {
        nextState: null,
        openDialog: 'laserClean',
        logs: [
          selectedIds.size > 0
            ? `LASERCLEAN: Cleaning ${selectedIds.size} selected object(s) — review before/after, then Apply or Save.`
            : 'LASERCLEAN: Opened DXF Laser Cleanup — add files or review the current drawing, then Save.',
        ],
      };
    // --- FR-042 / FR-044: Smart wall openings, room tags & electrical wires (symbolDomainCommands.ts) ---
    case 'WALLOPENING':
    case 'ROOMTAG':
    case 'MAKERAIL':
    case 'WIRECONNECT':
    case 'AUTOWIRENUM':
    case 'WIREREPORT':
      return startSymbolDomainCommand(cmd, doc, selectedIds);

    // --- FR-045: Sandboxed JS Plugin Console ---
    case 'JSRUN':
      return { nextState: null, openDialog: 'scripting', dialogTab: 'js', logs: ['JSRUN: Opened the JavaScript macro console.'] };

    // --- FR-046: Comprehensive Pre-Export Drawing Audit (Pure Core, Zero AI Dependency) ---
    case 'PREEXPORTAUDIT': {
      // Read-only check; the dialog lists each finding with "Select & zoom" and a fix button (AGENTS.md §7.3).
      const cats = getPreExportCheck(doc);
      const n = (k: string) => cats.find((c) => c.key === k)?.count ?? 0;
      return {
        nextState: null,
        executed: true,
        openDialog: 'preflight',
        logs: [
          historyLine('PREEXPORTAUDIT: {counts}.', {
            counts: historyJoin([
              historyCount(n('database'), '1 drawing error', '{count} drawing errors'),
              historyCount(n('zeroLength'), '1 zero-length object', '{count} zero-length objects'),
              historyCount(n('zDrift'), '1 object with height (Z)', '{count} objects with height (Z)'),
              historyCount(n('openEnds'), '1 loose line end', '{count} loose line ends'),
              historyCount(n('doublePaths'), '1 double path', '{count} double paths'),
              historyCount(n('dimOverlap'), '1 overlapping dimension text', '{count} overlapping dimension texts'),
              ...(n('unlinkedDims') > 0 ? [historyCount(n('unlinkedDims'), '1 dimension left behind', '{count} dimensions left behind')] : []),
              historyCount(n('stackedBlocks'), '1 stacked block copy', '{count} stacked block copies'),
              historyCount(n('hidden'), '1 hidden or non-printing object', '{count} hidden or non-printing objects'),
            ]),
          }),
        ],
      };
    }

    default:
      return null;
  }
}

function mstretchWindowsFromClicks(clicks: readonly Point2D[]): BBox[] {
  const windows: BBox[] = [];
  for (let i = 0; i + 1 < clicks.length; i += 2) {
    windows.push(bboxFromRect(clicks[i], clicks[i + 1]));
  }
  return windows;
}

export function tryHandleV4CommandPoint(
  state: ActiveCommandState,
  worldPt: Point2D,
  doc: CadDocument,
  pickTol: number,
  pointMeta?: CommandPointMeta,
): CommandActionResult | null {
  const camPt = tryHandleCamCommandPoint(state, worldPt, doc);
  if (camPt) return camPt;
  const remnantPt = handleNestRemnantPoint(state, worldPt, doc, pickTol);
  if (remnantPt) return remnantPt;
  switch (state.name) {
    case 'SYMOFFSET': {
      const ent = pickBestEntity(doc, worldPt, pickTol);
      if (!ent) return { nextState: state, logs: ['SYMOFFSET: No entity picked — click a line, polyline, or circle.'] };
      const distVal = state.numbers?.[0] ?? doc.settings.offsetDist;
      const closeMode = (state.mode?.toLowerCase() ?? 'none') as 'none' | 'line' | 'arc';
      const res = offsetEntitySymmetricDetailed(ent, distVal, closeMode, doc);
      if (res.status === 'self-intersecting') {
        return { nextState: state, logs: ['SYMOFFSET: Source shape crosses itself — offset skipped.'] };
      }
      if (res.status === 'no-room') {
        const summary = 'SYMOFFSET: No room left on either side at this distance.';
        return { nextState: state, logs: [summary], outcome: { cmd: 'SYMOFFSET', summary, tone: 'warn' } };
      }
      const created = res.entities;
      if (created.length === 0) return { nextState: state, logs: ['SYMOFFSET: Selected object cannot be symmetrically offset.'] };
      let warning: string | undefined;
      if (res.status === 'partial') {
        warning =
          res.omittedSide === 'inward'
            ? historyLineCount(
                created.length,
                'SYMOFFSET: Created 1 outward object at {distance} — inward side has no room at this distance.',
                'SYMOFFSET: Created {count} outward objects at {distance} — inward side has no room at this distance.',
                { distance: distVal },
              )
            : historyLineCount(
                created.length,
                'SYMOFFSET: Created 1 object on one side at {distance} — the other side has no room at this distance.',
                'SYMOFFSET: Created {count} objects on one side at {distance} — the other side has no room at this distance.',
                { distance: distVal },
              );
      } else if (res.split) {
        const values = { count: res.split.parts, distance: distVal };
        switch (res.split.side) {
          case 'inward': warning = historyLine('SYMOFFSET: The inward offset split into {count} parts at {distance}.', values); break;
          case 'outward': warning = historyLine('SYMOFFSET: The outward offset split into {count} parts at {distance}.', values); break;
          case 'one': warning = historyLine('SYMOFFSET: One side split into {count} parts at {distance}.', values); break;
          case 'both': warning = historyLine('SYMOFFSET: Both sides split at {distance} ({count} parts in total).', values); break;
        }
      }
      return {
        nextState: { ...state, prompt: symOffsetPrompt(distVal, state.mode, true) },
        docPatch: (d) => ({ ...d, entities: [...d.entities, ...created] }),
        pushUndo: true,
        ...(warning ? { outcome: { cmd: 'SYMOFFSET', summary: warning, tone: 'warn' as const } } : {}),
        logs: [warning ?? historyLineCount(created.length,
          'SYMOFFSET: Created 1 object at ±{distance}. Click another line, or press Enter / Esc to finish.',
          'SYMOFFSET: Created {count} objects at ±{distance}. Click another line, or press Enter / Esc to finish.', { distance: distVal })],
      };
    }

    case 'MIDLINE': {
      if (state.step === 0) {
        return {
          nextState: { ...state, step: 1, points: [worldPt], basePoint: worldPt, prompt: 'MIDLINE: Specify one endpoint (mirrored symmetrically across center):' },
        };
      }
      const line = createMidpointLineEntity(state.points[0], worldPt, doc);
      if (!line) return { nextState: state, logs: ['MIDLINE: Endpoint cannot equal midpoint.'] };
      return {
        nextState: null,
        docPatch: (d) => ({ ...d, entities: [...d.entities, line] }),
        pushUndo: true,
        logs: [historyLine('MIDLINE: Created symmetric line (total length {length}).', { length: (dist(line.p1, line.p2)).toFixed(2) })],
      };
    }

    case 'SLOT': {
      if (state.mode === 'WAIT_W' || state.mode === 'WAIT_W_ARC') {
        return { nextState: state, logs: ['SLOT: Enter a positive width before picking the next point.'] };
      }
      const width = state.numbers?.[0] ?? 10;
      if (state.mode === 'ARC') {
        if (state.step === 0) {
          return {
            nextState: { ...state, step: 1, points: [worldPt], basePoint: worldPt, prompt: slotPrompt('ARC', width, 1) },
          };
        }
        if (state.step === 1) {
          if (!validSlotRadius(dist(state.points[0], worldPt), width)) {
            return { nextState: state, logs: [historyLine('SLOT (Arc): Radius must exceed half slot width ({half}).', { half: (width * 0.5).toFixed(2) })] };
          }
          return {
            nextState: { ...state, step: 2, points: [...state.points, worldPt], basePoint: state.points[0], prompt: slotPrompt('ARC', width, 2) },
          };
        }
        const arcCenter = state.points[0];
        const midRadius = dist(arcCenter, state.points[1]);
        const startAngle = angleBetweenPoints(arcCenter, state.points[1]);
        const endAngle = angleBetweenPoints(arcCenter, worldPt);
        const slot = createSlotEntity({ kind: 'arc', arcCenter, midRadius, startAngle, endAngle, width }, doc);
        if (!slot) return { nextState: state, logs: ['SLOT (Arc): Invalid arc slot geometry.'] };
        return {
          nextState: null,
          docPatch: (d) => ({ ...d, settings: { ...d.settings, slotWidth: width }, entities: [...d.entities, slot] }),
          pushUndo: true,
          logs: [historyLine('SLOT: Created curved arc slot (R={radius}, width {width}).', { radius: midRadius.toFixed(2), width })],
        };
      }
      if (state.step === 0) {
        return {
          nextState: { ...state, step: 1, points: [worldPt], basePoint: worldPt, prompt: slotPrompt('STRAIGHT', width, 1) },
        };
      }
      const slot = createSlotEntity({ kind: 'straight', center1: state.points[0], center2: worldPt, width }, doc);
      if (!slot) return { nextState: state, logs: ['SLOT: Invalid slot centers or width.'] };
      return {
        nextState: null,
        docPatch: (d) => ({ ...d, settings: { ...d.settings, slotWidth: width }, entities: [...d.entities, slot] }),
        pushUndo: true,
        logs: [historyLine('SLOT: Created parametric slot (width {width}).', { width })],
      };
    }

    case 'RESTORECORNER': {
      const ent = pickBestEntity(doc, worldPt, pickTol, (e) => (e.type === 'arc' || e.type === 'line') && Boolean(e.filletMemory));
      if (!ent) return { nextState: state, logs: ['RESTORECORNER: Pick a fillet arc or chamfer line that can be restored.'] };
      const resolvePairFast = (a: CadEntity, b: CadEntity, inc: boolean): [number, number] =>
        resolveCoincidentPointIndices(a, b, undefined, undefined, undefined, inc);
      const check = restoreFilletOrChamferCorner(doc, ent.id, resolvePairFast);
      if (check.invalidMemory) {
        return { nextState: state, logs: [RESTORECORNER_STALE_MEMORY_MSG] };
      }
      if (check.blockedByLock && check.lockedSplit) {
        return lockedRefusalV4(state, 'RESTORECORNER', check.lockedSplit);
      }
      if (check.blockedByFix) {
        return {
          nextState: null,
          logs: ['RESTORECORNER: Parametric FIX constraint prevents restoring anchored corner.'],
        };
      }
      if (check.restored && (ent.type === 'arc' || ent.type === 'line') && ent.filletMemory) {
        const touched = [ent.filletMemory.line1Id, ent.filletMemory.line2Id];
        if (curveEditPreflightFails(doc, check.doc, touched)) {
          return {
            nextState: null,
            logs: ['RESTORECORNER: Rejected because retained parametric constraints could not be satisfied.'],
          };
        }
      }
      return {
        nextState: null,
        docPatch: check.restored ? (d) => restoreFilletOrChamferCorner(d, ent.id, resolvePairFast).doc : undefined,
        pushUndo: check.restored,
        logs: [check.restored ? 'RESTORECORNER: Sharp corner restored.' : 'RESTORECORNER: Original source lines missing.'],
      };
    }

    case 'FILLETRAD': {
      if (state.step === 0) {
        const ent = pickBestEntity(doc, worldPt, pickTol, (e) => e.type === 'arc' && e.filletMemory?.kind === 'fillet');
        if (!ent) return { nextState: state, logs: ['FILLETRAD: Pick a remembered smart fillet arc.'] };
        const valid = resolveValidFilletMemory(doc, ent);
        if (!valid) {
          return { nextState: state, logs: [FILLETRAD_STALE_MEMORY_MSG] };
        }
        const lockedSplit = filletMemoryLockedSplit(doc, ent, valid.line1, valid.line2);
        if (lockedSplit.locked.length > 0) {
          return lockedRefusalV4(state, 'FILLETRAD', lockedSplit);
        }
        return {
          nextState: { ...state, step: 1, entityIds: [ent.id], prompt: 'FILLETRAD: Enter new fillet radius:' },
        };
      }
      return { nextState: state };
    }

    case 'ARRAYEDIT': {
      if (state.step === 0) {
        const ent = pickBestEntity(doc, worldPt, pickTol, (e) => Boolean(e.arrayMeta));
        if (!ent || !ent.arrayMeta) return { nextState: state, logs: ['ARRAYEDIT: Pick a member of an associative array.'] };
        const m = ent.arrayMeta;
        return {
          nextState: {
            ...state,
            step: 1,
            entityIds: [ent.id],
            mode: m.arrayId,
            prompt:
              m.kind === 'rect'
                ? `ARRAYEDIT (rectangular): Enter rows,columns,row spacing,column spacing — e.g. ${m.rows ?? 2},${m.cols ?? 2},${m.rowSpacing ?? 20},${m.colSpacing ?? 20}:`
                : `ARRAYEDIT (${m.kind}): Enter count,fill angle — e.g. ${m.count ?? 6},${m.fillAngleDeg ?? 360}:`,
          },
          expectText: true,
        };
      }
      return { nextState: state };
    }

    case 'MSTRETCH': {
      if (state.mode === 'WINDOWS') {
        const prevClicks = state.clickPoints ?? [];
        const clicks =
          prevClicks.length % 2 === 0 && pointMeta?.selectBoxTo
            ? [...prevClicks, worldPt, pointMeta.selectBoxTo]
            : [...prevClicks, worldPt];
        const winCount = Math.floor(clicks.length / 2);
        const windows = mstretchWindowsFromClicks(clicks);
        const affectedIds = findStretchAffectedIds(doc, windows);
        const prompt =
          clicks.length % 2 === 1
            ? `MSTRETCH: Specify opposite corner of crossing window #${winCount + 1}:`
            : `MSTRETCH (${winCount} window(s), ${affectedIds.length} object(s)): Specify corner of window #${winCount + 1} or press Enter/DONE to move:`;
        return {
          nextState: { ...state, clickPoints: clicks, entityIds: affectedIds, prompt },
          ...(clicks.length % 2 === 0 ? { selection: new Set(affectedIds) } : {}),
        };
      }
      if (state.step === 0) {
        return { nextState: { ...state, step: 1, points: [worldPt], basePoint: worldPt, prompt: 'MSTRETCH: Specify displacement destination point:' } };
      }
      const windows = mstretchWindowsFromClicks(state.clickPoints ?? []);
      const delta = pt(worldPt.x - state.points[0].x, worldPt.y - state.points[0].y);
      const affectedIds =
        state.entityIds && state.entityIds.length > 0 ? state.entityIds : findStretchAffectedIds(doc, windows);
      const check = multiWindowStretch(doc, windows, delta);
      return {
        nextState: null,
        docPatch: check.stretchedCount > 0 ? (d) => trackUnlinkedDimensionsInPatch(d, multiWindowStretch(d, windows, delta).doc, 'STRETCH') : undefined,
        pushUndo: check.stretchedCount > 0,
        selection: doc.settings.persistentSelection ? new Set(affectedIds) : new Set(),
        logs: [historyLineCount(check.stretchedCount, 'MSTRETCH: Stretched 1 object across {windows}.', 'MSTRETCH: Stretched {count} objects across {windows}.', {
          windows: historyCount(windows.length, '1 window', '{count} windows'),
        })],
      };
    }

    case 'WORKSHEET':
      return handleWorksheetPoint(state, worldPt, doc);

    case 'CALIBRATE': {
      if (state.step === 0) {
        return { nextState: { ...state, step: 1, points: [worldPt], basePoint: worldPt, prompt: 'CALIBRATE: Pick second reference point:' } };
      }
      if (state.step === 1) {
        const measured = dist(state.points[0], worldPt);
        return {
          nextState: {
            ...state,
            step: 2,
            points: [...state.points, worldPt],
            prompt: `CALIBRATE (measured ${measured.toFixed(3)}): Enter true target distance:`,
          },
        };
      }
      return { nextState: state };
    }

    case 'WALLOPENING':
    case 'ROOMTAG':
    case 'MAKERAIL':
    case 'WIRECONNECT':
    case 'WIREREPORT':
      return handleSymbolDomainPoint(state, worldPt, doc, pickTol);

    default:
      return null;
  }
}

export function tryHandleV4CommandInput(
  state: ActiveCommandState,
  rawInput: string,
  doc: CadDocument,
): CommandActionResult | null {
  const camIn = tryHandleCamCommandInput(state, rawInput, doc);
  if (camIn) return camIn;
  const remnantIn = handleNestRemnantInput(state, rawInput);
  if (remnantIn) return remnantIn;
  const domainIn = handleSymbolDomainInput(state, rawInput, doc);
  if (domainIn) return domainIn;
  const up = rawInput.trim().toUpperCase();

  switch (state.name) {
    case 'DOFCHECK': {
      let lists: { over: string[]; under: string[] } = { over: [], under: [] };
      try {
        lists = state.pendingText ? JSON.parse(state.pendingText) : lists;
      } catch {
        /* keep empty */
      }
      if (up === 'OVER' || up === 'UNDER') {
        const ids = (up === 'OVER' ? lists.over : lists.under).filter((id) => doc.entities.some((e) => e.id === id));
        return { nextState: null, selection: new Set(ids) };
      }
      return { nextState: null };
    }
    case 'SYMOFFSET': {
      const curDist = state.numbers?.[0] ?? doc.settings.offsetDist;
      if (up === 'LINE' || up === 'ARC' || up === 'NONE') {
        return {
          nextState: { ...state, mode: up, prompt: symOffsetPrompt(curDist, up, false) },
          logs: [up === 'NONE' ? 'SYMOFFSET: Ends set to open. Click the line to offset.'
            : up === 'LINE' ? 'SYMOFFSET: Ends set to straight caps. Click the line to offset.' : 'SYMOFFSET: Ends set to round caps. Click the line to offset.'],
        };
      }
      const trimmedSym = rawInput.trim();
      if (!trimmedSym) return { nextState: null, logs: ['SYMOFFSET finished.'] };
      const val = parseCommandNumber(trimmedSym) ?? NaN;
      if (Number.isFinite(val) && val > 0) {
        return {
          nextState: { ...state, numbers: [val], prompt: symOffsetPrompt(val, state.mode, false) },
          logs: [historyLine('SYMOFFSET: Distance set to {distance} to each side. Click the line to offset.', { distance: val })],
        };
      }
      return null;
    }

    case 'SLOT': {
      if (up === 'W') {
        const arc = state.mode === 'ARC' || state.mode === 'WAIT_W_ARC';
        return { nextState: { ...state, mode: arc ? 'WAIT_W_ARC' : 'WAIT_W', prompt: 'SLOT: Enter slot width:' } };
      }
      if (up === 'A' || up === 'ARC') return { nextState: restartSlot(state, 'ARC') };
      if (up === 'S' || up === 'STRAIGHT') return { nextState: restartSlot(state, 'STRAIGHT') };
      if (state.mode === 'WAIT_W' || state.mode === 'WAIT_W_ARC') {
        const w = parseCommandNumber(rawInput.trim()) ?? NaN;
        if (!Number.isFinite(w) || w <= 0) return { nextState: state, logs: ['SLOT: Enter a positive width.'] };
        const mode = state.mode === 'WAIT_W_ARC' ? 'ARC' : 'STRAIGHT';
        if (mode === 'ARC' && state.points.length >= 2 && !validSlotRadius(dist(state.points[0], state.points[1]), w)) {
          return { nextState: state, logs: ['SLOT: Enter a smaller width so half the width fits inside the picked radius.'] };
        }
        return { nextState: { ...state, mode, numbers: [w], prompt: slotPrompt(mode, w, state.step) } };
      }
      return null;
    }

    case 'SLOTEQUAL': {
      const w = parseCommandNumber(rawInput.trim()) ?? NaN;
      if (!(w > 0) || !state.entityIds) return { nextState: state, logs: ['SLOTEQUAL: Enter a positive width.'] };
      const ids = state.entityIds;
      const check = equalizeSlotEntities(doc, ids, w);
      return {
        nextState: null,
        docPatch: check.updatedCount > 0 ? (d) => equalizeSlotEntities(d, ids, w).doc : undefined,
        pushUndo: check.updatedCount > 0,
        logs: [historyLineCount(check.updatedCount, 'SLOTEQUAL: Equalized 1 slot to width {width}.', 'SLOTEQUAL: Equalized {count} slots to width {width}.', { width: w })],
      };
    }

    case 'FILLETRAD': {
      if (state.step === 0) {
        const trimmed = rawInput.trim();
        if (trimmed === '') return null;
        const r = parseCommandNumber(trimmed);
        if (r === null || !Number.isFinite(r) || r < 0) {
          return { nextState: state, logs: ['FILLETRAD: Type a radius (0 or more) for the next FILLET, or pick a fillet arc.'] };
        }
        return {
          nextState: null,
          docPatch: (d) => ({ ...d, settings: { ...d.settings, filletRadius: r } }),
          logs: [historyLine('FILLETRAD: The next FILLET uses radius {radius}. No arc was changed.', { radius: r })],
        };
      }
      if (state.step === 1 && state.entityIds?.[0]) {
        const trimmed = rawInput.trim();
        const parsedR = trimmed === '' ? null : parseCommandNumber(trimmed);
        const newR = parsedR === null ? Number.NaN : parsedR;
        if (!Number.isFinite(newR) || newR < 0) return { nextState: state, logs: ['FILLETRAD: Enter a non-negative radius.'] };
        const fid = state.entityIds[0];
        const picked = doc.entities.find((x) => x.id === fid);
        const oldRadius = picked?.type === 'arc' ? Number(picked.radius.toFixed(6)) : undefined;
        const resolvePairFast = (a: CadEntity, b: CadEntity, inc: boolean): [number, number] =>
          resolveCoincidentPointIndices(a, b, undefined, undefined, undefined, inc);
        const check = updateSmartFilletRadius(doc, fid, newR, resolvePairFast);
        if (check.invalidMemory) {
          return { nextState: null, logs: [FILLETRAD_STALE_MEMORY_MSG] };
        }
        if (check.blockedByLock && check.lockedSplit) {
          return lockedRefusalV4(null, 'FILLETRAD', check.lockedSplit);
        }
        if (check.blockedByFix) {
          return {
            nextState: null,
            logs: ['FILLETRAD: Parametric FIX constraint prevents editing anchored fillet.'],
          };
        }
        if (check.unchanged) {
          return {
            nextState: null,
            logs: [historyLine('FILLETRAD: Fillet already has radius {radius}.', { radius: newR })],
          };
        }
        if (check.updated) {
          const targetEnt = doc.entities.find((x) => x.id === fid);
          const mem = targetEnt?.type === 'arc' ? targetEnt.filletMemory : undefined;
          const touched = mem ? [fid, mem.line1Id, mem.line2Id] : [fid];
          if (curveEditPreflightFails(doc, check.doc, touched)) {
            return {
              nextState: null,
              logs: ['FILLETRAD: Rejected because retained parametric constraints could not be satisfied.'],
            };
          }
        }
        return {
          nextState: null,
          docPatch: check.updated ? (d) => updateSmartFilletRadius(d, fid, newR, resolvePairFast).doc : undefined,
          pushUndo: check.updated,
          // Say what changed: this arc only, not the radius of the next FILLET (K6, tegn-pline-ellipse-01).
          logs: [check.updated
            ? historyLine('FILLETRAD: The picked arc now has radius {radius} (was {old}). The next FILLET still uses {next}.', {
              radius: newR, old: oldRadius ?? newR, next: doc.settings.filletRadius,
            })
            : 'FILLETRAD: Could not rebuild fillet with that radius.'],
        };
      }
      return null;
    }

    case 'ARRAYEDIT': {
      if (state.step === 1 && state.mode) {
        const arrayId = state.mode;
        const member = doc.entities.find((e) => e.arrayMeta?.arrayId === arrayId);
        if (!member?.arrayMeta) return { nextState: null, logs: ['ARRAYEDIT: Array not found.'] };
        const nums = rawInput.trim().split(/[\s,]+/).map(Number).filter((n) => Number.isFinite(n));
        if (nums.length === 0) return { nextState: state, logs: ['ARRAYEDIT: Enter numeric array parameters.'] };
        const patch =
          member.arrayMeta.kind === 'rect'
            ? {
                ...(nums[0] !== undefined ? { rows: Math.max(1, Math.round(nums[0])) } : {}),
                ...(nums[1] !== undefined ? { cols: Math.max(1, Math.round(nums[1])) } : {}),
                ...(nums[2] !== undefined ? { rowSpacing: nums[2] } : {}),
                ...(nums[3] !== undefined ? { colSpacing: nums[3] } : {}),
              }
            : {
                ...(nums[0] !== undefined ? { count: Math.max(2, Math.round(nums[0])) } : {}),
                ...(nums[1] !== undefined ? { fillAngleDeg: nums[1] } : {}),
              };
        const check = updateAssociativeArray(doc, arrayId, patch);
        return {
          nextState: null,
          docPatch: check.itemCount > 0 && !check.error ? (d) => updateAssociativeArray(d, arrayId, patch).doc : undefined,
          pushUndo: check.itemCount > 0 && !check.error,
          logs: check.error ? [historyLine('ARRAYEDIT: {reason}', { reason: historyPart(check.error) })] : arrayEditLogs(check),
        };
      }
      return null;
    }

    case 'MSTRETCH': {
      if (state.mode === 'WINDOWS' && (up === 'U' || up === 'UNDO')) {
        const clicks = state.clickPoints ?? [];
        if (clicks.length === 0) return { nextState: state, logs: ['MSTRETCH: No window corner to undo.'] };
        const nextClicks = clicks.slice(0, -1);
        const winCount = Math.floor(nextClicks.length / 2);
        const affectedIds = findStretchAffectedIds(doc, mstretchWindowsFromClicks(nextClicks));
        const prompt =
          nextClicks.length % 2 === 1
            ? `MSTRETCH: Specify opposite corner of crossing window #${winCount + 1}:`
            : `MSTRETCH (${winCount} window(s), ${affectedIds.length} object(s)): Specify corner of window #${winCount + 1} or press Enter/DONE to move:`;
        return {
          nextState: { ...state, clickPoints: nextClicks, entityIds: affectedIds, prompt },
          selection: new Set(affectedIds),
          logs: ['MSTRETCH: Undid last crossing window corner.'],
        };
      }
      if (state.mode === 'WINDOWS' && (up === '' || up === 'DONE' || up === 'D')) {
        const windows = mstretchWindowsFromClicks(state.clickPoints ?? []);
        const winCount = windows.length;
        if (winCount === 0) return { nextState: null, selection: new Set(), logs: ['MSTRETCH cancelled (no crossing windows defined).'] };
        const affectedIds = findStretchAffectedIds(doc, windows);
        return {
          nextState: {
            ...state,
            mode: 'MOVE',
            step: 0,
            entityIds: affectedIds,
            prompt: `MSTRETCH (${winCount} windows, ${affectedIds.length} object(s)): Specify base point:`,
          },
          selection: new Set(affectedIds),
        };
      }
      return null;
    }

    case 'HPGAPTOL': {
      const val = parseCommandNumber(rawInput.trim()) ?? NaN;
      if (!Number.isFinite(val) || val < 0) return { nextState: state, logs: ['HPGAPTOL: Enter a non-negative number.'] };
      return {
        nextState: null,
        docPatch: (d) => ({ ...d, settings: { ...d.settings, hatchGapTolerance: val } }),
        logs: [historyLine('HPGAPTOL set to {value}.', { value: val })],
      };
    }

    case 'TCOUNT': {
      const ids = state.entityIds ?? [];
      const trimmedInput = rawInput.trim();
      const upperInput = trimmedInput.toUpperCase();
      if (!trimmedInput.includes(',')) {
        if (upperInput === 'BEFORE' || upperInput === 'PREFIX') {
          return { nextState: buildTcountOptionsState(doc, ids, 'prefix'), expectText: true };
        }
        if (upperInput === 'AFTER' || upperInput === 'SUFFIX') {
          return { nextState: buildTcountOptionsState(doc, ids, 'suffix'), expectText: true };
        }
        if (upperInput === 'REPLACE' || upperInput === 'OVERWRITE') {
          return { nextState: buildTcountOptionsState(doc, ids, 'overwrite'), expectText: true };
        }
      }
      const parts = trimmedInput.split(',');
      const prefix = parts[0] ?? '';
      const start = parts[1] !== undefined && parts[1] !== '' ? Number(parts[1]) : 1;
      const step = parts[2] !== undefined && parts[2] !== '' ? Number(parts[2]) : 1;
      const padZeros = parts[3] !== undefined && parts[3] !== '' ? Number(parts[3]) : 0;
      const suffix = parts[4] ?? '';
      const rawOrder = (parts[5] ?? 'x').trim().toLowerCase();
      const order = rawOrder === 'y' || rawOrder === 'select' ? rawOrder : 'x';
      const rawMode = (parts[6] ?? '').trim().toLowerCase();
      const mode: TcountPlacementMode =
        rawMode === 'prefix' || rawMode === 'before' ? 'prefix'
        : rawMode === 'suffix' || rawMode === 'after' ? 'suffix'
        : rawMode === 'overwrite' || rawMode === 'replace' ? 'overwrite'
        : state.mode === 'prefix' || state.mode === 'suffix' || state.mode === 'overwrite' ? state.mode
        : 'overwrite';
      const resolveField = (expr: string, d: CadDocument, ent: CadEntity) => evaluateFieldText(expr, d, ent, { space: 'model' });
      const opts = {
        prefix,
        suffix,
        start: Number.isFinite(start) ? start : 1,
        step: Number.isFinite(step) ? step : 1,
        padZeros: Number.isFinite(padZeros) ? padZeros : 0,
        order: order as 'x' | 'y' | 'select',
        mode,
        resolveField,
      };
      const check = autoNumberEntities(doc, ids, opts);
      const labelsText = `${check.labels.slice(0, 6).join(', ')}${check.labels.length > 6 ? '...' : ''}`;
      let logLine: string;
      if (check.numberedCount === 0) {
        if (check.skippedLockedCount > 0 && check.skippedNoAttrCount === 0) {
          logLine = historyLineCount(
            check.skippedLockedCount,
            'TCOUNT: Skipped 1 object on a locked layer — nothing numbered.',
            'TCOUNT: Skipped {count} objects on locked layers — nothing numbered.',
          );
        } else if (check.skippedNoAttrCount > 0 && check.skippedLockedCount === 0) {
          logLine = historyLineCount(
            check.skippedNoAttrCount,
            'TCOUNT: The selected block has no visible attribute to number — nothing changed.',
            'TCOUNT: None of the {count} selected blocks have a visible attribute to number — nothing changed.',
          );
        } else if (check.skippedLockedCount > 0 && check.skippedNoAttrCount > 0) {
          logLine = historyLine(
            'TCOUNT: Nothing to number ({locked} on locked layers, {noAttr} without a visible attribute).',
            { locked: check.skippedLockedCount, noAttr: check.skippedNoAttrCount },
          );
        } else {
          logLine = historyLineCount(0, 'TCOUNT: Numbered 1 object: {labels}', 'TCOUNT: Numbered {count} objects: {labels}', { labels: '' });
        }
      } else if (check.flattenedFieldCount > 0 || check.skippedLockedCount > 0 || check.skippedNoAttrCount > 0) {
        const notes = [
          ...(check.flattenedFieldCount > 0
            ? [historyCount(check.flattenedFieldCount, '1 field converted to plain text', '{count} fields converted to plain text')]
            : []),
          ...(check.skippedLockedCount > 0
            ? [historyCount(check.skippedLockedCount, 'skipped 1 on a locked layer', 'skipped {count} on locked layers')]
            : []),
          ...(check.skippedNoAttrCount > 0
            ? [historyCount(check.skippedNoAttrCount, 'skipped 1 block without a visible attribute', 'skipped {count} blocks without a visible attribute')]
            : []),
        ];
        const note = historyJoin(notes);
        logLine = historyLineCount(
          check.numberedCount,
          'TCOUNT: Numbered 1 object: {labels} ({note})',
          'TCOUNT: Numbered {count} objects: {labels} ({note})',
          { labels: labelsText, note },
        );
      } else {
        logLine = historyLineCount(
          check.numberedCount,
          'TCOUNT: Numbered 1 object: {labels}',
          'TCOUNT: Numbered {count} objects: {labels}',
          { labels: labelsText },
        );
      }
      return {
        nextState: null,
        docPatch: check.numberedCount > 0 ? (d) => autoNumberEntities(d, ids, opts).doc : undefined,
        pushUndo: check.numberedCount > 0,
        logs: [logLine],
      };
    }

    case 'WORKSHEET': {
      if (up === 'REFRESH') {
        const wsIds = doc.entities.filter((e) => e.type === 'table' && e.worksheetBinding).map((e) => e.id);
        if (wsIds.length === 0) return { nextState: null, logs: ['WORKSHEET: No Live Worksheets found to refresh.'] };
        return {
          nextState: null,
          docPatch: (d) => wsIds.reduce((acc, id) => refreshLiveWorksheet(acc, id), d),
          pushUndo: true,
          logs: [historyLineCount(wsIds.length,
            'WORKSHEET: Refreshed 1 Live Worksheet from drawing geometry.', 'WORKSHEET: Refreshed {count} Live Worksheets from drawing geometry.')],
        };
      }
      if (up === 'EDIT' && state.entityIds?.[0]) {
        return {
          nextState: {
            ...state,
            mode: 'EDIT_CELL',
            prompt: 'WORKSHEET EDIT: Enter row,column,new value — column 0 = Type, 1 = Layer (e.g. "1,1,WALLS"):',
          },
          expectText: true,
        };
      }
      if (state.mode === 'EDIT_CELL' && state.entityIds?.[0]) {
        const idx1 = rawInput.indexOf(',');
        const idx2 = idx1 >= 0 ? rawInput.indexOf(',', idx1 + 1) : -1;
        if (idx1 < 0 || idx2 < 0) {
          return { nextState: state, logs: ['WORKSHEET EDIT: Format is rowIndex,colIndex,newValue (1-based row).'] };
        }
        const rowIdx = Number(rawInput.slice(0, idx1).trim());
        const colIdx = Number(rawInput.slice(idx1 + 1, idx2).trim());
        const newVal = rawInput.slice(idx2 + 1).trim();
        const tblId = state.entityIds[0];
        const check = editLiveWorksheetCell(doc, tblId, rowIdx, colIdx, newVal);
        return {
          nextState: null,
          docPatch: check.updatedEntityId ? (d) => editLiveWorksheetCell(d, tblId, rowIdx, colIdx, newVal).doc : undefined,
          pushUndo: Boolean(check.updatedEntityId),
          logs: [
            check.updatedEntityId
              ? historyLine('WORKSHEET: Updated bound entity {id} and refreshed worksheet.', { id: check.updatedEntityId })
              : 'WORKSHEET: Cell edit did not match an editable bound entity/column.',
          ],
        };
      }
      return null;
    }

    case 'UNITSWITCH': {
      const unit = rawInput.trim().toLowerCase() as CadUnit;
      if (!['mm', 'cm', 'm', 'in', 'ft'].includes(unit)) {
        return { nextState: state, logs: ['UNITSWITCH: Valid units are mm, cm, m, in, ft.'] };
      }
      const check = switchDocumentUnits(doc, unit, true);
      const warn = unit !== doc.settings.units && hasManualDimensionText(doc);
      const values = { unit, factor: check.scaleFactor.toFixed(5) };
      return {
        nextState: null,
        docPatch: (d) => switchDocumentUnits(d, unit, true).doc,
        pushUndo: true,
        logs: [warn
          ? historyLine('UNITSWITCH: Converted drawing to "{unit}" (scale factor {factor}). Check manual dimension text. It was left unchanged.', values)
          : historyLine('UNITSWITCH: Converted drawing to "{unit}" (scale factor {factor}).', values)],
      };
    }

    case 'VPLAYER': {
      const layoutId = state.entityIds?.[0];
      if (!layoutId) return { nextState: null };
      if (state.step === 0) {
        const layout = doc.layouts.find((l) => l.id === layoutId);
        const viewports = layout?.viewports ?? [];
        const idx = Math.floor(Number(rawInput.trim())) - 1;
        if (!layout || !Number.isInteger(idx) || idx < 0 || idx >= viewports.length) {
          return { nextState: state, logs: [historyLine('VPLAYER: Enter a valid viewport index from 1 to {count}.', { count: viewports.length })] };
        }
        return {
          nextState: {
            ...state,
            step: 1,
            entityIds: [layout.id, viewports[idx].id],
            prompt: `VPLAYER (Layout ${layout.name}, VP ${idx + 1}): Enter layerName,color[,hide|show|reset]:`,
            options: [{ label: 'Reset Layer 0', keyword: '0,,reset' }],
          },
          expectText: true,
        };
      }
      const vpId = state.entityIds?.[1];
      if (!vpId) return { nextState: null };
      const [layerRaw, colorRaw, visRaw] = rawInput.split(',').map((s) => s.trim());
      if (!layerRaw) return { nextState: state, logs: ['VPLAYER: Provide layer name (e.g. "0,#ef4444").'] };
      const visUp = (visRaw ?? '').toUpperCase();
      const override =
        visUp === 'RESET'
          ? null
          : {
              ...(colorRaw ? { color: colorRaw } : {}),
              ...(visUp === 'HIDE' || visUp === 'OFF' ? { visible: false } : {}),
              ...(visUp === 'SHOW' || visUp === 'ON' ? { visible: true } : {}),
            };
      return {
        nextState: null,
        docPatch: (d) => setViewportLayerOverride(d, layoutId, vpId, layerRaw, override),
        pushUndo: true,
        logs: [
          override === null
            ? historyLine('VPLAYER: Cleared viewport override for layer "{layer}".', { layer: layerRaw })
            : historyLine('VPLAYER: Applied viewport override on layer "{layer}".', { layer: layerRaw }),
        ],
      };
    }

    case 'CALIBRATE': {
      if (state.step === 2 && state.points.length >= 2) {
        const target = parseCommandNumber(rawInput.trim()) ?? NaN;
        if (!(target > 0)) return { nextState: state, logs: ['CALIBRATE: Enter a positive target distance.'] };
        const ids = state.entityIds ?? null;
        const p1 = state.points[0];
        const p2 = state.points[1];
        const check = calibrateEntitiesBy2Points(doc, ids, p1, p2, target);
        return {
          nextState: null,
          docPatch: (d) => calibrateEntitiesBy2Points(d, ids, p1, p2, target).doc,
          pushUndo: true,
          logs: [historyLineCount(check.calibratedCount, 'CALIBRATE: Scaled 1 object by factor {factor}.', 'CALIBRATE: Scaled {count} objects by factor {factor}.', {
            factor: check.scaleFactor.toFixed(5),
          })],
        };
      }
      return null;
    }

    default:
      return null;
  }
}

export function tryComputeV4Preview(
  state: ActiveCommandState,
  cursor: Point2D,
  doc: CadDocument,
  viewZoom?: number,
): CommandPreview | null {
  const camPrev = tryComputeCamPreview(state, cursor, doc);
  if (camPrev) return camPrev;
  const domainPrev = computeSymbolDomainPreview(state, cursor, doc, viewZoom);
  if (domainPrev) return domainPrev;
  if (state.name === 'MIDLINE' && state.step === 1 && state.points.length === 1) {
    const line = createMidpointLineEntity(state.points[0], cursor, doc);
    if (!line) return null;
    return {
      entities: [line],
      rubberBands: [{ p1: state.points[0], p2: cursor, color: '#38bdf8', dashed: true }],
    };
  }
  if (state.name === 'SLOT' && state.mode === 'ARC' && state.step === 2 && state.points.length === 2) {
    const c = state.points[0];
    const slot = createSlotEntity(
      {
        kind: 'arc',
        arcCenter: c,
        midRadius: dist(c, state.points[1]),
        startAngle: angleBetweenPoints(c, state.points[1]),
        endAngle: angleBetweenPoints(c, cursor),
        width: state.numbers?.[0] ?? 10,
      },
      doc,
    );
    if (!slot) return null;
    return {
      entities: [slot],
      rubberBands: [{ p1: c, p2: cursor, color: '#38bdf8', dashed: true }],
    };
  }
  if (state.name === 'SLOT' && state.mode === 'STRAIGHT' && state.step === 1 && state.points.length === 1) {
    const slot = createSlotEntity({ kind: 'straight', center1: state.points[0], center2: cursor, width: state.numbers?.[0] ?? 10 }, doc);
    if (!slot) return null;
    return {
      entities: [slot],
      rubberBands: [{ p1: state.points[0], p2: cursor, color: '#38bdf8', dashed: true }],
    };
  }
  if (state.name === 'MSTRETCH') {
    const clicks = state.clickPoints ?? [];
    const base = makeBaseProps(doc);
    const entities: CadEntity[] = [];
    const rubberBands: Array<{ p1: Point2D; p2: Point2D; color?: string; dashed?: boolean }> = [];
    const pushWinRect = (a: Point2D, b: Point2D, color: string) => {
      entities.push({
        ...base,
        id: createId(),
        color,
        linetype: 'DASHED',
        type: 'polyline',
        closed: true,
        vertices: [
          { x: a.x, y: a.y },
          { x: b.x, y: a.y },
          { x: b.x, y: b.y },
          { x: a.x, y: b.y },
        ],
      });
    };
    if (state.mode === 'WINDOWS') {
      for (let i = 0; i + 1 < clicks.length; i += 2) {
        pushWinRect(clicks[i], clicks[i + 1], '#22c55e');
      }
    }
    if (state.mode === 'MOVE' && state.step === 1 && state.points.length === 1) {
      const windows = mstretchWindowsFromClicks(clicks);
      const delta = pt(cursor.x - state.points[0].x, cursor.y - state.points[0].y);
      const ids = state.entityIds && state.entityIds.length > 0 ? new Set(state.entityIds) : null;
      for (const e of doc.entities) {
        if (ids && !ids.has(e.id)) continue;
        if (isEntityVisible(e, doc) && !isEntityLocked(e, doc)) {
          const st = stretchEntityMulti(e, windows, delta, doc);
          if (st !== e) entities.push(st);
        }
      }
      rubberBands.push({ p1: state.points[0], p2: cursor, color: '#f59e0b', dashed: true });
    }
    if (entities.length > 0 || rubberBands.length > 0) {
      return { entities, rubberBands };
    }
  }
  return null;
}

export { nestParts2D };

function slotPrompt(mode: 'ARC' | 'STRAIGHT', width: number, step: number): string {
  if (mode === 'ARC') {
    const point = ['arc center', 'arc slot start center', 'arc slot end'][step];
    return `SLOT (Arc, width ${width}): Specify ${point}:`;
  }
  return `SLOT (width ${width}): Specify ${step === 0 ? 'first' : 'second'} slot center:`;
}

function restartSlot(state: ActiveCommandState, mode: 'ARC' | 'STRAIGHT', width = state.numbers?.[0] ?? 10): ActiveCommandState {
  return { ...state, mode, step: 0, points: [], basePoint: undefined, numbers: [width], prompt: slotPrompt(mode, width, 0) };
}

function validSlotRadius(radius: number, width: number): boolean {
  return radius > width * 0.5 + 1e-4;
}

/** SYMOFFSET prompt that always shows the current distance and end style. */
function symOffsetPrompt(distVal: number, mode: string | undefined, afterOffset: boolean): string {
  const ends = mode === 'LINE' ? 'straight caps' : mode === 'ARC' ? 'round caps' : 'open ends';
  return afterOffset
    ? `SYMOFFSET (distance ${distVal} to each side, ${ends}): Click another line, or Enter / Esc to finish:`
    : `SYMOFFSET (distance ${distVal} to each side, ${ends}): Type a new distance, choose ends, or click the line to offset:`;
}
