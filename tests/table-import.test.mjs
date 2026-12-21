import test from 'node:test';
import assert from 'node:assert/strict';
import {
  IMPORT_FORMATS,
  IMPORT_TARGETS,
  FORMAT_LABELS,
  detectFormat,
  parseFile,
  parseTableFile,
  parseTableText,
  detectTarget,
  suggestColumnMapping,
  normalizeHeaderName,
  normalizeRows,
  toRecord,
} from '../web/js/table-import.js';

// ---------------------------------------------------------------------------
// 测试辅助：用代码构造最小 ZIP / XLSX / DOCX（仅使用 Web 标准 API）
// ---------------------------------------------------------------------------

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes) {
  let crc = 0xFFFFFFFF;
  for (let i = 0; i < bytes.length; i++) {
    crc = CRC_TABLE[(crc ^ bytes[i]) & 0xFF] ^ (crc >>> 8);
  }
  return (crc ^ 0xFFFFFFFF) >>> 0;
}

function setU16(view, offset, value) {
  view.setUint16(offset, value, true);
}

function setU32(view, offset, value) {
  view.setUint32(offset, value, true);
}

async function deflateRaw(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

async function buildZip(entries) {
  const encoder = new TextEncoder();
  const chunks = [];
  const central = [];
  let offset = 0;
  for (const entry of entries) {
    const nameBytes = encoder.encode(entry.name);
    const raw = typeof entry.data === 'string' ? encoder.encode(entry.data) : entry.data;
    const method = entry.compress ? 8 : 0;
    const data = entry.compress ? await deflateRaw(raw) : raw;
    const crc = crc32(raw);

    const local = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(local.buffer);
    setU32(lv, 0, 0x04034b50);
    setU16(lv, 4, 20);
    setU16(lv, 6, 0x0800);
    setU16(lv, 8, method);
    setU16(lv, 10, 0);
    setU16(lv, 12, 0x21);
    setU32(lv, 14, crc);
    setU32(lv, 18, data.length);
    setU32(lv, 22, raw.length);
    setU16(lv, 26, nameBytes.length);
    setU16(lv, 28, 0);
    local.set(nameBytes, 30);

    chunks.push(local, data);

    const cd = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(cd.buffer);
    setU32(cv, 0, 0x02014b50);
    setU16(cv, 4, 20);
    setU16(cv, 6, 20);
    setU16(cv, 8, 0x0800);
    setU16(cv, 10, method);
    setU16(cv, 12, 0);
    setU16(cv, 14, 0x21);
    setU32(cv, 16, crc);
    setU32(cv, 20, data.length);
    setU32(cv, 24, raw.length);
    setU16(cv, 28, nameBytes.length);
    setU16(cv, 30, 0);
    setU16(cv, 32, 0);
    setU16(cv, 34, 0);
    setU16(cv, 36, 0);
    setU32(cv, 38, 0);
    setU32(cv, 42, offset);
    cd.set(nameBytes, 46);
    central.push(cd);

    offset += local.length + data.length;
  }
  let cdSize = 0;
  for (const item of central) cdSize += item.length;

  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  setU32(ev, 0, 0x06054b50);
  setU16(ev, 4, 0);
  setU16(ev, 6, 0);
  setU16(ev, 8, entries.length);
  setU16(ev, 10, entries.length);
  setU32(ev, 12, cdSize);
  setU32(ev, 16, offset);
  setU16(ev, 20, 0);

  const out = new Uint8Array(offset + cdSize + eocd.length);
  let pointer = 0;
  for (const chunk of chunks) {
    out.set(chunk, pointer);
    pointer += chunk.length;
  }
  for (const item of central) {
    out.set(item, pointer);
    pointer += item.length;
  }
  out.set(eocd, pointer);
  return out;
}

function buildXlsxFixture() {
  const workbook = `<?xml version="1.0" encoding="UTF-8"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets>
    <sheet name="任务表" sheetId="1" r:id="rId1"/>
    <sheet name="预算&amp;分类" sheetId="2" r:id="rId2"/>
  </sheets>
</workbook>`;
  const rels = `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/>
</Relationships>`;
  const shared = `<?xml version="1.0" encoding="UTF-8"?>
<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="8" uniqueCount="8">
  <si><t>任务名称</t></si>
  <si><t>负责人</t></si>
  <si><t>完成度</t></si>
  <si><t>是否收藏</t></si>
  <si><t>修复云台</t></si>
  <si><r><t>张</t></r><r><t>三</t></r></si>
  <si><t>联调 &amp; 测试</t></si>
  <si><t>说明</t></si>
</sst>`;
  const sheet1 = `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>
  <row r="1">
    <c r="A1" t="s"><v>0</v></c>
    <c r="B1" t="s"><v>1</v></c>
    <c r="C1" t="s"><v>2</v></c>
    <c r="D1" t="s"><v>3</v></c>
  </row>
  <row r="2">
    <c r="A2" t="s"><v>4</v></c>
    <c r="B2" t="s"><v>5</v></c>
    <c r="C2"><v>85</v></c>
    <c r="D2" t="b"><v>1</v></c>
  </row>
  <row r="3">
    <c r="A3" t="inlineStr"><is><t>联调 &amp; 测试</t></is></c>
    <c r="B3" t="str"><v>李四</v></c>
    <c r="C3"><v>40.5</v></c>
  </row>
</sheetData></worksheet>`;
  const sheet2 = `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>
  <row r="1">
    <c r="A1" t="inlineStr"><is><t>预算分类</t></is></c>
    <c r="C1" t="inlineStr"><is><t>金额</t></is></c>
  </row>
  <row r="2">
    <c r="A2" t="inlineStr"><is><t>机械</t></is></c>
    <c r="C2"><v>1200</v></c>
  </row>
</sheetData></worksheet>`;
  return buildZip([
    { name: '[Content_Types].xml', data: '<?xml version="1.0"?><Types/>' },
    { name: 'xl/workbook.xml', data: workbook, compress: true },
    { name: 'xl/_rels/workbook.xml.rels', data: rels },
    { name: 'xl/sharedStrings.xml', data: shared, compress: true },
    { name: 'xl/worksheets/sheet1.xml', data: sheet1, compress: true },
    { name: 'xl/worksheets/sheet2.xml', data: sheet2, compress: true },
  ]);
}

function buildDocxFixture(documentXml) {
  return buildZip([
    { name: '[Content_Types].xml', data: '<?xml version="1.0"?><Types/>' },
    { name: 'word/document.xml', data: documentXml, compress: true },
  ]);
}

const DOCX_WITH_TABLE = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:p><w:r><w:t>以下为加工商报价汇总</w:t></w:r></w:p>
    <w:tbl>
      <w:tr>
        <w:tc><w:p><w:r><w:t>加工商名称</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>工艺</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>电话</w:t></w:r></w:p></w:tc>
      </w:tr>
      <w:tr>
        <w:tc><w:p><w:r><w:t>铨洲</w:t></w:r><w:r><w:t>智能</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>CNC &amp; 车削</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>13800000000</w:t></w:r></w:p></w:tc>
      </w:tr>
    </w:tbl>
    <w:p><w:r><w:t>备注：</w:t></w:r><w:r><w:t>价格含税</w:t></w:r></w:p>
  </w:body>
</w:document>`;

// ---------------------------------------------------------------------------
// 1. 导出常量与结构
// ---------------------------------------------------------------------------

test('导出：IMPORT_FORMATS / FORMAT_LABELS / IMPORT_TARGETS 结构完整', () => {
  assert.deepEqual(IMPORT_FORMATS, ['csv', 'tsv', 'markdown', 'json', 'xlsx', 'docx', 'text']);
  assert.deepEqual(Object.keys(FORMAT_LABELS), IMPORT_FORMATS);
  assert.equal(FORMAT_LABELS.xlsx, 'Excel 工作簿');
  assert.equal(FORMAT_LABELS.docx, 'Word 文档');

  const expectedTargets = [
    'tasks', 'vehicles', 'members', 'budgets', 'transactions', 'reimbursements',
    'projects', 'manufacturers', 'sponsors', 'standardParts', 'machinedParts',
  ];
  assert.deepEqual(Object.keys(IMPORT_TARGETS), expectedTargets);

  const allowedTypes = new Set([
    'text', 'number', 'int', 'date', 'select', 'bool',
    'ref-vehicle', 'ref-member', 'ref-budget', 'ref-manufacturer',
  ]);
  for (const key of expectedTargets) {
    const target = IMPORT_TARGETS[key];
    assert.equal(target.key, key);
    assert.equal(typeof target.label, 'string');
    assert.ok(target.collection);
    assert.ok(target.idPrefix);
    assert.ok(target.defaults && typeof target.defaults === 'object');
    assert.ok(Array.isArray(target.fields) && target.fields.length > 0);
    const fieldKeys = new Set();
    for (const field of target.fields) {
      assert.equal(typeof field.key, 'string');
      assert.ok(field.key.length > 0);
      assert.ok(!fieldKeys.has(field.key), `${key} 字段 key 重复：${field.key}`);
      fieldKeys.add(field.key);
      assert.equal(typeof field.label, 'string');
      assert.ok(allowedTypes.has(field.type), `${key}.${field.key} 非法类型 ${field.type}`);
      assert.ok(Array.isArray(field.aliases) && field.aliases.length > 0, `${key}.${field.key} 缺少别名`);
      if (field.type === 'select') {
        assert.ok(Array.isArray(field.options) && field.options.length > 0, `${key}.${field.key} 缺少 options`);
      }
    }
    assert.ok(target.fields.some(field => field.required), `${key} 应有必填字段`);
  }

  // tasks 冻结结构
  assert.deepEqual(IMPORT_TARGETS.tasks.defaults, {
    vehicleId: '', category: '机械', ownerId: '', status: '待开始', priority: '中',
    progress: 0, dueDate: '', description: '',
  });
  assert.deepEqual(
    IMPORT_TARGETS.tasks.fields.map(field => field.key),
    ['title', 'vehicleId', 'category', 'ownerId', 'status', 'priority', 'progress', 'dueDate', 'description'],
  );
  assert.equal(IMPORT_TARGETS.tasks.fields.find(field => field.key === 'title').required, true);

  // 车辆四维度与零件目标
  const vehicleDims = IMPORT_TARGETS.vehicles.fields
    .filter(field => ['mechanical', 'electrical', 'algorithm', 'hardware'].includes(field.key));
  assert.equal(vehicleDims.length, 4);
  assert.ok(vehicleDims.every(field => field.type === 'int' && field.min === 0 && field.max === 100));
  assert.equal(IMPORT_TARGETS.standardParts.collection, 'vehicleParts');
  assert.equal(IMPORT_TARGETS.standardParts.partKind, 'standard');
  assert.equal(IMPORT_TARGETS.machinedParts.collection, 'vehicleParts');
  assert.equal(IMPORT_TARGETS.machinedParts.partKind, 'machined');
  assert.equal(IMPORT_TARGETS.transactions.fields.find(field => field.key === 'amount').required, true);
  assert.equal(IMPORT_TARGETS.reimbursements.fields.find(field => field.key === 'amount').required, true);
});

test('normalizeHeaderName：全角、单位、空白、大小写与标点归一化', () => {
  assert.equal(normalizeHeaderName(' 单 价（元） '), '单价');
  assert.equal(normalizeHeaderName('金额（¥）'), '金额');
  assert.equal(normalizeHeaderName('完成度【%】'), '完成度');
  assert.equal(normalizeHeaderName('Unit Price (CNY)'), 'unitprice');
  assert.equal(normalizeHeaderName(' Vehicle_ID '), 'vehicleid');
  assert.equal(normalizeHeaderName('金额/元'), '金额元');
  assert.equal(normalizeHeaderName('供应商名称（全角括号）'), '供应商名称');
  assert.equal(normalizeHeaderName(''), '');
  assert.equal(normalizeHeaderName(null), '');
  assert.equal(normalizeHeaderName(undefined), '');
});

// ---------------------------------------------------------------------------
// 2. 格式识别
// ---------------------------------------------------------------------------

test('detectFormat：扩展名识别', () => {
  assert.equal(detectFormat('data.csv', ''), 'csv');
  assert.equal(detectFormat('dir/data.tsv', ''), 'tsv');
  assert.equal(detectFormat('note.md', ''), 'markdown');
  assert.equal(detectFormat('data.markdown', ''), 'markdown');
  assert.equal(detectFormat('data.json', ''), 'json');
  assert.equal(detectFormat('data.xlsx', ''), 'xlsx');
  assert.equal(detectFormat('data.docx', ''), 'docx');
  assert.equal(detectFormat('data.txt', '这是一段普通文本'), 'text');
  assert.equal(detectFormat('data.txt', '# 标题\n\n正文'), 'markdown');
});

test('detectFormat：魔数与内容嗅探', async () => {
  const xlsxZip = await buildZip([{ name: 'xl/workbook.xml', data: '<workbook/>' }]);
  const docxZip = await buildZip([{ name: 'word/document.xml', data: '<w:document/>' }]);
  assert.equal(detectFormat('unknown.bin', xlsxZip), 'xlsx');
  assert.equal(detectFormat('unknown.bin', docxZip), 'docx');
  assert.equal(detectFormat(xlsxZip, 'unknown.bin'), 'xlsx');

  const jsonText = '{"tasks":[{"name":"A"}]}';
  assert.equal(detectFormat('', jsonText), 'json');
  assert.equal(detectFormat('unknown.bin', new TextEncoder().encode('[{"a":1}]')), 'json');

  const md = '| 名称 | 数量 |\n| --- | --- |\n| 螺丝 | 3 |';
  assert.equal(detectFormat('', md), 'markdown');
  assert.equal(detectFormat('unknown.bin', new TextEncoder().encode(md)), 'markdown');

  const csv = '名称,数量\n螺丝,3';
  assert.equal(detectFormat('', csv), 'csv');
  assert.equal(detectFormat('unknown.bin', new TextEncoder().encode(csv)), 'csv');

  const tsv = '名称\t数量\n螺丝\t3';
  assert.equal(detectFormat('', tsv), 'tsv');
  assert.equal(detectFormat('unknown.bin', new TextEncoder().encode(tsv)), 'tsv');

  assert.equal(detectFormat('', '这是普通纯文本段落\n没有分隔符'), 'text');
  assert.equal(detectFormat('', 'Hello, world!'), 'text');
  assert.equal(detectFormat('', '任务名称,负责人,状态'), 'csv');
  assert.equal(detectFormat('unknown.bin', new TextEncoder().encode('普通文本')), 'text');
  assert.equal(detectFormat('', ''), 'text');
  assert.equal(detectFormat(undefined, undefined), 'text');
  assert.equal(detectFormat(null, null), 'text');
  assert.equal(detectFormat('', '{bad json'), 'text');
});

// ---------------------------------------------------------------------------
// 3. CSV / TSV
// ---------------------------------------------------------------------------

test('CSV：引号、转义引号、字段内逗号与换行、中文', async () => {
  const csv = '任务名称,负责人,状态,备注\n"修复, 云台",张三,进行中,"含""引号"""\n"多行\n说明",李四,待开始,普通';
  const parsed = await parseTableText(csv);
  assert.equal(parsed.format, 'csv');
  assert.equal(parsed.fileName, '');
  assert.equal(parsed.tables.length, 1);
  const table = parsed.tables[0];
  assert.equal(table.name, '表格1');
  assert.deepEqual(table.headers, ['任务名称', '负责人', '状态', '备注']);
  assert.deepEqual(table.rows, [
    ['修复, 云台', '张三', '进行中', '含"引号"'],
    ['多行\n说明', '李四', '待开始', '普通'],
  ]);
  assert.equal(table.rowCount, 2);
  assert.equal(parsed.paragraphs.length, 0);
  assert.ok(parsed.text.includes('修复, 云台'));
  assert.deepEqual(parsed.warnings, []);
});

test('CSV/TSV：分隔符自动识别（分号、制表符、竖线）与 BOM', async () => {
  const semicolon = await parseTableText('名称;金额;备注\n螺丝;1,000;含税\n螺母;2.5;');
  assert.equal(semicolon.format, 'csv');
  assert.deepEqual(semicolon.tables[0].headers, ['名称', '金额', '备注']);
  assert.deepEqual(semicolon.tables[0].rows, [['螺丝', '1,000', '含税'], ['螺母', '2.5', '']]);
  assert.deepEqual(semicolon.warnings, []);

  const tsv = await parseTableText('名称\t数量\t单价\n螺丝\t10\t0.5\n螺母\t20\t0.2');
  assert.equal(tsv.format, 'tsv');
  assert.deepEqual(tsv.tables[0].headers, ['名称', '数量', '单价']);
  assert.deepEqual(tsv.tables[0].rows, [['螺丝', '10', '0.5'], ['螺母', '20', '0.2']]);

  const pipe = await parseTableText('名称|数量\n螺丝|3');
  assert.equal(pipe.format, 'csv');
  assert.deepEqual(pipe.tables[0].headers, ['名称', '数量']);
  assert.deepEqual(pipe.tables[0].rows, [['螺丝', '3']]);

  const withBom = await parseFile('清单.csv', '\uFEFF名称,金额\nA,1');
  assert.equal(withBom.format, 'csv');
  assert.equal(withBom.fileName, '清单.csv');
  assert.equal(withBom.tables[0].name, '清单');
  assert.deepEqual(withBom.tables[0].headers, ['名称', '金额']);
  assert.deepEqual(withBom.tables[0].rows, [['A', '1']]);
});

test('CSV：首行为数据时使用 列N 表头；引号未闭合给 warning 不抛异常', async () => {
  const headerless = await parseTableText('1,2,3\n4,5,6');
  assert.equal(headerless.format, 'csv');
  assert.deepEqual(headerless.tables[0].headers, ['列1', '列2', '列3']);
  assert.deepEqual(headerless.tables[0].rows, [['1', '2', '3'], ['4', '5', '6']]);

  const headerOnly = await parseTableText('任务名称,负责人,状态');
  assert.equal(headerOnly.format, 'csv');
  assert.equal(headerOnly.tables.length, 1);
  assert.deepEqual(headerOnly.tables[0].headers, ['任务名称', '负责人', '状态']);
  assert.deepEqual(headerOnly.tables[0].rows, []);
  assert.equal(headerOnly.tables[0].rowCount, 0);

  const unclosed = await parseTableText('a,b\n"unclosed,2');
  assert.equal(unclosed.tables.length, 1);
  assert.ok(unclosed.warnings.some(warning => warning.includes('引号')));
  assert.deepEqual(unclosed.tables[0].rows, [['unclosed,2', '']]);

  const ragged = await parseTableText('a,b,c\n1,2\n3,4,5,6');
  assert.ok(ragged.warnings.some(warning => warning.includes('列数')));
  assert.deepEqual(ragged.tables[0].headers, ['a', 'b', 'c', '列4']);
  assert.deepEqual(ragged.tables[0].rows, [['1', '2', '', ''], ['3', '4', '5', '6']]);
  assert.ok(ragged.tables[0].rows.every(row => row.length === ragged.tables[0].headers.length));
});

// ---------------------------------------------------------------------------
// 4. Markdown
// ---------------------------------------------------------------------------

test('Markdown：多表、分隔行丢弃、转义管道、段落与文本', async () => {
  const md = [
    '# 任务清单',
    '',
    '这里是说明文字。',
    '',
    '| 任务名称 | 负责人 | 状态 |',
    '| :--- | :---: | ---: |',
    '| 修复云台 | 张三 | 进行中 |',
    '| 联调 \\| 测试 | 李四 | 待开始 |',
    '',
    '中间段落',
    '',
    '| 零件名称 | 单价（元） |',
    '| --- | --- |',
    '| M3 螺丝 | 0.5 |',
  ].join('\n');
  const parsed = await parseTableText(md);
  assert.equal(parsed.format, 'markdown');
  assert.equal(parsed.tables.length, 2);
  assert.equal(parsed.tables[0].name, '表格1');
  assert.deepEqual(parsed.tables[0].headers, ['任务名称', '负责人', '状态']);
  assert.deepEqual(parsed.tables[0].rows, [
    ['修复云台', '张三', '进行中'],
    ['联调 | 测试', '李四', '待开始'],
  ]);
  assert.equal(parsed.tables[0].rowCount, 2);
  assert.deepEqual(parsed.tables[1].headers, ['零件名称', '单价（元）']);
  assert.deepEqual(parsed.tables[1].rows, [['M3 螺丝', '0.5']]);

  const paragraphText = parsed.paragraphs.join('\n');
  assert.ok(paragraphText.includes('# 任务清单'));
  assert.ok(paragraphText.includes('这里是说明文字。'));
  assert.ok(paragraphText.includes('中间段落'));
  assert.ok(!paragraphText.includes('修复云台'));
  assert.ok(parsed.text.includes('这里是说明文字。'));
  assert.ok(!parsed.text.includes('修复云台'));
  assert.deepEqual(parsed.warnings, []);
});

test('Markdown：无首尾竖线的表格与文件解析', async () => {
  const md = '名称 | 数量\n--- | ---\n螺丝 | 2\n螺母 | 4';
  const parsed = await parseTableText(md);
  assert.equal(parsed.format, 'markdown');
  assert.equal(parsed.tables.length, 1);
  assert.deepEqual(parsed.tables[0].headers, ['名称', '数量']);
  assert.deepEqual(parsed.tables[0].rows, [['螺丝', '2'], ['螺母', '4']]);

  const viaFile = await parseFile('notes.md', md);
  assert.equal(viaFile.format, 'markdown');
  assert.equal(viaFile.fileName, 'notes.md');
  assert.equal(viaFile.tables.length, 1);
});

// ---------------------------------------------------------------------------
// 5. JSON
// ---------------------------------------------------------------------------

test('JSON：对象数组按字段并集生成表头与行', async () => {
  const json = JSON.stringify([
    { 名称: '英雄一号', 预算: 12000, 状态: '进行中', 标签: ['a', 'b'] },
    { 名称: '步兵二号', 负责人: '张三', 预算: null },
  ]);
  const parsed = await parseTableText(json);
  assert.equal(parsed.format, 'json');
  assert.equal(parsed.tables.length, 1);
  const table = parsed.tables[0];
  assert.deepEqual(table.headers, ['名称', '预算', '状态', '标签', '负责人']);
  assert.deepEqual(table.rows, [
    ['英雄一号', '12000', '进行中', '["a","b"]', ''],
    ['步兵二号', '', '', '', '张三'],
  ]);
  assert.equal(table.rowCount, 2);

  const primitives = await parseTableText('[1, 2, 3]');
  assert.equal(primitives.format, 'json');
  assert.deepEqual(primitives.tables[0].headers, ['值']);
  assert.deepEqual(primitives.tables[0].rows, [['1'], ['2'], ['3']]);
});

test('JSON：collections / 嵌套数组 / 单对象 / 非法 JSON', async () => {
  const collections = JSON.stringify({
    collections: {
      tasks: [{ title: 'A', status: '待开始' }],
      members: [{ 姓名: '张三', 组别: '机械' }],
    },
  });
  const parsed = await parseTableText(collections);
  assert.equal(parsed.format, 'json');
  assert.deepEqual(parsed.tables.map(table => table.name), ['tasks', 'members']);
  assert.deepEqual(parsed.tables[0].headers, ['title', 'status']);
  assert.deepEqual(parsed.tables[0].rows, [['A', '待开始']]);
  assert.deepEqual(parsed.tables[1].headers, ['姓名', '组别']);
  assert.deepEqual(parsed.tables[1].rows, [['张三', '机械']]);

  const nested = await parseTableText(JSON.stringify({ data: { tasks: [{ 标题: '嵌套任务', 进度: 20 }] } }));
  assert.equal(nested.format, 'json');
  assert.equal(nested.tables.length, 1);
  assert.equal(nested.tables[0].name, 'tasks');
  assert.deepEqual(nested.tables[0].headers, ['标题', '进度']);
  assert.deepEqual(nested.tables[0].rows, [['嵌套任务', '20']]);

  const single = await parseTableText('{"name":"x","amount":3}');
  assert.equal(single.format, 'json');
  assert.deepEqual(single.tables[0].headers, ['name', 'amount']);
  assert.deepEqual(single.tables[0].rows, [['x', '3']]);

  const broken = await parseFile('broken.json', '{bad json');
  assert.equal(broken.format, 'json');
  assert.deepEqual(broken.tables, []);
  assert.ok(broken.warnings.some(warning => warning.includes('JSON 解析失败')));

  const emptyArrays = await parseTableText('{"tasks":[]}');
  assert.deepEqual(emptyArrays.tables, []);
  assert.ok(emptyArrays.warnings.length > 0);
});

// ---------------------------------------------------------------------------
// 6. XLSX
// ---------------------------------------------------------------------------

test('XLSX：sharedStrings / inlineStr / 数值 / 布尔 / 稀疏单元格 / 多 sheet', async () => {
  const bytes = await buildXlsxFixture();
  assert.equal(detectFormat('预算与任务.xlsx', bytes), 'xlsx');
  const parsed = await parseFile('预算与任务.xlsx', bytes);
  assert.equal(parsed.format, 'xlsx');
  assert.equal(parsed.fileName, '预算与任务.xlsx');
  assert.equal(parsed.tables.length, 2);

  const first = parsed.tables[0];
  assert.equal(first.name, '任务表');
  assert.deepEqual(first.headers, ['任务名称', '负责人', '完成度', '是否收藏']);
  assert.deepEqual(first.rows, [
    ['修复云台', '张三', '85', '1'],
    ['联调 & 测试', '李四', '40.5', ''],
  ]);
  assert.equal(first.rowCount, 2);

  const second = parsed.tables[1];
  assert.equal(second.name, '预算&分类');
  assert.deepEqual(second.headers, ['预算分类', '列2', '金额']);
  assert.deepEqual(second.rows, [['机械', '', '1200']]);
  assert.equal(second.rowCount, 1);

  assert.deepEqual(parsed.paragraphs, []);
  assert.ok(parsed.text.includes('修复云台'));
  assert.deepEqual(parsed.warnings, []);

  // 参数顺序兼容 + 别名
  const swapped = await parseTableFile(bytes, '预算与任务.xlsx');
  assert.equal(swapped.format, 'xlsx');
  assert.equal(swapped.tables.length, 2);

  // 识别到目标
  const target = detectTarget({ ...first, fileName: '任务.xlsx', tables: [first], paragraphs: [], text: parsed.text });
  assert.equal(target.target, 'tasks');
});

test('XLSX：缺少 workbook.xml 时按 worksheet 兜底；损坏 ZIP 不抛异常', async () => {
  const sheet = `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>
    <row r="1"><c r="A1" t="inlineStr"><is><t>名称</t></is></c><c r="B1" t="inlineStr"><is><t>金额</t></is></c></row>
    <row r="2"><c r="A2" t="inlineStr"><is><t>A</t></is></c><c r="B2"><v>12</v></c></row>
  </sheetData></worksheet>`;
  const bytes = await buildZip([{ name: 'xl/worksheets/sheet1.xml', data: sheet, compress: true }]);
  const parsed = await parseFile('fallback.xlsx', bytes);
  assert.equal(parsed.format, 'xlsx');
  assert.equal(parsed.tables.length, 1);
  assert.equal(parsed.tables[0].name, 'Sheet1');
  assert.deepEqual(parsed.tables[0].headers, ['名称', '金额']);
  assert.deepEqual(parsed.tables[0].rows, [['A', '12']]);

  const broken = await parseFile('broken.xlsx', new Uint8Array([0x50, 0x4B, 0x03, 0x04, 0, 0, 0, 0, 1, 2, 3, 4]));
  assert.equal(broken.format, 'xlsx');
  assert.deepEqual(broken.tables, []);
  assert.ok(broken.warnings.length > 0);
  assert.equal(broken.tables.length, 0);

  const garbage = await parseFile('garbage.xlsx', 'this is not a zip file');
  assert.equal(garbage.format, 'xlsx');
  assert.deepEqual(garbage.tables, []);
  assert.ok(garbage.warnings.length > 0);
});

test('XLSX：日期样式仅提示 warning，数值保持原始文本', async () => {
  const workbook = `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="日期" sheetId="1" r:id="rId1"/></sheets></workbook>`;
  const rels = `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="worksheet" Target="worksheets/sheet1.xml"/></Relationships>`;
  const styles = `<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><numFmts count="1"><numFmt numFmtId="164" formatCode="yyyy-mm-dd"/></numFmts></styleSheet>`;
  const sheet = `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>
    <row r="1"><c r="A1" t="inlineStr"><is><t>截止日期</t></is></c><c r="B1" t="inlineStr"><is><t>任务</t></is></c></row>
    <row r="2"><c r="A2" s="1"><v>46376</v></c><c r="B2" t="inlineStr"><is><t>完成</t></is></c></row>
  </sheetData></worksheet>`;
  const bytes = await buildZip([
    { name: 'xl/workbook.xml', data: workbook },
    { name: 'xl/_rels/workbook.xml.rels', data: rels },
    { name: 'xl/styles.xml', data: styles },
    { name: 'xl/worksheets/sheet1.xml', data: sheet },
  ]);
  const parsed = await parseFile('dates.xlsx', bytes);
  assert.equal(parsed.format, 'xlsx');
  assert.equal(parsed.tables.length, 1);
  assert.deepEqual(parsed.tables[0].rows, [['46376', '完成']]);
  assert.ok(parsed.warnings.some(warning => warning.includes('日期')));
});

// ---------------------------------------------------------------------------
// 7. DOCX
// ---------------------------------------------------------------------------

test('DOCX：提取 w:tbl 表格与表格外 w:p 段落', async () => {
  const bytes = await buildDocxFixture(DOCX_WITH_TABLE);
  assert.equal(detectFormat('报价.docx', bytes), 'docx');
  const parsed = await parseFile('报价.docx', bytes);
  assert.equal(parsed.format, 'docx');
  assert.equal(parsed.fileName, '报价.docx');
  assert.equal(parsed.tables.length, 1);
  assert.equal(parsed.tables[0].name, '表格1');
  assert.deepEqual(parsed.tables[0].headers, ['加工商名称', '工艺', '电话']);
  assert.deepEqual(parsed.tables[0].rows, [['铨洲智能', 'CNC & 车削', '13800000000']]);
  assert.equal(parsed.tables[0].rowCount, 1);
  assert.deepEqual(parsed.paragraphs, ['以下为加工商报价汇总', '备注：价格含税']);
  assert.ok(parsed.text.includes('以下为加工商报价汇总'));
  assert.ok(parsed.text.includes('备注：价格含税'));
  assert.ok(!parsed.text.includes('铨洲智能'));
  assert.deepEqual(parsed.warnings, []);

  const target = detectTarget(parsed);
  assert.equal(target.target, 'manufacturers');
});

test('DOCX：只有段落文本时 tables 为空、paragraphs/text 有内容并提示', async () => {
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>
  <w:p><w:r><w:t>第一段：任务安排</w:t></w:r></w:p>
  <w:p><w:r><w:t>第二段</w:t></w:r><w:r><w:t>内容</w:t></w:r></w:p>
</w:body></w:document>`;
  const bytes = await buildDocxFixture(xml);
  const parsed = await parseFile('note.docx', bytes);
  assert.equal(parsed.format, 'docx');
  assert.deepEqual(parsed.tables, []);
  assert.deepEqual(parsed.paragraphs, ['第一段：任务安排', '第二段内容']);
  assert.equal(parsed.text, '第一段：任务安排\n第二段内容');
  assert.ok(parsed.warnings.some(warning => warning.includes('未检测到表格')));
});

