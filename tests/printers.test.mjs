import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import {
  CSV_HEADERS,
  PrinterService,
  buildIssues,
  formatHmsCode,
  inferPrinterModel,
  mapGcodeState,
  offlinePrinterRecord,
  parseBambuCsv,
  parseBambuReport,
  parseCsvRows,
  parseTaskMeta,
  parseTaskOwner,
  printJobId,
  printerIdFor,
  stateLabelFor,
} from '../src/printers.mjs';
import { Store } from '../src/db.mjs';
import { computeSummary } from '../src/domain.mjs';
import { sha1Hex } from '../src/util.mjs';
import { cleanDir, makeTempDir, memoryLogger, quietLogger } from './helpers.mjs';

const FAKE_ACCESS_CODE = 'FAKE-ACCESS-CODE-0001';
const FAKE_APP_SECRET = 'FAKE-APP-SECRET-0002';

const SAMPLE_CSV = [
  '机器名称,任务名称,开始时间,完成时间,结果',
  'X1C-一号机,B25050807王子昕-1h57m-58g,2026-10-19 12:27,2026-10-19 13:13,完成',
  'X1C-二号机,"12min42s 小船, 3D Benchy",2026-10-19 14:13,2026-10-19 14:14,失败',
  'X1C-一号机,P25000709刘阳-1h3m-20.35g,2026-10-20 21:21,2026-10-20 22:51,完成',
  'X1C-一号机,"B25031320徐晓睿-外壳 (1).stl ""加急""",2026-10-28 21:11,,打印中',
  'P1S zqc,定位块,2026-10-25 22:14,2026-10-25 22:52,完成',
  '',
].join('\r\n');

function makeDataDir(prefix = 'rmm-print-') {
  const dir = makeTempDir(prefix);
  const dataDir = path.join(dir, 'bambu');
  mkdirSync(dataDir, { recursive: true });
  return { dir, dataDir };
}

function makeStore(dir, extra = {}) {
  return new Store({
    dbPath: path.join(dir, 'test.sqlite'),
    backupDir: path.join(dir, 'backups'),
    logger: quietLogger,
    seed: false,
    ...extra,
  });
}

class FakeMqttClient {
  constructor(options) {
    this.options = options;
    this.started = false;
    this.stopped = false;
    this.subscribed = [];
  }
  start() {
    this.started = true;
  }
  stop() {
    this.stopped = true;
  }
  subscribe(topics) {
    this.subscribed.push(topics);
    return true;
  }
  emitConnect() {
    this.options.onConnect?.({ name: this.options.name });
  }
  emitMessage(payload) {
    this.options.onMessage?.({ name: this.options.name, payload: Buffer.from(JSON.stringify(payload), 'utf8') });
  }
  emitDisconnect() {
    this.options.onDisconnect?.({ name: this.options.name, wasConnected: true, error: 'ECONNRESET' });
  }
}

function fakeMqttFactory(clients) {
  return (options) => {
    const client = new FakeMqttClient(options);
    clients.push(client);
    return client;
  };
}

// ---------------------------------------------------------------------------
// CSV 解析
// ---------------------------------------------------------------------------

test('parseCsvRows：UTF-8 BOM、CRLF、引号、字段内逗号/换行/转义引号', () => {
  const text = '\uFEFF机器名称,任务名称,开始时间,完成时间,结果\r\nA,"任务,带逗号","2026-10-19 12:27","2026-10-19 13:13",完成\r\nB,"多行\n任务",,,打印中\r\nC,"带""引号""任务",2026-10-19 14:13,2026-10-19 15:00,失败\r\n\r\n';
  const rows = parseCsvRows(text);
  assert.equal(rows.length, 4);
  assert.deepEqual(rows[0], CSV_HEADERS);
  assert.equal(rows[1][1], '任务,带逗号');
  assert.equal(rows[2][1], '多行\n任务');
  assert.equal(rows[3][1], '带"引号"任务');
  assert.equal(rows[3][4], '失败');
  // 无 BOM + LF 也能解析
  assert.deepEqual(parseCsvRows('a,b\n1,2\n'), [['a', 'b'], ['1', '2']]);
  assert.deepEqual(parseCsvRows(''), []);
  assert.deepEqual(parseCsvRows('\uFEFF'), []);
  // 未闭合引号：宽容处理，不抛异常
  const lenient = parseCsvRows('a,b\n"x,y');
  assert.equal(lenient.length, 2);
  assert.equal(lenient[1][0], 'x,y');
});

test('parseTaskOwner：学号+姓名前缀，非匹配返回 null', () => {
  assert.deepEqual(parseTaskOwner('B25050807王子昕-1h57m-58g'), { studentId: 'B25050807', ownerName: '王子昕' });
  assert.deepEqual(parseTaskOwner('P25000709刘阳-1h3m-20.35g'), { studentId: 'P25000709', ownerName: '刘阳' });
  assert.deepEqual(parseTaskOwner('B22090422杨杰-38m-16g-零件'), { studentId: 'B22090422', ownerName: '杨杰' });
  assert.deepEqual(parseTaskOwner('  B25020011杨烨  '), { studentId: 'B25020011', ownerName: '杨烨' });
  assert.deepEqual(parseTaskOwner('B25050807王子昕'), { studentId: 'B25050807', ownerName: '王子昕' });
  assert.deepEqual(parseTaskOwner('B25050807一二三四五六七八九-1h'), { studentId: null, ownerName: null }, '姓名超过 8 个汉字不应匹配');
  for (const name of ['', null, undefined, '小船 3D Benchy', 'POT-ME-瞿榑言', '混合-周诗宇', '12min42s 小船', 'B2505080王子昕', 'B25050807']) {
    assert.deepEqual(parseTaskOwner(name), { studentId: null, ownerName: null }, String(name));
  }
});

