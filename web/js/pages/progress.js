import { icon } from '../icons.js';
import { openRecordForm } from '../forms.js';
import {
  barsLegendHTML, barsSVG, bindChartInteractions, donutSVG, legendHTML,
} from '../charts.js';
import { deleteRecord, saveRecord } from '../store.js';
import {
  avatarHTML, confirmDialog, emptyHTML, openModal, pageHead, progressHTML, ringHTML,
  statusBadge, toast,
} from '../ui.js';
import {
  GROUPS, TASK_STATUSES, categoryMeta, clamp, daysUntil, escapeHTML, fmtDate, fmtShortDate,
  mean, num, round, todayISO,
} from '../utils.js';

/* --------------------------------------------------------------------------
   Constants & module-level view state (persists across rm:data re-renders)
   -------------------------------------------------------------------------- */

const SORT_DEFAULTS = { due: 'asc', progress: 'desc', title: 'asc' };
const SORT_KEYS = Object.keys(SORT_DEFAULTS);
const STATE_KEYS = ['view', 'q', 'group', 'vehicle', 'owner', 'status', 'overdue', 'high', 'sort', 'dir'];

const STATUS_META = {
  待开始: { tone: 'todo', icon: 'clock', hint: '排队等待启动' },
  进行中: { tone: 'doing', icon: 'activity', hint: '正在推进中' },
  待验收: { tone: 'review', icon: 'shield', hint: '等待验收确认' },
  已完成: { tone: 'done', icon: 'checkCircle', hint: '已交付完成' },
  受阻: { tone: 'blocked', icon: 'alert', hint: '存在阻塞，需要支援' },
};
const PRIORITY_TONE = { 高: 'high', 中: 'mid', 低: 'low' };
const PRIORITY_RANK = { 高: 0, 中: 1, 低: 2 };
const BAR_TONE = { 待开始: '', 进行中: '', 待验收: 'warning', 已完成: 'success', 受阻: 'danger' };
const STATUS_CHART_COLORS = {
  待开始: 'var(--text-3)',
  进行中: 'var(--accent)',
  待验收: 'var(--warning)',
  已完成: 'var(--success)',
  受阻: 'var(--danger)',
};

const ui = {
  view: 'board',
  q: '',
  group: '',
  vehicle: '',
  owner: '',
  status: '',
  overdue: false,
  high: false,
  sortKey: 'due',
  sortDir: 'asc',
  statusChartMode: 'donut',
  pulseCollapsed: false,
};

let searchTimer = 0;

/* --------------------------------------------------------------------------
   Small helpers
   -------------------------------------------------------------------------- */

function taskGroup(task) {
  return task?.category || task?.group || '';
}

function statusMeta(task) {
  return STATUS_META[task?.status] || STATUS_META['待开始'];
}

function truncate(text, max = 18) {
  const value = String(text ?? '').trim();
  return value.length > max ? `${value.slice(0, max)}…` : value;
}

function isOverdue(task) {
  return Boolean(task) && task.status !== '已完成' && Boolean(task.dueDate) && task.dueDate < todayISO();
}

function findTask(ctx, id) {
  return (ctx.data.tasks || []).find((task) => task.id === id) || null;
}

function vehicleOf(ctx, task) {
  return (ctx.data.vehicles || []).find((vehicle) => vehicle.id === task.vehicleId) || null;
}

function ownerOf(ctx, task) {
  const ids = Array.isArray(task.assigneeIds) && task.assigneeIds.length ? task.assigneeIds : (task.ownerId ? [task.ownerId] : []);
  return (ctx.data.members || []).find((member) => member.id === ids[0]) || null;
}

function assigneesOf(task) {
  if (Array.isArray(task.assigneeIds) && task.assigneeIds.length) return task.assigneeIds;
  return task.ownerId ? [task.ownerId] : [];
}

function categoryMetaFor(task) {
  return categoryMeta(taskGroup(task));
}

function categoryBadgeHTML(task) {
  const meta = categoryMetaFor(task);
  return `<span class="prog-cat c-${meta.key}">${icon(meta.icon, 11)}${escapeHTML(taskGroup(task) || '未分组')}</span>`;
}

function priorityHTML(task, suffix = '优先') {
  const tone = PRIORITY_TONE[task.priority] || 'low';
  return `<span class="prog-prio prio-${tone}" title="优先级：${escapeHTML(task.priority || '未设置')}"><i></i>${escapeHTML(task.priority || '低')}${suffix}</span>`;
}

function dueInfo(task) {
  if (!task.dueDate) return { tone: 'neutral', rel: '未设截止', days: null };
  const days = daysUntil(task.dueDate);
  if (task.status === '已完成') return { tone: 'neutral', rel: '已完成', days };
  if (days === null) return { tone: 'neutral', rel: '', days };
  if (days < 0) return { tone: 'danger', rel: `逾期 ${Math.abs(days)} 天`, days };
  if (days === 0) return { tone: 'warning', rel: '今天截止', days };
  if (days === 1) return { tone: 'warning', rel: '明天截止', days };
  if (days <= 7) return { tone: 'warning', rel: `${days} 天后`, days };
  return { tone: 'neutral', rel: `${days} 天后`, days };
}

function dueBadgeHTML(task) {
  if (!task.dueDate) return '<span class="prog-due-none">未设截止</span>';
  const info = dueInfo(task);
  const title = `截止 ${fmtDate(task.dueDate, { year: true })}`;
  if (info.tone === 'danger') {
    return `<span class="prog-due-badge danger" title="${escapeHTML(title)}">${icon('alert', 11)}${escapeHTML(info.rel)}</span>`;
  }
  if (info.tone === 'warning') {
    return `<span class="prog-due-badge warning" title="${escapeHTML(title)}">${icon('clock', 11)}${escapeHTML(info.rel)}</span>`;
  }
  return `<span class="prog-due-badge neutral" title="${escapeHTML(title)}">${icon('calendar', 11)}${escapeHTML(fmtShortDate(task.dueDate))}</span>`;
}

function dueCellHTML(task) {
  if (!task.dueDate) return '<span class="prog-due-empty">未设截止</span>';
  const info = dueInfo(task);
  const tone = info.tone === 'danger' ? 'danger' : info.tone === 'warning' ? 'warning' : 'neutral';
  const rel = task.status === '已完成' ? '已完成' : info.rel;
  return `<div class="prog-due-cell tone-${tone}" title="截止 ${escapeHTML(fmtDate(task.dueDate, { year: true }))}">
    <span class="prog-due-date">${icon('calendar', 12)}${escapeHTML(fmtShortDate(task.dueDate))}</span>
    <span class="prog-due-rel">${escapeHTML(rel)}</span>
  </div>`;
}

function progressStepHTML(task, small = false) {
  const progress = clamp(round(num(task.progress)), 0, 100);
  const id = escapeHTML(task.id);
  const title = escapeHTML(task.title || '任务');
  const btnClass = `prog-step-btn${small ? ' sm' : ''}`;
  return `<span class="prog-step" role="group" aria-label="快捷调整「${title}」进度">
    <button type="button" class="${btnClass}" data-action="adjust-progress" data-id="${id}" data-delta="-10" ${progress <= 0 ? 'disabled' : ''} title="进度 -10%" aria-label="将「${title}」进度减少 10%">${icon('minus', 11)}</button>
    <b class="prog-step-value">${progress}<small>%</small></b>
    <button type="button" class="${btnClass}" data-action="adjust-progress" data-id="${id}" data-delta="10" ${progress >= 100 ? 'disabled' : ''} title="进度 +10%" aria-label="将「${title}」进度增加 10%">${icon('plus', 11)}</button>
  </span>`;
}

/* --------------------------------------------------------------------------
   Query state <-> URL hash
   -------------------------------------------------------------------------- */

function applyQuery(query) {
  ui.view = query.view === 'list' ? 'list' : 'board';
  ui.q = String(query.q ?? '').slice(0, 80);
  ui.group = GROUPS.includes(query.group) ? query.group : '';
  ui.vehicle = String(query.vehicle ?? '');
  ui.owner = String(query.owner ?? '');
  ui.status = TASK_STATUSES.includes(query.status) ? query.status : '';
  ui.overdue = query.overdue === '1' || query.overdue === 'true';
  ui.high = query.high === '1' || query.high === 'true';
  if (SORT_KEYS.includes(query.sort)) {
    ui.sortKey = query.sort;
    ui.sortDir = query.dir === 'asc' || query.dir === 'desc' ? query.dir : SORT_DEFAULTS[query.sort];
  } else {
    ui.sortKey = 'due';
    ui.sortDir = query.dir === 'desc' ? 'desc' : 'asc';
  }
}

