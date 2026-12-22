// All-in-One 平台洞察纯函数：提醒中心、队伍战报、全车队采购汇总与 CSV（零依赖，可在 Node 与浏览器直接 import）
import { computeSummary } from './domain.js';
import {
  byOrderThenId, fmtDate, fmtMoney, fmtNumber, num, round, todayISO,
} from './utils.js';
import {
  SERVICE_STATUS_META, VEHICLE_SERVICE_STATUSES, partsSummary, quoteText, resolvePartSupplier, vehicleFinance,
  vehicleOverall,
} from './vehicle-model.js';

export const ALERT_LEVEL_META = {
  danger: { label: '紧急', tone: 'danger', icon: 'alert', order: 0 },
  warning: { label: '关注', tone: 'warning', icon: 'bell', order: 1 },
  info: { label: '提示', tone: 'info', icon: 'info', order: 2 },
  success: { label: '正常', tone: 'success', icon: 'checkCircle', order: 3 },
};

const ALERT_CATEGORY_LABEL = {
  tasks: '任务',
  finance: '财务',
  vehicles: '车辆',
  maintenance: '维护',
  printers: '打印',
  sponsors: '赞助',
  projects: '项目',
  sync: '同步',
};

function asArray(value) {
  return Array.isArray(value) ? value : [];
}

function asObject(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function normalizeData(collections) {
  const data = asObject(collections);
  const out = {};
  for (const key of ['settings', 'vehicles', 'tasks', 'members', 'budgets', 'transactions', 'reimbursements', 'projects', 'manufacturers', 'sponsors', 'printJobs', 'printers']) {
    out[key] = asArray(data[key]).filter((item) => item && typeof item === 'object' && item.deleted !== true);
  }
  return out;
}

function money2(value) {
  return fmtMoney(value, { decimals: true });
}

function shiftDate(ymd, days) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(ymd || ''));
  if (!m) return '';
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  if (Number.isNaN(d.getTime())) return '';
  d.setUTCDate(d.getUTCDate() + days);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
}

function ymdDiff(from, to) {
  const a = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(from || ''));
  const b = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(to || ''));
  if (!a || !b) return null;
  const t1 = Date.UTC(Number(a[1]), Number(a[2]) - 1, Number(a[3]));
  const t2 = Date.UTC(Number(b[1]), Number(b[2]) - 1, Number(b[3]));
  return Math.round((t1 - t2) / 86400000);
}

function vehicleCommissioned(vehicle, overall) {
  return vehicle?.commissioned === true || num(overall) >= 100;
}

function vehicleServiceStatus(vehicle) {
  return VEHICLE_SERVICE_STATUSES.includes(vehicle?.serviceStatus) ? vehicle.serviceStatus : '待命中';
}

/* --------------------------------------------------------------------------
   1. 提醒中心
   -------------------------------------------------------------------------- */

