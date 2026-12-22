/**
 * src/domain.mjs — 统计口径（契约 §5）。前端 web/js/domain.js 必须与此同构。
 * 纯函数：输入 collections（12 个集合的数组），输出 computeSummary 结构。
 */
import {
  canonicalJSON,
  clamp,
  COLLECTIONS,
  isPlainObject,
  mean,
  nowIso,
  round,
  roundMoney,
  sha1Hex,
  toFiniteNumber,
  todayYmd,
} from './util.mjs';

export const TASK_STATUSES = Object.freeze(['待开始', '进行中', '待验收', '已完成', '受阻']);
export const MEMBER_GROUPS = Object.freeze(['机械', '电控', '算法', '硬件', '运营']);
export const REIMBURSEMENT_STATUSES = Object.freeze(['待审核', '审核中', '已批准', '已打款', '已驳回']);
export const REIMBURSEMENT_PROGRESS = Object.freeze({
  待审核: 20,
  审核中: 45,
  已批准: 70,
  已打款: 100,
  已驳回: 0,
});
export const DIMENSIONS = Object.freeze(['mechanical', 'electrical', 'algorithm', 'hardware']);
export const VEHICLE_SERVICE_STATUSES = Object.freeze(['待命中', '调试中', '维护中', '退役']);

export function reimbursementProgress(status) {
  return REIMBURSEMENT_PROGRESS[status] ?? 0;
}

export function isPendingReimbursement(status) {
  return status !== '已打款' && status !== '已驳回';
}

export function budgetHealthForRate(rate) {
  if (rate >= 100) return 'over';
  if (rate >= 85) return 'warn';
  return 'good';
}

export function budgetHealthOverall(used, total, executionRate) {
  if (used > total) return 'over';
  if (executionRate >= 85) return 'warn';
  return 'good';
}

function textCompare(a, b) {
  const sa = String(a ?? '');
  const sb = String(b ?? '');
  if (sa === sb) return 0;
  return sa < sb ? -1 : 1;
}

function cmpOrderId(a, b) {
  const ao = Number.isFinite(Number(a?.order)) && a?.order !== null && a?.order !== '' ? Number(a.order) : Number.MAX_SAFE_INTEGER;
  const bo = Number.isFinite(Number(b?.order)) && b?.order !== null && b?.order !== '' ? Number(b.order) : Number.MAX_SAFE_INTEGER;
  if (ao !== bo) return ao - bo;
  return textCompare(a?.id, b?.id);
}

function sortByName(a, b) {
  const an = String(a?.name ?? '');
  const bn = String(b?.name ?? '');
  let cmp = 0;
  try {
    cmp = an.localeCompare(bn, 'zh-Hans-CN');
  } catch {
    cmp = textCompare(an, bn);
  }
  if (cmp !== 0) return cmp;
  return textCompare(a?.id, b?.id);
}

function list(collections, key) {
  const raw = collections?.[key];
  if (!Array.isArray(raw)) return [];
  return raw.filter((item) => isPlainObject(item) && item.deleted !== true);
}

export function normalizeProgress(progress) {
  const src = isPlainObject(progress) ? progress : {};
  const out = {};
  for (const dim of DIMENSIONS) {
    out[dim] = clamp(round(src[dim]), 0, 100);
  }
  return out;
}

export function vehicleOverall(progress) {
  const p = normalizeProgress(progress);
  return round(mean(DIMENSIONS.map((dim) => p[dim])));
}

/* ---------------- 模块进度（底盘 / 云台 / 导航 / 镖架 / 镖体，可自定义）与多负责人任务 ---------------- */

const TASK_CATEGORY_DIM = { 机械: 'mechanical', 电控: 'electrical', 算法: 'algorithm', 硬件: 'hardware' };

function assigneeIdsOf(task) {
  if (!task || typeof task !== 'object') return [];
  const ids = Array.isArray(task.assigneeIds)
    ? task.assigneeIds.map((id) => String(id ?? '').trim()).filter(Boolean)
    : [];
  if (ids.length) return [...new Set(ids)];
  const legacy = String(task.ownerId ?? '').trim();
  return legacy ? [legacy] : [];
}

function normalizeModules(value) {
  const result = [];
  const seen = new Set();
  const list = Array.isArray(value) ? value : [];
  for (let i = 0; i < list.length && result.length < 12; i += 1) {
    const raw = list[i];
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
    let id = String(raw.id ?? '').trim() || `mod-${i + 1}`;
    while (seen.has(id)) id = `${id}-${i + 1}`;
    seen.add(id);
    result.push({
      id,
      name: String(raw.name ?? '').trim() || `模块 ${i + 1}`,
      progress: clamp(round(toFiniteNumber(raw.progress, 0)), 0, 100),
    });
  }
  return result;
}

export function vehicleModuleRows(vehicle, tasks = []) {
  const modules = normalizeModules(vehicle?.modules);
  if (!modules.length) return [];
  const list = Array.isArray(tasks) ? tasks.filter((task) => task && task.vehicleId === vehicle.id) : [];
  return modules.map((module) => {
    const moduleTasks = list.filter((task) => String(task.moduleId ?? '').trim() === module.id);
    const progress = moduleTasks.length
      ? round(mean(moduleTasks.map((task) => clamp(round(toFiniteNumber(task.progress, 0)), 0, 100))))
      : module.progress;
    return {
      id: module.id,
      name: module.name,
      manualProgress: module.progress,
      progress,
      drivenByTasks: moduleTasks.length > 0,
      taskCount: moduleTasks.length,
      doneCount: moduleTasks.filter((task) => task.status === '已完成').length,
    };
  });
}

export function vehicleOverallWithTasks(vehicle, tasks = []) {
  const rows = vehicleModuleRows(vehicle, tasks);
  if (rows.length) return round(mean(rows.map((row) => row.progress)));
  return vehicleOverall(vehicle?.progress);
}

export function vehicleCategoryDims(vehicle, tasks = []) {
  const modules = normalizeModules(vehicle?.modules);
  if (!modules.length) return normalizeProgress(vehicle?.progress);
  const vehicleTasks = Array.isArray(tasks) ? tasks.filter((task) => task && task.vehicleId === vehicle.id) : [];
  const fallback = vehicleOverallWithTasks(vehicle, tasks);
  const out = {};
  for (const dim of DIMENSIONS) {
    const category = Object.keys(TASK_CATEGORY_DIM).find((key) => TASK_CATEGORY_DIM[key] === dim);
    const matched = vehicleTasks.filter((task) => String(task.category ?? '').trim() === category);
    out[dim] = matched.length
      ? round(mean(matched.map((task) => clamp(round(toFiniteNumber(task.progress, 0)), 0, 100))))
      : fallback;
  }
  return out;
}

