import { angleBetweenPoints, BBox, bboxFromRect, dist, Point2D, pt } from '@geom/index';
import {
  auditAndRecoverDocument,
  autoNumberEntities,
  CadDocument,
  CadEntity,
  CadUnit,
  createId,
  createLiveWorksheet,
  createMidpointLineEntity,
  createSlotEntity,
  diagnoseHatchBoundaryLeaks,
  editLiveWorksheetCell,
  enforcePure2DDocument,
  equalizeSlotEntities,
  explodeStrokeTextToPolylines,
  InsertEntity,
  makeBaseProps,
  multiWindowStretch,
  offsetEntitySymmetric,
  parseNumberExpr,
  pickBestEntity,
  refreshLiveWorksheet,
  renameAnonymousBlocks,
  resolveDimensionCollisions,
  restoreFilletOrChamferCorner,
  runGeometryDoctor,
  selectByLayer,
  selectClosedCurves,
  selectDuplicateEntities,
  selectOpenCurves,
  selectZeroLengthEntities,
  setViewportLayerOverride,
  switchDocumentUnits,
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
  applyDogBoneFillets,
  applyKerfCompensation,
  generateFingerJointPanel,
  generateTabAndSlotPair,
  getDefaultCamParamsForUnits,
  nestParts2D,
} from '@cam/index';
import {
  autoNumberWireNets,
  connectBlockPinsWithWire,
  createRoomAreaTag,
  cutListToTableEntity,
  findNearestBlockPin,
  generateElectricalCrossRefReport,
  generateWoodworkingCutList,
  insertSmartWallOpening,
} from '@niche/index';
import type { ActiveCommandState, CommandActionResult, CommandPreview } from './commandRunner';

/**
 * Start any Desk2D v4.0 command (FR-001 – FR-046). Returns `null` if handled by core/v3 runners.
 */
