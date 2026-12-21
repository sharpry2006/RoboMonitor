import test from 'node:test';
import assert from 'node:assert/strict';
import { computeSummary, normalizeProgress, vehicleOverall, reimbursementProgress, budgetHealthForRate } from '../src/domain.mjs';
import { buildSeedCollections } from '../src/seed.mjs';

const TODAY = '2026-12-20';

test('computeSummary：种子数据车辆与队伍进度口径', () => {
  const summary = computeSummary(buildSeedCollections(), { today: TODAY });
  assert.equal(summary.team.teamName, 'RM 战情台');
  assert.equal(summary.team.season, '2027 赛季');
  assert.equal(summary.team.goal, '区域赛 · 八强');
  assert.equal(summary.team.motto, '把每一次迭代，变成赛场上的确定性。');
  assert.equal(summary.team.operations, 58);
  assert.deepEqual(summary.team.groups, { mechanical: 68, electrical: 62, algorithm: 54, hardware: 60 });
  assert.equal(summary.team.overall, 60);

  assert.deepEqual(summary.vehicles.map((v) => v.id), ['veh-hero', 'veh-infantry', 'veh-sentry', 'veh-engineer', 'veh-air']);
  assert.deepEqual(summary.vehicles.map((v) => v.overall), [75, 82, 65, 54, 29]);
  for (const v of summary.vehicles) {
    assert.equal(v.progress.mechanical, Math.round(v.progress.mechanical));
    assert.ok(v.overall >= 0 && v.overall <= 100);
  }
  assert.deepEqual(summary.vehicles[0].progress, { mechanical: 86, electrical: 78, algorithm: 64, hardware: 72 });
});

test('computeSummary：种子数据任务/队员统计', () => {
  const summary = computeSummary(buildSeedCollections(), { today: TODAY });
  assert.deepEqual(summary.tasks, {
    total: 20,
    todo: 3,
    doing: 8,
    review: 2,
    done: 5,
    blocked: 2,
    overdue: 2,
    completionRate: 25,
  });

  assert.equal(summary.members.length, 9);
  assert.deepEqual(summary.members.map((m) => m.order), [1, 2, 3, 4, 5, 6, 7, 8, 9]);
  const byId = Object.fromEntries(summary.members.map((m) => [m.id, m]));
  assert.equal(byId['mem-chen'].taskCount, 2);
  assert.equal(byId['mem-chen'].activeCount, 1);
  assert.equal(byId['mem-chen'].doneCount, 1);
  assert.equal(byId['mem-chen'].avgProgress, 83); // round((65+100)/2) = 83
  assert.equal(byId['mem-chen'].workload, 1.5);
  assert.equal(byId['mem-chen'].workloadPct, 25);
  assert.equal(byId['mem-lin'].taskCount, 3);
  assert.equal(byId['mem-lin'].activeCount, 2);
  assert.equal(byId['mem-lin'].avgProgress, 47);
  assert.equal(byId['mem-lin'].workload, 3.5);
  assert.equal(byId['mem-lin'].workloadPct, 58);
  assert.equal(byId['mem-wang'].activeCount, 1); // 受阻计入活跃
  assert.equal(byId['mem-wang'].avgProgress, 40);
  assert.equal(byId['mem-zhao'].doneCount, 2);
  assert.equal(byId['mem-zhao'].avgProgress, 95);
  assert.equal(byId['mem-zhao'].workload, 1);
  assert.equal(byId['mem-zhao'].workloadPct, 17);
  // 每个成员的任务都归属于自己
  for (const member of summary.members) {
    for (const task of member.tasks) assert.equal(task.ownerId, member.id);
  }
});