function sanitize(ctx) {
  if (ui.view !== 'board' && ui.view !== 'list') ui.view = 'board';
  ui.q = String(ui.q ?? '').slice(0, 80);
  if (!GROUPS.includes(ui.group)) ui.group = '';
  if (!TASK_STATUSES.includes(ui.status)) ui.status = '';
  if (!(ctx.data.vehicles || []).some((vehicle) => vehicle.id === ui.vehicle)) ui.vehicle = '';
  if (!(ctx.data.members || []).some((member) => member.id === ui.owner)) ui.owner = '';
  ui.overdue = Boolean(ui.overdue);
  ui.high = Boolean(ui.high);
  if (!SORT_KEYS.includes(ui.sortKey)) {
    ui.sortKey = 'due';
    ui.sortDir = 'asc';
  }
  if (ui.sortDir !== 'asc' && ui.sortDir !== 'desc') ui.sortDir = SORT_DEFAULTS[ui.sortKey];
  if (ui.statusChartMode !== 'pie') ui.statusChartMode = 'donut';
  ui.pulseCollapsed = Boolean(ui.pulseCollapsed);
}

function syncHash() {
  const params = new URLSearchParams();
  if (ui.view === 'list') params.set('view', 'list');
  if (ui.q.trim()) params.set('q', ui.q.trim());
  if (ui.group) params.set('group', ui.group);
  if (ui.vehicle) params.set('vehicle', ui.vehicle);
  if (ui.owner) params.set('owner', ui.owner);
  if (ui.status) params.set('status', ui.status);
  if (ui.overdue) params.set('overdue', '1');
  if (ui.high) params.set('high', '1');
  if (ui.sortKey !== 'due' || ui.sortDir !== 'asc') {
    params.set('sort', ui.sortKey);
    params.set('dir', ui.sortDir);
  }
  const query = params.toString();
  try {
    window.history.replaceState(null, '', `#/progress${query ? `?${query}` : ''}`);
  } catch (_) { /* 忽略被嵌入或特殊环境下的 history 限制 */ }
}

function hasFilters() {
  return Boolean(ui.q.trim() || ui.group || ui.vehicle || ui.owner || ui.status || ui.overdue || ui.high);
}

/* --------------------------------------------------------------------------
   Filtering & sorting
   -------------------------------------------------------------------------- */

function haystack(ctx, task) {
  const vehicle = vehicleOf(ctx, task);
  const owner = ownerOf(ctx, task);
  return [
    task.title, task.description, task.category, task.group, task.status, task.priority, task.id,
    vehicle?.name, vehicle?.code, owner?.name,
  ].filter(Boolean).join(' ').toLowerCase();
}

function computeFiltered(ctx) {
  const query = ui.q.trim().toLowerCase();
  const today = todayISO();
  return (ctx.data.tasks || []).filter((task) => {
    if (ui.group && taskGroup(task) !== ui.group) return false;
    if (ui.vehicle && task.vehicleId !== ui.vehicle) return false;
    if (ui.owner && !assigneesOf(task).includes(ui.owner)) return false;
    if (ui.status && task.status !== ui.status) return false;
    if (ui.overdue && !(task.status !== '已完成' && task.dueDate && task.dueDate < today)) return false;
    if (ui.high && task.priority !== '高') return false;
    if (query && !haystack(ctx, task).includes(query)) return false;
    return true;
  });
}

function sortBoardTasks(tasks) {
  return [...tasks].sort((a, b) => {
    const aDone = a.status === '已完成';
    const bDone = b.status === '已完成';
    if (aDone !== bDone) return aDone ? 1 : -1;
    const da = a.dueDate || '9999-12-31';
    const db = b.dueDate || '9999-12-31';
    if (da !== db) return aDone ? db.localeCompare(da) : da.localeCompare(db);
    const pr = (PRIORITY_RANK[a.priority] ?? 3) - (PRIORITY_RANK[b.priority] ?? 3);
    if (pr) return pr;
    return String(a.title || '').localeCompare(String(b.title || ''), 'zh-Hans-CN');
  });
}

function sortListTasks(tasks) {
  const dir = ui.sortDir === 'desc' ? -1 : 1;
  const key = ui.sortKey;
  return [...tasks].sort((a, b) => {
    if (key === 'due') {
      const aDone = a.status === '已完成';
      const bDone = b.status === '已完成';
      if (ui.sortDir === 'asc' && aDone !== bDone) return aDone ? 1 : -1;
      const da = a.dueDate || '';
      const db = b.dueDate || '';
      if (!da && db) return 1;
      if (da && !db) return -1;
      const due = da.localeCompare(db) * dir;
      if (due) return due;
    } else if (key === 'progress') {
      const byProgress = (num(a.progress) - num(b.progress)) * dir;
      if (byProgress) return byProgress;
    } else if (key === 'title') {
      const byTitle = String(a.title || '').localeCompare(String(b.title || ''), 'zh-Hans-CN') * dir;
      if (byTitle) return byTitle;
    }
    const pr = (PRIORITY_RANK[a.priority] ?? 3) - (PRIORITY_RANK[b.priority] ?? 3);
    if (pr) return pr;
    const da = a.dueDate || '9999-12-31';
    const db = b.dueDate || '9999-12-31';
    if (da !== db) return da.localeCompare(db);
    return String(a.title || '').localeCompare(String(b.title || ''), 'zh-Hans-CN');
  });
}

/* --------------------------------------------------------------------------
   KPI strip
   -------------------------------------------------------------------------- */

function kpiTrackHTML(percent) {
  const width = clamp(round(num(percent)), 0, 100);
  return `<i style="width:${width}%"></i>`;
}

