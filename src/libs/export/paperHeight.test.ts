import { expect, it } from 'vitest';
import { createBlankDocument, makeBaseProps, type CadDocument, type CadEntity } from '@core/index';
import { parseDxf } from '@dxf/parser';
import { writeDxf } from '@dxf/writer';
import { parseDwg } from '@dwg/reader';
import { writeDwgR2000 } from '@dwg/r2000Writer';
import { serializeProject, deserializeProject } from './projectIO';
import { exportDocumentToPdf } from './pdfExporter';
import { startCommand, handleCommandPoint, handleCommandInput } from '../../engine/commandRunner';
import { exportDocumentToGcode, analyzeCamContours } from '@cam/camOps';
import { nestParts2D } from '@cam/nestingEngine';
import { cloneEntity, createWBlockDocument } from '@core/index';
import { editedView, forPaper, setPaperHeight, readPaperHeight } from '@core/paperHeight';
import { checkDimLegibility } from '@core/dimLegibility';
import { serializeTemplate, deserializeTemplate, serializeTemplateDwt } from './templateIO';
import { exportDocumentToSvg } from './svgExporter';
import { HELVETICA_CAP_EM } from '@core/textMetrics';

function drawing(units: 'mm' | 'in' = 'mm') {
  const d = createBlankDocument('Test', units);
  const u = units === 'mm' ? 1 : 25.4;
  const b = { ...makeBaseProps(d), paperHeightMm: 2.5 };
  d.entities = [
    { ...b, id: 'a', type: 'text', position: { x: 0, y: 0 }, height: 5 / u, text: 'HH', align: 'left', rotation: 0 },
    { ...b, id: 'b', type: 'dimension', dimType: 'radius', p1: { x: 0, y: 0 }, p2: { x: 200/u, y: 0 }, textPos: { x: 300/u, y: 100/u } },
  ] as CadEntity[];
  d.layouts = [{ ...d.layouts[0], paperSize: 'A3', orientation: 'landscape', showTitleBlock: false,
    viewports: [10, 20, 50].map((scale,i) => ({ id: 'v'+i, scale, camera: { x: 0, y: 0, zoom: 1 }, x: 12+132*i, y: 38,
      width: 120+i, height: 210, frozenLayers: [], locked: false, viewTwistAngle: i===1 ? Math.PI/6 : 0 })) }];
  return d;
}

function check(d: CadDocument) {
  expect(d.entities.find(e=>e.type==='text')).toMatchObject({ height: 125, paperHeightMm: 2.5 });
  expect(d.entities.find(e=>e.type==='dimension')).toMatchObject({ paperHeightMm: 2.5 });
}

it('keeps the paper height and a plain main-view size in F2D', () => check(deserializeProject(serializeProject(drawing()))));
it('keeps the paper height and a plain main-view size in DXF', () => check(parseDxf(writeDxf(drawing()))));
it('keeps the paper height and a plain main-view size in DWG', async () => check((await parseDwg(writeDwgR2000(drawing()), 'Test.dwg')).doc));
it.each(['mm', 'in'] as const)('prints one height in three views in %s', units => {
  const d = drawing(units);
  const pdf = new TextDecoder('latin1').decode(exportDocumentToPdf(d,d.layouts[0]));
  const sizes = [...pdf.matchAll(/([\d.]+) Tf[^()]*\(HH\) Tj/g)];
  expect(sizes).toHaveLength(3);
  for (const [,size] of sizes) expect(+size * HELVETICA_CAP_EM * 25.4/72).toBeCloseTo(2.5, 2);
});

it('uses the view last edited, otherwise the largest, without changing the model', () => {
  const d = drawing();
  const views = d.layouts[0].viewports!;
  editedView(views, views[0].id);
  expect(deserializeProject(serializeProject(d)).entities[0]).toMatchObject({ height: 25 });
  expect(d.entities[0]).toMatchObject({ height: 5 });
  expect(forPaper(d, 1/50).entities[0]).toMatchObject({ height: 125 });
  expect(forPaper(d, 1/10).entities[0]).toMatchObject({ height: 25 });
});