export function computeSummary(collections = {}, options = {}) {
  const today = typeof options.today === 'string' && options.today ? options.today : todayYmd(options.now instanceof Date ? options.now : new Date());
  const settingsList = list(collections, 'settings');
  const teamSetting = settingsList.find((s) => s.id === 'team') || settingsList[0] || {};
  const rawVehicles = list(collections, 'vehicles');
  const rawTasks = list(collections, 'tasks');
  const rawMembers = list(collections, 'members');
  const rawBudgets = list(collections, 'budgets');
  const rawTransactions = list(collections, 'transactions');
  const rawReimbursements = list(collections, 'reimbursements');
  const rawProjects = list(collections, 'projects');
  const rawManufacturers = list(collections, 'manufacturers');
  const rawSponsors = list(collections, 'sponsors');
  const rawPrintJobs = list(collections, 'printJobs');
  const rawPrinters = list(collections, 'printers');

  // ---- 车辆 ----
  const vehicles = rawVehicles
    .map((vehicle) => {
      const progress = vehicleCategoryDims(vehicle, rawTasks);
      const overall = vehicleOverallWithTasks(vehicle, rawTasks);
      const modules = vehicleModuleRows(vehicle, rawTasks);
      const legacyProgress = normalizeProgress(vehicle.progress);
      const commissioned = vehicle.commissioned === true || overall >= 100;
      const serviceStatus = commissioned
        ? (VEHICLE_SERVICE_STATUSES.includes(vehicle.serviceStatus) ? vehicle.serviceStatus : '待命中')
        : '';
      return { ...vehicle, progress, legacyProgress, modules, overall, commissioned, serviceStatus };
    })
    .sort(cmpOrderId);

  // ---- 队伍 ----
  const groups = {};
  for (const dim of DIMENSIONS) {
    groups[dim] = vehicles.length > 0 ? round(mean(vehicles.map((v) => v.progress[dim]))) : 0;
  }
  const operations = clamp(round(teamSetting.operationsProgress), 0, 100);
  const overall = round(mean([groups.mechanical, groups.electrical, groups.algorithm, groups.hardware, operations]));
  const team = {
    teamName: String(teamSetting.teamName ?? ''),
    season: String(teamSetting.season ?? ''),
    goal: String(teamSetting.goal ?? ''),
    motto: String(teamSetting.motto ?? ''),
    operations,
    overall,
    groups: {
      mechanical: groups.mechanical,
      electrical: groups.electrical,
      algorithm: groups.algorithm,
      hardware: groups.hardware,
    },
  };

  // ---- 任务 ----
  const taskStats = {
    total: rawTasks.length,
    todo: 0,
    doing: 0,
    review: 0,
    done: 0,
    blocked: 0,
    overdue: 0,
    completionRate: 0,
  };
  for (const task of rawTasks) {
    switch (task.status) {
      case '待开始':
        taskStats.todo += 1;
        break;
      case '进行中':
        taskStats.doing += 1;
        break;
      case '待验收':
        taskStats.review += 1;
        break;
      case '已完成':
        taskStats.done += 1;
        break;
      case '受阻':
        taskStats.blocked += 1;
        break;
      default:
        break;
    }
    const due = typeof task.dueDate === 'string' ? task.dueDate : '';
    if (/^\d{4}-\d{2}-\d{2}$/.test(due) && due < today && task.status !== '已完成') {
      taskStats.overdue += 1;
    }
  }
  taskStats.completionRate = taskStats.total > 0 ? round((taskStats.done / taskStats.total) * 100) : 0;

  // ---- 队员 ----
  const members = rawMembers
    .slice()
    .sort(cmpOrderId)
    .map((member) => {
      const memberTasks = rawTasks
        .filter((task) => assigneeIdsOf(task).includes(member.id))
        .slice()
        .sort((a, b) => textCompare(a.dueDate, b.dueDate) || textCompare(a.id, b.id));
      const counts = { 待开始: 0, 进行中: 0, 待验收: 0, 已完成: 0, 受阻: 0 };
      for (const task of memberTasks) {
        if (task.status in counts) counts[task.status] += 1;
      }
      const taskCount = memberTasks.length;
      const activeCount = counts['进行中'] + counts['待验收'] + counts['受阻'];
      const doneCount = counts['已完成'];
      const avgProgress = taskCount > 0 ? round(mean(memberTasks.map((t) => toFiniteNumber(t.progress, 0)))) : 0;
      const workload = counts['进行中'] * 1.5 + counts['待验收'] * 1 + counts['受阻'] * 1 + counts['待开始'] * 0.5;
      const workloadPct = Math.min(100, round((workload / 6) * 100));
      return {
        ...member,
        tasks: memberTasks,
        taskCount,
        activeCount,
        doneCount,
        avgProgress,
        workload: roundMoney(workload),
        workloadPct,
      };
    });

  // ---- 预算 ----
  let budgetTotal = 0;
  for (const budget of rawBudgets) budgetTotal += toFiniteNumber(budget.amount, 0);
  budgetTotal = roundMoney(budgetTotal);

  const spentTransactions = rawTransactions.filter(
    (txn) => txn.type === '支出' && toFiniteNumber(txn.amount, 0) > 0,
  );
  const incomeTransactions = rawTransactions.filter((txn) => txn.type === '收入');

  let spent = 0;
  for (const txn of spentTransactions) spent += toFiniteNumber(txn.amount, 0);
  spent = roundMoney(spent);

  const pendingReimbursements = rawReimbursements.filter((r) => isPendingReimbursement(r.status));
  let pending = 0;
  for (const r of pendingReimbursements) pending += toFiniteNumber(r.amount, 0);
  pending = roundMoney(pending);

  let incomeReceived = 0;
  for (const txn of incomeTransactions) incomeReceived += toFiniteNumber(txn.amount, 0);
  incomeReceived = roundMoney(incomeReceived);

  const used = roundMoney(spent + pending);
  const available = roundMoney(budgetTotal - used);
  const executionRate = budgetTotal > 0 ? round((used / budgetTotal) * 100) : 0;
  const health = budgetHealthOverall(used, budgetTotal, executionRate);

  const sortedBudgets = rawBudgets.slice().sort(cmpOrderId);
  const categories = sortedBudgets.map((budget) => {
    const amount = toFiniteNumber(budget.amount, 0);
    let catSpentRaw = 0;
    for (const txn of spentTransactions) {
      if (txn.budgetId === budget.id) catSpentRaw += toFiniteNumber(txn.amount, 0);
    }
    let catPendingRaw = 0;
    for (const r of pendingReimbursements) {
      if (r.budgetId === budget.id) catPendingRaw += toFiniteNumber(r.amount, 0);
    }
    const catSpent = roundMoney(catSpentRaw);
    const catPending = roundMoney(catPendingRaw);
    const catUsed = roundMoney(catSpent + catPending);
    const rate = amount > 0 ? round((catUsed / amount) * 100) : 0;
    return {
      ...budget,
      spent: catSpent,
      pending: catPending,
      used: catUsed,
      rate,
      health: budgetHealthForRate(rate),
    };
  });

  const reimbursements = rawReimbursements
    .slice()
    .sort((a, b) => textCompare(b.submittedAt, a.submittedAt) || textCompare(a.id, b.id))
    .map((r) => ({
      ...r,
      progress: reimbursementProgress(r.status),
      pending: isPendingReimbursement(r.status),
    }));

  const transactions = rawTransactions
    .slice()
    .sort((a, b) => textCompare(b.date, a.date) || textCompare(a.id, b.id));

  const counts = {
    total: rawReimbursements.length,
    pendingCount: pendingReimbursements.length,
    paidCount: rawReimbursements.filter((r) => r.status === '已打款').length,
    rejectedCount: rawReimbursements.filter((r) => r.status === '已驳回').length,
  };

  const budget = {
    total: budgetTotal,
    spent,
    pending,
    used,
    available,
    executionRate,
    health,
    incomeReceived,
    categories,
    reimbursements,
    transactions,
    counts,
  };

  // ---- 额外项目 ----
  const projectItems = rawProjects.slice().sort(cmpOrderId);
  const projects = {
    items: projectItems,
    count: projectItems.length,
    avgProgress: projectItems.length > 0 ? round(mean(projectItems.map((p) => toFiniteNumber(p.progress, 0)))) : 0,
    totalBudget: roundMoney(projectItems.reduce((sum, p) => sum + toFiniteNumber(p.budget, 0), 0)),
    totalSpent: roundMoney(projectItems.reduce((sum, p) => sum + toFiniteNumber(p.spent, 0), 0)),
  };

  // ---- 加工商 ----
  const manufacturerItems = rawManufacturers.slice().sort(cmpOrderId);
  const manufacturerRatings = manufacturerItems.map((m) => toFiniteNumber(m.rating, 0));
  const manufacturers = {
    items: manufacturerItems,
    count: manufacturerItems.length,
    avgRating: manufacturerItems.length > 0 ? Math.round(mean(manufacturerRatings) * 10) / 10 : 0,
    avgOnTime: manufacturerItems.length > 0 ? round(mean(manufacturerItems.map((m) => toFiniteNumber(m.onTimeRate, 0)))) : 0,
    totalAmount: roundMoney(manufacturerItems.reduce((sum, m) => sum + toFiniteNumber(m.totalAmount, 0), 0)),
    orderCount: manufacturerItems.reduce((sum, m) => sum + toFiniteNumber(m.orderCount, 0), 0),
  };

  // ---- 赞助 ----
  const sponsorItems = rawSponsors.slice().sort(cmpOrderId);
  let committed = 0;
  let received = 0;
  let activeCount = 0;
  let negotiatingCount = 0;
  for (const sponsor of sponsorItems) {
    committed += toFiniteNumber(sponsor.amount, 0);
    received += toFiniteNumber(sponsor.received, 0);
    if (sponsor.status !== '已结束') activeCount += 1;
    if (sponsor.status === '洽谈中') negotiatingCount += 1;
  }
  committed = roundMoney(committed);
  received = roundMoney(received);
  const sponsors = {
    items: sponsorItems,
    committed,
    received,
    activeCount,
    negotiatingCount,
    collectionRate: committed > 0 ? round((received / committed) * 100) : 0,
  };

  // ---- 打印任务 ----
  const printJobItems = rawPrintJobs
    .slice()
    .sort((a, b) => textCompare(b.startedAt, a.startedAt) || textCompare(a.id, b.id));
  let done = 0;
  let failed = 0;
  let ended = 0;
  let printing = 0;
  let totalMinutes = 0;
  let totalGrams = 0;
  for (const job of printJobItems) {
    if (job.result === '完成') done += 1;
    else if (job.result === '失败') failed += 1;
    else if (job.result === '已结束') ended += 1;
    else if (job.result === '打印中') printing += 1;
    if (typeof job.durationMinutes === 'number' && Number.isFinite(job.durationMinutes)) totalMinutes += job.durationMinutes;
    if (typeof job.materialGrams === 'number' && Number.isFinite(job.materialGrams)) totalGrams += job.materialGrams;
  }
  const successDenominator = done + failed + ended;
  const printJobs = {
    items: printJobItems,
    total: printJobItems.length,
    done,
    failed,
    ended,
    printing,
    successRate: successDenominator > 0 ? round((done / successDenominator) * 100) : 0,
    totalMinutes: roundMoney(totalMinutes),
    totalGrams: roundMoney(totalGrams),
  };

  // ---- 打印机 ----
  const printerItems = rawPrinters.slice().sort(sortByName);
  const printers = {
    items: printerItems,
    total: printerItems.length,
    online: printerItems.filter((p) => p.connected === true).length,
    printing: printerItems.filter((p) => p.state === 'printing').length,
  };

  return {
    team,
    vehicles,
    tasks: taskStats,
    members,
    budget,
    projects,
    manufacturers,
    sponsors,
    printJobs,
    printers,
  };
}