function kpisHTML(ctx) {
  const stats = ctx.summary.tasks || {};
  const total = num(stats.total);
  const todo = num(stats.todo);
  const doing = num(stats.doing);
  const review = num(stats.review);
  const done = num(stats.done);
  const blocked = num(stats.blocked);
  const overdue = num(stats.overdue);
  const rate = clamp(round(num(stats.completionRate)), 0, 100);
  const tasks = ctx.data.tasks || [];
  const pctOf = (value) => (total ? Math.round((value / total) * 100) : 0);
  const vehiclesInUse = new Set(tasks.map((task) => task.vehicleId).filter(Boolean)).size;
  const ownersInUse = new Set(tasks.flatMap((task) => assigneesOf(task))).size;
  const maxOverdueDays = tasks.reduce((max, task) => {
    if (!isOverdue(task)) return max;
    const days = daysUntil(task.dueDate);
    return Math.max(max, days === null ? 0 : Math.abs(Math.min(0, days)));
  }, 0);

  const dist = [
    ['待开始', todo, 'todo'],
    ['进行中', doing, 'doing'],
    ['待验收', review, 'review'],
    ['已完成', done, 'done'],
    ['受阻', blocked, 'blocked'],
  ].filter(([, count]) => count > 0);
  const distLabel = `任务状态分布：${dist.map(([label, count]) => `${label} ${count} 项`).join('，') || '暂无任务'}`;
  const distTrack = dist.map(([label, count, tone]) => `<i class="seg-${tone}" style="width:${pctOf(count)}%" title="${label} ${count} 项"></i>`).join('');

  const overdueTone = overdue > 0 ? 'danger' : 'success';
  const rateTone = total === 0 ? 'accent' : rate >= 75 ? 'success' : rate >= 40 ? 'accent' : 'warning';
  const rateRingTone = rateTone === 'success' ? 'success' : rateTone === 'warning' ? 'warning' : 'accent';
  const reviewSub = review > 0
    ? `等待验收确认 · 占全部 ${pctOf(review)}%`
    : '暂无待验收任务，交付链路顺畅';
  const overdueSub = overdue > 0
    ? `最久已逾期 ${maxOverdueDays} 天 · 建议优先处理`
    : '没有逾期任务 · 交付节奏健康';
  const doingSub = doing > 0 ? `占全部任务的 ${pctOf(doing)}% · 当前主力` : '暂无进行中的任务';
  const totalSub = total > 0
    ? `待开始 ${todo} · 受阻 ${blocked} · 覆盖 ${vehiclesInUse} 台车辆`
    : '还没有任务，先创建第一项';

  return `<section class="prog-kpis" aria-label="任务关键指标">
    <div class="prog-kpi card is-accent">
      <div class="prog-kpi-head"><span class="prog-kpi-ico">${icon('kanban', 15)}</span><span class="prog-kpi-label">任务总数</span></div>
      <div class="prog-kpi-value">${total}<small>项</small></div>
      <div class="prog-kpi-sub" title="${escapeHTML(totalSub)}">${escapeHTML(totalSub)}</div>
      <div class="prog-kpi-track prog-dist" role="img" aria-label="${escapeHTML(distLabel)}">${distTrack}</div>
    </div>
    <div class="prog-kpi card is-accent">
      <div class="prog-kpi-head"><span class="prog-kpi-ico">${icon('activity', 15)}</span><span class="prog-kpi-label">进行中</span></div>
      <div class="prog-kpi-value">${doing}<small>项</small></div>
      <div class="prog-kpi-sub">${escapeHTML(doingSub)}</div>
      <div class="prog-kpi-track">${kpiTrackHTML(pctOf(doing))}</div>
    </div>
    <div class="prog-kpi card is-warning">
      <div class="prog-kpi-head"><span class="prog-kpi-ico">${icon('shield', 15)}</span><span class="prog-kpi-label">待验收</span></div>
      <div class="prog-kpi-value">${review}<small>项</small></div>
      <div class="prog-kpi-sub">${escapeHTML(reviewSub)}</div>
      <div class="prog-kpi-track">${kpiTrackHTML(pctOf(review))}</div>
    </div>
    <div class="prog-kpi card is-${overdueTone}">
      <div class="prog-kpi-head"><span class="prog-kpi-ico">${icon(overdue > 0 ? 'alert' : 'shield', 15)}</span><span class="prog-kpi-label">逾期风险</span></div>
      <div class="prog-kpi-value">${overdue}<small>项</small></div>
      <div class="prog-kpi-sub" title="未完成且截止日早于今天的任务">${escapeHTML(overdueSub)}</div>
      <div class="prog-kpi-track">${kpiTrackHTML(pctOf(overdue))}</div>
    </div>
    <div class="prog-kpi card prog-kpi-rate is-${rateTone}">
      <div class="prog-kpi-rate-copy">
        <div class="prog-kpi-head"><span class="prog-kpi-ico">${icon('trendingUp', 15)}</span><span class="prog-kpi-label">整体完成率</span></div>
        <div class="prog-kpi-rate-sub"><b>${done}</b><span>/ ${total} 项已完成</span></div>
        <div class="prog-kpi-sub">${total ? (done === total ? '全部任务已完成，准备验收收官' : `还有 ${total - done} 项待推进`) : '创建任务后开始追踪'}</div>
      </div>
      ${ringHTML(rate, { size: 70, stroke: 7, tone: rateRingTone, ariaLabel: `整体完成率 ${rate}%` })}
      <div class="prog-kpi-track">${kpiTrackHTML(rate)}</div>
    </div>
  </section>`;
}

/* --------------------------------------------------------------------------
   Visual pulse · status donut + group bars
   -------------------------------------------------------------------------- */

function pulseTagsHTML() {
  const tags = [];
  if (ui.status) {
    tags.push(`<button type="button" class="tag accent prog-pulse-tag" data-action="remove-filter" data-remove-filter="status" title="移除状态筛选" aria-label="移除状态筛选：${escapeHTML(ui.status)}">状态：${escapeHTML(ui.status)}${icon('close', 10)}</button>`);
  }
  if (ui.group) {
    tags.push(`<button type="button" class="tag violet prog-pulse-tag" data-action="remove-filter" data-remove-filter="group" title="移除组别筛选" aria-label="移除组别筛选：${escapeHTML(ui.group)}">组别：${escapeHTML(ui.group)}${icon('close', 10)}</button>`);
  }
  return tags.length ? `<span class="prog-pulse-tags">${tags.join('')}</span>` : '';
}

function pulseHTML(ctx) {
  const tasks = ctx.data.tasks || [];
  const total = tasks.length;
  const statusCounts = Object.fromEntries(TASK_STATUSES.map((status) => [status, 0]));
  const groupTotal = Object.fromEntries(GROUPS.map((group) => [group, 0]));
  const groupActive = Object.fromEntries(GROUPS.map((group) => [group, 0]));
  for (const task of tasks) {
    if (statusCounts[task.status] !== undefined) statusCounts[task.status] += 1;
    const group = taskGroup(task);
    if (groupTotal[group] !== undefined) {
      groupTotal[group] += 1;
      if (task.status === '进行中' || task.status === '待验收' || task.status === '受阻') groupActive[group] += 1;
    }
  }
  const mode = ui.statusChartMode === 'pie' ? 'pie' : 'donut';
  const statusSlices = TASK_STATUSES.map((status) => {
    const count = statusCounts[status];
    const pct = total ? Math.round((count / total) * 100) : 0;
    return {
      key: status,
      label: status,
      value: count,
      color: STATUS_CHART_COLORS[status],
      legendValue: `${count} 项`,
      tip: `${status}|${count} 项 · 占比 ${pct}%`,
      ariaLabel: `${status} ${count} 项`,
    };
  });
  const donut = donutSVG({
    slices: statusSlices,
    size: 176,
    thickness: 22,
    mode,
    activeKey: ui.status,
    centerValue: String(total),
    centerLabel: '任务总数',
    emptyText: '暂无任务状态数据',
    ariaLabel: `任务状态分布${mode === 'pie' ? '饼图' : '环形图'}`,
  });
  const statusLegend = legendHTML(statusSlices, { activeKey: ui.status });

  const groupDefs = GROUPS.map((group) => ({ key: group, label: group }));
  const groupSeries = [
    {
      key: 'total',
      label: '全部任务',
      color: 'var(--accent)',
      values: GROUPS.map((group) => groupTotal[group]),
      format: (value) => `${Math.round(value)} 项`,
    },
    {
      key: 'active',
      label: '在办任务',
      color: 'var(--violet)',
      values: GROUPS.map((group) => groupActive[group]),
      format: (value) => `${Math.round(value)} 项`,
    },
  ];
  const groupBars = barsSVG({
    groups: total ? groupDefs : [],
    series: total ? groupSeries : [],
    compact: true,
    interactive: true,
    activeKey: ui.group,
    axisFormat: (value) => String(Math.round(value)),
    emptyText: '暂无组别任务数据',
    ariaLabel: '五组任务分布柱状图',
  });

  const toggleLabel = ui.pulseCollapsed ? '展开' : '收起';
  const toggleIconClass = ui.pulseCollapsed ? '' : 'is-open';
  const toggleHTML = `<button type="button" class="btn ghost sm prog-pulse-toggle" data-action="toggle-pulse" aria-expanded="${!ui.pulseCollapsed}" title="${ui.pulseCollapsed ? '展开可视化脉冲' : '收起可视化脉冲'}">${icon('chevronDown', 13, toggleIconClass)}<span>${toggleLabel}</span></button>`;

  const cards = ui.pulseCollapsed ? '' : `<div class="prog-pulse-grid widget-grid">
    <article class="viz-card prog-pulse-card" data-span="5" data-viz-scope="prog-status">
      <div class="viz-card-head">
        <div class="prog-viz-heading">
          <div class="prog-viz-title">${icon('pieChart', 14)}任务状态分布</div>
          <div class="prog-viz-sub">点击扇区或图例筛选状态，再次点击清除</div>
        </div>
        <div class="segmented prog-chart-mode" role="group" aria-label="切换状态图表形态">
          <button type="button" class="seg-btn ${mode === 'donut' ? 'active' : ''}" data-chart-mode="status" data-mode="donut" aria-pressed="${mode === 'donut'}">环形</button>
          <button type="button" class="seg-btn ${mode === 'pie' ? 'active' : ''}" data-chart-mode="status" data-mode="pie" aria-pressed="${mode === 'pie'}">饼图</button>
        </div>
      </div>
      <div class="prog-viz-donut">${donut}</div>
      ${statusLegend}
    </article>
    <article class="viz-card prog-pulse-card" data-span="7" data-viz-scope="prog-groups">
      <div class="viz-card-head">
        <div class="prog-viz-heading">
          <div class="prog-viz-title">${icon('barChart', 14)}五组任务分布</div>
          <div class="prog-viz-sub">点击组别柱切换组别筛选，再次点击清除</div>
        </div>
        ${barsLegendHTML(groupSeries)}
      </div>
      <div class="prog-viz-bars">${groupBars}</div>
    </article>
  </div>`;

  return `<section class="prog-pulse" aria-label="进度可视化脉冲">
    <div class="prog-pulse-head">
      <div class="prog-pulse-heading">${icon('activity', 15)}<span>进度脉冲</span><em>图表与筛选双向联动</em></div>
      ${pulseTagsHTML()}
      ${toggleHTML}
    </div>
    ${cards}
  </section>`;
}