test('computeSummary：种子数据预算/报销/流水口径', () => {
  const summary = computeSummary(buildSeedCollections(), { today: TODAY });
  const b = summary.budget;
  assert.equal(b.total, 86000);
  assert.equal(b.spent, 41820);
  assert.equal(b.pending, 4500);
  assert.equal(b.used, 46320);
  assert.equal(b.available, 39680);
  assert.equal(b.executionRate, 54);
  assert.equal(b.health, 'good');
  assert.equal(b.incomeReceived, 23000);
  assert.deepEqual(b.counts, { total: 6, pendingCount: 4, paidCount: 1, rejectedCount: 1 });

  const cats = Object.fromEntries(b.categories.map((c) => [c.id, c]));
  assert.deepEqual(b.categories.map((c) => c.id), ['bud-mech', 'bud-elec', 'bud-algo', 'bud-hw', 'bud-print', 'bud-ops', 'bud-reserve']);
  assert.deepEqual(
    { spent: cats['bud-mech'].spent, pending: cats['bud-mech'].pending, used: cats['bud-mech'].used, rate: cats['bud-mech'].rate, health: cats['bud-mech'].health },
    { spent: 22750, pending: 1200, used: 23950, rate: 92, health: 'warn' },
  );
  assert.deepEqual(
    { spent: cats['bud-elec'].spent, pending: cats['bud-elec'].pending, used: cats['bud-elec'].used, rate: cats['bud-elec'].rate, health: cats['bud-elec'].health },
    { spent: 8000, pending: 1800, used: 9800, rate: 54, health: 'good' },
  );
  assert.equal(cats['bud-algo'].used, 3500);
  assert.equal(cats['bud-algo'].rate, 35);
  assert.equal(cats['bud-hw'].used, 1800);
  assert.equal(cats['bud-hw'].rate, 15);
  assert.equal(cats['bud-print'].used, 1450);
  assert.equal(cats['bud-print'].rate, 29);
  assert.equal(cats['bud-ops'].used, 5820);
  assert.equal(cats['bud-ops'].rate, 65);
  assert.equal(cats['bud-reserve'].used, 0);
  assert.equal(cats['bud-reserve'].rate, 0);
  assert.equal(cats['bud-reserve'].health, 'good');
  // 分类合计与总体一致
  assert.equal(b.categories.reduce((s, c) => s + c.spent, 0), b.spent);
  assert.equal(b.categories.reduce((s, c) => s + c.pending, 0), b.pending);
  assert.equal(b.categories.reduce((s, c) => s + c.amount, 0), b.total);

  // 报销进度
  const reimb = Object.fromEntries(b.reimbursements.map((r) => [r.id, r]));
  assert.equal(reimb['reimb-001'].progress, 45);
  assert.equal(reimb['reimb-002'].progress, 70);
  assert.equal(reimb['reimb-003'].progress, 20);
  assert.equal(reimb['reimb-004'].progress, 20);
  assert.equal(reimb['reimb-005'].progress, 100);
  assert.equal(reimb['reimb-006'].progress, 0);
  assert.equal(reimb['reimb-001'].pending, true);
  assert.equal(reimb['reimb-005'].pending, false);
  assert.equal(reimb['reimb-006'].pending, false);
  // 按 submittedAt 降序
  assert.deepEqual(b.reimbursements.map((r) => r.id), ['reimb-004', 'reimb-003', 'reimb-001', 'reimb-002', 'reimb-005', 'reimb-006']);
  // 流水按 date 降序、id 升序
  assert.equal(b.transactions.length, 14);
  assert.equal(b.transactions[0].id, 'txn-001');
  assert.equal(b.transactions[b.transactions.length - 1].id, 'txn-013');
  const dates = b.transactions.map((t) => t.date);
  assert.deepEqual(dates, [...dates].sort().reverse());
});

