import { bboxFromRect, Point2D, Projection2DMode } from '@geom/index';
import {
  CadDocument,
  CadEntity,
  getLayer,
  ImageEntity,
  isEntityLocked,
  isEntityVisible,
  pickBestEntity,
  PdfUnderlayEntity,
  projectEntities2D,
  setPdfUnderlayClip,
  setPdfUnderlayPage,
} from '@core/index';
import { pdfClipEn, pdfClipKeyword, pdfClipPageNumber } from '@core/pdfClipText';
import { traceImageUnderlayEntity } from '@export/index';
import { insertStandardPartInDocument, MetricSize, StandardPartKind } from '@niche/index';
import type { ActiveCommandState, CommandActionResult } from './commandRunner';
import { historyCount, historyLine, historyLineCount, historyPart } from '@core/historyMessage';

function isPickablePdf(entity: CadEntity, doc: CadDocument): entity is PdfUnderlayEntity {
  return entity.type === 'pdfunderlay' && isEntityVisible(entity, doc) && !isEntityLocked(entity, doc);
}

function isLockedPdf(entity: CadEntity, doc: CadDocument): entity is PdfUnderlayEntity {
  return entity.type === 'pdfunderlay' && isEntityVisible(entity, doc) && isEntityLocked(entity, doc);
}

/** S4: a page change keeps PDFCLIP open, so the user can change page again or clip the new page. */
function switchPdfClipPage(pdf: PdfUnderlayEntity, page: number): CommandActionResult {
  if (page === pdf.pageNumber) {
    return {
      nextState: pdfClipCornerState(pdf),
      logs: [pdfClipEn('samePage', { name: pdf.name, page, count: pdf.pageCount })],
    };
  }
  return {
    nextState: pdfClipCornerState({ ...pdf, pageNumber: page }),
    docPatch: (d) => setPdfUnderlayPage(d, pdf.id, page),
    pushUndo: true,
    logs: [pdfClipEn('switched', { name: pdf.name, page, count: pdf.pageCount })],
  };
}

const PDF_NEXT_PAGE = { label: 'Next Page', labelDa: 'Næste side', keyword: 'NEXT' };
const PDF_PREV_PAGE = { label: 'Prev Page', labelDa: 'Forrige side', keyword: 'PREV' };
const PDF_UNLOCK = { label: 'Unlock Layer', labelDa: 'Lås laget op', keyword: 'UNLOCK' };

function pdfClipCornerState(pdfEnt: PdfUnderlayEntity): ActiveCommandState {
  return {
    name: 'PDFCLIP',
    step: 0,
    prompt: pdfClipEn('corner1', { name: pdfEnt.name, page: pdfEnt.pageNumber, count: pdfEnt.pageCount }),
    options: [
      { label: 'Remove Clip', labelDa: 'Fjern afskæring', keyword: 'OFF' },
      PDF_NEXT_PAGE,
      PDF_PREV_PAGE,
      { label: 'Page #', labelDa: 'Side nr.', keyword: 'PAGE' },
    ],
    points: [],
    entityIds: [pdfEnt.id],
  };
}

function startPdfClipCorners(pdfEnt: PdfUnderlayEntity, logs: string[] = []): CommandActionResult {
  return {
    nextState: pdfClipCornerState(pdfEnt),
    logs: [...logs, pdfClipEn('start', { name: pdfEnt.name, count: pdfEnt.pageCount })],
  };
}

const pdfClipPick = (prompt = pdfClipEn('pick')): ActiveCommandState => ({
  name: 'PDFCLIP',
  mode: 'PICKOBJ',
  step: 0,
  prompt,
  options: [],
  points: [],
});

/**
 * S3: a locked PDF underlay is named with its layer and offers a 1-click unlock. The pick step stays
 * open, so the user can also click another underlay or press Esc. `entityIds` holds the locked target.
 */
function lockedPdfClip(pdf: PdfUnderlayEntity, doc: CadDocument): CommandActionResult {
  const layer = getLayer(doc, pdf.layer)?.name ?? pdf.layer;
  const others = doc.entities.some((e) => e.id !== pdf.id && isPickablePdf(e, doc));
  return {
    nextState: {
      ...pdfClipPick(pdfClipEn(others ? 'locked' : 'lockedOnly', { name: pdf.name, layer })),
      options: [PDF_UNLOCK],
      entityIds: [pdf.id],
    },
    logs: [pdfClipEn('lockedLog', { name: pdf.name, layer })],
  };
}

function unlockPdfClipLayer(pdf: PdfUnderlayEntity, doc: CadDocument): CommandActionResult {
  const layer = getLayer(doc, pdf.layer);
  if (!layer) return startPdfClipCorners(pdf);
  return {
    ...startPdfClipCorners(pdf, [pdfClipEn('unlocked', { layer: layer.name })]),
    docPatch: (d) => ({ ...d, layers: d.layers.map((l) => (l.name === layer.name ? { ...l, locked: false } : l)) }),
    pushUndo: true,
  };
}

