import { icon } from '../icons.js';
import { launchShortcut } from '../launch.js';
import { updateLocalSettings } from '../store.js';
import {
  avatarHTML, badgeHTML, confirmDialog, emptyHTML, openModal, overdueBadge, pageHead, pivotHTML,
  progressHTML, ringHTML, statusBadge, starsHTML, toast,
} from '../ui.js';
import {
  barsLegendHTML, barsSVG, bindChartInteractions, donutSVG, legendHTML, radarSVG,
} from '../charts.js';
import {
  CUSTOM_WIDGET_TYPE_ORDER, MAX_PRESETS, MAX_WIDGETS_PER_PRESET, NATIVE_WIDGET_META,
  SOURCE_REGISTRY, VALID_SPANS, WIDGET_TYPES, createDefaultLayout, loadDashboardLayout,
  normalizeDashboardLayout, writeDashboardCache,
} from '../dashboard-layout.js';
import { buildAlerts } from '../insights.js';
import {
  escapeHTML, fmtDate, fmtGrams, fmtMinutes, fmtMoney, fmtShortDate, memberName, budgetName,
  num, todayISO, daysUntil, uid,
} from '../utils.js';

const GROUP_DEFS = [
  ['mechanical', '机械', 'wrench', 'mechanical'],
  ['electrical', '电控', 'zap', 'electrical'],
  ['algorithm', '算法', 'cpu', 'algorithm'],
  ['hardware', '硬件', 'layers', 'hardware'],
  ['operations', '运营', 'flag', 'operations'],
];

const DIM_DEFS = [
  ['mechanical', '机械', 'mechanical'],
  ['electrical', '电控', 'electrical'],
  ['algorithm', '算法', 'algorithm'],
  ['hardware', '硬件', 'hardware'],
];

const BUDGET_TONE = { good: 'success', warn: 'warning', over: 'danger' };
const BUDGET_LABEL = { good: '健康', warn: '预警', over: '超支' };

const BUDGET_COLORS = [
  'var(--accent)', 'var(--warning)', 'var(--violet)', 'var(--cyan)',
  'var(--success)', 'var(--pink)', 'var(--amber)', 'var(--text-3)',
];
const GROUP_COLORS = {
  mechanical: 'var(--cat-mechanical)',
  electrical: 'var(--cat-electrical)',
  algorithm: 'var(--cat-algorithm)',
  hardware: 'var(--cat-hardware)',
  operations: 'var(--cat-operations)',
};
const TASK_STATUS_DEFS = [
  ['待开始', 'todo', 'var(--text-3)'],
  ['进行中', 'doing', 'var(--accent)'],
  ['待验收', 'review', 'var(--warning)'],
  ['已完成', 'done', 'var(--success)'],
  ['受阻', 'blocked', 'var(--danger)'],
];
const SPONSOR_STATUS_COLORS = {
  已到账: 'var(--success)',
  部分到账: 'var(--warning)',
  已签约: 'var(--violet)',
  洽谈中: 'var(--amber)',
  已结束: 'var(--text-3)',
};
const PRINT_RESULT_COLORS = {
  完成: 'var(--success)',
  失败: 'var(--danger)',
  已结束: 'var(--text-3)',
  打印中: 'var(--accent)',
};
const LAYOUT_BYTE_LIMIT = 32768;

/* --------------------------------------------------------------------------
   Native dashboard cards (11 built-in widgets)
   -------------------------------------------------------------------------- */

function heroHTML(ctx) {
  const { team } = ctx.summary;
  const sync = ctx.status?.sync || {};
  const configured = Boolean(ctx.localSettings?.syncServerUrl);
  let syncBadge = '<span class="badge neutral"><span class="dot success"></span>本地优先</span>';
  if (configured) {
    if (sync.lastError) syncBadge = '<span class="badge danger"><span class="dot danger"></span>同步异常</span>';
    else if (sync.lastSyncAt) syncBadge = '<span class="badge success"><span class="dot success"></span>多端已同步</span>';
    else syncBadge = '<span class="badge accent"><span class="dot accent"></span>待同步</span>';
  }
  const groupBars = GROUP_DEFS.map(([key, label, iconName, tone]) => {
    const value = key === 'operations' ? team.operations : (team.groups[key] ?? 0);
    return `<div class="dash-group">
      <div class="dash-group-head"><span class="dash-group-label">${icon(iconName, 13)}${label}</span><b>${escapeHTML(value)}%</b></div>
      ${progressHTML(value, { tone, size: 'thick', label: `${label}组进度` })}
    </div>`;
  }).join('');

  return `
  <section class="dash-hero dash-hero-embedded">
    <div class="dash-hero-copy">
      <div class="dash-hero-kicker"><span class="dot accent"></span> TEAM PROGRESS · ${escapeHTML(team.season)}</div>
      <h2 class="dash-hero-name">${escapeHTML(team.teamName)}</h2>
      <p class="dash-hero-motto">${team.motto ? `“${escapeHTML(team.motto)}”` : '把每一次迭代，变成赛场上的确定性。'}</p>
      <div class="dash-hero-tags">
        <span class="badge accent">${icon('target', 12)}${escapeHTML(team.goal || '赛季目标待定')}</span>
        ${syncBadge}
        <span class="badge neutral">${escapeHTML(ctx.summary.vehicles.length)} 台车辆</span>
        <span class="badge neutral">${escapeHTML(ctx.summary.members.length)} 名队员</span>
      </div>
    </div>
    <div class="dash-hero-visual">
      ${ringHTML(team.overall, { size: 136, stroke: 11, label: '五组总进度', ariaLabel: `队伍总进度 ${team.overall}%` })}
      <div class="dash-groups">${groupBars}</div>
    </div>
  </section>`;
}

function vehiclesCardHTML(ctx) {
  const vehicles = ctx.summary.vehicles;
  return `
  <section class="dash-card dash-vehicles-card">
    <div class="card-head">
      <div><div class="card-title">${icon('car', 16)}车辆总进度</div><div class="card-sub">单车总进度 = 机械、电控、算法、硬件四维平均</div></div>
      <a class="section-link" href="#/vehicles">全部车辆${icon('chevronRight', 13)}</a>
    </div>
    ${vehicles.length ? `<div class="dash-vehicle-list">${vehicles.map((vehicle) => `
      <a class="dash-vehicle" href="#/vehicles?vehicle=${encodeURIComponent(vehicle.id)}" title="打开 ${escapeHTML(vehicle.name)} 的 3D 预览">
        <div class="dash-vehicle-head">
          <span class="dash-vehicle-code">${escapeHTML(vehicle.code || '—')}</span>
          <div class="dash-vehicle-name"><b>${escapeHTML(vehicle.name)}</b><small>${escapeHTML(vehicle.type || '自定义')} · ${escapeHTML(vehicle.status || '未设置')}</small></div>
          <span class="dash-vehicle-pct"><b>${escapeHTML(vehicle.overall)}</b><small>%</small></span>
        </div>
        ${progressHTML(vehicle.overall, { size: 'thick', label: `${vehicle.name} 总进度` })}
        <div class="dash-vehicle-dims">
          ${DIM_DEFS.map(([key, label, tone]) => `<span class="dash-vdim"><em>${label}</em>${progressHTML(vehicle.progress?.[key], { tone, size: 'thin', label: `${vehicle.name} ${label}` })}<b>${escapeHTML(vehicle.progress?.[key] ?? 0)}</b></span>`).join('')}
        </div>
      </a>`).join('')}</div>` : emptyHTML({ iconName: 'car', title: '还没有车辆', text: '前往车辆与 3D 页面创建第一台车。', action: '<a class="btn primary sm" href="#/vehicles">前往车辆页</a>' })}
  </section>`;
}

function transactionsCardHTML(ctx) {
  const budget = ctx.summary.budget;
  const items = budget.transactions.slice(0, 5);
  return `
  <section class="dash-card dash-tx-card">
    <div class="card-head">
      <div><div class="card-title">${icon('receipt', 16)}最新流水</div><div class="card-sub">最近 ${Math.min(items.length, 5)} 笔收支 · 按发生日期倒序</div></div>
      <a class="section-link" href="#/finance?tab=transactions">全部流水${icon('chevronRight', 13)}</a>
    </div>
    ${items.length ? `<div class="list dash-tx-list">${items.map((tx) => {
      const isIncome = tx.type === '收入';
      return `<div class="list-item dash-tx">
        <div class="list-icon ${isIncome ? 'success' : 'accent'}">${icon(isIncome ? 'trendingUp' : 'receipt', 16)}</div>
        <div class="list-main">
          <div class="list-title" title="${escapeHTML(tx.title)}">${escapeHTML(tx.title || '未命名流水')}</div>
          <div class="list-sub">${escapeHTML(fmtShortDate(tx.date))} · ${escapeHTML(budgetName(ctx.data, tx.budgetId))}${tx.handlerId ? ` · ${escapeHTML(memberName(ctx.data, tx.handlerId) || '未指定')}` : ''}</div>
        </div>
        <div class="list-meta ${isIncome ? 'success-text' : ''}">${isIncome ? '+' : '−'}${escapeHTML(fmtMoney(tx.amount))}<div class="sub">${escapeHTML(tx.type || '支出')}</div></div>
      </div>`;
    }).join('')}</div>` : emptyHTML({ iconName: 'receipt', title: '还没有流水', text: '记录第一笔收支后，这里会展示最新动态。', action: '<a class="btn primary sm" href="#/finance">去记一笔</a>' })}
    <div class="dash-mini-foot"><span>已入账支出 <b>${escapeHTML(fmtMoney(budget.spent))}</b></span><span>收入 <b class="success-text">${escapeHTML(fmtMoney(budget.incomeReceived))}</b></span></div>
  </section>`;
}

function budgetCardHTML(ctx) {
  const budget = ctx.summary.budget;
  const cats = [...budget.categories].sort((a, b) => b.rate - a.rate);
  const warn = cats.filter((c) => c.health !== 'good');
  return `
  <section class="dash-card dash-budget-card">
    <div class="card-head">
      <div><div class="card-title">${icon('wallet', 16)}预算检测</div><div class="card-sub">已用 = 已发生支出 + 在途报销</div></div>
      <a class="section-link" href="#/finance">财务预算${icon('chevronRight', 13)}</a>
    </div>
    <div class="dash-budget-top">
      <div>
        <div class="dash-budget-label">队伍总预算</div>
        <div class="dash-budget-total">${escapeHTML(fmtMoney(budget.total))}</div>
        <div class="dash-budget-sub">已用 <b>${escapeHTML(fmtMoney(budget.used))}</b> · 可用 <b class="${budget.available < 0 ? 'danger-text' : 'success-text'}">${escapeHTML(fmtMoney(budget.available))}</b></div>
      </div>
      ${ringHTML(budget.executionRate, { size: 86, stroke: 8, tone: BUDGET_TONE[budget.health] || 'accent', label: '执行率', ariaLabel: `预算执行率 ${budget.executionRate}%` })}
    </div>
    ${progressHTML(Math.min(100, budget.executionRate), { tone: BUDGET_TONE[budget.health], size: 'thick', label: '预算执行率' })}
    <div class="dash-budget-legend">
      <span><i class="dot accent"></i>已支出 ${escapeHTML(fmtMoney(budget.spent))}</span>
      <span><i class="dot warning"></i>在途 ${escapeHTML(fmtMoney(budget.pending))}</span>
      <span><i class="dot success"></i>可用 ${escapeHTML(fmtMoney(budget.available))}</span>
    </div>
    <div class="dash-budget-cats">
      ${cats.slice(0, 4).map((cat) => `<div class="dash-bcat">
        <div class="dash-bcat-head"><span>${escapeHTML(cat.name)}</span><b>${escapeHTML(cat.rate)}%</b></div>
        ${progressHTML(Math.min(100, cat.rate), { tone: BUDGET_TONE[cat.health], size: 'thin', label: `${cat.name} 使用率` })}
        <div class="dash-bcat-sub"><span>${escapeHTML(fmtMoney(cat.used, { compact: true }))} / ${escapeHTML(fmtMoney(cat.amount, { compact: true }))}</span>${badgeHTML(BUDGET_LABEL[cat.health], BUDGET_TONE[cat.health])}</div>
      </div>`).join('')}
    </div>
    ${warn.length ? `<div class="dash-budget-warn">${icon('alert', 14)}<span>${warn.length} 个分类需要关注：${warn.map((c) => `${escapeHTML(c.name)} ${escapeHTML(c.rate)}%`).join('、')}</span></div>` : `<div class="dash-budget-ok">${icon('checkCircle', 14)}所有预算分类处于健康区间</div>`}
  </section>`;
}

function reimbursementsCardHTML(ctx) {
  const budget = ctx.summary.budget;
  const pending = budget.reimbursements.filter((item) => item.pending);
  const items = (pending.length ? pending : budget.reimbursements).slice(0, 4);
  return `
  <section class="dash-card dash-reimb-card">
    <div class="card-head">
      <div><div class="card-title">${icon('clock', 16)}报销进度</div><div class="card-sub">在途 ${budget.counts.pendingCount} 笔 · ${escapeHTML(fmtMoney(budget.pending))}</div></div>
      <a class="section-link" href="#/finance?tab=reimbursements">全部${icon('chevronRight', 13)}</a>
    </div>
    ${items.length ? `<div class="dash-reimb-list">${items.map((item) => `
      <div class="dash-reimb">
        <div class="dash-reimb-head">
          <div class="dash-reimb-title" title="${escapeHTML(item.title)}">${escapeHTML(item.title || '未命名报销')}</div>
          ${statusBadge(item.status)}
        </div>
        <div class="dash-reimb-meta"><span>${escapeHTML(memberName(ctx.data, item.applicantId) || '未指定')} · ${escapeHTML(fmtShortDate(item.submittedAt))}</span><b>${escapeHTML(fmtMoney(item.amount))}</b></div>
        ${progressHTML(item.progress, { tone: item.status === '已驳回' ? 'danger' : item.status === '已打款' ? 'success' : item.status === '已批准' ? 'violet' : 'amber', size: 'thin', label: `${item.title} 报销进度` })}
      </div>`).join('')}</div>` : emptyHTML({ iconName: 'receipt', title: '暂无报销单', text: '提交报销后会显示在这里。' })}
    <div class="dash-mini-foot"><span>已打款 <b>${budget.counts.paidCount}</b> 笔</span><span>已驳回 <b>${budget.counts.rejectedCount}</b> 笔</span><span>总单数 <b>${budget.counts.total}</b></span></div>
  </section>`;
}