/* ==========================================================================
   只读脱敏大屏接口：/api/display
   - 按当前活跃赛季过滤（与前端 store.js 的赛季规则同构）
   - 严格白名单输出：绝不含预算 / 金额 / 联系方式 / 令牌等敏感字段
   ========================================================================== */

const DISPLAY_SEASON_SCOPED = Object.freeze([
  'vehicles', 'tasks', 'members', 'budgets', 'transactions', 'reimbursements', 'projects', 'manufacturers', 'sponsors',
]);
const DISPLAY_TASK_GRANULARITIES = Object.freeze(['day', 'week', 'month', 'season']);
const DISPLAY_PRIORITY_RANK = Object.freeze({ 高: 0, 中: 1, 低: 2 });

function displayChecklistItemDone(item) {
  return isPlainObject(item) && (item.done === true || item.checked === true);
}

/** 解析 settings.team.seasons 与 activeSeasonId；不存在/无效时返回 null（不做赛季过滤）。 */
function displaySeasonContext(collections) {
  const settingsList = list(collections, 'settings');
  const team = settingsList.find((item) => item.id === 'team') || settingsList[0] || {};
  const rawSeasons = Array.isArray(team.seasons) ? team.seasons : [];
  const seasons = [];
  const seen = new Set();
  for (const item of rawSeasons) {
    if (!isPlainObject(item)) continue;
    const id = aiText(item.id);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    seasons.push({
      id,
      name: aiText(item.name),
      status: item.status === 'archived' ? 'archived' : 'active',
      startDate: aiText(item.startDate),
      endDate: aiText(item.endDate),
    });
  }
  const activeSeasonId = aiText(team.activeSeasonId);
  if (!seasons.length || !activeSeasonId) return null;
  const activeSeason = seasons.find((item) => item.id === activeSeasonId)
    || seasons.find((item) => item.status === 'active')
    || seasons[seasons.length - 1];
  return {
    activeSeasonId: activeSeason.id,
    firstSeasonId: seasons[0].id,
    activeSeason,
    teamSetting: team,
  };
}

function displayFilteredCollections(collections, season) {
  const data = {};
  for (const name of COLLECTIONS) {
    const raw = collections?.[name];
    const items = Array.isArray(raw) ? raw.filter((item) => isPlainObject(item) && item.deleted !== true) : [];
    if (!season || name === 'settings' || !DISPLAY_SEASON_SCOPED.includes(name)) {
      data[name] = items;
    } else {
      data[name] = items.filter((item) => (aiText(item.seasonId) || season.firstSeasonId) === season.activeSeasonId);
    }
  }
  return data;
}

/**
 * 构建只读脱敏的大屏数据（GET /api/display）。
 * 返回字段严格白名单：team / vehicles / tasks / members / printers / updatedAt。
 */