test('DOCX：损坏/缺少 document.xml 不抛异常', async () => {
  const noDocument = await buildZip([{ name: 'word/styles.xml', data: '<styles/>' }]);
  const parsed = await parseFile('missing.docx', noDocument);
  assert.equal(parsed.format, 'docx');
  assert.deepEqual(parsed.tables, []);
  assert.deepEqual(parsed.paragraphs, []);
  assert.ok(parsed.warnings.some(warning => warning.includes('document.xml')));

  const broken = await parseFile('broken.docx', new Uint8Array([0x50, 0x4B, 0x03, 0x04, 0, 0]));
  assert.equal(broken.format, 'docx');
  assert.deepEqual(broken.tables, []);
  assert.ok(broken.warnings.length > 0);

  const garbage = await parseFile('garbage.docx', 'not a zip');
  assert.equal(garbage.format, 'docx');
  assert.deepEqual(garbage.tables, []);
  assert.ok(garbage.warnings.length > 0);
});

// ---------------------------------------------------------------------------
// 8. 纯文本与二进制健壮性
// ---------------------------------------------------------------------------

test('纯文本：按空行分段，text 与 paragraphs 一致', async () => {
  const parsed = await parseTableText('第一段第一行\n第一段第二行\n\n第二段\n\n\n第三段');
  assert.equal(parsed.format, 'text');
  assert.deepEqual(parsed.tables, []);
  assert.deepEqual(parsed.paragraphs, ['第一段第一行\n第一段第二行', '第二段', '第三段']);
  assert.equal(parsed.text, '第一段第一行\n第一段第二行\n\n第二段\n\n第三段');

  const viaFile = await parseFile('readme.txt', '说明文字\n\n第二段');
  assert.equal(viaFile.format, 'text');
  assert.deepEqual(viaFile.paragraphs, ['说明文字', '第二段']);

  const withName = await parseTableText('纯文本内容', 'notes.txt');
  assert.equal(withName.format, 'text');
  assert.equal(withName.fileName, 'notes.txt');
  assert.deepEqual(withName.paragraphs, ['纯文本内容']);
});

