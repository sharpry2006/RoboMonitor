import {
  REIMB_PENDING, REIMB_PROGRESS, TASK_STATUS_ORDER, byOrderThenId, clamp,
} from './utils.js';
import {
  mean, num, round, sum, taskAssigneeIds, todayISO,
} from './utils.js';
import {
  VEHICLE_SERVICE_STATUSES, vehicleCategoryDims, vehicleModuleRows, vehicleOverallWithTasks,
} from './vehicle-model.js';

const VEHICLE_DIMS = [
  ['mechanical', '机械'],
  ['electrical', '电控'],
  ['algorithm', '算法'],
  ['hardware', '硬件'],
];

const BUDGET_RATE = { good: 'success', warn: 'warning', over: 'danger' };

export function vehicleOverall(vehicle) {
  const progress = vehicle?.progress || {};
  return round(mean(VEHICLE_DIMS.map(([key]) => num(progress[key]))));
}

export function reimbursementProgress(status) {
  return REIMB_PROGRESS[status] ?? 0;
}

export function budgetHealth(rate, amount) {
  if (num(amount) > 0 && num(rate) >= 100) return 'over';
  if (num(rate) >= 85) return 'warn';
  return 'good';
}

export function computeTaskStats(tasks, today = todayISO()) {
  const result = {
    total: 0, todo: 0, doing: 0, review: 0, done: 0, blocked: 0, overdue: 0,
    completionRate: 0,
  };
  for (const task of tasks) {
    result.total += 1;
    if (task.status === '待开始') result.todo += 1;
    else if (task.status === '进行中') result.doing += 1;
    else if (task.status === '待验收') result.review += 1;
    else if (task.status === '已完成') result.done += 1;
    else if (task.status === '受阻') result.blocked += 1;
    if (task.status !== '已完成' && /^\d{4}-\d{2}-\d{2}$/.test(String(task.dueDate || '')) && task.dueDate < today) {
      result.overdue += 1;
    }
  }
  result.completionRate = result.total ? round((result.done / result.total) * 100) : 0;
  return result;
}

export function computeMemberStats(member, tasks) {
  const ownTasks = tasks
    .filter((task) => taskAssigneeIds(task).includes(member.id))
    .sort((a, b) => (TASK_STATUS_ORDER[a.status] ?? 9) - (TASK_STATUS_ORDER[b.status] ?? 9)
      || String(a.dueDate || '9999').localeCompare(String(b.dueDate || '9999')));
  const activeCount = ownTasks.filter((task) => ['进行中', '待验收', '受阻'].includes(task.status)).length;
  const doneCount = ownTasks.filter((task) => task.status === '已完成').length;
  const avgProgress = ownTasks.length ? round(mean(ownTasks, (task) => num(task.progress))) : 0;
  let workload = 0;
  for (const task of ownTasks) {
    if (task.status === '进行中') workload += 1.5;
    else if (task.status === '待验收') workload += 1;
    else if (task.status === '受阻') workload += 1;
    else if (task.status === '待开始') workload += 0.5;
  }
  return {
    ...member,
    tasks: ownTasks,
    taskCount: ownTasks.length,
    activeCount,
    doneCount,
    avgProgress,
    workloadPct: Math.min(100, round((workload / 6) * 100)),
  };
}

