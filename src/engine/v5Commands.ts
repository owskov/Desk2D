import { bboxFromRect, Point2D, Projection2DMode } from '@geom/index';
import {
  CadDocument,
  CadEntity,
  ImageEntity,
  isEntityLocked,
  isEntityVisible,
  pickBestEntity,
  PdfUnderlayEntity,
  projectEntities2D,
  setPdfUnderlayClip,
  setPdfUnderlayPage,
} from '@core/index';
import { traceImageUnderlayEntity } from '@export/index';
import { insertStandardPartInDocument, MetricSize, StandardPartKind } from '@niche/index';
import type { ActiveCommandState, CommandActionResult } from './commandRunner';
import { historyCount, historyLine, historyLineCount, historyPart } from '@core/historyMessage';

function isPickablePdf(entity: CadEntity, doc: CadDocument): entity is PdfUnderlayEntity {
  return entity.type === 'pdfunderlay' && isEntityVisible(entity, doc) && !isEntityLocked(entity, doc);
}

function switchPdfClipPage(pdf: PdfUnderlayEntity, page: number): CommandActionResult {
  if (page === pdf.pageNumber) {
    return {
      nextState: null,
      logs: [historyLine('PDFCLIP: "{name}" is already on page {page}/{pages}.', { name: pdf.name, page, pages: pdf.pageCount })],
    };
  }
  return {
    nextState: null,
    docPatch: (d) => setPdfUnderlayPage(d, pdf.id, page),
    pushUndo: true,
    logs: [historyLine('PDFCLIP: Switched "{name}" to page {page}/{pages}.', { name: pdf.name, page, pages: pdf.pageCount })],
  };
}

const PDF_NEXT_PAGE = { label: 'Next Page', labelDa: 'Næste side', keyword: 'NEXT' };
const PDF_PREV_PAGE = { label: 'Prev Page', labelDa: 'Forrige side', keyword: 'PREV' };