export function buildDisplayPayload(collections = {}, options = {}) {
  const opts = isPlainObject(options) ? options : {};
  const now = opts.now instanceof Date && !Number.isNaN(opts.now.getTime()) ? opts.now : new Date();
  const today = typeof opts.today === 'string' && opts.today ? opts.today : todayYmd(now);
  const season = displaySeasonContext(collections);
  const data = displayFilteredCollections(collections, season);
  const summary = computeSummary(data, { today });
  const teamSetting = data.settings.find((item) => item.id === 'team') || data.settings[0] || {};
  const activeSeason = season?.activeSeason || null;
  const memberNameById = new Map(data.members.map((member) => [aiText(member.id), aiText(member.name)]));

  const team = {
    teamName: aiText(summary.team?.teamName),
    season: aiText(summary.team?.season) || aiText(activeSeason?.name),
    goal: aiText(summary.team?.goal),
    motto: aiText(summary.team?.motto),
    competitionDate: aiText(teamSetting.competitionDate) || aiText(activeSeason?.endDate) || '',
    operations: toFiniteNumber(summary.team?.operations, 0),
    overall: toFiniteNumber(summary.team?.overall, 0),
    groups: {
      mechanical: toFiniteNumber(summary.team?.groups?.mechanical, 0),
      electrical: toFiniteNumber(summary.team?.groups?.electrical, 0),
      algorithm: toFiniteNumber(summary.team?.groups?.algorithm, 0),
      hardware: toFiniteNumber(summary.team?.groups?.hardware, 0),
    },
  };

  const vehicles = (summary.vehicles || []).map((vehicle) => {
    const checklist = (Array.isArray(vehicle.checklist) ? vehicle.checklist : []).filter((item) => isPlainObject(item));
    return {
      id: aiText(vehicle.id),
      name: aiText(vehicle.name),
      code: aiText(vehicle.code),
      type: aiText(vehicle.type),
      icon: aiText(vehicle.icon),
      tone: aiText(vehicle.tone),
      status: aiText(vehicle.status),
      overall: toFiniteNumber(vehicle.overall, 0),
      progress: {
        mechanical: clamp(round(toFiniteNumber(vehicle.progress?.mechanical, 0)), 0, 100),
        electrical: clamp(round(toFiniteNumber(vehicle.progress?.electrical, 0)), 0, 100),
        algorithm: clamp(round(toFiniteNumber(vehicle.progress?.algorithm, 0)), 0, 100),
        hardware: clamp(round(toFiniteNumber(vehicle.progress?.hardware, 0)), 0, 100),
      },
      commissioned: vehicle.commissioned === true,
      serviceStatus: aiText(vehicle.serviceStatus),
      modules: (Array.isArray(vehicle.modules) ? vehicle.modules : []).map((module) => ({
        id: aiText(module.id),
        name: aiText(module.name),
        progress: clamp(round(toFiniteNumber(module.progress, 0)), 0, 100),
        manualProgress: clamp(round(toFiniteNumber(module.manualProgress, 0)), 0, 100),
        drivenByTasks: module.drivenByTasks === true,
        taskCount: Math.max(0, Math.round(toFiniteNumber(module.taskCount, 0))),
        doneCount: Math.max(0, Math.round(toFiniteNumber(module.doneCount, 0))),
      })),
      checklistDone: checklist.filter(displayChecklistItemDone).length,
      checklistTotal: checklist.length,
    };
  });

  const taskStats = summary.tasks || {};
  const taskItems = data.tasks
    .slice()
    .sort((a, b) => {
      const pa = DISPLAY_PRIORITY_RANK[aiText(a.priority)] ?? 3;
      const pb = DISPLAY_PRIORITY_RANK[aiText(b.priority)] ?? 3;
      if (pa !== pb) return pa - pb;
      const da = aiText(a.dueDate) || '9999-99-99';
      const db = aiText(b.dueDate) || '9999-99-99';
      return textCompare(da, db) || textCompare(a.id, b.id);
    })
    .map((task) => {
      const assigneeIds = assigneeIdsOf(task);
      const ownerId = aiText(task.ownerId) || assigneeIds[0] || '';
      const granularity = aiText(task.granularity);
      return {
        id: aiText(task.id),
        title: aiText(task.title),
        vehicleId: aiText(task.vehicleId),
        category: aiText(task.category),
        ownerId,
        ownerName: memberNameById.get(ownerId) || '',
        assigneeIds,
        status: aiText(task.status),
        priority: aiText(task.priority),
        progress: clamp(round(toFiniteNumber(task.progress, 0)), 0, 100),
        dueDate: aiText(task.dueDate),
        granularity: DISPLAY_TASK_GRANULARITIES.includes(granularity) ? granularity : '',
      };
    });
  const tasks = {
    total: toFiniteNumber(taskStats.total, 0),
    todo: toFiniteNumber(taskStats.todo, 0),
    doing: toFiniteNumber(taskStats.doing, 0),
    review: toFiniteNumber(taskStats.review, 0),
    done: toFiniteNumber(taskStats.done, 0),
    blocked: toFiniteNumber(taskStats.blocked, 0),
    overdue: toFiniteNumber(taskStats.overdue, 0),
    completionRate: toFiniteNumber(taskStats.completionRate, 0),
    items: taskItems,
  };

  const members = (summary.members || []).map((member) => ({
    id: aiText(member.id),
    name: aiText(member.name),
    group: aiText(member.group),
    role: aiText(member.role),
    status: aiText(member.status),
    avgProgress: clamp(round(toFiniteNumber(member.avgProgress, 0)), 0, 100),
    taskCount: toFiniteNumber(member.taskCount, 0),
    activeCount: toFiniteNumber(member.activeCount, 0),
    doneCount: toFiniteNumber(member.doneCount, 0),
    workloadPct: clamp(round(toFiniteNumber(member.workloadPct, 0)), 0, 100),
  }));

  const printerSummary = summary.printers || {};
  const printers = {
    total: toFiniteNumber(printerSummary.total, 0),
    online: toFiniteNumber(printerSummary.online, 0),
    printing: toFiniteNumber(printerSummary.printing, 0),
    items: (Array.isArray(printerSummary.items) ? printerSummary.items : []).map((printer) => {
      const percentage = typeof printer.percentage === 'number' && Number.isFinite(printer.percentage)
        ? clamp(round(printer.percentage), 0, 100)
        : null;
      const remainingMinutes = typeof printer.remainingMinutes === 'number' && Number.isFinite(printer.remainingMinutes) && printer.remainingMinutes >= 0
        ? round(printer.remainingMinutes)
        : null;
      return {
        id: aiText(printer.id),
        name: aiText(printer.name),
        state: aiText(printer.state),
        stateLabel: aiText(printer.stateLabel),
        percentage,
        remainingMinutes,
      };
    }),
  };

  return {
    team,
    vehicles,
    tasks,
    members,
    printers,
    updatedAt: nowIso(now),
  };
}

/* ==========================================================================
   AI 分析接口（多 Agent 协作）的数据构建：/api/ai/*
   ========================================================================== */

export const AI_API_VERSION = '1.0';

function aiText(value) {
  if (value === null || value === undefined) return '';
  return String(value).trim();
}

function aiMoney(value) {
  return roundMoney(toFiniteNumber(value, 0));
}

function aiVehicleCommissioned(vehicle, overall) {
  return vehicle?.commissioned === true || overall >= 100;
}

function aiServiceStatus(vehicle) {
  return VEHICLE_SERVICE_STATUSES.includes(vehicle?.serviceStatus) ? vehicle.serviceStatus : '待命中';
}

function aiYmdDiff(from, to) {
  const a = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(from || ''));
  const b = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(to || ''));
  if (!a || !b) return null;
  const t1 = Date.UTC(Number(a[1]), Number(a[2]) - 1, Number(a[3]));
  const t2 = Date.UTC(Number(b[1]), Number(b[2]) - 1, Number(b[3]));
  return Math.round((t1 - t2) / 86400000);
}

function aiShiftYmd(ymd, days) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(ymd || ''));
  if (!m) return '';
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  if (Number.isNaN(d.getTime())) return '';
  d.setUTCDate(d.getUTCDate() + days);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
}

function aiNormalizePart(part, manufacturers, kind) {
  const p = isPlainObject(part) ? part : {};
  const qty = Math.max(0, Math.round(toFiniteNumber(p.qty, 1)));
  const unitPrice = Math.max(0, aiMoney(p.unitPrice));
  const supplierId = aiText(p.supplierId);
  const mfr = supplierId ? manufacturers.find((m) => m.id === supplierId) : null;
  const supplierName = mfr ? (aiText(mfr.name) || '未命名加工商') : (aiText(p.supplierName) || '未指定供应商');
  return {
    id: aiText(p.id) || `${kind}-${supplierName}-${aiText(p.name)}`,
    kind,
    name: aiText(p.name) || '未命名零件',
    spec: aiText(p.spec),
    qty,
    unitPrice,
    subtotal: aiMoney(qty * unitPrice),
    supplierId,
    supplierName,
    supplierFavorite: mfr ? mfr.favorite === true : false,
    link: aiText(p.link),
    note: aiText(p.note),
  };
}