/**
 * Desk2D v4.1 / v5.0 Competitor-Gap Commands (GAP-01 – GAP-15).
 */
export function tryStartV5Command(
  cmd: string,
  doc: CadDocument,
  selectedIds: ReadonlySet<string>,
): CommandActionResult | null {
  switch (cmd) {
    // GAP-01: Raster-to-Vector Image Tracer
    case 'IMAGETRACE': {
      const selImage = doc.entities.find(
        (e): e is ImageEntity => e.type === 'image' && selectedIds.has(e.id),
      );
      if (selImage) {
        const traced = traceImageUnderlayEntity(doc, selImage);
        if (traced.contourCount > 0) {
          return {
            nextState: null,
            docPatch: () => traced.doc,
            pushUndo: true,
            selection: new Set(traced.createdIds),
            logs: [
              historyLineCount(traced.contourCount,
                'IMAGETRACE: Traced "{name}" into 1 closed vector polyline on layer TRACED_VECTORS. Use IMAGETRACE without selection for interactive threshold preview.',
                'IMAGETRACE: Traced "{name}" into {count} closed vector polylines on layer TRACED_VECTORS. Use IMAGETRACE without selection for interactive threshold preview.',
                { name: selImage.name }),
            ],
          };
        }
      }
      return {
        nextState: null,
        openDialog: 'v5Studio',
        dialogTab: 'trace',
        logs: ['IMAGETRACE: Opened Raster-to-Vector Image Tracer dialog.'],
      };
    }

    // GAP-02: 1:1 Tiled / Poster Print
    case 'TILEDPLOT':
      return {
        nextState: null,
        openDialog: 'plot',
        dialogTab: 'tiled',
        logs: ['TILEDPLOT: Opened Plot dialog with 1:1 Multi-Sheet Tiled Poster Print enabled.'],
      };

    // GAP-04: ASCII / CSV Point & Coordinate Import
    case 'IMPORTPOINTS':
      return {
        nextState: null,
        openDialog: 'v5Studio',
        dialogTab: 'points',
        logs: ['IMPORTPOINTS: Opened ASCII / CSV Point & Coordinate Importer.'],
      };

    // GAP-06: Multilingual UI Toggle / Selector (13 languages)
    case 'LANGUAGE':
      return {
        nextState: null,
        exportAction: 'toggleLanguage',
        logs: ['LANGUAGE: Switched UI language (EN/DA/DE/ES/FR/IT/NL/PL/PT/SV/NO/TR/ZH). International English CAD commands remain active.'],
      };

    // GAP-07: Live PDF Underlay Attach & Clip
    case 'PDFATTACH':
      return {
        nextState: null,
        exportAction: 'pdfAttach',
        logs: ['PDFATTACH: Select a .pdf file to attach as a live snapped & clippable PDF underlay.'],
      };

    case 'PDFCLIP': {
      let hasPdf = false;
      let canPick = false;
      let selected: PdfUnderlayEntity | undefined;
      let selectedCount = 0;
      const lockedSelected: PdfUnderlayEntity[] = [];
      const locked: PdfUnderlayEntity[] = [];
      for (const entity of doc.entities) {
        if (entity.type !== 'pdfunderlay') continue;
        hasPdf = true;
        if (!isEntityVisible(entity, doc)) continue;
        if (isEntityLocked(entity, doc)) {
          locked.push(entity);
          if (selectedIds.has(entity.id)) lockedSelected.push(entity);
        } else {
          canPick = true;
          if (selectedIds.has(entity.id) && ++selectedCount === 1) selected = entity;
        }
      }
      // Multiple editable PDFs need an explicit target, regardless of drawing order.
      if (selected && selectedCount === 1) return startPdfClipCorners(selected);
      // S3: one selected PDF on a locked layer (noun-first) names the lock and offers to unlock it.
      if (!selectedCount && lockedSelected.length === 1) return lockedPdfClip(lockedSelected[0], doc);
      if (!canPick && locked.length === 1) return lockedPdfClip(locked[0], doc);
      if (!canPick && locked.length > 1) return { nextState: pdfClipPick(pdfClipEn('allLocked')) };
      if (!canPick) {
        return {
          nextState: null,
          logs: [pdfClipEn(hasPdf ? 'hidden' : 'none')],
        };
      }
      return { nextState: pdfClipPick() };
    }

    // GAP-09: Multi-File Sheet Set Manager
    case 'SHEETSET':
      return {
        nextState: null,
        openDialog: 'v5Studio',
        dialogTab: 'sheetset',
        logs: ['SHEETSET: Opened Multi-File Sheet Set Manager.'],
      };

    // GAP-10: Isometric / Dimetric / Cabinet / Cavalier / Cylinder 2D Projection
    // Verb-first selection, placement ghost and Cylinder radius live in powerEditCommands.ts (one projection UI).
    case 'ISOPROJECT': {
      return {
        nextState: {
          name: 'ISOPROJECT',
          step: 0,
          prompt: 'ISOPROJECT: Choose projection [Top/Left/Right/Dimetric/Cabinet/Cavalier/Cylinder] or Enter for Iso-Top:',
          options: [
            { label: 'Iso Top', keyword: 'TOP' },
            { label: 'Iso Left', keyword: 'LEFT' },
            { label: 'Iso Right', keyword: 'RIGHT' },
            { label: 'Dimetric', keyword: 'DIMETRIC' },
            { label: 'Cabinet', keyword: 'CABINET' },
            { label: 'Cavalier', keyword: 'CAVALIER' },
            { label: 'Cylinder', keyword: 'CYLINDER' },
          ],
          points: [],
          entityIds: Array.from(selectedIds),
        },
        logs: [historyLineCount(selectedIds.size,
          'ISOPROJECT: 1 object selected. Pick projection plane (TOP/LEFT/RIGHT/DIMETRIC/CABINET/CAVALIER/CYLINDER).',
          'ISOPROJECT: {count} objects selected. Pick projection plane (TOP/LEFT/RIGHT/DIMETRIC/CABINET/CAVALIER/CYLINDER).')],
      };
    }

    // GAP-11: CSV / Excel (.xlsx) Data Link
    case 'DATALINK':
      return {
        nextState: null,
        openDialog: 'dataLink',
        logs: ['DATALINK: Opened CSV / TSV / Excel (.xlsx) Data Link Manager.'],
      };

    // GAP-14: Parametric ISO / DIN Standard Parts & Involute Gears
    case 'STDPART':
      return {
        nextState: null,
        openDialog: 'v5Studio',
        dialogTab: 'stdpart',
        logs: ['STDPART: Opened ISO / DIN Standard Parts & Involute Spur Gear generator.'],
      };

    case 'GEAR':
      return {
        nextState: null,
        openDialog: 'v5Studio',
        dialogTab: 'stdpart:gear',
        logs: ['GEAR: Opened DIN 867 Involute Spur Gear generator.'],
      };

    default:
      return null;
  }
}