function startPdfClipCorners(pdfEnt: PdfUnderlayEntity): CommandActionResult {
  return {
    nextState: {
      name: 'PDFCLIP',
      step: 0,
      prompt: `PDFCLIP (${pdfEnt.name}, p.${pdfEnt.pageNumber}/${pdfEnt.pageCount}): Pick first clip corner, or [OFF/NEXT/PREV/PAGE <n>]:`,
      promptDa: `PDFCLIP (${pdfEnt.name}, s.${pdfEnt.pageNumber}/${pdfEnt.pageCount}): Klik første hjørne af afskæringen, eller [OFF/NEXT/PREV/PAGE <n>]:`,
      options: [
        { label: 'Remove Clip', labelDa: 'Fjern afskæring', keyword: 'OFF' },
        PDF_NEXT_PAGE,
        PDF_PREV_PAGE,
        { label: 'Page #', labelDa: 'Side nr.', keyword: 'PAGE' },
      ],
      points: [],
      entityIds: [pdfEnt.id],
    },
    logs: [historyLine('PDFCLIP: Pick 2 corners to clip "{name}", type OFF to remove clip, NEXT/PREV, or PAGE <n> (1..{pages}).', { name: pdfEnt.name, pages: pdfEnt.pageCount })],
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

    // GAP-06: Multilingual UI Toggle / Selector (11 languages)
    case 'LANGUAGE':
      return {
        nextState: null,
        exportAction: 'toggleLanguage',
        logs: ['LANGUAGE: Switched UI language (EN/DA/DE/ES/FR/IT/NL/PL/PT/SV/NO). International English CAD commands remain active.'],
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
      for (const entity of doc.entities) {
        if (entity.type !== 'pdfunderlay') continue;
        hasPdf = true;
        if (!isPickablePdf(entity, doc)) continue;
        canPick = true;
        if (!selectedIds.size) break;
        if (!selectedIds.has(entity.id)) continue;
        if (selected) {
          // Multiple editable PDFs need an explicit target, regardless of drawing order.
          selected = undefined;
          break;
        }
        selected = entity;
        if (selectedIds.size === 1) break;
      }
      if (selected) return startPdfClipCorners(selected);
      if (!canPick) {
        return {
          nextState: null,
          logs: [hasPdf
            ? 'PDFCLIP: Make a PDF underlay visible and unlock or thaw its layer, then try again.'
            : 'PDFCLIP: No PDF underlay in this drawing. Attach one with PDFATTACH.'],
        };
      }
      return {
        nextState: {
          name: 'PDFCLIP',
          mode: 'PICKOBJ',
          step: 0,
          prompt: 'PDFCLIP: Click the PDF underlay to clip or change pages:',
          promptDa: 'PDFCLIP: Klik på PDF-underlaget for at beskære eller skifte side:',
          options: [],
          points: [],
        },
      };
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
      const locked = pickBestEntity(doc, worldPt, pickTol, (e) => e.type === 'pdfunderlay' && isEntityVisible(e, doc) && isEntityLocked(e, doc));
      return {
        nextState: state,
        logs: [locked
          ? 'PDFCLIP: That PDF underlay is on a locked layer. Unlock the layer, then click it again.'
          : 'PDFCLIP: No selectable PDF underlay there. Click on or inside a PDF underlay.'],
      };
    }
    const id = state.entityIds?.[0];
    if (!id) return { nextState: null, logs: ['PDFCLIP: Missing target PDF underlay.'] };
    if (state.step === 0) {
      return {
        nextState: {
          ...state,
          step: 1,
          points: [worldPt],
          basePoint: worldPt,
          prompt: 'PDFCLIP: Specify opposite rectangular clip corner:',
          promptDa: 'PDFCLIP: Klik det modsatte hjørne af afskæringen:',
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
      logs: ['PDFCLIP: Applied rectangular clipping boundary to PDF underlay.'],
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
    if (state.mode === 'PICKOBJ') return { nextState: state, logs: ['PDFCLIP: Click a PDF underlay in the drawing, or press Esc to cancel.'] };
    const id = state.entityIds?.[0];
    const pdfEnt = doc.entities.find((e): e is PdfUnderlayEntity => e.id === id && e.type === 'pdfunderlay');
    if (!id || !pdfEnt) return { nextState: null, logs: ['PDFCLIP: Target PDF underlay no longer exists.'] };
    if (upper === 'OFF' || upper === 'REMOVE' || upper === 'CLEAR') {
      if (!pdfEnt.clipPolygon?.length) {
        return { nextState: null, logs: [historyLine('PDFCLIP: "{name}" has no clipping boundary.', { name: pdfEnt.name })] };
      }
      return {
        nextState: null,
        docPatch: (d) => setPdfUnderlayClip(d, id, undefined),
        pushUndo: true,
        logs: [historyLine('PDFCLIP: Removed clipping boundary from "{name}".', { name: pdfEnt.name })],
      };
    }
    if (upper === 'NEXT' || upper === 'PREV') {
      const nextPg = upper === 'NEXT'
        ? Math.min(pdfEnt.pageCount, pdfEnt.pageNumber + 1)
        : Math.max(1, pdfEnt.pageNumber - 1);
      return switchPdfClipPage(pdfEnt, nextPg);
    }
    if (upper === 'PAGE' || upper === 'P') {
      return {
        nextState: {
          ...state,
          prompt: `PDFCLIP (${pdfEnt.name}): Enter page number (1–${pdfEnt.pageCount}):`,
          promptDa: `PDFCLIP (${pdfEnt.name}): Angiv sidenummer (1–${pdfEnt.pageCount}):`,
          options: [PDF_NEXT_PAGE, PDF_PREV_PAGE],
        },
      };
    }
    const pagePrefixM = /^(?:PAGE|P)\s+(\d+)$/.exec(upper);
    const pageNum = pagePrefixM ? parseInt(pagePrefixM[1], 10) : /^\d+$/.test(upper) ? parseInt(upper, 10) : NaN;
    if (Number.isInteger(pageNum) && pageNum >= 1 && pageNum <= pdfEnt.pageCount) {
      return switchPdfClipPage(pdfEnt, pageNum);
    }
    if (pagePrefixM || /^\d+$/.test(upper)) {
      return {
        nextState: state,
        logs: [historyLine('PDFCLIP: Page number out of range (valid: 1–{pages}).', { pages: pdfEnt.pageCount })],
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