test('parseTaskMeta：1h57m / 12min42s / 38m / 58g / 20.35g 与误匹配防护', () => {
  assert.deepEqual(parseTaskMeta('B25050807王子昕-1h57m-58g'), { estimatedMinutes: 117, materialGrams: 58 });
  assert.deepEqual(parseTaskMeta('12min42s 小船 3D Benchy'), { estimatedMinutes: 13, materialGrams: null });
  assert.deepEqual(parseTaskMeta('B22090422杨杰-38m-16g-Pitch2线材承接板玻纤.STEP'), { estimatedMinutes: 38, materialGrams: 16 });
  assert.deepEqual(parseTaskMeta('B22090422杨杰-4h57m-134g-小马_打印文件_plate_1'), { estimatedMinutes: 297, materialGrams: 134 });
  assert.deepEqual(parseTaskMeta('B22090422杨杰-7h26m-163g-小马_打印文件_plate_1'), { estimatedMinutes: 446, materialGrams: 163 });
  assert.deepEqual(parseTaskMeta('P25000709刘阳-1h3m-20.35g'), { estimatedMinutes: 63, materialGrams: 20.35 });
  assert.deepEqual(parseTaskMeta('B22090422杨杰-58m-28g-半下供弹拨盘-波轮固定.STEP'), { estimatedMinutes: 58, materialGrams: 28 });
  // 陷阱：9mm 不是 9 分钟；3D / Pitch2 / 编号中的数字都不应被解析
  assert.deepEqual(parseTaskMeta('9mm'), { estimatedMinutes: null, materialGrams: null });
  assert.deepEqual(parseTaskMeta('保护罩 (1)'), { estimatedMinutes: null, materialGrams: null });
  assert.deepEqual(parseTaskMeta('B25050807王子昕-外壳'), { estimatedMinutes: null, materialGrams: null });
  assert.deepEqual(parseTaskMeta('Pitch2线材 3D打印'), { estimatedMinutes: null, materialGrams: null });
  assert.deepEqual(parseTaskMeta('42s 快速件'), { estimatedMinutes: 1, materialGrams: null });
  assert.deepEqual(parseTaskMeta('2h'), { estimatedMinutes: 120, materialGrams: null });
  assert.deepEqual(parseTaskMeta(''), { estimatedMinutes: null, materialGrams: null });
  assert.deepEqual(parseTaskMeta(null), { estimatedMinutes: null, materialGrams: null });
});

test('parseBambuCsv：字段完整、id 稳定（sha1 公式）、耗时/耗材/归属正确、结果沿用原文', () => {
  const jobs1 = parseBambuCsv(SAMPLE_CSV);
  const jobs2 = parseBambuCsv(SAMPLE_CSV);
  assert.equal(jobs1.length, 5);
  assert.deepEqual(jobs1.map((j) => j.id), jobs2.map((j) => j.id), 'job id 必须稳定');

  const j1 = jobs1[0];
  assert.equal(j1.printerName, 'X1C-一号机');
  assert.equal(j1.taskName, 'B25050807王子昕-1h57m-58g');
  assert.equal(j1.studentId, 'B25050807');
  assert.equal(j1.ownerName, '王子昕');
  assert.equal(j1.startedAt, '2026-10-19 12:27');
  assert.equal(j1.completedAt, '2026-10-19 13:13');
  assert.equal(j1.result, '完成');
  assert.equal(j1.estimatedMinutes, 117);
  assert.equal(j1.materialGrams, 58);
  assert.equal(j1.durationMinutes, 46);
  assert.equal(j1.source, 'bambu-auto-notify');
  assert.equal(j1.id, 'job-' + sha1Hex('X1C-一号机|B25050807王子昕-1h57m-58g|2026-10-19 12:27|2026-10-19 13:13|完成'));
  assert.equal(j1.id, printJobId('X1C-一号机', 'B25050807王子昕-1h57m-58g', '2026-10-19 12:27', '2026-10-19 13:13', '完成'));

  const j2 = jobs1[1];
  assert.equal(j2.taskName, '12min42s 小船, 3D Benchy');
  assert.equal(j2.result, '失败');
  assert.equal(j2.estimatedMinutes, 13);
  assert.equal(j2.materialGrams, null);
  assert.equal(j2.durationMinutes, 1);
  assert.equal(j2.studentId, null);
  assert.equal(j2.ownerName, null);

  // 打印中：无完成时间 → completedAt 为空串、durationMinutes 为 null
  const j4 = jobs1[3];
  assert.equal(j4.result, '打印中');
  assert.equal(j4.completedAt, '');
  assert.equal(j4.durationMinutes, null);
  assert.equal(j4.taskName, 'B25031320徐晓睿-外壳 (1).stl "加急"');
  assert.equal(j4.studentId, 'B25031320');
  assert.equal(j4.ownerName, '徐晓睿');

  assert.equal(jobs1[4].printerName, 'P1S zqc');
  assert.equal(jobs1[4].durationMinutes, 38);

  // source 可覆盖（手动上传）
  const uploaded = parseBambuCsv(SAMPLE_CSV, { source: 'csv-upload' });
  assert.equal(uploaded.every((j) => j.source === 'csv-upload'), true);
  // 仅表头 → 空数组
  assert.deepEqual(parseBambuCsv('机器名称,任务名称,开始时间,完成时间,结果\n'), []);
  // 列顺序可变
  const reordered = '结果,机器名称,开始时间,任务名称,完成时间\n完成,X1C-一号机,2026-10-19 12:27,测试件,2026-10-19 12:30\n';
  const rj = parseBambuCsv(reordered);
  assert.equal(rj.length, 1);
  assert.equal(rj[0].printerName, 'X1C-一号机');
  assert.equal(rj[0].durationMinutes, 3);
  // 缺少机器名的坏行跳过
  const badRow = '机器名称,任务名称,开始时间,完成时间,结果\n,坏行,2026-10-19 12:27,,失败\nX1C-一号机,好行,2026-10-19 12:27,2026-10-19 12:30,完成\n';
  assert.deepEqual(parseBambuCsv(badRow).map((j) => j.taskName), ['好行']);
  // 重复行按 id 去重
  const dup = '机器名称,任务名称,开始时间,完成时间,结果\nX1C-一号机,同任务,2026-10-19 12:27,2026-10-19 12:30,完成\nX1C-一号机,同任务,2026-10-19 12:27,2026-10-19 12:30,完成\n';
  assert.equal(parseBambuCsv(dup).length, 1);
  // 空文本 / 表头错误：抛错（避免整表导入误删）
  assert.throws(() => parseBambuCsv(''), /CSV 内容为空/);
  assert.throws(() => parseBambuCsv('a,b,c\n1,2,3\n'), /CSV 表头不符合预期/);
  assert.throws(() => parseBambuCsv('机器名称,任务名称\nX,任务\n'), /CSV 表头不符合预期/);
});