test('computeSummary：种子数据项目/加工商/赞助/打印统计为合理值', () => {
  const summary = computeSummary(buildSeedCollections(), { today: TODAY });
  assert.equal(summary.projects.count, 5);
  assert.equal(summary.projects.avgProgress, 56);
  assert.equal(summary.projects.totalBudget, 26500);
  assert.equal(summary.projects.totalSpent, 11300);
  assert.equal(summary.manufacturers.count, 5);
  assert.equal(summary.manufacturers.avgRating, 4.4);
  assert.equal(summary.manufacturers.avgOnTime, 90);
  assert.equal(summary.manufacturers.totalAmount, 61600);
  assert.equal(summary.manufacturers.orderCount, 44);
  assert.equal(summary.sponsors.committed, 36000);
  assert.equal(summary.sponsors.received, 27000);
  assert.equal(summary.sponsors.activeCount, 5);
  assert.equal(summary.sponsors.negotiatingCount, 1);
  assert.equal(summary.sponsors.collectionRate, 75);
  assert.deepEqual(summary.printJobs, {
    items: [],
    total: 0,
    done: 0,
    failed: 0,
    ended: 0,
    printing: 0,
    successRate: 0,
    totalMinutes: 0,
    totalGrams: 0,
  });
  assert.deepEqual(summary.printers, { items: [], total: 0, online: 0, printing: 0 });
});

test('computeSummary：空数据/缺失集合不产生 NaN 或崩溃', () => {
  const empty = computeSummary({});
  assert.equal(empty.team.overall, 0);
  assert.equal(empty.team.teamName, '');
  assert.deepEqual(empty.team.groups, { mechanical: 0, electrical: 0, algorithm: 0, hardware: 0 });
  assert.deepEqual(empty.vehicles, []);
  assert.equal(empty.tasks.total, 0);
  assert.equal(empty.tasks.completionRate, 0);
  assert.equal(empty.budget.total, 0);
  assert.equal(empty.budget.available, 0);
  assert.equal(empty.budget.executionRate, 0);
  assert.equal(empty.budget.health, 'good');
  assert.equal(empty.budget.incomeReceived, 0);
  assert.deepEqual(empty.budget.counts, { total: 0, pendingCount: 0, paidCount: 0, rejectedCount: 0 });
  assert.equal(empty.projects.avgProgress, 0);
  assert.equal(empty.manufacturers.avgRating, 0);
  assert.equal(empty.sponsors.collectionRate, 0);
  assert.equal(empty.printJobs.successRate, 0);
  assert.equal(empty.printers.total, 0);
  assert.equal(JSON.stringify(empty).includes('NaN'), false);
  assert.equal(JSON.stringify(empty).includes('null,"overall"'), false);
});

test('computeSummary：车辆四维取整/夹取、排序与 today 对逾期的敏感性', () => {
  const collections = {
    settings: [{ id: 'team', teamName: 'T', operationsProgress: 50 }],
    vehicles: [
      { id: 'v-b', name: 'B', order: 2, progress: { mechanical: 33.4, electrical: 150, algorithm: -5, hardware: 50.5 } },
      { id: 'v-a', name: 'A', order: 1, progress: { mechanical: 50, electrical: 50, algorithm: 50, hardware: 51 } },
    ],
    tasks: [
      { id: 't1', status: '已完成', dueDate: '2026-12-01', progress: 100 },
      { id: 't2', status: '进行中', dueDate: '2026-12-20', progress: 50 },
      { id: 't3', status: '进行中', dueDate: '2026-12-19', progress: 50 },
      { id: 't4', status: '受阻', dueDate: '', progress: 10 },
      { id: 't5', status: '待开始', dueDate: '2026-12-21', progress: 0 },
    ],
  };
  const s = computeSummary(collections, { today: '2026-12-20' });
  assert.deepEqual(s.vehicles.map((v) => v.id), ['v-a', 'v-b']);
  assert.deepEqual(s.vehicles[1].progress, { mechanical: 33, electrical: 100, algorithm: 0, hardware: 51 });
  assert.equal(s.vehicles[1].overall, 46); // round((33+100+0+51)/4) = 46
  assert.equal(s.vehicles[0].overall, 50); // 50.25 → 50
  assert.equal(s.tasks.overdue, 1); // 仅 t3；已完成/今天/无日期不逾期
  assert.equal(s.tasks.total, 5);
  assert.equal(s.tasks.completionRate, 20);
  const later = computeSummary(collections, { today: '2026-12-21' });
  assert.equal(later.tasks.overdue, 2); // t2 12-20 也逾期
});