/* --------------------------------------------------------------------------
   Toolbar
   -------------------------------------------------------------------------- */

function optionsHTML(items, current) {
  return items.map((item) => `<option value="${escapeHTML(item.value)}"${String(item.value) === String(current) ? ' selected' : ''}>${escapeHTML(item.label)}</option>`).join('');
}

function tokenHTML(key, label) {
  return `<button type="button" class="prog-token" data-action="remove-filter" data-remove-filter="${escapeHTML(key)}" aria-label="移除筛选：${escapeHTML(label)}">${escapeHTML(label)}${icon('close', 10)}</button>`;
}

function resultLineHTML(ctx) {
  const total = (ctx.data.tasks || []).length;
  const shown = computeFiltered(ctx).length;
  const tokens = [];
  if (ui.q.trim()) tokens.push(tokenHTML('q', `搜索：${truncate(ui.q.trim(), 12)}`));
  if (ui.group) tokens.push(tokenHTML('group', `组别：${ui.group}`));
  if (ui.vehicle) {
    const vehicle = (ctx.data.vehicles || []).find((item) => item.id === ui.vehicle);
    tokens.push(tokenHTML('vehicle', `车辆：${vehicle?.name || '已选车辆'}`));
  }
  if (ui.owner) {
    const owner = (ctx.data.members || []).find((item) => item.id === ui.owner);
    tokens.push(tokenHTML('owner', `负责人：${owner?.name || '已选负责人'}`));
  }
  if (ui.status) tokens.push(tokenHTML('status', `状态：${ui.status}`));
  if (ui.overdue) tokens.push(tokenHTML('overdue', '只看逾期'));
  if (ui.high) tokens.push(tokenHTML('high', '只看高优'));
  const countLine = hasFilters()
    ? `筛选出 <b>${shown}</b> / ${total} 项任务`
    : `共 <b>${total}</b> 项任务`;
  return `<span class="prog-result-count">${countLine}</span>${tokens.length ? `<span class="prog-tokens">${tokens.join('')}</span>` : ''}`;
}

function metaLineHTML() {
  const hint = ui.view === 'board'
    ? `<span class="prog-hint">${icon('drag', 13)}拖拽卡片到其它列即可更新状态</span>`
    : `<span class="prog-hint">${icon('info', 13)}点击表头排序 · 状态下拉可快速切换</span>`;
  return `${hint}<button type="button" class="btn ghost sm prog-reset" data-action="reset-filters" ${hasFilters() ? '' : 'hidden'}>${icon('rotate', 13)}重置筛选</button>`;
}

function toolbarHTML(ctx) {
  const tasks = ctx.data.tasks || [];
  const vehicles = ctx.summary.vehicles || ctx.data.vehicles || [];
  const members = ctx.summary.members || ctx.data.members || [];
  const vehicleCounts = new Map();
  const groupCounts = new Map();
  const ownerCounts = new Map();
  for (const task of tasks) {
    if (task.vehicleId) vehicleCounts.set(task.vehicleId, (vehicleCounts.get(task.vehicleId) || 0) + 1);
    const group = taskGroup(task);
    if (group) groupCounts.set(group, (groupCounts.get(group) || 0) + 1);
    for (const id of assigneesOf(task)) ownerCounts.set(id, (ownerCounts.get(id) || 0) + 1);
  }
  const vehicleOptions = [
    { value: '', label: '全部车辆' },
    ...vehicles.map((vehicle) => ({
      value: vehicle.id,
      label: `${vehicle.name}${vehicle.code ? ` · ${vehicle.code}` : ''}（${vehicleCounts.get(vehicle.id) || 0}）`,
    })),
  ];
  const groupOptions = [
    { value: '', label: '全部组别' },
    ...GROUPS.map((group) => ({ value: group, label: `${group}（${groupCounts.get(group) || 0}）` })),
  ];
  const ownerOptions = [
    { value: '', label: '全部负责人' },
    ...members.map((member) => ({
      value: member.id,
      label: `${member.name}${member.status && member.status !== '在队' ? ` · ${member.status}` : ''}（${ownerCounts.get(member.id) || 0}）`,
    })),
  ];
  const overdueCount = tasks.filter(isOverdue).length;
  const highCount = tasks.filter((task) => task.priority === '高').length;

  return `<section class="prog-toolbar card" aria-label="任务筛选与视图">
    <div class="prog-toolbar-main">
      <div class="segmented prog-view-seg" role="tablist" aria-label="切换任务视图">
        <button type="button" class="seg-btn ${ui.view === 'board' ? 'active' : ''}" data-action="set-view" data-view="board" role="tab" aria-selected="${ui.view === 'board'}">${icon('kanban', 14)}看板</button>
        <button type="button" class="seg-btn ${ui.view === 'list' ? 'active' : ''}" data-action="set-view" data-view="list" role="tab" aria-selected="${ui.view === 'list'}">${icon('list', 14)}列表</button>
      </div>
      <div class="search-field prog-search ${ui.q ? 'has-value' : ''}">
        ${icon('search', 15)}
        <input id="prog-search" class="input" type="search" placeholder="搜索任务、车辆、负责人…" value="${escapeHTML(ui.q)}" maxlength="80" autocomplete="off" spellcheck="false" aria-label="搜索任务">
        <button type="button" class="prog-search-clear" data-action="clear-search" aria-label="清空搜索" ${ui.q ? '' : 'hidden'}>${icon('close', 12)}</button>
      </div>
      <span class="prog-select-wrap" title="按关联车辆筛选">${icon('car', 14)}<select class="select prog-filter is-vehicle" data-filter="vehicle" aria-label="按车辆筛选">${optionsHTML(vehicleOptions, ui.vehicle)}</select></span>
      <span class="prog-select-wrap" title="按组别筛选">${icon('layers', 14)}<select class="select prog-filter is-group" data-filter="group" aria-label="按组别筛选">${optionsHTML(groupOptions, ui.group)}</select></span>
      <span class="prog-select-wrap" title="按负责人筛选">${icon('users', 14)}<select class="select prog-filter is-owner" data-filter="owner" aria-label="按负责人筛选">${optionsHTML(ownerOptions, ui.owner)}</select></span>
      <div class="prog-toolbar-spacer"></div>
      <div class="prog-chips">
        <button type="button" class="chip prog-toggle ${ui.overdue ? 'active' : ''}" data-action="toggle-filter" data-toggle="overdue" aria-pressed="${ui.overdue}" title="只看未完成且已过截止日的任务">${icon('alert', 13)}<span>逾期</span><b>${overdueCount}</b></button>
        <button type="button" class="chip prog-toggle ${ui.high ? 'active' : ''}" data-action="toggle-filter" data-toggle="high" aria-pressed="${ui.high}" title="只看优先级为「高」的任务">${icon('flag', 13)}<span>高优</span><b>${highCount}</b></button>
      </div>
    </div>
    <div class="prog-toolbar-foot">
      <div class="prog-result" id="prog-result-line">${resultLineHTML(ctx)}</div>
      <div class="prog-toolbar-meta" id="prog-toolbar-meta">${metaLineHTML()}</div>
    </div>
  </section>`;
}

/* --------------------------------------------------------------------------
   Board view
   -------------------------------------------------------------------------- */

