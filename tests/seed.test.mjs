import test from 'node:test';
import assert from 'node:assert/strict';
import { buildSeedCollections, buildSeedRecords, SEED_UPDATED_AT } from '../src/seed.mjs';
import { COLLECTIONS } from '../src/util.mjs';

const seed = buildSeedCollections();

test('种子：集合数量与 id 完整', () => {
  assert.deepEqual(Object.keys(seed), [...COLLECTIONS]);
  assert.equal(seed.settings.length, 1);
  assert.equal(seed.vehicles.length, 5);
  assert.equal(seed.members.length, 9);
  assert.equal(seed.tasks.length, 20);
  assert.equal(seed.budgets.length, 7);
  assert.equal(seed.transactions.length, 14);
  assert.equal(seed.reimbursements.length, 6);
  assert.equal(seed.projects.length, 5);
  assert.equal(seed.manufacturers.length, 5);
  assert.equal(seed.sponsors.length, 5);
  assert.deepEqual(seed.printJobs, []);
  assert.deepEqual(seed.printers, []);
});

test('种子：settings 与 5 台车符合契约', () => {
  const team = seed.settings[0];
  assert.equal(team.id, 'team');
  assert.equal(team.teamName, 'RM 战情台');
  assert.equal(team.season, '2027 赛季');
  assert.equal(team.operationsProgress, 58);
  assert.equal(team.goal, '区域赛 · 八强');
  assert.ok(team.motto.length > 0);

  assert.deepEqual(seed.vehicles.map((v) => v.id), ['veh-hero', 'veh-infantry', 'veh-sentry', 'veh-engineer', 'veh-air']);
  assert.deepEqual(seed.vehicles.map((v) => v.code), ['01', '02', '03', '04', '05']);
  assert.deepEqual(seed.vehicles.map((v) => v.type), ['英雄', '步兵', '哨兵', '工程', '空中']);
  assert.deepEqual(seed.vehicles.map((v) => v.blueprint), ['hero', 'infantry', 'sentry', 'engineer', 'air']);
  const memberIds = new Set(seed.members.map((m) => m.id));
  for (const vehicle of seed.vehicles) {
    assert.ok(memberIds.has(vehicle.ownerId), `${vehicle.id} 的 ownerId 必须有效`);
    assert.match(vehicle.dueDate, /^\d{4}-\d{2}-\d{2}$/);
    for (const dim of ['mechanical', 'electrical', 'algorithm', 'hardware']) {
      assert.ok(Number.isInteger(vehicle.progress[dim]) && vehicle.progress[dim] >= 0 && vehicle.progress[dim] <= 100);
    }
    assert.ok(vehicle.description.length > 0);
  }
});

test('种子：9 名队员幂等字段与顺序', () => {
  assert.deepEqual(seed.members.map((m) => m.id), [
    'mem-chen',
    'mem-wang',
    'mem-yang',
    'mem-lin',
    'mem-liu',
    'mem-zhou',
    'mem-su',
    'mem-zhao',
    'mem-shen',
  ]);
  assert.deepEqual(seed.members.map((m) => m.order), [1, 2, 3, 4, 5, 6, 7, 8, 9]);
  const byId = Object.fromEntries(seed.members.map((m) => [m.id, m]));
  assert.equal(byId['mem-chen'].name, '陈昊');
  assert.equal(byId['mem-chen'].role, '机械组长');
  assert.equal(byId['mem-wang'].name, '王子昕');
  assert.equal(byId['mem-wang'].studentId, 'B25050807');
  assert.equal(byId['mem-yang'].name, '杨杰');
  assert.equal(byId['mem-yang'].studentId, 'B22090422');
  assert.equal(byId['mem-lin'].name, '林可');
  assert.equal(byId['mem-lin'].role, '电控组长');
  assert.equal(byId['mem-liu'].name, '刘阳');
  assert.equal(byId['mem-liu'].studentId, 'P25000709');
  assert.equal(byId['mem-zhou'].name, '周予安');
  assert.equal(byId['mem-zhou'].role, '算法组长');
  assert.equal(byId['mem-su'].name, '苏晚');
  assert.equal(byId['mem-zhao'].name, '赵一鸣');
  assert.equal(byId['mem-zhao'].role, '硬件组长');
  assert.equal(byId['mem-shen'].name, '沈星');
  assert.ok(byId['mem-shen'].role.includes('队长'));
  const groups = new Set(seed.members.map((m) => m.group));
  assert.deepEqual([...groups].sort(), ['机械', '电控', '算法', '硬件', '运营'].sort());
  for (const m of seed.members) {
    for (const key of ['id', 'name', 'studentId', 'group', 'role', 'status', 'order', 'skills', 'contact', 'note']) {
      assert.ok(key in m, `${m.id} 缺少字段 ${key}`);
    }
    assert.ok(['在队', '休假', '离队'].includes(m.status));
  }
});

