import test from 'node:test';
import assert from 'node:assert/strict';
import {
  VEHICLE_SERVICE_STATUSES,
  SERVICE_STATUS_META,
  CNC_QUOTE_SITES,
  PART_KINDS,
  vehicleOverall,
  normalizePart,
  normalizeVehicleExtended,
  recordStatusChange,
  resolvePartSupplier,
  partsSummary,
  vehicleFinance,
  vehicleTaskStats,
  quoteText,
  VEHICLE_ICON_OPTIONS,
  VEHICLE_TONE_OPTIONS,
  vehicleVisual,
  PRE_MATCH_CHECKLIST_TEMPLATE,
  normalizeChecklist,
  ensureChecklist,
  checklistStats,
} from '../web/js/vehicle-model.js';
import { ICON_NAMES } from '../web/js/icons.js';

const TODAY = '2026-12-20';

function fullProgress() {
  return { mechanical: 100, electrical: 100, algorithm: 100, hardware: 100 };
}

function draftProgress() {
  return { mechanical: 80, electrical: 80, algorithm: 80, hardware: 80 };
}

const MANUFACTURERS = [
  { id: 'mfr-a', name: '星轨精密', favorite: false, rating: 4.8, status: '核心合作' },
  { id: 'mfr-b', name: '恒信五金', favorite: true, rating: 3.9, status: '观察中' },
  { id: 'mfr-c', name: '收藏但未用', favorite: true, rating: 5, status: '合作中' },
  { id: 'mfr-d', name: '普通未用', favorite: false, rating: 4, status: '合作中' },
];

function sampleVehicle() {
  return {
    id: 'veh-1',
    name: '英雄 H1',
    budget: '1000.50',
    standardParts: [
      { id: 'p1', name: '螺栓', spec: 'M3', qty: 10, unitPrice: 0.5, supplierId: 'mfr-b' },
      { id: 'p2', name: '轴承', spec: '608', qty: 2, unitPrice: 10, supplierName: '自定义五金' },
    ],
    machinedParts: [
      { id: 'p3', name: '云台支架', spec: '6061', qty: 2, unitPrice: 100, supplierId: 'mfr-a' },
      { id: 'p4', name: '底盘板', qty: 1, unitPrice: 50, supplierId: 'mfr-a' },
      { id: 'p5', name: '垫片', qty: 3, unitPrice: 0.1, supplierId: 'mfr-b' },
    ],
    batchQuoteTotal: 250,
    batchQuoteNote: '含运费',
  };
}