export function computeSummary(collections = {}, options = {}) {
  const data = collections || {};
  const today = options.today || todayISO();
  const teamSettings = (data.settings || []).find((item) => item.id === 'team') || {};
  const vehicles = [...(data.vehicles || [])].sort(byOrderThenId);
  const tasks = [...(data.tasks || [])].sort((a, b) => {
    const rank = (TASK_STATUS_ORDER[a.status] ?? 9) - (TASK_STATUS_ORDER[b.status] ?? 9);
    if (rank) return rank;
    return String(a.dueDate || '9999').localeCompare(String(b.dueDate || '9999'));
  });
  const members = [...(data.members || [])].sort(byOrderThenId);
  const budgets = [...(data.budgets || [])].sort(byOrderThenId);
  const transactions = [...(data.transactions || [])].sort((a, b) => {
    const date = String(b.date || '').localeCompare(String(a.date || ''));
    return date || String(a.id || '').localeCompare(String(b.id || ''));
  });
  const reimbursementsRaw = [...(data.reimbursements || [])].sort((a, b) => {
    const date = String(b.submittedAt || '').localeCompare(String(a.submittedAt || ''));
    return date || String(a.id || '').localeCompare(String(b.id || ''));
  });
  const projectsRaw = [...(data.projects || [])].sort((a, b) => {
    const due = String(a.dueDate || '9999').localeCompare(String(b.dueDate || '9999'));
    return due || String(a.id || '').localeCompare(String(b.id || ''));
  });
  const manufacturersRaw = [...(data.manufacturers || [])];
  const sponsorsRaw = [...(data.sponsors || [])];
  const printJobsRaw = [...(data.printJobs || [])].sort((a, b) => {
    return String(b.startedAt || '').localeCompare(String(a.startedAt || ''));
  });
  const printersRaw = [...(data.printers || [])].sort((a, b) => String(a.name || '').localeCompare(String(b.name || '')));

  // Vehicle progress & team group progress
  const vehicleItems = vehicles.map((vehicle) => {
    const overall = vehicleOverallWithTasks(vehicle, tasks);
    const dims = vehicleCategoryDims(vehicle, tasks);
    const legacyDims = vehicleCategoryDims(vehicle, []);
    const moduleRows = vehicleModuleRows(vehicle, tasks).map(({ tasks: _tasks, ...rest }) => rest);
    const commissioned = vehicle.commissioned === true || overall >= 100;
    const serviceStatus = commissioned
      ? (VEHICLE_SERVICE_STATUSES.includes(vehicle.serviceStatus) ? vehicle.serviceStatus : '待命中')
      : '';
    return { ...vehicle, progress: dims, legacyProgress: legacyDims, moduleRows, overall, commissioned, serviceStatus };
  });
  const groupProgress = {};
  for (const [key] of VEHICLE_DIMS) {
    groupProgress[key] = vehicleItems.length
      ? round(mean(vehicleItems, (vehicle) => num(vehicle.progress?.[key])))
      : 0;
  }
  const operations = clamp(num(teamSettings.operationsProgress), 0, 100);
  const teamOverall = round(mean([
    groupProgress.mechanical, groupProgress.electrical, groupProgress.algorithm,
    groupProgress.hardware, operations,
  ]));
  const team = {
    teamName: teamSettings.teamName || 'RoboMaster 战队',
    season: teamSettings.season || '2027 赛季',
    goal: teamSettings.goal || '',
    motto: teamSettings.motto || '',
    operations,
    overall: teamOverall,
    groups: groupProgress,
    vehicleAverage: vehicleItems.length ? round(mean(vehicleItems, (vehicle) => vehicle.overall)) : 0,
  };

  const taskStats = computeTaskStats(tasks, today);
  const memberItems = members.map((member) => computeMemberStats(member, tasks));

  // Budget
  const expenses = transactions.filter((transaction) => transaction.type === '支出' && num(transaction.amount) > 0);
  const income = transactions.filter((transaction) => transaction.type === '收入');
  const expenseByBudget = new Map();
  for (const transaction of expenses) {
    const id = transaction.budgetId || '';
    expenseByBudget.set(id, (expenseByBudget.get(id) || 0) + num(transaction.amount));
  }
  const reimbursementItems = reimbursementsRaw.map((item) => ({
    ...item,
    progress: reimbursementProgress(item.status),
    pending: REIMB_PENDING.has(item.status),
  }));
  const pendingByBudget = new Map();
  for (const item of reimbursementItems) {
    if (!item.pending) continue;
    const id = item.budgetId || '';
    pendingByBudget.set(id, (pendingByBudget.get(id) || 0) + num(item.amount));
  }
  const categoryItems = budgets.map((budget) => {
    const spent = expenseByBudget.get(budget.id) || 0;
    const pending = pendingByBudget.get(budget.id) || 0;
    const used = spent + pending;
    const rate = num(budget.amount) > 0 ? round((used / num(budget.amount)) * 100) : 0;
    return {
      ...budget, spent, pending, used, rate,
      health: budgetHealth(rate, budget.amount),
      available: num(budget.amount) - used,
    };
  });
  const totalBudget = sum(budgets, (budget) => num(budget.amount));
  const spent = sum(expenses, (transaction) => num(transaction.amount));
  const pending = sum(reimbursementItems.filter((item) => item.pending), (item) => num(item.amount));
  const used = spent + pending;
  const executionRate = totalBudget > 0 ? round((used / totalBudget) * 100) : 0;
  const budget = {
    total: totalBudget,
    spent,
    pending,
    used,
    available: totalBudget - used,
    executionRate,
    health: used > totalBudget ? 'over' : executionRate >= 85 ? 'warn' : 'good',
    incomeReceived: sum(income, (transaction) => num(transaction.amount)),
    categories: categoryItems,
    reimbursements: reimbursementItems,
    transactions,
    counts: {
      total: reimbursementsRaw.length,
      pendingCount: reimbursementItems.filter((item) => item.pending).length,
      paidCount: reimbursementItems.filter((item) => item.status === '已打款').length,
      rejectedCount: reimbursementItems.filter((item) => item.status === '已驳回').length,
    },
  };

  // Projects
  const projectItems = projectsRaw.map((project) => ({
    ...project,
    budgetRate: num(project.budget) > 0 ? round((num(project.spent) / num(project.budget)) * 100) : 0,
  }));
  const projects = {
    items: projectItems,
    count: projectItems.length,
    avgProgress: projectItems.length ? round(mean(projectItems, (project) => num(project.progress))) : 0,
    totalBudget: sum(projectItems, (project) => num(project.budget)),
    totalSpent: sum(projectItems, (project) => num(project.spent)),
  };

  // Manufacturers
  const manufacturerStatusOrder = { 核心合作: 0, 合作中: 1, 观察中: 2, 暂停合作: 3 };
  const manufacturerItems = manufacturersRaw
    .sort((a, b) => (manufacturerStatusOrder[a.status] ?? 9) - (manufacturerStatusOrder[b.status] ?? 9)
      || num(b.rating) - num(a.rating))
    .map((item) => ({ ...item }));
  const manufacturers = {
    items: manufacturerItems,
    count: manufacturerItems.length,
    avgRating: manufacturerItems.length ? Math.round(mean(manufacturerItems, (item) => num(item.rating)) * 10) / 10 : 0,
    avgOnTime: manufacturerItems.length ? round(mean(manufacturerItems, (item) => num(item.onTimeRate))) : 0,
    totalAmount: sum(manufacturerItems, (item) => num(item.totalAmount)),
    orderCount: sum(manufacturerItems, (item) => num(item.orderCount)),
  };

  // Sponsors
  const sponsorStatusOrder = { 已到账: 0, 部分到账: 1, 已签约: 2, 洽谈中: 3, 已结束: 4 };
  const sponsorItems = sponsorsRaw
    .sort((a, b) => (sponsorStatusOrder[a.status] ?? 9) - (sponsorStatusOrder[b.status] ?? 9)
      || num(b.amount) - num(a.amount))
    .map((item) => ({ ...item, progress: num(item.amount) > 0 ? round((num(item.received) / num(item.amount)) * 100) : 0 }));
  const committed = sum(sponsorItems, (item) => num(item.amount));
  const received = sum(sponsorItems, (item) => num(item.received));
  const sponsors = {
    items: sponsorItems,
    committed,
    received,
    activeCount: sponsorItems.filter((item) => item.status !== '已结束').length,
    negotiatingCount: sponsorItems.filter((item) => item.status === '洽谈中').length,
    collectionRate: committed > 0 ? round((received / committed) * 100) : 0,
  };

  // Print jobs
  const printJobs = {
    items: printJobsRaw,
    total: printJobsRaw.length,
    done: printJobsRaw.filter((item) => item.result === '完成').length,
    failed: printJobsRaw.filter((item) => item.result === '失败').length,
    ended: printJobsRaw.filter((item) => item.result === '已结束').length,
    printing: printJobsRaw.filter((item) => item.result === '打印中').length,
    successRate: 0,
    totalMinutes: sum(printJobsRaw, (item) => num(item.durationMinutes)),
    totalGrams: sum(printJobsRaw, (item) => num(item.materialGrams)),
  };
  const finishedDenominator = printJobs.done + printJobs.failed + printJobs.ended;
  printJobs.successRate = finishedDenominator > 0 ? round((printJobs.done / finishedDenominator) * 100) : 0;

  const printers = {
    items: printersRaw.map((item) => ({ ...item })),
    total: printersRaw.length,
    online: printersRaw.filter((item) => item.connected).length,
    printing: printersRaw.filter((item) => item.state === 'printing').length,
  };

  return {
    team,
    vehicles: vehicleItems,
    tasks: taskStats,
    members: memberItems,
    budget,
    projects,
    manufacturers,
    sponsors,
    printJobs,
    printers,
    groups: groupProgress,
    budgetRateTone: BUDGET_RATE,
  };
}

export function pendingReimbursementCount(summary) {
  return summary?.budget?.counts?.pendingCount || 0;
}