function taskCardHTML(task, ctx) {
  const owner = ownerOf(ctx, task);
  const vehicle = vehicleOf(ctx, task);
  const meta = statusMeta(task);
  const cat = categoryMetaFor(task);
  const overdue = isOverdue(task);
  const progress = clamp(round(num(task.progress)), 0, 100);
  const barTone = overdue ? 'danger' : BAR_TONE[task.status] || '';
  const ownerHTML = owner
    ? `<span class="prog-owner">${avatarHTML(owner.name, { size: 'sm' })}<span>${escapeHTML(owner.name)}</span></span>`
    : `<span class="prog-owner prog-owner-empty">${icon('users', 12)}${task.ownerId ? '未分配' : '待认领'}</span>`;
  const vehicleHTML = vehicle
    ? `${icon('car', 12)}<span>${escapeHTML(vehicle.name)}</span>${vehicle.code ? `<em>${escapeHTML(vehicle.code)}</em>` : ''}`
    : `${icon('layers', 12)}<span>公共任务</span>`;

  return `<article class="prog-card c-${cat.key} ${overdue ? 'is-overdue' : ''} ${task.status === '已完成' ? 'is-done' : ''}" draggable="true" data-action="open-task" data-task-id="${escapeHTML(task.id)}" tabindex="0" role="button" aria-label="${escapeHTML(task.title || '未命名任务')}，${escapeHTML(task.status || '未设置')}，完成度 ${progress}%">
    <div class="prog-card-top">
      ${categoryBadgeHTML(task)}
      <span class="prog-card-top-right">
        ${priorityHTML(task)}
        <span class="prog-drag-grip" aria-hidden="true">${icon('drag', 13)}</span>
      </span>
    </div>
    <h3 class="prog-card-title">${escapeHTML(task.title || '未命名任务')}</h3>
    <div class="prog-card-veh">${vehicleHTML}</div>
    <div class="prog-card-progress">
      <div class="prog-card-progress-head"><span>完成度</span>${progressStepHTML(task)}</div>
      ${progressHTML(progress, { tone: barTone, size: 'thin', label: `${task.title || '任务'} 完成度` })}
    </div>
    <div class="prog-card-foot">
      ${ownerHTML}
      ${dueBadgeHTML(task)}
    </div>
  </article>`;
}

function columnHTML(status, list, ctx) {
  const meta = STATUS_META[status];
  const avg = list.length ? round(mean(list, (task) => num(task.progress))) : 0;
  const cards = sortBoardTasks(list).map((task) => taskCardHTML(task, ctx)).join('');
  const empty = `<div class="prog-col-empty">${icon(meta.icon, 19)}<span>暂无「${escapeHTML(status)}」任务</span><small>${status === '已完成' ? '把任务拖到这里，会自动设为 100%' : '拖拽卡片到此列即可更新状态'}</small></div>`;
  return `<section class="prog-col tone-${meta.tone}" data-drop-status="${escapeHTML(status)}" aria-label="${escapeHTML(status)}列，${list.length} 项任务">
    <header class="prog-col-head">
      <div class="prog-col-top">
        <span class="prog-col-glyph">${icon(meta.icon, 14)}</span>
        <h2 class="prog-col-title">${escapeHTML(status)}</h2>
        <span class="prog-col-count">${list.length}</span>
        <span class="prog-col-avg" title="该列任务平均完成度">均值 <b>${avg}%</b></span>
      </div>
      <div class="prog-col-track" aria-hidden="true"><i style="width:${avg}%"></i></div>
    </header>
    <div class="prog-col-drop" aria-hidden="true">${icon('arrowRight', 13)}释放，切换为「${escapeHTML(status)}」</div>
    <div class="prog-col-body">${cards || empty}</div>
    <button type="button" class="prog-col-add" data-action="add-task" data-status="${escapeHTML(status)}">${icon('plus', 13)}添加任务</button>
  </section>`;
}

function boardHTML(tasks, ctx) {
  const buckets = new Map(TASK_STATUSES.map((status) => [status, []]));
  for (const task of tasks) {
    const bucket = buckets.get(task.status) || buckets.get('待开始');
    bucket.push(task);
  }
  return `<div class="prog-board-scroll"><div class="prog-board" aria-label="任务看板">${TASK_STATUSES.map((status) => columnHTML(status, buckets.get(status) || [], ctx)).join('')}</div></div>`;
}

/* --------------------------------------------------------------------------
   List view
   -------------------------------------------------------------------------- */

function statusSelectHTML(task) {
  const meta = statusMeta(task);
  return `<select class="select prog-status-select tone-${meta.tone}" data-quick-status="${escapeHTML(task.id)}" aria-label="快速更新「${escapeHTML(task.title || '任务')}」的状态">${TASK_STATUSES.map((status) => `<option value="${escapeHTML(status)}"${status === task.status ? ' selected' : ''}>${escapeHTML(status)}</option>`).join('')}</select>`;
}

function sortButtonHTML(key, label) {
  const active = ui.sortKey === key;
  const ariaSort = active ? (ui.sortDir === 'asc' ? 'ascending' : 'descending') : 'none';
  const iconClass = `prog-sort-ico${active ? (ui.sortDir === 'asc' ? ' is-asc' : ' is-desc') : ''}`;
  return { ariaSort, html: `<button type="button" class="prog-sort-btn ${active ? 'active' : ''}" data-action="sort" data-sort="${escapeHTML(key)}" title="按${escapeHTML(label)}排序">${escapeHTML(label)}${icon('chevronDown', 12, iconClass)}</button>` };
}

function taskRowHTML(task, ctx) {
  const owner = ownerOf(ctx, task);
  const vehicle = vehicleOf(ctx, task);
  const overdue = isOverdue(task);
  const progress = clamp(round(num(task.progress)), 0, 100);
  const barTone = overdue ? 'danger' : BAR_TONE[task.status] || '';
  const ownerHTML = owner
    ? `<span class="prog-owner">${avatarHTML(owner.name, { size: 'sm' })}<span>${escapeHTML(owner.name)}</span></span>`
    : `<span class="prog-owner prog-owner-empty">${icon('users', 12)}${task.ownerId ? '未分配' : '待认领'}</span>`;
  const vehicleHTML = vehicle
    ? `<span class="prog-veh-tag"><span class="prog-veh-code">${escapeHTML(vehicle.code || '—')}</span>${escapeHTML(vehicle.name)}</span>`
    : '<span class="dim">公共任务</span>';
  const desc = task.description
    ? `<span class="prog-row-desc" title="${escapeHTML(task.description)}">${escapeHTML(task.description)}</span>`
    : '';
  return `<tr class="prog-row ${overdue ? 'is-overdue' : ''} ${task.status === '已完成' ? 'is-done' : ''}" data-action="open-task" data-task-id="${escapeHTML(task.id)}" tabindex="0">
    <td class="prog-cell-task">
      <div class="prog-row-title">${escapeHTML(task.title || '未命名任务')}</div>
      <div class="prog-row-sub">${priorityHTML(task)}${desc}</div>
    </td>
    <td>${vehicleHTML}</td>
    <td>${categoryBadgeHTML(task)}</td>
    <td>${ownerHTML}</td>
    <td>${statusSelectHTML(task)}</td>
    <td><div class="prog-list-progress">${progressStepHTML(task, true)}${progressHTML(progress, { tone: barTone, size: 'thin', label: `${task.title || '任务'} 完成度` })}</div></td>
    <td>${dueCellHTML(task)}</td>
    <td class="td-actions">
      <button type="button" class="icon-btn sm" data-action="edit-task" data-id="${escapeHTML(task.id)}" title="编辑任务" aria-label="编辑 ${escapeHTML(task.title || '任务')}">${icon('edit', 14)}</button>
      <button type="button" class="icon-btn sm prog-del-btn" data-action="delete-task" data-id="${escapeHTML(task.id)}" title="删除任务" aria-label="删除 ${escapeHTML(task.title || '任务')}">${icon('trash', 14)}</button>
    </td>
  </tr>`;
}

function listHTML(tasks, ctx) {
  const titleSort = sortButtonHTML('title', '任务');
  const progressSort = sortButtonHTML('progress', '进度');
  const dueSort = sortButtonHTML('due', '截止');
  return `<div class="prog-list card">
    <div class="table-wrap prog-table-wrap">
      <table class="table prog-table">
        <thead>
          <tr>
            <th aria-sort="${titleSort.ariaSort}">${titleSort.html}</th>
            <th>车辆</th>
            <th>组别</th>
            <th>负责人</th>
            <th>状态</th>
            <th aria-sort="${progressSort.ariaSort}">${progressSort.html}</th>
            <th aria-sort="${dueSort.ariaSort}">${dueSort.html}</th>
            <th class="td-actions">操作</th>
          </tr>
        </thead>
        <tbody>${tasks.map((task) => taskRowHTML(task, ctx)).join('')}</tbody>
      </table>
    </div>
  </div>`;
}

/* --------------------------------------------------------------------------
   Empty states & result router
   -------------------------------------------------------------------------- */