it('ignores a removed or unknown extension and invalid heights, including strings in a project', () => {
  const d = drawing();
  const plain = writeDxf(d).replaceAll('DESK2D_HEIGHT_1', 'UNRECOGNIZED');
  const text = parseDxf(plain).entities.find(e => e.type === 'text')!;
  expect(text).toMatchObject({ height: 125 });
  for (const value of ['0','-1','abc','Infinity','NaN','0x10','1e300',{},false,null]) {
    readPaperHeight(text, value);
    expect(text.paperHeightMm).toBeUndefined();
    const file = JSON.parse(serializeProject(d));
    file.document.entities[0].paperHeightMm = value;
    const r = deserializeProject(JSON.stringify(file));
    expect(r.entities[0].paperHeightMm).toBeUndefined();
    expect(r.entities[0]).toMatchObject({ height: 125 });
  }
});

it('honours VP freeze, off and overrides even if the same layer is visible in the detail', () => {
  const d = drawing();
  const l = d.layouts[0];
  const [detail,,plan] = l.viewports!;
  d.layers.push({ ...d.layers[0], name: 'Notes' });
  d.entities[1] = { ...d.entities[1], layer: 'Notes', paperHeightMm: undefined, dimScale: 10 } as CadEntity;
  d.entities.push({ ...makeBaseProps(d), type: 'line', id: 'bg', p1: {x:0,y:0}, p2:{x:200,y:200} });
  expect(checkDimLegibility(d, { ...l, viewports: [detail, plan] })?.status).toBe('tooSmall');
  for (const override of [{frozenLayers:['NOTES']}, {layerOverrides:{Notes:{visible:false}}}, {layerOverrides:{Notes:{frozen:true}}}]) {
    expect(checkDimLegibility(d, { ...l, viewports: [detail, {...plan,...override}] })).toBeNull();
  }
  d.entities[1] = setPaperHeight(d,d.entities[1],2.5);
  expect(checkDimLegibility(d,l)).toBeNull();
});

it('preserves copied notes, block definitions, templates and scaled references', async () => {
  const d = drawing();
  const copy = cloneEntity(d.entities[0],true);
  expect(copy.paperHeightMm).toBe(2.5);
  d.blocks.Note = { name:'Note', basePoint:{x:0,y:0}, entities:[copy] };
  expect(createWBlockDocument(d,{kind:'block',blockName:'Note'}).entities[0].paperHeightMm).toBe(2.5);
  for (const r of [deserializeTemplate(serializeTemplate(d)), (await parseDwg(serializeTemplateDwt(d),'Notes.dwt')).doc, parseDxf(writeDxf(d))]) {
    expect(r.blocks.Note.entities[0].paperHeightMm).toBe(2.5);
  }
  d.entities = [{ ...makeBaseProps(d), id:'ref', type:'xref', name:'Notes', fileName:'Notes.dxf',
    position:{x:0,y:0}, scaleX:2, scaleY:2, rotation:0, opacity:1, loaded:true, entities:[copy] } as CadEntity];
  expect(forPaper(d,0.02).entities[0]).toMatchObject({ entities:[{height:62.5,paperHeightMm:2.5}] });
  const r = parseDxf(writeDxf(d,{xrefsAsBlocks:true}));
  expect(r.entities[0]).toMatchObject({type:'xref',entities:[{paperHeightMm:2.5}]});
});

it('draws leaders, table notes and multiline text on one sheet and keeps their height on export', async () => {
  const d = drawing();
  const b = { ...makeBaseProps(d), paperHeightMm: 3 };
  d.entities = [
    { ...b, id:'m',type:'mtext',position:{x:0,y:0},height:12,width:900,rotation:0,lineSpacing:1.35,text:'NOTE' },
    { ...b, id:'l',type:'leader',points:[{x:0,y:0},{x:200,y:100}],textHeight:10,text:'LEAD' },
    { ...b, id:'t',type:'table',position:{x:-300,y:-100},rows:1,cols:1,colWidths:[500],rowHeights:[150],cells:[['CELL']],textHeight:10 },
  ] as CadEntity[];
  d.layouts[0].viewports = d.layouts[0].viewports!.slice(0,1);
  const pdf = new TextDecoder('latin1').decode(exportDocumentToPdf(d,d.layouts[0]));
  for (const name of ['NOTE','LEAD','CELL']) {
    const size = pdf.match(new RegExp('([\\d.]+) Tf[^()]*\\('+name+'\\) Tj'));
    expect(+(size?.[1] ?? 0)*HELVETICA_CAP_EM*25.4/72,name).toBeCloseTo(3,2);
  }
  for(const r of [parseDxf(writeDxf(d)),(await parseDwg(writeDwgR2000(d),'Notes.dwg')).doc]) {
    for(const text of ['NOTE','LEAD','CELL']) expect(r.entities.find(e=>'text' in e && e.text===text)?.paperHeightMm,text).toBe(3);
  }
});