test('健壮性：空文本、空白、乱码二进制、接口非法入参均不抛异常', async () => {
  for (const input of ['', '   ', '\n\n\t']) {
    const parsed = await parseTableText(input);
    assert.equal(parsed.format, 'text');
    assert.deepEqual(parsed.tables, []);
    assert.deepEqual(parsed.paragraphs, []);
    assert.equal(parsed.text, '');
    assert.ok(Array.isArray(parsed.warnings));
    assert.ok(parsed.warnings.length > 0);
  }

  const emptyCsv = await parseFile('empty.csv', '');
  assert.equal(emptyCsv.format, 'csv');
  assert.deepEqual(emptyCsv.tables, []);
  assert.ok(emptyCsv.warnings.length > 0);

  const emptyXlsx = await parseFile('empty.xlsx', new Uint8Array(0));
  assert.equal(emptyXlsx.format, 'xlsx');
  assert.deepEqual(emptyXlsx.tables, []);
  assert.ok(emptyXlsx.warnings.length > 0);

  const binary = await parseFile('random.bin', new Uint8Array([0, 1, 2, 3, 255, 254, 0, 10, 0, 99]));
  assert.equal(binary.format, 'text');
  assert.deepEqual(binary.tables, []);
  assert.deepEqual(binary.paragraphs, []);
  assert.equal(binary.text, '');
  assert.ok(binary.warnings.some(warning => warning.includes('二进制')));

  const magicJson = await parseFile('payload.bin', new TextEncoder().encode('{"a":1,"b":2}'));
  assert.equal(magicJson.format, 'json');
  assert.equal(magicJson.tables.length, 1);
  assert.deepEqual(magicJson.tables[0].headers, ['a', 'b']);
  assert.deepEqual(magicJson.tables[0].rows, [['1', '2']]);

  const noArgs = await parseFile();
  assert.equal(noArgs.format, 'text');
  assert.deepEqual(noArgs.tables, []);

  // 永不抛异常：映射/规范化/转换的畸形入参
  const unknownTarget = normalizeRows('nope', [[1]], ['x'], null);
  assert.deepEqual(unknownTarget.rows, []);
  assert.equal(unknownTarget.stats.total, 0);
  assert.ok(unknownTarget.warnings.length > 0);

  const nullRows = normalizeRows('tasks', null, null, null);
  assert.deepEqual(nullRows.rows, []);
  assert.deepEqual(nullRows.stats, { total: 0, valid: 0, invalid: 0 });

  const weirdRows = normalizeRows('tasks', [null, 'not-array', [12345]], ['title'], {});
  assert.equal(weirdRows.stats.total, 3);
  assert.equal(weirdRows.stats.valid, 1);
  assert.equal(weirdRows.rows[2].valid, true);
  assert.equal(weirdRows.rows[2].values.title, '12345');
  assert.equal(weirdRows.rows[0].valid, false);
  assert.equal(weirdRows.rows[1].valid, false);

  assert.deepEqual(suggestColumnMapping('unknown', ['a', 'b']), ['', '']);
  assert.deepEqual(suggestColumnMapping('tasks', null), []);
  assert.deepEqual(toRecord('unknown', {}), { collection: '', record: {} });
  assert.deepEqual(toRecord('tasks', null).record.status, '待开始');
});