function emptyStateHTML(ctx) {
  const total = (ctx.data.tasks || []).length;
  if (!total) {
    return `<div class="card prog-empty-state">${emptyHTML({
      iconName: 'kanban',
      title: '还没有任务',
      text: '创建第一项任务，把它拖入交付节奏；也可以先补全车辆与队员，再回来分配负责人。',
      action: `<button class="btn primary" type="button" data-action="add-task">${icon('plus', 15)}新增第一项任务</button>`,
    })}</div>`;
  }
  return `<div class="card prog-empty-state">${emptyHTML({
    iconName: 'search',
    title: '没有符合筛选的任务',
    text: '换一个关键词，或移除部分筛选条件；也可以直接新建一项任务。',
    action: `<div class="prog-empty-actions"><button class="btn subtle" type="button" data-action="reset-filters">${icon('rotate', 14)}清除筛选</button><button class="btn primary" type="button" data-action="add-task">${icon('plus', 14)}新增任务</button></div>`,
  })}</div>`;
}

function resultsInner(ctx) {
  const all = ctx.data.tasks || [];
  if (!all.length) return emptyStateHTML(ctx);
  const filtered = computeFiltered(ctx);
  if (!filtered.length) return emptyStateHTML(ctx);
  if (ui.view === 'list') return listHTML(sortListTasks(filtered), ctx);
  return boardHTML(filtered, ctx);
}

/* --------------------------------------------------------------------------
   Task detail modal
   -------------------------------------------------------------------------- */

function taskDetailHTML(task, ctx) {
  const owner = ownerOf(ctx, task);
  const vehicle = vehicleOf(ctx, task);
  const meta = statusMeta(task);
  const overdue = isOverdue(task);
  const due = dueInfo(task);
  const progress = clamp(round(num(task.progress)), 0, 100);
  const barTone = overdue ? 'danger' : BAR_TONE[task.status] || '';
  const dueTone = due.tone === 'danger' ? 'danger' : due.tone === 'warning' ? 'warning' : 'neutral';
  const ownerHTML = owner
    ? `<button type="button" class="prog-detail-owner" data-detail-action="view-owner" title="查看 ${escapeHTML(owner.name)} 的队员详情">${avatarHTML(owner.name, { size: 'sm' })}<span>${escapeHTML(owner.name)}</span><small>${escapeHTML(owner.role || owner.group || '')}</small>${icon('arrowUpRight', 12)}</button>`
    : `<span class="prog-owner-empty">${icon('users', 12)}${task.ownerId ? '未分配（原负责人已移除）' : '待认领'}</span>`;

  return `<div class="prog-detail">
    <div class="prog-detail-banner tone-${overdue ? 'danger' : meta.tone}">
      <div class="prog-detail-banner-main">
        <div class="prog-detail-statusline">
          ${statusBadge(task.status)}
          ${categoryBadgeHTML(task)}
          ${priorityHTML(task)}
          ${overdue ? `<span class="badge danger">${icon('alert', 11)}${escapeHTML(due.rel)}</span>` : ''}
        </div>
        <div class="prog-detail-progress-head"><span>完成度</span><b>${progress}<small>%</small></b></div>
        ${progressHTML(progress, { tone: barTone, size: 'thick', label: `${task.title || '任务'} 完成度` })}
      </div>
      <div class="prog-detail-banner-ico">${icon(meta.icon, 22)}</div>
    </div>

    <dl class="prog-detail-grid">
      <div class="prog-detail-cell">
        <dt>${icon('users', 13)}负责人</dt>
        <dd>${ownerHTML}</dd>
      </div>
      <div class="prog-detail-cell">
        <dt>${icon('calendar', 13)}截止日期</dt>
        <dd><span class="prog-detail-date">${task.dueDate ? escapeHTML(fmtDate(task.dueDate, { year: true })) : '未设截止'}</span>${task.dueDate && task.status !== '已完成' ? `<span class="badge ${dueTone}">${escapeHTML(due.rel)}</span>` : ''}</dd>
      </div>
      <div class="prog-detail-cell">
        <dt>${icon('car', 13)}关联车辆</dt>
        <dd>${vehicle ? `<span class="prog-veh-tag"><span class="prog-veh-code">${escapeHTML(vehicle.code || '—')}</span>${escapeHTML(vehicle.name)}</span>` : '<span class="dim">公共任务 · 不关联车辆</span>'}</dd>
      </div>
      <div class="prog-detail-cell">
        <dt>${icon('layers', 13)}组别</dt>
        <dd>${categoryBadgeHTML(task)}</dd>
      </div>
    </dl>

    ${task.description ? `<div class="prog-detail-desc"><div class="prog-detail-label">${icon('file', 13)}验收标准 / 备注</div><p>${escapeHTML(task.description)}</p></div>` : ''}

    <div class="prog-detail-quick">
      <div class="prog-detail-label">${icon('activity', 13)}快速更新状态</div>
      <div class="prog-status-picker" role="group" aria-label="快速更新任务状态">
        ${TASK_STATUSES.map((status) => `<button type="button" class="prog-status-opt tone-${STATUS_META[status].tone} ${status === task.status ? 'active' : ''}" data-modal-status="${escapeHTML(status)}" aria-pressed="${status === task.status}">${icon(STATUS_META[status].icon, 13)}<span>${escapeHTML(status)}</span></button>`).join('')}
      </div>
      <p class="prog-detail-tip">${icon('info', 12)} 切到「已完成」会把完成度设为 100%；从「已完成」拖出时保留当前完成度。</p>
    </div>
  </div>`;
}

/* --------------------------------------------------------------------------
   Page render
   -------------------------------------------------------------------------- */