/** 全车队采购与整批报价汇总（纯函数，供 AI 快照 / 战报 / 分析使用）。 */
export function computeFleetProcurementSummary(collections = {}) {
  const vehicles = list(collections, 'vehicles').slice().sort(cmpOrderId);
  const manufacturers = list(collections, 'manufacturers');
  const transactions = list(collections, 'transactions');
  const tasks = list(collections, 'tasks');
  const groupMap = new Map();
  let totalStandard = 0;
  let totalMachined = 0;
  let quotedTotal = 0;
  let qty = 0;
  let itemCount = 0;

  const rows = vehicles.map((vehicle) => {
    const std = (Array.isArray(vehicle.standardParts) ? vehicle.standardParts : [])
      .map((part) => aiNormalizePart(part, manufacturers, 'standard'));
    const mach = (Array.isArray(vehicle.machinedParts) ? vehicle.machinedParts : [])
      .map((part) => aiNormalizePart(part, manufacturers, 'machined'));
    const stdTotal = aiMoney(std.reduce((sum, part) => sum + part.subtotal, 0));
    const machTotal = aiMoney(mach.reduce((sum, part) => sum + part.subtotal, 0));
    const total = aiMoney(stdTotal + machTotal);
    const batchQuoteTotal = Math.max(0, aiMoney(vehicle.batchQuoteTotal));
    const quoted = batchQuoteTotal > 0 ? batchQuoteTotal : total;
    const spent = aiMoney(transactions
      .filter((txn) => txn.type === '支出' && txn.vehicleId === vehicle.id)
      .reduce((sum, txn) => sum + toFiniteNumber(txn.amount, 0), 0));
    const budget = Math.max(0, aiMoney(vehicle.budget));
    const progress = vehicleCategoryDims(vehicle, tasks);
    const overall = vehicleOverallWithTasks(vehicle, tasks);
    const modules = vehicleModuleRows(vehicle, tasks);
    const commissioned = aiVehicleCommissioned(vehicle, overall);
    const serviceStatus = commissioned ? aiServiceStatus(vehicle) : '';
    const vehicleQty = std.reduce((sum, part) => sum + part.qty, 0) + mach.reduce((sum, part) => sum + part.qty, 0);

    for (const item of [...std, ...mach]) {
      const key = item.supplierId ? `mfr:${item.supplierId}` : `custom:${item.supplierName}`;
      if (!groupMap.has(key)) {
        groupMap.set(key, {
          key,
          supplierId: item.supplierId,
          name: item.supplierName,
          favorite: item.supplierFavorite,
          total: 0,
          standardTotal: 0,
          machinedTotal: 0,
          qty: 0,
          items: [],
        });
      }
      const group = groupMap.get(key);
      group.items.push({ ...item, vehicleId: vehicle.id, vehicleName: aiText(vehicle.name) || '未命名车辆' });
      group.total = aiMoney(group.total + item.subtotal);
      if (item.kind === 'standard') group.standardTotal = aiMoney(group.standardTotal + item.subtotal);
      else group.machinedTotal = aiMoney(group.machinedTotal + item.subtotal);
      group.qty += item.qty;
    }

    totalStandard = aiMoney(totalStandard + stdTotal);
    totalMachined = aiMoney(totalMachined + machTotal);
    quotedTotal = aiMoney(quotedTotal + quoted);
    qty += vehicleQty;
    itemCount += std.length + mach.length;

    return {
      id: vehicle.id,
      name: aiText(vehicle.name) || '未命名车辆',
      code: aiText(vehicle.code),
      type: aiText(vehicle.type),
      overall,
      commissioned,
      serviceStatus,
      budget,
      spent,
      partsEstimate: total,
      committed: aiMoney(spent + total),
      remaining: aiMoney(budget - spent - total),
      standardTotal: stdTotal,
      machinedTotal: machTotal,
      total,
      batchQuoteTotal,
      quotedTotal: quoted,
      savings: aiMoney(total - quoted),
      qty: vehicleQty,
      count: std.length + mach.length,
      progress,
      modules,
    };
  });

  const groups = [...groupMap.values()].sort((a, b) => {
    if (a.favorite !== b.favorite) return a.favorite ? -1 : 1;
    if (b.total !== a.total) return b.total - a.total;
    return String(a.name).localeCompare(String(b.name), 'zh-Hans-CN') || String(a.key).localeCompare(String(b.key));
  });
  const total = aiMoney(totalStandard + totalMachined);
  return {
    vehicles: rows,
    groups,
    totalStandard,
    totalMachined,
    total,
    quotedTotal,
    savings: aiMoney(total - quotedTotal),
    itemCount,
    qty,
    vehiclesWithParts: rows.filter((row) => row.count > 0).length,
    favorites: manufacturers.filter((m) => m.favorite === true).map((m) => ({
      id: m.id, name: aiText(m.name), rating: toFiniteNumber(m.rating, 0), status: aiText(m.status),
    })),
  };
}

/** 待关注事项（与前端 web/js/insights.js 的提醒中心同口径的精简版）。 */
export function computeAttention(collections = {}, summary = null, options = {}) {
  const today = typeof options.today === 'string' && options.today ? options.today : todayYmd(options.now instanceof Date ? options.now : new Date());
  const now = options.now instanceof Date ? options.now : new Date();
  const data = {};
  for (const key of COLLECTIONS) data[key] = list(collections, key);
  const sum = summary && typeof summary === 'object' ? summary : computeSummary(data, { today });
  const items = [];
  const push = (item) => items.push({ level: 'info', category: 'tasks', ...item });
  const tasks = data.tasks;
  const openTasks = tasks.filter((task) => task.status !== '已完成');
  const overdueTasks = openTasks.filter((task) => /^\d{4}-\d{2}-\d{2}$/.test(String(task.dueDate || '')) && task.dueDate < today);
  if (overdueTasks.length) {
    push({
      id: 'tasks-overdue', level: 'danger', category: 'tasks', title: `${overdueTasks.length} 项任务已逾期`,
      detail: `最早：${aiText(overdueTasks[0].title) || '未命名任务'}（${overdueTasks[0].dueDate}）`,
      action: { type: 'route', route: 'progress' },
    });
  }
  const dueToday = openTasks.filter((task) => String(task.dueDate || '') === today);
  if (dueToday.length) {
    push({
      id: 'tasks-due-today', level: 'warning', category: 'tasks', title: `${dueToday.length} 项任务今天截止`,
      detail: dueToday.slice(0, 2).map((t) => aiText(t.title) || '未命名任务').join('、'),
      action: { type: 'route', route: 'progress' },
    });
  }
  const blocked = tasks.filter((task) => task.status === '受阻');
  if (blocked.length) {
    push({
      id: 'tasks-blocked', level: 'warning', category: 'tasks', title: `${blocked.length} 项任务受阻`,
      detail: blocked.slice(0, 2).map((t) => aiText(t.title) || '未命名任务').join('、'),
      action: { type: 'route', route: 'progress' },
    });
  }
  const budget = sum.budget || {};
  if (toFiniteNumber(budget.total, 0) > 0 && toFiniteNumber(budget.used, 0) > toFiniteNumber(budget.total, 0)) {
    push({
      id: 'budget-over', level: 'danger', category: 'finance', title: '队伍预算已超支',
      detail: `总预算 ¥${roundMoney(budget.total)} · 已占用 ¥${roundMoney(budget.used)}`,
      action: { type: 'route', route: 'finance' },
    });
  } else if (toFiniteNumber(budget.executionRate, 0) >= 85) {
    push({
      id: 'budget-warn', level: 'warning', category: 'finance', title: `预算已使用 ${toFiniteNumber(budget.executionRate, 0)}%`,
      detail: `剩余可用 ¥${roundMoney(budget.available)}`,
      action: { type: 'route', route: 'finance' },
    });
  }
  const pendingCount = toFiniteNumber(budget.counts?.pendingCount, 0);
  if (pendingCount > 0) {
    push({
      id: 'reimburse-pending', level: 'warning', category: 'finance', title: `${pendingCount} 张报销单待处理`,
      detail: `在途金额 ¥${roundMoney(budget.pending)}`,
      action: { type: 'route', route: 'finance' },
    });
  }
  const vehicleRows = data.vehicles.slice().sort(cmpOrderId).map((vehicle) => {
    const overall = vehicleOverallWithTasks(vehicle, data.tasks);
    const commissioned = aiVehicleCommissioned(vehicle, overall);
    return { vehicle, overall, commissioned, serviceStatus: commissioned ? aiServiceStatus(vehicle) : '' };
  });
  const maintenance = vehicleRows.filter((row) => row.commissioned && row.serviceStatus === '维护中');
  if (maintenance.length) {
    push({
      id: 'vehicles-maintenance', level: 'warning', category: 'maintenance', title: `${maintenance.length} 台在编车辆维护中`,
      detail: maintenance.slice(0, 3).map((row) => aiText(row.vehicle.name) || '未命名车辆').join('、'),
      action: { type: 'route', route: 'maintenance', status: '维护中' },
    });
  }
  for (const row of vehicleRows) {
    if (row.commissioned) continue;
    const diff = aiYmdDiff(row.vehicle.dueDate, today);
    if (diff !== null && diff <= 7) {
      push({
        id: `vehicle-due-${row.vehicle.id}`, level: diff < 0 ? 'warning' : 'info', category: 'vehicles',
        title: `${aiText(row.vehicle.name) || '未命名车辆'}${diff < 0 ? ` 目标节点已逾期 ${Math.abs(diff)} 天` : ` ${diff === 0 ? '今天' : `${diff} 天后`}到目标节点`}`,
        detail: `当前总进度 ${row.overall}%（距在编还差 ${Math.max(0, 100 - row.overall)}%）`,
        action: { type: 'route', route: 'vehicles', vehicleId: row.vehicle.id },
      });
    }
  }
  const transactions = data.transactions;
  for (const row of vehicleRows) {
    const budgetValue = aiMoney(row.vehicle.budget);
    if (budgetValue <= 0) continue;
    const spent = aiMoney(transactions.filter((tx) => tx.type === '支出' && tx.vehicleId === row.vehicle.id).reduce((s, tx) => s + toFiniteNumber(tx.amount, 0), 0));
    const parts = [...(Array.isArray(row.vehicle.standardParts) ? row.vehicle.standardParts : []), ...(Array.isArray(row.vehicle.machinedParts) ? row.vehicle.machinedParts : [])];
    const partsTotal = aiMoney(parts.reduce((sum, part) => sum + Math.max(0, Math.round(toFiniteNumber(part.qty, 1))) * Math.max(0, aiMoney(part.unitPrice)), 0));
    if (spent + partsTotal > budgetValue) {
      push({
        id: `vehicle-budget-over-${row.vehicle.id}`, level: 'warning', category: 'vehicles',
        title: `${aiText(row.vehicle.name) || '未命名车辆'} 车辆预算超支 ¥${roundMoney(spent + partsTotal - budgetValue)}`,
        detail: `预算 ¥${budgetValue} · 已花 ¥${spent} · 采购预估 ¥${partsTotal}`,
        action: { type: 'route', route: 'vehicles', vehicleId: row.vehicle.id },
      });
    }
  }
  const pj = sum.printJobs || {};
  const printerSummary = sum.printers || {};
  if (toFiniteNumber(printerSummary.printing, 0) > 0) {
    push({
      id: 'printers-printing', level: 'info', category: 'printers', title: `${printerSummary.printing} 台打印机正在打印`,
      detail: `在线 ${printerSummary.online}/${printerSummary.total} 台`,
      action: { type: 'route', route: 'printers' },
    });
  } else if (toFiniteNumber(printerSummary.total, 0) > 0 && toFiniteNumber(printerSummary.online, 0) === 0) {
    push({
      id: 'printers-offline', level: 'warning', category: 'printers', title: `${printerSummary.total} 台打印机全部离线`,
      detail: '检查 MQTT 配置或 Bambu 数据目录连接状态', action: { type: 'route', route: 'printers' },
    });
  }
  const weekAgo = aiShiftYmd(today, -7);
  const recentFailed = data.printJobs.filter((job) => job.result === '失败' && String(job.startedAt || '').slice(0, 10) >= weekAgo);
  if (recentFailed.length) {
    push({
      id: 'printers-failed', level: 'warning', category: 'printers', title: `近 7 天打印失败 ${recentFailed.length} 次`,
      detail: recentFailed.slice(0, 2).map((j) => aiText(j.taskName) || '打印任务').join('、'),
      action: { type: 'route', route: 'printers' },
    });
  }
  for (const sponsor of data.sponsors) {
    if (sponsor.status === '已结束' || toFiniteNumber(sponsor.received, 0) >= toFiniteNumber(sponsor.amount, 0)) continue;
    const diff = aiYmdDiff(sponsor.dueDate, today);
    if (diff !== null && diff <= 30) {
      push({
        id: `sponsor-due-${sponsor.id}`, level: diff < 0 ? 'warning' : 'info', category: 'sponsors',
        title: `赞助回款待跟进：${aiText(sponsor.name) || '未命名赞助商'}`,
        detail: `应收 ¥${roundMoney(Math.max(0, toFiniteNumber(sponsor.amount, 0) - toFiniteNumber(sponsor.received, 0)))} · ${diff < 0 ? `已逾期 ${Math.abs(diff)} 天` : `${diff} 天后截止`}`,
        action: { type: 'route', route: 'sponsors' },
      });
    }
  }
  for (const project of data.projects) {
    if (project.status === '已完成' || project.status === '已暂停') continue;
    const diff = aiYmdDiff(project.dueDate, today);
    if (diff !== null && diff <= 14) {
      push({
        id: `project-due-${project.id}`, level: diff < 0 ? 'warning' : 'info', category: 'projects',
        title: `${aiText(project.name) || '未命名项目'}${diff < 0 ? ` 已逾期 ${Math.abs(diff)} 天` : ` ${diff === 0 ? '今天' : `${diff} 天后`}到节点`}`,
        detail: `进度 ${toFiniteNumber(project.progress, 0)}%`,
        action: { type: 'route', route: 'finance' },
      });
    }
  }
  const syncStatus = isPlainObject(options.status?.sync) ? options.status.sync : {};
  if (syncStatus.lastError) {
    push({
      id: 'sync-error', level: 'warning', category: 'sync', title: '同步最近一次失败',
      detail: aiText(syncStatus.lastError).slice(0, 120), action: { type: 'route', route: 'settings' },
    });
  }
  const levelOrder = { danger: 0, warning: 1, info: 2, success: 3 };
  items.sort((a, b) => (levelOrder[a.level] ?? 9) - (levelOrder[b.level] ?? 9) || String(a.id).localeCompare(String(b.id)));
  const counts = { danger: 0, warning: 0, info: 0, success: 0, total: items.length };
  for (const item of items) {
    if (item.level in counts) counts[item.level] += 1;
  }
  return {
    generatedAt: nowIso(now), today, items, counts,
    levelMeta: { danger: '紧急', warning: '关注', info: '提示', success: '正常' },
    categoryLabel: { tasks: '任务', finance: '财务', vehicles: '车辆', maintenance: '维护', printers: '打印', sponsors: '赞助', projects: '项目', sync: '同步' },
  };
}