// ---------------------------------------------------------------------------
// 报告解析与状态映射
// ---------------------------------------------------------------------------

test('mapGcodeState / stateLabelFor / formatHmsCode / 型号推断 / 打印机 id', () => {
  const map = { RUNNING: 'printing', PAUSE: 'paused', IDLE: 'idle', FINISH: 'finished', FAILED: 'failed', PREPARE: 'preparing' };
  for (const [raw, state] of Object.entries(map)) {
    assert.equal(mapGcodeState(raw), state);
    assert.equal(mapGcodeState(raw.toLowerCase()), state);
    assert.equal(stateLabelFor(state), { printing: '打印中', paused: '已暂停', idle: '空闲', finished: '已完成', failed: '故障', preparing: '准备中' }[state]);
  }
  assert.equal(mapGcodeState('SLICING'), 'unknown');
  assert.equal(mapGcodeState(undefined), 'unknown');
  assert.equal(mapGcodeState(''), 'unknown');
  assert.equal(stateLabelFor('offline'), '离线');
  assert.equal(stateLabelFor('unknown'), '未知');
  assert.equal(stateLabelFor('weird'), '未知');

  assert.equal(formatHmsCode('0x0300010000010001'), 'HMS_0300_0100_0001_0001');
  assert.equal(formatHmsCode(123456789), 'HMS_0000_0000_075B_CD15');
  assert.equal(formatHmsCode('123456789'), 'HMS_0000_0000_075B_CD15');
  assert.equal(formatHmsCode(''), '');

  assert.equal(printerIdFor('X1C-一号机'), 'prt-' + sha1Hex('X1C-一号机').slice(0, 12));
  assert.equal(printerIdFor('X1C-一号机'), printerIdFor(' X1C-一号机 '));
  assert.match(printerIdFor('P1S zqc'), /^prt-[0-9a-f]{12}$/);
  assert.equal(inferPrinterModel('X1C-一号机'), 'X1C');
  assert.equal(inferPrinterModel('X1C-二号机'), 'X1C');
  assert.equal(inferPrinterModel('P1S zqc'), 'P1S');
  assert.equal(inferPrinterModel('A1 mini 测试机'), 'A1MINI');
  assert.equal(inferPrinterModel('自定义机器'), '');
});