test('parseFile：支持 File/Blob 对象（若运行环境提供 File）', async () => {
  if (typeof File === 'undefined') return;
  const file = new File(['任务名称,负责人\n修复云台,张三'], '粘贴.csv', { type: 'text/csv' });
  const parsed = await parseFile(file);
  assert.equal(parsed.format, 'csv');
  assert.equal(parsed.fileName, '粘贴.csv');
  assert.deepEqual(parsed.tables[0].headers, ['任务名称', '负责人']);
  assert.deepEqual(parsed.tables[0].rows, [['修复云台', '张三']]);
  assert.equal(detectFormat(file), 'csv');
});

// ---------------------------------------------------------------------------
// 9. detectTarget
// ---------------------------------------------------------------------------

test('detectTarget：各类样例表头识别到对应目标', async () => {
  const samples = [
    ['任务名称,负责人,状态,优先级,截止日期\n修复云台,张三,进行中,高,2026-12-20', 'tasks'],
    ['车辆名称,车号,车型,状态,负责人,预算,机械,电控,算法,硬件\n英雄一号,HERO-01,英雄,联调中,张三,12000,100,80,60,40', 'vehicles'],
    ['姓名,学号,组别,角色,状态,联系方式,技能\n张三,2026001,机械,组员,在队,13800000000,结构设计', 'members'],
    ['预算分类,金额,排序,备注\n机械预算,5000,1,备件采购', 'budgets'],
    ['摘要,金额,类型,预算分类,日期,经办人,车辆\n买螺丝,120,支出,机械预算,2026-12-20,张三,英雄一号', 'transactions'],
    ['报销单,申请人,金额,预算分类,状态,提交日期,发票数\n差旅报销,张三,800,机械预算,待审核,2026-12-20,2', 'reimbursements'],
    ['项目名称,负责人,状态,进度,预算,已花费,截止日期\n宣传视频,张三,进行中,30,3000,1200,2027-01-01', 'projects'],
    ['加工商名称,工艺,联系人,电话,评分,准时率,状态,是否收藏\n铨洲,CNC/车削,王工,13800000000,4.8,95,核心合作,是', 'manufacturers'],
    ['赞助商名称,类型,金额,已到账,状态,联系人,权益,签约日期\n某某科技,现金,50000,20000,部分到账,李经理,logo 露出,2026-10-01', 'sponsors'],
    ['零件名称,规格,数量,单价（元）,供应商,购买链接,备注\nM3 螺丝,M3x8,100,0.5,铨洲,https://example.com,', 'standardParts'],
    ['加工件名称,规格,数量,单价（元）,加工商,链接\n联轴器,8mm,2,35,铨洲,https://example.com', 'machinedParts'],
  ];
  for (const [text, expected] of samples) {
    const parsed = await parseTableText(text);
    const result = detectTarget(parsed);
    assert.equal(result.target, expected, `样例应识别为 ${expected}，实际 ${result.target}；reason=${result.reason}`);
    assert.ok(result.confidence >= 0 && result.confidence <= 1, `confidence 应在 0~1：${result.confidence}`);
    assert.ok(result.confidence > 0.5, `明确样例 confidence 应 > 0.5：${result.confidence} (${expected})`);
    assert.equal(result.candidates.length, Object.keys(IMPORT_TARGETS).length);
    assert.ok(result.candidates[0].score >= result.candidates[1].score);
    assert.equal(result.candidates[0].target, expected);
    assert.equal(typeof result.reason, 'string');
    assert.ok(result.reason.length > 0);
  }
});