export function describeDataSchema() {
  return {
    collections: [...COLLECTIONS],
    vehicleStatuses: ['预研中', '设计中', '加工中', '装配中', '联调中', '测试中', '已完成'],
    vehicleServiceStatuses: [...VEHICLE_SERVICE_STATUSES],
    taskStatuses: [...TASK_STATUSES],
    taskCategories: [...MEMBER_GROUPS],
    memberStatuses: ['在队', '休假', '离队'],
    reimbursementStatuses: [...REIMBURSEMENT_STATUSES],
    projectStatuses: ['规划中', '进行中', '待验收', '已完成', '已暂停'],
    manufacturerStatuses: ['核心合作', '合作中', '观察中', '暂停合作'],
    sponsorStatuses: ['洽谈中', '已签约', '部分到账', '已到账', '已结束'],
    derived: {
      vehicleOverall: 'round(mean(mechanical, electrical, algorithm, hardware))，各维度 0–100 四舍五入',
      commissioned: 'overall >= 100 或 vehicle.commissioned === true；commissionedAt 为在编日期',
      serviceStatus: '在编车辆：待命中 / 调试中 / 维护中 / 退役',
      budgetUsed: 'spent + pending（支出流水 + 在途报销）',
      partsSubtotal: 'qty × unitPrice 保留 2 位；batchQuoteTotal > 0 时整批报价替代明细合计',
    },
    extendedFields: {
      vehicles: ['icon', 'tone', 'budget', 'standardParts', 'machinedParts', 'batchQuoteTotal', 'batchQuoteNote', 'commissioned', 'commissionedAt', 'serviceStatus', 'statusLog'],
      manufacturers: ['favorite'],
    },
  };
}