test('computeSummary：任务状态/成员负载/工作量为 0 与上限', () => {
  const collections = {
    members: [
      { id: 'm1', name: '甲', order: 1 },
      { id: 'm2', name: '乙', order: 2 },
      { id: 'm3', name: '丙', order: 3 },
    ],
    tasks: [
      { id: 't1', ownerId: 'm1', status: '进行中', progress: 60 },
      { id: 't2', ownerId: 'm1', status: '进行中', progress: 80 },
      { id: 't3', ownerId: 'm1', status: '进行中', progress: 70 },
      { id: 't4', ownerId: 'm1', status: '进行中', progress: 50 },
      { id: 't5', ownerId: 'm1', status: '进行中', progress: 40 },
      { id: 't6', ownerId: 'm1', status: '进行中', progress: 90 },
      { id: 't7', ownerId: 'm1', status: '进行中', progress: 20 },
      { id: 't8', ownerId: 'm1', status: '待验收', progress: 100 },
      { id: 't9', ownerId: 'm2', status: '待开始', progress: 0 },
      { id: 't10', ownerId: 'm2', status: '受阻', progress: 10 },
    ],
  };
  const s = computeSummary(collections, { today: '2026-12-20' });
  const m1 = s.members.find((m) => m.id === 'm1');
  const m2 = s.members.find((m) => m.id === 'm2');
  const m3 = s.members.find((m) => m.id === 'm3');
  // m1: 7 进行中 * 1.5 + 1 待验收 * 1 = 11.5 → workloadPct = min(100, round(11.5/6*100)=192) = 100
  assert.equal(m1.workload, 11.5);
  assert.equal(m1.workloadPct, 100);
  assert.equal(m1.activeCount, 8);
  assert.equal(m1.doneCount, 0);
  assert.equal(m1.avgProgress, 64); // mean(60,80,70,50,40,90,20,100)=63.75→64
  assert.equal(m2.workload, 1.5);
  assert.equal(m2.workloadPct, 25);
  assert.equal(m3.taskCount, 0);
  assert.equal(m3.avgProgress, 0);
  assert.equal(m3.workloadPct, 0);
});