test('种子：20 条任务覆盖 5 状态 × 5 组别，引用与日期有效', () => {
  assert.equal(seed.tasks.length, 20);
  const memberIds = new Set(seed.members.map((m) => m.id));
  const vehicleIds = new Set(seed.vehicles.map((v) => v.id));
  assert.equal(new Set(seed.tasks.map((t) => t.id)).size, 20);
  const statusCount = {};
  const categoryCount = {};
  for (const t of seed.tasks) {
    statusCount[t.status] = (statusCount[t.status] || 0) + 1;
    categoryCount[t.category] = (categoryCount[t.category] || 0) + 1;
    assert.equal(t.group, t.category);
    assert.ok(memberIds.has(t.ownerId), `${t.id} ownerId 无效`);
    assert.ok(t.vehicleId === '' || vehicleIds.has(t.vehicleId), `${t.id} vehicleId 无效`);
    assert.ok(['高', '中', '低'].includes(t.priority));
    assert.ok(Number.isInteger(t.progress) && t.progress >= 0 && t.progress <= 100);
    assert.match(t.dueDate, /^2026-12-\d{2}$|^2027-0[12]-\d{2}$/, `${t.id} 截止日期应在 2026-12 至 2027-02 之间`);
    assert.ok(t.title.length > 0);
    assert.ok(t.description.length > 0);
  }
  assert.deepEqual(Object.keys(statusCount).sort(), ['已完成', '待开始', '待验收', '进行中', '受阻'].sort());
  assert.deepEqual(Object.keys(categoryCount).sort(), ['机械', '电控', '算法', '硬件', '运营'].sort());
  assert.equal(statusCount['进行中'], 8);
  assert.equal(statusCount['已完成'], 5);
  assert.equal(statusCount['受阻'], 2);
});

test('种子：预算分类与流水金额自洽', () => {
  const expected = [
    ['bud-mech', '机械加工', 26000],
    ['bud-elec', '电控元件', 18000],
    ['bud-algo', '算法与算力', 10000],
    ['bud-hw', '硬件耗材', 12000],
    ['bud-print', '打印耗材', 5000],
    ['bud-ops', '运营与差旅', 9000],
    ['bud-reserve', '备用金', 6000],
  ];
  assert.deepEqual(seed.budgets.map((b) => [b.id, b.name, b.amount]), expected);
  assert.deepEqual(seed.budgets.map((b) => b.order), [1, 2, 3, 4, 5, 6, 7]);
  assert.equal(seed.budgets.reduce((s, b) => s + b.amount, 0), 86000);

  const expenses = seed.transactions.filter((t) => t.type === '支出');
  const incomes = seed.transactions.filter((t) => t.type === '收入');
  assert.equal(expenses.length, 12);
  assert.equal(incomes.length, 2);
  assert.deepEqual(incomes.map((t) => t.amount).sort((a, b) => a - b), [8000, 15000]);
  assert.equal(expenses.reduce((s, t) => s + t.amount, 0), 41820);
  const mechSpent = expenses.filter((t) => t.budgetId === 'bud-mech').reduce((s, t) => s + t.amount, 0);
  assert.equal(mechSpent, 22750);
  const budgetIds = new Set(seed.budgets.map((b) => b.id));
  const memberIds = new Set(seed.members.map((m) => m.id));
  const vehicleIds = new Set(seed.vehicles.map((v) => v.id));
  for (const t of expenses) {
    assert.ok(budgetIds.has(t.budgetId), `${t.id} budgetId 无效`);
    assert.ok(memberIds.has(t.handlerId), `${t.id} handlerId 无效`);
    assert.ok(t.vehicleId === '' || vehicleIds.has(t.vehicleId));
    assert.match(t.date, /^\d{4}-\d{2}-\d{2}$/);
    assert.ok(t.amount > 0);
  }
  for (const t of incomes) {
    assert.equal(t.budgetId, '');
    assert.ok(t.amount > 0);
  }
  // 报告样式的流水示例字段保留
  const txn001 = seed.transactions.find((t) => t.id === 'txn-001');
  assert.equal(txn001.title, '英雄底盘 CNC 加工（首批）');
  assert.equal(txn001.amount, 6800);
  assert.equal(txn001.budgetId, 'bud-mech');
  assert.equal(txn001.date, '2026-12-18');
  assert.equal(txn001.handlerId, 'mem-chen');
  assert.equal(txn001.vehicleId, 'veh-hero');
});