/** 构建整队 AI 快照（供外部 AI / 多 Agent 读取）。 */
export function buildAiSnapshot(collections = {}, options = {}) {
  const data = {};
  for (const key of COLLECTIONS) data[key] = list(collections, key);
  const now = options.now instanceof Date ? options.now : new Date();
  const today = typeof options.today === 'string' && options.today ? options.today : todayYmd(now);
  const summary = computeSummary(data, { today });
  const attention = computeAttention(data, summary, { today, now, status: options.status });
  const procurement = computeFleetProcurementSummary(data);
  const vehicles = summary.vehicles.map((vehicle) => ({
    id: vehicle.id,
    name: vehicle.name,
    code: vehicle.code,
    type: vehicle.type,
    status: vehicle.status,
    ownerId: vehicle.ownerId,
    dueDate: vehicle.dueDate,
    overall: vehicle.overall,
    progress: vehicle.progress,
    commissioned: vehicle.commissioned,
    commissionedAt: aiText(vehicle.commissionedAt),
    serviceStatus: vehicle.serviceStatus,
    budget: aiMoney(vehicle.budget),
    modules: Array.isArray(vehicle.modules) ? vehicle.modules : [],
  }));
  const serviceCounts = { 待命中: 0, 调试中: 0, 维护中: 0, 退役: 0 };
  const summaryVehicleById = new Map(vehicles.map((vehicle) => [vehicle.id, vehicle]));
  const commissionedRaw = data.vehicles.filter((vehicle) => summaryVehicleById.get(vehicle.id)?.commissioned === true);
  for (const vehicle of commissionedRaw) {
    const status = aiServiceStatus(vehicle);
    if (status in serviceCounts) serviceCounts[status] += 1;
  }
  const maintenance = {
    commissionedCount: commissionedRaw.length,
    counts: serviceCounts,
    vehicles: vehicles.filter((v) => v.commissioned).map((v) => {
      const raw = data.vehicles.find((item) => item.id === v.id) || {};
      return {
        ...v,
        statusLog: (Array.isArray(raw.statusLog) ? raw.statusLog : []).slice(-5).map((entry) => ({
          at: aiText(entry?.at), status: aiText(entry?.status), note: aiText(entry?.note),
        })),
      };
    }),
    inDevelopment: vehicles.filter((v) => !v.commissioned).map((v) => ({
      id: v.id, name: v.name, code: v.code, overall: v.overall, dueDate: v.dueDate,
      gap: Math.max(0, 100 - v.overall),
    })),
  };
  const dataRev = sha1Hex(canonicalJSON(data)).slice(0, 16);
  const snapshot = {
    ok: true,
    apiVersion: AI_API_VERSION,
    mode: options.mode || 'local',
    generatedAt: nowIso(now),
    dataRev,
    etag: dataRev,
    agent: aiText(options.agentId).slice(0, 80),
    counts: Object.fromEntries(COLLECTIONS.map((key) => [key, data[key].length])),
    team: summary.team,
    summary,
    vehicles,
    maintenance,
    attention,
    procurement,
    schema: describeDataSchema(),
    agentGuide: {
      readOnly: '所有 GET 接口只读且并发安全；If-None-Match 传 ETag/dataRev 可 304。',
      writes: '写回数据请使用 POST /api/ai/apply，带 baseUpdatedAt/baseRev 做条件写，冲突 409 后重新读取快照再试。',
      sharedLists: '共享待办/结论建议写入 tasks 或 projects（避免并发覆盖 settings.team 整条记录）。',
    },
  };
  if (!options.compact) snapshot.collections = data;
  return snapshot;
}

/** 意图对应的 AI 查询数据切片。 */
export function aiQuerySlice(intent, snapshot) {
  const sum = snapshot.summary || {};
  const briefBudget = sum.budget ? {
    total: sum.budget.total, spent: sum.budget.spent, pending: sum.budget.pending, used: sum.budget.used,
    available: sum.budget.available, executionRate: sum.budget.executionRate, health: sum.budget.health,
  } : {};
  switch (intent) {
    case 'progress':
      return { team: snapshot.team, tasks: sum.tasks, budget: briefBudget, vehicles: snapshot.vehicles, attention: snapshot.attention };
    case 'vehicles':
      return { vehicles: snapshot.vehicles, maintenance: snapshot.maintenance, attention: snapshot.attention };
    case 'finance':
      return { budget: sum.budget };
    case 'printers':
      return { printJobs: sum.printJobs, printers: sum.printers };
    case 'members':
      return { members: sum.members };
    case 'projects':
      return { projects: sum.projects };
    case 'sponsors':
      return { sponsors: sum.sponsors };
    case 'manufacturers':
      return { manufacturers: sum.manufacturers, procurement: snapshot.procurement };
    default:
      return { team: snapshot.team, attention: snapshot.attention, procurement: snapshot.procurement };
  }
}

/** 服务端生成的 Markdown 队伍战报（不依赖 web/ 前端文件，Docker 镜像可用）。 */
export function buildAiReport(collections = {}, options = {}) {
  const now = options.now instanceof Date ? options.now : new Date();
  const today = typeof options.today === 'string' && options.today ? options.today : todayYmd(now);
  const snapshot = buildAiSnapshot(collections, { ...options, today, now });
  const sum = snapshot.summary;
  const team = sum.team || {};
  const procurement = snapshot.procurement;
  const attention = snapshot.attention;
  const lines = [];
  const stamp = Number.isNaN(now.getTime()) ? today : `${today} ${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
  const money = (value) => `¥${roundMoney(value)}`;
  lines.push(`# ${options.title || 'RoboMonitor · 队伍战报'}（${today}）`);
  lines.push('');
  lines.push(`> 生成时间：${stamp} · 数据版本：${snapshot.dataRev} · 由 RoboMonitor AI 分析接口生成`);
  lines.push('');
  lines.push('## 一、队伍概览');
  lines.push('');
  lines.push(`- 队伍总进度：**${toFiniteNumber(team.overall, 0)}%**（机械 ${toFiniteNumber(team.groups?.mechanical, 0)}% · 电控 ${toFiniteNumber(team.groups?.electrical, 0)}% · 算法 ${toFiniteNumber(team.groups?.algorithm, 0)}% · 硬件 ${toFiniteNumber(team.groups?.hardware, 0)}% · 运营 ${toFiniteNumber(team.operations, 0)}%）`);
  lines.push(`- 战队：${aiText(team.teamName) || '未设置'} · 赛季：${aiText(team.season) || '未设置'}${team.goal ? ` · 目标：${aiText(team.goal)}` : ''}`);
  lines.push(`- 车辆：${snapshot.vehicles.length} 台（正式在编 ${snapshot.maintenance.commissionedCount} 台）`);
  lines.push('');
  lines.push('## 二、车辆进度');
  lines.push('');
  if (snapshot.vehicles.length) {
    lines.push('| 车辆 | 车号 | 车型 | 总进度 | 机械 | 电控 | 算法 | 硬件 | 在编 / 状态 |');
    lines.push('| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | --- |');
    for (const v of snapshot.vehicles) {
      const state = v.commissioned ? `正式在编 · ${v.serviceStatus}` : `研发中 · 差 ${Math.max(0, 100 - v.overall)}%`;
      lines.push(`| ${v.name || '未命名车辆'} | ${v.code || '—'} | ${v.type || '—'} | ${v.overall}% | ${v.progress.mechanical}% | ${v.progress.electrical}% | ${v.progress.algorithm}% | ${v.progress.hardware}% | ${state} |`);
    }
  } else {
    lines.push('（暂无车辆）');
  }
  lines.push('');
  lines.push('## 三、任务');
  lines.push('');
  const task = sum.tasks || {};
  lines.push(`- 共 ${toFiniteNumber(task.total, 0)} 项：已完成 ${toFiniteNumber(task.done, 0)} · 进行中 ${toFiniteNumber(task.doing, 0)} · 待验收 ${toFiniteNumber(task.review, 0)} · 待开始 ${toFiniteNumber(task.todo, 0)} · 受阻 ${toFiniteNumber(task.blocked, 0)}`);
  lines.push(`- 完成率 ${toFiniteNumber(task.completionRate, 0)}% · 逾期 ${toFiniteNumber(task.overdue, 0)} 项`);
  lines.push('');
  lines.push('## 四、预算与报销');
  lines.push('');
  const budget = sum.budget || {};
  lines.push(`- 总预算 ${money(budget.total)} · 已占用 ${money(budget.used)}（已花 ${money(budget.spent)} + 在途 ${money(budget.pending)}）· 剩余 ${money(budget.available)} · 执行率 ${toFiniteNumber(budget.executionRate, 0)}%`);
  lines.push(`- 报销：待处理 ${toFiniteNumber(budget.counts?.pendingCount, 0)} 张（在途 ${money(budget.pending)}）· 已打款 ${toFiniteNumber(budget.counts?.paidCount, 0)} 张 · 已驳回 ${toFiniteNumber(budget.counts?.rejectedCount, 0)} 张`);
  if (Array.isArray(budget.categories) && budget.categories.length) {
    lines.push('');
    lines.push('| 预算分类 | 额度 | 已用 | 使用率 |');
    lines.push('| --- | ---: | ---: | ---: |');
    for (const cat of budget.categories) {
      lines.push(`| ${cat.name || '未命名分类'} | ${money(cat.amount)} | ${money(cat.used)} | ${toFiniteNumber(cat.rate, 0)}% |`);
    }
  }
  lines.push('');
  lines.push('## 五、采购与报价');
  lines.push('');
  lines.push(`- 全队采购：${procurement.itemCount} 项 / ${procurement.qty} 件 · 明细预估 ${money(procurement.total)}（标准件 ${money(procurement.totalStandard)} · 加工件 ${money(procurement.totalMachined)}）`);
  lines.push(`- 整批议价合计 ${money(procurement.quotedTotal)}${procurement.savings !== 0 ? `（较明细${procurement.savings >= 0 ? '节省' : '超出'} ${money(Math.abs(procurement.savings))}）` : ''}`);
  if (procurement.favorites.length) {
    lines.push(`- 优质供应商收藏：${procurement.favorites.map((m) => m.name || '未命名加工商').join('、')}`);
  }
  if (procurement.groups.length) {
    lines.push('');
    lines.push('| 供应商 / 加工商 | 项数 | 件数 | 标准件 | 加工件 | 合计 |');
    lines.push('| --- | ---: | ---: | ---: | ---: | ---: |');
    for (const group of procurement.groups) {
      lines.push(`| ${group.favorite ? '★ ' : ''}${group.name} | ${group.items.length} | ${group.qty} | ${money(group.standardTotal)} | ${money(group.machinedTotal)} | ${money(group.total)} |`);
    }
  }
  lines.push('');
  lines.push('## 六、在编车辆维护');
  lines.push('');
  const sc = snapshot.maintenance.counts;
  lines.push(`- 正式在编 ${snapshot.maintenance.commissionedCount} 台：待命中 ${sc['待命中']} · 调试中 ${sc['调试中']} · 维护中 ${sc['维护中']} · 退役 ${sc['退役']}`);
  for (const v of snapshot.maintenance.vehicles) {
    if (v.serviceStatus === '维护中' || v.serviceStatus === '调试中') {
      lines.push(`  - ${v.name}：${v.serviceStatus}${v.commissionedAt ? `（在编于 ${v.commissionedAt}）` : ''}`);
    }
  }
  lines.push('');
  lines.push('## 七、打印机');
  lines.push('');
  const pj = sum.printJobs || {};
  const pr = sum.printers || {};
  lines.push(`- 打印机 ${toFiniteNumber(pr.total, 0)} 台（在线 ${toFiniteNumber(pr.online, 0)} · 打印中 ${toFiniteNumber(pr.printing, 0)}）`);
  lines.push(`- 打印任务 ${toFiniteNumber(pj.total, 0)} 条：完成 ${toFiniteNumber(pj.done, 0)} · 失败 ${toFiniteNumber(pj.failed, 0)} · 已结束 ${toFiniteNumber(pj.ended, 0)} · 打印中 ${toFiniteNumber(pj.printing, 0)} · 成功率 ${toFiniteNumber(pj.successRate, 0)}%`);
  lines.push('');
  lines.push('## 八、赞助与项目');
  lines.push('');
  const sp = sum.sponsors || {};
  const proj = sum.projects || {};
  lines.push(`- 赞助：承诺 ${money(sp.committed)} · 已到账 ${money(sp.received)} · 到账率 ${toFiniteNumber(sp.collectionRate, 0)}%`);
  lines.push(`- 额外项目：${toFiniteNumber(proj.count, 0)} 个 · 平均进度 ${toFiniteNumber(proj.avgProgress, 0)}% · 预算 ${money(proj.totalBudget)} · 已花 ${money(proj.totalSpent)}`);
  lines.push('');
  lines.push('## 九、待关注提醒');
  lines.push('');
  if (attention.items.length) {
    for (const item of attention.items.slice(0, 10)) {
      lines.push(`- 【${attention.levelMeta[item.level] || item.level}】${item.title}${item.detail ? ` — ${item.detail}` : ''}`);
    }
  } else {
    lines.push('- 暂无需要关注的提醒。');
  }
  lines.push('');
  return lines.join('\n');
}