test('computeSummary：预算健康度边界、负数/收入/待报销口径', () => {
  const base = {
    budgets: [
      { id: 'b1', name: 'A', amount: 1000, order: 1 },
      { id: 'b2', name: 'B', amount: 1000, order: 2 },
      { id: 'b3', name: 'C', amount: 0, order: 3 },
    ],
    transactions: [
      { id: 't1', budgetId: 'b1', amount: 850, type: '支出' },
      { id: 't2', budgetId: 'b2', amount: 100, type: '支出' },
      { id: 't3', budgetId: 'b1', amount: 999, type: '收入' },
      { id: 't4', budgetId: 'b1', amount: -500, type: '支出' },
      { id: 't5', budgetId: 'b1', amount: 0, type: '支出' },
    ],
    reimbursements: [
      { id: 'r1', budgetId: 'b2', amount: 50, status: '待审核', submittedAt: '2026-12-10' },
      { id: 'r2', budgetId: 'b2', amount: 500, status: '已批准', submittedAt: '2026-12-11' },
      { id: 'r3', budgetId: 'b1', amount: 300, status: '已打款', submittedAt: '2026-12-12' },
      { id: 'r4', budgetId: 'b1', amount: 400, status: '已驳回', submittedAt: '2026-12-13' },
      { id: 'r5', budgetId: 'b2', amount: 10, status: '审核中', submittedAt: '2026-12-14' },
    ],
  };
  const s = computeSummary(base, { today: '2026-12-20' });
  // spent=950, pending=50+500+10=560, used=1510, total=2000 → rate=76 good；收入不计入 spent
  assert.equal(s.budget.spent, 950);
  assert.equal(s.budget.pending, 560);
  assert.equal(s.budget.used, 1510);
  assert.equal(s.budget.available, 490);
  assert.equal(s.budget.executionRate, 76); // 75.5 → 76
  assert.equal(s.budget.health, 'good');
  assert.equal(s.budget.incomeReceived, 999);
  const c = Object.fromEntries(s.budget.categories.map((x) => [x.id, x]));
  assert.equal(c.b1.spent, 850);
  assert.equal(c.b1.pending, 0);
  assert.equal(c.b1.rate, 85);
  assert.equal(c.b1.health, 'warn');
  assert.equal(c.b2.spent, 100);
  assert.equal(c.b2.pending, 560);
  assert.equal(c.b2.used, 660);
  assert.equal(c.b2.rate, 66);
  assert.equal(c.b2.health, 'good');
  assert.equal(c.b3.rate, 0);
  assert.equal(c.b3.health, 'good');

  // 恰好 100%→over；总体 used > total → over
  const over = computeSummary(
    {
      budgets: [{ id: 'b1', amount: 100 }],
      transactions: [{ id: 't1', budgetId: 'b1', amount: 120, type: '支出' }],
      reimbursements: [],
    },
    { today: '2026-12-20' },
  );
  assert.equal(over.budget.executionRate, 120);
  assert.equal(over.budget.health, 'over');
  assert.equal(over.budget.categories[0].health, 'over');
  assert.equal(over.budget.available, -20);

  const exact = computeSummary(
    {
      budgets: [{ id: 'b1', amount: 100 }],
      transactions: [{ id: 't1', budgetId: 'b1', amount: 100, type: '支出' }],
      reimbursements: [],
    },
    { today: '2026-12-20' },
  );
  assert.equal(exact.budget.health, 'warn'); // used == total, executionRate 100 ≥ 85 且非 used>total
  assert.equal(exact.budget.categories[0].health, 'over'); // 分类 rate>=100 → over
  assert.equal(budgetHealthForRate(99), 'warn');
  assert.equal(budgetHealthForRate(84), 'good');
  assert.equal(budgetHealthForRate(100), 'over');
});

test('computeSummary：项目/赞助/打印任务/打印机细项', () => {
  const collections = {
    projects: [
      { id: 'p1', progress: 10, budget: 100, spent: 20 },
      { id: 'p2', progress: 25, budget: 200, spent: 30 },
    ],
    sponsors: [
      { id: 's1', amount: 100, received: 100, status: '已到账' },
      { id: 's2', amount: 100, received: 0, status: '已结束' },
      { id: 's3', amount: 100, received: 50, status: '洽谈中' },
    ],
    printJobs: [
      { id: 'j1', result: '完成', startedAt: '2026-10-19 12:27', durationMinutes: 46, materialGrams: 58 },
      { id: 'j2', result: '完成', startedAt: '2026-10-20 12:27', durationMinutes: 60, materialGrams: 10.5 },
      { id: 'j3', result: '失败', startedAt: '2026-10-21 12:27', durationMinutes: null, materialGrams: 2 },
      { id: 'j4', result: '已结束', startedAt: '2026-10-22 12:27', durationMinutes: 30, materialGrams: null },
      { id: 'j5', result: '打印中', startedAt: '2026-10-23 12:27', durationMinutes: null, materialGrams: 1.25 },
    ],
    printers: [
      { id: 'prt-b', name: 'X1C-二号机', connected: true, state: 'idle' },
      { id: 'prt-a', name: 'X1C-一号机', connected: true, state: 'printing' },
      { id: 'prt-c', name: 'P1S zqc', connected: false, state: 'offline' },
    ],
  };
  const s = computeSummary(collections, { today: '2026-12-20' });
  assert.equal(s.projects.avgProgress, 18); // round(17.5) = 18
  assert.equal(s.projects.totalBudget, 300);
  assert.equal(s.projects.totalSpent, 50);
  assert.equal(s.sponsors.committed, 300);
  assert.equal(s.sponsors.received, 150);
  assert.equal(s.sponsors.activeCount, 2); // 已结束 不计
  assert.equal(s.sponsors.negotiatingCount, 1);
  assert.equal(s.sponsors.collectionRate, 50);

  assert.equal(s.printJobs.total, 5);
  assert.equal(s.printJobs.done, 2);
  assert.equal(s.printJobs.failed, 1);
  assert.equal(s.printJobs.ended, 1);
  assert.equal(s.printJobs.printing, 1);
  assert.equal(s.printJobs.successRate, 50); // 2/(2+1+1)=50，打印中不计入分母
  assert.equal(s.printJobs.totalMinutes, 136);
  assert.equal(s.printJobs.totalGrams, 71.75);
  assert.deepEqual(s.printJobs.items.map((j) => j.id), ['j5', 'j4', 'j3', 'j2', 'j1']); // startedAt 降序

  assert.equal(s.printers.total, 3);
  assert.equal(s.printers.online, 2);
  assert.equal(s.printers.printing, 1);
  // 与前端 domain.js 一致：localeCompare（中文按拼音，二号机在一号机之前）
  assert.deepEqual(s.printers.items.map((p) => p.name), ['P1S zqc', 'X1C-二号机', 'X1C-一号机']);

  // 仅“打印中”时成功率分母为 0 → 0；分母为 0 的空数据也已覆盖
  const onlyPrinting = computeSummary({ printJobs: [{ id: 'x', result: '打印中', startedAt: '2026-10-23 12:27' }] });
  assert.equal(onlyPrinting.printJobs.successRate, 0);
  const zeroCommitted = computeSummary({ sponsors: [{ id: 's', amount: 0, received: 0, status: '洽谈中' }] });
  assert.equal(zeroCommitted.sponsors.collectionRate, 0);
});