export function tryStartV4Command(
  cmd: string,
  doc: CadDocument,
  selectedIds: ReadonlySet<string>,
): CommandActionResult | null {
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
        logs: [`SYMOFFSET: Offsets to BOTH sides at ${doc.settings.offsetDist}. Type a distance, pick Line Caps / Arc Caps / Open, then click lines; Enter or Esc finishes.`],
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
          prompt: `SLOT (width ${doc.settings.mlineWidth || 10}): Specify first slot center [Arc slot / Width]:`,
          options: [
            { label: 'Straight', keyword: 'S' },
            { label: 'Arc Slot', keyword: 'A' },
            { label: 'Width', keyword: 'W' },
          ],
          points: [],
          numbers: [doc.settings.mlineWidth || 10],
          mode: 'STRAIGHT',
        },
        logs: [`SLOT: Width is ${doc.settings.mlineWidth || 10} (type W to change). Pick the first center, then the second center; type A for a curved arc slot.`],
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

    // --- FR-005: Enforce Pure 2D ---
    case 'PURE2D': {
      const preview = enforcePure2DDocument(doc);
      return {
        nextState: null,
        docPatch: (d) => enforcePure2DDocument(d).doc,
        pushUndo: preview.zValuesFound > 0,
        logs: [preview.report],
      };
    }

    // --- FR-006: Restore Smart Fillet/Chamfer Corner & Edit Fillet Radius ---
    case 'RESTORECORNER': {
      const selFillet = [...selectedIds].find((id) => {
        const e = doc.entities.find((x) => x.id === id);
        return (e?.type === 'arc' || e?.type === 'line') && Boolean(e.filletMemory);
      });
      if (selFillet) {
        const resolvePairFast = (a: CadEntity, b: CadEntity, inc: boolean): [number, number] =>
          resolveCoincidentPointIndices(a, b, undefined, undefined, undefined, inc);
        const check = restoreFilletOrChamferCorner(doc, selFillet, resolvePairFast);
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
              ? 'RESTORECORNER: Fillet/chamfer removed and original corner restored.'
              : 'RESTORECORNER: Both original lines must still exist to restore the corner.',
          ],
        };
      }
      return {
        nextState: {
          name: 'RESTORECORNER',
          step: 0,
          prompt: 'RESTORECORNER: Pick a fillet arc or chamfer line to restore its original corner:',
          options: [],
          points: [],
        },
      };
    }

    case 'FILLETRAD': {
      const selFillet = [...selectedIds].find((id) => {
        const e = doc.entities.find((x) => x.id === id);
        return e?.type === 'arc' && e.filletMemory?.kind === 'fillet';
      });
      if (selFillet) {
        return {
          nextState: {
            name: 'FILLETRAD',
            step: 1,
            prompt: 'FILLETRAD: Enter new fillet radius:',
            options: [],
            points: [],
            entityIds: [selFillet],
          },
        };
      }
      return {
        nextState: {
          name: 'FILLETRAD',
          step: 0,
          prompt: 'FILLETRAD: Pick a remembered smart fillet arc to update its radius:',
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
          mode: 'WINDOWS',
        },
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
        logs: [`PERSISTSEL: Rhino-style persistent selection is now ${next ? 'ON' : 'OFF'}.`],
      };
    }

    // --- FR-009: Fast Selection Filters ---
    case 'SELLAYER': {
      const ids = selectByLayer(doc, doc.currentLayer);
      return {
        nextState: null,
        selection: new Set(ids),
        logs: [`SELLAYER: Selected ${ids.length} object(s) on layer "${doc.currentLayer}".`],
      };
    }
    case 'SELOPENCRV': {
      const ids = selectOpenCurves(doc);
      return {
        nextState: null,
        selection: new Set(ids),
        logs: [`SELOPENCRV: Selected ${ids.length} open curve(s).`],
      };
    }
    case 'SELCLOSED': {
      const ids = selectClosedCurves(doc);
      return {
        nextState: null,
        selection: new Set(ids),
        logs: [`SELCLOSED: Selected ${ids.length} closed curve(s).`],
      };
    }
    case 'SELDUPLICATES': {
      const ids = selectDuplicateEntities(doc);
      return {
        nextState: null,
        selection: new Set(ids),
        logs: [`SELDUPLICATES: Selected ${ids.length} duplicate object(s).`],
      };
    }
    case 'SELZERO': {
      const ids = selectZeroLengthEntities(doc);
      return {
        nextState: null,
        selection: new Set(ids),
        logs: [`SELZERO: Selected ${ids.length} zero-length degenerate object(s).`],
      };
    }

    // --- FR-010: Geometry Doctor ---
    case 'GEOMDOCTOR': {
      const report = runGeometryDoctor(doc, { gapTolerance: 0.05, autoFix: true, simplifyTolerance: 0.02, fitArcs: true });
      return {
        nextState: null,
        docPatch: (d) => runGeometryDoctor(d, { gapTolerance: 0.05, autoFix: true, simplifyTolerance: 0.02, fitArcs: true }).doc,
        pushUndo: true,
        logs: [report.summary],
      };
    }

    // --- FR-012: Granular Undo Toggle ---
    case 'GRANULARUNDO': {
      const next = !(doc.settings.granularUndo ?? true);
      return {
        nextState: null,
        docPatch: (d) => ({ ...d, settings: { ...d.settings, granularUndo: next } }),
        logs: [`GRANULARUNDO: Undo/Redo ${next ? 'preserves' : 'reverts'} camera, active layer & OSNAP.`],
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
      const leaks = diagnoseHatchBoundaryLeaks(doc, Math.max(1e-3, doc.settings.hatchGapTolerance ?? 0));
      return {
        nextState: null,
        executed: true,
        logs: [
          leaks.length === 0
            ? 'HATCHLEAKS: No open boundary endpoints detected — all contours are tightly closed.'
            : `HATCHLEAKS: Found ${leaks.length} open boundary endpoint(s): ${leaks
                .slice(0, 6)
                .map((p) => `(${p.x.toFixed(2)}, ${p.y.toFixed(2)})`)
                .join(', ')}${leaks.length > 6 ? ' ...' : ''}`,
        ],
      };
    }

    // --- FR-015: Section & Graphic Styles ---
    case 'SECTIONSTYLE':
      return { nextState: null, openDialog: 'v4Studio', dialogTab: 'styles', logs: ['SECTIONSTYLE: Opened Section Styles & .PAT Pattern Manager.'] };

    // --- FR-019: Parametric DOF Analysis ---
    case 'DOFCHECK': {
      const dof = analyzeParametricDof(doc);
      if ((doc.constraints?.length ?? 0) === 0) {
        return { nextState: null, logs: [`DOFCHECK: ${paramMsg('dofNone')}`] };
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
    case 'DIMAUTOSPACE': {
      const res = resolveDimensionCollisions(doc);
      return {
        nextState: null,
        executed: true,
        docPatch: res.adjustedCount > 0 ? (d) => resolveDimensionCollisions(d).doc : undefined,
        pushUndo: res.adjustedCount > 0,
        logs: [
          `DIMAUTOSPACE: Resolved ${res.adjustedCount} overlapping dimension label(s)${
            res.unresolvedCount > 0 ? ` (${res.unresolvedCount} still crowded)` : ''
          }.`,
        ],
      };
    }

    // --- FR-021: Auto-Numbering (TCOUNT) ---
    case 'TCOUNT': {
      // Require explicit selection so unrelated title-block text is never overwritten by accident
      const targets = [...selectedIds].filter((id) => {
        const e = doc.entities.find((x) => x.id === id);
        return e && (e.type === 'text' || e.type === 'mtext' || e.type === 'leader' || e.type === 'insert');
      });
      if (targets.length === 0) {
        return { nextState: null, logs: ['TCOUNT: Select text, leaders, or blocks first before running TCOUNT.'] };
      }
      return {
        nextState: {
          name: 'TCOUNT',
          step: 0,
          prompt: `TCOUNT (${targets.length} objects): Enter prefix,start,step[,pad,suffix,order] (e.g. "D-,1,1,2,,x"):`,
          options: [
            { label: '1,2,3 (X-order)', keyword: ',1,1' },
            { label: 'D-01,D-02', keyword: 'D-,1,1,2' },
            { label: 'P-1,P-2 (Y-order)', keyword: 'P-,1,1,0,,y' },
          ],
          points: [],
          entityIds: targets,
        },
        expectText: true,
      };
    }

    // --- FR-022: Bidirectional Live Worksheet (Insert / Refresh / Edit) ---
    case 'WORKSHEET': {
      const selWs = [...selectedIds].find((id) => {
        const e = doc.entities.find((x) => x.id === id);
        return e?.type === 'table' && Boolean(e.worksheetBinding);
      });
      return {
        nextState: {
          name: 'WORKSHEET',
          step: 0,
          prompt: selWs
            ? 'WORKSHEET: Pick insertion point for new worksheet, or choose [Refresh/Edit]:'
            : 'WORKSHEET: Pick insertion point for bidirectional Live Worksheet table [Refresh]:',
          options: [
            { label: 'Refresh All', keyword: 'REFRESH' },
            ...(selWs ? [{ label: 'Edit Cell (r,c,val)', keyword: 'EDIT' }] : []),
          ],
          points: [],
          entityIds: selWs ? [selWs] : undefined,
        },
      };
    }

    // --- FR-023: Single-Line Stroke Font Explode ---
    case 'STROKEFONT': {
      const textIds = [...selectedIds].filter((id) => doc.entities.find((e) => e.id === id)?.type === 'text');
      if (textIds.length === 0) {
        return { nextState: null, logs: ['STROKEFONT: Select one or more TEXT entities first.'] };
      }
      const idSet = new Set(textIds);
      const explodeAll = (d: CadDocument): { doc: CadDocument; createdIds: string[] } => {
        const created: CadEntity[] = [];
        for (const e of d.entities) {
          if (idSet.has(e.id) && e.type === 'text') {
            const style = e.styleName
              ? d.textStyles?.find((s) => s.name.toLowerCase() === e.styleName!.toLowerCase())
              : undefined;
            const fam = style?.strokeFont && style.strokeFont !== 'none' ? style.strokeFont : 'simplex';
            const resolved = evaluateFieldText(e.fieldExpr || e.text, d, e);
            created.push(...explodeStrokeTextToPolylines(e, fam, resolved));
          }
        }
        return {
          doc: { ...d, entities: [...d.entities.filter((e) => !idSet.has(e.id)), ...created] },
          createdIds: created.map((c) => c.id),
        };
      };
      const preview = explodeAll(doc);
      return {
        nextState: null,
        docPatch: (d) => explodeAll(d).doc,
        pushUndo: true,
        selection: new Set(preview.createdIds),
        logs: [`STROKEFONT: Converted ${textIds.length} text object(s) into ${preview.createdIds.length} CNC single-line stroke polyline(s).`],
      };
    }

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

    // --- FR-025/026: Visual Dynamic Block Editor ---
    case 'DYNBLOCKEDITOR':
      return { nextState: null, openDialog: 'v4Studio', dialogTab: 'dynblock', logs: ['DYNBLOCKEDITOR: Opened Visual Dynamic Block Authoring Studio.'] };

    // --- FR-027: Rename Anonymous Blocks ---
    case 'RENAMEANONBLOCKS': {
      const res = renameAnonymousBlocks(doc);
      const count = Object.keys(res.renamedMap).length;
      return {
        nextState: null,
        docPatch: count > 0 ? (d) => renameAnonymousBlocks(d).doc : undefined,
        pushUndo: count > 0,
        logs: [count > 0 ? `RENAMEANONBLOCKS: Renamed ${count} anonymous block(s).` : 'RENAMEANONBLOCKS: No anonymous blocks (*U...) found.'],
      };
    }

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
      return { nextState: null, exportAction: 'dwgModern', logs: ['DWGOUTMODERN: Exporting DWG (AC1004 binary + companion AC1015 DXF)...'] };
    case 'SVGIMPORT':
      return { nextState: null, exportAction: 'svgImport', logs: ['SVGIMPORT: Choose a vector .svg file to import into editable 2D CAD geometry...'] };
    case 'SAVEGIT':
      return { nextState: null, exportAction: 'saveCanonicalGit', logs: ['SAVEGIT: Saving deterministic Git-friendly canonical .f2d file...'] };
    case 'GCODEOUT':
      return { nextState: null, openDialog: 'v4Studio', dialogTab: 'cam', logs: ['GCODEOUT: Opened CNC / Laser CAM & G-Code Studio.'] };
    case 'SHAREVIEWER':
      return { nextState: null, exportAction: 'shareViewer', logs: ['SHAREVIEWER: Exporting standalone offline HTML redline review viewer...'] };
    case 'IMPORTREDLINES':
      return { nextState: null, exportAction: 'importRedlines', logs: ['IMPORTREDLINES: Choose client redlines .json file to import into TRACE overlay...'] };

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
        logs: [`SIMPLIFYCURVES: Simplified ${res.simplifiedCount} polyline(s), saved ${res.verticesSaved} micro-vertices.`],
      };
    }

    // --- FR-037/038/039: CNC & Laser Operations ---
    case 'KERFCOMP': {
      const ids = selectedIds.size > 0 ? [...selectedIds] : doc.entities.map((e) => e.id);
      const u = doc.settings.units;
      const defs = getDefaultCamParamsForUnits(u);
      const plasmaKerf = Number((defs.kerfW * 8).toPrecision(3));
      const cncKerf = Number((defs.kerfW * 40).toPrecision(3));
      return {
        nextState: {
          name: 'KERFCOMP',
          step: 0,
          prompt: `KERFCOMP: Enter kerf / tool diameter width (${u}):`,
          options: [
            { label: `${defs.kerfW} ${u} (Laser)`, keyword: String(defs.kerfW) },
            { label: `${plasmaKerf} ${u} (Plasma)`, keyword: String(plasmaKerf) },
            { label: `${cncKerf} ${u} (CNC Bit)`, keyword: String(cncKerf) },
          ],
          points: [],
          entityIds: ids,
        },
      };
    }
    case 'NEST':
      return { nextState: null, openDialog: 'nesting', logs: ['NEST: Opened 2D True-Shape Nesting Studio.'] };
    case 'DOGBONE': {
      const ids = [...selectedIds].filter((id) => doc.entities.find((e) => e.id === id)?.type === 'polyline');
      if (ids.length === 0) {
        return { nextState: null, logs: ['DOGBONE: Select one or more closed polylines first.'] };
      }
      const u = doc.settings.units;
      const smallBit = u === 'in' ? '0.125' : u === 'cm' ? '0.3175' : u === 'm' ? '0.003175' : u === 'ft' ? '0.0104' : '3.175';
      const medBit = u === 'in' ? '0.25' : u === 'cm' ? '0.6' : u === 'm' ? '0.006' : u === 'ft' ? '0.02' : '6';
      return {
        nextState: {
          name: 'DOGBONE',
          step: 0,
          prompt: `DOGBONE: Enter CNC router bit diameter (${u}) or choose [Dogbone/Tbone/All-corners/Concave-only]:`,
          options: [
            { label: `${smallBit} ${u} (1/8")`, keyword: smallBit },
            { label: `${medBit} ${u} Bit`, keyword: medBit },
            { label: 'T-Bone Style', keyword: 'TBONE' },
            { label: 'All Corners (Pocket)', keyword: 'ALL' },
            { label: 'Concave Only', keyword: 'CONCAVE' },
          ],
          points: [],
          entityIds: ids,
          mode: 'dogbone:all',
        },
      };
    }
    case 'FINGERJOINT': {
      const defs = getDefaultCamParamsForUnits(doc.settings.units);
      const panel = generateFingerJointPanel(defs.fingerW, defs.fingerH, defs.matThk, 7, defs.kerfW, doc, pt(0, 0));
      return {
        nextState: null,
        docPatch: (d) => ({ ...d, entities: [...d.entities, panel] }),
        pushUndo: true,
        selection: new Set([panel.id]),
        logs: [
          `FINGERJOINT: Generated ${defs.fingerW}×${defs.fingerH} ${doc.settings.units} parametric finger-joint panel (${defs.matThk} ${doc.settings.units} thickness, ${defs.kerfW} ${doc.settings.units} kerf). Open CAM Studio (NEST) for custom dimensions.`,
        ],
      };
    }
    case 'TABSLOT': {
      const defs = getDefaultCamParamsForUnits(doc.settings.units);
      const defaultTabW = Math.max(defs.matThk * 3, defs.fingerW * 0.12);
      const pair = generateTabAndSlotPair(defs.fingerW, defs.matThk, defaultTabW, 3, defs.kerfW, doc, pt(0, 0));
      if (!pair.feasible) {
        return { nextState: null, logs: [`TABSLOT: ${pair.error ?? 'Infeasible tab-and-slot geometry.'}`] };
      }
      return {
        nextState: null,
        docPatch: (d) => ({ ...d, entities: [...d.entities, pair.tabEdge, ...pair.slots] }),
        pushUndo: true,
        logs: [
          `TABSLOT: Generated interlocking tab edge + ${pair.slots.length} matching slots (${defs.matThk} ${doc.settings.units} material, ${defs.kerfW} ${doc.settings.units} clearance).`,
        ],
      };
    }

    // --- FR-041: Woodworking Cut List ---
    case 'CUTLIST': {
      const ids = selectedIds.size > 0 ? [...selectedIds] : undefined;
      const report = generateWoodworkingCutList(doc, ids);
      if (report.rows.length === 0) {
        return { nextState: null, logs: ['CUTLIST: No closed panel polylines found in drawing.'] };
      }
      const tbl = cutListToTableEntity(report, doc, pt(0, -40));
      return {
        nextState: null,
        docPatch: (d) => ({ ...d, entities: [...d.entities, tbl] }),
        pushUndo: true,
        selection: new Set([tbl.id]),
        logs: [`CUTLIST: Inserted Cut List table (${report.totalParts} parts, ${report.totalAreaM2} m² total area).`],
      };
    }

    // --- FR-042: Smart Wall Opening & Room Area Tag ---
    case 'WALLOPENING': {
      const selWall = [...selectedIds].find((id) => doc.entities.find((e) => e.id === id)?.type === 'mline');
      const selIns = [...selectedIds].find((id) => doc.entities.find((e) => e.id === id)?.type === 'insert');
      if (selWall && selIns) {
        const res = insertSmartWallOpening(doc, selWall, selIns);
        return {
          nextState: null,
          docPatch: res.aligned ? (d) => insertSmartWallOpening(d, selWall, selIns).doc : undefined,
          pushUndo: res.aligned,
          logs: [res.aligned ? 'WALLOPENING: Door/window aligned to MLINE wall and automatic opening cut.' : 'WALLOPENING: Could not align opening.'],
        };
      }
      return {
        nextState: {
          name: 'WALLOPENING',
          step: 0,
          prompt: 'WALLOPENING: Pick the MLINE wall first:',
          options: [],
          points: [],
        },
      };
    }
    case 'ROOMTAG':
      return {
        nextState: {
          name: 'ROOMTAG',
          step: 0,
          prompt: 'ROOMTAG: Click inside an enclosed room boundary to stamp area tag:',
          options: [],
          points: [],
        },
      };

    // --- FR-044: Electrical Smart Wires & Cross-Ref Report ---
    case 'WIRECONNECT': {
      const selInserts = [...selectedIds]
        .map((id) => doc.entities.find((e): e is InsertEntity => e.id === id && e.type === 'insert'))
        .filter((e): e is InsertEntity => Boolean(e));
      if (selInserts.length >= 2) {
        const blkA = doc.blocks[selInserts[0].blockName];
        const blkB = doc.blocks[selInserts[1].blockName];
        const pinA = blkA?.connectionPins?.[0]?.id;
        const pinB = blkB?.connectionPins?.[0]?.id;
        if (!pinA || !pinB) {
          return {
            nextState: null,
            logs: ['WIRECONNECT: Selected blocks must define connectionPins (use Electrical symbols from Tool Palettes).'],
          };
        }
        const fromRef = { insertId: selInserts[0].id, pinId: pinA };
        const toRef = { insertId: selInserts[1].id, pinId: pinB };
        const res = connectBlockPinsWithWire(doc, fromRef, toRef);
        return {
          nextState: null,
          docPatch: res.wireNet ? (d) => connectBlockPinsWithWire(d, fromRef, toRef).doc : undefined,
          pushUndo: Boolean(res.wireNet),
          logs: [
            res.wireNet
              ? `WIRECONNECT: Connected ${selInserts[0].blockName}.${pinA} -> ${selInserts[1].blockName}.${pinB} (${res.wireNet.wireNumber}).`
              : 'WIRECONNECT: Failed to connect pins.',
          ],
        };
      }
      return {
        nextState: {
          name: 'WIRECONNECT',
          step: 0,
          prompt: 'WIRECONNECT: Click near the connection pin on the first electrical block:',
          options: [],
          points: [],
          entityIds: [],
        },
      };
    }
    case 'AUTOWIRENUM': {
      const res = autoNumberWireNets(doc);
      return {
        nextState: null,
        docPatch: res.count > 0 ? (d) => autoNumberWireNets(d).doc : undefined,
        pushUndo: res.count > 0,
        logs: [`AUTOWIRENUM: Numbered ${res.count} wire net(s) sequentially (W001...).`],
      };
    }
    case 'WIREREPORT': {
      const rep = generateElectricalCrossRefReport(doc);
      if (rep.wires.length === 0) {
        return { nextState: null, logs: ['WIREREPORT: No electrical wire nets found in drawing.'] };
      }
      const lines = rep.wires.map((r) => `${r.wireNumber}: ${r.fromBlock}.${r.fromPin} -> ${r.toBlock}.${r.toPin}`);
      return {
        nextState: null,
        executed: true,
        logs: [`WIREREPORT (${rep.wires.length} net(s)): ${lines.slice(0, 6).join(' | ')}${lines.length > 6 ? ' ...' : ''}`],
      };
    }

    // --- FR-045: Sandboxed JS Plugin Console ---
    case 'JSRUN':
      return { nextState: null, openDialog: 'v4Studio', dialogTab: 'js', logs: ['JSRUN: Opened Sandboxed JavaScript Macro & Plugin Console.'] };

    // --- FR-046: Comprehensive Pre-Export Drawing Audit (Pure Core, Zero AI Dependency) ---
    case 'PREEXPORTAUDIT': {
      const dbAudit = auditAndRecoverDocument(doc, false);
      const leaks = diagnoseHatchBoundaryLeaks(doc, 1e-3);
      const zCheck = enforcePure2DDocument(doc);
      const zeros = selectZeroLengthEntities(doc);
      const dimCheck = resolveDimensionCollisions(doc);
      const nonPrintLayers = new Set(doc.layers.filter((l) => !l.printable || !l.visible).map((l) => l.name));
      const hiddenCount = doc.entities.filter((e) => nonPrintLayers.has(e.layer) || e.visible === false).length;
      return {
        nextState: null,
        executed: true,
        logs: [
          `PREEXPORTAUDIT: ${dbAudit.issues.length} DB issue(s), ${zeros.length} zero-length, ${zCheck.zValuesFound} Z-drift coord(s), ${leaks.length} open cut endpoint(s), ${dimCheck.adjustedCount} overlapping dim(s), ${hiddenCount} hidden/non-printable entity/entities.`,
        ],
      };
    }

    default:
      return null;
  }
}