export function buildAlerts(collections = {}, summary = null, options = {}) {
  const data = normalizeData(collections);
  const opts = asObject(options);
  const today = typeof opts.today === 'string' && opts.today ? opts.today : todayISO();
  const now = opts.now instanceof Date ? opts.now : new Date();
  const sum = summary && typeof summary === 'object' ? summary : computeSummary(data, { today });
  const items = [];

  const push = (item) => {
    if (!item || !item.id) return;
    items.push({ level: 'info', category: 'tasks', icon: 'info', ...item });
  };

  /* ---- 任务 ---- */
  const openTasks = data.tasks.filter((task) => task.status !== '已完成');
  const overdueTasks = openTasks.filter((task) => /^\d{4}-\d{2}-\d{2}$/.test(String(task.dueDate || '')) && task.dueDate < today)
    .sort((a, b) => String(a.dueDate).localeCompare(String(b.dueDate)));
  if (overdueTasks.length) {
    const first = overdueTasks[0];
    const days = Math.max(1, Math.abs(ymdDiff(first.dueDate, today) ?? 1));
    push({
      id: 'tasks-overdue', level: 'danger', category: 'tasks', icon: 'clock',
      title: `${overdueTasks.length} 项任务已逾期`,
      detail: `最早：${first.title || '未命名任务'}（逾期 ${days} 天）${overdueTasks.length > 1 ? ` 等 ${overdueTasks.length} 项` : ''}`,
      action: { type: 'route', route: 'progress', query: {} },
    });
  }
  const dueToday = openTasks.filter((task) => String(task.dueDate || '') === today);
  if (dueToday.length) {
    push({
      id: 'tasks-due-today', level: 'warning', category: 'tasks', icon: 'calendar',
      title: `${dueToday.length} 项任务今天截止`,
      detail: dueToday.slice(0, 2).map((t) => t.title || '未命名任务').join('、') + (dueToday.length > 2 ? ' 等' : ''),
      action: { type: 'route', route: 'progress', query: {} },
    });
  }
  const soon = openTasks.filter((task) => {
    const d = ymdDiff(task.dueDate, today);
    return d !== null && d > 0 && d <= 3;
  });
  if (soon.length) {
    push({
      id: 'tasks-due-soon', level: 'info', category: 'tasks', icon: 'calendar',
      title: `${soon.length} 项任务 3 天内截止`,
      detail: soon.slice(0, 2).map((t) => `${t.title || '未命名任务'}（${t.dueDate}）`).join('、') + (soon.length > 2 ? ' 等' : ''),
      action: { type: 'route', route: 'progress', query: {} },
    });
  }
  const reviewing = data.tasks.filter((task) => task.status === '待验收');
  if (reviewing.length) {
    push({
      id: 'tasks-review', level: 'info', category: 'tasks', icon: 'checkCircle',
      title: `${reviewing.length} 项任务待验收`,
      detail: reviewing.slice(0, 2).map((t) => t.title || '未命名任务').join('、') + (reviewing.length > 2 ? ' 等' : ''),
      action: { type: 'route', route: 'progress', query: {} },
    });
  }
  const blocked = data.tasks.filter((task) => task.status === '受阻');
  if (blocked.length) {
    push({
      id: 'tasks-blocked', level: 'warning', category: 'tasks', icon: 'alert',
      title: `${blocked.length} 项任务受阻`,
      detail: blocked.slice(0, 2).map((t) => t.title || '未命名任务').join('、') + (blocked.length > 2 ? ' 等' : ''),
      action: { type: 'route', route: 'progress', query: {} },
    });
  }

  /* ---- 财务 / 报销 ---- */
  const budget = sum.budget || {};
  if (num(budget.total) > 0 && num(budget.used) > num(budget.total)) {
    push({
      id: 'budget-over', level: 'danger', category: 'finance', icon: 'wallet',
      title: `队伍预算已超支 ${money2(num(budget.used) - num(budget.total))}`,
      detail: `总预算 ${money2(budget.total)} · 已占用 ${money2(budget.used)}（已花 ${money2(budget.spent)} + 在途 ${money2(budget.pending)}）`,
      action: { type: 'route', route: 'finance', query: {} },
    });
  } else if (num(budget.total) > 0 && num(budget.executionRate) >= 85) {
    push({
      id: 'budget-warn', level: 'warning', category: 'finance', icon: 'wallet',
      title: `预算已使用 ${num(budget.executionRate)}%`,
      detail: `剩余可用 ${money2(budget.available)} · 在途报销 ${money2(budget.pending)}`,
      action: { type: 'route', route: 'finance', query: {} },
    });
  }
  const pendingCount = num(budget.counts?.pendingCount);
  if (pendingCount > 0) {
    push({
      id: 'reimburse-pending', level: 'warning', category: 'finance', icon: 'receipt',
      title: `${pendingCount} 张报销单待处理`,
      detail: `在途金额 ${money2(budget.pending)} · 待审核/审核中/已批准`,
      action: { type: 'route', route: 'finance', query: {} },
    });
  }
  const overCats = data.budgets.map((b) => {
    const cat = (budget.categories || []).find((c) => c.id === b.id);
    return cat && cat.health === 'over' ? cat : null;
  }).filter(Boolean);
  if (overCats.length) {
    push({
      id: 'budget-cat-over', level: 'warning', category: 'finance', icon: 'alert',
      title: `${overCats.length} 个预算分类超支`,
      detail: overCats.slice(0, 3).map((c) => `${c.name}（${num(c.used) > num(c.amount) ? money2(num(c.used) - num(c.amount)) : '已满'}）`).join('、'),
      action: { type: 'route', route: 'finance', query: {} },
    });
  }

  /* ---- 车辆 / 维护 ---- */
  const vehicleRows = data.vehicles.slice().sort(byOrderThenId).map((vehicle) => {
    const overall = round(num(summary?.vehicles?.find((v) => v.id === vehicle.id)?.overall ?? vehicleOverall(vehicle)));
    const commissioned = vehicleCommissioned(vehicle, overall);
    return { vehicle, overall, commissioned, serviceStatus: commissioned ? vehicleServiceStatus(vehicle) : '' };
  });
  const maintenanceRows = vehicleRows.filter((row) => row.commissioned && row.serviceStatus === '维护中');
  if (maintenanceRows.length) {
    push({
      id: 'vehicles-maintenance', level: 'warning', category: 'maintenance', icon: 'wrench',
      title: `${maintenanceRows.length} 台在编车辆维护中`,
      detail: maintenanceRows.slice(0, 3).map((row) => row.vehicle.name || '未命名车辆').join('、') + (maintenanceRows.length > 3 ? ' 等' : ''),
      action: { type: 'route', route: 'maintenance', query: { status: '维护中' } },
    });
  }
  const debuggingRows = vehicleRows.filter((row) => row.commissioned && row.serviceStatus === '调试中');
  if (debuggingRows.length) {
    push({
      id: 'vehicles-debugging', level: 'info', category: 'maintenance', icon: 'activity',
      title: `${debuggingRows.length} 台在编车辆调试中`,
      detail: debuggingRows.slice(0, 3).map((row) => row.vehicle.name || '未命名车辆').join('、'),
      action: { type: 'route', route: 'maintenance', query: { status: '调试中' } },
    });
  }
  const dueVehicles = vehicleRows.filter((row) => {
    if (row.commissioned) return false;
    const d = ymdDiff(row.vehicle.dueDate, today);
    return d !== null && d <= 7;
  });
  for (const row of dueVehicles.slice(0, 3)) {
    const d = ymdDiff(row.vehicle.dueDate, today);
    const overdue = d < 0;
    push({
      id: `vehicle-due-${row.vehicle.id}`, level: overdue ? 'warning' : 'info', category: 'vehicles', icon: 'car',
      title: overdue
        ? `${row.vehicle.name || '未命名车辆'} 目标节点已逾期 ${Math.abs(d)} 天`
        : `${row.vehicle.name || '未命名车辆'} ${d === 0 ? '今天' : `${d} 天后`}到目标节点`,
      detail: `当前总进度 ${row.overall}%（距在编还差 ${Math.max(0, 100 - row.overall)}%）· 节点 ${row.vehicle.dueDate}`,
      action: { type: 'route', route: 'vehicles', query: { vehicle: row.vehicle.id } },
    });
  }
  for (const row of vehicleRows) {
    const fin = vehicleFinance(row.vehicle, data.transactions, data.reimbursements);
    if (fin.budget > 0 && fin.remaining < 0) {
      push({
        id: `vehicle-budget-over-${row.vehicle.id}`, level: 'warning', category: 'vehicles', icon: 'wallet',
        title: `${row.vehicle.name || '未命名车辆'} 车辆预算超支 ${money2(Math.abs(fin.remaining))}`,
        detail: `预算 ${money2(fin.budget)} · 已花 ${money2(fin.spent)}${fin.pending > 0 ? ` · 在途报销 ${money2(fin.pending)}` : ''} · 采购预估 ${money2(fin.partsTotal)}`,
        action: { type: 'route', route: 'vehicles', query: { vehicle: row.vehicle.id } },
      });
    }
  }

  /* ---- 打印机 ---- */
  const printerTotal = num(sum.printers?.total);
  const printerOnline = num(sum.printers?.online);
  const printerPrinting = num(sum.printers?.printing);
  if (printerPrinting > 0) {
    push({
      id: 'printers-printing', level: 'info', category: 'printers', icon: 'printer',
      title: `${printerPrinting} 台打印机正在打印`,
      detail: `在线 ${printerOnline}/${printerTotal} 台`,
      action: { type: 'route', route: 'printers', query: {} },
    });
  } else if (printerTotal > 0 && printerOnline === 0) {
    push({
      id: 'printers-offline', level: 'warning', category: 'printers', icon: 'printer',
      title: `${printerTotal} 台打印机全部离线`,
      detail: '检查 MQTT 配置或 Bambu 数据目录连接状态',
      action: { type: 'route', route: 'printers', query: {} },
    });
  }
  const weekAgo = shiftDate(today, -7);
  const recentFailed = data.printJobs.filter((job) => job.result === '失败' && String(job.startedAt || '').slice(0, 10) >= weekAgo);
  if (recentFailed.length) {
    push({
      id: 'printers-failed', level: 'warning', category: 'printers', icon: 'alert',
      title: `近 7 天打印失败 ${recentFailed.length} 次`,
      detail: recentFailed.slice(0, 2).map((j) => `${j.taskName || '打印任务'}（${j.printerName || '未知设备'}）`).join('、') + (recentFailed.length > 2 ? ' 等' : ''),
      action: { type: 'route', route: 'printers', query: {} },
    });
  }

  /* ---- 赞助 / 项目 ---- */
  const sponsorDue = data.sponsors.filter((s) => {
    if (s.status === '已结束' || num(s.received) >= num(s.amount)) return false;
    const d = ymdDiff(s.dueDate, today);
    return d !== null && d <= 30;
  });
  for (const s of sponsorDue.slice(0, 2)) {
    const d = ymdDiff(s.dueDate, today);
    push({
      id: `sponsor-due-${s.id}`, level: d < 0 ? 'warning' : 'info', category: 'sponsors', icon: 'handshake',
      title: `赞助回款待跟进：${s.name || '未命名赞助商'}`,
      detail: `应收 ${money2(Math.max(0, num(s.amount) - num(s.received)))} · ${d < 0 ? `已逾期 ${Math.abs(d)} 天` : `${d} 天后截止`}（${s.dueDate}）`,
      action: { type: 'route', route: 'sponsors', query: {} },
    });
  }
  const projectDue = data.projects.filter((p) => {
    if (p.status === '已完成' || p.status === '已暂停') return false;
    const d = ymdDiff(p.dueDate, today);
    return d !== null && d <= 14;
  });
  for (const p of projectDue.slice(0, 2)) {
    const d = ymdDiff(p.dueDate, today);
    push({
      id: `project-due-${p.id}`, level: d < 0 ? 'warning' : 'info', category: 'projects', icon: 'rocket',
      title: `${p.name || '未命名项目'}${d < 0 ? `已逾期 ${Math.abs(d)} 天` : ` ${d === 0 ? '今天' : `${d} 天后`}到节点`}`,
      detail: `进度 ${num(p.progress)}% · 预算 ${money2(p.budget)} · 已花 ${money2(p.spent)}`,
      action: { type: 'form', collection: 'projects', id: p.id },
    });
  }

  /* ---- 同步 ---- */
  const sync = asObject(summary?.status?.sync) && null;
  void sync;
  const syncStatus = asObject(opts.status?.sync);
  if (syncStatus.lastError) {
    push({
      id: 'sync-error', level: 'warning', category: 'sync', icon: 'cloud',
      title: '同步最近一次失败',
      detail: String(syncStatus.lastError).slice(0, 80),
      action: { type: 'route', route: 'settings', query: {} },
    });
  }

  /* ---- 汇总与排序 ---- */
  items.sort((a, b) => {
    const lv = (ALERT_LEVEL_META[a.level]?.order ?? 9) - (ALERT_LEVEL_META[b.level]?.order ?? 9);
    if (lv !== 0) return lv;
    return String(a.id).localeCompare(String(b.id));
  });
  const counts = { danger: 0, warning: 0, info: 0, success: 0, total: items.length };
  for (const item of items) {
    if (item.level in counts) counts[item.level] += 1;
  }
  return {
    generatedAt: now instanceof Date && !Number.isNaN(now.getTime()) ? now.toISOString() : new Date().toISOString(),
    today,
    items,
    counts,
    levelMeta: ALERT_LEVEL_META,
    categoryLabel: ALERT_CATEGORY_LABEL,
  };
}