/** AI 接口清单与协作约定。 */
export function buildAiManifest(options = {}) {
  const mode = options.mode || 'local';
  const authDescription = mode === 'server'
    ? 'server 模式：Authorization: Bearer <token>，优先 RM_AI_TOKEN，其次 RM_BOT_TOKEN，最后 RM_SYNC_TOKEN。'
    : 'local 模式：仅允许本机 127.0.0.1/localhost/[::1] 访问（Host/Origin 校验），无需令牌。';
  const now = options.now instanceof Date ? options.now : new Date();
  return {
    ok: true,
    service: 'robo-master-monitor',
    apiVersion: AI_API_VERSION,
    mode,
    generatedAt: nowIso(now),
    auth: {
      mode: mode === 'server' ? 'bearer' : 'local-only',
      description: authDescription,
      header: 'Authorization: Bearer <token>',
    },
    multiAgent: {
      agentHeader: 'X-Agent-Id: <agent-name>（可选，回显在 snapshot.agent 与日志中，不参与鉴权）',
      concurrency: 'GET 接口只读且并发安全；写回使用 POST /api/ai/apply，必须提供 baseUpdatedAt 或 baseRev 做条件写；任一冲突默认整批返回 409 且不写入；冲突后重新 GET /api/ai/snapshot 再重试。',
      idempotency: '重复提交同一 baseUpdatedAt 会因版本已变化而返回 409（表示已应用或已过期）。',
      sharedLists: '共享待办/结论请写入 tasks 或 projects（避免多 Agent 并发覆盖 settings.team 整条记录）；供应商收藏写在 manufacturers.favorite。',
      limits: '单次 apply 最多 500 条；请求体上限 4 MB；快照支持 compact=1 与 If-None-Match 304。',
    },
    endpoints: [
      { method: 'GET', path: '/api/ai/manifest', modes: ['local', 'server'], description: '接口清单、数据字段、枚举与多 Agent 协作约定' },
      { method: 'GET', path: '/api/ai/snapshot', modes: ['local', 'server'], query: { compact: '1 时省略原始 collections 数组' }, headers: { 'If-None-Match': '可选，传 ETag/dataRev 可返回 304' }, description: '整队完整快照：summary + vehicles + maintenance + procurement + attention + 原始 collections' },
      { method: 'GET', path: '/api/ai/report', modes: ['local', 'server'], query: { format: 'markdown（默认）或 json' }, description: 'Markdown 队伍战报与待关注提醒' },
      { method: 'POST', path: '/api/ai/query', modes: ['local', 'server'], body: { question: '中文问题，如「分析预算风险」「哪些车需要维护」「进度怎么样」', include: '可选，返回额外数据切片名称数组' }, description: '意图识别 + 文本回答 + 对应结构化数据切片' },
      { method: 'POST', path: '/api/ai/apply', modes: ['local', 'server'], body: { agentId: '可选', failsOnConflict: '默认 true；false 时跳过冲突项继续应用其余', changes: '[{ collection, id, data?, deleted?, baseUpdatedAt?, baseRev? }]（最多 500 条）' }, description: '多 Agent 条件批量写入（单事务）' },
      { method: 'GET', path: '/api/health', modes: ['local', 'server'], description: '健康检查（公开）' },
    ],
    schema: describeDataSchema(),
    examples: {
      curlSnapshot: 'curl -H "Authorization: Bearer $RM_AI_TOKEN" -H "X-Agent-Id: analyst-1" http://127.0.0.1:8787/api/ai/snapshot?compact=1',
      curlQuery: 'curl -X POST -H "Authorization: Bearer $RM_AI_TOKEN" -H "Content-Type: application/json" -d "{\\"question\\":\\"分析队伍进度与预算风险\\"}" http://127.0.0.1:8787/api/ai/query',
      curlApply: 'curl -X POST -H "Authorization: Bearer $RM_AI_TOKEN" -H "Content-Type: application/json" -d "{\\"agentId\\":\\"analyst-1\\",\\"changes\\":[{\\"collection\\":\\"tasks\\",\\"id\\":\\"tsk-ai-1\\",\\"data\\":{\\"title\\":\\"AI 建议：复盘底盘故障\\",\\"status\\":\\"待开始\\"},\\"baseUpdatedAt\\":\\"\\"}]}" http://127.0.0.1:8787/api/ai/apply',
    },
    prompts: [
      '分析当前队伍进度风险并给出三条可执行建议',
      '盘点预算与采购：哪些车超支或临近超支？',
      '哪些在编车辆需要维护/调试？打印与报销有什么积压？',
      '对比各车辆四维进度短板，建议下周重点任务',
    ],
  };
}