function projectsCardHTML(ctx) {
  const projects = ctx.summary.projects;
  const items = projects.items.slice(0, 4);
  return `
  <section class="dash-card dash-projects-card">
    <div class="card-head">
      <div><div class="card-title">${icon('rocket', 16)}额外项目进度</div><div class="card-sub">独立核算 · 不占队伍预算额度</div></div>
      <a class="section-link" href="#/finance?tab=projects">全部${icon('chevronRight', 13)}</a>
    </div>
    <div class="dash-project-stats">
      <div><span>项目</span><b>${escapeHTML(projects.count)}</b></div>
      <div><span>平均进度</span><b>${escapeHTML(projects.avgProgress)}%</b></div>
      <div><span>项目预算</span><b>${escapeHTML(fmtMoney(projects.totalBudget, { compact: true }))}</b></div>
      <div><span>已花费</span><b>${escapeHTML(fmtMoney(projects.totalSpent, { compact: true }))}</b></div>
    </div>
    ${items.length ? `<div class="dash-project-list">${items.map((project) => {
      const tone = project.budgetRate > 100 ? 'danger' : project.budgetRate >= 85 ? 'warning' : 'success';
      return `<div class="dash-project">
        <div class="dash-project-head">
          <div class="dash-project-name">${escapeHTML(project.name)}</div>
          ${statusBadge(project.status)}
        </div>
        <div class="dash-project-meta"><span>${escapeHTML(memberName(ctx.data, project.ownerId) || '未指定负责人')}${project.dueDate ? ` · ${escapeHTML(fmtDate(project.dueDate))}` : ''}</span><b>${escapeHTML(project.progress ?? 0)}%</b></div>
        ${progressHTML(project.progress, { tone: 'violet', size: 'thin', label: `${project.name} 进度` })}
        <div class="dash-project-budget"><span>预算 ${escapeHTML(fmtMoney(project.spent, { compact: true }))} / ${escapeHTML(fmtMoney(project.budget, { compact: true }))}</span><span class="${tone === 'danger' ? 'danger-text' : tone === 'warning' ? 'warning-text' : 'dim'}">${escapeHTML(project.budgetRate)}%</span></div>
      </div>`;
    }).join('')}</div>` : emptyHTML({ iconName: 'rocket', title: '还没有额外项目', text: '飞镖、宣传、培训等独立项目可以在这里跟踪。', action: '<a class="btn primary sm" href="#/finance?tab=projects">新增项目</a>' })}
  </section>`;
}

function tasksCardHTML(ctx) {
  const stats = ctx.summary.tasks;
  const today = todayISO();
  const tasks = [...(ctx.data.tasks || [])]
    .filter((task) => task.status !== '已完成')
    .sort((a, b) => String(a.dueDate || '9999').localeCompare(String(b.dueDate || '9999')) || String(a.id).localeCompare(String(b.id)))
    .slice(0, 4);
  const total = Math.max(1, stats.total);
  const segs = [
    ['done', stats.done, 'var(--success)', '已完成'],
    ['doing', stats.doing, 'var(--accent)', '进行中'],
    ['review', stats.review, 'var(--violet)', '待验收'],
    ['todo', stats.todo, 'var(--text-3)', '待开始'],
    ['blocked', stats.blocked, 'var(--danger)', '受阻'],
  ];
  return `
  <section class="dash-card dash-tasks-card">
    <div class="card-head">
      <div><div class="card-title">${icon('kanban', 16)}任务脉冲</div><div class="card-sub">完成率 ${stats.completionRate}% · 逾期 ${stats.overdue} 项</div></div>
      <a class="section-link" href="#/progress">进度跟踪${icon('chevronRight', 13)}</a>
    </div>
    <div class="dash-task-summary">
      <div class="dash-task-total"><b>${escapeHTML(stats.total)}</b><span>项任务</span></div>
      <div class="dash-task-stack" role="img" aria-label="任务状态分布">
        ${segs.map(([key, count, color]) => `<span style="width:${Math.max(0, (count / total) * 100)}%;background:${color}" title="${key} ${count}"></span>`).join('')}
      </div>
    </div>
    <div class="dash-task-legend">
      ${segs.map(([key, count, color, label]) => `<span><i style="background:${color}"></i>${label}<b>${count}</b></span>`).join('')}
    </div>
    ${tasks.length ? `<div class="list dash-task-list">${tasks.map((task) => {
      const owner = (ctx.data.members || []).find((m) => m.id === task.ownerId);
      const vehicle = (ctx.data.vehicles || []).find((v) => v.id === task.vehicleId);
      const overdue = task.dueDate && task.dueDate < today;
      return `<div class="dash-task">
        <div class="dash-task-row">
          <div class="dash-task-title" title="${escapeHTML(task.title)}">${escapeHTML(task.title)}</div>
          ${overdueBadge(task.dueDate, false)}
        </div>
        <div class="dash-task-meta">
          <span class="tag">${escapeHTML(task.category || '未分组')}</span>
          ${vehicle ? `<span>${escapeHTML(vehicle.name)}</span>` : ''}
          <span class="dash-task-owner">${owner ? avatarHTML(owner.name, { size: 'sm' }) : ''}${escapeHTML(owner?.name || '待认领')}</span>
          <span class="dash-task-progress"><b>${escapeHTML(task.progress ?? 0)}%</b></span>
        </div>
        ${progressHTML(task.progress, { tone: overdue ? 'danger' : 'accent', size: 'thin', label: `${task.title} 进度` })}
      </div>`;
    }).join('')}</div>` : emptyHTML({ iconName: 'checkCircle', title: '任务全部完成', text: '当前没有待办任务，可以规划下一轮迭代。' })}
  </section>`;
}

function membersCardHTML(ctx) {
  const members = [...ctx.summary.members].sort((a, b) => (b.activeCount - a.activeCount) || (b.workloadPct - a.workloadPct) || String(a.order || '').localeCompare(String(b.order || '')));
  const activeMembers = ctx.summary.members.filter((m) => m.status === '在队');
  const highLoad = activeMembers.filter((m) => m.workloadPct >= 70 || m.activeCount >= 4).length;
  return `
  <section class="dash-card dash-members-card">
    <div class="card-head">
      <div><div class="card-title">${icon('users', 16)}队员进度</div><div class="card-sub">${activeMembers.length} 人在队 · ${highLoad} 人高负荷</div></div>
      <a class="section-link" href="#/members">队员进度${icon('chevronRight', 13)}</a>
    </div>
    ${members.length ? `<div class="dash-member-list">${members.slice(0, 4).map((member) => {
      const tone = member.workloadPct >= 85 ? 'danger' : member.workloadPct >= 65 ? 'warning' : 'accent';
      return `<div class="dash-member">
        ${avatarHTML(member.name, { size: 'md' })}
        <div class="dash-member-main">
          <div class="dash-member-head"><b>${escapeHTML(member.name)}</b><span>${escapeHTML(member.role || member.group || '')}</span><span class="tag">${escapeHTML(member.group || '')}</span></div>
          <div class="dash-member-bar">${progressHTML(member.avgProgress, { tone, size: 'thin', label: `${member.name} 平均完成度` })}<b>${escapeHTML(member.avgProgress)}%</b></div>
          <div class="dash-member-meta"><span>任务 ${member.taskCount}</span><span>进行中 ${member.activeCount}</span><span>已完成 ${member.doneCount}</span></div>
        </div>
      </div>`;
    }).join('')}</div>` : emptyHTML({ iconName: 'users', title: '还没有队员', text: '添加队员并分配任务后，可以看到每个人的进度与负荷。', action: '<a class="btn primary sm" href="#/members">前往队员页</a>' })}
    <div class="dash-mini-foot"><span>平均完成度 <b>${escapeHTML(ctx.summary.members.length ? Math.round(ctx.summary.members.reduce((a, m) => a + m.avgProgress, 0) / ctx.summary.members.length) : 0)}%</b></span><span>在队 <b>${activeMembers.length}</b> / ${ctx.summary.members.length}</span></div>
  </section>`;
}

function printersCardHTML(ctx) {
  const printers = ctx.summary.printers;
  const jobs = ctx.summary.printJobs;
  const items = printers.items.slice(0, 4);
  return `
  <section class="dash-card dash-printers-card">
    <div class="card-head">
      <div><div class="card-title">${icon('printer', 16)}打印机</div><div class="card-sub">在线 ${printers.online}/${printers.total} · 正在打印 ${printers.printing}</div></div>
      <a class="section-link" href="#/printers">制造面板${icon('chevronRight', 13)}</a>
    </div>
    ${items.length ? `<div class="dash-printer-list">${items.map((printer) => {
      const pct = printer.percentage;
      const active = printer.connected && ['printing', 'paused', 'preparing'].includes(printer.state);
      return `<div class="dash-printer">
        <div class="dash-printer-head">
          <div class="dash-printer-name"><span class="dot ${printer.connected ? (printer.state === 'failed' ? 'danger' : 'success') : ''}"></span><b>${escapeHTML(printer.name)}</b><span class="dim">${escapeHTML(printer.model || '')}</span></div>
          ${statusBadge(printer.state === 'unknown' && printer.connected ? '已连接' : (printer.stateLabel || '未知'))}
        </div>
        <div class="dash-printer-task">${escapeHTML(printer.taskName || (printer.connected ? '暂无打印任务' : '离线 · 等待重新连接'))}</div>
        ${active && pct !== null && pct !== undefined ? `<div class="dash-printer-progress">${progressHTML(pct, { size: 'thin', label: `${printer.name} 打印进度` })}<b>${escapeHTML(pct)}%</b><span>${escapeHTML(printer.remainingMinutes ? `剩 ${fmtMinutes(printer.remainingMinutes)}` : '')}</span></div>` : ''}
      </div>`;
    }).join('')}</div>` : emptyHTML({ iconName: 'printer', title: '尚未发现打印机', text: '在设置中配置 Bambu 数据目录后，会自动读取打印记录并连接局域网 MQTT。', action: '<a class="btn primary sm" href="#/settings">打印机设置</a>' })}
    <div class="dash-printer-stats">
      <div><span>打印成功率</span><b>${escapeHTML(jobs.successRate)}%</b></div>
      <div><span>累计任务</span><b>${escapeHTML(jobs.total)}</b></div>
      <div><span>累计耗时</span><b>${escapeHTML(fmtMinutes(jobs.totalMinutes))}</b></div>
      <div><span>耗材</span><b>${escapeHTML(fmtGrams(jobs.totalGrams))}</b></div>
    </div>
  </section>`;
}

function manufacturersCardHTML(ctx) {
  const m = ctx.summary.manufacturers;
  const items = m.items.slice(0, 3);
  return `
  <section class="dash-card dash-mfr-card">
    <div class="card-head">
      <div><div class="card-title">${icon('factory', 16)}加工商汇总</div><div class="card-sub">${m.count} 家合作 · 平均评分 ${m.avgRating.toFixed(1)}</div></div>
      <a class="section-link" href="#/manufacturers">全部加工商${icon('chevronRight', 13)}</a>
    </div>
    <div class="dash-mfr-stats">
      <div><span>平均准时率</span><b>${escapeHTML(m.avgOnTime)}%</b></div>
      <div><span>累计订单</span><b>${escapeHTML(m.orderCount)}</b></div>
      <div><span>累计加工额</span><b>${escapeHTML(fmtMoney(m.totalAmount, { compact: true }))}</b></div>
    </div>
    ${items.length ? `<div class="dash-mfr-list">${items.map((item) => `<div class="dash-mfr">
      <div class="dash-mfr-head"><b>${escapeHTML(item.name)}</b>${statusBadge(item.status)}</div>
      <div class="dash-mfr-tags">${String(item.processes || '').split(/[,，]/).map((p) => p.trim()).filter(Boolean).slice(0, 3).map((p) => `<span class="tag">${escapeHTML(p)}</span>`).join('')}</div>
      <div class="dash-mfr-meta"><span>准时率</span><div class="dash-mfr-bar">${progressHTML(item.onTimeRate, { tone: item.onTimeRate >= 90 ? 'success' : item.onTimeRate >= 75 ? 'warning' : 'danger', size: 'thin', label: `${item.name} 准时率` })}</div><b>${escapeHTML(item.onTimeRate)}%</b><span class="dash-mfr-rating">${starsHTML(item.rating)}</span></div>
    </div>`).join('')}</div>` : emptyHTML({ iconName: 'factory', title: '还没有加工商', text: '记录 CNC、钣金、3D 打印等供应商，便于比较交期与质量。', action: '<a class="btn primary sm" href="#/manufacturers">新增加工商</a>' })}
  </section>`;
}

function sponsorsCardHTML(ctx) {
  const s = ctx.summary.sponsors;
  const items = s.items.slice(0, 3);
  return `
  <section class="dash-card dash-spo-card">
    <div class="card-head">
      <div><div class="card-title">${icon('handshake', 16)}赞助商汇总</div><div class="card-sub">${s.activeCount} 家合作中 · 洽谈 ${s.negotiatingCount} 家</div></div>
      <a class="section-link" href="#/sponsors">全部赞助商${icon('chevronRight', 13)}</a>
    </div>
    <div class="dash-spo-top">
      <div><span>承诺总额</span><b>${escapeHTML(fmtMoney(s.committed, { compact: true }))}</b></div>
      <div><span>已到账</span><b class="success-text">${escapeHTML(fmtMoney(s.received, { compact: true }))}</b></div>
      <div><span>待回款</span><b class="${s.committed - s.received > 0 ? 'warning-text' : ''}">${escapeHTML(fmtMoney(Math.max(0, s.committed - s.received), { compact: true }))}</b></div>
      ${ringHTML(s.collectionRate, { size: 68, stroke: 7, tone: s.collectionRate >= 80 ? 'success' : 'accent', label: '到账率', ariaLabel: `赞助到账率 ${s.collectionRate}%` })}
    </div>
    ${progressHTML(s.collectionRate, { tone: 'success', size: 'thick', label: '赞助到账率' })}
    ${items.length ? `<div class="dash-spo-list">${items.map((item) => `<div class="dash-spo">
      <div class="dash-spo-head"><b>${escapeHTML(item.name)}</b><span class="tag">${escapeHTML(item.type || '现金')}</span>${statusBadge(item.status)}</div>
      <div class="dash-spo-meta"><span>已到账 ${escapeHTML(fmtMoney(item.received, { compact: true }))} / ${escapeHTML(fmtMoney(item.amount, { compact: true }))}</span><b>${escapeHTML(item.progress)}%</b></div>
      ${progressHTML(item.progress, { tone: item.status === '已到账' ? 'success' : item.status === '已结束' ? 'accent' : 'amber', size: 'thin', label: `${item.name} 回款进度` })}
    </div>`).join('')}</div>` : emptyHTML({ iconName: 'handshake', title: '还没有赞助商', text: '记录现金、物资与技术赞助，跟踪权益与回款进度。', action: '<a class="btn primary sm" href="#/sponsors">新增赞助商</a>' })}
  </section>`;
}