export function tryHandleV4CommandPoint(
  state: ActiveCommandState,
  worldPt: Point2D,
  doc: CadDocument,
  pickTol: number,
): CommandActionResult | null {
  switch (state.name) {
    case 'SYMOFFSET': {
      const ent = pickBestEntity(doc, worldPt, pickTol);
      if (!ent) return { nextState: state, logs: ['SYMOFFSET: No entity picked — click a line, polyline, or circle.'] };
      const distVal = state.numbers?.[0] ?? doc.settings.offsetDist;
      const closeMode = (state.mode?.toLowerCase() ?? 'none') as 'none' | 'line' | 'arc';
      const created = offsetEntitySymmetric(ent, distVal, closeMode, doc);
      if (created.length === 0) return { nextState: state, logs: ['SYMOFFSET: Selected object cannot be symmetrically offset.'] };
      return {
        nextState: { ...state, prompt: symOffsetPrompt(distVal, state.mode, true) },
        docPatch: (d) => ({ ...d, entities: [...d.entities, ...created] }),
        pushUndo: true,
        logs: [`SYMOFFSET: Created ${created.length} object(s) at ±${distVal}. Click another line, or press Enter / Esc to finish.`],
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
        logs: [`MIDLINE: Created symmetric line (total length ${(dist(line.p1, line.p2)).toFixed(2)}).`],
      };
    }

    case 'SLOT': {
      const width = state.numbers?.[0] ?? 10;
      if (state.mode === 'ARC') {
        if (state.step === 0) {
          return {
            nextState: { ...state, step: 1, points: [worldPt], basePoint: worldPt, prompt: 'SLOT (Arc): Specify arc slot start center point:' },
          };
        }
        if (state.step === 1) {
          if (dist(state.points[0], worldPt) <= width * 0.5 + 1e-4) {
            return { nextState: state, logs: [`SLOT (Arc): Radius must exceed half slot width (${(width * 0.5).toFixed(2)}).`] };
          }
          return {
            nextState: { ...state, step: 2, points: [...state.points, worldPt], basePoint: state.points[0], prompt: 'SLOT (Arc): Specify arc slot end angle point:' },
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
          docPatch: (d) => ({ ...d, entities: [...d.entities, slot] }),
          pushUndo: true,
          logs: [`SLOT: Created curved arc slot (R=${midRadius.toFixed(2)}, width=${width}).`],
        };
      }
      if (state.step === 0) {
        return {
          nextState: { ...state, step: 1, points: [worldPt], basePoint: worldPt, prompt: 'SLOT: Specify second slot center:' },
        };
      }
      const slot = createSlotEntity({ kind: 'straight', center1: state.points[0], center2: worldPt, width }, doc);
      if (!slot) return { nextState: state, logs: ['SLOT: Invalid slot centers or width.'] };
      return {
        nextState: null,
        docPatch: (d) => ({ ...d, entities: [...d.entities, slot] }),
        pushUndo: true,
        logs: [`SLOT: Created parametric slot (width ${width}).`],
      };
    }

    case 'RESTORECORNER': {
      const ent = pickBestEntity(doc, worldPt, pickTol, (e) => (e.type === 'arc' || e.type === 'line') && Boolean(e.filletMemory));
      if (!ent) return { nextState: state, logs: ['RESTORECORNER: No smart fillet/chamfer picked.'] };
      const resolvePairFast = (a: CadEntity, b: CadEntity, inc: boolean): [number, number] =>
        resolveCoincidentPointIndices(a, b, undefined, undefined, undefined, inc);
      const check = restoreFilletOrChamferCorner(doc, ent.id, resolvePairFast);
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
        logs: [check.restored ? 'RESTORECORNER: Restored original intersecting corner.' : 'RESTORECORNER: Original source lines missing.'],
      };
    }

    case 'FILLETRAD': {
      if (state.step === 0) {
        const ent = pickBestEntity(doc, worldPt, pickTol, (e) => e.type === 'arc' && e.filletMemory?.kind === 'fillet');
        if (!ent) return { nextState: state, logs: ['FILLETRAD: Pick a remembered smart fillet arc.'] };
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
        const clicks = [...(state.clickPoints ?? []), worldPt];
        const winCount = Math.floor(clicks.length / 2);
        const prompt =
          clicks.length % 2 === 1
            ? `MSTRETCH: Specify opposite corner of crossing window #${winCount + 1}:`
            : `MSTRETCH (${winCount} window(s) captured): Specify corner of window #${winCount + 1} or press Enter/DONE to move:`;
        return { nextState: { ...state, clickPoints: clicks, prompt } };
      }
      if (state.step === 0) {
        return { nextState: { ...state, step: 1, points: [worldPt], basePoint: worldPt, prompt: 'MSTRETCH: Specify displacement destination point:' } };
      }
      const clicks = state.clickPoints ?? [];
      const windows: BBox[] = [];
      for (let i = 0; i + 1 < clicks.length; i += 2) {
        windows.push(bboxFromRect(clicks[i], clicks[i + 1]));
      }
      const delta = pt(worldPt.x - state.points[0].x, worldPt.y - state.points[0].y);
      const check = multiWindowStretch(doc, windows, delta);
      return {
        nextState: null,
        docPatch: check.stretchedCount > 0 ? (d) => multiWindowStretch(d, windows, delta).doc : undefined,
        pushUndo: check.stretchedCount > 0,
        logs: [`MSTRETCH: Stretched ${check.stretchedCount} object(s) across ${windows.length} window(s).`],
      };
    }

    case 'WORKSHEET': {
      const tbl = createLiveWorksheet(doc, worldPt);
      return {
        nextState: null,
        docPatch: (d) => ({ ...d, entities: [...d.entities, tbl] }),
        pushUndo: true,
        selection: new Set([tbl.id]),
        logs: [`WORKSHEET: Inserted bidirectional Live Worksheet (${tbl.rows - 1} rows).`],
      };
    }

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

    case 'WALLOPENING': {
      if (state.step === 0) {
        const wall = pickBestEntity(doc, worldPt, pickTol, (e) => e.type === 'mline');
        if (!wall) return { nextState: state, logs: ['WALLOPENING: Pick an MLINE wall.'] };
        return {
          nextState: { ...state, step: 1, entityIds: [wall.id], prompt: 'WALLOPENING: Now pick the door/window block insert:' },
        };
      }
      const ins = pickBestEntity(doc, worldPt, pickTol, (e) => e.type === 'insert');
      const wallId = state.entityIds?.[0];
      if (!ins || !wallId) return { nextState: state, logs: ['WALLOPENING: Pick a block INSERT.'] };
      const check = insertSmartWallOpening(doc, wallId, ins.id);
      return {
        nextState: null,
        docPatch: check.aligned ? (d) => insertSmartWallOpening(d, wallId, ins.id).doc : undefined,
        pushUndo: check.aligned,
        logs: [check.aligned ? 'WALLOPENING: Aligned insert to wall and cut smart opening.' : 'WALLOPENING: Failed to align insert.'],
      };
    }

    case 'ROOMTAG': {
      const res = createRoomAreaTag(doc, worldPt, 'ROOM');
      if (!res.tagEntity) return { nextState: state, logs: ['ROOMTAG: No enclosed room found at clicked point.'] };
      return {
        nextState: null,
        docPatch: (d) => createRoomAreaTag(d, worldPt, 'ROOM').doc,
        pushUndo: true,
        logs: [`ROOMTAG: Stamped room area tag (${res.formattedArea}).`],
      };
    }

    case 'WIRECONNECT': {
      const ins = pickBestEntity(doc, worldPt, pickTol, (e) => e.type === 'insert') as InsertEntity | null;
      if (!ins) return { nextState: state, logs: ['WIRECONNECT: Pick an electrical block component.'] };
      const nearestPinId = findNearestBlockPin(doc, ins.id, worldPt);
      if (!nearestPinId) {
        return {
          nextState: state,
          logs: [`WIRECONNECT: Block "${ins.blockName}" has no defined connectionPins.`],
        };
      }
      if (state.step === 0) {
        return {
          nextState: {
            ...state,
            step: 1,
            entityIds: [ins.id],
            mode: nearestPinId,
            prompt: `WIRECONNECT (from ${ins.blockName}.${nearestPinId}): Pick second electrical component near target pin:`,
          },
        };
      }
      const idA = state.entityIds?.[0];
      const pinA = state.mode;
      if (!idA || !pinA || (idA === ins.id && pinA === nearestPinId)) {
        return { nextState: state, logs: ['WIRECONNECT: Pick a different target pin/component.'] };
      }
      const fromRef = { insertId: idA, pinId: pinA };
      const toRef = { insertId: ins.id, pinId: nearestPinId };
      const check = connectBlockPinsWithWire(doc, fromRef, toRef);
      return {
        nextState: null,
        docPatch: check.wireNet ? (d) => connectBlockPinsWithWire(d, fromRef, toRef).doc : undefined,
        pushUndo: Boolean(check.wireNet),
        logs: [
          check.wireNet
            ? `WIRECONNECT: Connected smart wire ${check.wireNet.wireNumber} (${pinA} -> ${nearestPinId}).`
            : 'WIRECONNECT: Connection failed.',
        ],
      };
    }

    default:
      return null;
  }
}