/* --------------------------------------------------------------------------
   2. 全车队采购汇总
   -------------------------------------------------------------------------- */

export function fleetProcurement(collections = {}) {
  const data = normalizeData(collections);
  const manufacturers = data.manufacturers;
  const transactions = data.transactions;
  const reimbursements = data.reimbursements;
  const vehicles = data.vehicles.slice().sort(byOrderThenId);
  const vehicleRows = vehicles.map((vehicle) => {
    const parts = partsSummary(vehicle, manufacturers);
    const finance = vehicleFinance(vehicle, transactions, reimbursements);
    const overall = vehicleOverall(vehicle);
    const commissioned = vehicleCommissioned(vehicle, overall);
    const serviceStatus = commissioned ? vehicleServiceStatus(vehicle) : '';
    return {
      id: vehicle.id,
      name: vehicle.name || '未命名车辆',
      code: vehicle.code || '',
      type: vehicle.type || '',
      overall,
      commissioned,
      serviceStatus,
      budget: finance.budget,
      spent: finance.spent,
      pending: finance.pending,
      used: finance.used,
      partsEstimate: finance.partsTotal,
      committed: finance.committed,
      remaining: finance.remaining,
      estimatedRemaining: finance.estimatedRemaining,
      usageRate: finance.usageRate,
      standardTotal: parts.standardTotal,
      machinedTotal: parts.machinedTotal,
      total: parts.total,
      quotedTotal: parts.quotedTotal,
      batchQuoteTotal: parts.batchQuoteTotal,
      batchQuoteNote: parts.batchQuoteNote || '',
      savings: parts.savings,
      qty: parts.qty,
      count: parts.standard.count + parts.machined.count,
      parts,
    };
  });

  const groupMap = new Map();
  for (const row of vehicleRows) {
    for (const group of row.parts.groups) {
      const key = group.key || `custom:${group.name}`;
      if (!groupMap.has(key)) {
        groupMap.set(key, {
          key,
          supplierId: group.supplierId || '',
          name: group.name || '未指定供应商',
          favorite: group.favorite === true,
          rating: num(group.rating),
          status: group.status || '',
          total: 0,
          standardTotal: 0,
          machinedTotal: 0,
          qty: 0,
          count: 0,
          items: [],
          vehicleIds: [],
          vehicleNames: [],
        });
      }
      const entry = groupMap.get(key);
      entry.total = Math.round((entry.total + num(group.total)) * 100) / 100;
      entry.standardTotal = Math.round((entry.standardTotal + num(group.standardTotal)) * 100) / 100;
      entry.machinedTotal = Math.round((entry.machinedTotal + num(group.machinedTotal)) * 100) / 100;
      entry.qty += num(group.qty);
      for (const item of group.items || []) {
        entry.count += 1;
        entry.items.push({
          ...item,
          vehicleId: row.id,
          vehicleName: row.name,
          vehicleCode: row.code,
        });
      }
      if (!entry.vehicleIds.includes(row.id)) {
        entry.vehicleIds.push(row.id);
        entry.vehicleNames.push(row.name);
      }
    }
  }
  const groups = [...groupMap.values()].sort((a, b) => {
    if (a.favorite !== b.favorite) return a.favorite ? -1 : 1;
    if (b.total !== a.total) return b.total - a.total;
    return String(a.name).localeCompare(String(b.name), 'zh-Hans-CN');
  });

  let totalStandard = 0;
  let totalMachined = 0;
  let quotedTotal = 0;
  let qty = 0;
  let itemCount = 0;
  for (const row of vehicleRows) {
    totalStandard += num(row.standardTotal);
    totalMachined += num(row.machinedTotal);
    quotedTotal += num(row.quotedTotal);
    qty += num(row.qty);
    itemCount += num(row.count);
  }
  const round2 = (value) => Math.round((num(value) + Number.EPSILON) * 100) / 100;
  totalStandard = round2(totalStandard);
  totalMachined = round2(totalMachined);
  const total = round2(totalStandard + totalMachined);
  quotedTotal = round2(quotedTotal);
  const favorites = manufacturers.filter((m) => m.favorite === true);
  return {
    vehicles: vehicleRows,
    groups,
    totalStandard,
    totalMachined,
    total,
    quotedTotal,
    savings: round2(total - quotedTotal),
    itemCount,
    qty,
    vehiclesWithParts: vehicleRows.filter((row) => row.count > 0).length,
    quotedVehicles: vehicleRows.filter((row) => row.batchQuoteTotal > 0).length,
    favoriteCount: favorites.length,
    favorites,
  };
}