const NATIVE_RENDERERS = {
  overview: heroHTML,
  vehicles: vehiclesCardHTML,
  transactions: transactionsCardHTML,
  budgetRing: budgetCardHTML,
  projects: projectsCardHTML,
  tasks: tasksCardHTML,
  members: membersCardHTML,
  reimbursements: reimbursementsCardHTML,
  manufacturers: manufacturersCardHTML,
  sponsors: sponsorsCardHTML,
  printers: printersCardHTML,
};

/* --------------------------------------------------------------------------
   Module state (survives rm:data re-renders)
   -------------------------------------------------------------------------- */

let layoutState = null;
let layoutRemoteSig = '';
let layoutDirty = false;
let layoutVersion = 1;
let savedVersion = 1;
let persistTimer = 0;
let persistInFlight = false;
let persistAgain = false;
let editMode = false;
let activeRoot = null;
let pendingTodoFocus = null;
const chartSelections = new Map();

/* --------------------------------------------------------------------------
   Small helpers
   -------------------------------------------------------------------------- */

function cloneLayout(value = layoutState) {
  return JSON.parse(JSON.stringify(value));
}

function activePreset(layout = layoutState) {
  return layout.presets.find((preset) => preset.id === layout.activePresetId) || layout.presets[0];
}

function findWidget(widgetId, { includeHidden = true } = {}) {
  if (!widgetId || !layoutState) return null;
  const preset = activePreset();
  return preset.widgets.find((widget) => widget.id === widgetId && (includeHidden || widget.visible !== false)) || null;
}

function layoutSizeBytes(text) {
  try {
    const bytes = typeof TextEncoder !== 'undefined' ? new TextEncoder().encode(text).length : text.length;
    return Math.max(text.length, bytes);
  } catch (_) {
    return Infinity;
  }
}

function safeNormalizeLayout(raw) {
  try {
    const text = JSON.stringify(raw);
    if (!text || layoutSizeBytes(text) > LAYOUT_BYTE_LIMIT) return null;
    return normalizeDashboardLayout(raw);
  } catch (_) {
    return null;
  }
}

function schedulePersist(delay = 350) {
  if (persistTimer) window.clearTimeout(persistTimer);
  persistTimer = window.setTimeout(() => {
    persistTimer = 0;
    void persistNow();
  }, delay);
}

async function persistNow() {
  if (!layoutState || savedVersion >= layoutVersion) return;
  if (persistInFlight) { persistAgain = true; return; }
  persistInFlight = true;
  const snapshot = normalizeDashboardLayout(layoutState);
  const versionAtStart = layoutVersion;
  let failed = false;
  try {
    const settings = await updateLocalSettings({ dashboardLayout: snapshot }, { refresh: false });
    savedVersion = Math.max(savedVersion, versionAtStart);
    const stored = settings?.dashboardLayout;
    layoutRemoteSig = stored ? JSON.stringify(stored) : '';
    layoutDirty = layoutVersion > savedVersion;
  } catch (error) {
    failed = true;
    layoutDirty = true;
    toast(error?.message || '看板布局保存失败，请稍后重试', 'error');
  } finally {
    persistInFlight = false;
    if (failed) {
      persistAgain = false;
    } else if ((persistAgain || layoutDirty) && savedVersion < layoutVersion) {
      persistAgain = false;
      if (!persistTimer) schedulePersist(160);
    } else {
      persistAgain = false;
    }
  }
}

function setLayout(next) {
  const normalized = safeNormalizeLayout(next);
  if (!normalized) {
    toast('看板布局超出 32KB 上限，请精简组件或待办内容后重试', 'warning');
    return false;
  }
  layoutState = normalized;
  layoutVersion += 1;
  layoutDirty = true;
  writeDashboardCache(layoutState);
  schedulePersist();
  return true;
}

function adoptRemoteLayout(ctx) {
  const remote = ctx.localSettings?.dashboardLayout ?? null;
  const remoteSig = remote ? JSON.stringify(remote) : '';
  if (!layoutState) {
    layoutState = loadDashboardLayout(ctx.localSettings);
    layoutRemoteSig = remoteSig;
    layoutDirty = false;
    layoutVersion = 1;
    savedVersion = 1;
    return;
  }
  if (!layoutDirty && !persistInFlight && remoteSig !== layoutRemoteSig) {
    layoutState = loadDashboardLayout(ctx.localSettings);
    layoutRemoteSig = remoteSig;
    layoutDirty = false;
    layoutVersion = 1;
    savedVersion = 1;
  }
}

function applyRouteView(ctx) {
  const view = String(ctx.route?.query?.view || '').trim();
  if (!view || !layoutState.presets.some((preset) => preset.id === view)) return;
  if (layoutState.activePresetId === view) return;
  const next = cloneLayout();
  next.activePresetId = view;
  setLayout(next);
}

function syncHashView(id) {
  try {
    window.history.replaceState(null, '', `#/dashboard?view=${encodeURIComponent(id)}`);
  } catch (_) { /* ignore hash restrictions */ }
}

function captureTodoFocus(root) {
  const active = document.activeElement;
  if (!active || !root || !root.contains(active)) return;
  if (!active.matches?.('[data-todo-input]')) return;
  const card = active.closest('.widget-card');
  const widgetId = card?.dataset.widgetId;
  if (!widgetId) return;
  let start = null;
  let end = null;
  try {
    start = active.selectionStart;
    end = active.selectionEnd;
  } catch (_) { /* ignore */ }
  pendingTodoFocus = { widgetId, start, end };
}

function restoreTodoFocus(root) {
  if (!pendingTodoFocus || !root) return;
  const { widgetId, start, end } = pendingTodoFocus;
  pendingTodoFocus = null;
  const cards = Array.from(root.querySelectorAll('.widget-card'));
  const card = cards.find((el) => el.dataset.widgetId === widgetId);
  const input = card?.querySelector('[data-todo-input]');
  if (!input) return;
  try {
    input.focus({ preventScroll: true });
    if (start !== null && start !== undefined && typeof input.setSelectionRange === 'function') {
      input.setSelectionRange(start, end ?? start);
    }
  } catch (_) { /* ignore */ }
}

/* --------------------------------------------------------------------------
   Custom widget data builders
   -------------------------------------------------------------------------- */

function buildKpiData(ctx, source) {
  const summary = ctx.summary || {};
  const tasks = summary.tasks || {};
  const budget = summary.budget || {};
  const sponsors = summary.sponsors || {};
  const printJobs = summary.printJobs || {};
  const team = summary.team || {};
  switch (source) {
    case 'budgetRate':
      return {
        label: '预算执行率',
        value: String(num(budget.executionRate)),
        unit: '%',
        color: BUDGET_TONE[budget.health] === 'danger' ? 'var(--danger)' : BUDGET_TONE[budget.health] === 'warning' ? 'var(--warning)' : 'var(--success)',
        iconName: 'wallet',
        href: '#/finance',
        sub: `已用 ${fmtMoney(budget.used, { compact: true })} / ${fmtMoney(budget.total, { compact: true })}`,
      };
    case 'sponsorRate':
      return {
        label: '赞助到账率',
        value: String(num(sponsors.collectionRate)),
        unit: '%',
        color: 'var(--cyan)',
        iconName: 'handshake',
        href: '#/sponsors',
        sub: `已到账 ${fmtMoney(sponsors.received, { compact: true })} / ${fmtMoney(sponsors.committed, { compact: true })}`,
      };
    case 'printRate': {
      const finished = num(printJobs.done) + num(printJobs.failed) + num(printJobs.ended);
      return {
        label: '打印成功率',
        value: String(num(printJobs.successRate)),
        unit: '%',
        color: 'var(--accent)',
        iconName: 'printer',
        href: '#/printers',
        sub: `完成 ${num(printJobs.done)} / ${finished} · 在线 ${num(summary.printers?.online)}/${num(summary.printers?.total)}`,
      };
    }
    case 'teamOverall':
      return {
        label: '队伍总进度',
        value: String(num(team.overall)),
        unit: '%',
        color: 'var(--accent)',
        iconName: 'dashboard',
        href: '#/vehicles',
        sub: `五组等权平均 · 车辆均值 ${num(team.vehicleAverage)}%`,
      };
    case 'tasksRate':
    default:
      return {
        label: '任务完成率',
        value: String(num(tasks.completionRate)),
        unit: '%',
        color: 'var(--violet)',
        iconName: 'kanban',
        href: '#/progress',
        sub: `已完成 ${num(tasks.done)} / ${num(tasks.total)} · 逾期 ${num(tasks.overdue)} 项`,
      };
  }
}

function buildChartDataset(ctx, source) {
  const summary = ctx.summary || {};
  const data = ctx.data || {};
  if (source === 'taskStatus') {
    const stats = summary.tasks || {};
    const tasks = Array.isArray(data.tasks) ? data.tasks : [];
    const slices = TASK_STATUS_DEFS.map(([label, field, color]) => {
      const value = num(stats[field]);
      return {
        key: label,
        label,
        value,
        color,
        legendValue: `${value} 项`,
        tip: `${label}|${value} 项`,
        ariaLabel: `${label} ${value} 项`,
      };
    });
    const details = {};
    for (const [label, field] of TASK_STATUS_DEFS) {
      const count = num(stats[field]);
      const items = tasks
        .filter((task) => task.status === label)
        .sort((a, b) => String(a.dueDate || '9999').localeCompare(String(b.dueDate || '9999')) || String(a.id).localeCompare(String(b.id)))
        .slice(0, 3)
        .map((task) => ({
          title: task.title || '未命名任务',
          meta: [task.category || '未分组', task.dueDate ? `截止 ${fmtShortDate(task.dueDate)}` : '', memberName(data, task.ownerId) || ''].filter(Boolean).join(' · '),
        }));
      details[label] = {
        title: label,
        summary: `${count} 项任务`,
        items,
        href: '#/progress',
        hrefLabel: '查看任务',
      };
    }
    return {
      slices,
      details,
      centerValue: String(num(stats.total)),
      centerLabel: '项任务',
      emptyText: '暂无任务数据',
    };
  }

  if (source === 'budgetCats') {
    const cats = Array.isArray(summary.budget?.categories) ? summary.budget.categories : [];
    const slices = cats.map((cat, index) => {
      const used = num(cat.used);
      const label = cat.name || '未命名分类';
      return {
        key: String(cat.id ?? `cat-${index}`),
        label,
        value: used,
        color: BUDGET_COLORS[index % BUDGET_COLORS.length],
        legendValue: fmtMoney(used, { compact: true }),
        tip: `${label}|已用 ${fmtMoney(used)} · 使用率 ${num(cat.rate)}%`,
        ariaLabel: `${label} 已用 ${fmtMoney(used)}`,
      };
    });
    const details = {};
    cats.forEach((cat, index) => {
      const key = String(cat.id ?? `cat-${index}`);
      const used = num(cat.used);
      details[key] = {
        title: cat.name || '未命名分类',
        summary: `已用 ${fmtMoney(used)} / ${fmtMoney(num(cat.amount))} · ${num(cat.rate)}%${cat.health === 'over' ? ' · 超支' : cat.health === 'warn' ? ' · 预警' : ''}`,
        items: [],
        href: '#/finance',
        hrefLabel: '查看预算',
      };
    });
    return {
      slices,
      details,
      centerValue: fmtMoney(num(summary.budget?.used), { compact: true }),
      centerLabel: '已用预算',
      emptyText: '暂无预算分类数据',
    };
  }

  if (source === 'sponsorStatus') {
    const items = Array.isArray(summary.sponsors?.items) ? summary.sponsors.items : [];
    const statuses = ['已到账', '部分到账', '已签约', '洽谈中', '已结束'];
    const slices = statuses.map((status) => {
      const list = items.filter((item) => item.status === status);
      return {
        key: status,
        label: status,
        value: list.length,
        color: SPONSOR_STATUS_COLORS[status] || 'var(--text-3)',
        legendValue: `${list.length} 家`,
        tip: `${status}|${list.length} 家`,
        ariaLabel: `${status} ${list.length} 家`,
      };
    });
    const details = {};
    statuses.forEach((status) => {
      const list = items.filter((item) => item.status === status);
      details[status] = {
        title: status,
        summary: `${list.length} 家赞助商`,
        items: list.slice(0, 3).map((item) => ({
          title: item.name || '未命名赞助商',
          meta: `${item.type || '现金'} · 已到账 ${fmtMoney(num(item.received), { compact: true })} / ${fmtMoney(num(item.amount), { compact: true })}`,
        })),
        href: '#/sponsors',
        hrefLabel: '查看赞助商',
      };
    });
    return {
      slices,
      details,
      centerValue: String(items.length),
      centerLabel: '赞助商',
      emptyText: '暂无赞助商数据',
    };
  }

  if (source === 'printResults') {
    const jobs = Array.isArray(summary.printJobs?.items) ? summary.printJobs.items : [];
    const results = ['完成', '失败', '已结束', '打印中'];
    const slices = results.map((result) => {
      const list = jobs.filter((job) => job.result === result);
      return {
        key: result,
        label: result,
        value: list.length,
        color: PRINT_RESULT_COLORS[result] || 'var(--text-3)',
        legendValue: `${list.length} 次`,
        tip: `${result}|${list.length} 次`,
        ariaLabel: `${result} ${list.length} 次`,
      };
    });
    const details = {};
    results.forEach((result) => {
      const list = jobs.filter((job) => job.result === result);
      details[result] = {
        title: result,
        summary: `${list.length} 次打印`,
        items: list.slice(0, 3).map((job) => ({
          title: job.taskName || '未命名打印任务',
          meta: [job.printerName || '未知打印机', job.durationMinutes ? fmtMinutes(job.durationMinutes) : ''].filter(Boolean).join(' · '),
        })),
        href: '#/printers',
        hrefLabel: '查看打印任务',
      };
    });
    return {
      slices,
      details,
      centerValue: String(num(summary.printJobs?.total, jobs.length)),
      centerLabel: '打印任务',
      emptyText: '暂无打印任务数据',
    };
  }

  if (source === 'memberGroups') {
    const members = Array.isArray(summary.members) ? summary.members : [];
    const groups = GROUP_DEFS.map(([key, label]) => ({ key, label }));
    const slices = groups.map(({ key, label }) => {
      const list = members.filter((member) => member.group === label);
      return {
        key,
        label,
        value: list.length,
        color: GROUP_COLORS[key] || 'var(--accent)',
        legendValue: `${list.length} 人`,
        tip: `${label}|${list.length} 人`,
        ariaLabel: `${label} ${list.length} 人`,
      };
    });
    const details = {};
    groups.forEach(({ key, label }) => {
      const list = members.filter((member) => member.group === label);
      details[key] = {
        title: label,
        summary: `${list.length} 名队员`,
        items: list.slice(0, 3).map((member) => ({
          title: member.name || '未命名队员',
          meta: [member.role || member.group || '队员', `任务 ${num(member.taskCount)} 项`].filter(Boolean).join(' · '),
        })),
        href: '#/members',
        hrefLabel: '查看队员',
      };
    });
    return {
      slices,
      details,
      centerValue: String(members.length),
      centerLabel: '名队员',
      emptyText: '暂无队员数据',
    };
  }

  return {
    slices: [],
    details: {},
    centerValue: '',
    centerLabel: '',
    emptyText: '暂无数据',
  };
}

