import { bboxCenter, bboxSize, isBBoxValid } from '@geom/index';
import {
  PAPER_SIZES_MM,
  type CadDocument,
  type LayoutConfig,
  type PaperViewport,
  type documentBBox,
} from '@core/index';
import {
  computeViewportModelTransform,
  normalizeViewportTwistRad,
  viewportFileLayer,
  viewportWcsToDcsCenter,
} from '@core/paperSheet';

export function emitPaperSpaceViewports(
  b: { pair(code: number, value: string | number): void; nextHandle(): string; names?: { layer(raw: string): string } },
  layout: LayoutConfig | undefined,
  doc: CadDocument,
  ownerHandle: string,
  layerHandleMap: Map<string, string>,
  modelBb: ReturnType<typeof documentBBox>,
): void {
  const baseSz = PAPER_SIZES_MM[layout?.paperSize ?? 'A3'] ?? PAPER_SIZES_MM.A3;
  const isLand = (layout?.orientation ?? 'landscape') === 'landscape';
  const pw = isLand ? Math.max(baseSz.width, baseSz.height) : Math.min(baseSz.width, baseSz.height);
  const ph = isLand ? Math.min(baseSz.width, baseSz.height) : Math.max(baseSz.width, baseSz.height);

  // Mandatory Paper Space overall viewport (ID = 1)
  b.pair(0, 'VIEWPORT');
  b.pair(5, b.nextHandle());
  b.pair(330, ownerHandle);
  b.pair(100, 'AcDbEntity');
  b.pair(67, 1);
  b.pair(8, '0');
  b.pair(100, 'AcDbViewport');
  b.pair(10, pw * 0.5);
  b.pair(20, ph * 0.5);
  b.pair(30, 0);
  b.pair(40, pw);
  b.pair(41, ph);
  b.pair(68, 1);
  b.pair(69, 1);
  b.pair(12, pw * 0.5);
  b.pair(22, ph * 0.5);
  b.pair(13, 0);
  b.pair(23, 0);
  b.pair(14, 10);
  b.pair(24, 10);
  b.pair(15, 10);
  b.pair(25, 10);
  b.pair(16, 0);
  b.pair(26, 0);
  b.pair(36, 1);
  b.pair(17, 0);
  b.pair(27, 0);
  b.pair(37, 0);
  b.pair(42, 50);
  b.pair(43, 0);
  b.pair(44, 0);
  b.pair(45, ph);
  b.pair(50, 0);
  b.pair(51, 0);
  b.pair(72, 100);
  b.pair(90, 32800);
  b.pair(281, 0);
  b.pair(71, 1);
  b.pair(74, 0);
  b.pair(110, 0);
  b.pair(120, 0);
  b.pair(130, 0);
  b.pair(111, 1);
  b.pair(121, 0);
  b.pair(131, 0);
  b.pair(112, 0);
  b.pair(122, 1);
  b.pair(132, 0);
  b.pair(79, 0);
  b.pair(146, 0);

  const vps: PaperViewport[] = layout?.viewports ?? [];
  if (vps.length === 0) return;

  const validBb = isBBoxValid(modelBb) ? modelBb : { minX: -50, minY: -50, maxX: 50, maxY: 50 };
  const modelCenter = bboxCenter(validBb);
  const modelSize = bboxSize(validBb);
  const fitBox = { size: modelSize, center: modelCenter };

  for (let vi = 0; vi < vps.length; vi++) {
    const vp = vps[vi];
    const vpW = Math.max(1, vp.width);
    const vpH = Math.max(1, vp.height);
    const cx = vp.x + vpW * 0.5;
    const cy = vp.y + vpH * 0.5;
    const hasCam = vp.scale > 0 && vp.camera && Number.isFinite(vp.camera.x) && Number.isFinite(vp.camera.y);
    const vpt = computeViewportModelTransform(
      {
        ...vp,
        width: vpW,
        height: vpH,
        camera: hasCam ? vp.camera : { x: modelCenter.x, y: modelCenter.y, zoom: 1 },
      },
      doc.settings.units,
      fitBox,
    );
    const twistRad = normalizeViewportTwistRad(vp.viewTwistAngle);
    const dcsCenter = viewportWcsToDcsCenter({ x: vpt.modelCx, y: vpt.modelCy }, twistRad);
    const viewHeight = Math.max(1e-3, vpH / Math.max(1e-9, vpt.paperMmPerModelUnit));
    let twistDeg = twistRad === 0 ? 0 : (((twistRad * 180) / Math.PI) % 360 + 360) % 360;
    if (Math.abs(twistDeg) < 1e-9 || Math.abs(360 - twistDeg) < 1e-9) twistDeg = 0;
    const statusFlags = 32800 | (vp.locked ? 16384 : 0);
    b.pair(0, 'VIEWPORT');
    b.pair(5, b.nextHandle());
    b.pair(330, ownerHandle);
    b.pair(100, 'AcDbEntity');
    b.pair(67, 1);
    // A frame that does not print goes on DEFPOINTS (or its own non-printing layer), as other CAD programs expect.
    const vpLayer = viewportFileLayer(doc, vp);
    b.pair(8, b.names ? b.names.layer(vpLayer) : vpLayer);
    b.pair(100, 'AcDbViewport');
    b.pair(10, cx);
    b.pair(20, cy);
    b.pair(30, 0);
    b.pair(40, vpW);
    b.pair(41, vpH);
    b.pair(68, 2);
    b.pair(69, vi + 2);
    b.pair(12, dcsCenter.x);
    b.pair(22, dcsCenter.y);
    b.pair(13, 0);
    b.pair(23, 0);
    b.pair(14, 10);
    b.pair(24, 10);
    b.pair(15, 10);
    b.pair(25, 10);
    b.pair(16, 0);
    b.pair(26, 0);
    b.pair(36, 1);
    b.pair(17, 0);
    b.pair(27, 0);
    b.pair(37, 0);
    b.pair(42, 50);
    b.pair(43, 0);
    b.pair(44, 0);
    b.pair(45, viewHeight);
    b.pair(50, 0);
    b.pair(51, twistDeg);
    b.pair(72, 100);
    b.pair(90, statusFlags);
    // External readers that discard comment metadata still need the same layer visibility.
    const hidden = new Set((vp.frozenLayers ?? []).map(name => name.toUpperCase()));
    for (const [name, override] of Object.entries(vp.layerOverrides ?? {})) {
      if (override?.visible === false || override?.frozen === true) hidden.add(name.toUpperCase());
    }
    for (const fl of hidden) {
      const lh = layerHandleMap.get(fl);
      // Official AutoCAD DXF spec & ezdxf: group 331 = soft-pointer ID/handle to frozen layer object
      if (lh) b.pair(331, lh);
    }
    b.pair(281, 0);
    b.pair(71, 1);
    b.pair(74, 0);
    b.pair(110, 0);
    b.pair(120, 0);
    b.pair(130, 0);
    b.pair(111, 1);
    b.pair(121, 0);
    b.pair(131, 0);
    b.pair(112, 0);
    b.pair(122, 1);
    b.pair(132, 0);
    b.pair(79, 0);
    b.pair(146, 0);
  }
}