/* --------------------------------------------------------------------------
   3. 全车队询价单文本 / CSV 导出
   -------------------------------------------------------------------------- */

export function buildFleetQuoteText(collections = {}, options = {}) {
  const fleet = fleetProcurement(collections);
  const data = normalizeData(collections);
  const today = typeof options.today === 'string' && options.today ? options.today : todayISO();
  const lines = [];
  lines.push('【RoboMonitor · 全车队采购询价单】');
  lines.push(`生成日期：${today}`);
  lines.push(`共 ${fleet.itemCount} 项 / ${fmtNumber(fleet.qty)} 件 · 明细预估 ${money2(fleet.total)} · 整批议价合计 ${money2(fleet.quotedTotal)}${fleet.savings !== 0 ? `（较明细${fleet.savings >= 0 ? '节省' : '超出'} ${money2(Math.abs(fleet.savings))}）` : ''}`);
  const byVehicle = data.vehicles.slice().sort(byOrderThenId);
  if (fleet.groups.length) {
    lines.push('');
    lines.push('按供应商 / 加工商分组：');
    for (const group of fleet.groups) {
      lines.push('');
      lines.push(`【${group.favorite ? '★ ' : ''}${group.name}】${group.favorite ? '（优质收藏）' : ''} ${group.items.length} 项 / ${fmtNumber(group.qty)} 件 · 小计 ${money2(group.total)}`);
      for (const item of group.items) {
        const kindLabel = item.kind === 'machined' ? '加工件' : '标准件';
        const spec = item.spec ? ` · ${item.spec}` : '';
        lines.push(`  - [${item.vehicleName}] ${kindLabel} ${item.name || '未命名零件'}${spec} · ${fmtNumber(item.qty)} × ${money2(item.unitPrice)} = ${money2(item.subtotal)}${item.note ? `（${item.note}）` : ''}`);
      }
    }
  }
  const quoted = byVehicle.filter((vehicle) => partsSummary(vehicle, data.manufacturers).batchQuoteTotal > 0);
  if (quoted.length) {
    lines.push('');
    lines.push('整车整批议价：');
    for (const vehicle of quoted) {
      const summary = partsSummary(vehicle, data.manufacturers);
      lines.push(`  - ${vehicle.name || '未命名车辆'}：整批 ${money2(summary.batchQuoteTotal)}（${summary.batchQuoteNote || '未填写说明'}），较明细${summary.savings >= 0 ? '节省' : '超出'} ${money2(Math.abs(summary.savings))}`);
    }
  }
  lines.push('');
  lines.push('备注：请按上述清单分项报价并给出整批交期；STEP/STP 图纸可在 CNC 在线报价平台直接上传估价。');
  void quoteText;
  void resolvePartSupplier;
  return lines.join('\n');
}