function buildBarsDataset(ctx, source) {
  const summary = ctx.summary || {};
  const data = ctx.data || {};
  if (source === 'budgetCompare') {
    const cats = Array.isArray(summary.budget?.categories) ? summary.budget.categories.slice(0, 8) : [];
    const groups = cats.map((cat, index) => ({ key: String(cat.id ?? `b-${index}`), label: cat.name || '未命名分类' }));
    const series = [
      { key: 'spent', label: '已支出', color: 'var(--accent)', values: cats.map((cat) => num(cat.spent)), format: (v) => fmtMoney(v) },
      { key: 'pending', label: '在途', color: 'var(--warning)', values: cats.map((cat) => num(cat.pending)), format: (v) => fmtMoney(v) },
    ];
    const details = {};
    cats.forEach((cat, index) => {
      const key = String(cat.id ?? `b-${index}`);
      details[key] = {
        title: cat.name || '未命名分类',
        summary: `已用 ${fmtMoney(num(cat.used))} · 已支出 ${fmtMoney(num(cat.spent))} · 在途 ${fmtMoney(num(cat.pending))} · ${num(cat.rate)}%`,
        items: [],
        href: '#/finance',
        hrefLabel: '查看财务预算',
      };
    });
    return {
      groups,
      series,
      details,
      axisFormat: (v) => fmtMoney(v, { compact: true }),
      emptyText: '暂无预算分类对比数据',
    };
  }

  if (source === 'vehicleProgress') {
    const vehicles = Array.isArray(summary.vehicles) ? summary.vehicles.slice(0, 8) : [];
    const groups = vehicles.map((vehicle, index) => ({ key: String(vehicle.id ?? `v-${index}`), label: vehicle.name || '未命名车辆' }));
    const series = DIM_DEFS.map(([key, label]) => ({
      key,
      label,
      color: GROUP_COLORS[key],
      values: vehicles.map((vehicle) => num(vehicle.progress?.[key])),
      format: (v) => `${Math.round(v)}%`,
    }));
    const details = {};
    vehicles.forEach((vehicle, index) => {
      const key = String(vehicle.id ?? `v-${index}`);
      details[key] = {
        title: vehicle.name || '未命名车辆',
        summary: `总进度 ${num(vehicle.overall)}% · ${vehicle.status || '未设置'}`,
        items: DIM_DEFS.slice(0, 3).map(([dimKey, label]) => ({
          title: label,
          meta: `${num(vehicle.progress?.[dimKey])}%`,
        })),
        href: `#/vehicles?vehicle=${encodeURIComponent(vehicle.id ?? '')}`,
        hrefLabel: '查看车辆',
      };
    });
    return {
      groups,
      series,
      fixedMax: 100,
      details,
      axisFormat: (v) => `${Math.round(v)}%`,
      emptyText: '暂无车辆进度数据',
    };
  }

  if (source === 'groupProgress') {
    const team = summary.team || {};
    const groups = GROUP_DEFS.map(([key, label]) => ({ key, label }));
    const values = GROUP_DEFS.map(([key]) => (key === 'operations' ? num(team.operations) : num(team.groups?.[key])));
    const series = [
      { key: 'progress', label: '当前进度', color: 'var(--accent)', values, format: (v) => `${Math.round(v)}%` },
    ];
    const details = {};
    GROUP_DEFS.forEach(([key, label], index) => {
      details[key] = {
        title: label,
        summary: `当前进度 ${Math.round(values[index])}%`,
        items: [],
        href: '#/vehicles',
        hrefLabel: '查看车辆进度',
      };
    });
    return {
      groups,
      series,
      fixedMax: 100,
      details,
      axisFormat: (v) => `${Math.round(v)}%`,
      emptyText: '暂无五组进度数据',
    };
  }

  if (source === 'sponsorCompare') {
    const sponsors = Array.isArray(summary.sponsors?.items)
      ? [...summary.sponsors.items].sort((a, b) => num(b.amount) - num(a.amount)).slice(0, 8)
      : [];
    const groups = sponsors.map((item, index) => ({ key: String(item.id ?? `s-${index}`), label: item.name || '未命名赞助商' }));
    const series = [
      { key: 'amount', label: '承诺总额', color: 'var(--accent)', values: sponsors.map((item) => num(item.amount)), format: (v) => fmtMoney(v) },
      { key: 'received', label: '已到账', color: 'var(--success)', values: sponsors.map((item) => num(item.received)), format: (v) => fmtMoney(v) },
    ];
    const details = {};
    sponsors.forEach((item, index) => {
      const key = String(item.id ?? `s-${index}`);
      details[key] = {
        title: item.name || '未命名赞助商',
        summary: `承诺 ${fmtMoney(num(item.amount), { compact: true })} · 已到账 ${fmtMoney(num(item.received), { compact: true })} · ${item.status || '未设置'}`,
        items: [],
        href: '#/sponsors',
        hrefLabel: '查看赞助商',
      };
    });
    return {
      groups,
      series,
      details,
      axisFormat: (v) => fmtMoney(v, { compact: true }),
      emptyText: '暂无赞助商对比数据',
    };
  }

  return { groups: [], series: [], details: {}, axisFormat: (v) => String(Math.round(v)), emptyText: '暂无对比数据' };
}

function clampTarget(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 85;
  return Math.min(100, Math.max(0, Math.round(n)));
}

function buildRadarDataset(ctx, target) {
  const team = ctx.summary?.team || {};
  const axes = GROUP_DEFS.map(([key, label, iconName]) => {
    const value = key === 'operations' ? num(team.operations) : num(team.groups?.[key]);
    const gap = value - target;
    return {
      key,
      label,
      value,
      color: GROUP_COLORS[key],
      tip: `${label} · ${Math.round(value)}%|目标 ${target}% · 差距 ${gap >= 0 ? '+' : ''}${Math.round(gap)}%`,
    };
  });
  const details = {};
  GROUP_DEFS.forEach(([key, label]) => {
    const value = key === 'operations' ? num(team.operations) : num(team.groups?.[key]);
    const gap = Math.round(value - target);
    details[key] = {
      title: `${label}组`,
      summary: `当前 ${Math.round(value)}% · 目标 ${target}% · 差距 ${gap >= 0 ? '+' : ''}${gap}%`,
      items: [],
      href: '#/vehicles',
      hrefLabel: '查看车辆进度',
    };
  });
  return { axes, details };
}

function listLimit(widget) {
  const value = Number(widget?.options?.limit);
  return Number.isInteger(value) ? Math.min(12, Math.max(3, value)) : 5;
}

function buildListDataset(ctx, source, limit) {
  const summary = ctx.summary || {};
  const data = ctx.data || {};
  if (source === 'pendingReimb') {
    const items = (summary.budget?.reimbursements || [])
      .filter((item) => item.pending)
      .sort((a, b) => String(b.submittedAt || '').localeCompare(String(a.submittedAt || '')))
      .slice(0, limit)
      .map((item) => ({
        href: '#/finance?tab=reimbursements',
        iconName: 'receipt',
        tone: 'warning',
        title: item.title || '未命名报销',
        sub: `${memberName(data, item.applicantId) || '未指定'} · ${fmtShortDate(item.submittedAt)} · ${item.status || '待处理'}`,
        meta: fmtMoney(num(item.amount)),
        metaSub: '在途',
      }));
    return {
      items,
      href: '#/finance?tab=reimbursements',
      hrefLabel: '查看报销单',
      emptyTitle: '暂无在途报销',
      emptyText: '所有报销都已处理完成。',
      iconName: 'receipt',
    };
  }

  if (source === 'highLoad') {
    const items = (summary.members || [])
      .filter((member) => member.status === '在队' && (num(member.workloadPct) >= 70 || num(member.activeCount) >= 4))
      .sort((a, b) => num(b.workloadPct) - num(a.workloadPct) || num(b.activeCount) - num(a.activeCount))
      .slice(0, limit)
      .map((member) => ({
        href: '#/members',
        iconName: 'users',
        tone: 'warning',
        title: member.name || '未命名队员',
        sub: `${member.role || member.group || '队员'} · ${member.group || '未分组'} · 进行中 ${num(member.activeCount)} 项`,
        meta: `${num(member.workloadPct)}%`,
        metaSub: '负荷',
      }));
    return {
      items,
      href: '#/members',
      hrefLabel: '查看队员负荷',
      emptyTitle: '暂无高负荷队员',
      emptyText: '当前队员任务分配较均衡。',
      iconName: 'users',
    };
  }

  if (source === 'pendingSponsors') {
    const items = (summary.sponsors?.items || [])
      .map((item) => ({ ...item, pendingAmount: Math.max(0, num(item.amount) - num(item.received)) }))
      .filter((item) => item.pendingAmount > 0)
      .sort((a, b) => b.pendingAmount - a.pendingAmount)
      .slice(0, limit)
      .map((item) => ({
        href: '#/sponsors',
        iconName: 'handshake',
        tone: 'amber',
        title: item.name || '未命名赞助商',
        sub: `${item.type || '现金'} · ${item.status || '未设置'} · 到账 ${num(item.progress)}%`,
        meta: fmtMoney(item.pendingAmount, { compact: true }),
        metaSub: '待回款',
      }));
    return {
      items,
      href: '#/sponsors',
      hrefLabel: '查看赞助商',
      emptyTitle: '暂无待回款赞助商',
      emptyText: '当前承诺款项已全部到账。',
      iconName: 'handshake',
    };
  }

  const today = todayISO();
  const tasks = Array.isArray(data.tasks) ? data.tasks : [];
  const items = tasks
    .filter((task) => {
      if (task.status === '已完成') return false;
      const overdue = Boolean(task.dueDate) && task.dueDate < today;
      const soon = Boolean(task.dueDate) && daysUntil(task.dueDate) !== null && daysUntil(task.dueDate) <= 1;
      return overdue || soon || task.priority === '高';
    })
    .sort((a, b) => {
      const aOver = Boolean(a.dueDate) && a.dueDate < today ? 0 : 1;
      const bOver = Boolean(b.dueDate) && b.dueDate < today ? 0 : 1;
      if (aOver !== bOver) return aOver - bOver;
      const due = String(a.dueDate || '9999').localeCompare(String(b.dueDate || '9999'));
      if (due) return due;
      const pa = a.priority === '高' ? 0 : 1;
      const pb = b.priority === '高' ? 0 : 1;
      return pa - pb || String(a.id).localeCompare(String(b.id));
    })
    .slice(0, limit)
    .map((task) => {
      const overdue = Boolean(task.dueDate) && task.dueDate < today;
      const days = task.dueDate ? daysUntil(task.dueDate) : null;
      const meta = overdue ? `逾期 ${Math.abs(days ?? 0)} 天` : days === 0 ? '今天截止' : days === 1 ? '明天截止' : task.priority === '高' ? '高优先级' : '待处理';
      return {
        href: '#/progress',
        iconName: 'kanban',
        tone: overdue ? 'danger' : 'warning',
        title: task.title || '未命名任务',
        sub: `${task.category || '未分组'} · ${memberName(data, task.ownerId) || '待认领'} · ${task.status || '待开始'}`,
        meta,
        metaSub: task.dueDate ? fmtShortDate(task.dueDate) : '未设截止',
      };
    });
  return {
    items,
    href: '#/progress',
    hrefLabel: '查看任务进度',
    emptyTitle: '暂无逾期或紧急任务',
    emptyText: '当前没有需要优先处理的任务。',
    iconName: 'checkCircle',
  };
}

/* --------------------------------------------------------------------------
   Custom widget renderers
   -------------------------------------------------------------------------- */

function widgetMode(widget) {
  return widget.type === 'pie' ? 'pie' : 'donut';
}

function activeKeyFor(widgetId, validKeys) {
  const key = chartSelections.get(widgetId) || '';
  return key && validKeys.includes(key) ? key : '';
}

function linkedFilterHTML(dataset, activeKey) {
  if (!activeKey) return '';
  const detail = dataset.details?.[activeKey];
  if (!detail) return '';
  const items = Array.isArray(detail.items) ? detail.items.slice(0, 3) : [];
  return `<div class="notice viz-linked is-active" style="margin-top:10px;padding:8px 10px;display:block;min-width:0">
    <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;min-width:0">
      <span class="tag accent" style="flex:none">${icon('filter', 11)}联动筛选</span>
      <b style="font-size:12px;min-width:0;overflow-wrap:anywhere">${escapeHTML(detail.title || activeKey)}</b>
      <span class="dim tiny" style="min-width:0;overflow-wrap:anywhere">${escapeHTML(detail.summary || '')}</span>
      <span style="margin-left:auto;display:inline-flex;align-items:center;gap:2px;flex:none">
        ${detail.href ? `<a class="section-link" href="${escapeHTML(detail.href)}" style="padding:2px 4px">${escapeHTML(detail.hrefLabel || '查看')}${icon('arrowRight', 12)}</a>` : ''}
        <button type="button" class="icon-btn sm" data-widget-clear-filter title="清除联动筛选" aria-label="清除联动筛选">${icon('close', 12)}</button>
      </span>
    </div>
    ${items.length ? `<div class="list" style="margin-top:4px">${items.map((item) => `<div class="list-item" style="padding:4px 2px">
      <div class="list-main">
        <div class="list-title" style="font-size:11.5px" title="${escapeHTML(item.title || '')}">${escapeHTML(item.title || '')}</div>
        ${item.meta ? `<div class="list-sub">${escapeHTML(item.meta)}</div>` : ''}
      </div>
    </div>`).join('')}</div>` : ''}
  </div>`;
}

function renderKpiBody(ctx, widget, opts = {}) {
  const data = buildKpiData(ctx, widget.source);
  const inner = `
    <div class="kpi-label">${icon(data.iconName, 15)}<span>${escapeHTML(data.label)}</span></div>
    <div class="kpi-value">${escapeHTML(data.value)}${data.unit ? `<small>${escapeHTML(data.unit)}</small>` : ''}</div>
    <div class="kpi-sub">${escapeHTML(data.sub || '')}</div>`;
  const style = `--kpi-color:${data.color};box-shadow:none;background:var(--surface-1)`;
  if (opts.preview) return `<div class="kpi dash-kpi" style="${style}">${inner}</div>`;
  return `<a class="kpi dash-kpi" href="${escapeHTML(data.href)}" style="${style}" title="打开对应页面">${inner}</a>`;
}

