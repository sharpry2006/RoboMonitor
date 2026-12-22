import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ALERT_LEVEL_META, buildAlerts, buildFleetQuoteText, buildProcurementCSV, buildTeamReport, fleetProcurement,
} from '../web/js/insights.js';

const TODAY = '2026-12-20';

function fixture() {
  return {
    settings: [{ id: 'team', teamName: '测试战队', season: '2027 赛季', operationsProgress: 58, goal: '区域赛 · 八强', motto: '稳' }],
    vehicles: [
      {
        id: 'veh-hero', name: '英雄 H1', code: '01', type: '英雄', status: '联调中',
        dueDate: '2026-12-24', order: 1, budget: 1000,
        progress: { mechanical: 50, electrical: 50, algorithm: 50, hardware: 50 },
        standardParts: [
          { id: 'p1', name: '电机,A', spec: 'M3508', qty: 2, unitPrice: 100, supplierId: 'mfr-1', supplierName: '', link: '', note: '备件' },
        ],
        machinedParts: [
          { id: 'p2', name: '云台底板', spec: '6061-T6', qty: 1, unitPrice: 300, supplierId: 'mfr-2', supplierName: '', link: '', note: '' },
        ],
        batchQuoteTotal: 250, batchQuoteNote: '整批议价',
      },
      {
        id: 'veh-full', name: '英雄 H1 正式机', code: 'H1F', type: '英雄', status: '已完成',
        dueDate: '2027-01-10', order: 2, budget: 5000,
        progress: { mechanical: 100, electrical: 100, algorithm: 100, hardware: 100 },
        commissioned: true, commissionedAt: '2026-12-10', serviceStatus: '维护中',
        standardParts: [
          { id: 'p3', name: '轴承', spec: '6805', qty: 1, unitPrice: 50, supplierId: 'mfr-1', supplierName: '', link: '', note: '' },
        ],
        machinedParts: [],
        batchQuoteTotal: 0, batchQuoteNote: '',
      },
    ],
    tasks: [
      { id: 't1', title: '逾期任务', vehicleId: 'veh-hero', category: '机械', ownerId: 'm1', status: '进行中', priority: '高', progress: 30, dueDate: '2026-12-15', description: '' },
      { id: 't2', title: '今天截止', vehicleId: 'veh-hero', category: '电控', ownerId: 'm1', status: '进行中', priority: '中', progress: 50, dueDate: TODAY, description: '' },
      { id: 't3', title: '待验收任务', vehicleId: '', category: '算法', ownerId: 'm1', status: '待验收', priority: '中', progress: 90, dueDate: '2026-12-28', description: '' },
      { id: 't4', title: '受阻任务', vehicleId: '', category: '硬件', ownerId: 'm1', status: '受阻', priority: '高', progress: 10, dueDate: '2026-12-30', description: '' },
      { id: 't5', title: '已完成任务', vehicleId: '', category: '机械', ownerId: 'm1', status: '已完成', priority: '低', progress: 100, dueDate: '2026-12-01', description: '' },
    ],
    members: [{ id: 'm1', name: '张三', group: '机械', role: '组员', status: '在队', order: 1 }],
    budgets: [{ id: 'b1', name: '机械加工', amount: 100, order: 1, note: '' }],
    transactions: [
      { id: 'tx1', title: '采购', amount: 1100, type: '支出', budgetId: 'b1', date: '2026-12-18', handlerId: 'm1', vehicleId: 'veh-hero', note: '' },
    ],
    reimbursements: [
      { id: 'r1', title: '加急件', applicantId: 'm1', amount: 200, budgetId: 'b1', status: '审核中', submittedAt: '2026-12-17', invoiceCount: 1, note: '' },
    ],
    projects: [
      { id: 'prj1', name: '飞镖系统', ownerId: 'm1', status: '进行中', progress: 40, budget: 8000, spent: 2000, dueDate: '2026-12-25', description: '' },
    ],
    manufacturers: [
      { id: 'mfr-1', name: '星轨精密', processes: 'CNC', rating: 4.8, onTimeRate: 96, leadTimeDays: 5, status: '核心合作', orderCount: 2, totalAmount: 1000, favorite: true },
      { id: 'mfr-2', name: '锐锋钣金', processes: '钣金', rating: 4.5, onTimeRate: 90, leadTimeDays: 4, status: '合作中', orderCount: 1, totalAmount: 500, favorite: false },
    ],
    sponsors: [
      { id: 'sp1', name: '赞助A', type: '现金', amount: 1000, received: 200, status: '已签约', dueDate: '2027-01-05', contact: '王', benefits: 'LOGO', signedAt: '2026-11-01', note: '' },
    ],
    printJobs: [
      { id: 'j1', printerName: 'X1C', taskName: '支架', result: '失败', startedAt: '2026-12-18 10:00', durationMinutes: 30, materialGrams: 20 },
    ],
    printers: [
      { id: 'p-1', name: 'X1C', model: 'X1C', connected: false, state: 'offline', stateLabel: '离线', taskName: '', percentage: 0, remainingMinutes: 0, issues: [], lastSeen: '' },
    ],
  };
}