test('种子：6 张报销单、在途 4500、已打款 3600 联动流水', () => {
  assert.equal(seed.reimbursements.length, 6);
  const pendingStatuses = new Set(['待审核', '审核中', '已批准']);
  const pending = seed.reimbursements.filter((r) => pendingStatuses.has(r.status));
  assert.equal(pending.length, 4);
  assert.equal(pending.reduce((s, r) => s + r.amount, 0), 4500);
  const byStatus = {};
  for (const r of seed.reimbursements) byStatus[r.status] = (byStatus[r.status] || []).concat(r);
  assert.equal(byStatus['审核中'][0].amount, 1200);
  assert.equal(byStatus['已批准'][0].amount, 1800);
  assert.deepEqual(byStatus['待审核'].map((r) => r.amount).sort((a, b) => a - b), [600, 900]);
  assert.equal(byStatus['已打款'].length, 1);
  assert.equal(byStatus['已打款'][0].amount, 3600);
  assert.equal(byStatus['已驳回'].length, 1);

  const paid = byStatus['已打款'][0];
  const linked = seed.transactions.find((t) => t.id === `reimb-${paid.id}`);
  assert.ok(linked, '已打款报销单必须有联动流水 id = reimb-<报销单id>');
  assert.equal(linked.title, `报销 · ${paid.title}`);
  assert.equal(linked.amount, paid.amount);
  assert.equal(linked.type, '支出');
  assert.equal(linked.budgetId, paid.budgetId);
  assert.equal(linked.date, paid.paidAt);
  assert.equal(linked.handlerId, paid.applicantId);
  assert.equal(linked.vehicleId, '');

  const memberIds = new Set(seed.members.map((m) => m.id));
  const budgetIds = new Set(seed.budgets.map((b) => b.id));
  for (const r of seed.reimbursements) {
    assert.ok(memberIds.has(r.applicantId));
    assert.ok(budgetIds.has(r.budgetId));
    assert.ok(Number.isInteger(r.invoiceCount) && r.invoiceCount >= 1);
    assert.match(r.submittedAt, /^\d{4}-\d{2}-\d{2}$/);
    assert.ok(['待审核', '审核中', '已批准', '已打款', '已驳回'].includes(r.status));
  }
  const reimb001 = seed.reimbursements.find((r) => r.id === 'reimb-001');
  assert.equal(reimb001.title, '英雄云台 CNC 加急件');
  assert.equal(reimb001.amount, 1200);
  assert.equal(reimb001.status, '审核中');
});