function renderDonutBody(ctx, widget, opts = {}) {
  const mode = widgetMode(widget);
  const dataset = buildChartDataset(ctx, widget.source);
  const validKeys = dataset.slices.map((slice) => slice.key);
  const activeKey = opts.preview ? '' : activeKeyFor(widget.id, validKeys);
  const hasData = dataset.slices.some((slice) => num(slice.value) > 0);
  if (!hasData) {
    return `<div class="viz-empty">${icon('pieChart', 18)}<span>${escapeHTML(dataset.emptyText || '暂无数据')}</span></div>`;
  }
  const chart = donutSVG({
    slices: dataset.slices,
    mode,
    size: 170,
    thickness: 22,
    activeKey,
    interactive: !opts.preview,
    centerValue: mode === 'donut' ? dataset.centerValue : undefined,
    centerLabel: mode === 'donut' ? dataset.centerLabel : undefined,
    emptyText: dataset.emptyText || '暂无数据',
    ariaLabel: `${widget.title || '占比'}${mode === 'pie' ? '饼图' : '环形图'}`,
  });
  const legend = legendHTML(dataset.slices, { activeKey, interactive: !opts.preview });
  return `<div class="viz-split">
    <div class="viz-canvas">${chart}</div>
    <div style="min-width:0">${legend}</div>
  </div>${linkedFilterHTML(dataset, activeKey)}`;
}

function renderBarsBody(ctx, widget, opts = {}) {
  const dataset = buildBarsDataset(ctx, widget.source);
  const validKeys = dataset.groups.map((group) => group.key);
  const activeKey = opts.preview ? '' : activeKeyFor(widget.id, validKeys);
  const legend = barsLegendHTML(dataset.series);
  const chart = barsSVG({
    groups: dataset.groups,
    series: dataset.series,
    compact: true,
    activeKey,
    fixedMax: dataset.fixedMax,
    axisFormat: dataset.axisFormat,
    interactive: !opts.preview,
    emptyText: dataset.emptyText,
    ariaLabel: widget.title || '分组柱状图',
  });
  return `${legend ? `<div style="margin-bottom:6px">${legend}</div>` : ''}${chart}${linkedFilterHTML(dataset, activeKey)}`;
}

function renderRadarBody(ctx, widget, opts = {}) {
  const target = clampTarget(widget.options?.target);
  const dataset = buildRadarDataset(ctx, target);
  const validKeys = dataset.axes.map((axis) => axis.key);
  const activeKey = opts.preview ? '' : activeKeyFor(widget.id, validKeys);
  const chart = radarSVG({
    axes: dataset.axes,
    target,
    compact: true,
    activeKey,
    interactive: !opts.preview,
    emptyText: '暂无五组进度数据',
    ariaLabel: widget.title || '五组进度雷达图',
  });
  const legend = `<div class="viz-legend-inline" style="margin-bottom:6px">
    <span class="viz-legend-inline-item"><span class="viz-swatch" style="background:var(--accent)"></span>当前进度</span>
    <span class="viz-legend-inline-item"><span class="viz-swatch" style="background:var(--text-3)"></span>目标线 ${target}%</span>
  </div>`;
  return `${legend}${chart}${linkedFilterHTML(dataset, activeKey)}`;
}

function renderListBody(ctx, widget, opts = {}) {
  const dataset = buildListDataset(ctx, widget.source, listLimit(widget));
  if (!dataset.items.length) {
    return `<div class="viz-empty">${icon(dataset.iconName, 18)}<span>${escapeHTML(dataset.emptyTitle || '暂无数据')}</span></div>
      <div style="display:flex;justify-content:flex-end;margin-top:6px"><a class="section-link" href="${escapeHTML(dataset.href)}">${escapeHTML(dataset.hrefLabel || '查看')}${icon('chevronRight', 12)}</a></div>`;
  }
  const rows = dataset.items.map((item) => {
    const inner = `<div class="list-icon ${escapeHTML(item.tone || '')}">${icon(item.iconName || 'list', 16)}</div>
      <div class="list-main">
        <div class="list-title" title="${escapeHTML(item.title)}">${escapeHTML(item.title)}</div>
        <div class="list-sub">${escapeHTML(item.sub || '')}</div>
      </div>
      <div class="list-meta">${escapeHTML(item.meta || '')}${item.metaSub ? `<div class="sub">${escapeHTML(item.metaSub)}</div>` : ''}</div>`;
    return opts.preview
      ? `<div class="list-item">${inner}</div>`
      : `<a class="list-item clickable" href="${escapeHTML(item.href)}" style="text-decoration:none;color:inherit">${inner}</a>`;
  }).join('');
  const link = opts.preview
    ? ''
    : `<div style="display:flex;justify-content:flex-end;margin-top:6px"><a class="section-link" href="${escapeHTML(dataset.href)}">${escapeHTML(dataset.hrefLabel || '查看')}${icon('chevronRight', 12)}</a></div>`;
  return `<div class="list">${rows}</div>${link}`;
}

function todoItemHTML(item, index) {
  const text = String(item?.text || '').trim();
  const due = String(item?.due || '').trim();
  const done = Boolean(item?.done);
  return `<li class="todo-item${done ? ' is-done' : ''}" data-todo-item="${index}">
    <input type="checkbox" data-todo-check="${index}" ${done ? 'checked' : ''} aria-label="标记待办：${escapeHTML(text)}">
    <span class="todo-text">${escapeHTML(text)}</span>
    ${due ? `<span class="todo-meta">${escapeHTML(due)}</span>` : ''}
    <button type="button" class="icon-btn sm" data-todo-del="${index}" aria-label="删除待办：${escapeHTML(text)}" title="删除待办">${icon('close', 12)}</button>
  </li>`;
}

function renderTodoBody(widget, opts = {}) {
  let items = Array.isArray(widget?.options?.items) ? widget.options.items : [];
  if (opts.preview) {
    if (!items.length) return `<div class="viz-empty">${icon('checkCircle', 18)}<span>还没有待办</span></div>`;
    return `<ul class="todo-list">${items.map((item) => `<li class="todo-item${item.done ? ' is-done' : ''}">
      <input type="checkbox" ${item.done ? 'checked' : ''} disabled>
      <span class="todo-text">${escapeHTML(item.text)}</span>
      ${item.due ? `<span class="todo-meta">${escapeHTML(item.due)}</span>` : ''}
    </li>`).join('')}</ul>`;
  }
  const itemsHTML = items.length
    ? `<ul class="todo-list" data-todo-list>${items.map((item, index) => todoItemHTML(item, index)).join('')}</ul>`
    : `<div class="viz-empty" data-todo-empty>${icon('checkCircle', 18)}<span>还没有待办，添加一条本机待办吧。</span></div>`;
  return `<div data-todo-items>${itemsHTML}</div>
    <form class="todo-add" data-widget-todo-form="${escapeHTML(widget.id)}" style="display:flex;align-items:center;gap:6px;margin-top:8px;min-width:0" autocomplete="off">
      <input class="input" type="text" data-todo-input maxlength="80" placeholder="添加待办（最多 80 字）…" aria-label="添加待办" style="flex:1;min-width:0">
      <button type="submit" class="btn primary sm" title="添加待办">${icon('plus', 12)}添加</button>
    </form>`;
}

function renderCustomBody(ctx, widget, opts = {}) {
  switch (widget.type) {
    case 'kpi': return renderKpiBody(ctx, widget, opts);
    case 'donut':
    case 'pie': return renderDonutBody(ctx, widget, opts);
    case 'bars': return renderBarsBody(ctx, widget, opts);
    case 'radar': return renderRadarBody(ctx, widget, opts);
    case 'list': return renderListBody(ctx, widget, opts);
    case 'todo': return renderTodoBody(widget, opts);
    default: return `<div class="viz-empty">未知组件类型</div>`;
  }
}

function renderCustomHeadActions(widget) {
  if (widget.type === 'donut' || widget.type === 'pie') {
    const mode = widgetMode(widget);
    return `<div class="segmented" role="group" aria-label="切换环形或饼图">
      <button type="button" class="seg-btn${mode === 'donut' ? ' active' : ''}" data-widget-mode="donut" aria-pressed="${mode === 'donut'}">环形</button>
      <button type="button" class="seg-btn${mode === 'pie' ? ' active' : ''}" data-widget-mode="pie" aria-pressed="${mode === 'pie'}">饼图</button>
    </div>`;
  }
  if (widget.type === 'radar') {
    const target = clampTarget(widget.options?.target);
    return `<label class="dim tiny" style="display:inline-flex;align-items:center;gap:4px;white-space:nowrap">目标
      <input class="input" type="number" inputmode="numeric" min="0" max="100" step="1" value="${target}" data-widget-target-input aria-label="雷达目标线（0–100）" style="width:56px;height:26px;padding:0 6px;font-size:11px">%
    </label>`;
  }
  return '';
}

function widgetEditBarHTML(widget, index, count) {
  const typeMeta = widget.type === 'native'
    ? { label: NATIVE_WIDGET_META[widget.key]?.label || '内置卡片' }
    : (WIDGET_TYPES[widget.type] || { label: '自定义组件' });
  const title = widget.title || typeMeta.label;
  const span = VALID_SPANS.includes(Number(widget.span)) ? Number(widget.span) : 4;
  const custom = widget.type !== 'native';
  const barStyle = custom ? 'margin:8px 10px 8px;padding:6px 8px' : 'margin:0 0 10px;padding:6px 8px';
  return `<div class="widget-edit-bar" style="${barStyle}" role="group" aria-label="${escapeHTML(title)} 布局控制">
    <span class="dim tiny" style="display:inline-flex;align-items:center;gap:4px;flex:none" title="拖拽卡片排序">${icon('drag', 14)}<span>拖拽</span></span>
    <span class="widget-card-title" style="flex:1;font-size:12px">${escapeHTML(title)}</span>
    <div class="btn-group" style="flex:none;gap:4px">
      <button type="button" class="btn ghost sm icon-only" data-widget-move="up" aria-label="上移 ${escapeHTML(title)}" title="上移" ${index <= 0 ? 'disabled' : ''}>${icon('arrowUp', 13)}</button>
      <button type="button" class="btn ghost sm icon-only" data-widget-move="down" aria-label="下移 ${escapeHTML(title)}" title="下移" ${index >= count - 1 ? 'disabled' : ''}>${icon('arrowDown', 13)}</button>
      <select class="select" data-widget-span-select aria-label="${escapeHTML(title)} 列宽" title="列宽（12 栏网格）" style="width:auto;height:26px;padding:0 24px 0 8px;font-size:11px">
        ${VALID_SPANS.map((value) => `<option value="${value}"${value === span ? ' selected' : ''}>${value} 栏</option>`).join('')}
      </select>
      <button type="button" class="btn ghost sm icon-only" data-widget-hide aria-label="隐藏 ${escapeHTML(title)}" title="隐藏组件">${icon('eyeOff', 13)}</button>
      ${custom ? `<button type="button" class="btn ghost sm icon-only" data-widget-edit aria-label="编辑 ${escapeHTML(title)}" title="编辑组件">${icon('edit', 13)}</button>
      <button type="button" class="btn ghost sm icon-only" data-widget-delete aria-label="删除 ${escapeHTML(title)}" title="删除组件">${icon('trash', 13)}</button>` : ''}
    </div>
  </div>`;
}

function widgetCardHTML(ctx, widget) {
  const preset = activePreset();
  const visibleWidgets = preset.widgets.filter((item) => item.visible !== false);
  const index = visibleWidgets.findIndex((item) => item.id === widget.id);
  const typeMeta = widget.type === 'native'
    ? { label: NATIVE_WIDGET_META[widget.key]?.label || '内置卡片', icon: NATIVE_WIDGET_META[widget.key]?.icon || 'dashboard' }
    : (WIDGET_TYPES[widget.type] || { label: '自定义组件', icon: 'grid' });
  const rawSpan = Number(widget.span);
  const span = VALID_SPANS.includes(rawSpan) ? rawSpan : (widget.type === 'native' ? NATIVE_WIDGET_META[widget.key]?.defaultSpan || 4 : typeMeta.defaultSpan || 4);
  const title = widget.title || typeMeta.label;
  const editing = editMode;
  const draggable = editing ? ' draggable="true"' : '';
  const editBar = editing ? widgetEditBarHTML(widget, index, visibleWidgets.length) : '';

  if (widget.type === 'native') {
    const renderer = NATIVE_RENDERERS[widget.key];
    const body = renderer ? renderer(ctx) : `<div class="dash-card">${emptyHTML({ iconName: 'dashboard', title: '未知内置卡片', text: `找不到内置卡片 ${widget.key}` })}</div>`;
    return `<article class="widget-card${editing ? ' is-editing' : ''}" data-widget-id="${escapeHTML(widget.id)}" data-widget-type="native" data-widget-key="${escapeHTML(widget.key)}" data-span="${span}"${draggable}>
      ${editBar}
      ${body}
    </article>`;
  }

  const headActions = renderCustomHeadActions(widget);
  return `<article class="widget-card${editing ? ' is-editing' : ''}" data-widget-id="${escapeHTML(widget.id)}" data-widget-type="${escapeHTML(widget.type)}" data-widget-source="${escapeHTML(widget.source || '')}" data-span="${span}"${draggable}>
    ${editBar}
    <div class="widget-card-head">
      <div class="widget-card-title">${icon(typeMeta.icon, 15)}<span>${escapeHTML(title)}</span></div>
      ${headActions ? `<div style="display:flex;align-items:center;gap:6px;flex:none">${headActions}</div>` : ''}
    </div>
    <div class="widget-card-body">${renderCustomBody(ctx, widget)}</div>
  </article>`;
}

function toolbarHTML(preset) {
  const custom = !preset.builtin;
  const atMax = layoutState.presets.length >= MAX_PRESETS;
  const visibleCount = preset.widgets.filter((widget) => widget.visible !== false).length;
  const hiddenCount = preset.widgets.length - visibleCount;
  return `<div class="widget-edit-bar" role="toolbar" aria-label="看板布局工具栏">
    <button type="button" class="btn ${editMode ? 'primary' : 'subtle'} sm" data-dash-edit-toggle aria-pressed="${editMode}">${icon(editMode ? 'check' : 'sliders', 14)}${editMode ? '完成编辑' : '编辑布局'}</button>
    <button type="button" class="btn subtle sm" data-dash-add-widget title="添加自定义看板组件">+ 添加组件</button>
    <button type="button" class="btn ghost sm" data-dash-copy-preset ${atMax ? 'disabled' : ''} title="${atMax ? `最多 ${MAX_PRESETS} 个视角（4 个内置 + 2 个自定义）` : '复制当前视角为自定义视角'}">${icon('copy', 14)}复制视角</button>
    <button type="button" class="btn ghost sm" data-dash-rename-preset ${custom ? '' : 'disabled'} title="${custom ? '重命名当前自定义视角' : '内置视角不可重命名'}">${icon('edit', 14)}重命名</button>
    <button type="button" class="btn ghost sm" data-dash-delete-preset ${custom && layoutState.presets.length > 1 ? '' : 'disabled'} title="${custom ? '删除当前自定义视角' : '内置视角不可删除'}">${icon('trash', 14)}删除视角</button>
    <button type="button" class="btn ghost sm" data-dash-reset-layout title="恢复内置 4 个视角的默认布局">${icon('rotate', 14)}恢复默认</button>
    <span class="spacer"></span>
    <span class="dim tiny">${escapeHTML(preset.name)} · ${custom ? '自定义' : '内置'} · ${visibleCount}/${preset.widgets.length} 可见${hiddenCount ? ` · ${hiddenCount} 隐藏` : ''}</span>
  </div>`;
}

