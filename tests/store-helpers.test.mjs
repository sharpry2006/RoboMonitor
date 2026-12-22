import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createLinkedTask,
  createReimbursementFromParts,
  ensurePreMatchChecklist,
  loadBootstrap,
  saveRecord,
  state,
  syncSponsorTransaction,
} from '../web/js/store.js';
import { PRE_MATCH_CHECKLIST_TEMPLATE } from '../web/js/vehicle-model.js';

const EMPTY_COLLECTIONS = [
  'settings', 'vehicles', 'tasks', 'members', 'budgets', 'transactions',
  'reimbursements', 'projects', 'manufacturers', 'sponsors', 'printJobs', 'printers',
];

function setupMockBackend(initial = {}) {
  const memory = {};
  for (const name of EMPTY_COLLECTIONS) memory[name] = Array.isArray(initial[name]) ? structuredClone(initial[name]) : [];
  const calls = [];

  const fakeFetch = async (url, init = {}) => {
    const method = String(init.method || 'GET').toUpperCase();
    const path = String(url);
    const parsedBody = typeof init.body === 'string' && init.body ? JSON.parse(init.body) : undefined;
    calls.push({ method, path, body: parsedBody });
    const respond = (status, payload) => new Response(JSON.stringify(payload), {
      status,
      headers: { 'Content-Type': 'application/json' },
    });
    if (method === 'GET' && path === '/api/bootstrap') {
      return respond(200, {
        ok: true,
        mode: 'local',
        version: '1.0.0',
        now: new Date().toISOString(),
        collections: structuredClone(memory),
        localSettings: {},
        capabilities: {},
        status: {},
      });
    }
    const match = /^\/api\/records\/([^/]+)\/(.+)$/.exec(path);
    if (match) {
      const collection = decodeURIComponent(match[1]);
      const id = decodeURIComponent(match[2]);
      const list = memory[collection] || (memory[collection] = []);
      if (method === 'PUT') {
        const record = { ...(parsedBody || {}), id };
        const index = list.findIndex((item) => item.id === id);
        if (index >= 0) list[index] = record;
        else list.push(record);
        return respond(200, { ok: true, record, updatedAt: new Date().toISOString(), rev: 1, deleted: false });
      }
      if (method === 'DELETE') {
        memory[collection] = list.filter((item) => item.id !== id);
        return respond(200, { ok: true });
      }
    }
    return respond(404, { ok: false, error: `mock 未实现：${method} ${path}` });
  };

  const prevWindow = globalThis.window;
  const prevFetch = globalThis.fetch;
  globalThis.window = {
    setTimeout: (...args) => setTimeout(...args),
    clearTimeout: (...args) => clearTimeout(...args),
    dispatchEvent: () => true,
  };
  globalThis.fetch = fakeFetch;
  return {
    memory,
    calls,
    restore() {
      if (prevWindow === undefined) delete globalThis.window;
      else globalThis.window = prevWindow;
      if (prevFetch === undefined) delete globalThis.fetch;
      else globalThis.fetch = prevFetch;
    },
  };
}

