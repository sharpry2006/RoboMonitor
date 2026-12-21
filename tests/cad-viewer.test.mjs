import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CAD_EXTENSIONS,
  CAD_ACCEPT,
  detectCadFormat,
  parseStep,
  parseSldprt,
  parseCadFile,
  cadSummary,
  projectModel,
  drawCadModel,
} from '../web/js/cad-viewer.js';

const OLE = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
const PNG_SIG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const PNG_IEND = [0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82];
const JPEG_SIG = [0xff, 0xd8, 0xff];
const JPEG_END = [0xff, 0xd9];

function concatBytes(...parts) {
  const length = parts.reduce((sum, part) => sum + part.length, 0);
  const out = new Uint8Array(length);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

function oleWithPng() {
  const padding = new Uint8Array(256).fill(0x20);
  const payload = new Uint8Array(2048).fill(0x42);
  return concatBytes(
    Uint8Array.from(OLE),
    padding,
    Uint8Array.from(PNG_SIG),
    payload,
    Uint8Array.from(PNG_IEND),
    new Uint8Array(32).fill(0x11),
  );
}

function jpegOnly() {
  const payload = new Uint8Array(1500).fill(0x33);
  return concatBytes(Uint8Array.from(JPEG_SIG), payload, Uint8Array.from(JPEG_END));
}

function wireframeStep() {
  return `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('demo; with, (special) chars'),'2;1');
FILE_NAME('wireframe.step','2024-01-01T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('AUTOMOTIVE_DESIGN { 1 0 10303 214 1 1 1 1 }'));
ENDSEC;
DATA;
/* #999 = CARTESIAN_POINT('',(999.,999.,999.)); 注释里的实体应被忽略 */
#1 = CARTESIAN_POINT('p;''quoted'' (x,y)',(0.,0.,0.));
#2 = CARTESIAN_POINT('p,2',(100.,0.,0.));
#3 = CARTESIAN_POINT('p(3)',(0.,50.,0.));
#4 = VERTEX_POINT('v1',#1);
#5 = VERTEX_POINT('v2',#2);
#6 = VERTEX_POINT('v3',#3);
#7 = EDGE_CURVE(
  'e1',
  #4,
  #5,
  #100,
  .T.
);
#8 = EDGE_CURVE('e2',#5,#6,#101,.T.);
#9 = EDGE_CURVE('e3',#6,#4,#102,.T.);
#10 = (LENGTH_UNIT() NAMED_UNIT(*) SI_UNIT(.MILLI.,.METRE.));
#11 = ADVANCED_FACE('f',(),#100,.T.);
#12 = MANIFOLD_SOLID_BREP('solid',#100);
ENDSEC;
END-ISO-10303-21;`;
}

test('常量导出与 detectCadFormat 各分支', () => {
  assert.deepEqual(CAD_EXTENSIONS, ['step', 'stp', 'sldprt', 'sldasm']);
  assert.equal(CAD_ACCEPT, '.step,.stp,.sldprt,.sldasm');

  assert.equal(detectCadFormat('robot.STEP'), 'step');
  assert.equal(detectCadFormat('dir/robot.stp'), 'step');
  assert.equal(detectCadFormat('part.sldprt'), 'sldprt');
  assert.equal(detectCadFormat('CAR.SLDASM'), 'sldprt');
  for (const name of ['a.png', 'a.JPG', 'a.jpeg', 'a.webp', 'a.gif', 'a.svg']) {
    assert.equal(detectCadFormat(name), 'image', name);
  }

  const ole = Uint8Array.from(OLE);
  assert.equal(detectCadFormat('mystery.bin', ole), 'sldprt');
  assert.equal(detectCadFormat('mystery', 'ISO-10303-21;\nHEADER;'), 'step');
  assert.equal(detectCadFormat('mystery', new TextEncoder().encode('ISO-10303-21;')), 'step');
  assert.equal(detectCadFormat('mystery', Uint8Array.from(PNG_SIG)), 'image');
  assert.equal(detectCadFormat('mystery', Uint8Array.from(JPEG_SIG)), 'image');
  assert.equal(detectCadFormat('mystery', '<svg xmlns="http://www.w3.org/2000/svg"></svg>'), 'image');
  assert.equal(detectCadFormat('mystery', 'not cad at all'), 'unknown');
  assert.equal(detectCadFormat('mystery.bin', new Uint8Array([1, 2, 3, 4])), 'unknown');
  assert.equal(detectCadFormat(''), 'unknown');
  assert.equal(detectCadFormat('mystery.bin', null), 'unknown');
});

test('parseStep：线框、字符串/注释/跨行实体、schema 与统计', () => {
  const model = parseStep(wireframeStep(), 'wireframe.step');
  assert.equal(model.format, 'step');
  assert.equal(model.fileName, 'wireframe.step');
  assert.equal(model.schema, 'AP214');
  assert.equal(model.unitScale, 1);
  assert.equal(model.error, '');
  assert.equal(model.points.length, 3);
  assert.deepEqual(model.points, [[0, 0, 0], [100, 0, 0], [0, 50, 0]]);
  assert.deepEqual(model.edges, [[0, 1], [1, 2], [2, 0]]);
  assert.deepEqual(model.triangles, []);
  assert.deepEqual(model.bbox.min, [0, 0, 0]);
  assert.deepEqual(model.bbox.max, [100, 50, 0]);
  assert.deepEqual(model.bbox.size, [100, 50, 0]);
  assert.equal(model.stats.entities, 12);
  assert.equal(model.stats.cartesianPoints, 3);
  assert.equal(model.stats.vertexPoints, 3);
  assert.equal(model.stats.edgeCurves, 3);
  assert.equal(model.stats.faces, 1);
  assert.equal(model.stats.solids, 1);
  assert.equal(model.stats.triangles, 0);
  assert.equal(model.stats.truncated, false);
});

test('parseStep：AP203、POLY_LOOP（顶点引用与直接点引用）闭合线框', () => {
  const step = `ISO-10303-21;
HEADER;
FILE_SCHEMA(('CONFIG_CONTROL_DESIGN'));
ENDSEC;
DATA;
#1=CARTESIAN_POINT('',(0.,0.,0.));
#2=CARTESIAN_POINT('',(10.,0.,0.));
#3=CARTESIAN_POINT('',(10.,10.,0.));
#4=CARTESIAN_POINT('',(0.,10.,0.));
#5=VERTEX_POINT('',#1);
#6=VERTEX_POINT('',#2);
#7=VERTEX_POINT('',#3);
#8=VERTEX_POINT('',#4);
#9=POLY_LOOP('',(#5,#6,#7,#8));
#10=CARTESIAN_POINT('',(0.,0.,5.));
#11=CARTESIAN_POINT('',(5.,0.,5.));
#12=CARTESIAN_POINT('',(0.,5.,5.));
#13=POLY_LOOP('',(#10,#11,#12));
ENDSEC;
END-ISO-10303-21;`;
  const model = parseStep(step, 'loop.step');
  assert.equal(model.schema, 'AP203');
  assert.equal(model.error, '');
  assert.equal(model.points.length, 7);
  assert.equal(model.edges.length, 7);
  assert.deepEqual(model.edges.slice(0, 4), [[0, 1], [1, 2], [2, 3], [3, 0]]);
  assert.deepEqual(model.edges.slice(4), [[4, 5], [5, 6], [6, 4]]);
  assert.equal(model.stats.vertexPoints, 4);
  assert.equal(model.stats.edgeCurves, 0);
});

test('parseStep：AP242 COORDINATES_LIST + TRIANGULATED_FACE/SURFACE_SET', () => {
  const step = `ISO-10303-21;
HEADER;
FILE_SCHEMA(('AP242_MANAGED_MODEL_BASED_3D_ENGINEERING_MIM_LF { 1 0 10303 442 1 1 4 }'));
ENDSEC;
DATA;
#1=CARTESIAN_POINT('',(0.,0.,0.));
#2=CARTESIAN_POINT('',(10.,0.,0.));
#3=CARTESIAN_POINT('',(10.,10.,0.));
#4=CARTESIAN_POINT('',(0.,10.,0.));
#5=COORDINATES_LIST('quad',(#1,#2,#3,#4));
#6=TRIANGULATED_FACE('f1',#5,$,((0.,0.,1.)),((1,2,3),(1,3,4)));
#7=TRIANGULATED_SURFACE_SET('f2',#5,$,$,((1,2,4)));
ENDSEC;
END-ISO-10303-21;`;
  const model = parseStep(step, 'mesh.step');
  assert.equal(model.schema, 'AP242');
  assert.equal(model.error, '');
  assert.equal(model.points.length, 4);
  assert.deepEqual(model.triangles, [[0, 1, 2], [0, 2, 3], [0, 1, 3]]);
  assert.equal(model.stats.triangles, 3);
  assert.equal(model.stats.entities, 7);
  assert.deepEqual(model.bbox.size, [10, 10, 0]);
});

test('parseStep：缺少 COORDINATES_LIST 时三角面回退到 CARTESIAN_POINT', () => {
  const step = `ISO-10303-21;
DATA;
#1=CARTESIAN_POINT('',(0.,0.,0.));
#2=CARTESIAN_POINT('',(4.,0.,0.));
#3=CARTESIAN_POINT('',(0.,4.,0.));
#4=TRIANGULATED_FACE('fallback',#999,$,((1,2,3)));
#5=(UNRELATED_COMPLEX_ENTITY() OTHER_ENTITY());
ENDSEC;`;
  const model = parseStep(step);
  assert.equal(model.error, '');
  assert.deepEqual(model.triangles, [[0, 1, 2]]);
  assert.equal(model.schema, '');
  assert.equal(model.stats.entities, 5);
});

test('parseStep：AP242 内联真实坐标列表（0 基索引）也能兼容', () => {
  const step = `ISO-10303-21;
DATA;
#5=COORDINATES_LIST('quad_coords',3,((0.,0.,0.),(10.,0.,0.),(0.,10.,0.),(10.,10.,0.)));
#6=TRIANGULATED_FACE('quad_face',#5,$,((.FALSE.,.FALSE.,.FALSE.,.FALSE.)),((0,1,2),(1,3,2)));
ENDSEC;`;
  const model = parseStep(step);
  assert.equal(model.error, '');
  assert.equal(model.points.length, 4);
  assert.deepEqual(model.triangles, [[0, 1, 2], [1, 3, 2]]);
});

test('parseStep：英寸与 SI 前缀单位换算', () => {
  const inchStep = `ISO-10303-21;
HEADER;
FILE_SCHEMA(('CONFIG_CONTROL_DESIGN'));
ENDSEC;
DATA;
#1=(CONVERSION_BASED_UNIT('INCH',#2) LENGTH_UNIT() NAMED_UNIT(#3));
#2=MEASURE_WITH_UNIT(LENGTH_MEASURE(25.4),#4);
#3=DIMENSIONAL_EXPONENTS(1.,0.,0.,0.,0.,0.,0.);
#4=(LENGTH_UNIT() NAMED_UNIT(*) SI_UNIT(.MILLI.,.METRE.));
#10=CARTESIAN_POINT('',(1.,2.,3.));
#11=VERTEX_POINT('',#10);
#12=CARTESIAN_POINT('',(0.,0.,0.));
#13=VERTEX_POINT('',#12);
#14=EDGE_CURVE('',#11,#13,#99,.T.);
ENDSEC;
END-ISO-10303-21;`;
  const inch = parseStep(inchStep, 'inch.step');
  assert.equal(inch.unitScale, 25.4);
  assert.deepEqual(inch.points[0], [25.4, 50.8, 76.2]);
  assert.deepEqual(inch.bbox.size, [25.4, 50.8, 76.2]);
  assert.deepEqual(inch.edges, [[0, 1]]);

  const centi = parseStep(`ISO-10303-21;
DATA;
#1=(LENGTH_UNIT() NAMED_UNIT(*) SI_UNIT(.CENTI.,.METRE.));
#2=CARTESIAN_POINT('',(2.,0.,0.));
ENDSEC;`);
  assert.equal(centi.unitScale, 10);
  assert.deepEqual(centi.points, [[20, 0, 0]]);

  const metre = parseStep(`ISO-10303-21;
DATA;
#1=(LENGTH_UNIT() NAMED_UNIT(*) SI_UNIT($,.METRE.));
#2=CARTESIAN_POINT('',(0.5,0.,0.));
ENDSEC;`);
  assert.equal(metre.unitScale, 1000);
  assert.deepEqual(metre.points, [[500, 0, 0]]);
});

test('parseStep：量化坐标去重并复用点索引', () => {
  const step = `ISO-10303-21;
DATA;
#1=CARTESIAN_POINT('',(0.,0.,0.));
#2=VERTEX_POINT('',#1);
#3=CARTESIAN_POINT('',(0.004,0.,0.));
#4=VERTEX_POINT('',#3);
#5=CARTESIAN_POINT('',(10.,0.,0.));
#6=VERTEX_POINT('',#5);
#7=EDGE_CURVE('',#2,#6,#0,.T.);
#8=EDGE_CURVE('',#4,#6,#0,.T.);
ENDSEC;`;
  const model = parseStep(step);
  assert.equal(model.points.length, 2);
  assert.deepEqual(model.points, [[0, 0, 0], [10, 0, 0]]);
  assert.deepEqual(model.edges, [[0, 1], [0, 1]]);
  assert.equal(model.stats.cartesianPoints, 3);
});

test('parseStep：空/坏/非 STEP 文本不抛异常并返回带 error 的空模型', () => {
  for (const input of ['', '   \n\t', null, undefined]) {
    const model = parseStep(input, 'empty.step');
    assert.equal(model.format, 'step');
    assert.equal(model.fileName, 'empty.step');
    assert.deepEqual(model.points, []);
    assert.deepEqual(model.edges, []);
    assert.deepEqual(model.triangles, []);
    assert.deepEqual(model.bbox, { min: [0, 0, 0], max: [0, 0, 0], size: [0, 0, 0] });
    assert.equal(typeof model.error, 'string');
    assert.ok(model.error.length > 0);
    assert.equal(model.stats.triangles, 0);
    assert.equal(model.stats.truncated, false);
  }

  const notStep = parseStep('this is plain text', 'x.step');
  assert.equal(notStep.points.length, 0);
  assert.ok(notStep.error);

  const headerOnly = parseStep(`ISO-10303-21;
HEADER;
FILE_SCHEMA(('CONFIG_CONTROL_DESIGN'));
ENDSEC;
DATA;
ENDSEC;
END-ISO-10303-21;`);
  assert.equal(headerOnly.schema, 'AP203');
  assert.equal(headerOnly.points.length, 0);
  assert.deepEqual(headerOnly.bbox.size, [0, 0, 0]);
  assert.equal(headerOnly.error, '未在 STEP 文件中找到可预览的几何');

  const broken = parseStep("ISO-10303-21;\nDATA;\n#1 = BROKEN(;\n#2 = CARTESIAN_POINT('x',(1.,2.,3.));\nENDSEC;");
  assert.equal(broken.points.length, 0);
  assert.ok(broken.error);
});

test('parseStep：超过 80000 点截断并标记 truncated', () => {
  const lines = ['ISO-10303-21;', 'DATA;'];
  for (let i = 0; i < 90000; i++) {
    lines.push(`#${i + 1}=CARTESIAN_POINT('',(${i},0.,0.));`);
  }
  lines.push('ENDSEC;', 'END-ISO-10303-21;');
  const model = parseStep(lines.join('\n'), 'big.step');
  assert.equal(model.points.length, 80000);
  assert.equal(model.stats.cartesianPoints, 90000);
  assert.equal(model.stats.truncated, true);
  assert.equal(model.error, '');
  assert.equal(model.bbox.size[0], 79999);
  assert.match(cadSummary(model), /已截断$/);
});

test('parseSldprt：识别 OLE 并提取内嵌 PNG（副本）', () => {
  const buffer = oleWithPng();
  const info = parseSldprt(buffer, 'robot.SLDPRT');
  assert.equal(info.format, 'sldprt');
  assert.equal(info.fileName, 'robot.SLDPRT');
  assert.equal(info.ole, true);
  assert.equal(info.size, buffer.length);
  assert.equal(typeof info.note, 'string');
  assert.ok(info.note.length > 0);
  assert.ok(info.preview);
  assert.equal(info.preview.mime, 'image/png');
  assert.ok(info.preview.bytes instanceof Uint8Array);
  const expectedLength = PNG_SIG.length + 2048 + PNG_IEND.length;
  assert.equal(info.preview.bytes.length, expectedLength);
  assert.deepEqual(Array.from(info.preview.bytes.slice(0, PNG_SIG.length)), PNG_SIG);
  assert.deepEqual(Array.from(info.preview.bytes.slice(-PNG_IEND.length)), PNG_IEND);
  assert.notEqual(info.preview.bytes.buffer, buffer.buffer);

  const viaArrayBuffer = parseSldprt(buffer.buffer.slice(0), 'robot.sldprt');
  assert.equal(viaArrayBuffer.ole, true);
  assert.equal(viaArrayBuffer.preview?.mime, 'image/png');

  const fromBuffer = parseSldprt(Buffer.from(buffer), 'robot.sldprt');
  assert.equal(fromBuffer.preview?.mime, 'image/png');
  assert.equal(fromBuffer.preview.bytes.constructor, Uint8Array);
  assert.notEqual(fromBuffer.preview.bytes.buffer, buffer.buffer);
});

test('parseSldprt：JPEG 扫描、非 OLE 无预览与过小图片跳过', () => {
  const jpegInfo = parseSldprt(jpegOnly().buffer, 'cam.sldprt');
  assert.equal(jpegInfo.ole, false);
  assert.equal(jpegInfo.format, 'sldprt');
  assert.equal(jpegInfo.fileName, 'cam.sldprt');
  assert.equal(jpegInfo.preview?.mime, 'image/jpeg');
  assert.equal(jpegInfo.preview?.bytes.length, JPEG_SIG.length + 1500 + JPEG_END.length);
  assert.deepEqual(Array.from(jpegInfo.preview.bytes.slice(0, 3)), JPEG_SIG);
  assert.deepEqual(Array.from(jpegInfo.preview.bytes.slice(-2)), JPEG_END);

  const junk = new Uint8Array(4096).fill(0x5a);
  const none = parseSldprt(junk, 'none.sldprt');
  assert.equal(none.ole, false);
  assert.equal(none.size, 4096);
  assert.equal(none.preview, null);
  assert.equal(typeof none.note, 'string');

  const tinyPng = concatBytes(
    Uint8Array.from(OLE),
    Uint8Array.from(PNG_SIG),
    new Uint8Array(64).fill(0x01),
    Uint8Array.from(PNG_IEND),
  );
  const tiny = parseSldprt(tinyPng.buffer, 'tiny.sldprt');
  assert.equal(tiny.ole, true);
  assert.equal(tiny.preview, null);
});

test('parseCadFile：按格式分发 STEP / SLDPRT / 未知', () => {
  const stepResult = parseCadFile('robot.step', wireframeStep());
  assert.equal(stepResult.kind, 'step');
  assert.equal(stepResult.model.format, 'step');
  assert.equal(stepResult.model.points.length, 3);

  const stepBytes = parseCadFile('ROBOT.STP', new TextEncoder().encode(wireframeStep()));
  assert.equal(stepBytes.kind, 'step');
  assert.equal(stepBytes.model.edges.length, 3);

  const sldResult = parseCadFile('robot.sldprt', oleWithPng());
  assert.equal(sldResult.kind, 'sldprt');
  assert.equal(sldResult.info.format, 'sldprt');
  assert.equal(sldResult.info.preview.mime, 'image/png');

  const pngResult = parseCadFile('photo.png', Uint8Array.from(PNG_SIG));
  assert.equal(pngResult.kind, 'unknown');
  assert.equal(typeof pngResult.reason, 'string');
  assert.ok(pngResult.reason.length > 0);

  const unknownResult = parseCadFile('data.bin', new Uint8Array([1, 2, 3, 4, 5]));
  assert.equal(unknownResult.kind, 'unknown');
  assert.ok(unknownResult.reason.length > 0);
});

test('cadSummary：STEP 摘要、错误摘要、截断与 SLDPRT 摘要', () => {
  const synthetic = {
    format: 'step',
    schema: 'AP214',
    points: new Array(1234).fill([0, 0, 0]),
    edges: new Array(567).fill([0, 0]),
    stats: { faces: 89, truncated: false },
    bbox: { size: [120, 80, 45] },
    error: '',
  };
  assert.equal(
    cadSummary(synthetic),
    'STEP AP214 · 1,234 点 · 567 边 · 89 面 · 120 × 80 × 45 mm',
  );

  const actual = parseStep(wireframeStep(), 'wireframe.step');
  assert.equal(
    cadSummary(actual),
    'STEP AP214 · 3 点 · 3 边 · 1 面 · 100 × 50 × 0 mm',
  );

  const noSchema = {
    format: 'step',
    schema: '',
    points: [[0, 0, 0], [1, 0, 0]],
    edges: [[0, 1]],
    stats: { faces: 0, truncated: true },
    bbox: { size: [1.234, 0, 0] },
    error: '',
  };
  assert.equal(cadSummary(noSchema), 'STEP · 2 点 · 1 边 · 0 面 · 1.23 × 0 × 0 mm · 已截断');

  const emptyModel = parseStep('ISO-10303-21;\nHEADER;\nENDSEC;\nDATA;\nENDSEC;');
  assert.equal(cadSummary(emptyModel), 'STEP · 未在 STEP 文件中找到可预览的几何');

  const pngInfo = parseSldprt(oleWithPng(), 'robot.sldprt');
  assert.match(cadSummary(pngInfo), /^SLDPRT · \d+(\.\d+)? (KB|MB) · 内嵌预览可用$/);
  assert.equal(
    cadSummary({ format: 'sldprt', size: 2048, preview: { mime: 'image/png' } }),
    'SLDPRT · 2.0 KB · 内嵌预览可用',
  );
  assert.equal(
    cadSummary({ format: 'sldprt', size: 1024, preview: null }),
    'SLDPRT · 1.0 KB · 需 SolidWorks 打开',
  );
  assert.equal(cadSummary({ format: 'sldprt', size: 512, preview: null }), 'SLDPRT · 512 B · 需 SolidWorks 打开');
});

const CUBE_MODEL = {
  points: [
    [0, 0, 0], [100, 0, 0], [100, 60, 0], [0, 60, 0],
    [0, 0, 40], [100, 0, 40], [100, 60, 40], [0, 60, 40],
  ],
  edges: [
    [0, 1], [1, 2], [2, 3], [3, 0],
    [4, 5], [5, 6], [6, 7], [7, 4],
    [0, 4], [1, 5], [2, 6], [3, 7],
  ],
  triangles: [],
  bbox: { min: [0, 0, 0], max: [100, 60, 40], size: [100, 60, 40] },
};

function coordRange(points, axis) {
  const values = points.map((point) => point[axis]);
  return Math.max(...values) - Math.min(...values);
}

test('projectModel：空模型安全，正常模型投影落在画布内', () => {
  const empty = projectModel(null, { yaw: -24, pitch: 10, zoom: 1 }, 800, 600);
  assert.deepEqual(empty.lines, []);
  assert.deepEqual(empty.tris, []);
  assert.deepEqual(empty.points, []);

  const empty2 = projectModel({ points: [], edges: [], triangles: [] }, undefined, 800, 600);
  assert.deepEqual(empty2.points, []);
  assert.equal(empty2.scale, 0);

  const width = 800;
  const height = 600;
  const projected = projectModel(CUBE_MODEL, { yaw: -24, pitch: 10, zoom: 1 }, width, height);
  assert.ok(projected.scale > 0);
  assert.equal(projected.points.length, 8);
  assert.equal(projected.lines.length, 12);
  for (const [x, y] of projected.points) {
    assert.ok(x >= 0 && x <= width, `x=${x}`);
    assert.ok(y >= 0 && y <= height, `y=${y}`);
    assert.ok(x >= width * 0.1 - 1e-6 && x <= width * 0.9 + 1e-6);
    assert.ok(y >= height * 0.1 - 1e-6 && y <= height * 0.9 + 1e-6);
  }
  for (const line of projected.lines) {
    assert.ok(line.x1 >= 0 && line.x1 <= width && line.x2 >= 0 && line.x2 <= width);
    assert.ok(line.y1 >= 0 && line.y1 <= height && line.y2 >= 0 && line.y2 <= height);
    assert.equal(typeof line.depth, 'number');
    assert.ok(Number.isFinite(line.depth));
  }
});

test('projectModel：yaw 改变坐标，zoom 放大坐标范围与 scale', () => {
  const base = projectModel(CUBE_MODEL, { yaw: -24, pitch: 10, zoom: 1 }, 800, 600);
  const rotated = projectModel(CUBE_MODEL, { yaw: 33, pitch: 10, zoom: 1 }, 800, 600);
  assert.equal(base.points.length, rotated.points.length);
  assert.notDeepEqual(base.points, rotated.points);
  let maxDelta = 0;
  for (let i = 0; i < base.points.length; i++) {
    maxDelta = Math.max(maxDelta, Math.abs(base.points[i][0] - rotated.points[i][0]));
  }
  assert.ok(maxDelta > 1);

  const zoomed = projectModel(CUBE_MODEL, { yaw: -24, pitch: 10, zoom: 1.2 }, 800, 600);
  assert.ok(zoomed.scale > base.scale);
  assert.ok(coordRange(zoomed.points, 0) > coordRange(base.points, 0));
  assert.ok(coordRange(zoomed.points, 1) > coordRange(base.points, 1));

  const farZoom = projectModel(CUBE_MODEL, { yaw: -24, pitch: 10, zoom: 2 }, 800, 600);
  assert.ok(farZoom.scale > base.scale);
  for (const [x, y] of farZoom.points) {
    assert.ok(x >= 0 && x <= 800);
    assert.ok(y >= 0 && y <= 600);
  }
  for (const line of farZoom.lines) {
    assert.ok(line.x1 >= 0 && line.x1 <= 800 && line.x2 >= 0 && line.x2 <= 800);
    assert.ok(line.y1 >= 0 && line.y1 <= 600 && line.y2 >= 0 && line.y2 <= 600);
  }
});

test('projectModel：无 edges 时由三角形生成线框，并输出填充三角形', () => {
  const mesh = {
    points: [[0, 0, 0], [100, 0, 0], [100, 80, 0], [0, 80, 20]],
    edges: [],
    triangles: [[0, 1, 2], [0, 2, 3]],
    bbox: { min: [0, 0, 0], max: [100, 80, 20], size: [100, 80, 20] },
  };
  const projected = projectModel(mesh, { yaw: -24, pitch: 10, zoom: 1 }, 640, 480);
  assert.equal(projected.tris.length, 2);
  assert.equal(projected.lines.length, 5); // 两个共享一条边的三角形，去重后 5 条边
  for (const tri of projected.tris) {
    assert.equal(tri.pts.length, 3);
    assert.equal(typeof tri.depth, 'number');
    assert.ok(tri.shade >= 0 && tri.shade <= 1);
    for (const [x, y] of tri.pts) {
      assert.ok(x >= 0 && x <= 640);
      assert.ok(y >= 0 && y <= 480);
    }
  }
});

function makeFakeCanvas(width = 800, height = 600) {
  const calls = { clearRect: 0, stroke: 0, fill: 0, fillRect: 0, text: 0 };
  const ctx = {
    clearRect: () => { calls.clearRect++; },
    save: () => {},
    restore: () => {},
    beginPath: () => {},
    closePath: () => {},
    moveTo: () => {},
    lineTo: () => {},
    arc: () => {},
    fill: () => { calls.fill++; },
    fillRect: () => { calls.fillRect++; },
    stroke: () => { calls.stroke++; },
    fillText: () => { calls.text++; },
    strokeText: () => { calls.text++; },
  };
  const canvas = {
    clientWidth: width,
    clientHeight: height,
    width: 0,
    height: 0,
    getContext(kind) {
      assert.equal(kind, '2d');
      return ctx;
    },
  };
  return { canvas, calls };
}

test('drawCadModel：假 canvas 正常绘制、空尺寸回退与 DPR 上限', () => {
  const { canvas, calls } = makeFakeCanvas(800, 600);
  const result = drawCadModel(
    canvas,
    CUBE_MODEL,
    { yaw: -24, pitch: 10, zoom: 1 },
    { line: '#fff', accent: '#0ff', fill: '#00f', point: '#f0f' },
  );
  assert.equal(result.ok, true);
  assert.equal(result.points, 8);
  assert.equal(result.edges, 12);
  assert.equal(result.triangles, 0);
  assert.equal(canvas.width, 800);
  assert.equal(canvas.height, 600);
  assert.equal(calls.clearRect, 1);
  assert.ok(calls.stroke > 0);
  assert.equal(calls.text, 0);

  const zero = makeFakeCanvas(0, 0);
  const zeroResult = drawCadModel(zero.canvas, { points: [], edges: [], triangles: [] }, undefined, undefined);
  assert.equal(zeroResult.ok, true);
  assert.equal(zero.canvas.width, 640);
  assert.equal(zero.canvas.height, 480);
  assert.equal(zeroResult.edges, 0);

  const previousDpr = globalThis.devicePixelRatio;
  globalThis.devicePixelRatio = 3;
  try {
    const hd = makeFakeCanvas(300, 200);
    const hdResult = drawCadModel(hd.canvas, CUBE_MODEL, { yaw: 0, pitch: 0, zoom: 1 }, {});
    assert.equal(hdResult.ok, true);
    assert.equal(hd.canvas.width, 600);
    assert.equal(hd.canvas.height, 400);
  } finally {
    if (previousDpr === undefined) delete globalThis.devicePixelRatio;
    else globalThis.devicePixelRatio = previousDpr;
  }

  const mesh = {
    points: [[0, 0, 0], [100, 0, 0], [100, 80, 0]],
    edges: [],
    triangles: [[0, 1, 2]],
    bbox: { min: [0, 0, 0], max: [100, 80, 0], size: [100, 80, 0] },
  };
  const meshCanvas = makeFakeCanvas(400, 300);
  const meshResult = drawCadModel(meshCanvas.canvas, mesh, { yaw: -24, pitch: 10, zoom: 1 }, {});
  assert.equal(meshResult.ok, true);
  assert.equal(meshResult.triangles, 1);
  assert.ok(meshCanvas.calls.fill > 0);
  assert.ok(meshCanvas.calls.stroke > 0);

  const noCtx = { clientWidth: 10, clientHeight: 10, getContext: () => null };
  assert.equal(drawCadModel(noCtx, CUBE_MODEL, undefined, undefined).ok, false);
  assert.equal(drawCadModel(null, CUBE_MODEL, undefined, undefined).ok, false);
});

test('drawCadModel：无 canvas 2D API 的极简 stub 也不抛错', () => {
  const canvas = {
    clientWidth: 320,
    clientHeight: 240,
    width: 0,
    height: 0,
    getContext: () => ({}),
  };
  const result = drawCadModel(canvas, CUBE_MODEL, { yaw: -24, pitch: 10, zoom: 1 }, {});
  assert.equal(result.ok, true);
  assert.equal(canvas.width, 320);
  assert.equal(canvas.height, 240);
});

function circleStep(radius, firstPoint, secondPoint, sameSense = '.T.') {
  return `ISO-10303-21;
HEADER;
FILE_SCHEMA(('AUTOMOTIVE_DESIGN'));
ENDSEC;
DATA;
#1=DIRECTION('axis',(0.,0.,1.));
#2=DIRECTION('ref',(1.,0.,0.));
#3=CARTESIAN_POINT('origin',(0.,0.,0.));
#4=AXIS2_PLACEMENT_3D('placement',#3,#1,#2);
#5=CIRCLE('circle',#4,${radius});
#6=CARTESIAN_POINT('start',(${firstPoint}));
#7=VERTEX_POINT('v1',#6);
#8=CARTESIAN_POINT('end',(${secondPoint}));
#9=VERTEX_POINT('v2',#8);
#10=EDGE_CURVE('arc',#7,#9,#5,${sameSense});
ENDSEC;
END-ISO-10303-21;`;
}

test('parseStep：CIRCLE 整圆（v1===v2）采样出闭合折线且 bbox 覆盖直径', () => {
  const step = circleStep('10.', '10.,0.,0.', '10.,0.,0.').replace('#10=EDGE_CURVE(\'arc\',#7,#9,#5,.T.);', '#10=EDGE_CURVE(\'arc\',#7,#7,#5,.T.);');
  const model = parseStep(step, 'full-circle.step');
  assert.equal(model.error, '');
  assert.equal(model.stats.edgeCurves, 1);
  assert.equal(model.stats.truncated, false);
  assert.ok(model.edges.length >= 30, `edges=${model.edges.length}`);
  assert.ok(model.edges.length <= 48, `edges=${model.edges.length}`);
  assert.ok(model.points.length > 4, `points=${model.points.length}`);
  // 33 个采样点首尾重合，32 段首尾闭合
  assert.equal(model.edges.length, 32);
  assert.equal(model.edges[0][0], model.edges[model.edges.length - 1][1]);
  assert.ok(Math.abs(model.bbox.size[0] - 20) < 1e-3, `sizeX=${model.bbox.size[0]}`);
  assert.ok(Math.abs(model.bbox.size[1] - 20) < 1e-3, `sizeY=${model.bbox.size[1]}`);
  assert.equal(model.bbox.size[2], 0);
});

test('parseStep：CIRCLE 两点圆弧与 same_sense=.F. 取另一侧弧', () => {
  const ccw = parseStep(circleStep('10.', '10.,0.,0.', '0.,10.,0.', '.T.'), 'arc-ccw.step');
  assert.equal(ccw.error, '');
  const cw = parseStep(circleStep('10.', '10.,0.,0.', '0.,10.,0.', '.F.'), 'arc-cw.step');
  assert.equal(cw.error, '');

  // 0° -> 90°（.T.）：8 段，只在第一象限
  assert.equal(ccw.edges.length, 8);
  assert.ok(ccw.edges.length > 1);
  assert.ok(ccw.bbox.min[1] >= -1e-6, `minY=${ccw.bbox.min[1]}`);
  assert.ok(Math.abs(ccw.bbox.size[0] - 10) < 1e-3);
  assert.ok(Math.abs(ccw.bbox.size[1] - 10) < 1e-3);
  assert.ok(
    ccw.points.some((p) => Math.abs(p[0] - 7.071068) < 1e-3 && Math.abs(p[1] - 7.071068) < 1e-3),
    '圆弧应经过 45° 处 (7.071, 7.071)',
  );

  // .F.：取 270° 的另一侧弧（经过 -Y 与 -X）
  assert.equal(cw.edges.length, 24);
  assert.ok(cw.edges.length > ccw.edges.length);
  assert.ok(cw.bbox.min[1] < -9.9, `minY=${cw.bbox.min[1]}`);
  assert.ok(cw.bbox.min[0] < -9.9, `minX=${cw.bbox.min[0]}`);
  assert.ok(Math.abs(cw.bbox.size[0] - 20) < 1e-3);
  assert.ok(Math.abs(cw.bbox.size[1] - 20) < 1e-3);
  assert.ok(
    cw.points.some((p) => Math.abs(p[0]) < 1e-3 && Math.abs(p[1] + 10) < 1e-3),
    '反向弧应经过 (0, -10)',
  );
});

function ellipseStep(full) {
  const second = full
    ? '#8=VERTEX_POINT(\'v2\',#6);'
    : '#8=CARTESIAN_POINT(\'end\',(0.,10.,0.));\n#9=VERTEX_POINT(\'v2\',#8);';
  const edgeEnd = full ? '#7' : '#9';
  return `ISO-10303-21;
DATA;
#1=DIRECTION('axis',(0.,0.,1.));
#2=DIRECTION('ref',(1.,0.,0.));
#3=CARTESIAN_POINT('origin',(0.,0.,0.));
#4=AXIS2_PLACEMENT_3D('placement',#3,#1,#2);
#5=ELLIPSE('ellipse',#4,20.,10.);
#6=CARTESIAN_POINT('start',(20.,0.,0.));
#7=VERTEX_POINT('v1',#6);
${second}
#10=EDGE_CURVE('arc',#7,${edgeEnd},#5,.T.);
ENDSEC;
END-ISO-10303-21;`;
}

test('parseStep：ELLIPSE 半轴采样（整椭圆与部分弧）', () => {
  const full = parseStep(ellipseStep(true), 'ellipse.step');
  assert.equal(full.error, '');
  assert.equal(full.edges.length, 32);
  assert.ok(Math.abs(full.bbox.size[0] - 40) < 1e-3, `sizeX=${full.bbox.size[0]}`);
  assert.ok(Math.abs(full.bbox.size[1] - 20) < 1e-3, `sizeY=${full.bbox.size[1]}`);
  assert.equal(full.bbox.size[2], 0);

  const quarter = parseStep(ellipseStep(false), 'ellipse-quarter.step');
  assert.equal(quarter.error, '');
  assert.equal(quarter.edges.length, 8);
  assert.ok(Math.abs(quarter.bbox.size[0] - 20) < 1e-3, `sizeX=${quarter.bbox.size[0]}`);
  assert.ok(Math.abs(quarter.bbox.size[1] - 10) < 1e-3, `sizeY=${quarter.bbox.size[1]}`);
  assert.ok(
    quarter.points.some((p) => Math.abs(p[0] - 14.142136) < 1e-3 && Math.abs(p[1] - 7.071068) < 1e-3),
    '椭圆 45° 参数点应为 (a·cos45, b·sin45)',
  );
});

test('parseStep：B_SPLINE_CURVE_WITH_KNOTS 采样出平滑曲线并排除控制点 bbox', () => {
  const step = `ISO-10303-21;
DATA;
#1=CARTESIAN_POINT('p0',(0.,0.,0.));
#2=CARTESIAN_POINT('p1',(10.,10.,0.));
#3=CARTESIAN_POINT('p2',(20.,0.,0.));
#4=VERTEX_POINT('v0',#1);
#5=VERTEX_POINT('v2',#3);
#6=B_SPLINE_CURVE_WITH_KNOTS('spline',2,(#1,#2,#3),.UNSPECIFIED.,.F.,.F.,(3,3),(0.,1.),.UNSPECIFIED.);
#7=EDGE_CURVE('edge',#4,#5,#6,.T.);
ENDSEC;
END-ISO-10303-21;`;
  const model = parseStep(step, 'spline.step');
  assert.equal(model.error, '');
  assert.equal(model.stats.edgeCurves, 1);
  assert.equal(model.stats.truncated, false);
  // 3 个控制点 -> 12 个采样点 -> 11 段折线
  assert.equal(model.edges.length, 11);
  assert.ok(model.edges.length > 3);
  assert.ok(model.points.length > 3, `points=${model.points.length}`);
  assert.deepEqual(model.points[model.edges[0][0]], [0, 0, 0]);
  assert.deepEqual(model.points[model.edges[model.edges.length - 1][1]], [20, 0, 0]);
  // 二次 Bezier 理论顶点 y=5；控制点 (10,10,0) 未被边引用，bbox 不应被撑到 y=10
  assert.ok(model.bbox.max[1] > 4, `maxY=${model.bbox.max[1]}`);
  assert.ok(model.bbox.max[1] < 5.5, `maxY=${model.bbox.max[1]}`);
  assert.ok(model.bbox.min[0] >= -1e-6 && Math.abs(model.bbox.max[0] - 20) < 1e-3);
  assert.ok(model.points.some((p) => p[0] === 10 && p[1] === 10), '控制点仍在 points 中');
});

test('parseStep：LINE 与未知/缺失曲线回退直线', () => {
  const step = `ISO-10303-21;
DATA;
#1=CARTESIAN_POINT('',(0.,0.,0.));
#2=CARTESIAN_POINT('',(10.,5.,0.));
#3=VERTEX_POINT('',#1);
#4=VERTEX_POINT('',#2);
#5=DIRECTION('',(1.,0.,0.));
#6=VECTOR('',#5,3.);
#7=LINE('',#1,#6);
#8=EDGE_CURVE('line',#3,#4,#7,.T.);
#9=EDGE_CURVE('unknown',#3,#4,#999,.T.);
#10=EDGE_CURVE('missing',#3,#4,$,.F.);
ENDSEC;
END-ISO-10303-21;`;
  const model = parseStep(step, 'lines.step');
  assert.equal(model.error, '');
  assert.equal(model.stats.edgeCurves, 3);
  assert.equal(model.points.length, 2);
  assert.equal(model.edges.length, 3);
  assert.deepEqual(model.edges, [[0, 1], [0, 1], [0, 1]]);
  assert.deepEqual(model.bbox.size, [10, 5, 0]);
});

test('parseStep：bbox 只统计被边/三角形引用的点，忽略未引用点与轴心点', () => {
  const step = `ISO-10303-21;
DATA;
#1=CARTESIAN_POINT('',(0.,0.,0.));
#2=CARTESIAN_POINT('',(20.,0.,0.));
#3=CARTESIAN_POINT('',(20.,10.,0.));
#4=CARTESIAN_POINT('',(0.,10.,0.));
#5=POLY_LOOP('',(#1,#2,#3,#4));
#6=CARTESIAN_POINT('far',(500.,-400.,300.));
#7=DIRECTION('',(0.,0.,1.));
#8=DIRECTION('',(1.,0.,0.));
#9=AXIS2_PLACEMENT_3D('far_axis',#6,#7,#8);
ENDSEC;
END-ISO-10303-21;`;
  const model = parseStep(step, 'bbox.step');
  assert.equal(model.error, '');
  assert.equal(model.edges.length, 4);
  assert.equal(model.points.length, 5);
  assert.ok(model.points.some((p) => p[0] === 500 && p[1] === -400 && p[2] === 300));
  assert.deepEqual(model.bbox.min, [0, 0, 0]);
  assert.deepEqual(model.bbox.max, [20, 10, 0]);
  assert.deepEqual(model.bbox.size, [20, 10, 0]);
});

test('projectModel：含 CIRCLE 边的模型投影全部落在画布内且线数大于原始边数', () => {
  const step = circleStep('10.', '10.,0.,0.', '10.,0.,0.').replace('#10=EDGE_CURVE(\'arc\',#7,#9,#5,.T.);', '#10=EDGE_CURVE(\'arc\',#7,#7,#5,.T.);');
  const model = parseStep(step, 'circle-project.step');
  assert.equal(model.error, '');
  const width = 800;
  const height = 600;
  const projected = projectModel(model, { yaw: -24, pitch: 10, zoom: 1 }, width, height);
  assert.ok(model.edges.length > model.stats.edgeCurves);
  assert.ok(projected.scale > 0);
  assert.ok(projected.lines.length > model.stats.edgeCurves);
  assert.equal(projected.lines.length, model.edges.length);
  assert.ok(projected.lines.length >= 30);
  for (const line of projected.lines) {
    assert.ok(line.x1 >= 0 && line.x1 <= width && line.x2 >= 0 && line.x2 <= width);
    assert.ok(line.y1 >= 0 && line.y1 <= height && line.y2 >= 0 && line.y2 <= height);
  }
  for (const [x, y] of projected.points) {
    assert.ok(x >= 0 && x <= width && y >= 0 && y <= height);
  }
});