test('insights：ALERT_LEVEL_META 包含四个等级', () => {
  assert.deepEqual(Object.keys(ALERT_LEVEL_META), ['danger', 'warning', 'info', 'success']);
  for (const meta of Object.values(ALERT_LEVEL_META)) {
    assert.ok(meta.label && meta.icon && Number.isInteger(meta.order));
  }
});

test('insights：buildAlerts 汇总任务/财务/车辆/维护/打印/赞助/项目提醒', () => {
  const data = fixture();
  const alerts = buildAlerts(data, null, { today: TODAY, now: new Date('2026-12-20T08:00:00Z') });
  const ids = new Set(alerts.items.map((item) => item.id));
  for (const id of [
    'tasks-overdue', 'tasks-due-today', 'tasks-review', 'tasks-blocked',
    'budget-over', 'budget-cat-over', 'reimburse-pending',
    'vehicles-maintenance', 'vehicle-due-veh-hero', 'vehicle-budget-over-veh-hero',
    'printers-offline', 'printers-failed', 'sponsor-due-sp1', 'project-due-prj1',
  ]) {
    assert.ok(ids.has(id), `缺少提醒 ${id}，实际：${[...ids].join(', ')}`);
  }
  const overdue = alerts.items.find((item) => item.id === 'tasks-overdue');
  assert.equal(overdue.level, 'danger');
  assert.equal(overdue.category, 'tasks');
  assert.deepEqual(overdue.action, { type: 'route', route: 'progress', query: {} });
  const maintenance = alerts.items.find((item) => item.id === 'vehicles-maintenance');
  assert.equal(maintenance.action.route, 'maintenance');
  assert.equal(maintenance.action.query.status, '维护中');
  const project = alerts.items.find((item) => item.id === 'project-due-prj1');
  assert.deepEqual(project.action, { type: 'form', collection: 'projects', id: 'prj1' });
  assert.ok(alerts.counts.danger >= 2);
  assert.ok(alerts.counts.warning >= 4);
  assert.equal(alerts.counts.total, alerts.items.length);
  // 排序：danger 在前
  const levels = alerts.items.map((item) => ALERT_LEVEL_META[item.level].order);
  assert.deepEqual(levels, [...levels].sort((a, b) => a - b));
});

test('insights：buildAlerts 空数据安全且支持同步错误', () => {
  const empty = buildAlerts({}, null, { today: TODAY });
  assert.deepEqual(empty.items, []);
  assert.equal(empty.counts.total, 0);
  const withSync = buildAlerts(fixture(), null, { today: TODAY, status: { sync: { lastError: '连接被拒绝' } } });
  const sync = withSync.items.find((item) => item.id === 'sync-error');
  assert.ok(sync && sync.category === 'sync' && sync.detail.includes('连接被拒绝'));
});