test('syncSponsorTransaction：仅现金且到账>0，确定性 ID 创建/更新收入流水', async () => {
  const backend = setupMockBackend();
  try {
    await loadBootstrap();
    backend.calls.length = 0;

    await assert.rejects(() => syncSponsorTransaction({ id: 'spo-1', type: '物资', received: 100 }), /现金/);
    await assert.rejects(() => syncSponsorTransaction({ id: 'spo-1', type: '现金', received: 0 }), /已到账/);
    await assert.rejects(() => syncSponsorTransaction({ type: '现金', received: 100 }), /赞助商/);
    assert.equal(backend.calls.length, 0, '校验失败不应发起任何请求');

    const id = await syncSponsorTransaction({
      id: 'spo-9', name: '星云科技', type: '现金', received: '3000', receivedAt: '2026-12-18',
    });
    assert.equal(id, 'spo-spo-9');
    assert.equal(backend.memory.transactions.length, 1);
    const first = backend.memory.transactions[0];
    assert.equal(first.id, 'spo-spo-9');
    assert.equal(first.type, '收入');
    assert.equal(first.amount, 3000);
    assert.equal(first.sponsorId, 'spo-9');
    assert.equal(first.source, 'sponsor');
    assert.equal(first.date, '2026-12-18');
    assert.match(first.title, /赞助到账/);
    assert.match(first.title, /星云科技/);
    assert.ok(first.seasonId);

    // 再次同步同一条赞助：更新金额与日期，不产生重复流水
    await syncSponsorTransaction({
      id: 'spo-9', name: '星云科技', type: '现金', received: 4500,
    });
    assert.equal(backend.memory.transactions.length, 1);
    const second = backend.memory.transactions[0];
    assert.equal(second.amount, 4500);
    assert.match(second.date, /^\d{4}-\d{2}-\d{2}$/);
    assert.equal(second.title, first.title, '更新时保留已有标题');
    assert.equal(second.sponsorId, 'spo-9');
    assert.equal(second.source, 'sponsor');
  } finally {
    backend.restore();
  }
});

test('saveRecord(reimbursements)：已打款联动流水透传 vehicleId 并保留可选字段', async () => {
  const backend = setupMockBackend();
  try {
    await loadBootstrap();
    await saveRecord('reimbursements', 'reimb-1', {
      title: '英雄云台 CNC 加急件',
      amount: 500,
      budgetId: 'bud-1',
      status: '已打款',
      vehicleId: 'veh-hero',
      applicantId: 'mem-a',
      note: '加急',
    });
    const reimbursement = backend.memory.reimbursements.find((item) => item.id === 'reimb-1');
    assert.equal(reimbursement.vehicleId, 'veh-hero');
    const linked = backend.memory.transactions.find((item) => item.id === 'reimb-reimb-1');
    assert.ok(linked, '已打款应生成联动支出流水');
    assert.equal(linked.vehicleId, 'veh-hero');
    assert.equal(linked.amount, 500);
    assert.equal(linked.type, '支出');
    assert.equal(linked.source, 'reimbursement');
    assert.equal(linked.reimbursementId, 'reimb-1');

    // 事务表单新增的可选关联字段保留
    await saveRecord('transactions', 'txn-custom', {
      title: '赞助到账', amount: 1000, type: '收入', date: '2026-12-20', budgetId: '',
      sponsorId: 'spo-1', manufacturerId: 'mfr-1', source: 'manual',
    });
    const custom = backend.memory.transactions.find((item) => item.id === 'txn-custom');
    assert.equal(custom.sponsorId, 'spo-1');
    assert.equal(custom.manufacturerId, 'mfr-1');
    assert.equal(custom.source, 'manual');

    // 队伍信息保留可选 competitionDate
    await saveRecord('settings', 'team', {
      id: 'team', teamName: '测试战队', season: '2027 赛季', operationsProgress: 58, competitionDate: ' 2027-05-20 ',
    });
    const team = backend.memory.settings.find((item) => item.id === 'team');
    assert.equal(team.competitionDate, '2027-05-20');
    assert.equal(team.operationsProgress, 58);
  } finally {
    backend.restore();
  }
});

