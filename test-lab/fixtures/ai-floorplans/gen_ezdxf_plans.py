# Synthetic floor plans written with the MIT-licensed 'ezdxf' package (1.4.5), the usual Python DXF
# writer behind generated floor plans. Usage: python -I gen_ezdxf_plans.py <outDir>
# test-lab/corpus/public/regressions/ai-plan-ezdxf-dstyle-mm.dxf is ai-plan-ezdxf-r2010-mm.dxf from this script.
import sys, os
import ezdxf
from ezdxf import units
from ezdxf.enums import TextEntityAlignment

out = sys.argv[1]

def plan(ver, unit, f, name, dim_override=None, r12=False, area_unit='m²'):
    doc = ezdxf.new(ver, setup=True, units=unit)
    if unit == units.IN:
        doc.header['$MEASUREMENT'] = 0
        doc.header['$LUNITS'] = 4
    for n, c in [('A-WALL', 7), ('A-WALL-PATT', 8), ('A-DOOR', 3), ('A-GLAZ', 4), ('A-AREA', 2), ('A-AREA-IDEN', 2), ('A-ANNO-DIMS', 1)]:
        doc.layers.add(n, color=c)
    P = lambda pts: [(x * f, y * f) for x, y in pts]
    outer = [(0, 0), (10000, 0), (10000, 8000), (0, 8000)]
    inner = [(200, 200), (9800, 200), (9800, 7800), (200, 7800)]
    living = [(200, 200), (6000, 200), (6000, 7800), (200, 7800)]
    bed = [(6100, 200), (9800, 200), (9800, 7800), (6100, 7800)]
    msp = doc.modelspace()
    door = doc.blocks.new('DOOR_900')
    door.add_line((0, 0), (0, 900 * f))
    door.add_arc((0, 0), 900 * f, 0, 90)
    win = doc.blocks.new('WINDOW_1200')
    for y in (0, 100, 200):
        win.add_line((0, y * f), (1200 * f, y * f))
    if r12:
        msp.add_polyline2d(P(outer), close=True, dxfattribs={'layer': 'A-WALL'})
        msp.add_polyline2d(P(inner), close=True, dxfattribs={'layer': 'A-WALL'})
        pl = msp.add_polyline2d(P([(6050, 200), (6050, 7800)]), dxfattribs={'layer': 'A-WALL', 'default_start_width': 100 * f, 'default_end_width': 100 * f})
        for r in (living, bed):
            msp.add_polyline2d(P(r), close=True, dxfattribs={'layer': 'A-AREA'})
        msp.add_text('Stue 43,7 m²', height=300 * f, dxfattribs={'layer': 'A-AREA-IDEN'}).set_placement((3100 * f, 4000 * f), align=TextEntityAlignment.MIDDLE_CENTER)
        msp.add_text('Soveværelse 28,9 m²', height=300 * f, dxfattribs={'layer': 'A-AREA-IDEN'}).set_placement((7950 * f, 4000 * f), align=TextEntityAlignment.MIDDLE_CENTER)
    else:
        msp.add_lwpolyline(P(outer), close=True, dxfattribs={'layer': 'A-WALL'})
        msp.add_lwpolyline(P(inner), close=True, dxfattribs={'layer': 'A-WALL'})
        h = msp.add_hatch(color=256, dxfattribs={'layer': 'A-WALL-PATT'})
        h.paths.add_polyline_path(P(outer), is_closed=True, flags=ezdxf.const.BOUNDARY_PATH_EXTERNAL)
        h.paths.add_polyline_path(P(inner), is_closed=True, flags=ezdxf.const.BOUNDARY_PATH_OUTERMOST)
        msp.add_lwpolyline([(6050 * f, 200 * f, 100 * f, 100 * f), (6050 * f, 7800 * f, 100 * f, 100 * f)], format='xyse', dxfattribs={'layer': 'A-WALL'})
        # stair direction arrow: tapered first segment
        msp.add_lwpolyline([(1000 * f, 1000 * f, 300 * f, 0), (2500 * f, 1000 * f, 0, 0)], format='xyse', dxfattribs={'layer': 'A-AREA'})
        for r in (living, bed):
            msp.add_lwpolyline(P(r), close=True, dxfattribs={'layer': 'A-AREA'})
        hb = msp.add_hatch(color=256, dxfattribs={'layer': 'A-AREA'})
        hb.set_pattern_fill('ANSI31', scale=(100 if f == 1 else 100 * f))
        hb.paths.add_polyline_path(P(bed), is_closed=True)
        msp.add_mtext(f'Living room\\P43.7 {area_unit}', dxfattribs={'layer': 'A-AREA-IDEN', 'char_height': 300 * f}).set_location((3100 * f, 4000 * f), attachment_point=5)
        msp.add_mtext(f'{{\\fArial|b1;Bedroom}}\\P28.9 {area_unit}', dxfattribs={'layer': 'A-AREA-IDEN', 'char_height': 300 * f}).set_location((7950 * f, 4000 * f), attachment_point=5)
        msp.add_text('GROUND FLOOR PLAN', height=400 * f, dxfattribs={'layer': 'A-AREA-IDEN'}).set_placement((5000 * f, 8600 * f), align=TextEntityAlignment.MIDDLE_CENTER)
    msp.add_blockref('DOOR_900', (6000 * f, 3000 * f), dxfattribs={'layer': 'A-DOOR', 'rotation': 90})
    msp.add_blockref('DOOR_900', (2000 * f, 0), dxfattribs={'layer': 'A-DOOR'})
    msp.add_blockref('WINDOW_1200', (7500 * f, 7800 * f), dxfattribs={'layer': 'A-GLAZ'})
    ov = dim_override or {}
    d = msp.add_linear_dim(base=(0, -600 * f), p1=(0, 0), p2=(10000 * f, 0), dimstyle='EZDXF', override=ov, dxfattribs={'layer': 'A-ANNO-DIMS'})
    d.render()
    d2 = msp.add_aligned_dim(p1=(10000 * f, 0), p2=(10000 * f, 8000 * f), distance=600 * f, dimstyle='EZDXF', override=ov, dxfattribs={'layer': 'A-ANNO-DIMS'})
    d2.render()
    doc.saveas(os.path.join(out, name))

plan('R2010', units.MM, 1, 'ai-plan-ezdxf-r2010-mm.dxf', dim_override={'dimtxt': 250, 'dimasz': 150, 'dimexe': 100, 'dimexo': 50, 'dimdec': 0, 'dimlfac': 1})
plan('R2018', units.M, 0.001, 'ai-plan-ezdxf-r2018-m.dxf', dim_override={'dimtxt': 0.25, 'dimasz': 0.15, 'dimdec': 2})
plan('R2013', units.IN, 1 / 25.4, 'ai-plan-ezdxf-r2013-in.dxf', dim_override={'dimtxt': 9, 'dimasz': 6, 'dimlunit': 4, 'dimdec': 4, 'dimlfac': 1}, area_unit='sq ft')
plan('R12', units.MM, 1, 'ai-plan-ezdxf-r12-mm.dxf', dim_override={'dimtxt': 250, 'dimasz': 150, 'dimlfac': 1}, r12=True)
print('ok')