export function tryHandleV5CommandPoint(
  state: ActiveCommandState,
  worldPt: Point2D,
  doc: CadDocument,
  pickTol: number,
): CommandActionResult | null {
  if (state.name === 'PDFCLIP') {
    if (state.mode === 'PICKOBJ') {
      const hit = pickBestEntity(doc, worldPt, pickTol, (e) => isPickablePdf(e, doc));
      if (hit?.type === 'pdfunderlay') return startPdfClipCorners(hit);
      const locked = pickBestEntity(doc, worldPt, pickTol, (e) => isLockedPdf(e, doc));
      if (locked?.type === 'pdfunderlay') return lockedPdfClip(locked, doc);
      return { nextState: state, logs: [pdfClipEn('miss')] };
    }
    const id = state.entityIds?.[0];
    if (!id) return { nextState: null, logs: [pdfClipEn('missing')] };
    if (state.step === 0) {
      return {
        nextState: {
          ...state,
          step: 1,
          points: [worldPt],
          basePoint: worldPt,
          prompt: pdfClipEn('corner2'),
        },
      };
    }
    const bb = bboxFromRect(state.points[0], worldPt);
    const poly: Point2D[] = [
      { x: bb.minX, y: bb.minY },
      { x: bb.maxX, y: bb.minY },
      { x: bb.maxX, y: bb.maxY },
      { x: bb.minX, y: bb.maxY },
    ];
    return {
      nextState: null,
      docPatch: (d) => setPdfUnderlayClip(d, id, poly),
      pushUndo: true,
      logs: [pdfClipEn('applied')],
    };
  }
  return null;
}

const PROJ_MODE_MAP: Record<string, Projection2DMode> = {
  TOP: 'iso-top',
  T: 'iso-top',
  'ISO-TOP': 'iso-top',
  LEFT: 'iso-left',
  L: 'iso-left',
  'ISO-LEFT': 'iso-left',
  RIGHT: 'iso-right',
  R: 'iso-right',
  'ISO-RIGHT': 'iso-right',
  DIMETRIC: 'dimetric',
  D: 'dimetric',
  CABINET: 'cabinet',
  CAB: 'cabinet',
  CAVALIER: 'cavalier',
  CAV: 'cavalier',
  CYLINDER: 'cylinder',
  CYL: 'cylinder',
};