test('createLinkedTask：创建结构化 tasks 记录并返回新 id', async () => {
  const backend = setupMockBackend();
  try {
    await loadBootstrap();
    await assert.rejects(() => createLinkedTask({ title: '  ' }), /标题/);

    const id = await createLinkedTask({
      title: '检修底盘电机',
      category: '电控',
      vehicleId: 'veh-hero',
      ownerId: 'mem-a',
      assigneeIds: ['mem-b'],
      priority: '高',
      dueDate: '2027-01-05',
      granularity: 'week',
      tags: ['维护', ' 紧急 ', '维护'],
      source: 'maintenance',
      sourceId: 'veh-hero',
      description: '检查线束与电调',
    });
    assert.match(id, /^tsk-/);
    const task = backend.memory.tasks.find((item) => item.id === id);
    assert.ok(task);
    assert.equal(task.title, '检修底盘电机');
    assert.equal(task.category, '电控');
    assert.equal(task.vehicleId, 'veh-hero');
    assert.equal(task.ownerId, 'mem-a');
    assert.deepEqual(task.assigneeIds, ['mem-a', 'mem-b']);
    assert.equal(task.priority, '高');
    assert.equal(task.dueDate, '2027-01-05');
    assert.equal(task.granularity, 'week');
    assert.deepEqual(task.tags, ['维护', '紧急']);
    assert.equal(task.source, 'maintenance');
    assert.equal(task.sourceId, 'veh-hero');
    assert.equal(task.description, '检查线束与电调');
    assert.equal(task.status, '待开始');
    assert.equal(task.progress, 0);
    assert.ok(task.seasonId);

    const plainId = await createLinkedTask({ title: '默认字段任务', granularity: '不合法' });
    const plain = backend.memory.tasks.find((item) => item.id === plainId);
    assert.equal(plain.priority, '中');
    assert.equal(plain.category, '机械');
    assert.equal(Object.hasOwn(plain, 'granularity'), false);
    assert.deepEqual(plain.tags, []);
  } finally {
    backend.restore();
  }
});

test('createReimbursementFromParts：创建报销单并回写零件 reimbId 防重复', async () => {
  const vehicle = {
    id: 'veh-hero',
    name: '英雄 H1',
    budget: 10000,
    progress: { mechanical: 50, electrical: 40, algorithm: 30, hardware: 20 },
    standardParts: [
      { id: 'p1', name: 'M3508 电机', qty: 2, unitPrice: 299, supplierId: 'mfr-1' },
      { id: 'p2', name: '轴承', qty: 4, unitPrice: 12.5, supplierId: 'mfr-1' },
      { id: 'p3', name: '已关联件', qty: 1, unitPrice: 100, supplierId: 'mfr-1', reimbId: 'reimb-old' },
    ],
    machinedParts: [
      { id: 'p4', name: '云台底板', qty: 1, unitPrice: 680, supplierId: 'mfr-2' },
    ],
  };
  const backend = setupMockBackend({ vehicles: [vehicle], budgets: [{ id: 'bud-1', name: '机械加工', amount: 5000 }] });
  try {
    await loadBootstrap();
    const current = state.data.vehicles.find((item) => item.id === 'veh-hero');
    assert.ok(current);

    // 选中 p1 与 p4（p3 已关联但不在所选里）
    const reimbId = await createReimbursementFromParts({
      vehicle: current,
      supplierName: '星轨精密',
      budgetId: 'bud-1',
      parts: [current.standardParts.find((p) => p.id === 'p1'), current.machinedParts.find((p) => p.id === 'p4')],
      note: '首批采购',
    });
    assert.match(reimbId, /^reimb-/);
    const record = backend.memory.reimbursements.find((item) => item.id === reimbId);
    assert.ok(record);
    assert.equal(record.vehicleId, 'veh-hero');
    assert.equal(record.status, '待审核');
    assert.equal(record.amount, 2 * 299 + 680);
    assert.equal(record.budgetId, 'bud-1');
    assert.equal(record.supplierName, '星轨精密');
    assert.deepEqual(record.partIds, ['p1', 'p4']);
    assert.match(record.title, /英雄 H1/);
    assert.match(record.title, /星轨精密/);

    const savedVehicle = backend.memory.vehicles.find((item) => item.id === 'veh-hero');
    assert.equal(savedVehicle.standardParts.find((p) => p.id === 'p1').reimbId, reimbId);
    assert.equal(savedVehicle.standardParts.find((p) => p.id === 'p2').reimbId || '', '');
    assert.equal(savedVehicle.standardParts.find((p) => p.id === 'p3').reimbId, 'reimb-old');
    assert.equal(savedVehicle.machinedParts.find((p) => p.id === 'p4').reimbId, reimbId);

    // 再次对同一零件发起：拒绝且不再创建报销单
    const refreshed = state.data.vehicles.find((item) => item.id === 'veh-hero');
    const countBefore = backend.memory.reimbursements.length;
    await assert.rejects(
      () => createReimbursementFromParts({ vehicle: refreshed, partIds: ['p1'], amount: 100 }),
      /重复|已关联/,
    );
    assert.equal(backend.memory.reimbursements.length, countBefore);

    // 指定已关联旧报销的 p3 同样拒绝
    await assert.rejects(
      () => createReimbursementFromParts({ vehicle: refreshed, parts: [refreshed.standardParts.find((p) => p.id === 'p3')] }),
      /重复|已关联/,
    );

    // 不传 parts 时自动选取剩余未关联零件（p2）
    const secondId = await createReimbursementFromParts({ vehicle: refreshed, amount: 50, title: '轴承补单' });
    assert.match(secondId, /^reimb-/);
    const secondRecord = backend.memory.reimbursements.find((item) => item.id === secondId);
    assert.deepEqual(secondRecord.partIds, ['p2']);
    assert.equal(secondRecord.title, '轴承补单');
    const finalVehicle = backend.memory.vehicles.find((item) => item.id === 'veh-hero');
    assert.equal(finalVehicle.standardParts.find((p) => p.id === 'p2').reimbId, secondId);
  } finally {
    backend.restore();
  }
});