test('insights：fleetProcurement 合并全车队零件并按供应商分组', () => {
  const fleet = fleetProcurement(fixture());
  assert.equal(fleet.vehicles.length, 2);
  assert.equal(fleet.itemCount + 0, fleet.groups.reduce((s, g) => s + g.items.length, 0));
  assert.equal(fleet.totalStandard, 250);
  assert.equal(fleet.totalMachined, 300);
  assert.equal(fleet.total, 550);
  assert.equal(fleet.qty, 4);
  assert.equal(fleet.quotedTotal, 300); // 250 + 50
  assert.equal(fleet.savings, 250);
  assert.equal(fleet.vehiclesWithParts, 2);
  assert.equal(fleet.quotedVehicles, 1);
  assert.equal(fleet.favoriteCount, 1);
  // 收藏供应商优先
  assert.equal(fleet.groups[0].name, '星轨精密');
  assert.equal(fleet.groups[0].favorite, true);
  assert.equal(fleet.groups[0].total, 250);
  assert.equal(fleet.groups[0].items.length, 2);
  assert.equal(fleet.groups[0].vehicleIds.length, 2);
  assert.equal(fleet.groups[1].name, '锐锋钣金');
  assert.equal(fleet.groups[1].total, 300);
  const heroRow = fleet.vehicles.find((row) => row.id === 'veh-hero');
  assert.equal(heroRow.budget, 1000);
  assert.equal(heroRow.spent, 1100);
  assert.equal(heroRow.remaining, -100);
  assert.equal(heroRow.count, 2);
});

test('insights：buildProcurementCSV 含 BOM、表头、转义与全部零件', () => {
  const csv = buildProcurementCSV(fixture());
  assert.ok(csv.startsWith('\uFEFF车辆,车号,类型,名称,规格,数量,单价,小计,供应商/加工商,优质收藏,链接,备注'));
  const lines = csv.trim().split(/\r\n/);
  assert.equal(lines.length, 4); // 表头 + 3 个零件
  assert.ok(csv.includes('"电机,A"'), '含逗号的名称应被引号包裹');
  assert.ok(csv.includes('英雄 H1 正式机'));
  assert.ok(csv.includes('星轨精密'));
  assert.ok(csv.includes(',是,'));
});

test('insights：buildFleetQuoteText 按供应商分组生成询价文本', () => {
  const text = buildFleetQuoteText(fixture(), { today: TODAY });
  assert.ok(text.includes('全车队采购询价单'));
  assert.ok(text.includes('★ 星轨精密'));
  assert.ok(text.includes('英雄 H1 正式机'));
  assert.ok(text.includes('锐锋钣金'));
  assert.ok(text.includes('整批议价'));
  assert.ok(text.includes('¥250'));
});

test('insights：buildTeamReport 生成完整 Markdown 战报', () => {
  const report = buildTeamReport(fixture(), null, { today: TODAY, now: new Date('2026-12-20T08:05:00') });
  for (const part of [
    '# RoboMonitor · 队伍战报（2026-12-20）',
    '## 一、队伍概览',
    '## 二、车辆进度',
    '英雄 H1',
    '正式在编 · 维护中',
    '## 三、任务',
    '## 四、预算与报销',
    '## 五、采购与报价',
    '星轨精密',
    '## 六、在编车辆维护',
    '## 七、打印机',
    '## 八、赞助与项目',
    '## 九、待关注提醒',
    '逾期任务',
  ]) {
    assert.ok(report.includes(part), `战报缺少：${part}`);
  }
  const emptyReport = buildTeamReport({}, undefined, { today: TODAY });
  assert.ok(emptyReport.includes('暂无车辆'));
  assert.ok(emptyReport.includes('暂无需要关注的提醒'));
});