export function tryHandleV5CommandInput(
  state: ActiveCommandState,
  rawInput: string,
  doc: CadDocument,
): CommandActionResult | null {
  const upper = rawInput.trim().toUpperCase();

  if (state.name === 'PDFCLIP') {
    const keyword = pdfClipKeyword(rawInput);
    if (state.mode === 'PICKOBJ') {
      const target = state.entityIds?.[0];
      const lockedPdf = target ? doc.entities.find((e): e is PdfUnderlayEntity => e.id === target && e.type === 'pdfunderlay') : undefined;
      if (lockedPdf && keyword === 'UNLOCK') {
        return isLockedPdf(lockedPdf, doc) ? unlockPdfClipLayer(lockedPdf, doc) : startPdfClipCorners(lockedPdf);
      }
      // S1: typed text also changes the prompt, so the hint is visible without the history.
      return {
        nextState: upper && !lockedPdf ? { ...state, prompt: pdfClipEn('pickHint') } : state,
        logs: [lockedPdf ? pdfClipEn('lockedLog', { name: lockedPdf.name, layer: getLayer(doc, lockedPdf.layer)?.name ?? lockedPdf.layer }) : pdfClipEn('pickLog')],
      };
    }
    const id = state.entityIds?.[0];
    const pdfEnt = doc.entities.find((e): e is PdfUnderlayEntity => e.id === id && e.type === 'pdfunderlay');
    if (!id || !pdfEnt) return { nextState: null, logs: [pdfClipEn('gone')] };
    if (keyword === 'OFF') {
      if (!pdfEnt.clipPolygon?.length) {
        return { nextState: null, logs: [pdfClipEn('noClip', { name: pdfEnt.name })] };
      }
      return {
        nextState: null,
        docPatch: (d) => setPdfUnderlayClip(d, id, undefined),
        pushUndo: true,
        logs: [pdfClipEn('removed', { name: pdfEnt.name })],
      };
    }
    if (keyword === 'NEXT' || keyword === 'PREV') {
      const nextPg = keyword === 'NEXT'
        ? Math.min(pdfEnt.pageCount, pdfEnt.pageNumber + 1)
        : Math.max(1, pdfEnt.pageNumber - 1);
      return switchPdfClipPage(pdfEnt, nextPg);
    }
    if (keyword === 'PAGE') {
      return {
        nextState: {
          ...state,
          prompt: pdfClipEn('pagePrompt', { name: pdfEnt.name, count: pdfEnt.pageCount }),
          options: [PDF_NEXT_PAGE, PDF_PREV_PAGE],
        },
      };
    }
    const pageNum = pdfClipPageNumber(rawInput);
    if (pageNum !== null && pageNum >= 1 && pageNum <= pdfEnt.pageCount) {
      return switchPdfClipPage(pdfEnt, pageNum);
    }
    if (pageNum !== null) {
      return {
        nextState: state,
        logs: [pdfClipEn('range', { count: pdfEnt.pageCount })],
      };
    }
    return null;
  }

  if (state.name === 'ISOPROJECT') {
    const mode: Projection2DMode = upper === '' ? 'iso-top' : PROJ_MODE_MAP[upper];
    if (!mode) {
      return {
        nextState: state,
        logs: [historyLine('ISOPROJECT: Unknown mode "{input}". Use TOP, LEFT, RIGHT, DIMETRIC, CABINET, CAVALIER, or CYLINDER.', { input: rawInput })],
      };
    }
    const ids = state.entityIds ?? [];
    const res = projectEntities2D(doc, ids, { mode, keepOriginal: true });
    if (res.createdIds.length === 0) {
      return {
        nextState: null,
        logs: [
          historyLine('ISOPROJECT: Selected entities could not be projected{unsupported}.', {
            unsupported: res.skippedTypes.length ? historyPart(' (unsupported: {types})', { types: res.skippedTypes.join(', ') }) : '',
          }),
        ],
      };
    }
    return {
      nextState: null,
      docPatch: () => res.doc,
      pushUndo: true,
      selection: new Set(res.createdIds),
      logs: [
        historyLine('ISOPROJECT ({mode}): Projected {objects} -> {entities}{skipped}.', {
          mode,
          objects: historyCount(res.projectedCount, '1 object', '{count} objects'),
          entities: historyCount(res.createdIds.length, '1 projected entity', '{count} projected entities'),
          skipped: res.skippedCount > 0 ? historyPart(' ({count} skipped: {types})', { count: res.skippedCount, types: res.skippedTypes.join(', ') }) : '',
        }),
      ],
    };
  }

  return null;
}

export function quickInsertStandardPartFromCli(
  doc: CadDocument,
  kind: StandardPartKind,
  size: MetricSize = 'M8',
): { doc: CadDocument; blockName: string; insertId: string } {
  return insertStandardPartInDocument(doc, { kind, size, view: 'top' });
}