test('种子：项目/加工商/赞助商字段完整且金额自洽', () => {
  const memberIds = new Set(seed.members.map((m) => m.id));
  for (const p of seed.projects) {
    assert.ok(memberIds.has(p.ownerId));
    assert.ok(['规划中', '进行中', '待验收', '已完成', '已暂停'].includes(p.status));
    assert.ok(Number.isInteger(p.progress) && p.progress >= 0 && p.progress <= 100);
    assert.ok(p.spent <= p.budget, `${p.id} spent 不应超过 budget`);
    assert.ok(p.description.length > 0);
    assert.match(p.dueDate, /^\d{4}-\d{2}-\d{2}$/);
  }
  assert.equal(seed.projects[0].name, '飞镖系统预研');
  assert.equal(seed.projects[0].budget, 8000);
  assert.equal(seed.projects[0].spent, 2600);

  for (const m of seed.manufacturers) {
    assert.ok(['核心合作', '合作中', '观察中', '暂停合作'].includes(m.status));
    assert.ok(m.rating > 0 && m.rating <= 5);
    assert.ok(m.onTimeRate >= 0 && m.onTimeRate <= 100);
    assert.ok(m.leadTimeDays > 0);
    assert.ok(m.orderCount > 0);
    assert.ok(m.totalAmount > 0);
    assert.ok(m.processes.length > 0);
  }
  assert.equal(seed.manufacturers[0].name, '星轨精密制造');
  assert.equal(seed.manufacturers[0].rating, 4.8);
  assert.equal(seed.manufacturers[0].phone, '138****5621');

  const cashIncome = seed.transactions
    .filter((t) => t.type === '收入')
    .reduce((s, t) => s + t.amount, 0);
  const sponsorCashReceived = seed.sponsors
    .filter((s) => s.type === '现金')
    .reduce((s, t) => s + t.received, 0);
  assert.equal(sponsorCashReceived, cashIncome, '现金赞助到账应与收入流水一致');
  assert.equal(seed.sponsors[0].name, '星轨精密');
  assert.equal(seed.sponsors[0].amount, 15000);
  assert.equal(seed.sponsors[0].received, 15000);
  assert.equal(seed.sponsors[0].status, '已到账');
  for (const s of seed.sponsors) {
    assert.ok(['现金', '物资', '技术'].includes(s.type));
    assert.ok(['洽谈中', '已签约', '部分到账', '已到账', '已结束'].includes(s.status));
    assert.ok(s.received <= s.amount);
    assert.ok(s.benefits.length > 0);
  }
  assert.equal(seed.sponsors.filter((s) => s.status === '洽谈中').length, 1);
});

test('种子：记录包 updatedAt 固定旧时间、dirty=1、无密钥字段', () => {
  const records = buildSeedRecords();
  assert.equal(records.length, 77);
  assert.ok(records.every((r) => r.updatedAt === SEED_UPDATED_AT));
  assert.equal(SEED_UPDATED_AT, '2026-01-01T00:00:00.000Z');
  assert.ok(records.every((r) => r.deleted === false));
  const serialized = JSON.stringify(records).toLowerCase();
  for (const forbidden of ['access_code', 'accesscode', 'app_secret', 'appsecret', 'password', 'token']) {
    assert.equal(serialized.includes(forbidden), false, `种子数据不应包含 ${forbidden}`);
  }
});

test('种子：车辆预算 / 标准件与加工件清单 / 整批报价 / 优质供应商收藏', () => {
  const mfrIds = new Set(seed.manufacturers.map((m) => m.id));
  for (const vehicle of seed.vehicles) {
    assert.ok(Number.isFinite(vehicle.budget) && vehicle.budget >= 0, `${vehicle.id} budget 无效`);
    for (const field of ['standardParts', 'machinedParts']) {
      assert.ok(Array.isArray(vehicle[field]), `${vehicle.id} ${field} 应为数组`);
      for (const part of vehicle[field]) {
        assert.ok(part.id && part.name, `${vehicle.id} 零件缺少 id/name`);
        assert.ok(Number.isInteger(part.qty) && part.qty >= 1, `${vehicle.id} ${part.id} qty 无效`);
        assert.ok(Number.isFinite(part.unitPrice) && part.unitPrice >= 0, `${vehicle.id} ${part.id} 单价无效`);
        assert.ok(part.supplierId === '' || mfrIds.has(part.supplierId), `${vehicle.id} ${part.id} supplierId 无效`);
      }
    }
    assert.ok(Number.isFinite(vehicle.batchQuoteTotal) && vehicle.batchQuoteTotal >= 0);
  }
  const hero = seed.vehicles.find((v) => v.id === 'veh-hero');
  assert.ok(hero.standardParts.length >= 1 && hero.machinedParts.length >= 1);
  assert.ok(hero.batchQuoteTotal > 0);
  assert.ok(seed.manufacturers.filter((m) => m.favorite === true).length >= 1);
  for (const mfr of seed.manufacturers) assert.equal(typeof mfr.favorite, 'boolean');
});