test('detectTarget：空/异常输入与低信息量输入不抛异常', () => {
  const empty = detectTarget({});
  assert.equal(empty.target, 'tasks');
  assert.equal(empty.confidence, 0);
  assert.equal(empty.candidates.length, Object.keys(IMPORT_TARGETS).length);
  assert.equal(typeof empty.reason, 'string');

  assert.equal(detectTarget(null).target, 'tasks');
  assert.equal(detectTarget(undefined, null).confidence, 0);

  const paragraphOnly = detectTarget({
    tables: [],
    paragraphs: ['关于赞助商权益的说明文档'],
    text: '关于赞助商权益的说明文档',
    fileName: '',
  });
  assert.equal(paragraphOnly.target, 'sponsors');
  assert.ok(paragraphOnly.confidence > 0);
  assert.ok(paragraphOnly.confidence <= 1);
});

// ---------------------------------------------------------------------------
// 10. suggestColumnMapping
// ---------------------------------------------------------------------------

test('suggestColumnMapping：中文别名、带单位列名、未知列返回空字符串', () => {
  const mapping = suggestColumnMapping('tasks', [
    '任务名称', '负责人', '截止日期', '优先级', '状态', '完成度(%)', '说明', '未知列',
  ]);
  assert.deepEqual(mapping, ['title', 'ownerId', 'dueDate', 'priority', 'status', 'progress', 'description', '']);

  const budgets = suggestColumnMapping('budgets', ['预算分类', '金额（元）', '排序', '备注', '奇怪列']);
  assert.deepEqual(budgets, ['name', 'amount', 'order', 'note', '']);

  const parts = suggestColumnMapping('standardParts', [
    '零件名称', '规格', '数量（个）', '单价（元）', '供应商', '购买链接', '备注', '未知字段',
  ]);
  assert.deepEqual(parts, ['name', 'spec', 'qty', 'unitPrice', 'supplierId', 'link', 'note', '']);

  const vehicles = suggestColumnMapping('vehicles', [
    '车辆名称', '车号', '车型', '状态', '负责人', '机械进度', '电控', '算法', '硬件', '未识别',
  ]);
  assert.deepEqual(vehicles, [
    'name', 'code', 'type', 'status', 'ownerId', 'mechanical', 'electrical', 'algorithm', 'hardware', '',
  ]);

  const transactions = suggestColumnMapping('transactions', [' 金额（元） ', 'Date', 'Type', '预算分类']);
  assert.deepEqual(transactions, ['amount', 'date', 'type', 'budgetId']);
});

test('suggestColumnMapping：英文别名、重复列只映射一次、全角与括号单位', () => {
  const english = suggestColumnMapping('standardParts', [
    'Name', 'Spec', 'Qty', 'Unit Price (CNY)', 'Supplier', 'Link', 'Note',
  ]);
  assert.deepEqual(english, ['name', 'spec', 'qty', 'unitPrice', 'supplierId', 'link', 'note']);

  const manufacturers = suggestColumnMapping('manufacturers', [
    'Manufacturer', 'Processes', 'Contact', 'Phone', 'Status', 'Favorite', 'Rating', 'On Time Rate', 'Lead Time Days', 'Note',
  ]);
  assert.deepEqual(manufacturers, [
    'name', 'processes', 'contact', 'phone', 'status', 'favorite', 'rating',
    'onTimeRate', 'leadTimeDays', 'note',
  ]);

  const duplicate = suggestColumnMapping('tasks', ['任务名称', '标题', '状态']);
  assert.deepEqual(duplicate, ['title', '', 'status']);

  const fullwidth = suggestColumnMapping('reimbursements', [
    '报销事项', '申请人', '报销金额（元）', '预算分类', '状态', '提交日期', '发票数', '备注',
  ]);
  assert.deepEqual(fullwidth, [
    'title', 'applicantId', 'amount', 'budgetId', 'status', 'submittedAt', 'invoiceCount', 'note',
  ]);

  assert.deepEqual(suggestColumnMapping('tasks', []), []);
  assert.deepEqual(suggestColumnMapping('tasks', ['', '   ', '（元）']), ['', '', '']);
  assert.deepEqual(suggestColumnMapping('nope', ['姓名']), ['']);
});

// ---------------------------------------------------------------------------
// 11. normalizeRows
// ---------------------------------------------------------------------------

const CONTEXT = {
  vehicles: [
    { id: 'veh-1', name: '英雄一号', code: 'HERO-01' },
    { id: 'veh-2', name: '步兵二号', code: 'INF-02' },
    { id: 'veh-3', name: '工程车', code: 'ENG-03' },
  ],
  members: [
    { id: 'mem-1', name: '张三' },
    { id: 'mem-2', name: '李四' },
    { id: 'mem-3', name: '王五' },
  ],
  budgets: [
    { id: 'bud-1', name: '机械预算' },
    { id: 'bud-2', name: '电控预算' },
  ],
  manufacturers: [
    { id: 'mfr-1', name: '铨洲' },
    { id: 'mfr-2', name: 'XCNC' },
  ],
};