export function tryHandleV4CommandInput(
  state: ActiveCommandState,
  rawInput: string,
  doc: CadDocument,
): CommandActionResult | null {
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
          logs: [`SYMOFFSET: Ends set to ${up === 'NONE' ? 'open' : up === 'LINE' ? 'straight caps' : 'round caps'}. Click the line to offset.`],
        };
      }
      const val = Number(rawInput.trim());
      if (Number.isFinite(val) && val > 0) {
        return {
          nextState: { ...state, numbers: [val], prompt: symOffsetPrompt(val, state.mode, false) },
          logs: [`SYMOFFSET: Distance set to ${val} to each side. Click the line to offset.`],
        };
      }
      return { nextState: null, logs: ['SYMOFFSET finished.'] };
    }

    case 'SLOT': {
      if (up === 'W') {
        return { nextState: { ...state, mode: state.mode === 'ARC' ? 'WAIT_W_ARC' : 'WAIT_W', prompt: 'SLOT: Enter slot width:' } };
      }
      if (up === 'A' || up === 'ARC') {
        return {
          nextState: {
            ...state,
            step: 0,
            points: [],
            mode: 'ARC',
            prompt: `SLOT (Arc, width=${state.numbers?.[0] ?? 10}): Specify arc center point:`,
          },
        };
      }
      if (up === 'S' || up === 'STRAIGHT') {
        return {
          nextState: {
            ...state,
            step: 0,
            points: [],
            mode: 'STRAIGHT',
            prompt: `SLOT (Straight, width=${state.numbers?.[0] ?? 10}): Specify first slot center:`,
          },
        };
      }
      if (state.mode === 'WAIT_W' || state.mode === 'WAIT_W_ARC') {
        const w = Number(rawInput.trim());
        if (Number.isFinite(w) && w > 0) {
          const nextMode = state.mode === 'WAIT_W_ARC' ? 'ARC' : 'STRAIGHT';
          return {
            nextState: {
              ...state,
              mode: nextMode,
              numbers: [w],
              prompt: nextMode === 'ARC' ? `SLOT (Arc, width=${w}): Specify arc center point:` : `SLOT (width=${w}): Pick first slot center:`,
            },
          };
        }
      }
      return null;
    }

    case 'SLOTEQUAL': {
      const w = Number(rawInput.trim());
      if (!(w > 0) || !state.entityIds) return { nextState: state, logs: ['SLOTEQUAL: Enter a positive width.'] };
      const ids = state.entityIds;
      const check = equalizeSlotEntities(doc, ids, w);
      return {
        nextState: null,
        docPatch: check.updatedCount > 0 ? (d) => equalizeSlotEntities(d, ids, w).doc : undefined,
        pushUndo: check.updatedCount > 0,
        logs: [`SLOTEQUAL: Equalized ${check.updatedCount} slot(s) to width ${w}.`],
      };
    }

    case 'FILLETRAD': {
      if (state.step === 1 && state.entityIds?.[0]) {
        const trimmed = rawInput.trim();
        const parsedR = trimmed === '' ? null : parseNumberExpr(trimmed);
        const newR = parsedR === null ? Number.NaN : parsedR;
        if (!Number.isFinite(newR) || newR < 0) return { nextState: state, logs: ['FILLETRAD: Enter a non-negative radius.'] };
        const fid = state.entityIds[0];
        const resolvePairFast = (a: CadEntity, b: CadEntity, inc: boolean): [number, number] =>
          resolveCoincidentPointIndices(a, b, undefined, undefined, undefined, inc);
        const check = updateSmartFilletRadius(doc, fid, newR, resolvePairFast);
        if (check.blockedByFix) {
          return {
            nextState: null,
            logs: ['FILLETRAD: Parametric FIX constraint prevents editing anchored fillet.'],
          };
        }
        if (check.unchanged) {
          return {
            nextState: null,
            logs: [`FILLETRAD: Fillet already has radius ${newR}.`],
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
          logs: [check.updated ? `FILLETRAD: Updated smart fillet radius to ${newR}.` : 'FILLETRAD: Could not rebuild fillet with that radius.'],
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
          logs: [
            check.error ? `ARRAYEDIT: ${check.error}` : `ARRAYEDIT: Updated the array (${check.itemCount} items).`,
            ...(!check.error && check.warning ? [`ARRAYEDIT: Note — ${check.warning}`] : []),
          ],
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
        const prompt =
          nextClicks.length % 2 === 1
            ? `MSTRETCH: Specify opposite corner of crossing window #${winCount + 1}:`
            : `MSTRETCH (${winCount} window(s) captured): Specify corner of window #${winCount + 1} or press Enter/DONE to move:`;
        return { nextState: { ...state, clickPoints: nextClicks, prompt }, logs: ['MSTRETCH: Undid last crossing window corner.'] };
      }
      if (state.mode === 'WINDOWS' && (up === '' || up === 'DONE' || up === 'D')) {
        const winCount = Math.floor((state.clickPoints?.length ?? 0) / 2);
        if (winCount === 0) return { nextState: null, logs: ['MSTRETCH cancelled (no crossing windows defined).'] };
        return {
          nextState: { ...state, mode: 'MOVE', step: 0, prompt: `MSTRETCH (${winCount} windows): Specify base point:` },
        };
      }
      return null;
    }

    case 'HPGAPTOL': {
      const val = Number(rawInput.trim());
      if (!Number.isFinite(val) || val < 0) return { nextState: state, logs: ['HPGAPTOL: Enter a non-negative number.'] };
      return {
        nextState: null,
        docPatch: (d) => ({ ...d, settings: { ...d.settings, hatchGapTolerance: val } }),
        logs: [`HPGAPTOL set to ${val}.`],
      };
    }

    case 'TCOUNT': {
      const parts = rawInput.trim().split(',');
      const prefix = parts[0] ?? '';
      const start = parts[1] !== undefined && parts[1] !== '' ? Number(parts[1]) : 1;
      const step = parts[2] !== undefined && parts[2] !== '' ? Number(parts[2]) : 1;
      const padZeros = parts[3] !== undefined && parts[3] !== '' ? Number(parts[3]) : 0;
      const suffix = parts[4] ?? '';
      const rawOrder = (parts[5] ?? 'x').trim().toLowerCase();
      const order = rawOrder === 'y' || rawOrder === 'select' ? rawOrder : 'x';
      const ids = state.entityIds ?? [];
      const opts = {
        prefix,
        suffix,
        start: Number.isFinite(start) ? start : 1,
        step: Number.isFinite(step) ? step : 1,
        padZeros: Number.isFinite(padZeros) ? padZeros : 0,
        order: order as 'x' | 'y' | 'select',
      };
      const check = autoNumberEntities(doc, ids, opts);
      return {
        nextState: null,
        docPatch: check.numberedCount > 0 ? (d) => autoNumberEntities(d, ids, opts).doc : undefined,
        pushUndo: check.numberedCount > 0,
        logs: [`TCOUNT: Numbered ${check.numberedCount} object(s): ${check.labels.slice(0, 6).join(', ')}${check.labels.length > 6 ? '...' : ''}`],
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
          logs: [`WORKSHEET: Refreshed ${wsIds.length} Live Worksheet(s) from drawing geometry.`],
        };
      }
      if (up === 'EDIT' && state.entityIds?.[0]) {
        return {
          nextState: {
            ...state,
            mode: 'EDIT_CELL',
            prompt: 'WORKSHEET EDIT: Enter rowIndex,colIndex,newValue (e.g. "1,2,WALLS"):',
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
              ? `WORKSHEET: Updated bound entity ${check.updatedEntityId} and refreshed worksheet.`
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
      return {
        nextState: null,
        docPatch: (d) => switchDocumentUnits(d, unit, true).doc,
        pushUndo: true,
        logs: [`UNITSWITCH: Converted drawing to "${unit}" (scale factor ${check.scaleFactor.toFixed(5)}).`],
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
          return { nextState: state, logs: [`VPLAYER: Enter a valid viewport index from 1 to ${viewports.length}.`] };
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
            ? `VPLAYER: Cleared viewport override for layer "${layerRaw}".`
            : `VPLAYER: Applied viewport override on layer "${layerRaw}".`,
        ],
      };
    }

    case 'CALIBRATE': {
      if (state.step === 2 && state.points.length >= 2) {
        const target = Number(rawInput.trim());
        if (!(target > 0)) return { nextState: state, logs: ['CALIBRATE: Enter a positive target distance.'] };
        const ids = state.entityIds ?? null;
        const p1 = state.points[0];
        const p2 = state.points[1];
        const check = calibrateEntitiesBy2Points(doc, ids, p1, p2, target);
        return {
          nextState: null,
          docPatch: (d) => calibrateEntitiesBy2Points(d, ids, p1, p2, target).doc,
          pushUndo: true,
          logs: [`CALIBRATE: Scaled ${check.calibratedCount} object(s) by factor ${check.scaleFactor.toFixed(5)}.`],
        };
      }
      return null;
    }

    case 'KERFCOMP': {
      const val = Number(rawInput.trim());
      if (!(val > 0)) return { nextState: state, logs: ['KERFCOMP: Enter positive kerf width.'] };
      const ids = state.entityIds ?? [];
      // Compute ONCE and commit those exact created entities so `selection` matches committed IDs 100%!
      const res = applyKerfCompensation(doc, ids, { kerfWidth: val, keepOriginal: true });
      const createdEnts = res.createdEntities;
      return {
        nextState: null,
        docPatch:
          createdEnts.length > 0
            ? (d) => ({ ...d, entities: [...d.entities, ...createdEnts] })
            : undefined,
        pushUndo: createdEnts.length > 0,
        ...(createdEnts.length > 0 ? { selection: new Set(res.createdIds) } : {}),
        logs: [
          `KERFCOMP (${val} ${doc.settings.units}): Compensated ${res.outerCompensated} outer profile(s) & ${res.innerCompensated} inner cutout(s)${
            res.collapsedIds.length > 0 ? ` (${res.collapsedIds.length} collapsed cutout(s) skipped)` : ''
          }.`,
        ],
      };
    }

    case 'DOGBONE': {
      const [curStyle, curCorner] = (state.mode ?? 'dogbone:all').split(':') as ['dogbone' | 'tbone', 'all' | 'concave'];
      const u = doc.settings.units;
      if (up === 'TBONE' || up === 'DOGBONE') {
        const nextStyle = up === 'TBONE' ? 'tbone' : 'dogbone';
        return {
          nextState: { ...state, mode: `${nextStyle}:${curCorner}`, prompt: `DOGBONE (${nextStyle}, ${curCorner}): Enter tool diameter (${u}):` },
        };
      }
      if (up === 'ALL' || up === 'CONCAVE') {
        const nextCorner = up === 'CONCAVE' ? 'concave' : 'all';
        return {
          nextState: { ...state, mode: `${curStyle}:${nextCorner}`, prompt: `DOGBONE (${curStyle}, ${nextCorner}): Enter tool diameter (${u}):` },
        };
      }
      const dia = Number(rawInput.trim());
      if (!(dia > 0)) return { nextState: state, logs: [`DOGBONE: Enter positive tool diameter (${u}).`] };
      const idSet = new Set(state.entityIds ?? []);
      const applyToDoc = (d: CadDocument) => {
        let totalCorners = 0;
        const entities = d.entities.map((e) => {
          if (e.type === 'polyline' && idSet.has(e.id)) {
            const r = applyDogBoneFillets(e, dia, curStyle, curCorner);
            totalCorners += r.cornersModified;
            return r.entity;
          }
          return e;
        });
        return { doc: { ...d, entities }, totalCorners };
      };
      const check = applyToDoc(doc);
      return {
        nextState: null,
        docPatch: check.totalCorners > 0 ? (d) => applyToDoc(d).doc : undefined,
        pushUndo: check.totalCorners > 0,
        logs: [`DOGBONE: Applied ${check.totalCorners} ${curStyle} corner overcut(s) for Ø${dia} ${u} tool.`],
      };
    }

    default:
      return null;
  }
}

export function tryComputeV4Preview(
  state: ActiveCommandState,
  cursor: Point2D,
  doc: CadDocument,
): CommandPreview | null {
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
  if (state.name === 'SLOT' && state.step === 1 && state.points.length === 1 && state.mode !== 'ARC') {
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
    for (let i = 0; i + 1 < clicks.length; i += 2) {
      pushWinRect(clicks[i], clicks[i + 1], '#22c55e');
    }
    if (state.mode === 'WINDOWS' && clicks.length % 2 === 1) {
      pushWinRect(clicks[clicks.length - 1], cursor, '#38bdf8');
    }
    if (state.mode === 'MOVE' && state.step === 1 && state.points.length === 1) {
      rubberBands.push({ p1: state.points[0], p2: cursor, color: '#f59e0b', dashed: true });
    }
    if (entities.length > 0 || rubberBands.length > 0) {
      return { entities, rubberBands };
    }
  }
  return null;
}

export { nestParts2D };

/** SYMOFFSET prompt that always shows the CURRENT distance and end style. */
function symOffsetPrompt(distVal: number, mode: string | undefined, afterOffset: boolean): string {
  const ends = mode === 'LINE' ? 'straight caps' : mode === 'ARC' ? 'round caps' : 'open ends';
  return afterOffset
    ? `SYMOFFSET (distance ${distVal} to each side, ${ends}): Click another line, or Enter / Esc to finish:`
    : `SYMOFFSET (distance ${distVal} to each side, ${ends}): Type a new distance, choose ends, or click the line to offset:`;
}