export async function render(root, ctx) {
  const query = ctx.route?.query || {};
  if (STATE_KEYS.some((key) => Object.prototype.hasOwnProperty.call(query, key))) applyQuery(query);
  sanitize(ctx);

  root.innerHTML = `<div class="prog-page">
    ${pageHead({
      eyebrow: 'TRACKING',
      title: '进度跟踪',
      subtitle: '从待开始到验收完成，把每一项研发任务放在同一条交付线上。拖拽卡片即可改变状态，逾期与高优一目了然。',
      actions: `<button class="btn subtle" type="button" data-import-target="tasks">${icon('upload', 15)}导入任务表格</button><button class="btn primary prog-add-btn" type="button" data-action="add-task">${icon('plus', 15)}新增任务</button>`,
    })}
    ${kpisHTML(ctx)}
    <div class="prog-pulse-host" id="prog-pulse-host">${pulseHTML(ctx)}</div>
    ${toolbarHTML(ctx)}
    <div class="prog-results" id="prog-results">${resultsInner(ctx)}</div>
  </div>`;

  syncHash();

  const pulseHost = root.querySelector('#prog-pulse-host');
  const resultsEl = root.querySelector('#prog-results');
  let dragging = null;
  let statusBusy = false;
  let unbindCharts = () => {};
  let dragLockedCard = null;
  const busyTasks = new Set();

  /* ---------------- Visual pulse charts ---------------- */

  function handleVizSelect(scope, key) {
    if (scope === 'prog-status') {
      if (!TASK_STATUSES.includes(key)) return;
      ui.status = ui.status === key ? '' : key;
    } else if (scope === 'prog-groups') {
      if (!GROUPS.includes(key)) return;
      ui.group = ui.group === key ? '' : key;
    } else {
      return;
    }
    syncHash();
    syncControls();
    updateDynamic();
  }

  function bindCharts() {
    unbindCharts();
    const cleanups = [];
    root.querySelectorAll('[data-viz-scope]').forEach((scope) => {
      const cleanup = bindChartInteractions(scope, {
        onSelect: (key) => handleVizSelect(scope.dataset.vizScope || '', key),
      });
      if (typeof cleanup === 'function') cleanups.push(cleanup);
    });
    unbindCharts = () => {
      for (const cleanup of cleanups.splice(0)) {
        try { cleanup(); } catch (_) { /* 忽略清理异常 */ }
      }
    };
  }

  function refreshPulse() {
    if (!pulseHost || !pulseHost.isConnected) return;
    pulseHost.innerHTML = pulseHTML(ctx);
    bindCharts();
  }

  /* ---------------- Status mutation ---------------- */

  async function applyStatusChange(taskId, nextStatus) {
    const task = findTask(ctx, taskId);
    if (!task) throw new Error('任务不存在或已被删除');
    if (task.status === nextStatus) return null;
    const payload = { ...task, status: nextStatus };
    if (nextStatus === '已完成') payload.progress = 100;
    await saveRecord('tasks', task.id, payload);
    return { task, from: task.status, to: nextStatus };
  }

  function announceStatus(res) {
    if (!res) return;
    const title = truncate(res.task.title || '任务', 16);
    const flow = res.from && res.from !== res.to ? `${res.from} → ${res.to}` : res.to;
    toast(`「${title}」状态已更新：${flow}${res.to === '已完成' ? '，完成度设为 100%' : ''}`, 'success');
  }

  function setTaskBusy(taskId, busy) {
    root.querySelectorAll('[data-task-id], [data-quick-status]').forEach((el) => {
      const id = el.dataset.taskId || el.dataset.quickStatus;
      if (id !== taskId) return;
      el.classList.toggle('is-saving', busy);
      if (busy) el.setAttribute('aria-busy', 'true');
      else el.removeAttribute('aria-busy');
    });
  }

  async function confirmDeleteTask(taskId) {
    const task = findTask(ctx, taskId);
    if (!task) {
      toast('任务不存在或已被删除', 'warning');
      return;
    }
    const title = truncate(task.title || '未命名任务', 20);
    const ok = await confirmDialog({
      title: `删除任务「${title}」？`,
      message: '删除后，该任务会从看板、列表与队员统计中移除；关联的车辆与队员不会被删除。此操作无法在界面中撤销。',
      confirmText: '删除任务',
      iconName: 'trash',
    });
    if (!ok) return;
    try {
      await deleteRecord('tasks', taskId);
      toast(`已删除任务「${title}」`, 'success');
    } catch (error) {
      toast(error?.message || '删除任务失败', 'error');
    }
  }

  /* ---------------- Task detail modal ---------------- */

  function openTaskDetail(taskId) {
    const task = findTask(ctx, taskId);
    if (!task) {
      toast('任务不存在或已被删除', 'warning');
      return;
    }
    const vehicle = vehicleOf(ctx, task);
    let modal = null;
    modal = openModal({
      title: task.title || '未命名任务',
      subtitle: `${vehicle ? vehicle.name : '公共任务'} · ${taskGroup(task) || '未分组'}`,
      iconName: 'kanban',
      size: 'lg',
      className: 'prog-task-modal',
      body: taskDetailHTML(task, ctx),
      footer: `<button type="button" class="btn ghost prog-detail-delete" data-detail-action="delete">${icon('trash', 14)}删除任务</button><span class="prog-foot-gap"></span><button type="button" class="btn ghost" data-modal-close>关闭</button><button type="button" class="btn primary" data-detail-action="edit">${icon('edit', 14)}编辑任务</button>`,
      onMount(el, close) {
        const statusButtons = [...el.querySelectorAll('[data-modal-status]')];
        statusButtons.forEach((btn) => {
          btn.addEventListener('click', async () => {
            if (statusBusy) return;
            const next = btn.dataset.modalStatus;
            if (!next || next === task.status) return;
            statusBusy = true;
            setTaskBusy(task.id, true);
            statusButtons.forEach((item) => { item.disabled = true; });
            try {
              const res = await applyStatusChange(task.id, next);
              if (modal && modal.isConnected) close();
              announceStatus(res);
            } catch (error) {
              setTaskBusy(task.id, false);
              statusButtons.forEach((item) => { item.disabled = false; });
              toast(error?.message || '状态更新失败', 'error');
            } finally {
              statusBusy = false;
            }
          });
        });
        el.querySelector('[data-detail-action="edit"]')?.addEventListener('click', () => {
          openRecordForm('tasks', { id: task.id });
        });
        el.querySelector('[data-detail-action="delete"]')?.addEventListener('click', () => {
          confirmDeleteTask(task.id);
        });
        el.querySelector('[data-detail-action="view-owner"]')?.addEventListener('click', () => {
          if (modal && modal.isConnected) close();
          window.location.hash = `#/members?focus=${encodeURIComponent(task.ownerId)}`;
        });
      },
    });
  }

  /* ---------------- Toolbar state sync ---------------- */

  function syncControls() {
    root.querySelectorAll('[data-action="set-view"]').forEach((btn) => {
      const active = btn.dataset.view === ui.view;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-selected', String(active));
    });
    root.querySelectorAll('[data-action="toggle-filter"]').forEach((btn) => {
      const active = btn.dataset.toggle === 'overdue' ? ui.overdue : ui.high;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', String(active));
    });
    root.querySelectorAll('select[data-filter]').forEach((select) => {
      const next = ui[select.dataset.filter] || '';
      if (select.value !== next) select.value = next;
    });
    const input = root.querySelector('#prog-search');
    if (input && input.value !== ui.q) input.value = ui.q;
  }

  function syncSearchChrome() {
    const wrap = root.querySelector('.prog-search');
    if (wrap) wrap.classList.toggle('has-value', Boolean(ui.q));
    const clear = root.querySelector('.prog-search-clear');
    if (clear) clear.hidden = !ui.q;
  }

  function updateDynamic() {
    if (!resultsEl.isConnected) return;
    resultsEl.innerHTML = resultsInner(ctx);
    const resultLine = root.querySelector('#prog-result-line');
    if (resultLine) resultLine.innerHTML = resultLineHTML(ctx);
    const meta = root.querySelector('#prog-toolbar-meta');
    if (meta) meta.innerHTML = metaLineHTML();
    syncSearchChrome();
    refreshPulse();
    syncColumnOverflow();
  }

  function syncColumnOverflow() {
    resultsEl.querySelectorAll('.prog-col').forEach((col) => {
      const body = col.querySelector('.prog-col-body');
      if (!body) return;
      const overflow = body.scrollHeight > body.clientHeight + 2;
      col.classList.toggle('has-overflow', overflow);
      col.classList.toggle('at-end', overflow && body.scrollTop + body.clientHeight >= body.scrollHeight - 4);
    });
  }

  function resetFilters() {
    ui.q = '';
    ui.group = '';
    ui.vehicle = '';
    ui.owner = '';
    ui.status = '';
    ui.overdue = false;
    ui.high = false;
    window.clearTimeout(searchTimer);
    searchTimer = 0;
    syncHash();
    syncControls();
    updateDynamic();
  }

  function removeFilter(key) {
    if (key === 'q') ui.q = '';
    else if (key === 'group' || key === 'vehicle' || key === 'owner') ui[key] = '';
    else if (key === 'status') ui.status = '';
    else if (key === 'overdue') ui.overdue = false;
    else if (key === 'high') ui.high = false;
    else return;
    window.clearTimeout(searchTimer);
    searchTimer = 0;
    syncHash();
    syncControls();
    updateDynamic();
  }

  /* ---------------- Quick status (list select) ---------------- */

  async function onQuickStatus(select) {
    const taskId = select.dataset.quickStatus;
    const task = findTask(ctx, taskId);
    const previous = task?.status || '';
    const next = select.value;
    if (!task || !next || next === previous) return;
    if (statusBusy) {
      select.value = previous;
      return;
    }
    statusBusy = true;
    setTaskBusy(taskId, true);
    select.disabled = true;
    select.classList.add('is-saving');
    try {
      const res = await applyStatusChange(taskId, next);
      announceStatus(res);
    } catch (error) {
      toast(error?.message || '状态更新失败', 'error');
      if (select.isConnected) {
        select.value = previous;
        select.disabled = false;
        select.classList.remove('is-saving');
      }
    } finally {
      setTaskBusy(taskId, false);
      statusBusy = false;
    }
  }

  /* ---------------- Quick progress stepper ---------------- */

  async function adjustProgress(taskId, delta, trigger) {
    const task = findTask(ctx, taskId);
    if (!task) {
      toast('任务不存在或已被删除', 'warning');
      return;
    }
    if (busyTasks.has(taskId)) return;
    const current = clamp(round(num(task.progress)), 0, 100);
    const next = clamp(current + delta, 0, 100);
    if (next === current) {
      toast(next === 0 ? '进度已在 0% 起点' : '进度已是 100%', 'info', { duration: 1800 });
      return;
    }
    busyTasks.add(taskId);
    setTaskBusy(taskId, true);
    if (trigger) trigger.disabled = true;
    try {
      await saveRecord('tasks', task.id, { ...task, progress: next });
      toast(`已将「${truncate(task.title || '任务', 16)}」进度调整为 ${next}%`, 'success', { duration: 2200 });
    } catch (error) {
      toast(error?.message || '进度更新失败', 'error');
    } finally {
      busyTasks.delete(taskId);
      setTaskBusy(taskId, false);
      if (trigger && trigger.isConnected) trigger.disabled = false;
    }
  }

  /* ---------------- Drag & drop ---------------- */

  function clearDragUI() {
    dragging = null;
    resultsEl.querySelectorAll('.is-dragging, .is-drop-target').forEach((el) => {
      el.classList.remove('is-dragging', 'is-drop-target');
    });
    resultsEl.querySelector('.prog-board')?.classList.remove('is-dragging-active');
  }

  async function dropStatus(taskId, nextStatus) {
    if (statusBusy) return;
    statusBusy = true;
    setTaskBusy(taskId, true);
    try {
      const res = await applyStatusChange(taskId, nextStatus);
      if (res) {
        const extra = nextStatus === '已完成' ? '，完成度设为 100%' : '';
        const flow = res.from && res.from !== res.to ? `从「${res.from}」移至「${nextStatus}」` : `移至「${nextStatus}」`;
        toast(`已将「${truncate(res.task.title || '任务', 16)}」${flow}${extra}`, 'success');
      }
    } catch (error) {
      toast(error?.message || '状态更新失败', 'error');
    } finally {
      setTaskBusy(taskId, false);
      statusBusy = false;
    }
  }

  resultsEl.addEventListener('pointerdown', (event) => {
    const card = event.target.closest ? event.target.closest('.prog-card') : null;
    if (!card || !resultsEl.contains(card)) return;
    if (!event.target.closest('button, a, input, select, textarea')) return;
    dragLockedCard = card;
    card.draggable = false;
  });

  const releaseDragLock = () => {
    if (!dragLockedCard) return;
    if (dragLockedCard.isConnected) dragLockedCard.draggable = true;
    dragLockedCard = null;
  };
  window.addEventListener('pointerup', releaseDragLock);
  window.addEventListener('pointercancel', releaseDragLock);

  resultsEl.addEventListener('dragstart', (event) => {
    const card = event.target.closest ? event.target.closest('.prog-card') : null;
    if (!card || !resultsEl.contains(card)) return;
    const task = findTask(ctx, card.dataset.taskId);
    if (!task) {
      event.preventDefault();
      return;
    }
    dragging = { id: task.id, from: task.status };
    try {
      event.dataTransfer.effectAllowed = 'move';
      event.dataTransfer.setData('text/plain', task.id);
    } catch (_) {}
    card.classList.add('is-dragging');
    resultsEl.querySelector('.prog-board')?.classList.add('is-dragging-active');
  });

  resultsEl.addEventListener('dragend', () => {
    clearDragUI();
  });

  resultsEl.addEventListener('dragover', (event) => {
    if (!dragging) return;
    const col = event.target.closest ? event.target.closest('.prog-col') : null;
    if (!col || !resultsEl.contains(col)) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
    if (col.dataset.dropStatus === dragging.from) {
      resultsEl.querySelectorAll('.prog-col.is-drop-target').forEach((el) => el.classList.remove('is-drop-target'));
      return;
    }
    resultsEl.querySelectorAll('.prog-col.is-drop-target').forEach((el) => {
      if (el !== col) el.classList.remove('is-drop-target');
    });
    col.classList.add('is-drop-target');
  });

  resultsEl.addEventListener('dragleave', (event) => {
    if (!dragging) return;
    const col = event.target.closest ? event.target.closest('.prog-col') : null;
    if (!col) return;
    if (event.relatedTarget && col.contains(event.relatedTarget)) return;
    col.classList.remove('is-drop-target');
  });

  resultsEl.addEventListener('drop', (event) => {
    if (!dragging) return;
    const col = event.target.closest ? event.target.closest('.prog-col') : null;
    if (!col) return;
    event.preventDefault();
    const { id, from } = dragging;
    const next = col.dataset.dropStatus;
    clearDragUI();
    if (!next || next === from || !TASK_STATUSES.includes(next)) return;
    dropStatus(id, next);
  });

  resultsEl.addEventListener('scroll', (event) => {
    const body = event.target.closest ? event.target.closest('.prog-col-body') : null;
    if (!body) return;
    const col = body.closest('.prog-col');
    if (col) col.classList.toggle('at-end', body.scrollTop + body.clientHeight >= body.scrollHeight - 4);
  }, true);

  /* ---------------- Delegated events ---------------- */

  root.addEventListener('click', (event) => {
    if (event.target.closest('select, input, textarea')) return;
    const chartModeButton = event.target.closest('[data-chart-mode]');
    if (chartModeButton && root.contains(chartModeButton)) {
      const mode = chartModeButton.dataset.mode === 'pie' ? 'pie' : 'donut';
      if (ui.statusChartMode !== mode) {
        ui.statusChartMode = mode;
        refreshPulse();
      }
      return;
    }
    const el = event.target.closest('[data-action]');
    if (!el || !root.contains(el)) return;
    const action = el.dataset.action;

    if (action === 'add-task') {
      const defaults = {
        category: ui.group || '机械',
        vehicleId: ui.vehicle || '',
    ownerId: ui.owner || '',
    assigneeIds: ui.owner ? [ui.owner] : [],
      };
      if (el.dataset.status) defaults.status = el.dataset.status;
      openRecordForm('tasks', { defaults });
    } else if (action === 'adjust-progress') {
      const delta = Number(el.dataset.delta) || 0;
      if (delta) adjustProgress(el.dataset.id || '', delta, el);
    } else if (action === 'toggle-pulse') {
      ui.pulseCollapsed = !ui.pulseCollapsed;
      refreshPulse();
    } else if (action === 'open-task') {
      openTaskDetail(el.dataset.taskId);
    } else if (action === 'edit-task') {
      openRecordForm('tasks', { id: el.dataset.id });
    } else if (action === 'delete-task') {
      confirmDeleteTask(el.dataset.id);
    } else if (action === 'set-view') {
      const next = el.dataset.view === 'list' ? 'list' : 'board';
      if (next === ui.view) return;
      ui.view = next;
      syncHash();
      syncControls();
      updateDynamic();
    } else if (action === 'toggle-filter') {
      const key = el.dataset.toggle === 'high' ? 'high' : 'overdue';
      ui[key] = !ui[key];
      syncHash();
      syncControls();
      updateDynamic();
    } else if (action === 'sort') {
      const key = el.dataset.sort;
      if (!SORT_KEYS.includes(key)) return;
      if (ui.sortKey === key) ui.sortDir = ui.sortDir === 'asc' ? 'desc' : 'asc';
      else {
        ui.sortKey = key;
        ui.sortDir = SORT_DEFAULTS[key];
      }
      syncHash();
      updateDynamic();
    } else if (action === 'reset-filters') {
      resetFilters();
    } else if (action === 'clear-search') {
      window.clearTimeout(searchTimer);
      searchTimer = 0;
      ui.q = '';
      syncHash();
      syncControls();
      updateDynamic();
      root.querySelector('#prog-search')?.focus();
    } else if (action === 'remove-filter') {
      removeFilter(el.dataset.removeFilter);
    }
  });

  root.addEventListener('change', (event) => {
    const target = event.target;
    if (target.matches('select[data-filter]')) {
      const key = target.dataset.filter;
      if (key !== 'group' && key !== 'vehicle' && key !== 'owner') return;
      ui[key] = target.value;
      syncHash();
      updateDynamic();
    } else if (target.matches('select[data-quick-status]')) {
      onQuickStatus(target);
    }
  });

  root.addEventListener('input', (event) => {
    if (event.target.id !== 'prog-search') return;
    ui.q = event.target.value.slice(0, 80);
    syncHash();
    syncSearchChrome();
    window.clearTimeout(searchTimer);
    searchTimer = window.setTimeout(() => {
      searchTimer = 0;
      updateDynamic();
    }, 80);
  });

  root.addEventListener('keydown', (event) => {
    const target = event.target;
    if (target.id === 'prog-search') {
      if (event.key === 'Escape' && ui.q) {
        event.preventDefault();
        window.clearTimeout(searchTimer);
        searchTimer = 0;
        ui.q = '';
        syncHash();
        syncControls();
        updateDynamic();
        target.focus();
      } else if (event.key === 'Enter') {
        window.clearTimeout(searchTimer);
        searchTimer = 0;
        updateDynamic();
      }
      return;
    }
    if (event.key !== 'Enter' && event.key !== ' ') return;
    if (!target.closest) return;
    const el = target.closest('[data-action="open-task"]');
    if (!el || el !== target) return;
    event.preventDefault();
    openTaskDetail(el.dataset.taskId);
  });

  bindCharts();
  window.addEventListener('resize', syncColumnOverflow);
  syncColumnOverflow();

  return () => {
    window.clearTimeout(searchTimer);
    searchTimer = 0;
    unbindCharts();
    window.removeEventListener('resize', syncColumnOverflow);
    window.removeEventListener('pointerup', releaseDragLock);
    window.removeEventListener('pointercancel', releaseDragLock);
  };
}