function dashboardContentHTML(ctx) {
  const layout = layoutState;
  const preset = activePreset(layout);
  const visible = preset.widgets.filter((widget) => widget.visible !== false);
  const hidden = preset.widgets.filter((widget) => widget.visible === false);
  const pivotItems = layout.presets.map((item) => ({
    value: item.id,
    label: item.name,
    count: item.widgets.filter((widget) => widget.visible !== false).length,
  }));
  const grid = visible.length
    ? `<div class="widget-grid" data-dash-grid>${visible.map((widget) => widgetCardHTML(ctx, widget)).join('')}</div>`
    : `<div class="card pad">${emptyHTML({
      iconName: 'dashboard',
      title: '这个视角还没有可见组件',
      text: '点击“添加组件”新建自定义组件，或进入编辑模式从隐藏托盘恢复组件。',
      action: '<button type="button" class="btn primary sm" data-dash-add-widget>添加组件</button>',
    })}</div>`;
  const tray = editMode && hidden.length
    ? `<div class="widget-tray" style="margin-top:12px;align-items:center" role="group" aria-label="已隐藏组件托盘">
        <span class="dim tiny" style="display:inline-flex;align-items:center;gap:5px;flex:none">${icon('eyeOff', 13)}已隐藏 ${hidden.length} 个组件</span>
        ${hidden.map((widget) => {
          const typeMeta = widget.type === 'native'
            ? { label: NATIVE_WIDGET_META[widget.key]?.label || '内置卡片', icon: NATIVE_WIDGET_META[widget.key]?.icon || 'dashboard' }
            : (WIDGET_TYPES[widget.type] || { label: '自定义组件', icon: 'grid' });
          const title = widget.title || typeMeta.label;
          return `<button type="button" class="widget-tray-item" data-widget-restore="${escapeHTML(widget.id)}" title="恢复显示 ${escapeHTML(title)}">${icon(typeMeta.icon, 13)}<span>${escapeHTML(title)}</span><span class="dim">恢复</span></button>`;
        }).join('')}
      </div>`
    : '';
  return `${pivotHTML(pivotItems, layout.activePresetId, { ariaLabel: '看板视角预设' })}
    ${toolbarHTML(preset)}
    ${grid}
    ${tray}`;
}

function focusCountdownInfo(ctx) {
  const settings = Array.isArray(ctx.data?.settings) ? ctx.data.settings : [];
  const teamSettings = settings.find((item) => item && item.id === 'team') || {};
  const rawSeasons = Array.isArray(teamSettings.seasons) && teamSettings.seasons.length
    ? teamSettings.seasons
    : (Array.isArray(ctx.state?.seasons) ? ctx.state.seasons : []);
  const activeId = String(ctx.state?.activeSeasonId || teamSettings.activeSeasonId || '').trim();
  const activeSeason = rawSeasons.find((season) => season && String(season.id) === activeId)
    || rawSeasons.find((season) => season && season.status === 'active')
    || {};
  const competitionDate = String(teamSettings.competitionDate || '').trim();
  const rawDate = competitionDate || String(activeSeason.endDate || '').trim();
  if (!rawDate) return null;
  const days = daysUntil(rawDate);
  if (days === null) return null;
  const source = competitionDate ? '比赛日' : '赛季结束';
  if (days < 0) {
    return { rawDate, days, tone: 'info', label: `比赛日已过 ${Math.abs(days)} 天`, source };
  }
  if (days === 0) return { rawDate, days, tone: 'danger', label: '比赛日就在今天', source };
  const tone = days <= 3 ? 'danger' : days <= 7 ? 'warning' : 'accent';
  return { rawDate, days, tone, label: `距比赛日 ${days} 天`, source };
}

function alertRouteHref(action) {
  const route = String(action?.route || '').trim().replace(/^#?\/?/, '');
  if (!route) return '';
  const params = new URLSearchParams();
  const query = action?.query && typeof action.query === 'object' ? action.query : {};
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined || value === null) continue;
    const text = String(value).trim();
    if (text) params.set(key, text);
  }
  const search = params.toString();
  return `#/${route}${search ? `?${search}` : ''}`;
}

function focusStripHTML(ctx) {
  const countdown = focusCountdownInfo(ctx);
  let alerts = [];
  try {
    const result = buildAlerts(ctx.data || {}, ctx.summary || null, { status: ctx.status || {} });
    alerts = (Array.isArray(result?.items) ? result.items : [])
      .filter((item) => item && item.action && item.action.type === 'route' && item.action.route)
      .slice(0, 3);
  } catch (_) {
    alerts = [];
  }
  const levelMeta = {
    danger: { label: '紧急', iconName: 'alert' },
    warning: { label: '关注', iconName: 'alert' },
    info: { label: '提示', iconName: 'info' },
  };
  const alertHTML = alerts.map((item) => {
    const href = alertRouteHref(item.action);
    if (!href) return '';
    const level = ['danger', 'warning', 'info'].includes(item.level) ? item.level : 'info';
    const meta = levelMeta[level];
    return `<a class="dash-focus-item is-${level}" href="${escapeHTML(href)}" title="${escapeHTML(item.detail || item.title || '')}">
      <span class="dash-focus-ico" aria-hidden="true">${icon(item.icon || meta.iconName, 13)}</span>
      <span class="dash-focus-text">${escapeHTML(item.title || '待处理')}</span>
      <span class="dash-focus-level">${escapeHTML(meta.label)}</span>
      ${icon('chevronRight', 12, 'dash-focus-arrow')}
    </a>`;
  }).filter(Boolean).join('');
  if (!countdown && !alertHTML) return '';
  const countdownHTML = countdown
    ? `<div class="dash-focus-count is-${countdown.tone}">
        ${icon('flag', 13)}
        <b>${escapeHTML(countdown.label)}</b>
        <small>${escapeHTML(countdown.source)} ${escapeHTML(countdown.rawDate)}</small>
      </div>`
    : '';
  return `<section class="dash-focus" aria-label="本周焦点">
    <div class="dash-focus-lead">
      <span class="dash-focus-kicker">${icon('target', 14)}本周焦点</span>
      ${countdownHTML}
    </div>
    ${alertHTML ? `<div class="dash-focus-list">${alertHTML}</div>` : ''}
  </section>`;
}

function pageHTML(ctx) {
  const team = ctx.summary.team;
  const launchActions = `
    <button class="btn sm subtle" type="button" data-launch="solidworks">${icon('cube', 14)}SolidWorks</button>
    <button class="btn sm subtle" type="button" data-launch="bambustudio">${icon('printer', 14)}Bambu Studio</button>
    <button class="btn sm subtle" type="button" data-launch="forum">${icon('globe', 14)}RoboMaster 论坛</button>`;
  return `${pageHead({
    eyebrow: 'MISSION CONTROL',
    title: '队伍总览',
    subtitle: `${escapeHTML(team.teamName)} · ${escapeHTML(team.season)} · 一屏掌握研发进度、预算健康、队员负荷与制造状态。`,
    actions: launchActions,
  })}
  ${focusStripHTML(ctx)}
  <div data-dash-content></div>`;
}

/* --------------------------------------------------------------------------
   Layout DOM sync helpers
   -------------------------------------------------------------------------- */

function replaceWidgetCard(root, ctx, widgetId) {
  if (!root || !root.isConnected) return;
  const widget = findWidget(widgetId);
  if (!widget || widget.visible === false) return;
  const cards = Array.from(root.querySelectorAll('.widget-card'));
  const card = cards.find((el) => el.dataset.widgetId === widgetId);
  if (!card) return;
  card.outerHTML = widgetCardHTML(ctx, widget);
}

function reindexTodoList(listEl) {
  if (!listEl) return;
  Array.from(listEl.children).forEach((li, index) => {
    li.dataset.todoItem = String(index);
    const check = li.querySelector('[data-todo-check]');
    if (check) check.dataset.todoCheck = String(index);
    const del = li.querySelector('[data-todo-del]');
    if (del) del.dataset.todoDel = String(index);
  });
}

function handleTodoAdd(ctx, widgetId, card, input, form) {
  const text = String(input.value ?? '').trim().slice(0, 80);
  if (!text) {
    input.focus({ preventScroll: true });
    return;
  }
  const widget = findWidget(widgetId);
  if (!widget) return;
  const currentItems = Array.isArray(widget.options?.items) ? widget.options.items : [];
  if (currentItems.length >= 20) {
    toast('每个待办组件最多添加 20 条', 'warning');
    return;
  }
  const next = cloneLayout();
  const nextPreset = next.presets.find((preset) => preset.id === next.activePresetId);
  const nextWidget = nextPreset?.widgets.find((item) => item.id === widgetId);
  if (!nextWidget) return;
  nextWidget.options = nextWidget.options && typeof nextWidget.options === 'object' ? nextWidget.options : {};
  if (!Array.isArray(nextWidget.options.items)) nextWidget.options.items = [];
  const item = { text, due: '待定', done: false };
  nextWidget.options.items.push(item);
  if (!setLayout(next)) return;
  const itemsEl = card?.querySelector('[data-todo-items]');
  if (itemsEl) {
    let list = itemsEl.querySelector('[data-todo-list]');
    if (!list) {
      itemsEl.innerHTML = '<ul class="todo-list" data-todo-list></ul>';
      list = itemsEl.querySelector('[data-todo-list]');
    }
    list.insertAdjacentHTML('beforeend', todoItemHTML(item, nextWidget.options.items.length - 1));
  }
  input.value = '';
  try { input.focus({ preventScroll: true }); } catch (_) { /* ignore */ }
}

function handleTodoDelete(ctx, btn) {
  const card = btn.closest('.widget-card');
  const widgetId = card?.dataset.widgetId;
  const index = Number(btn.dataset.todoDel);
  if (!widgetId || !Number.isInteger(index)) return;
  const widget = findWidget(widgetId);
  const items = Array.isArray(widget?.options?.items) ? widget.options.items : [];
  if (!widget || index < 0 || index >= items.length) return;
  const next = cloneLayout();
  const nextPreset = next.presets.find((preset) => preset.id === next.activePresetId);
  const nextWidget = nextPreset?.widgets.find((item) => item.id === widgetId);
  if (!nextWidget || !Array.isArray(nextWidget.options?.items)) return;
  nextWidget.options.items.splice(index, 1);
  if (!setLayout(next)) return;
  const itemsEl = card.querySelector('[data-todo-items]');
  const list = itemsEl?.querySelector('[data-todo-list]');
  const li = btn.closest('.todo-item');
  if (li) li.remove();
  if (list && list.children.length) {
    reindexTodoList(list);
  } else if (itemsEl) {
    itemsEl.innerHTML = `<div class="viz-empty" data-todo-empty>${icon('checkCircle', 18)}<span>还没有待办，添加一条本机待办吧。</span></div>`;
  }
  const input = card.querySelector('[data-todo-input]');
  if (input) {
    try { input.focus({ preventScroll: true }); } catch (_) { /* ignore */ }
  }
}

/* --------------------------------------------------------------------------
   Widget add / edit modal
   -------------------------------------------------------------------------- */

function defaultOptionsFor(type, base = {}) {
  if (type === 'radar') return { target: clampTarget(base.target) };
  if (type === 'list') return { limit: listLimit({ options: base }) };
  if (type === 'todo') return { items: Array.isArray(base.items) ? JSON.parse(JSON.stringify(base.items)) : [] };
  return {};
}

function previewWidgetFromDraft(draft) {
  const typeMeta = WIDGET_TYPES[draft.type] || WIDGET_TYPES.kpi;
  const options = defaultOptionsFor(draft.type, draft.options || {});
  return {
    id: '__preview__',
    type: draft.type,
    source: draft.source,
    title: String(draft.title || '').trim().slice(0, 28) || typeMeta.label,
    span: VALID_SPANS.includes(Number(draft.span)) ? Number(draft.span) : typeMeta.defaultSpan || 4,
    visible: true,
    custom: true,
    options,
  };
}

function previewWidgetHTML(ctx, draft) {
  const widget = previewWidgetFromDraft(draft);
  const typeMeta = WIDGET_TYPES[widget.type] || WIDGET_TYPES.kpi;
  return `<div class="widget-card" style="box-shadow:none;background:var(--surface-2)">
    <div class="widget-card-head">
      <div class="widget-card-title">${icon(typeMeta.icon, 15)}<span>${escapeHTML(widget.title)}</span></div>
      <span class="badge neutral sm">${widget.span} 栏</span>
    </div>
    <div class="widget-card-body">${renderCustomBody(ctx, widget, { preview: true })}</div>
  </div>`;
}