test('parseBambuReport：状态映射、字段回退与合并、错误/告警解析', () => {
  const prev = offlinePrinterRecord('X1C-一号机', { serial: '00M09A123456789', source: 'bambu-mqtt' });
  assert.equal(prev.state, 'offline');
  assert.equal(prev.stateLabel, '未连接');
  assert.equal(prev.serialPrefix, '00M');
  assert.equal(prev.model, 'X1C');

  // 首次上报 RUNNING
  const r1 = parseBambuReport(prev, {
    print: { gcode_state: 'RUNNING', mc_percent: 42, mc_remaining_time: 63, subtask_name: 'B25050807王子昕-1h57m-58g', print_error: 0, hms: [] },
  }, '2026-12-20T06:00:00.000Z');
  assert.equal(r1.connected, true);
  assert.equal(r1.state, 'printing');
  assert.equal(r1.stateLabel, '打印中');
  assert.equal(r1.percentage, 42);
  assert.equal(r1.remainingMinutes, 63);
  assert.equal(r1.taskName, 'B25050807王子昕-1h57m-58g');
  assert.deepEqual(r1.issues, []);
  assert.equal(r1.lastSeen, '2026-12-20T06:00:00.000Z');
  assert.equal(r1.source, 'bambu-mqtt');
  assert.equal(r1.id, prev.id);
  assert.equal(r1.name, 'X1C-一号机');
  assert.equal(r1.serialPrefix, '00M');

  // 全部状态映射
  for (const [raw, state, label] of [
    ['PAUSE', 'paused', '已暂停'],
    ['IDLE', 'idle', '空闲'],
    ['FINISH', 'finished', '已完成'],
    ['FAILED', 'failed', '故障'],
    ['PREPARE', 'preparing', '准备中'],
    ['SOMETHING', 'unknown', '未知'],
  ]) {
    const r = parseBambuReport(prev, { print: { gcode_state: raw, mc_percent: 10 } }, '2026-12-20T06:01:00.000Z');
    assert.equal(r.state, state, raw);
    assert.equal(r.stateLabel, label, raw);
  }

  // 字段回退：percent / gcode_file；缺失字段沿用上次
  const r2 = parseBambuReport(r1, { print: { gcode_state: 'PAUSE', percent: 55, print_error: 123, hms: [{ attr: 1, code: '0x0300010000010001' }] } }, '2026-12-20T06:01:00.000Z');
  assert.equal(r2.state, 'paused');
  assert.equal(r2.percentage, 55);
  assert.equal(r2.remainingMinutes, 63, '未提供时沿用上次');
  assert.equal(r2.taskName, 'B25050807王子昕-1h57m-58g', '未提供时沿用上次');
  assert.deepEqual(r2.issues, [
    { code: 'PRINT_ERROR_123', message: '打印错误码 123', source: 'print_error' },
    { code: 'HMS_0300_0100_0001_0001', message: '设备告警 HMS_0300_0100_0001_0001', source: 'hms' },
  ]);
  assert.equal(r2.lastSeen, '2026-12-20T06:01:00.000Z');

  // gcode_file 回退 + 清除告警（显式 print_error:0, hms:[]）
  const r3 = parseBambuReport(r2, { print: { gcode_state: 'RUNNING', gcode_file: '模型.gcode.3mf', mc_percent: 0, mc_remaining_time: 0, print_error: 0, hms: [] } }, new Date('2026-12-20T06:02:00.000Z'));
  assert.equal(r3.taskName, '模型.gcode.3mf');
  assert.equal(r3.percentage, 0, '0% 是有效值，不应回退');
  assert.equal(r3.remainingMinutes, 0, '0 分钟是有效值');
  assert.deepEqual(r3.issues, []);
  assert.equal(r3.lastSeen, '2026-12-20T06:02:00.000Z');

  // 仅状态更新（无 print_error/hms）：保留上次告警
  const r4 = parseBambuReport(r2, { print: { gcode_state: 'FAILED' } }, '2026-12-20T06:03:00.000Z');
  assert.equal(r4.state, 'failed');
  assert.equal(r4.issues.length, 2);
  assert.equal(r4.percentage, 55);

  // 无状态字段的增量上报：保留上次状态 / 任务 / 进度，只刷新 lastSeen
  const r5 = parseBambuReport(r4, { print: { mc_percent: 70 } }, '2026-12-20T06:04:00.000Z');
  assert.equal(r5.state, 'failed');
  assert.equal(r5.taskName, 'B25050807王子昕-1h57m-58g');
  assert.equal(r5.percentage, 70);

  // 首次上报且缺少字段（prev=null）
  const fresh = parseBambuReport(null, { print: { gcode_state: 'IDLE' } }, '2026-12-20T06:05:00.000Z');
  assert.equal(fresh.state, 'idle');
  assert.equal(fresh.taskName, '');
  assert.equal(fresh.percentage, null);
  assert.equal(fresh.remainingMinutes, null);
  assert.deepEqual(fresh.issues, []);
  assert.equal(fresh.connected, true);

  // JSON 字符串 payload
  const fromString = parseBambuReport(prev, JSON.stringify({ print: { gcode_state: 'RUNNING', mc_percent: 5 } }), '2026-12-20T06:06:00.000Z');
  assert.equal(fromString.state, 'printing');
  assert.equal(fromString.percentage, 5);

  // 非打印机状态消息 → null；非法 JSON → null
  assert.equal(parseBambuReport(prev, { command: 'ping' }, '2026-12-20T06:00:00.000Z'), null);
  assert.equal(parseBambuReport(prev, '{bad json', '2026-12-20T06:00:00.000Z'), null);
  assert.equal(parseBambuReport(prev, null, '2026-12-20T06:00:00.000Z'), null);
  assert.equal(parseBambuReport(prev, [], '2026-12-20T06:00:00.000Z'), null);
  // 顶层 gcode_state 的容错
  assert.equal(parseBambuReport(null, { gcode_state: 'IDLE' }, '2026-12-20T06:00:00.000Z').state, 'idle');
});

test('buildIssues：print_error / hms 去重与非法值忽略', () => {
  assert.deepEqual(buildIssues(0, []), []);
  assert.deepEqual(buildIssues('0', null), []);
  assert.deepEqual(buildIssues(undefined, undefined), []);
  assert.deepEqual(buildIssues(7, null), [{ code: 'PRINT_ERROR_7', message: '打印错误码 7', source: 'print_error' }]);
  const issues = buildIssues(0, [
    { attr: 1, code: 12345 },
    { attr: 2, code: '12345' },
    { attr: 3, code: 0 },
    null,
    'x',
  ]);
  assert.equal(issues.length, 2, '相同 code 去重，0/null 忽略');
  assert.equal(issues[0].source, 'hms');
  assert.equal(issues[0].code, formatHmsCode(12345));
});

test('offlinePrinterRecord：首次未连接 / 断线后离线并保留任务进度', () => {
  const initial = offlinePrinterRecord('X1C-三号机', { source: 'bambu-csv' });
  assert.equal(initial.connected, false);
  assert.equal(initial.state, 'offline');
  assert.equal(initial.stateLabel, '未连接');
  assert.equal(initial.source, 'bambu-csv');
  assert.equal(initial.lastSeen, null);

  const live = {
    ...initial,
    connected: true,
    state: 'printing',
    stateLabel: '打印中',
    taskName: '任务 A',
    percentage: 42,
    remainingMinutes: 63,
    issues: [{ code: 'X', message: 'm', source: 'hms' }],
    lastSeen: '2026-12-20T06:00:00.000Z',
  };
  const offline = offlinePrinterRecord('X1C-三号机', { prev: live });
  assert.equal(offline.connected, false);
  assert.equal(offline.state, 'offline');
  assert.equal(offline.stateLabel, '离线');
  assert.equal(offline.taskName, '任务 A');
  assert.equal(offline.percentage, 42);
  assert.equal(offline.remainingMinutes, 63);
  assert.equal(offline.issues.length, 1);
  assert.equal(offline.lastSeen, '2026-12-20T06:00:00.000Z');
  assert.equal(offline.id, live.id);
});