test('normalizeRows（tasks）：数字/百分比、日期多格式、枚举同义词、引用解析、钳制与错误汇总', () => {
  const headers = ['任务名称', '关联车辆', '组别', '负责人', '状态', '优先级', '完成度', '截止日期', '说明'];
  const mapping = suggestColumnMapping('tasks', headers);
  assert.deepEqual(mapping, ['title', 'vehicleId', 'category', 'ownerId', 'status', 'priority', 'progress', 'dueDate', 'description']);
  const rows = [
    ['修复云台', 'HERO-01', '机械组', '张三', '未开始', '高优先级', '¥85.6%', '2026年12月20日', '需验收'],
    ['联调底盘', '英雄一号', '电控', 'mem-2', '处理中', '重要', '50', '2026/1/5', ''],
    ['写文档', '不存在的车', '运营', '赵六', 'done', '一般', '150', '2026-12-20 10:30:00', ''],
  ];
  const result = normalizeRows('tasks', rows, mapping, CONTEXT);
  assert.equal(result.stats.total, 3);
  assert.equal(result.stats.valid, 2);
  assert.equal(result.stats.invalid, 1);
  assert.equal(result.rows.length, 3);

  const first = result.rows[0];
  assert.equal(first.index, 0);
  assert.equal(first.valid, true);
  assert.deepEqual(first.issues, []);
  assert.deepEqual(first.values, {
    title: '修复云台',
    vehicleId: 'veh-1',
    category: '机械',
    ownerId: 'mem-1',
    status: '待开始',
    priority: '高',
    progress: 86,
    dueDate: '2026-12-20',
    description: '需验收',
  });

  const second = result.rows[1];
  assert.equal(second.index, 1);
  assert.equal(second.valid, true);
  assert.equal(second.values.vehicleId, 'veh-1');
  assert.equal(second.values.category, '电控');
  assert.equal(second.values.ownerId, 'mem-2');
  assert.equal(second.values.status, '进行中');
  assert.equal(second.values.priority, '高');
  assert.equal(second.values.progress, 50);
  assert.equal(second.values.dueDate, '2026-01-05');
  assert.equal(second.values.description, '');

  const third = result.rows[2];
  assert.equal(third.index, 2);
  assert.equal(third.valid, false);
  assert.equal(third.values.vehicleId, '');
  assert.equal(third.values.ownerId, '');
  assert.equal(third.values.category, '运营');
  assert.equal(third.values.status, '已完成');
  assert.equal(third.values.priority, '中');
  assert.equal(third.values.progress, 100);
  assert.equal(third.values.dueDate, '2026-12-20');
  const thirdFields = third.issues.map(issue => issue.field);
  assert.ok(thirdFields.includes('vehicleId'));
  assert.ok(thirdFields.includes('ownerId'));
  assert.ok(thirdFields.includes('progress'));
  assert.ok(third.issues.find(issue => issue.field === 'progress').severity === 'warning');
  assert.ok(third.issues.find(issue => issue.field === 'vehicleId').severity === 'error');

  assert.equal(result.errors.length, 2);
  assert.ok(result.errors.every(error => error.row === 2));
  assert.ok(result.errors.some(error => error.field === 'vehicleId' && error.message.includes('不存在的车')));
  assert.ok(result.errors.some(error => error.field === 'ownerId' && error.message.includes('赵六')));
  assert.ok(result.warnings.some(warning => warning.includes('第 3 行') && warning.includes('超出范围')));
  assert.ok(result.warnings.some(warning => warning.includes('1 行存在问题')));
});

test('normalizeRows（tasks）：必填缺失 invalid、未映射必填给 warning、空行', () => {
  const mapping = ['title', 'vehicleId', 'category', 'ownerId', 'status', 'priority', 'progress', 'dueDate', 'description'];
  const result = normalizeRows('tasks', [
    ['', '', '机械', '', '待开始', '中', '0', '', ''],
    ['有效任务', 'HERO-01', '机械', '张三', '进行中', '中', '10', '2026-12-01', ''],
  ], mapping, CONTEXT);
  assert.equal(result.stats.total, 2);
  assert.equal(result.stats.valid, 1);
  assert.equal(result.stats.invalid, 1);
  assert.equal(result.rows[0].valid, false);
  assert.equal(result.rows[0].values.title, '');
  assert.ok(result.rows[0].issues.some(issue => issue.field === 'title' && issue.severity === 'error' && issue.message.includes('必填')));
  assert.equal(result.errors.length, 1);
  assert.deepEqual(result.errors[0].row, 0);
  assert.equal(result.errors[0].field, 'title');
  assert.equal(result.rows[1].valid, true);
  assert.equal(result.rows[1].values.ownerId, 'mem-1');
  assert.equal(result.rows[1].values.vehicleId, 'veh-1');

  const unmapped = normalizeRows('tasks', [['某个任务']], [''], CONTEXT);
  assert.ok(unmapped.warnings.some(warning => warning.includes('未映射')));
  assert.equal(unmapped.rows[0].valid, false);

  const emptyRows = normalizeRows('tasks', [], ['title'], CONTEXT);
  assert.deepEqual(emptyRows.rows, []);
  assert.deepEqual(emptyRows.errors, []);
  assert.deepEqual(emptyRows.stats, { total: 0, valid: 0, invalid: 0 });

  const unknownField = normalizeRows('tasks', [['任务', 'x']], ['title', 'notAField'], CONTEXT);
  assert.ok(unknownField.warnings.some(warning => warning.includes('未知字段')));
  assert.equal(unknownField.rows[0].valid, true);

  const duplicated = normalizeRows('tasks', [['第一列', '第二列']], ['title', 'title'], CONTEXT);
  assert.ok(duplicated.warnings.some(warning => warning.includes('重复映射')));
  assert.equal(duplicated.rows[0].values.title, '第一列');
});

test('normalizeRows（manufacturers）：金额千分位/符号、百分比、bool、int 四舍五入与范围钳制、非法枚举/布尔', () => {
  const headers = ['加工商名称', '工艺', '联系人', '电话', '状态', '是否收藏', '评分', '准时率', '交期', '合作次数', '累计金额', '备注'];
  const mapping = suggestColumnMapping('manufacturers', headers);
  assert.deepEqual(mapping, ['name', 'processes', 'contact', 'phone', 'status', 'favorite', 'rating', 'onTimeRate', 'leadTimeDays', 'orderCount', 'totalAmount', 'note']);
  const rows = [
    ['铨洲', 'CNC/车削', '王工', '13800000000', '核心供应商', '是', '4.8', '95%', '5', '12', '¥12,345.67', '靠谱'],
    ['XCNC', '3D打印', '', '', '观察', '否', '5', '120', '2.5', '3', '1,000元', ''],
    ['新厂家', '', '', '', '未知状态', '也许', '9', '-10', '0', '4.6', '2,000', ''],
  ];
  const result = normalizeRows('manufacturers', rows, mapping, CONTEXT);
  assert.equal(result.stats.valid, 2);
  assert.equal(result.stats.invalid, 1);

  const first = result.rows[0];
  assert.equal(first.valid, true);
  assert.equal(first.values.name, '铨洲');
  assert.equal(first.values.status, '核心合作');
  assert.equal(first.values.favorite, true);
  assert.equal(first.values.rating, 4.8);
  assert.equal(first.values.onTimeRate, 95);
  assert.equal(first.values.leadTimeDays, 5);
  assert.equal(first.values.orderCount, 12);
  assert.equal(first.values.totalAmount, 12345.67);
  assert.equal(first.values.contact, '王工');
  assert.equal(first.values.phone, '13800000000');

  const second = result.rows[1];
  assert.equal(second.valid, true);
  assert.equal(second.values.status, '观察中');
  assert.equal(second.values.favorite, false);
  assert.equal(second.values.onTimeRate, 100);
  assert.equal(second.values.leadTimeDays, 3);
  assert.equal(second.values.orderCount, 3);
  assert.equal(second.values.totalAmount, 1000);
  assert.ok(second.issues.some(issue => issue.field === 'onTimeRate' && issue.severity === 'warning'));
  assert.ok(!second.issues.some(issue => issue.severity === 'error'));

  const third = result.rows[2];
  assert.equal(third.valid, false);
  assert.equal(third.values.status, '合作中');
  assert.equal(third.values.favorite, false);
  assert.equal(third.values.rating, 5);
  assert.equal(third.values.onTimeRate, 0);
  assert.equal(third.values.leadTimeDays, 0);
  assert.equal(third.values.orderCount, 5);
  assert.equal(third.values.totalAmount, 2000);
  assert.ok(third.issues.some(issue => issue.field === 'status' && issue.severity === 'error'));
  assert.ok(third.issues.some(issue => issue.field === 'favorite' && issue.severity === 'error'));
  assert.equal(result.errors.filter(error => error.row === 2).length, 2);

  // bool 取值集合
  const boolRows = [['A', '是'], ['B', '否'], ['C', '★'], ['D', '1'], ['E', '0'], ['F', 'no'], ['G', '空'], ['H', '可能']];
  const boolResult = normalizeRows('manufacturers', boolRows, ['name', 'favorite'], CONTEXT);
  assert.deepEqual(
    boolResult.rows.map(row => row.values.favorite),
    [true, false, true, true, false, false, false, false],
  );
  assert.equal(boolResult.rows[7].valid, false);
  assert.equal(boolResult.stats.valid, 7);
});