function openWidgetModal(ctx, { mode = 'add', widgetId = '', onSaved = null } = {}) {
  const existing = mode === 'edit' ? findWidget(widgetId) : null;
  if (mode === 'edit' && (!existing || existing.type === 'native')) {
    toast('只能编辑自定义组件', 'info');
    return;
  }
  const initialType = existing && CUSTOM_WIDGET_TYPE_ORDER.includes(existing.type) ? existing.type : 'kpi';
  const initialSource = existing?.source && (SOURCE_REGISTRY[initialType] || []).some((item) => item.value === existing.source)
    ? existing.source
    : (SOURCE_REGISTRY[initialType]?.[0]?.value || '');
  const draft = {
    type: initialType,
    source: initialSource,
    title: existing?.title || '',
    span: VALID_SPANS.includes(Number(existing?.span)) ? Number(existing.span) : (WIDGET_TYPES[initialType]?.defaultSpan || 4),
    options: existing?.options ? JSON.parse(JSON.stringify(existing.options)) : defaultOptionsFor(initialType),
  };
  if (initialType === 'radar') draft.options = { target: clampTarget(draft.options.target) };
  if (initialType === 'list') draft.options = { limit: listLimit({ options: draft.options }) };
  if (initialType === 'todo') {
    draft.options = { items: Array.isArray(draft.options.items) ? JSON.parse(JSON.stringify(draft.options.items)) : [] };
  }
  const colors = CUSTOM_WIDGET_TYPE_ORDER.map((type) => {
    const meta = WIDGET_TYPES[type] || {};
    const active = type === draft.type;
    return `<button type="button" class="chip${active ? ' active' : ''}" data-widget-type-pick="${escapeHTML(type)}" role="radio" aria-checked="${active}" aria-pressed="${active}">${icon(meta.icon || 'grid', 13)}${escapeHTML(meta.label || type)}</button>`;
  }).join('');
  const spanOptions = VALID_SPANS.map((value) => `<option value="${value}"${value === draft.span ? ' selected' : ''}>${value} 栏</option>`).join('');
  const body = `<form id="dash-widget-form" novalidate autocomplete="off">
    <div class="field">
      <div class="field-label"><span>组件类型</span><span class="hint">支持 7 类自定义组件</span></div>
      <div style="display:flex;flex-wrap:wrap;gap:6px;min-width:0" role="radiogroup" aria-label="组件类型">${colors}</div>
    </div>
    <div class="form-grid" style="margin-top:12px">
      <div class="field">
        <label class="field-label" for="dash-widget-title"><span>组件标题</span><span class="hint">最多 28 字</span></label>
        <input class="input" id="dash-widget-title" type="text" maxlength="28" value="${escapeHTML(draft.title)}" placeholder="${escapeHTML(WIDGET_TYPES[draft.type]?.label || '自定义组件')}" autocomplete="off">
        <div class="field-error">标题不能为空，且不超过 28 个字符。</div>
      </div>
      <div class="field">
        <label class="field-label" for="dash-widget-source"><span>数据源</span><span class="hint">使用当前队伍真实数据</span></label>
        <select class="select" id="dash-widget-source"></select>
      </div>
      <div class="field">
        <label class="field-label" for="dash-widget-span"><span>列宽</span><span class="hint">12 栏网格</span></label>
        <select class="select" id="dash-widget-span">${spanOptions}</select>
      </div>
      <div class="field" data-widget-opt="radar">
        <label class="field-label" for="dash-widget-target"><span>目标线</span><span class="hint">0–100%</span></label>
        <div class="set-unit-input"><input class="input" id="dash-widget-target" type="number" inputmode="numeric" min="0" max="100" step="1" value="${clampTarget(draft.options.target)}"><span class="set-unit-suffix">%</span></div>
      </div>
      <div class="field" data-widget-opt="list">
        <label class="field-label" for="dash-widget-limit"><span>最多显示条目</span><span class="hint">3–12 条</span></label>
        <input class="input" id="dash-widget-limit" type="number" inputmode="numeric" min="3" max="12" step="1" value="${listLimit({ options: draft.options })}">
      </div>
    </div>
    <div class="field" style="margin-top:12px;min-width:0">
      <div class="field-label"><span>实时预览</span><span class="hint">${mode === 'edit' ? '保存后立即生效' : '确认后添加到当前视角'}</span></div>
      <div class="card pad" data-widget-preview style="background:var(--surface-1);min-width:0"></div>
    </div>
  </form>`;
  const modal = openModal({
    title: mode === 'edit' ? '编辑自定义组件' : '添加自定义组件',
    subtitle: mode === 'edit' ? '调整类型、数据源、标题、列宽与组件选项' : '选择组件类型与数据源，实时预览后添加到当前视角',
    iconName: mode === 'edit' ? 'edit' : 'plus',
    size: 'lg',
    body,
    footer: `<button type="button" class="btn ghost" data-modal-close>取消</button><button type="button" class="btn primary" data-widget-save>${icon(mode === 'edit' ? 'save' : 'plus', 15)}${mode === 'edit' ? '保存修改' : '添加组件'}</button>`,
    onMount(dialog, close) {
      const form = dialog.querySelector('#dash-widget-form');
      const typeButtons = Array.from(dialog.querySelectorAll('[data-widget-type-pick]'));
      const sourceSel = dialog.querySelector('#dash-widget-source');
      const titleInput = dialog.querySelector('#dash-widget-title');
      const spanSel = dialog.querySelector('#dash-widget-span');
      const targetWrap = dialog.querySelector('[data-widget-opt="radar"]');
      const limitWrap = dialog.querySelector('[data-widget-opt="list"]');
      const targetInput = dialog.querySelector('#dash-widget-target');
      const limitInput = dialog.querySelector('#dash-widget-limit');
      const previewEl = dialog.querySelector('[data-widget-preview]');
      const saveBtn = dialog.querySelector('[data-widget-save]');
      let saving = false;

      const updatePreview = () => {
        previewEl.innerHTML = previewWidgetHTML(ctx, draft);
      };

      const syncSourceOptions = () => {
        const sources = SOURCE_REGISTRY[draft.type] || [];
        if (!sources.some((item) => item.value === draft.source)) draft.source = sources[0]?.value || '';
        sourceSel.innerHTML = sources.map((item) => `<option value="${escapeHTML(item.value)}"${item.value === draft.source ? ' selected' : ''}>${escapeHTML(item.label)}</option>`).join('');
      };

      const syncFields = () => {
        typeButtons.forEach((btn) => {
          const active = btn.dataset.widgetTypePick === draft.type;
          btn.classList.toggle('active', active);
          btn.setAttribute('aria-checked', String(active));
          btn.setAttribute('aria-pressed', String(active));
        });
        syncSourceOptions();
        titleInput.placeholder = WIDGET_TYPES[draft.type]?.label || '自定义组件';
        spanSel.value = String(draft.span);
        targetWrap.hidden = draft.type !== 'radar';
        limitWrap.hidden = draft.type !== 'list';
        if (draft.type === 'radar') targetInput.value = String(clampTarget(draft.options.target));
        if (draft.type === 'list') limitInput.value = String(listLimit({ options: draft.options }));
        updatePreview();
      };

      typeButtons.forEach((btn) => {
        btn.addEventListener('click', () => {
          const nextType = btn.dataset.widgetTypePick;
          if (!CUSTOM_WIDGET_TYPE_ORDER.includes(nextType) || nextType === draft.type) return;
          draft.type = nextType;
          draft.source = SOURCE_REGISTRY[nextType]?.[0]?.value || '';
          draft.options = defaultOptionsFor(nextType);
          syncFields();
        });
      });
      sourceSel.addEventListener('change', () => {
        draft.source = sourceSel.value;
        updatePreview();
      });
      titleInput.addEventListener('input', () => {
        draft.title = titleInput.value;
        titleInput.closest('.field')?.classList.remove('invalid');
        updatePreview();
      });
      spanSel.addEventListener('change', () => {
        const span = Number(spanSel.value);
        draft.span = VALID_SPANS.includes(span) ? span : draft.span;
        updatePreview();
      });
      targetInput.addEventListener('input', () => {
        draft.options.target = clampTarget(targetInput.value);
        updatePreview();
      });
      limitInput.addEventListener('input', () => {
        draft.options.limit = listLimit({ options: { limit: limitInput.value } });
        updatePreview();
      });
      form.addEventListener('submit', (event) => {
        event.preventDefault();
        saveBtn.click();
      });

      const submit = () => {
        if (saving) return;
        const type = CUSTOM_WIDGET_TYPE_ORDER.includes(draft.type) ? draft.type : 'kpi';
        const typeMeta = WIDGET_TYPES[type] || WIDGET_TYPES.kpi;
        const title = String(draft.title ?? '').trim().slice(0, 28) || typeMeta.label;
        const sources = SOURCE_REGISTRY[type] || [];
        const source = sources.some((item) => item.value === draft.source) ? draft.source : (sources[0]?.value || '');
        if (!source) {
          toast('请选择有效的数据源', 'warning');
          return;
        }
        const span = VALID_SPANS.includes(Number(draft.span)) ? Number(draft.span) : typeMeta.defaultSpan || 4;
        const options = defaultOptionsFor(type, draft.options || {});
        if (mode === 'add') {
          const preset = activePreset();
          if (preset.widgets.length >= MAX_WIDGETS_PER_PRESET) {
            toast(`每个视角最多 ${MAX_WIDGETS_PER_PRESET} 个组件`, 'warning');
            return;
          }
          const next = cloneLayout();
          const nextPreset = next.presets.find((item) => item.id === next.activePresetId);
          if (!nextPreset) return;
          let id = uid('w');
          while (nextPreset.widgets.some((item) => item.id === id)) id = uid('w');
          nextPreset.widgets.push({
            id,
            type,
            source,
            title,
            span,
            visible: true,
            custom: true,
            options,
          });
          saving = true;
          if (!setLayout(next)) {
            saving = false;
            return;
          }
          saving = false;
          if (typeof onSaved === 'function') onSaved();
          close();
          toast(`已添加组件「${title}」`, 'success');
          return;
        }
        const next = cloneLayout();
        const nextPreset = next.presets.find((item) => item.id === next.activePresetId);
        const nextWidget = nextPreset?.widgets.find((item) => item.id === widgetId);
        if (!nextWidget) {
          close();
          return;
        }
        nextWidget.type = type;
        nextWidget.source = source;
        nextWidget.title = title;
        nextWidget.span = span;
        nextWidget.options = options;
        nextWidget.custom = true;
        saving = true;
        if (!setLayout(next)) {
          saving = false;
          return;
        }
        saving = false;
        chartSelections.delete(widgetId);
        if (typeof onSaved === 'function') onSaved();
        close();
        toast(`已保存组件「${title}」`, 'success');
      };

      saveBtn.addEventListener('click', submit);
      syncFields();
    },
  });
  return modal;
}

/* --------------------------------------------------------------------------
   Preset & widget actions
   -------------------------------------------------------------------------- */

function switchPreset(ctx, presetId, draw) {
  if (!presetId || presetId === layoutState.activePresetId) return;
  if (!layoutState.presets.some((preset) => preset.id === presetId)) return;
  const next = cloneLayout();
  next.activePresetId = presetId;
  if (!setLayout(next)) return;
  syncHashView(presetId);
  draw();
}

function presetCopyName(name) {
  const suffix = ' 副本';
  const base = String(name || '视角').trim() || '视角';
  return `${base.slice(0, 28 - suffix.length)}${suffix}`;
}

function copyActivePreset(ctx, draw) {
  if (layoutState.presets.length >= MAX_PRESETS) {
    toast(`最多 ${MAX_PRESETS} 个视角（4 个内置 + 2 个自定义）`, 'warning');
    return;
  }
  const current = activePreset();
  const next = cloneLayout();
  let id = uid('preset');
  while (next.presets.some((preset) => preset.id === id)) id = uid('preset');
  const seenWidgetIds = new Set();
  const widgets = current.widgets.map((widget) => {
    const cloned = JSON.parse(JSON.stringify(widget));
    let widgetId = uid('w');
    while (seenWidgetIds.has(widgetId)) widgetId = uid('w');
    seenWidgetIds.add(widgetId);
    cloned.id = widgetId;
    return cloned;
  });
  next.presets.push({
    id,
    name: presetCopyName(current.name),
    builtin: false,
    widgets,
  });
  next.activePresetId = id;
  if (!setLayout(next)) return;
  syncHashView(id);
  draw();
  toast(`已复制为新视角「${presetCopyName(current.name)}」`, 'success');
}

function openRenamePresetModal(ctx, draw) {
  const preset = activePreset();
  if (!preset || preset.builtin) {
    toast('内置视角不可重命名', 'info');
    return;
  }
  openModal({
    title: '重命名视角',
    subtitle: '最多 28 个字符，仅影响本机看板布局',
    iconName: 'edit',
    size: 'sm',
    body: `<div class="field">
      <label class="field-label" for="dash-preset-name-input"><span>视角名称</span><span class="hint">1–28 字符</span></label>
      <input class="input" id="dash-preset-name-input" type="text" maxlength="28" value="${escapeHTML(preset.name)}" placeholder="输入视角名称" autocomplete="off">
      <div class="field-error">请输入 1–28 个字符的视角名称。</div>
    </div>`,
    footer: `<button type="button" class="btn ghost" data-modal-close>取消</button><button type="button" class="btn primary" data-dash-rename-save>${icon('save', 14)}保存名称</button>`,
    onMount(dialog, close) {
      const input = dialog.querySelector('#dash-preset-name-input');
      const saveBtn = dialog.querySelector('[data-dash-rename-save]');
      let saving = false;
      const submit = () => {
        if (saving) return;
        const name = String(input.value ?? '').trim().slice(0, 28);
        if (!name) {
          input.closest('.field')?.classList.add('invalid');
          input.focus();
          return;
        }
        const next = cloneLayout();
        const target = next.presets.find((item) => item.id === next.activePresetId);
        if (!target) { close(); return; }
        target.name = name;
        saving = true;
        if (!setLayout(next)) {
          saving = false;
          return;
        }
        saving = false;
        draw();
        close();
        toast(`视角已重命名为「${name}」`, 'success');
      };
      saveBtn.addEventListener('click', submit);
      input.addEventListener('keydown', (event) => {
        if (event.key === 'Enter') {
          event.preventDefault();
          submit();
        }
      });
      input.addEventListener('input', () => input.closest('.field')?.classList.remove('invalid'));
    },
  });
}

async function deleteActivePreset(ctx, draw) {
  const preset = activePreset();
  if (!preset || preset.builtin) {
    toast('内置视角不可删除', 'info');
    return;
  }
  if (layoutState.presets.length <= 1) {
    toast('至少保留一个看板视角', 'warning');
    return;
  }
  const ok = await confirmDialog({
    title: '删除视角',
    subtitle: '自定义看板视角',
    iconName: 'trash',
    message: `确定删除视角「${preset.name}」吗？其中的组件编排会一并移除，但不会影响其他视角。`,
    confirmText: '删除视角',
    cancelText: '再想想',
  });
  if (!ok) return;
  const next = cloneLayout();
  const index = next.presets.findIndex((item) => item.id === preset.id);
  if (index < 0) return;
  next.presets.splice(index, 1);
  if (next.activePresetId === preset.id) {
    const fallback = next.presets.find((item) => item.builtin) || next.presets[0];
    next.activePresetId = fallback.id;
  }
  if (!setLayout(next)) return;
  syncHashView(next.activePresetId);
  draw();
  toast(`已删除视角「${preset.name}」`, 'success');
}

async function resetLayout(ctx, draw) {
  const ok = await confirmDialog({
    title: '恢复默认布局',
    subtitle: '内置 4 个视角',
    iconName: 'rotate',
    danger: true,
    message: '将恢复“队长总览 / 研发视角 / 财务经营 / 智造运维”四个内置视角与默认组件编排，自定义视角、自定义组件和待办都会被移除。',
    confirmText: '恢复默认',
    cancelText: '取消',
  });
  if (!ok) return;
  const next = normalizeDashboardLayout(createDefaultLayout());
  if (!setLayout(next)) return;
  editMode = false;
  syncHashView(next.activePresetId);
  draw();
  toast('已恢复默认看板布局', 'success');
}