test('ensurePreMatchChecklist：补齐 12 项模板、保留已有勾选并避免重复写入', async () => {
  const vehicle = {
    id: 'veh-sentry',
    name: '哨兵 S1',
    budget: 1000,
    progress: { mechanical: 50, electrical: 50, algorithm: 50, hardware: 50 },
    checklist: [
      { id: 'battery-ready', done: true },
      { id: 'custom-check', label: '自定义检查', group: '运营', done: true },
    ],
  };
  const backend = setupMockBackend({ vehicles: [vehicle] });
  try {
    await loadBootstrap();
    await assert.rejects(() => ensurePreMatchChecklist({}), /车辆/);

    const result = await ensurePreMatchChecklist(state.data.vehicles[0]);
    assert.equal(result.id, 'veh-sentry');
    assert.equal(result.changed, true);
    assert.equal(result.checklist.length, PRE_MATCH_CHECKLIST_TEMPLATE.length + 1);
    assert.equal(result.checklist.filter((item) => item.id === 'battery-ready').length, 1);
    assert.equal(result.checklist.find((item) => item.id === 'battery-ready').done, true);
    assert.equal(result.checklist.find((item) => item.id === 'custom-check').done, true);
    assert.deepEqual(result.stats, {
      total: 13, done: 2, pending: 11, rate: 15, complete: false,
    });

    const saved = backend.memory.vehicles.find((item) => item.id === 'veh-sentry');
    assert.equal(saved.checklist.length, 13);
    assert.equal(saved.checklist.find((item) => item.id === 'battery-ready').done, true);

    // 第二次调用保持不变，不再 PUT 车辆
    const putCountBefore = backend.calls.filter((call) => call.method === 'PUT' && call.path.includes('/vehicles/')).length;
    const again = await ensurePreMatchChecklist(state.data.vehicles[0]);
    assert.equal(again.changed, false);
    const putCountAfter = backend.calls.filter((call) => call.method === 'PUT' && call.path.includes('/vehicles/')).length;
    assert.equal(putCountAfter, putCountBefore);
    assert.deepEqual(again.stats, result.stats);
  } finally {
    backend.restore();
  }
});