test('常量：状态元数据、CNC 站点、零件类型与现有图标一致', () => {
  assert.deepEqual(VEHICLE_SERVICE_STATUSES, ['待命中', '调试中', '维护中', '退役']);
  for (const status of VEHICLE_SERVICE_STATUSES) {
    const meta = SERVICE_STATUS_META[status];
    assert.ok(meta, `缺少状态元数据：${status}`);
    assert.equal(meta.label, status);
    assert.ok(meta.tone);
    assert.ok(meta.icon);
    assert.ok(meta.desc);
    assert.ok(ICON_NAMES.includes(meta.icon), `状态图标不存在：${meta.icon}`);
  }

  assert.equal(CNC_QUOTE_SITES.length, 6);
  assert.equal(new Set(CNC_QUOTE_SITES.map((site) => site.id)).size, 6);
  for (const site of CNC_QUOTE_SITES) {
    assert.ok(site.id && site.name && site.tag && site.desc);
    assert.match(site.url, /^https:\/\//);
  }
  const siteNames = CNC_QUOTE_SITES.map((site) => site.name);
  assert.ok(siteNames.includes('铨洲智造'));
  assert.ok(siteNames.includes('XCNC 极限智造'));

  assert.equal(PART_KINDS.standard.key, 'standard');
  assert.equal(PART_KINDS.standard.label, '标准件');
  assert.equal(PART_KINDS.standard.field, 'standardParts');
  assert.equal(PART_KINDS.machined.key, 'machined');
  assert.equal(PART_KINDS.machined.label, '加工件');
  assert.equal(PART_KINDS.machined.field, 'machinedParts');
  assert.ok(ICON_NAMES.includes(PART_KINDS.standard.icon));
  assert.ok(ICON_NAMES.includes(PART_KINDS.machined.icon));
});

test('vehicleOverall：四维平均、四舍五入与越界兜底', () => {
  assert.equal(vehicleOverall({ progress: { mechanical: 86, electrical: 78, algorithm: 64, hardware: 72 } }), 75);
  assert.equal(vehicleOverall({ progress: { mechanical: 100, electrical: 100, algorithm: 100, hardware: 99 } }), 100);
  assert.equal(vehicleOverall({ progress: { mechanical: 90, electrical: 80, algorithm: 70, hardware: 65 } }), 76);
  assert.equal(vehicleOverall({ progress: { mechanical: -10, electrical: 120, algorithm: 50, hardware: 50 } }), 50);
  assert.equal(vehicleOverall({}), 0);
  assert.equal(vehicleOverall(null), 0);
});

test('normalizePart：默认值、负数、取整、价格两位小数与稳定 id', () => {
  const part = normalizePart({
    id: ' p1 ',
    name: '  M3 螺栓  ',
    spec: ' 304 ',
    qty: '2.6',
    unitPrice: '1.005',
    supplierId: ' mfr-1 ',
    supplierName: ' 五金店 ',
    link: ' https://example.com/p1 ',
    note: ' 备用 ',
  });
  assert.deepEqual(part, {
    id: 'p1',
    name: 'M3 螺栓',
    spec: '304',
    qty: 3,
    unitPrice: 1.01,
    supplierId: 'mfr-1',
    supplierName: '五金店',
    link: 'https://example.com/p1',
    note: '备用',
    reimbId: '',
    txnId: '',
    purchased: false,
  });

  const fallback = normalizePart(null);
  assert.equal(fallback.name, '未命名零件');
  assert.equal(fallback.qty, 1);
  assert.equal(fallback.unitPrice, 0);
  assert.equal(fallback.spec, '');
  assert.equal(fallback.supplierId, '');
  assert.match(fallback.id, /^part-/);

  const negative = normalizePart({ name: '负值件', qty: -3, unitPrice: -9.999 });
  assert.equal(negative.qty, 0);
  assert.equal(negative.unitPrice, 0);

  assert.equal(normalizePart({ qty: '' }).qty, 1);
  assert.equal(normalizePart({ qty: 'abc' }).qty, 1);
  assert.equal(normalizePart({ qty: null }).qty, 1);
  assert.equal(normalizePart({ qty: 0 }).qty, 0);
  assert.equal(normalizePart({ qty: '2.4' }).qty, 2);
  assert.equal(normalizePart({ qty: '2.5' }).qty, 3);
  assert.equal(normalizePart({ unitPrice: '2.675' }).unitPrice, 2.68);

  const raw = { name: '轴承', spec: '608', qty: 2, unitPrice: 3 };
  const a = normalizePart(raw);
  const b = normalizePart(raw);
  assert.equal(a.id, b.id, '同一内容缺失 id 时应生成稳定回退');
  assert.match(a.id, /^part-/);
  assert.notEqual(a.id, normalizePart({ ...raw, spec: '609' }).id);
  assert.equal(raw.id, undefined);

  const linked = normalizePart({
    id: 'p-linked', name: '已报销件', qty: 1, unitPrice: 10,
    reimbId: 'reimb-1', txnId: ' txn-1 ', purchased: true,
  });
  assert.equal(linked.reimbId, 'reimb-1');
  assert.equal(linked.txnId, 'txn-1');
  assert.equal(linked.purchased, true);
  const linkedDefaults = normalizePart({ name: '未采购件', purchased: 'yes' });
  assert.equal(linkedDefaults.reimbId, '');
  assert.equal(linkedDefaults.txnId, '');
  assert.equal(linkedDefaults.purchased, false);
});

test('normalizeVehicleExtended：100% 自动在编与默认字段', () => {
  const raw = {
    id: 'veh-1',
    name: '英雄 H1',
    progress: { mechanical: 100, electrical: 100, algorithm: 100, hardware: 99 },
    budget: '123.456',
    batchQuoteTotal: '88.888',
    batchQuoteNote: ' 含税 ',
    standardParts: [null, { name: '螺栓', qty: '2.6', unitPrice: '1.005' }],
    machinedParts: [{ name: '支架', qty: 2, unitPrice: 30 }],
  };
  const snapshot = JSON.stringify(raw);
  const out = normalizeVehicleExtended(raw, TODAY);

  assert.equal(JSON.stringify(raw), snapshot, '不应修改入参');
  assert.equal(out.commissioned, true);
  assert.equal(out.commissionedAt, TODAY);
  assert.equal(out.serviceStatus, '待命中');
  assert.equal(out.budget, 123.46);
  assert.equal(out.batchQuoteTotal, 88.89);
  assert.equal(out.batchQuoteNote, '含税');
  assert.equal(out.standardParts.length, 1);
  assert.equal(out.standardParts[0].qty, 3);
  assert.equal(out.standardParts[0].unitPrice, 1.01);
  assert.equal(out.machinedParts.length, 1);
  assert.equal(out.machinedParts[0].name, '支架');
  assert.deepEqual(out.statusLog, []);
  assert.equal(out.progress.mechanical, 100);
  assert.equal(out.name, '英雄 H1');

  const preserved = normalizeVehicleExtended({
    progress: fullProgress(),
    commissionedAt: '2026-11-01',
    serviceStatus: '维护中',
  }, TODAY);
  assert.equal(preserved.commissioned, true);
  assert.equal(preserved.commissionedAt, '2026-11-01');
  assert.equal(preserved.serviceStatus, '维护中');

  const localToday = normalizeVehicleExtended({ progress: fullProgress() });
  assert.match(localToday.commissionedAt, /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(localToday.serviceStatus, '待命中');

  const defaulted = normalizeVehicleExtended({ id: 'v-empty' }, TODAY);
  assert.equal(defaulted.budget, 0);
  assert.equal(defaulted.batchQuoteTotal, 0);
  assert.equal(defaulted.batchQuoteNote, '');
  assert.deepEqual(defaulted.standardParts, []);
  assert.deepEqual(defaulted.machinedParts, []);
  assert.equal(defaulted.commissioned, false);
  assert.equal(defaulted.commissionedAt, '');
  assert.equal(defaulted.serviceStatus, '');
  assert.deepEqual(defaulted.statusLog, []);
  assert.deepEqual(defaulted.checklist, []);
});

test('normalizeVehicleExtended：已 在编不自动撤销，未在编保留合法原状态', () => {
  const commissioned = normalizeVehicleExtended({
    id: 'veh-2',
    progress: draftProgress(),
    commissioned: true,
    commissionedAt: '2026-12-01',
    serviceStatus: '调试中',
  }, TODAY);
  assert.equal(commissioned.commissioned, true);
  assert.equal(commissioned.commissionedAt, '2026-12-01');
  assert.equal(commissioned.serviceStatus, '调试中');

  const invalidOnCommissioned = normalizeVehicleExtended({
    progress: draftProgress(),
    commissioned: true,
    commissionedAt: '2026-12-01',
    serviceStatus: '不存在的状态',
  }, TODAY);
  assert.equal(invalidOnCommissioned.commissioned, true);
  assert.equal(invalidOnCommissioned.serviceStatus, '待命中');

  const draftInvalid = normalizeVehicleExtended({
    progress: draftProgress(),
    serviceStatus: '不存在的状态',
  }, TODAY);
  assert.equal(draftInvalid.commissioned, false);
  assert.equal(draftInvalid.serviceStatus, '');

  const draftValid = normalizeVehicleExtended({
    progress: draftProgress(),
    serviceStatus: '维护中',
  }, TODAY);
  assert.equal(draftValid.commissioned, false);
  assert.equal(draftValid.serviceStatus, '维护中');
});

test('normalizeVehicleExtended：statusLog 规范化、非法丢弃并截断 30 条', () => {
  const filtered = normalizeVehicleExtended({
    statusLog: [
      { at: ' a ', status: '维护中', note: ' 正常 ' },
      { at: 'b', status: '非法状态', note: '丢弃' },
      null,
      { at: ' c ', status: ' 退役 ', note: ' 结束 ' },
    ],
  }, TODAY);
  assert.deepEqual(filtered.statusLog, [
    { at: 'a', status: '维护中', note: '正常' },
    { at: 'c', status: '退役', note: '结束' },
  ]);

  const longLog = Array.from({ length: 35 }, (_, index) => ({
    at: `2026-12-01T00:00:${String(index).padStart(2, '0')}.000Z`,
    status: index % 2 === 0 ? '待命中' : '调试中',
    note: `n${index}`,
  }));
  const truncated = normalizeVehicleExtended({ statusLog: longLog }, TODAY);
  assert.equal(truncated.statusLog.length, 30);
  assert.equal(truncated.statusLog[0].note, 'n5');
  assert.equal(truncated.statusLog[29].note, 'n34');
  assert.deepEqual(Object.keys(truncated.statusLog[0]), ['at', 'status', 'note']);

  const badLog = normalizeVehicleExtended({ statusLog: 'not-array' }, TODAY);
  assert.deepEqual(badLog.statusLog, []);
});

test('recordStatusChange：在编车辆切换状态并记录日志，非法/非在编不改动', () => {
  const base = normalizeVehicleExtended({ id: 'veh-1', name: '英雄 H1', progress: fullProgress() }, TODAY);
  const at1 = '2026-12-21T08:00:00.000Z';
  const r1 = recordStatusChange(base, '维护中', ' 更换云台电机 ', at1);
  assert.equal(r1.changed, true);
  assert.notEqual(r1.vehicle, base);
  assert.equal(r1.vehicle.serviceStatus, '维护中');
  assert.equal(r1.vehicle.statusChangedAt, at1);
  assert.deepEqual(r1.log, { at: at1, status: '维护中', note: '更换云台电机' });
  assert.deepEqual(r1.vehicle.statusLog, [r1.log]);
  assert.equal(base.serviceStatus, '待命中');
  assert.equal(base.statusLog.length, 0);

  const at2 = '2026-12-22T09:00:00.000Z';
  const r2 = recordStatusChange(r1.vehicle, '调试中', '联调自瞄', at2);
  assert.equal(r2.changed, true);
  assert.equal(r2.vehicle.serviceStatus, '调试中');
  assert.equal(r2.vehicle.statusChangedAt, at2);
  assert.equal(r2.vehicle.statusLog.length, 2);
  assert.equal(r2.vehicle.statusLog[0].status, '维护中');
  assert.equal(r2.vehicle.statusLog[1].status, '调试中');

  const r3 = recordStatusChange(r2.vehicle, '退役', '赛季结束');
  assert.equal(r3.changed, true);
  assert.equal(r3.vehicle.serviceStatus, '退役');
  assert.match(r3.log.at, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
  assert.equal(r3.vehicle.statusChangedAt, r3.log.at);
  assert.equal(r3.vehicle.statusLog.length, 3);
  assert.equal(r3.vehicle.statusLog[2].status, '退役');

  const draft = { id: 'veh-draft', progress: draftProgress(), commissioned: false };
  const draftResult = recordStatusChange(draft, '维护中', '不应记录', at1);
  assert.equal(draftResult.changed, false);
  assert.equal(draftResult.vehicle, draft);
  assert.equal(draftResult.log, null);
  assert.equal(draft.serviceStatus, undefined);
  assert.equal(draft.statusLog, undefined);

  const invalid = recordStatusChange(base, '未知状态', '不应记录', at1);
  assert.equal(invalid.changed, false);
  assert.equal(invalid.vehicle, base);
  assert.equal(invalid.log, null);
  assert.equal(base.statusLog.length, 0);

  const oldCommissioned = normalizeVehicleExtended({
    id: 'veh-old',
    progress: draftProgress(),
    commissioned: true,
    commissionedAt: '2026-01-01',
    serviceStatus: '待命中',
  }, TODAY);
  const oldResult = recordStatusChange(oldCommissioned, '维护中', '', at1);
  assert.equal(oldResult.changed, true);
  assert.equal(oldResult.vehicle.commissioned, true);
  assert.equal(oldResult.vehicle.serviceStatus, '维护中');

  const nearlyFull = normalizeVehicleExtended({
    progress: draftProgress(),
    commissioned: true,
    commissionedAt: '2026-01-01',
    statusLog: Array.from({ length: 30 }, (_, index) => ({
      at: `2026-12-01T00:00:00.000Z`,
      status: '待命中',
      note: `old-${index}`,
    })),
  }, TODAY);
  const capped = recordStatusChange(nearlyFull, '调试中', 'new', at1);
  assert.equal(capped.vehicle.statusLog.length, 30);
  assert.equal(capped.vehicle.statusLog[0].note, 'old-1');
  assert.equal(capped.vehicle.statusLog[29].note, 'new');
});

test('resolvePartSupplier：优先按 supplierId 匹配加工商，否则回退自定义名称', () => {
  assert.deepEqual(
    resolvePartSupplier({ supplierId: 'mfr-a', supplierName: '旧名称' }, MANUFACTURERS),
    {
      id: 'mfr-a',
      name: '星轨精密',
      favorite: false,
      rating: 4.8,
      status: '核心合作',
      matched: true,
    },
  );
  assert.deepEqual(
    resolvePartSupplier({ supplierId: 'mfr-b' }, MANUFACTURERS),
    {
      id: 'mfr-b',
      name: '恒信五金',
      favorite: true,
      rating: 3.9,
      status: '观察中',
      matched: true,
    },
  );
  assert.deepEqual(
    resolvePartSupplier({ supplierId: 'unknown', supplierName: ' 自定义加工商 ' }, MANUFACTURERS),
    {
      id: 'unknown',
      name: '自定义加工商',
      favorite: false,
      rating: 0,
      status: '',
      matched: false,
    },
  );
  assert.deepEqual(
    resolvePartSupplier({ supplierName: '星轨精密' }, MANUFACTURERS),
    {
      id: '',
      name: '星轨精密',
      favorite: false,
      rating: 0,
      status: '',
      matched: false,
    },
  );
  assert.deepEqual(resolvePartSupplier(null), {
    id: '',
    name: '未指定供应商',
    favorite: false,
    rating: 0,
    status: '',
    matched: false,
  });
});

test('partsSummary：标准件+加工件合计、供应商分组收藏优先、小计与报价节省', () => {
  const vehicle = sampleVehicle();
  const summary = partsSummary(vehicle, MANUFACTURERS);

  assert.equal(summary.standard.count, 2);
  assert.equal(summary.standard.qty, 12);
  assert.equal(summary.standard.total, 25);
  assert.equal(summary.machined.count, 3);
  assert.equal(summary.machined.qty, 6);
  assert.equal(summary.machined.total, 250.3);
  assert.equal(summary.standardTotal, 25);
  assert.equal(summary.machinedTotal, 250.3);
  assert.equal(summary.total, 275.3);
  assert.equal(summary.qty, 18);

  const bolt = summary.standard.items[0];
  assert.equal(bolt.supplierId, 'mfr-b');
  assert.equal(bolt.supplierName, '恒信五金');
  assert.equal(bolt.supplierFavorite, true);
  assert.equal(bolt.subtotal, 5);
  assert.equal(Object.hasOwn(bolt, 'kind'), false);

  const custom = summary.standard.items[1];
  assert.equal(custom.supplierId, '');
  assert.equal(custom.supplierName, '自定义五金');
  assert.equal(custom.supplierFavorite, false);
  assert.equal(custom.subtotal, 20);

  const bracket = summary.machined.items[0];
  assert.equal(bracket.supplierId, 'mfr-a');
  assert.equal(bracket.supplierName, '星轨精密');
  assert.equal(bracket.subtotal, 200);
  assert.equal(summary.machined.items[2].subtotal, 0.3);

  assert.deepEqual(summary.groups.map((group) => group.name), ['恒信五金', '星轨精密', '自定义五金']);
  const [favoriteGroup, topSpendGroup, customGroup] = summary.groups;
  assert.equal(favoriteGroup.key, 'mfr-b');
  assert.equal(favoriteGroup.supplierId, 'mfr-b');
  assert.equal(favoriteGroup.favorite, true);
  assert.equal(favoriteGroup.rating, 3.9);
  assert.equal(favoriteGroup.status, '观察中');
  assert.equal(favoriteGroup.standardTotal, 5);
  assert.equal(favoriteGroup.machinedTotal, 0.3);
  assert.equal(favoriteGroup.total, 5.3);
  assert.equal(favoriteGroup.qty, 13);
  assert.deepEqual(favoriteGroup.items.map((item) => [item.kind, item.name]), [
    ['standard', '螺栓'],
    ['machined', '垫片'],
  ]);
  assert.equal(favoriteGroup.items[0].supplierName, '恒信五金');
  assert.equal(topSpendGroup.favorite, false);
  assert.equal(topSpendGroup.standardTotal, 0);
  assert.equal(topSpendGroup.machinedTotal, 250);
  assert.equal(topSpendGroup.total, 250);
  assert.equal(topSpendGroup.qty, 3);
  assert.equal(customGroup.supplierId, '');
  assert.equal(customGroup.favorite, false);
  assert.equal(customGroup.rating, 0);
  assert.equal(customGroup.total, 20);
  assert.equal(customGroup.qty, 2);

  assert.deepEqual(summary.favorites.map((item) => item.id), ['mfr-b', 'mfr-c']);
  assert.equal(summary.batchQuoteTotal, 250);
  assert.equal(summary.batchQuoteNote, '含运费');
  assert.equal(summary.quotedTotal, 250);
  assert.equal(summary.savings, 25.3);

  const overQuote = partsSummary({ ...vehicle, batchQuoteTotal: 400 }, MANUFACTURERS);
  assert.equal(overQuote.quotedTotal, 400);
  assert.equal(overQuote.savings, -124.7);

  const noQuote = partsSummary({ ...vehicle, batchQuoteTotal: 0 }, MANUFACTURERS);
  assert.equal(noQuote.batchQuoteTotal, 0);
  assert.equal(noQuote.quotedTotal, 275.3);
  assert.equal(noQuote.savings, 0);

  const negativeQuote = partsSummary({ ...vehicle, batchQuoteTotal: -50 }, MANUFACTURERS);
  assert.equal(negativeQuote.batchQuoteTotal, 0);
  assert.equal(negativeQuote.quotedTotal, 275.3);
  assert.equal(negativeQuote.savings, 0);

  const empty = partsSummary({ id: 'veh-empty', name: '空车' });
  assert.deepEqual(empty.standard, { items: [], count: 0, qty: 0, total: 0 });
  assert.deepEqual(empty.machined, { items: [], count: 0, qty: 0, total: 0 });
  assert.equal(empty.total, 0);
  assert.equal(empty.qty, 0);
  assert.deepEqual(empty.groups, []);
  assert.equal(empty.quotedTotal, 0);
  assert.equal(empty.savings, 0);
});

test('partsSummary：收藏优先、金额降序、名称本地化排序', () => {
  const tie = partsSummary({
    standardParts: [
      { name: '零件B', qty: 1, unitPrice: 10, supplierName: 'Beta 加工' },
      { name: '零件A', qty: 1, unitPrice: 10, supplierName: 'Alpha 加工' },
      { name: '零件C', qty: 1, unitPrice: 10, supplierName: 'Zeta 加工' },
    ],
  });
  assert.deepEqual(tie.groups.map((group) => group.name), ['Alpha 加工', 'Beta 加工', 'Zeta 加工']);

  const mixed = partsSummary({
    standardParts: [
      { name: '小件', qty: 1, unitPrice: 1, supplierId: 'mfr-c' },
      { name: '大件', qty: 1, unitPrice: 100, supplierId: 'mfr-a' },
      { name: '中件', qty: 1, unitPrice: 50, supplierId: 'mfr-b' },
    ],
  }, MANUFACTURERS);
  assert.deepEqual(mixed.groups.map((group) => group.name), ['恒信五金', '收藏但未用', '星轨精密']);
});

test('vehicleFinance：仅统计该车支出、剩余与使用率（兼容字段）', () => {
  const vehicle = {
    id: 'veh-1',
    budget: '1000.50',
    standardParts: [{ name: '螺栓', qty: 2, unitPrice: 10 }],
    machinedParts: [{ name: '支架', qty: 1, unitPrice: 30 }],
  };
  const transactions = [
    { type: '支出', vehicleId: 'veh-1', amount: '100.10' },
    { type: '支出', vehicleId: 'veh-1', amount: 50 },
    { type: '收入', vehicleId: 'veh-1', amount: 500 },
    { type: '支出', vehicleId: 'veh-2', amount: 500 },
    { type: '支出', vehicleId: '', amount: 500 },
    { type: '支出', vehicleId: 'veh-1', amount: 'oops' },
    { type: '支出', vehicleId: 'veh-1' },
    null,
  ];
  const finance = vehicleFinance(vehicle, transactions);
  assert.deepEqual(finance, {
    budget: 1000.5,
    spent: 150.1,
    pending: 0,
    used: 150.1,
    partsStandard: 20,
    partsMachined: 30,
    partsTotal: 50,
    committed: 200.1,
    remaining: 850.4,
    estimatedRemaining: 800.4,
    usageRate: 20,
  });

  const float = vehicleFinance(
    { id: 'v-float', budget: 10 },
    [
      { type: '支出', vehicleId: 'v-float', amount: 0.1 },
      { type: '支出', vehicleId: 'v-float', amount: 0.2 },
    ],
  );
  assert.equal(float.spent, 0.3);
  assert.equal(float.committed, 0.3);
  assert.equal(float.remaining, 9.7);

  const over = vehicleFinance({
    id: 'v-over',
    budget: 100,
    standardParts: [{ name: '超支件', qty: 1, unitPrice: 150 }],
  }, []);
  assert.equal(over.committed, 150);
  assert.equal(over.remaining, 100);
  assert.equal(over.estimatedRemaining, -50);
  assert.equal(over.usageRate, 150);

  const zero = vehicleFinance({ id: 'v-zero' }, []);
  assert.equal(zero.budget, 0);
  assert.equal(zero.usageRate, 0);
  assert.equal(zero.remaining, 0);
  assert.equal(zero.estimatedRemaining, 0);
});

test('vehicleFinance：在途报销计入 used，已打款/已驳回不计入；已采购/已关联零件不重复估算', () => {
  const vehicle = {
    id: 'veh-1',
    budget: 1000,
    standardParts: [
      { id: 'p1', name: '未采购螺栓', qty: 2, unitPrice: 10 },
      { id: 'p2', name: '已采购轴承', qty: 2, unitPrice: 20, purchased: true },
      { id: 'p3', name: '报销中电机', qty: 1, unitPrice: 100, reimbId: 'reimb-a' },
      { id: 'p4', name: '已入账电调', qty: 1, unitPrice: 200, txnId: 'txn-a' },
    ],
    machinedParts: [
      { id: 'p5', name: '未加工支架', qty: 1, unitPrice: 50 },
    ],
  };
  const transactions = [
    { type: '支出', vehicleId: 'veh-1', amount: 100 },
    { type: '支出', vehicleId: 'veh-2', amount: 999 },
    { type: '收入', vehicleId: 'veh-1', amount: 500 },
  ];
  const reimbursements = [
    { id: 'r1', vehicleId: 'veh-1', amount: 100, status: '已批准' },
    { id: 'r2', vehicleId: 'veh-1', amount: 50, status: '待审核' },
    { id: 'r3', vehicleId: 'veh-1', amount: 300, status: '已打款' },
    { id: 'r4', vehicleId: 'veh-1', amount: 70, status: '已驳回' },
    { id: 'r5', vehicleId: 'veh-2', amount: 400, status: '审核中' },
    null,
  ];
  const fin = vehicleFinance(vehicle, transactions, reimbursements);
  assert.equal(fin.spent, 100);
  assert.equal(fin.pending, 150);
  assert.equal(fin.used, 250);
  // 仅未采购标准件 (2×10=20) 与未加工支架 (50) 计入采购预估
  assert.equal(fin.partsStandard, 20);
  assert.equal(fin.partsMachined, 50);
  assert.equal(fin.partsTotal, 70);
  assert.equal(fin.committed, 320);
  assert.equal(fin.remaining, 750, 'remaining = budget - used');
  assert.equal(fin.estimatedRemaining, 680, 'estimatedRemaining 扣除未入账采购预估');
  assert.equal(fin.usageRate, 32);

  // 全部零件已入账后采购预估为 0，不重复计入
  const allLinked = vehicleFinance({
    id: 'veh-2',
    budget: 500,
    standardParts: [
      { id: 'x1', qty: 1, unitPrice: 100, purchased: true },
      { id: 'x2', qty: 1, unitPrice: 200, reimbId: 'r-x' },
      { id: 'x3', qty: 1, unitPrice: 300, txnId: 't-x' },
    ],
  }, [], []);
  assert.equal(allLinked.partsTotal, 0);
  assert.equal(allLinked.committed, 0);
  assert.equal(allLinked.remaining, 500);
  assert.equal(allLinked.estimatedRemaining, 500);
  assert.equal(allLinked.usageRate, 0);
});

test('出赛检录清单：模板 12 项、规范化去重、补齐保留勾选与统计', () => {
  assert.equal(PRE_MATCH_CHECKLIST_TEMPLATE.length, 12);
  const ids = PRE_MATCH_CHECKLIST_TEMPLATE.map((item) => item.id);
  assert.equal(new Set(ids).size, 12);
  for (const item of PRE_MATCH_CHECKLIST_TEMPLATE) {
    assert.ok(item.id && item.label && item.group);
    assert.equal(Object.hasOwn(item, 'done'), false);
  }

  assert.deepEqual(normalizeChecklist(null), []);
  assert.deepEqual(normalizeChecklist('bad'), []);
  const normalized = normalizeChecklist([
    null,
    { id: ' a ', label: ' 项A ', group: ' 机械 ', done: true },
    { id: 'a', label: '重复项A', done: false },
    { id: 'b', label: '项B', checked: true },
    { label: '无 id 项' },
    { foo: 'bar' },
  ]);
  assert.equal(normalized.length, 3);
  assert.deepEqual(normalized[0], { id: 'a', label: '项A', group: '机械', done: true });
  assert.deepEqual(normalized[1], { id: 'b', label: '项B', group: '', done: true });
  assert.match(normalized[2].id, /^item-/);
  assert.equal(normalized[2].done, false);

  const vehicle = {
    id: 'veh-1',
    name: '英雄 H1',
    checklist: [
      { id: 'battery-ready', done: true },
      { id: 'custom-item', label: '自定义检查', group: '运营', done: true },
      { id: 'battery-ready', done: false },
    ],
  };
  const snapshot = JSON.stringify(vehicle);
  const merged = ensureChecklist(vehicle);
  assert.equal(JSON.stringify(vehicle), snapshot, 'ensureChecklist 不应修改入参');
  assert.equal(merged.checklist.length, 13);
  const battery = merged.checklist.find((item) => item.id === 'battery-ready');
  assert.equal(battery.done, true);
  assert.equal(battery.label, PRE_MATCH_CHECKLIST_TEMPLATE[0].label);
  assert.equal(merged.checklist.filter((item) => item.id === 'battery-ready').length, 1);
  const custom = merged.checklist.find((item) => item.id === 'custom-item');
  assert.deepEqual(custom, { id: 'custom-item', label: '自定义检查', group: '运营', done: true });
  assert.equal(merged.checklist[merged.checklist.length - 1].id, 'custom-item');

  // 已完整包含模板时再次补齐保持稳定
  const again = ensureChecklist(merged);
  assert.deepEqual(again.checklist, merged.checklist);

  assert.deepEqual(checklistStats(merged.checklist), {
    total: 13, done: 2, pending: 11, rate: 15, complete: false,
  });
  const allDone = ensureChecklist({ checklist: PRE_MATCH_CHECKLIST_TEMPLATE.map((item) => ({ ...item, done: true })) });
  assert.deepEqual(checklistStats(allDone.checklist), {
    total: 12, done: 12, pending: 0, rate: 100, complete: true,
  });
  assert.deepEqual(checklistStats([]), { total: 0, done: 0, pending: 0, rate: 0, complete: false });
});

test('vehicleTaskStats：关联任务、进行中、逾期与完成率', () => {
  const tasks = [
    { vehicleId: 'veh-1', status: '已完成', dueDate: '2020-01-01' },
    { vehicleId: 'veh-1', status: '进行中', dueDate: '2026-12-19' },
    { vehicleId: 'veh-1', status: '待开始', dueDate: '2026-12-20' },
    { vehicleId: 'veh-1', status: '受阻', dueDate: '2026-12-21' },
    { vehicleId: 'veh-1', status: '进行中', dueDate: 'bad-date' },
    { vehicleId: 'veh-1', status: '待验收', dueDate: '2026-1-01' },
    { vehicleId: 'veh-2', status: '进行中', dueDate: '2020-01-01' },
  ];
  const stats = vehicleTaskStats({ id: 'veh-1' }, tasks, TODAY);
  assert.deepEqual(stats, { total: 6, done: 1, doing: 2, overdue: 1, completionRate: 17 });

  const defaultToday = vehicleTaskStats({ id: 'veh-1' }, [
    { vehicleId: 'veh-1', status: '进行中', dueDate: '2000-01-01' },
    { vehicleId: 'veh-1', status: '进行中', dueDate: '2999-01-01' },
  ]);
  assert.equal(defaultToday.overdue, 1);

  assert.deepEqual(vehicleTaskStats({ id: 'veh-none' }, tasks, TODAY), {
    total: 0,
    done: 0,
    doing: 0,
    overdue: 0,
    completionRate: 0,
  });
  assert.deepEqual(vehicleTaskStats(null, tasks, TODAY), {
    total: 0,
    done: 0,
    doing: 0,
    overdue: 0,
    completionRate: 0,
  });
});

test('quoteText：包含车辆名、供应商名、零件名、分组小计与合计金额', () => {
  const vehicle = sampleVehicle();
  const summary = partsSummary(vehicle, MANUFACTURERS);
  const text = quoteText(vehicle, summary);

  assert.ok(text.includes('英雄 H1'));
  assert.ok(text.includes('恒信五金'));
  assert.ok(text.includes('星轨精密'));
  assert.ok(text.includes('自定义五金'));
  assert.ok(text.includes('螺栓'));
  assert.ok(text.includes('云台支架'));
  assert.ok(text.includes('垫片'));
  assert.ok(text.includes('[标准件]'));
  assert.ok(text.includes('[加工件]'));
  assert.ok(text.includes('本组小计'));
  assert.ok(text.includes('整车合计'));
  assert.ok(text.includes('¥275.30'));
  assert.ok(text.includes('本组小计：数量 13 件 · ¥5.30'));
  assert.ok(text.includes('本组小计：数量 3 件 · ¥250.00'));
  assert.ok(text.includes('本组小计：数量 2 件 · ¥20.00'));
  assert.ok(text.includes('议价总价：¥250.00'));
  assert.ok(text.includes('节省额：¥25.30'));
  assert.ok(text.indexOf('恒信五金') < text.indexOf('星轨精密'), '收藏供应商应排在前面');

  const fallbackText = quoteText(vehicle);
  assert.ok(fallbackText.includes('英雄 H1'));
  assert.ok(fallbackText.includes('云台支架'));
  assert.ok(fallbackText.includes('¥275.30'));

  const overText = quoteText(vehicle, partsSummary({ ...vehicle, batchQuoteTotal: 400 }, MANUFACTURERS));
  assert.ok(overText.includes('议价总价：¥400.00'));
  assert.ok(overText.includes('节省额：-¥124.70'));

  const emptyText = quoteText({ name: '空车' });
  assert.ok(emptyText.includes('空车'));
  assert.ok(emptyText.includes('暂无零件明细'));
  assert.ok(emptyText.includes('整车合计：数量 0 件 · ¥0.00'));
  assert.ok(!emptyText.includes('议价总价'));

  assert.doesNotThrow(() => quoteText(undefined, undefined));
  assert.ok(quoteText(undefined, undefined).includes('未命名车辆'));
});

test('车辆外观个性化：图标与主题色选项合法、按车型默认与自定义覆盖', () => {
  assert.equal(VEHICLE_ICON_OPTIONS.length >= 12, true);
  for (const item of VEHICLE_ICON_OPTIONS) assert.ok(ICON_NAMES.includes(item.id), `未知图标 ${item.id}`);
  assert.equal(VEHICLE_TONE_OPTIONS.length, 6);
  assert.equal(VEHICLE_TONE_OPTIONS[0].id, 'accent');

  assert.deepEqual(vehicleVisual({ type: '英雄' }), { icon: 'shield', tone: 'accent', color: 'var(--accent)' });
  assert.equal(vehicleVisual({ type: '步兵' }).icon, 'target');
  assert.equal(vehicleVisual({ type: '哨兵' }).tone, 'violet');
  assert.equal(vehicleVisual({ type: '工程' }).icon, 'wrench');
  assert.equal(vehicleVisual({ type: '空中' }).tone, 'pink');
  assert.deepEqual(vehicleVisual({ type: '未知' }), { icon: 'car', tone: 'accent', color: 'var(--accent)' });
  // 自定义覆盖
  assert.deepEqual(vehicleVisual({ type: '英雄', icon: 'rocket', tone: 'cyan' }), { icon: 'rocket', tone: 'cyan', color: 'var(--cyan)' });
  // 非法值回退车型默认
  assert.equal(vehicleVisual({ type: '英雄', icon: 'not-an-icon', tone: 'rainbow' }).icon, 'shield');
  assert.equal(vehicleVisual({ type: '英雄', icon: 'not-an-icon', tone: 'rainbow' }).tone, 'accent');
});