function moveWidget(ctx, button, draw) {
  const direction = button.dataset.widgetMove === 'up' ? -1 : button.dataset.widgetMove === 'down' ? 1 : 0;
  if (!direction) return;
  const card = button.closest('.widget-card');
  const widgetId = card?.dataset.widgetId;
  if (!widgetId) return;
  const preset = activePreset();
  const visible = preset.widgets.filter((widget) => widget.visible !== false);
  const position = visible.findIndex((widget) => widget.id === widgetId);
  const swap = visible[position + direction];
  if (position < 0 || !swap) return;
  const next = cloneLayout();
  const nextPreset = next.presets.find((item) => item.id === next.activePresetId);
  if (!nextPreset) return;
  const from = nextPreset.widgets.findIndex((widget) => widget.id === widgetId);
  const to = nextPreset.widgets.findIndex((widget) => widget.id === swap.id);
  if (from < 0 || to < 0) return;
  [nextPreset.widgets[from], nextPreset.widgets[to]] = [nextPreset.widgets[to], nextPreset.widgets[from]];
  if (!setLayout(next)) return;
  draw();
}

function hideWidget(ctx, button, draw) {
  const widgetId = button.closest('.widget-card')?.dataset.widgetId;
  const widget = findWidget(widgetId);
  if (!widget) return;
  const next = cloneLayout();
  const nextPreset = next.presets.find((item) => item.id === next.activePresetId);
  const nextWidget = nextPreset?.widgets.find((item) => item.id === widgetId);
  if (!nextWidget) return;
  nextWidget.visible = false;
  if (!setLayout(next)) return;
  draw();
  toast(`已隐藏「${widget.title || '组件'}」，可在编辑模式的隐藏托盘恢复`, 'info');
}

function restoreWidget(ctx, button, draw) {
  const widgetId = button.dataset.widgetRestore;
  const widget = findWidget(widgetId);
  if (!widget) return;
  const next = cloneLayout();
  const nextPreset = next.presets.find((item) => item.id === next.activePresetId);
  const nextWidget = nextPreset?.widgets.find((item) => item.id === widgetId);
  if (!nextWidget) return;
  nextWidget.visible = true;
  if (!setLayout(next)) return;
  draw();
}

async function deleteCustomWidget(ctx, button, draw) {
  const widgetId = button.closest('.widget-card')?.dataset.widgetId;
  const widget = findWidget(widgetId);
  if (!widget || widget.type === 'native') return;
  const ok = await confirmDialog({
    title: '删除组件',
    subtitle: '自定义看板组件',
    iconName: 'trash',
    message: `确定删除自定义组件「${widget.title || WIDGET_TYPES[widget.type]?.label || '组件'}」吗？该操作不可撤销。`,
    confirmText: '删除组件',
    cancelText: '取消',
  });
  if (!ok) return;
  const next = cloneLayout();
  const nextPreset = next.presets.find((item) => item.id === next.activePresetId);
  const index = nextPreset?.widgets.findIndex((item) => item.id === widgetId) ?? -1;
  if (index < 0) return;
  nextPreset.widgets.splice(index, 1);
  if (!setLayout(next)) return;
  chartSelections.delete(widgetId);
  draw();
  toast('已删除组件', 'success');
}

function setWidgetMode(root, ctx, button) {
  const nextMode = button.dataset.widgetMode === 'pie' ? 'pie' : 'donut';
  const card = button.closest('.widget-card');
  const widgetId = card?.dataset.widgetId;
  const widget = findWidget(widgetId);
  if (!widget || (widget.type !== 'donut' && widget.type !== 'pie')) return;
  if (widgetMode(widget) === nextMode) return;
  const next = cloneLayout();
  const nextPreset = next.presets.find((item) => item.id === next.activePresetId);
  const nextWidget = nextPreset?.widgets.find((item) => item.id === widgetId);
  if (!nextWidget) return;
  nextWidget.type = nextMode;
  nextWidget.options = { ...(nextWidget.options || {}), mode: nextMode };
  if (!setLayout(next)) return;
  replaceWidgetCard(root, ctx, widgetId);
}

function toggleChartSelection(root, ctx, widgetId, key) {
  const widget = findWidget(widgetId);
  if (!widget || widget.type === 'native' || widget.type === 'todo' || widget.type === 'kpi' || widget.type === 'list') return;
  const current = chartSelections.get(widgetId) || '';
  if (current === key) chartSelections.delete(widgetId);
  else chartSelections.set(widgetId, key);
  replaceWidgetCard(root, ctx, widgetId);
}

/* --------------------------------------------------------------------------
   Page render
   -------------------------------------------------------------------------- */

export async function render(root, ctx) {
  activeRoot = root;
  adoptRemoteLayout(ctx);
  applyRouteView(ctx);
  root.innerHTML = pageHTML(ctx);

  const draw = () => {
    const mount = root.querySelector('[data-dash-content]');
    if (mount) mount.innerHTML = dashboardContentHTML(ctx);
  };
  draw();
  restoreTodoFocus(root);

  let dragWidgetId = '';

  const onClick = (event) => {
    const target = event.target instanceof Element ? event.target : null;
    if (!target) return;
    const launchBtn = target.closest('[data-launch]');
    if (launchBtn) {
      event.preventDefault();
      launchShortcut(launchBtn.dataset.launch);
      return;
    }
    const pivotTab = target.closest('.pivot [data-tab]');
    if (pivotTab) {
      event.preventDefault();
      switchPreset(ctx, pivotTab.dataset.tab, draw);
      return;
    }
    if (target.closest('[data-dash-edit-toggle]')) {
      event.preventDefault();
      editMode = !editMode;
      draw();
      return;
    }
    if (target.closest('[data-dash-add-widget]')) {
      event.preventDefault();
      openWidgetModal(ctx, { mode: 'add', onSaved: draw });
      return;
    }
    if (target.closest('[data-dash-copy-preset]')) {
      event.preventDefault();
      copyActivePreset(ctx, draw);
      return;
    }
    if (target.closest('[data-dash-rename-preset]')) {
      event.preventDefault();
      openRenamePresetModal(ctx, draw);
      return;
    }
    if (target.closest('[data-dash-delete-preset]')) {
      event.preventDefault();
      void deleteActivePreset(ctx, draw);
      return;
    }
    if (target.closest('[data-dash-reset-layout]')) {
      event.preventDefault();
      void resetLayout(ctx, draw);
      return;
    }
    const modeBtn = target.closest('[data-widget-mode]');
    if (modeBtn) {
      event.preventDefault();
      setWidgetMode(root, ctx, modeBtn);
      return;
    }
    const moveBtn = target.closest('[data-widget-move]');
    if (moveBtn) {
      event.preventDefault();
      moveWidget(ctx, moveBtn, draw);
      return;
    }
    const hideBtn = target.closest('[data-widget-hide]');
    if (hideBtn) {
      event.preventDefault();
      hideWidget(ctx, hideBtn, draw);
      return;
    }
    const restoreBtn = target.closest('[data-widget-restore]');
    if (restoreBtn) {
      event.preventDefault();
      restoreWidget(ctx, restoreBtn, draw);
      return;
    }
    const editWidgetBtn = target.closest('[data-widget-edit]');
    if (editWidgetBtn) {
      event.preventDefault();
      const id = editWidgetBtn.closest('.widget-card')?.dataset.widgetId;
      if (id) openWidgetModal(ctx, { mode: 'edit', widgetId: id, onSaved: draw });
      return;
    }
    const deleteWidgetBtn = target.closest('[data-widget-delete]');
    if (deleteWidgetBtn) {
      event.preventDefault();
      void deleteCustomWidget(ctx, deleteWidgetBtn, draw);
      return;
    }
    const clearFilterBtn = target.closest('[data-widget-clear-filter]');
    if (clearFilterBtn) {
      event.preventDefault();
      const id = clearFilterBtn.closest('.widget-card')?.dataset.widgetId;
      if (id) {
        chartSelections.delete(id);
        replaceWidgetCard(root, ctx, id);
      }
      return;
    }
    const todoDeleteBtn = target.closest('[data-todo-del]');
    if (todoDeleteBtn) {
      event.preventDefault();
      handleTodoDelete(ctx, todoDeleteBtn);
    }
  };

  const onChange = (event) => {
    const target = event.target instanceof Element ? event.target : null;
    if (!target) return;
    if (target.matches('[data-widget-span-select]')) {
      const card = target.closest('.widget-card');
      const widgetId = card?.dataset.widgetId;
      const span = Number(target.value);
      const widget = findWidget(widgetId);
      if (!card || !widget || !VALID_SPANS.includes(span)) return;
      const next = cloneLayout();
      const nextPreset = next.presets.find((item) => item.id === next.activePresetId);
      const nextWidget = nextPreset?.widgets.find((item) => item.id === widgetId);
      if (!nextWidget) return;
      nextWidget.span = span;
      if (!setLayout(next)) {
        target.value = String(widget.span);
        return;
      }
      card.dataset.span = String(span);
      return;
    }
    if (target.matches('[data-widget-target-input]')) {
      const card = target.closest('.widget-card');
      const widgetId = card?.dataset.widgetId;
      const widget = findWidget(widgetId);
      if (!card || !widget) return;
      const value = clampTarget(target.value);
      if (clampTarget(widget.options?.target) === value) {
        target.value = String(value);
        return;
      }
      const next = cloneLayout();
      const nextPreset = next.presets.find((item) => item.id === next.activePresetId);
      const nextWidget = nextPreset?.widgets.find((item) => item.id === widgetId);
      if (!nextWidget) return;
      nextWidget.options = { ...(nextWidget.options || {}), target: value };
      if (!setLayout(next)) {
        target.value = String(clampTarget(widget.options?.target));
        return;
      }
      replaceWidgetCard(root, ctx, widgetId);
      return;
    }
    if (target.matches('[data-todo-check]')) {
      const card = target.closest('.widget-card');
      const widgetId = card?.dataset.widgetId;
      const index = Number(target.dataset.todoCheck);
      const widget = findWidget(widgetId);
      const items = Array.isArray(widget?.options?.items) ? widget.options.items : [];
      if (!card || !widget || !Number.isInteger(index) || index < 0 || index >= items.length) {
        target.checked = !target.checked;
        return;
      }
      const next = cloneLayout();
      const nextPreset = next.presets.find((item) => item.id === next.activePresetId);
      const nextWidget = nextPreset?.widgets.find((item) => item.id === widgetId);
      const item = nextWidget?.options?.items?.[index];
      if (!item) {
        target.checked = !target.checked;
        return;
      }
      item.done = Boolean(target.checked);
      if (!setLayout(next)) {
        target.checked = !target.checked;
        return;
      }
      target.closest('.todo-item')?.classList.toggle('is-done', item.done);
    }
  };

  const onSubmit = (event) => {
    const form = event.target instanceof Element ? event.target.closest('form[data-widget-todo-form]') : null;
    if (!form || !root.contains(form)) return;
    event.preventDefault();
    const card = form.closest('.widget-card');
    const widgetId = card?.dataset.widgetId;
    const input = form.querySelector('[data-todo-input]');
    if (!widgetId || !input) return;
    handleTodoAdd(ctx, widgetId, card, input, form);
  };

  const onDragStart = (event) => {
    if (!editMode) return;
    const card = event.target instanceof Element ? event.target.closest('.widget-card') : null;
    if (!card || !root.contains(card)) return;
    dragWidgetId = card.dataset.widgetId || '';
    if (!dragWidgetId) return;
    card.classList.add('is-dragging');
    try {
      event.dataTransfer.effectAllowed = 'move';
      event.dataTransfer.setData('text/plain', dragWidgetId);
    } catch (_) { /* ignore */ }
  };

  const onDragOver = (event) => {
    if (!editMode || !dragWidgetId) return;
    const card = event.target instanceof Element ? event.target.closest('.widget-card') : null;
    if (!card || !root.contains(card)) return;
    event.preventDefault();
    try { event.dataTransfer.dropEffect = 'move'; } catch (_) { /* ignore */ }
  };

  const onDrop = (event) => {
    if (!editMode || !dragWidgetId) return;
    const card = event.target instanceof Element ? event.target.closest('.widget-card') : null;
    if (!card || !root.contains(card)) return;
    event.preventDefault();
    const targetId = card.dataset.widgetId;
    const draggedId = dragWidgetId;
    dragWidgetId = '';
    card.classList.remove('is-dragging');
    if (!targetId || targetId === draggedId) return;
    const rect = card.getBoundingClientRect();
    const before = event.clientY < rect.top + rect.height / 2;
    const next = cloneLayout();
    const nextPreset = next.presets.find((item) => item.id === next.activePresetId);
    if (!nextPreset) return;
    const from = nextPreset.widgets.findIndex((widget) => widget.id === draggedId);
    if (from < 0) return;
    const [moved] = nextPreset.widgets.splice(from, 1);
    let targetIndex = nextPreset.widgets.findIndex((widget) => widget.id === targetId);
    if (targetIndex < 0) return;
    if (!before) targetIndex += 1;
    nextPreset.widgets.splice(targetIndex, 0, moved);
    if (!setLayout(next)) return;
    draw();
  };

  const onDragEnd = () => {
    dragWidgetId = '';
    root.querySelectorAll('.widget-card.is-dragging').forEach((card) => card.classList.remove('is-dragging'));
  };

  root.addEventListener('click', onClick);
  root.addEventListener('change', onChange);
  root.addEventListener('submit', onSubmit);
  root.addEventListener('dragstart', onDragStart);
  root.addEventListener('dragover', onDragOver);
  root.addEventListener('drop', onDrop);
  root.addEventListener('dragend', onDragEnd);

  const unbindCharts = bindChartInteractions(root, {
    onSelect: (key, element) => {
      const card = element.closest?.('.widget-card');
      const widgetId = card?.dataset.widgetId;
      if (!widgetId) return;
      toggleChartSelection(root, ctx, widgetId, key);
    },
  });

  return () => {
    if (activeRoot === root) activeRoot = null;
    captureTodoFocus(root);
    if (persistTimer) {
      window.clearTimeout(persistTimer);
      persistTimer = 0;
    }
    unbindCharts();
    root.removeEventListener('click', onClick);
    root.removeEventListener('change', onChange);
    root.removeEventListener('submit', onSubmit);
    root.removeEventListener('dragstart', onDragStart);
    root.removeEventListener('dragover', onDragOver);
    root.removeEventListener('drop', onDrop);
    root.removeEventListener('dragend', onDragEnd);
    if (layoutDirty && savedVersion < layoutVersion) void persistNow();
  };
}