// ---------------------------------------------------------------------------
// PrinterService
// ---------------------------------------------------------------------------

test('PrinterService：CSV 自动导入、离线设备生成、computeSummary 打印统计', () => {
  const { dir, dataDir } = makeDataDir('rmm-svc1-');
  writeFileSync(path.join(dataDir, 'print_log.csv'), SAMPLE_CSV, 'utf8');
  const store = makeStore(dir);
  const logger = memoryLogger();
  const settings = { bambuDataDir: dataDir, bambuAutoImport: true, bambuMqttEnabled: false };
  const service = new PrinterService({ store, getSettings: () => settings, logger, csvPollMs: 60000 });
  try {
    service.start();
    const snap = store.getCollections();
    assert.equal(snap.printJobs.length, 5);
    assert.equal(snap.printers.length, 3);
    assert.deepEqual(snap.printers.map((p) => p.name).sort(), ['P1S zqc', 'X1C-一号机', 'X1C-二号机'].sort());
    assert.ok(snap.printers.every((p) => p.connected === false && p.state === 'offline' && p.stateLabel === '未连接'));
    assert.equal(snap.printers.find((p) => p.name === 'X1C-一号机').model, 'X1C');
    assert.equal(snap.printers.find((p) => p.name === 'X1C-一号机').source, 'bambu-csv');
    // 任务以 dirty=1 写入，等待同步
    assert.equal(store.countDirty(), 5 + 3);
    const jobs = snap.printJobs;
    assert.ok(jobs.every((j) => j.source === 'bambu-auto-notify'));
    assert.equal(store.getRow('printJobs', jobs[0].id).dirty, true);

    const status = service.status();
    assert.equal(status.csvExists, true);
    assert.equal(status.configExists, false);
    assert.equal(status.mqttEnabled, false);
    assert.match(status.csvImportedAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    assert.equal(status.lastError, null);
    assert.equal(JSON.stringify(status).includes('access_code'), false);

    const summary = computeSummary(snap);
    assert.equal(summary.printJobs.total, 5);
    assert.equal(summary.printJobs.done, 3);
    assert.equal(summary.printJobs.failed, 1);
    assert.equal(summary.printJobs.printing, 1);
    assert.equal(summary.printJobs.ended, 0);
    assert.equal(summary.printJobs.successRate, 75); // round(3/4*100)
    assert.equal(summary.printJobs.totalMinutes, 46 + 1 + 90 + 0 + 38);
    assert.equal(summary.printJobs.totalGrams, 58 + 20.35);
    assert.equal(summary.printers.total, 3);
    assert.equal(summary.printers.online, 0);
    assert.equal(summary.printers.printing, 0);
    assert.ok(logger.lines.some((l) => l.includes('已导入 print_log.csv')));
    assert.equal(logger.lines.join('\n').includes(FAKE_ACCESS_CODE), false);
  } finally {
    service.stop();
    store.close();
    cleanDir(dir);
  }
});

test('PrinterService：整表以 CSV 为准（软删除旧 auto 任务，不删其他来源）；手动导入只合并', () => {
  const { dir, dataDir } = makeDataDir('rmm-svc2-');
  const csvPath = path.join(dataDir, 'print_log.csv');
  writeFileSync(csvPath, SAMPLE_CSV, 'utf8');
  const store = makeStore(dir);
  const settings = { bambuDataDir: dataDir, bambuAutoImport: true, bambuMqttEnabled: false };
  const service = new PrinterService({ store, getSettings: () => settings, logger: quietLogger });
  try {
    service.start();
    const initial = store.getCollections().printJobs;
    assert.equal(initial.length, 5);
    const removedTarget = initial.find((j) => j.printerName === 'P1S zqc');
    const keptTarget = initial.find((j) => j.taskName === 'B25050807王子昕-1h57m-58g');
    const manualJob = {
      id: 'job-manual',
      printerName: '外部机器',
      taskName: '手动上传任务',
      studentId: null,
      ownerName: null,
      startedAt: '2026-12-19 10:00',
      completedAt: '2026-12-19 11:00',
      result: '完成',
      estimatedMinutes: null,
      materialGrams: null,
      durationMinutes: 60,
      source: 'csv-upload',
    };
    store.putLocalRecord('printJobs', manualJob.id, manualJob);

    // 手动导入（source 默认 csv-upload）：仅合并，不删除旧任务
    const uploadCsv = '机器名称,任务名称,开始时间,完成时间,结果\nX1C-一号机,手动新增件,2026-12-20 09:00,2026-12-20 09:30,完成\n';
    let stats = service.importCsvText(uploadCsv);
    assert.equal(stats.imported, 1);
    assert.equal(stats.inserted, 1);
    assert.equal(stats.removed, 0);
    let snap = store.getCollections();
    assert.equal(snap.printJobs.length, 7, '5 原有 + 手动上传 + 手动新增');
    assert.equal(snap.printJobs.filter((j) => j.source === 'bambu-auto-notify').length, 5);
    assert.equal(snap.printJobs.filter((j) => j.source === 'csv-upload').length, 2);

    // 修改 CSV：移除 P1S 行，更新一条，新增一条
    const nextCsv = [
      '机器名称,任务名称,开始时间,完成时间,结果',
      'X1C-一号机,B25050807王子昕-1h57m-58g,2026-10-19 12:27,2026-10-19 13:13,完成',
      'X1C-二号机,"12min42s 小船, 3D Benchy",2026-10-19 14:13,2026-10-19 15:00,完成',
      'P1S zqc,新增任务,2026-12-20 08:00,2026-12-20 08:30,完成',
      '',
    ].join('\n');
    writeFileSync(csvPath, nextCsv, 'utf8');
    const refreshed = service.refresh();
    assert.equal(refreshed.ok, true);
    snap = store.getCollections();
    // 旧 P1S 任务、旧手动新增件（auto 来源且已不在 CSV）被软删除；原始 5 条中仅保留 CSV 中仍存在的 2 条 + 新增 1 条
    assert.equal(snap.printJobs.filter((j) => j.source === 'bambu-auto-notify').length, 3);
    assert.equal(snap.printJobs.filter((j) => j.source === 'csv-upload').length, 2, '其他来源任务不得被删除');
    assert.equal(snap.printJobs.some((j) => j.id === removedTarget.id), false);
    assert.ok(snap.printJobs.some((j) => j.id === keptTarget.id));
    assert.ok(snap.printJobs.some((j) => j.id === manualJob.id));
    // 被软删除的任务仍是 tombstone（dirty=1）
    const tomb = store.getRow('printJobs', removedTarget.id);
    assert.equal(tomb.deleted, true);
    assert.equal(tomb.dirty, true);
    // 原失败记录 id 不同 → 软删除并用新 id 新增完成记录；14:13→15:00 = 47 分钟
    const updated = snap.printJobs.find((j) => j.taskName === '12min42s 小船, 3D Benchy');
    assert.equal(updated.result, '完成');
    assert.equal(updated.durationMinutes, 47);
    assert.equal(updated.source, 'bambu-auto-notify');

    // 重新导入同一 CSV 不产生无谓写入（dirty 不增长）
    const dirtyBefore = store.countDirty();
    const stats2 = service.importCsvText(nextCsv, { source: 'bambu-auto-notify', deleteMissing: true });
    assert.equal(stats2.inserted, 0);
    assert.equal(stats2.updated, 0);
    assert.equal(stats2.removed, 0);
    assert.equal(store.countDirty(), dirtyBefore);
  } finally {
    service.stop();
    store.close();
    cleanDir(dir);
  }
});

test('PrinterService：错误 CSV 不崩溃、不误删已有任务；修复后恢复并清空 lastError', () => {
  const { dir, dataDir } = makeDataDir('rmm-svc3-');
  const csvPath = path.join(dataDir, 'print_log.csv');
  writeFileSync(csvPath, SAMPLE_CSV, 'utf8');
  const store = makeStore(dir);
  const logger = memoryLogger();
  const settings = { bambuDataDir: dataDir, bambuAutoImport: true, bambuMqttEnabled: false };
  const service = new PrinterService({ store, getSettings: () => settings, logger });
  try {
    service.start();
    assert.equal(store.getCollections().printJobs.length, 5);
    writeFileSync(csvPath, '错误表头,x\n1,2\n', 'utf8');
    const res = service.refresh();
    assert.equal(res.ok, true);
    assert.ok(res.status.lastError.includes('导入 print_log.csv 失败'));
    assert.equal(store.getCollections().printJobs.length, 5, '坏 CSV 不应删除既有任务');
    assert.ok(logger.lines.some((l) => l.includes('[WARN]')));

    writeFileSync(csvPath, SAMPLE_CSV, 'utf8');
    const res2 = service.refresh();
    assert.equal(res2.status.lastError, null);
    assert.equal(store.getCollections().printJobs.length, 5);
  } finally {
    service.stop();
    store.close();
    cleanDir(dir);
  }
});

test('PrinterService：MQTT 配置读取、合成密钥不泄露、状态映射、去抖写库、断线保留进度', async () => {
  const { dir, dataDir } = makeDataDir('rmm-svc4-');
  // 合成 config.json：包含 app_secret 与 access_code，测试绝不使用真实密钥
  writeFileSync(
    path.join(dataDir, 'config.json'),
    JSON.stringify({
      app_id: 'fake-app-id',
      app_secret: FAKE_APP_SECRET,
      printers: [
        { name: 'X1C-一号机', ip: '192.0.2.10', access_code: FAKE_ACCESS_CODE, serial: '00M09A123456789' },
        { name: 'X1C-二号机', ip: '192.0.2.11', access_code: 'FAKE-ACCESS-CODE-0002', serial: '01S09A987654321' },
        { name: '不完整条目', ip: '', access_code: '', serial: '' },
      ],
    }),
    'utf8',
  );
  const store = makeStore(dir);
  const logger = memoryLogger();
  const settings = { bambuDataDir: dataDir, bambuAutoImport: true, bambuMqttEnabled: true };
  const clients = [];
  let clock = Date.now();
  const fakeNow = () => new Date(clock);
  let p1Now;
  const service = new PrinterService({
    store,
    getSettings: () => settings,
    logger,
    now: fakeNow,
    writeDebounceMs: 40,
    createMqttClient: fakeMqttFactory(clients),
  });
  let writes = 0;
  const originalPut = store.putLocalRecord.bind(store);
  store.putLocalRecord = (...args) => {
    if (args[0] === 'printers') writes += 1;
    return originalPut(...args);
  };
  try {
    service.start();
    // 只读取了 2 条完整配置；不完整条目被忽略
    assert.equal(clients.length, 2);
    assert.equal(clients[0].options.host, '192.0.2.10');
    assert.equal(clients[0].options.port, 8883);
    assert.equal(clients[0].options.username, 'bblp');
    assert.equal(clients[0].options.password, FAKE_ACCESS_CODE);
    assert.equal(clients[0].started, true);
    assert.equal(clients[1].options.host, '192.0.2.11');

    // 初始记录：2 台离线，带型号与 serialPrefix（前 3 位），不含 ip / 密钥
    let snap = store.getCollections();
    assert.equal(snap.printers.length, 2);
    for (const p of snap.printers) {
      assert.equal(p.connected, false);
      assert.equal(p.state, 'offline');
      assert.equal(p.stateLabel, '未连接');
      assert.equal(p.source, 'bambu-mqtt');
      assert.equal('ip' in p, false);
      assert.equal('access_code' in p, false);
    }
    const p1 = snap.printers.find((p) => p.name === 'X1C-一号机');
    assert.equal(p1.model, 'X1C');
    assert.equal(p1.serialPrefix, '00M');
    const p2 = snap.printers.find((p) => p.name === 'X1C-二号机');
    assert.equal(p2.serialPrefix, '01S');

    const c1 = clients[0];
    // CONNACK 成功 → 订阅 device/<serial>/report，记录 connected:true / unknown
    c1.emitConnect();
    assert.deepEqual(c1.subscribed, [[{ topic: 'device/00M09A123456789/report', qos: 0 }]]);
    p1Now = store.getRow('printers', p1.id).data;
    assert.equal(p1Now.connected, true);
    assert.equal(p1Now.state, 'unknown');
    assert.equal(p1Now.stateLabel, '未知');
    assert.equal(p1Now.lastSeen, null);

    // 首次 RUNNING 上报 → 写库
    c1.emitMessage({ print: { gcode_state: 'RUNNING', mc_percent: 42, mc_remaining_time: 63, subtask_name: 'B25050807王子昕-1h57m-58g', print_error: 0, hms: [] } });
    p1Now = store.getRow('printers', p1.id).data;
    assert.equal(p1Now.state, 'printing');
    assert.equal(p1Now.stateLabel, '打印中');
    assert.equal(p1Now.percentage, 42);
    assert.equal(p1Now.remainingMinutes, 63);
    assert.equal(p1Now.taskName, 'B25050807王子昕-1h57m-58g');
    assert.equal(p1Now.connected, true);
    assert.equal(p1Now.source, 'bambu-mqtt');
    const writesAfterFirst = writes;

    // 高频变化（仅百分比）在 40ms 窗口内不立即写库
    clock += 10;
    c1.emitMessage({ print: { gcode_state: 'RUNNING', mc_percent: 43, mc_remaining_time: 62, subtask_name: 'B25050807王子昕-1h57m-58g', print_error: 0, hms: [] } });
    assert.equal(store.getRow('printers', p1.id).data.percentage, 42, '去抖窗口内不应写库');
    assert.equal(writes, writesAfterFirst);
    // 等待去抖窗口结束 → 写入最新值
    await new Promise((r) => setTimeout(r, 90));
    p1Now = store.getRow('printers', p1.id).data;
    assert.equal(p1Now.percentage, 43);
    assert.equal(p1Now.remainingMinutes, 62);
    assert.equal(writes, writesAfterFirst + 1);

    // 状态变化立即写库（不受去抖限制）
    clock += 5;
    c1.emitMessage({ print: { gcode_state: 'PAUSE', mc_percent: 45, print_error: 0, hms: [{ attr: 1, code: '0x0300010000010001' }] } });
    p1Now = store.getRow('printers', p1.id).data;
    assert.equal(p1Now.state, 'paused');
    assert.equal(p1Now.stateLabel, '已暂停');
    assert.equal(p1Now.percentage, 45);
    assert.equal(p1Now.issues.length, 1);
    assert.equal(p1Now.issues[0].source, 'hms');

    // 断线：connected:false / offline / 离线，保留上次任务与进度
    c1.emitDisconnect();
    p1Now = store.getRow('printers', p1.id).data;
    assert.equal(p1Now.connected, false);
    assert.equal(p1Now.state, 'offline');
    assert.equal(p1Now.stateLabel, '离线');
    assert.equal(p1Now.taskName, 'B25050807王子昕-1h57m-58g');
    assert.equal(p1Now.percentage, 45);
    assert.equal(p1Now.remainingMinutes, 62);

    // 非法 JSON 上报只记录 WARN，不崩溃
    c1.options.onMessage({ name: 'X1C-一号机', payload: Buffer.from('not-json') });
    assert.ok(logger.lines.some((l) => l.includes('不是合法 JSON')));

    // 任何输出/日志/存储都不得包含 access_code / app_secret
    const allRecordText = JSON.stringify(store.getCollections());
    const statusText = JSON.stringify(service.status());
    const logText = logger.lines.join('\n');
    for (const secret of [FAKE_ACCESS_CODE, 'FAKE-ACCESS-CODE-0002', FAKE_APP_SECRET, 'fake-app-id', '192.0.2.10', '192.0.2.11']) {
      assert.equal(allRecordText.includes(secret), false, `存储泄露 ${secret}`);
      assert.equal(statusText.includes(secret), false, `status 泄露 ${secret}`);
      assert.equal(logText.includes(secret), false, `日志泄露 ${secret}`);
    }

    // stop 清理：所有 MQTT 客户端停止，定时器清空
    service.stop();
    assert.ok(clients.every((c) => c.stopped === true));
    assert.equal(service._csvTimer, null);
    assert.equal(service._pendingWrites.size, 0);
  } finally {
    service.stop();
    store.close();
    cleanDir(dir);
  }
});

test('PrinterService：启动时重置陈旧在线状态；settings 切换后 reload 生效', () => {
  const { dir, dataDir } = makeDataDir('rmm-svc5-');
  writeFileSync(path.join(dataDir, 'print_log.csv'), SAMPLE_CSV, 'utf8');
  const store = makeStore(dir);
  const settings = { bambuDataDir: dataDir, bambuAutoImport: true, bambuMqttEnabled: false };
  const service = new PrinterService({ store, getSettings: () => settings, logger: quietLogger });
  try {
    // 预置一条“上次运行遗留”的在线记录
    store.putLocalRecord('printers', printerIdFor('X1C-九号机'), {
      id: printerIdFor('X1C-九号机'),
      name: 'X1C-九号机',
      model: 'X1C',
      serialPrefix: '09X',
      connected: true,
      state: 'printing',
      stateLabel: '打印中',
      taskName: '遗留任务',
      percentage: 66,
      remainingMinutes: 20,
      issues: [],
      lastSeen: '2026-12-19T10:00:00.000Z',
      source: 'bambu-mqtt',
    });
    service.start();
    const stale = store.getRow('printers', printerIdFor('X1C-九号机')).data;
    assert.equal(stale.connected, false);
    assert.equal(stale.state, 'offline');
    assert.equal(stale.stateLabel, '离线');
    assert.equal(stale.taskName, '遗留任务', '保留上次任务');
    assert.equal(stale.percentage, 66, '保留上次进度');

    // 切换数据目录 + CSV 文件 → reload 后导入新目录任务
    const second = path.join(dir, 'bambu2');
    mkdirSync(second, { recursive: true });
    writeFileSync(
      path.join(second, 'print_log.csv'),
      '机器名称,任务名称,开始时间,完成时间,结果\nX1C-七号机,新目录任务,2026-12-20 10:00,2026-12-20 10:30,完成\n',
      'utf8',
    );
    settings.bambuDataDir = second;
    service.reload();
    assert.equal(service.status().dataDir, second);
    const snap = store.getCollections();
    assert.ok(snap.printJobs.some((j) => j.taskName === '新目录任务' && j.printerName === 'X1C-七号机'));
    assert.equal(snap.printJobs.some((j) => j.source === 'bambu-auto-notify' && j.printerName === 'P1S zqc'), false, '旧目录任务应被软删除');
    assert.equal(snap.printers.some((p) => p.name === 'X1C-七号机'), true);
  } finally {
    service.stop();
    store.close();
    cleanDir(dir);
  }
});

test('PrinterService：只有 CSV 时（无 config.json）也能生成离线设备；refresh 缺文件不报错', () => {
  const { dir, dataDir } = makeDataDir('rmm-svc6-');
  const store = makeStore(dir);
  const logger = memoryLogger();
  const settings = { bambuDataDir: dataDir, bambuAutoImport: true, bambuMqttEnabled: true };
  const service = new PrinterService({ store, getSettings: () => settings, logger });
  try {
    service.start();
    const status = service.status();
    assert.equal(status.csvExists, false);
    assert.equal(status.configExists, false);
    assert.equal(status.lastError, null);
    const res = service.refresh();
    assert.equal(res.ok, true);
    assert.equal(store.getCollections().printJobs.length, 0);
    assert.equal(store.getCollections().printers.length, 0);
    // 放入 CSV 后 refresh 自动生成离线打印机（无需重启）
    writeFileSync(path.join(dataDir, 'print_log.csv'), SAMPLE_CSV, 'utf8');
    const res2 = service.refresh();
    assert.equal(res2.status.csvExists, true);
    assert.equal(store.getCollections().printJobs.length, 5);
    assert.equal(store.getCollections().printers.length, 3);
    assert.ok(store.getCollections().printers.every((p) => p.state === 'offline'));
    assert.equal(store.getCollections().printers.every((p) => p.source === 'bambu-csv'), true);
  } finally {
    service.stop();
    store.close();
    cleanDir(dir);
  }
});

test('PrinterService：真实 MqttClient 连接失败（回环 127.0.0.1 未监听）只记录 WARN，不崩溃、不泄露密钥', async () => {
  const { dir, dataDir } = makeDataDir('rmm-svc7-');
  // 合成配置指向本机回环地址（不访问真实打印机/外网），验证 PrinterService + MqttClient 的真实接线
  writeFileSync(
    path.join(dataDir, 'config.json'),
    JSON.stringify({
      app_secret: FAKE_APP_SECRET,
      printers: [{ name: 'X1C-回环机', ip: '127.0.0.1', access_code: FAKE_ACCESS_CODE, serial: '00M000000000001' }],
    }),
    'utf8',
  );
  const store = makeStore(dir);
  const logger = memoryLogger();
  const settings = { bambuDataDir: dataDir, bambuAutoImport: true, bambuMqttEnabled: true };
  const service = new PrinterService({ store, getSettings: () => settings, logger });
  try {
    service.start();
    // 等待连接失败事件（localhost 未监听 → ECONNREFUSED）
    for (let i = 0; i < 80; i += 1) {
      if (logger.lines.some((l) => l.includes('MQTT 连接失败'))) break;
      await new Promise((r) => setTimeout(r, 25));
    }
    const logText = logger.lines.join('\n');
    assert.ok(logger.lines.some((l) => l.includes('[WARN]') && l.includes('X1C-回环机 MQTT 连接失败')), logText);
    assert.equal(logText.includes(FAKE_ACCESS_CODE), false, '日志不得包含 access_code');
    assert.equal(logText.includes(FAKE_APP_SECRET), false, '日志不得包含 app_secret');
    // 服务仍然可用，记录为离线且不崩溃
    const printer = store.getCollections().printers.find((p) => p.name === 'X1C-回环机');
    assert.ok(printer);
    assert.equal(printer.connected, false);
    assert.equal(printer.state, 'offline');
    assert.equal(printer.stateLabel, '未连接');
    assert.equal(printer.serialPrefix, '00M');
    // HTTP 层/状态仍可读取
    const status = service.status();
    assert.equal(status.mqttEnabled, true);
    assert.equal(status.configExists, true);
    assert.equal(JSON.stringify(status).includes(FAKE_ACCESS_CODE), false);
    assert.equal(JSON.stringify(store.getCollections()).includes(FAKE_ACCESS_CODE), false);
  } finally {
    service.stop();
    // stop 后不得继续重连/遗留定时器
    assert.equal(service._clients.size, 0);
    store.close();
    cleanDir(dir);
  }
});