it('uses the actual view scale in sheet SVG and leaves model/cutting SVG at 1:1', () => {
  const d = drawing();
  const cut = exportDocumentToSvg(d,{cutFile:true});
  d.activeSpace = d.layouts[0].id;
  const svg = exportDocumentToSvg(d);
  expect(svg).toContain('width="420mm"');
  expect(svg.match(/HH<\/text>/g)).toHaveLength(3);
  const angles = [...svg.matchAll(/rotate\(([-.\d]+)\) scale\(/g)];
  expect(Number(angles[1]?.[1])).toBeCloseTo(-30);
  const runs = [...svg.matchAll(/scale\(([.\d]+)\)[^>]*>\s*<text[^>]+font-size="([.\d]+)"/g)];
  expect(runs).toHaveLength(3);
  for (const [,ratio,size] of runs) expect(Number(ratio)*Number(size)*1467/2048).toBeCloseTo(2.5, 3);
  expect(exportDocumentToSvg(d,{cutFile:true})).toBe(cut);
});

it('transfers printed size via MATCHPROP and leaves the prior document available for undo', () => {
  const d = drawing();
  const first = d.entities[0];
  if (first.type !== 'text') throw new Error('Expected a note');
  d.entities = [first, { ...first, id:'other', position:{x:200,y:0}, paperHeightMm:undefined }];
  const cmd = startCommand('MATCHPROP',d,new Set()).nextState!;
  const source = handleCommandPoint(cmd,{x:1,y:1},d,2).nextState!;
  const target = handleCommandPoint(source,{x:201,y:1},d,2);
  expect(target.pushUndo).toBe(true);
  expect(target.docPatch!(d).entities[1]).toMatchObject({ height:125,paperHeightMm:2.5 });
  expect(d.entities[1].paperHeightMm).toBeUndefined();
});

it('preserves nesting, contour areas, cutting SVG and machine instructions', () => {
  const d = drawing();
  const plate = { ...makeBaseProps(d), type:'polyline' as const, id:'p', closed:true,
    vertices:[{x:0,y:0},{x:80,y:0},{x:80,y:60},{x:0,y:60}] };
  d.entities.push(plate);
  function output(doc: CadDocument) {
    const geometry = doc.entities.filter(e=>e.id==='p');
    const nested = nestParts2D(doc,['p'],{sheetWidth:240,sheetHeight:140,spacing:8,sheetMargin:10,quantities:{p:2}}).doc;
    const copies = nested.entities.filter(e=>e.nestCopy?.role==='part').map(e=>e.type==='polyline' ? e.vertices : []);
    const gcode = exportDocumentToGcode(doc,['p']).gcode;
    expect(gcode.length).toBeGreaterThan(0);
    expect(copies).toHaveLength(2);
    return { copies, gcode, contours:analyzeCamContours(doc).contours.map(c=>c.area),
      laser: exportDocumentToSvg({...doc,entities:geometry},{cutFile:true,background:false}) };
  }
  const ordinary = { ...d, entities:d.entities.map(e=>setPaperHeight(d,e,undefined)) };
  const enabled = { ...d, entities:d.entities.map(e=>setPaperHeight(d,e,3.5)) };
  const result = output(enabled);
  expect(result.contours).toEqual([4800]);
  expect(result).toEqual(output(ordinary));
});

it('separates fixed paper heights from text following CANNOSCALE and opens Properties for both kinds', () => {
  const d = drawing();
  const cmd = startCommand('CANNOSCALE', d, new Set()).nextState!;
  expect(cmd.prompt).toContain('Fixed paper height: 2');
  const plain = { ...d, entities: d.entities.map(e => setPaperHeight(d,e,undefined)) };
  expect(startCommand('CANNOSCALE', plain, new Set()).nextState?.prompt).toContain('Fixed paper height: 0');
  const pick = handleCommandInput(cmd,'PAPERHEIGHT',d,null,1);
  expect(pick.togglePanel).toBe('properties');
  expect(pick.selection).toEqual(new Set(['a','b']));
  const one = startCommand('CANNOSCALE', d, new Set(['b'])).nextState!;
  expect(handleCommandInput(one,'PAPERHEIGHT',d,null,1).selection).toEqual(new Set(['b']));
});