test('normalizeRows（transactions）：金额去符号、日期多格式、收支枚举、引用与非法值', () => {
  const mapping = ['title', 'amount', 'type', 'budgetId', 'date', 'handlerId', 'vehicleId', 'note'];
  const rows = [
    ['买螺丝', '¥1,234.50', '支出', '机械预算', '2026/12/20', '张三', 'HERO-01', ''],
    ['收到赞助', '1,200元', '收入', 'bud-2', '12/20/2026', 'mem-2', '英雄一号', '备注'],
    ['报销款', 'abc', '其他', '不存在预算', '2026-13-40', '王五', '', ''],
    ['', '100', '支出', '', '', '', '', ''],
  ];
  const result = normalizeRows('transactions', rows, mapping, CONTEXT);
  assert.equal(result.stats.total, 4);
  assert.equal(result.stats.valid, 2);
  assert.equal(result.stats.invalid, 2);

  assert.equal(result.rows[0].valid, true);
  assert.equal(result.rows[0].values.amount, 1234.5);
  assert.equal(result.rows[0].values.type, '支出');
  assert.equal(result.rows[0].values.budgetId, 'bud-1');
  assert.equal(result.rows[0].values.date, '2026-12-20');
  assert.equal(result.rows[0].values.handlerId, 'mem-1');
  assert.equal(result.rows[0].values.vehicleId, 'veh-1');

  assert.equal(result.rows[1].valid, true);
  assert.equal(result.rows[1].values.amount, 1200);
  assert.equal(result.rows[1].values.type, '收入');
  assert.equal(result.rows[1].values.budgetId, 'bud-2');
  assert.equal(result.rows[1].values.date, '2026-12-20');
  assert.equal(result.rows[1].values.handlerId, 'mem-2');
  assert.equal(result.rows[1].values.vehicleId, 'veh-1');
  assert.equal(result.rows[1].values.note, '备注');

  const third = result.rows[2];
  assert.equal(third.valid, false);
  assert.equal(third.values.amount, 0);
  assert.equal(third.values.type, '支出');
  assert.equal(third.values.budgetId, '');
  assert.match(third.values.date, /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(third.values.handlerId, 'mem-3');
  const thirdErrorFields = third.issues.filter(issue => issue.severity === 'error').map(issue => issue.field).sort();
  assert.deepEqual(thirdErrorFields, ['amount', 'budgetId', 'date', 'type']);

  const fourth = result.rows[3];
  assert.equal(fourth.valid, false);
  assert.equal(fourth.values.title, '');
  assert.equal(fourth.values.amount, 100);
  assert.match(fourth.values.date, /^\d{4}-\d{2}-\d{2}$/);
  assert.ok(fourth.issues.some(issue => issue.field === 'title' && issue.severity === 'error'));
  assert.equal(result.errors.filter(error => error.row === 3).length, 1);
  assert.equal(result.errors.filter(error => error.row === 2).length, 4);
});

test('normalizeRows（vehicles）：四维度进度聚合为 values.progress，超界钳制/非法记错', () => {
  const headers = ['车辆名称', '机械', '电控', '算法', '硬件'];
  const mapping = suggestColumnMapping('vehicles', headers);
  assert.deepEqual(mapping, ['name', 'mechanical', 'electrical', 'algorithm', 'hardware']);
  const rows = [
    ['英雄一号', '100', '80', '60.5', '40'],
    ['步兵三号', '150', 'abc', '', '0', '100'],
  ];
  const result = normalizeRows('vehicles', rows, mapping, CONTEXT);
  assert.equal(result.stats.total, 2);
  assert.equal(result.stats.valid, 1);
  assert.equal(result.stats.invalid, 1);

  const first = result.rows[0];
  assert.equal(first.valid, true);
  assert.deepEqual(first.values.progress, { mechanical: 100, electrical: 80, algorithm: 61, hardware: 40 });
  // 顶层四个维度数字也保留（便于 UI 预览列），且与 progress 聚合结果一致
  assert.equal(first.values.mechanical, 100);
  assert.equal(first.values.electrical, 80);
  assert.equal(first.values.algorithm, 61);
  assert.equal(first.values.hardware, 40);
  assert.equal(first.values.name, '英雄一号');
  assert.equal(first.values.type, '步兵');
  assert.equal(first.values.status, '预研中');
  assert.equal(first.values.budget, 0);
  assert.equal(first.values.order, 99);

  // 与 toRecord 串联：record 中只保留 progress 对象，不暴露顶层四个键
  const built = toRecord('vehicles', first.values);
  assert.equal(built.collection, 'vehicles');
  assert.deepEqual(built.record.progress, { mechanical: 100, electrical: 80, algorithm: 61, hardware: 40 });
  assert.ok(!('mechanical' in built.record));
  assert.ok(!('electrical' in built.record));
  assert.ok(!('algorithm' in built.record));
  assert.ok(!('hardware' in built.record));
  assert.equal(built.record.name, '英雄一号');

  const second = result.rows[1];
  assert.equal(second.valid, false);
  assert.deepEqual(second.values.progress, { mechanical: 100, electrical: 0, algorithm: 0, hardware: 0 });
  assert.equal(second.values.mechanical, 100);
  assert.equal(second.values.electrical, 0);
  assert.equal(second.values.algorithm, 0);
  assert.equal(second.values.hardware, 0);
  assert.ok(second.issues.some(issue => issue.field === 'mechanical' && issue.severity === 'warning'));
  assert.ok(second.issues.some(issue => issue.field === 'electrical' && issue.severity === 'error'));
  assert.equal(result.errors.length, 1);
  assert.equal(result.errors[0].field, 'electrical');
  assert.equal(result.errors[0].row, 1);
});

test('normalizeRows（parts）：supplierId 解析、匹配失败回退 supplierName 且仅 warning；machinedParts 同样生效', () => {
  const headers = ['零件名称', '规格', '数量（个）', '单价（元）', '供应商', '链接', '备注'];
  const mapping = suggestColumnMapping('standardParts', headers);
  assert.deepEqual(mapping, ['name', 'spec', 'qty', 'unitPrice', 'supplierId', 'link', 'note']);
  const rows = [
    ['M3 螺丝', 'M3x8', '100', '¥0.5', '铨洲', 'https://example.com/m3', ''],
    ['联轴器', '8mm', '0', '35元', '本地五金店', '', '急'],
    ['自定义件', '', '2', '10', 'XCNC', '', ''],
  ];
  const result = normalizeRows('standardParts', rows, mapping, CONTEXT);
  assert.equal(result.stats.total, 3);
  assert.equal(result.stats.valid, 3);
  assert.equal(result.stats.invalid, 0);

  const first = result.rows[0];
  assert.equal(first.valid, true);
  assert.deepEqual(first.issues, []);
  assert.equal(first.values.name, 'M3 螺丝');
  assert.equal(first.values.spec, 'M3x8');
  assert.equal(first.values.qty, 100);
  assert.equal(first.values.unitPrice, 0.5);
  assert.equal(first.values.supplierId, 'mfr-1');
  assert.equal(first.values.supplierName, '');
  assert.equal(first.values.link, 'https://example.com/m3');
  assert.equal(first.values.note, '');

  const second = result.rows[1];
  assert.equal(second.valid, true);
  assert.equal(second.values.qty, 1);
  assert.equal(second.values.unitPrice, 35);
  assert.equal(second.values.supplierId, '');
  assert.equal(second.values.supplierName, '本地五金店');
  assert.equal(second.values.note, '急');
  assert.ok(second.issues.some(issue => issue.field === 'supplierId' && issue.severity === 'warning'));
  assert.ok(second.issues.some(issue => issue.field === 'qty' && issue.severity === 'warning'));
  assert.ok(result.warnings.some(warning => warning.includes('第 2 行') && warning.includes('本地五金店')));
  assert.ok(result.errors.length === 0);

  const third = result.rows[2];
  assert.equal(third.valid, true);
  assert.equal(third.values.supplierId, 'mfr-2');
  assert.equal(third.values.supplierName, '');

  // machinedParts 与“自定义供应商”列映射
  const machinedMapping = suggestColumnMapping('machinedParts', ['加工件名称', '加工商', '自定义供应商', '数量', '单价']);
  assert.deepEqual(machinedMapping, ['name', 'supplierId', 'supplierName', 'qty', 'unitPrice']);
  const machined = normalizeRows('machinedParts', [['法兰盘', '不存在的加工厂', '某宝加工', '3', '88']], machinedMapping, CONTEXT);
  assert.equal(machined.rows[0].valid, true);
  assert.equal(machined.rows[0].values.supplierId, '');
  // 已有 supplierName 列值时保留该值
  assert.equal(machined.rows[0].values.supplierName, '某宝加工');
  assert.equal(machined.rows[0].values.unitPrice, 88);
  assert.equal(machined.rows[0].values.qty, 3);
});

test('normalizeRows：引用解析按 id / 名称 / 车号 / 大小写 / 包含匹配', () => {
  const mapping = ['title', 'vehicleId', 'ownerId'];
  const rows = [
    ['id 精确', 'veh-2', 'mem-3'],
    ['车号精确', 'ENG-03', '王五'],
    ['名称包含', '英雄一号（主力）', '张三（机械组）'],
    ['大小写', 'hero-01', '李四'],
    ['无匹配', '未知车辆', '未知成员'],
  ];
  const result = normalizeRows('tasks', rows, mapping, CONTEXT);
  assert.equal(result.rows[0].values.vehicleId, 'veh-2');
  assert.equal(result.rows[0].values.ownerId, 'mem-3');
  assert.equal(result.rows[1].values.vehicleId, 'veh-3');
  assert.equal(result.rows[1].values.ownerId, 'mem-3');
  assert.equal(result.rows[2].values.vehicleId, 'veh-1');
  assert.equal(result.rows[2].values.ownerId, 'mem-1');
  assert.equal(result.rows[3].values.vehicleId, 'veh-1');
  assert.equal(result.rows[3].values.ownerId, 'mem-2');
  assert.equal(result.rows[4].values.vehicleId, '');
  assert.equal(result.rows[4].values.ownerId, '');
  assert.equal(result.rows[4].valid, false);
  assert.equal(result.stats.valid, 4);
  assert.equal(result.stats.invalid, 1);
  assert.equal(result.errors.length, 2);
});

// ---------------------------------------------------------------------------
// 12. toRecord
// ---------------------------------------------------------------------------

test('toRecord：普通集合合并 defaults、类型修正、progress clamp、无 id', () => {
  const rec = toRecord('tasks', {
    title: '测试任务', status: '进行中', progress: 120, dueDate: '2026/12/5', ownerId: 'mem-1',
  });
  assert.equal(rec.collection, 'tasks');
  assert.equal('partKind' in rec, false);
  assert.deepEqual(rec.record, {
    vehicleId: '',
    category: '机械',
    ownerId: 'mem-1',
    status: '进行中',
    priority: '中',
    progress: 100,
    dueDate: '2026-12-05',
    description: '',
    title: '测试任务',
  });
  assert.equal('id' in rec.record, false);
  assert.equal(typeof rec.record.progress, 'number');

  const empty = toRecord('tasks', {});
  assert.equal(empty.record.title, '');
  assert.equal(empty.record.category, '机械');
  assert.equal(empty.record.status, '待开始');
  assert.equal(empty.record.priority, '中');
  assert.equal(empty.record.progress, 0);
  assert.equal(empty.record.vehicleId, '');
  assert.equal(empty.record.ownerId, '');
  assert.equal(empty.record.dueDate, '');
  assert.equal(empty.record.description, '');

  const members = toRecord('members', { name: '张三', group: '算法', skills: '视觉' });
  assert.equal(members.collection, 'members');
  assert.equal(members.record.name, '张三');
  assert.equal(members.record.group, '算法');
  assert.equal(members.record.role, '组员');
  assert.equal(members.record.status, '在队');
  assert.equal(members.record.order, 99);
  assert.equal(members.record.studentId, '');
  assert.equal(members.record.contact, '');
  assert.equal(members.record.note, '');
  assert.equal(members.record.skills, '视觉');

  const manufacturer = toRecord('manufacturers', {
    name: 'A', favorite: '是', rating: '4.8', onTimeRate: '95%', leadTimeDays: '5',
  });
  assert.equal(manufacturer.record.favorite, true);
  assert.equal(manufacturer.record.rating, 4.8);
  assert.equal(manufacturer.record.onTimeRate, 95);
  assert.equal(manufacturer.record.leadTimeDays, 5);
  assert.equal(toRecord('manufacturers', { name: 'B', favorite: '否' }).record.favorite, false);
});

test('toRecord：transactions / reimbursements 动态默认日期与金额转换', () => {
  const txn = toRecord('transactions', {
    title: '买螺丝', amount: '¥1,234.5', type: '收入', budgetId: 'bud-1', date: '', handlerId: 'mem-1', vehicleId: '', note: '',
  });
  assert.equal(txn.collection, 'transactions');
  assert.equal(txn.record.amount, 1234.5);
  assert.equal(txn.record.type, '收入');
  assert.equal(txn.record.budgetId, 'bud-1');
  assert.equal(txn.record.handlerId, 'mem-1');
  assert.match(txn.record.date, /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(txn.record.title, '买螺丝');

  const reimb = toRecord('reimbursements', {
    title: '差旅', amount: '500', applicantId: 'mem-1', status: '已批准', submittedAt: '',
  });
  assert.equal(reimb.collection, 'reimbursements');
  assert.equal(reimb.record.amount, 500);
  assert.equal(reimb.record.status, '已批准');
  assert.equal(reimb.record.invoiceCount, 1);
  assert.equal(reimb.record.budgetId, '');
  assert.equal(reimb.record.note, '');
  assert.match(reimb.record.submittedAt, /^\d{4}-\d{2}-\d{2}$/);
});

test('toRecord：vehicles 进度聚合，兼容 values.progress 与顶层四维度', () => {
  const rec = toRecord('vehicles', {
    name: '英雄一号',
    code: 'HERO-01',
    type: '英雄',
    status: '联调中',
    budget: '¥12,000',
    order: '3',
    progress: { mechanical: 120, electrical: 80, algorithm: '60', hardware: -5 },
  });
  assert.equal(rec.collection, 'vehicles');
  assert.deepEqual(rec.record.progress, { mechanical: 100, electrical: 80, algorithm: 60, hardware: 0 });
  assert.equal(rec.record.name, '英雄一号');
  assert.equal(rec.record.code, 'HERO-01');
  assert.equal(rec.record.type, '英雄');
  assert.equal(rec.record.status, '联调中');
  assert.equal(rec.record.budget, 12000);
  assert.equal(rec.record.order, 3);
  assert.equal(rec.record.ownerId, '');
  assert.equal(rec.record.dueDate, '');
  assert.equal(rec.record.description, '');
  assert.ok(!('mechanical' in rec.record));
  assert.ok(!('electrical' in rec.record));
  assert.ok(!('algorithm' in rec.record));
  assert.ok(!('hardware' in rec.record));
  assert.ok(!('id' in rec.record));

  const fromTopLevel = toRecord('vehicles', {
    name: '步兵', mechanical: 10, electrical: 20, algorithm: 30, hardware: 40,
  });
  assert.deepEqual(fromTopLevel.record.progress, { mechanical: 10, electrical: 20, algorithm: 30, hardware: 40 });

  const defaults = toRecord('vehicles', { name: '新车辆' });
  assert.deepEqual(defaults.record.progress, { mechanical: 0, electrical: 0, algorithm: 0, hardware: 0 });
  assert.equal(defaults.record.type, '步兵');
  assert.equal(defaults.record.status, '预研中');
  assert.equal(defaults.record.order, 99);
  assert.equal(defaults.record.budget, 0);
});

test('toRecord：vehicleParts 返回 collection=vehicleParts + partKind + 固定结构 record', () => {
  const rec = toRecord('standardParts', {
    name: 'M3 螺丝',
    spec: 'M3x8',
    qty: '100',
    unitPrice: '¥0.5',
    supplierId: '',
    supplierName: '本地五金店',
    link: 'https://example.com',
    note: '',
  });
  assert.deepEqual(rec, {
    collection: 'vehicleParts',
    partKind: 'standard',
    record: {
      name: 'M3 螺丝',
      spec: 'M3x8',
      qty: 100,
      unitPrice: 0.5,
      supplierId: '',
      supplierName: '本地五金店',
      link: 'https://example.com',
      note: '',
    },
  });
  assert.equal('id' in rec.record, false);
  assert.deepEqual(Object.keys(rec.record).sort(), ['link', 'name', 'note', 'qty', 'spec', 'supplierId', 'supplierName', 'unitPrice']);

  const machined = toRecord('machinedParts', { name: '联轴器', qty: 0, unitPrice: '-3', supplierId: 'mfr-1' });
  assert.equal(machined.collection, 'vehicleParts');
  assert.equal(machined.partKind, 'machined');
  assert.deepEqual(machined.record, {
    name: '联轴器',
    spec: '',
    qty: 1,
    unitPrice: 0,
    supplierId: 'mfr-1',
    supplierName: '',
    link: '',
    note: '',
  });

  // 与 normalizeRows 串联
  const normalized = normalizeRows(
    'standardParts',
    [['垫片', 'M4', '20', '1.5', '铨洲', '', '']],
    ['name', 'spec', 'qty', 'unitPrice', 'supplierId', 'link', 'note'],
    CONTEXT,
  );
  const built = toRecord('standardParts', normalized.rows[0].values);
  assert.equal(built.collection, 'vehicleParts');
  assert.equal(built.partKind, 'standard');
  assert.equal(built.record.name, '垫片');
  assert.equal(built.record.qty, 20);
  assert.equal(built.record.unitPrice, 1.5);
  assert.equal(built.record.supplierId, 'mfr-1');
  assert.equal(built.record.supplierName, '');
});