test('domain 辅助函数：normalizeProgress / vehicleOverall / reimbursementProgress', () => {
  assert.deepEqual(normalizeProgress({ mechanical: 86.4, electrical: 78.6, algorithm: '64', hardware: 200 }), {
    mechanical: 86,
    electrical: 79,
    algorithm: 64,
    hardware: 100,
  });
  assert.deepEqual(normalizeProgress(null), { mechanical: 0, electrical: 0, algorithm: 0, hardware: 0 });
  assert.equal(vehicleOverall({ mechanical: 86, electrical: 78, algorithm: 64, hardware: 72 }), 75);
  assert.equal(reimbursementProgress('审核中'), 45);
  assert.equal(reimbursementProgress('未知状态'), 0);
});

test('domain：四维进度 100% 自动标记为正式在编，未达 100% 无在编状态', () => {
  const summary = computeSummary({
    vehicles: [
      { id: 'v-full', progress: { mechanical: 100, electrical: 100, algorithm: 100, hardware: 100 } },
      { id: 'v-half', progress: { mechanical: 50, electrical: 50, algorithm: 50, hardware: 50 } },
      { id: 'v-maint', progress: { mechanical: 100, electrical: 100, algorithm: 100, hardware: 100 }, commissioned: true, commissionedAt: '2026-12-01', serviceStatus: '维护中' },
      { id: 'v-retired', progress: { mechanical: 20, electrical: 20, algorithm: 20, hardware: 20 }, commissioned: true, serviceStatus: '退役' },
    ],
  });
  const byId = Object.fromEntries(summary.vehicles.map((v) => [v.id, v]));
  assert.equal(byId['v-full'].overall, 100);
  assert.equal(byId['v-full'].commissioned, true);
  assert.equal(byId['v-full'].serviceStatus, '待命中');
  assert.equal(byId['v-half'].commissioned, false);
  assert.equal(byId['v-half'].serviceStatus, '');
  assert.equal(byId['v-maint'].serviceStatus, '维护中');
  assert.equal(byId['v-retired'].commissioned, true);
  assert.equal(byId['v-retired'].serviceStatus, '退役');
});