function csvCell(value) {
  const text = value === null || value === undefined ? '' : String(value);
  if (/[",\r\n]/.test(text)) return `"${text.replaceAll('"', '""')}"`;
  return text;
}

export function buildProcurementCSV(collections = {}) {
  const data = normalizeData(collections);
  const manufacturers = data.manufacturers;
  const vehicles = data.vehicles.slice().sort(byOrderThenId);
  const header = ['车辆', '车号', '类型', '名称', '规格', '数量', '单价', '小计', '供应商/加工商', '优质收藏', '链接', '备注'];
  const rows = [header.join(',')];
  for (const vehicle of vehicles) {
    for (const kind of ['standard', 'machined']) {
      const field = kind === 'machined' ? 'machinedParts' : 'standardParts';
      const summary = partsSummary(vehicle, manufacturers);
      const section = kind === 'machined' ? summary.machined : summary.standard;
      for (const part of section.items) {
        const sup = resolvePartSupplier(part, manufacturers);
        rows.push([
          vehicle.name || '未命名车辆',
          vehicle.code || '',
          kind === 'machined' ? '加工件' : '标准件',
          part.name || '',
          part.spec || '',
          part.qty,
          num(part.unitPrice).toFixed(2),
          num(part.subtotal).toFixed(2),
          sup.name || '',
          sup.favorite ? '是' : '否',
          part.link || '',
          part.note || '',
        ].map(csvCell).join(','));
      }
    }
  }
  return `\uFEFF${rows.join('\r\n')}\r\n`;
}

/* --------------------------------------------------------------------------
   4. 队伍战报（Markdown）
   -------------------------------------------------------------------------- */

export function buildTeamReport(collections = {}, summary = null, options = {}) {
  const data = normalizeData(collections);
  const opts = asObject(options);
  const today = typeof opts.today === 'string' && opts.today ? opts.today : todayISO();
  const now = opts.now instanceof Date ? opts.now : new Date();
  const sum = summary && typeof summary === 'object' ? summary : computeSummary(data, { today });
  const alerts = buildAlerts(data, sum, { today, now, status: opts.status });
  const fleet = fleetProcurement(data);
  const team = sum.team || {};
  const vehicles = Array.isArray(sum.vehicles) ? sum.vehicles : [];
  const lines = [];

  const stamp = Number.isNaN(now.getTime())
    ? today
    : `${today} ${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
  lines.push(`# ${opts.title || 'RoboMonitor · 队伍战报'}（${today}）`);
  lines.push('');
  lines.push(`> 生成时间：${stamp} · 由 RoboMonitor 一键生成`);
  lines.push('');

  lines.push('## 一、队伍概览');
  lines.push('');
  lines.push(`- 队伍总进度：**${num(team.overall)}%**（机械 ${num(team.groups?.mechanical)}% · 电控 ${num(team.groups?.electrical)}% · 算法 ${num(team.groups?.algorithm)}% · 硬件 ${num(team.groups?.hardware)}% · 运营 ${num(team.operations)}%）`);
  lines.push(`- 战队：${team.teamName || '未设置'} · 赛季：${team.season || '未设置'}${team.goal ? ` · 目标：${team.goal}` : ''}`);
  lines.push(`- 车辆：${vehicles.length} 台（正式在编 ${vehicles.filter((v) => v.commissioned === true || num(v.overall) >= 100).length} 台）`);
  lines.push('');

  lines.push('## 二、车辆进度');
  lines.push('');
  if (vehicles.length) {
    lines.push('| 车辆 | 车号 | 车型 | 总进度 | 机械 | 电控 | 算法 | 硬件 | 在编 / 状态 |');
    lines.push('| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | --- |');
    for (const v of vehicles) {
      const overall = num(v.overall);
      const commissioned = v.commissioned === true || overall >= 100;
      const meta = SERVICE_STATUS_META[v.serviceStatus] || null;
      const state = commissioned ? `正式在编 · ${vehicleServiceStatus(v)}` : `研发中 · 差 ${Math.max(0, 100 - overall)}%`;
      lines.push(`| ${v.name || '未命名车辆'} | ${v.code || '—'} | ${v.type || '—'} | ${overall}% | ${num(v.progress?.mechanical)}% | ${num(v.progress?.electrical)}% | ${num(v.progress?.algorithm)}% | ${num(v.progress?.hardware)}% | ${state}${meta ? '' : ''} |`);
    }
  } else {
    lines.push('（暂无车辆）');
  }
  lines.push('');

  lines.push('## 三、任务');
  lines.push('');
  const t = sum.tasks || {};
  lines.push(`- 共 ${num(t.total)} 项：已完成 ${num(t.done)} · 进行中 ${num(t.doing)} · 待验收 ${num(t.review)} · 待开始 ${num(t.todo)} · 受阻 ${num(t.blocked)}`);
  lines.push(`- 任务完成率 **${num(t.completionRate)}%** · 逾期 **${num(t.overdue)}** 项`);
  lines.push('');

  lines.push('## 四、预算与报销');
  lines.push('');
  const b = sum.budget || {};
  lines.push(`- 总预算 ${money2(b.total)} · 已占用 ${money2(b.used)}（已花 ${money2(b.spent)} + 在途 ${money2(b.pending)}）· 剩余 ${money2(b.available)} · 执行率 ${num(b.executionRate)}%`);
  lines.push(`- 报销：待处理 ${num(b.counts?.pendingCount)} 张（在途 ${money2(b.pending)}）· 已打款 ${num(b.counts?.paidCount)} 张 · 已驳回 ${num(b.counts?.rejectedCount)} 张`);
  if (Array.isArray(b.categories) && b.categories.length) {
    lines.push('');
    lines.push('| 预算分类 | 额度 | 已用 | 使用率 |');
    lines.push('| --- | ---: | ---: | ---: |');
    for (const c of b.categories) {
      lines.push(`| ${c.name || '未命名分类'} | ${money2(c.amount)} | ${money2(c.used)} | ${num(c.rate)}% |`);
    }
  }
  lines.push('');

  lines.push('## 五、采购与报价');
  lines.push('');
  lines.push(`- 全队采购：${fleet.itemCount} 项 / ${fmtNumber(fleet.qty)} 件 · 明细预估 ${money2(fleet.total)}（标准件 ${money2(fleet.totalStandard)} · 加工件 ${money2(fleet.totalMachined)}）`);
  lines.push(`- 整批议价合计 ${money2(fleet.quotedTotal)}${fleet.savings !== 0 ? `（较明细${fleet.savings >= 0 ? '节省' : '超出'} ${money2(Math.abs(fleet.savings))}）` : ''} · 已填写整批报价车辆 ${fleet.quotedVehicles} 台`);
  if (fleet.favorites.length) lines.push(`- 优质供应商收藏：${fleet.favorites.map((m) => `${m.name || '未命名加工商'}${num(m.rating) > 0 ? `（${num(m.rating).toFixed(1)} 分）` : ''}`).join('、')}`);
  if (fleet.groups.length) {
    lines.push('');
    lines.push('| 供应商 / 加工商 | 项数 | 件数 | 标准件 | 加工件 | 合计 |');
    lines.push('| --- | ---: | ---: | ---: | ---: | ---: |');
    for (const g of fleet.groups) {
      lines.push(`| ${g.favorite ? '★ ' : ''}${g.name} | ${g.items.length} | ${fmtNumber(g.qty)} | ${money2(g.standardTotal)} | ${money2(g.machinedTotal)} | ${money2(g.total)} |`);
    }
  }
  lines.push('');

  lines.push('## 六、在编车辆维护');
  lines.push('');
  const serviceCounts = { 待命中: 0, 调试中: 0, 维护中: 0, 退役: 0 };
  const commissionedVehicles = vehicles.filter((v) => v.commissioned === true || num(v.overall) >= 100);
  for (const v of commissionedVehicles) {
    const status = vehicleServiceStatus(v);
    if (status in serviceCounts) serviceCounts[status] += 1;
  }
  lines.push(`- 正式在编 ${commissionedVehicles.length} 台：待命中 ${serviceCounts['待命中']} · 调试中 ${serviceCounts['调试中']} · 维护中 ${serviceCounts['维护中']} · 退役 ${serviceCounts['退役']}`);
  for (const v of commissionedVehicles) {
    const status = vehicleServiceStatus(v);
    if (status === '维护中' || status === '调试中') lines.push(`  - ${v.name || '未命名车辆'}：${status}（在编于 ${fmtDate(v.commissionedAt || '') || '—'}）`);
  }
  lines.push('');

  lines.push('## 七、打印机');
  lines.push('');
  const pj = sum.printJobs || {};
  const pr = sum.printers || {};
  lines.push(`- 打印机 ${num(pr.total)} 台（在线 ${num(pr.online)} · 打印中 ${num(pr.printing)}）`);
  lines.push(`- 打印任务 ${num(pj.total)} 条：完成 ${num(pj.done)} · 失败 ${num(pj.failed)} · 已结束 ${num(pj.ended)} · 打印中 ${num(pj.printing)} · 成功率 ${num(pj.successRate)}%`);
  lines.push('');

  lines.push('## 八、赞助与项目');
  lines.push('');
  const sp = sum.sponsors || {};
  const pj2 = sum.projects || {};
  lines.push(`- 赞助：承诺 ${money2(sp.committed)} · 已到账 ${money2(sp.received)} · 到账率 ${num(sp.collectionRate)}% · 活跃 ${num(sp.activeCount)} 家`);
  lines.push(`- 额外项目：${num(pj2.count)} 个 · 平均进度 ${num(pj2.avgProgress)}% · 预算 ${money2(pj2.totalBudget)} · 已花 ${money2(pj2.totalSpent)}`);
  lines.push('');

  lines.push('## 九、待关注提醒');
  lines.push('');
  if (alerts.items.length) {
    for (const item of alerts.items.slice(0, 8)) {
      const level = ALERT_LEVEL_META[item.level]?.label || item.level;
      lines.push(`- 【${level}】${item.title}${item.detail ? ` — ${item.detail}` : ''}`);
    }
  } else {
    lines.push('- 暂无需要关注的提醒，保持当前节奏。');
  }
  lines.push('');
  return lines.join('\n');
}
