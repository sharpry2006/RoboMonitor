import { icon } from '../icons.js';
import { openRecordForm } from '../forms.js';
import {
  barsLegendHTML, barsSVG, bindChartInteractions, donutSVG, legendHTML,
} from '../charts.js';
import { deleteRecord } from '../store.js';
import {
  avatarHTML, confirmDialog, emptyHTML, openModal, pageHead, progressHTML, ringHTML,
  statusBadge, toast,
} from '../ui.js';
import {
  GROUPS, categoryMeta, clamp, dueLabel, escapeHTML, mean, num, round, todayISO,
} from '../utils.js';

/* --------------------------------------------------------------------------
   Constants & module-level view state (persists across rm:data re-renders)
   -------------------------------------------------------------------------- */

const SORTS = {
  default: '默认排序',
  load: '负荷优先',
  progress: '完成度优先',
  active: '在办优先',
};
const SORT_KEYS = Object.keys(SORTS);
const STATE_KEYS = ['view', 'q', 'group', 'sort', 'load', 'member'];
const TASK_TONE = { 待开始: 'todo', 进行中: 'doing', 待验收: 'review', 已完成: 'done', 受阻: 'blocked' };
const TASK_RANK = { 受阻: 0, 进行中: 1, 待验收: 2, 待开始: 3, 已完成: 4 };
const ACTIVE_RANK = { 受阻: 0, 进行中: 1, 待验收: 2 };
const PRIORITY_RANK = { 高: 0, 中: 1, 低: 2 };
const LOAD_RANGES = [
  { key: '从容', label: '从容', color: 'var(--success)', tone: 'success' },
  { key: '适中', label: '适中', color: 'var(--accent)', tone: 'accent' },
  { key: '高负荷', label: '高负荷', color: 'var(--warning)', tone: 'warning' },
];
const LOAD_KEYS = LOAD_RANGES.map((range) => range.key);

const memUI = {
  view: 'cards',
  q: '',
  group: '',
  sort: 'default',
  load: '',
  member: '',
  loadChartMode: 'donut',
};
let searchTimer = 0;
let focusedScrolled = '';

/* --------------------------------------------------------------------------
   Small helpers
   -------------------------------------------------------------------------- */

function truncate(text, max = 18) {
  const value = String(text ?? '').trim();
  return value.length > max ? `${value.slice(0, max)}…` : value;
}

function splitSkills(value) {
  const seen = new Set();
  return String(value ?? '')
    .split(/[、,，;；/|]+/)
    .map((item) => item.trim())
    .filter((item) => {
      if (!item || seen.has(item)) return false;
      seen.add(item);
      return true;
    });
}

function groupKey(group) {
  return categoryMeta(group || '机械').key;
}

function groupBadgeHTML(group) {
  const meta = categoryMeta(group || '机械');
  return `<span class="mem-cat c-${meta.key}">${icon(meta.icon, 11)}${escapeHTML(group || '未分组')}</span>`;
}

function countByStatus(member, status) {
  return (member.tasks || []).filter((task) => task.status === status).length;
}

function isHighLoad(member) {
  return num(member.workloadPct) >= 70 || num(member.activeCount) >= 4;
}

function loadMeta(member) {
  const pct = num(member.workloadPct);
  if (pct >= 70 || num(member.activeCount) >= 4) return { tone: 'warning', label: '高负荷', high: true };
  if (pct >= 40) return { tone: 'accent', label: '适中', high: false };
  return { tone: 'success', label: '从容', high: false };
}

function workloadBarTone(load) {
  if (load.tone === 'warning') return 'warning';
  if (load.tone === 'success') return 'success';
  return '';
}

function avgBarTone(member) {
  return num(member.avgProgress) >= 75 ? 'success' : '';
}

function dueCompare(a, b) {
  return String(a.dueDate || '9999-12-31').localeCompare(String(b.dueDate || '9999-12-31'));
}

function priorityCompare(a, b) {
  return (PRIORITY_RANK[a.priority] ?? 3) - (PRIORITY_RANK[b.priority] ?? 3);
}

function prioritizeActive(tasks) {
  return (tasks || [])
    .filter((task) => ACTIVE_RANK[task.status] !== undefined)
    .sort((a, b) => (ACTIVE_RANK[a.status] - ACTIVE_RANK[b.status])
      || dueCompare(a, b) || priorityCompare(a, b));
}

function sortMemberTasks(tasks) {
  return [...(tasks || [])].sort((a, b) => ((TASK_RANK[a.status] ?? 9) - (TASK_RANK[b.status] ?? 9))
    || dueCompare(a, b) || priorityCompare(a, b)
    || String(a.title || '').localeCompare(String(b.title || ''), 'zh-Hans-CN'));
}

function taskOverdue(task) {
  return task.status !== '已完成' && Boolean(task.dueDate) && task.dueDate < todayISO();
}

function memberHaystack(member) {
  return [member.name, member.role, member.group, member.studentId, member.skills, member.note, member.status]
    .filter(Boolean).join(' ').toLowerCase();
}

/* --------------------------------------------------------------------------
   Query state <-> URL hash
   -------------------------------------------------------------------------- */

function applyQuery(query) {
  memUI.view = query.view === 'list' ? 'list' : 'cards';
  memUI.q = String(query.q ?? '').slice(0, 80);
  memUI.group = GROUPS.includes(query.group) ? query.group : '';
  memUI.sort = SORT_KEYS.includes(query.sort) ? query.sort : 'default';
  memUI.load = LOAD_KEYS.includes(query.load) ? query.load : '';
  if (Object.prototype.hasOwnProperty.call(query, 'member')) {
    memUI.member = String(query.member ?? '').slice(0, 80);
  }
}

function sanitize(ctx) {
  if (memUI.view !== 'cards' && memUI.view !== 'list') memUI.view = 'cards';
  memUI.q = String(memUI.q ?? '').slice(0, 80);
  if (!GROUPS.includes(memUI.group)) memUI.group = '';
  if (!SORT_KEYS.includes(memUI.sort)) memUI.sort = 'default';
  if (!LOAD_KEYS.includes(memUI.load)) memUI.load = '';
  if (memUI.loadChartMode !== 'pie') memUI.loadChartMode = 'donut';
  if (memUI.member && !(ctx.summary.members || []).some((member) => member.id === memUI.member)) {
    memUI.member = '';
  }
}

function syncHash() {
  const params = new URLSearchParams();
  if (memUI.view === 'list') params.set('view', 'list');
  if (memUI.q.trim()) params.set('q', memUI.q.trim());
  if (memUI.group) params.set('group', memUI.group);
  if (memUI.sort !== 'default') params.set('sort', memUI.sort);
  if (memUI.load) params.set('load', memUI.load);
  const query = params.toString();
  try {
    window.history.replaceState(null, '', `#/members${query ? `?${query}` : ''}`);
  } catch (_) { /* 忽略被嵌入或特殊环境下的 history 限制 */ }
}

function hasFilters() {
  return Boolean(memUI.q.trim() || memUI.group || memUI.load);
}

/* --------------------------------------------------------------------------
   Filtering & sorting
   -------------------------------------------------------------------------- */

function filteredMembers(ctx) {
  const query = memUI.q.trim().toLowerCase();
  return (ctx.summary.members || []).filter((member) => {
    if (memUI.group && member.group !== memUI.group) return false;
    if (memUI.load && loadMeta(member).label !== memUI.load) return false;
    if (query && !memberHaystack(member).includes(query)) return false;
    return true;
  });
}

function sortedMembers(ctx) {
  const all = ctx.summary.members || [];
  const order = new Map(all.map((member, index) => [member.id, index]));
  const byOrder = (a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0);
  const list = filteredMembers(ctx).sort(byOrder);
  if (memUI.sort === 'load') {
    list.sort((a, b) => (num(b.workloadPct) - num(a.workloadPct))
      || (num(b.activeCount) - num(a.activeCount)) || byOrder(a, b));
  } else if (memUI.sort === 'progress') {
    list.sort((a, b) => (num(b.avgProgress) - num(a.avgProgress))
      || (num(b.doneCount) - num(a.doneCount)) || byOrder(a, b));
  } else if (memUI.sort === 'active') {
    list.sort((a, b) => (num(b.activeCount) - num(a.activeCount))
      || (num(b.workloadPct) - num(a.workloadPct)) || byOrder(a, b));
  }
  return list;
}

/* --------------------------------------------------------------------------
   KPI strip
   -------------------------------------------------------------------------- */

function memKpiTrackHTML(percent, tone = '') {
  const width = clamp(round(num(percent)), 0, 100);
  return `<div class="mem-kpi-bar ${tone ? `is-${tone}` : ''}"><i style="width:${width}%"></i></div>`;
}

function memKpisHTML(ctx) {
  const members = ctx.summary.members || [];
  const inTeam = members.filter((member) => member.status === '在队');
  const away = members.filter((member) => member.status === '休假').length;
  const left = members.filter((member) => member.status === '离队').length;
  const stats = ctx.summary.tasks || {};
  const total = num(stats.total);
  const doing = num(stats.doing);
  const review = num(stats.review);
  const blocked = num(stats.blocked);
  const done = num(stats.done);
  const avg = inTeam.length ? round(mean(inTeam, (member) => num(member.avgProgress))) : 0;
  const highLoad = inTeam.filter(isHighLoad);
  const topMember = inTeam.reduce((best, member) => {
    if (!best) return member;
    if (num(member.workloadPct) !== num(best.workloadPct)) {
      return num(member.workloadPct) > num(best.workloadPct) ? member : best;
    }
    return num(member.activeCount) > num(best.activeCount) ? member : best;
  }, null);
  const inTeamRate = members.length ? round((inTeam.length / members.length) * 100) : 0;
  const activeAll = doing + review + blocked;
  const activeRate = total ? round((activeAll / total) * 100) : 0;
  const highRate = inTeam.length ? round((highLoad.length / inTeam.length) * 100) : 0;
  const pctOf = (value) => (total ? Math.round((value / total) * 100) : 0);

  const statusTotal = members.length || 0;
  const pctStatus = (value) => (statusTotal ? Math.round((value / statusTotal) * 100) : 0);
  const rosterBar = statusTotal
    ? `<div class="mem-kpi-dist" role="img" aria-label="在队 ${inTeam.length} 人，休假 ${away} 人，离队 ${left} 人">
        ${inTeam.length > 0 ? `<i class="seg-active" style="width:${pctStatus(inTeam.length)}%"></i>` : ''}
        ${away > 0 ? `<i class="seg-review" style="width:${pctStatus(away)}%"></i>` : ''}
        ${left > 0 ? `<i class="seg-left" style="width:${pctStatus(left)}%"></i>` : ''}
      </div><span class="mem-kpi-foot-text">在队率 ${inTeamRate}%</span>`
    : '<span class="mem-kpi-foot-text">还没有队员</span>';

  const highSub = highLoad.length
    ? `占在队 ${highRate}% · 建议关注任务调度`
    : (topMember
      ? `全员负荷健康 · 最高 ${num(topMember.workloadPct)}%（${topMember.name}）`
      : '暂无在队队员');
  const highTone = highLoad.length ? 'warning' : 'success';

  return `<section class="mem-kpis" aria-label="队员关键指标">
    <div class="mem-kpi card is-accent">
      <div class="mem-kpi-head"><span class="mem-kpi-ico">${icon('users', 14)}</span><span class="mem-kpi-label">在队人数</span></div>
      <div class="mem-kpi-value">${inTeam.length}<small>人</small></div>
      <div class="mem-kpi-sub" title="全队 ${members.length} 人 · 休假 ${away} · 离队 ${left}">全队 ${members.length} 人 · 休假 ${away} · 离队 ${left}</div>
      <div class="mem-kpi-foot">${rosterBar}</div>
    </div>
    <div class="mem-kpi card is-cyan">
      <div class="mem-kpi-head"><span class="mem-kpi-ico">${icon('activity', 15)}</span><span class="mem-kpi-label">进行中任务数</span></div>
      <div class="mem-kpi-value">${doing}<small>项</small></div>
      <div class="mem-kpi-sub" title="另有待验收 ${review} 项、受阻 ${blocked} 项">另有待验收 ${review} 项 · 受阻 ${blocked} 项</div>
      <div class="mem-kpi-foot">
        <div class="mem-kpi-dist" role="img" aria-label="进行中 ${doing} 项，待验收 ${review} 项，受阻 ${blocked} 项">
          ${doing > 0 ? `<i class="seg-doing" style="width:${pctOf(doing)}%"></i>` : ''}
          ${review > 0 ? `<i class="seg-review" style="width:${pctOf(review)}%"></i>` : ''}
          ${blocked > 0 ? `<i class="seg-blocked" style="width:${pctOf(blocked)}%"></i>` : ''}
        </div>
        <span class="mem-kpi-foot-text">在办合计 ${activeAll} 项 · 占 ${activeRate}%</span>
      </div>
    </div>
    <div class="mem-kpi card is-violet">
      <div class="mem-kpi-head"><span class="mem-kpi-ico">${icon('target', 15)}</span><span class="mem-kpi-label">平均任务完成度</span></div>
      <div class="mem-kpi-value">${avg}<small>%</small></div>
      <div class="mem-kpi-sub">在队 ${inTeam.length} 人的人均任务完成度</div>
      <div class="mem-kpi-foot">
        ${memKpiTrackHTML(avg, 'violet')}
        <span class="mem-kpi-foot-text">已完成 ${done} / ${total} 项</span>
      </div>
    </div>
    <div class="mem-kpi card is-${highTone}">
      <div class="mem-kpi-head"><span class="mem-kpi-ico">${icon('barChart', 15)}</span><span class="mem-kpi-label">高负荷人数</span><span class="mem-kpi-kicker" title="负荷 ≥70% 或在办 ≥4 项视为高负荷">≥70%</span></div>
      <div class="mem-kpi-value">${highLoad.length}<small>人</small></div>
      <div class="mem-kpi-sub" title="高负荷：工作负荷 ≥70% 或在办任务 ≥4 项">${escapeHTML(highSub)}</div>
      <div class="mem-kpi-foot">
        ${memKpiTrackHTML(highRate, highLoad.length ? 'warning' : 'success')}
        <span class="mem-kpi-foot-text">${highLoad.length} / ${inTeam.length} 人在队高负荷</span>
      </div>
    </div>
  </section>`;
}

/* --------------------------------------------------------------------------
   Group load visualization · bars + load range donut
   -------------------------------------------------------------------------- */

function memVizTagsHTML() {
  const tags = [];
  if (memUI.group) {
    tags.push(`<button type="button" class="tag accent mem-viz-tag" data-action="remove-filter" data-remove-filter="group" title="移除组别筛选" aria-label="移除组别筛选：${escapeHTML(memUI.group)}">组别：${escapeHTML(memUI.group)}${icon('close', 10)}</button>`);
  }
  if (memUI.load) {
    tags.push(`<button type="button" class="tag warning mem-viz-tag" data-action="remove-filter" data-remove-filter="load" title="移除负荷筛选" aria-label="移除负荷筛选：${escapeHTML(memUI.load)}">负荷：${escapeHTML(memUI.load)}${icon('close', 10)}</button>`);
  }
  return tags.length ? `<span class="mem-viz-tags">${tags.join('')}</span>` : '';
}

function memVizHTML(ctx) {
  const members = ctx.summary.members || [];
  const groupData = GROUPS.map((group) => {
    const list = members.filter((member) => member.group === group);
    return {
      group,
      count: list.length,
      avgProgress: list.length ? clamp(round(mean(list, (member) => num(member.avgProgress))), 0, 100) : 0,
      avgLoad: list.length ? clamp(round(mean(list, (member) => num(member.workloadPct))), 0, 100) : 0,
    };
  });
  const barGroups = groupData.map((item) => ({ key: item.group, label: item.group }));
  const barSeries = [
    {
      key: 'progress',
      label: '平均完成度',
      color: 'var(--accent)',
      values: groupData.map((item) => item.avgProgress),
      format: (value) => `${Math.round(value)}%`,
    },
    {
      key: 'load',
      label: '平均负荷',
      color: 'var(--violet)',
      values: groupData.map((item) => item.avgLoad),
      format: (value) => `${Math.round(value)}%`,
    },
  ];
  const bars = barsSVG({
    groups: members.length ? barGroups : [],
    series: members.length ? barSeries : [],
    compact: true,
    interactive: true,
    fixedMax: 100,
    activeKey: memUI.group,
    axisFormat: (value) => `${Math.round(value)}%`,
    emptyText: '暂无组别负荷数据',
    ariaLabel: '各组平均完成度与平均负荷对比柱状图',
  });

  const loadCounts = Object.fromEntries(LOAD_KEYS.map((key) => [key, 0]));
  members.forEach((member) => {
    const label = loadMeta(member).label;
    if (loadCounts[label] !== undefined) loadCounts[label] += 1;
  });
  const loadTotal = members.length;
  const loadSlices = LOAD_RANGES.map((range) => {
    const count = loadCounts[range.key];
    const pct = loadTotal ? Math.round((count / loadTotal) * 100) : 0;
    return {
      key: range.key,
      label: range.label,
      value: count,
      color: range.color,
      legendValue: `${count} 人`,
      tip: `${range.label}|${count} 人 · 占比 ${pct}%`,
      ariaLabel: `${range.label} ${count} 人`,
    };
  });
  const mode = memUI.loadChartMode === 'pie' ? 'pie' : 'donut';
  const donut = donutSVG({
    slices: loadSlices,
    size: 176,
    thickness: 22,
    mode,
    activeKey: memUI.load,
    centerValue: String(loadTotal),
    centerLabel: '队员总数',
    emptyText: '暂无队员负荷数据',
    ariaLabel: `队员负荷区间${mode === 'pie' ? '饼图' : '环形图'}`,
  });
  const loadLegend = legendHTML(loadSlices, { activeKey: memUI.load });

  return `<section class="mem-viz" aria-label="组别负荷可视化">
    <div class="mem-viz-head">
      <div class="mem-viz-heading">${icon('barChart', 15)}<span>组别负荷可视化</span><em>点击柱体或扇区联动筛选队员</em></div>
      ${memVizTagsHTML()}
    </div>
    <div class="mem-viz-grid widget-grid">
      <article class="viz-card mem-viz-card" data-span="7" data-viz-scope="mem-groups">
        <div class="viz-card-head">
          <div class="mem-viz-titlewrap">
            <div class="mem-viz-title">${icon('activity', 14)}各组平均完成度 vs 平均负荷</div>
            <div class="mem-viz-sub">点击组别柱切换组别筛选，再次点击清除</div>
          </div>
          ${barsLegendHTML(barSeries)}
        </div>
        <div class="mem-viz-bars">${bars}</div>
      </article>
      <article class="viz-card mem-viz-card" data-span="5" data-viz-scope="mem-load">
        <div class="viz-card-head">
          <div class="mem-viz-titlewrap">
            <div class="mem-viz-title">${icon('pieChart', 14)}队员负荷区间</div>
            <div class="mem-viz-sub">点击扇区或图例筛选负荷区间，再次点击清除</div>
          </div>
          <div class="segmented mem-chart-mode" role="group" aria-label="切换负荷图表形态">
            <button type="button" class="seg-btn ${mode === 'donut' ? 'active' : ''}" data-chart-mode="mem-load" data-mode="donut" aria-pressed="${mode === 'donut'}">环形</button>
            <button type="button" class="seg-btn ${mode === 'pie' ? 'active' : ''}" data-chart-mode="mem-load" data-mode="pie" aria-pressed="${mode === 'pie'}">饼图</button>
          </div>
        </div>
        <div class="mem-viz-donut">${donut}</div>
        ${loadLegend}
      </article>
    </div>
  </section>`;
}

function focusBannerHTML(ctx) {
  if (!memUI.member) return '';
  const member = (ctx.summary.members || []).find((item) => item.id === memUI.member);
  if (!member) return '';
  const load = loadMeta(member);
  const name = member.name || '未命名队员';
  return `<div class="mem-focus-banner card is-focus" role="status" aria-live="polite">
    <span class="mem-focus-icon">${icon('pin', 16)}</span>
    <div class="mem-focus-main">
      <b>已定位队员：${escapeHTML(name)}</b>
      <span>${escapeHTML(member.role || '队员')} · ${escapeHTML(member.group || '未分组')} · 负荷 ${num(member.workloadPct)}%（${escapeHTML(load.label)}）</span>
    </div>
    <div class="mem-focus-actions">
      <button type="button" class="btn primary sm" data-action="open-member" data-member-id="${escapeHTML(member.id)}">${icon('eye', 13)}一键查看任务详情</button>
      <button type="button" class="btn ghost sm" data-action="clear-member-focus">${icon('close', 12)}清除定位</button>
    </div>
  </div>`;
}

/* --------------------------------------------------------------------------
   Toolbar
   -------------------------------------------------------------------------- */

function memTokenHTML(key, label) {
  return `<button type="button" class="mem-token" data-action="remove-filter" data-remove-filter="${escapeHTML(key)}" aria-label="移除筛选：${escapeHTML(label)}">${escapeHTML(label)}${icon('close', 10)}</button>`;
}

function memResultLineHTML(ctx) {
  const members = ctx.summary.members || [];
  const visible = filteredMembers(ctx).length;
  const tokens = [];
  if (memUI.q.trim()) tokens.push(memTokenHTML('q', `搜索：${truncate(memUI.q.trim(), 12)}`));
  if (memUI.group) tokens.push(memTokenHTML('group', `组别：${memUI.group}`));
  if (memUI.load) tokens.push(memTokenHTML('load', `负荷：${memUI.load}`));
  const countLine = hasFilters()
    ? `显示 <b>${visible}</b> / ${members.length} 位队员`
    : `共 <b>${members.length}</b> 位队员`;
  return `<span class="mem-result-count">${countLine}</span>${tokens.length ? `<span class="mem-tokens">${tokens.join('')}</span>` : ''}<button type="button" class="btn ghost sm mem-reset" data-action="reset-filters" ${hasFilters() ? '' : 'hidden'}>${icon('rotate', 13)}重置筛选</button>`;
}

function memToolbarHTML(ctx) {
  const members = ctx.summary.members || [];
  const query = memUI.q.trim().toLowerCase();
  const searched = members.filter((member) => !query || memberHaystack(member).includes(query));
  const counts = {};
  for (const group of GROUPS) counts[group] = searched.filter((member) => member.group === group).length;
  const chips = [
    `<button type="button" class="chip mem-chip ${memUI.group === '' ? 'active' : ''}" data-action="set-group" data-group="" aria-pressed="${memUI.group === ''}"><span>全部</span><b>${searched.length}</b></button>`,
    ...GROUPS.map((group) => `<button type="button" class="chip mem-chip c-${groupKey(group)} ${memUI.group === group ? 'active' : ''}" data-action="set-group" data-group="${group}" aria-pressed="${memUI.group === group}"><i class="mem-chip-dot" aria-hidden="true"></i><span>${group}</span><b>${counts[group] || 0}</b></button>`),
  ].join('');

  return `<section class="mem-toolbar card" aria-label="队员筛选、排序与视图">
    <div class="mem-toolbar-main">
      <div class="mem-group-chips" role="group" aria-label="按组别筛选">${chips}</div>
      <div class="mem-toolbar-spacer"></div>
      <div class="search-field mem-search ${memUI.q ? 'has-value' : ''}">
        ${icon('search', 15)}
        <input id="mem-search" class="input" type="search" placeholder="搜索姓名、角色、技能…" value="${escapeHTML(memUI.q)}" maxlength="80" autocomplete="off" spellcheck="false" aria-label="搜索队员">
        <button type="button" class="mem-search-clear" data-action="clear-search" aria-label="清空搜索" ${memUI.q ? '' : 'hidden'}>${icon('close', 12)}</button>
      </div>
      <span class="mem-sort-wrap" title="排序方式">${icon('barChart', 14)}<select class="select mem-sort" data-mem-sort aria-label="队员排序">${SORT_KEYS.map((key) => `<option value="${key}"${memUI.sort === key ? ' selected' : ''}>${SORTS[key]}</option>`).join('')}</select></span>
      <div class="segmented mem-view-seg" role="tablist" aria-label="切换视图">
        <button type="button" class="seg-btn ${memUI.view === 'cards' ? 'active' : ''}" data-action="set-view" data-view="cards" role="tab" aria-selected="${memUI.view === 'cards'}">${icon('dashboard', 14)}卡片</button>
        <button type="button" class="seg-btn ${memUI.view === 'list' ? 'active' : ''}" data-action="set-view" data-view="list" role="tab" aria-selected="${memUI.view === 'list'}">${icon('list', 14)}列表</button>
      </div>
    </div>
    <div class="mem-toolbar-foot">
      <div class="mem-result" id="mem-result-line">${memResultLineHTML(ctx)}</div>
      <div class="mem-legend" title="工作负荷 = 进行中×1.5 + 待验收×1 + 受阻×1 + 待开始×0.5，按 6 分满载折算为百分比">
        <span class="mem-legend-item"><i class="dot success"></i>从容 &lt;40%</span>
        <span class="mem-legend-item"><i class="dot accent"></i>适中 40–69%</span>
        <span class="mem-legend-item"><i class="dot warning"></i>高负荷 ≥70% 或 在办≥4</span>
      </div>
    </div>
  </section>`;
}

/* --------------------------------------------------------------------------
   Member cards
   -------------------------------------------------------------------------- */

function compactTaskHTML(task) {
  const tone = TASK_TONE[task.status] || 'todo';
  const progress = clamp(round(num(task.progress)), 0, 100);
  return `<li class="mem-task">
    <span class="mem-task-dot tone-${tone}" aria-hidden="true"></span>
    <span class="mem-task-title" title="${escapeHTML(task.title || '未命名任务')}">${escapeHTML(task.title || '未命名任务')}</span>
    <span class="mem-task-status tone-${tone}">${escapeHTML(task.status || '—')}</span>
    <span class="mem-task-pct">${progress}%</span>
  </li>`;
}

function memberCardHTML(member, ctx) {
  const load = loadMeta(member);
  const inactiveClass = member.status === '离队' ? 'is-left' : member.status === '休假' ? 'is-away' : '';
  const isFocused = memUI.member === member.id;
  const skills = splitSkills(member.skills);
  const doing = countByStatus(member, '进行中');
  const todo = countByStatus(member, '待开始');
  const blocked = countByStatus(member, '受阻');
  const activeTasks = prioritizeActive(member.tasks).slice(0, 3);
  const moreActive = Math.max(0, num(member.activeCount) - activeTasks.length);
  const name = member.name || '未命名队员';
  const skillHTML = skills.length
    ? `<div class="mem-skills">${skills.slice(0, 4).map((skill) => `<span class="tag mem-skill">${escapeHTML(skill)}</span>`).join('')}${skills.length > 4 ? `<span class="tag mem-skill mem-skill-more" title="${escapeHTML(skills.slice(4).join('、'))}">+${skills.length - 4}</span>` : ''}</div>`
    : '';
  const activeEmpty = todo
    ? `当前没有在办任务，还有 ${todo} 项待开始`
    : (num(member.taskCount) ? '当前没有在办任务，已完成全部交付' : '还没有任务，可在详情里为 TA 新增');

  return `<article class="mem-card card interactive c-${groupKey(member.group)} ${inactiveClass}${isFocused ? ' is-focus viz-linked is-active' : ''}" data-action="open-member" data-member-id="${escapeHTML(member.id)}" tabindex="0" role="button" aria-label="查看 ${escapeHTML(name)} 的队员详情">
    <div class="mem-card-head">
      ${avatarHTML(member.name, { size: 'xl' })}
      <div class="mem-id">
        <div class="mem-name-row">
          <h3 class="mem-name">${escapeHTML(name)}</h3>
          ${member.status !== '在队' ? statusBadge(member.status) : ''}
          ${blocked > 0 ? `<span class="mem-alert" title="${blocked} 项任务受阻">${icon('alert', 12)}受阻 ${blocked}</span>` : ''}
        </div>
        <div class="mem-role-line"><span>${escapeHTML(member.role || '队员')}</span><i>·</i><span class="mem-group-ink c-${groupKey(member.group)}">${escapeHTML(member.group || '未分组')}</span></div>
        ${member.studentId ? `<div class="mem-student">学号 ${escapeHTML(member.studentId)}</div>` : ''}
      </div>
      <span class="mem-load-pill tone-${load.tone}" title="工作负荷 ${num(member.workloadPct)}% · ${load.label}">${icon(load.tone === 'warning' ? 'alert' : 'activity', 12)}${load.label}</span>
    </div>
    ${skillHTML}
    <div class="mem-stats">
      <div class="mem-stat"><span class="mem-stat-label">任务总数</span><b class="mem-stat-value">${num(member.taskCount)}</b></div>
      <div class="mem-stat"><span class="mem-stat-label">进行中</span><b class="mem-stat-value ${doing ? 'accent-text' : ''}">${doing}</b></div>
      <div class="mem-stat"><span class="mem-stat-label">已完成</span><b class="mem-stat-value ${member.doneCount ? 'success-text' : ''}">${num(member.doneCount)}</b></div>
    </div>
    <div class="mem-bars">
      <div class="mem-bar">
        <div class="mem-bar-head"><span>${icon('target', 12)}平均完成度</span><b>${num(member.avgProgress)}<small>%</small></b></div>
        ${progressHTML(member.avgProgress, { tone: avgBarTone(member), label: `${name} 平均完成度` })}
      </div>
      <div class="mem-bar">
        <div class="mem-bar-head"><span>${icon('activity', 12)}工作负荷</span><b>${num(member.workloadPct)}<small>%</small></b></div>
        ${progressHTML(member.workloadPct, { tone: workloadBarTone(load), label: `${name} 工作负荷` })}
      </div>
    </div>
    <div class="mem-active">
      <div class="mem-active-head">
        <span class="mem-active-title">${icon('clock', 12)}当前在办</span>
        <span class="mem-active-count">${num(member.activeCount) ? `${num(member.activeCount)} 项` : '无'}</span>
      </div>
      ${activeTasks.length
        ? `<ul class="mem-tasklist">${activeTasks.map(compactTaskHTML).join('')}</ul>`
        : `<div class="mem-active-empty">${icon('checkCircle', 14)}<span>${escapeHTML(activeEmpty)}</span></div>`}
      ${moreActive > 0 ? `<button type="button" class="mem-more-link" data-action="open-member" data-member-id="${escapeHTML(member.id)}">还有 ${moreActive} 项在办 ${icon('arrowRight', 12)}</button>` : ''}
    </div>
    <div class="mem-card-foot">
      <button type="button" class="mem-view-btn" data-action="open-member" data-member-id="${escapeHTML(member.id)}">${icon('list', 14)}查看任务</button>
      <div class="mem-card-actions">
        <button type="button" class="icon-btn sm" data-action="edit-member" data-id="${escapeHTML(member.id)}" title="编辑 ${escapeHTML(name)}" aria-label="编辑 ${escapeHTML(name)}">${icon('edit', 15)}</button>
        <button type="button" class="icon-btn sm mem-del-btn" data-action="delete-member" data-id="${escapeHTML(member.id)}" title="删除 ${escapeHTML(name)}" aria-label="删除 ${escapeHTML(name)}">${icon('trash', 15)}</button>
      </div>
    </div>
  </article>`;
}

function memberCardsHTML(list, ctx) {
  return `<div class="mem-grid">${list.map((member) => memberCardHTML(member, ctx)).join('')}</div>`;
}

/* --------------------------------------------------------------------------
   Member list (table)
   -------------------------------------------------------------------------- */

function memberRowHTML(member, ctx) {
  const load = loadMeta(member);
  const inactiveClass = member.status === '离队' ? 'is-left' : member.status === '休假' ? 'is-away' : '';
  const isFocused = memUI.member === member.id;
  const doing = countByStatus(member, '进行中');
  const name = member.name || '未命名队员';
  return `<tr class="mem-row ${inactiveClass}${isFocused ? ' is-focus viz-linked is-active' : ''}" data-action="open-member" data-member-id="${escapeHTML(member.id)}" tabindex="0">
    <td>
      <div class="mem-row-person">
        ${avatarHTML(member.name, { size: 'md' })}
        <div class="mem-row-id">
          <div class="mem-row-name">${escapeHTML(name)}${member.status !== '在队' ? statusBadge(member.status) : ''}</div>
          <div class="mem-row-role">${escapeHTML(member.role || '队员')}</div>
        </div>
      </div>
    </td>
    <td>${groupBadgeHTML(member.group)}</td>
    <td>${member.studentId ? `<span class="mem-row-student">${escapeHTML(member.studentId)}</span>` : '<span class="dim">—</span>'}</td>
    <td><div class="mem-row-counts"><span title="任务总数"><b>${num(member.taskCount)}</b> 总</span><span class="accent-text" title="进行中"><b>${doing}</b> 进行中</span><span class="success-text" title="已完成"><b>${num(member.doneCount)}</b> 已完成</span></div></td>
    <td><div class="mem-row-meter"><div class="mem-row-meter-head"><b>${num(member.avgProgress)}%</b></div>${progressHTML(member.avgProgress, { tone: avgBarTone(member), size: 'thin', label: `${name} 平均完成度` })}</div></td>
    <td><div class="mem-row-meter"><div class="mem-row-meter-head"><b>${num(member.workloadPct)}%</b><span class="mem-load-note tone-${load.tone}">${load.label}</span></div>${progressHTML(member.workloadPct, { tone: workloadBarTone(load), size: 'thin', label: `${name} 工作负荷` })}</div></td>
    <td>${statusBadge(member.status)}</td>
    <td class="td-actions">
      <button type="button" class="icon-btn sm" data-action="open-member" data-member-id="${escapeHTML(member.id)}" title="查看任务详情" aria-label="查看 ${escapeHTML(name)} 的任务详情">${icon('eye', 14)}</button>
      <button type="button" class="icon-btn sm" data-action="edit-member" data-id="${escapeHTML(member.id)}" title="编辑队员" aria-label="编辑 ${escapeHTML(name)}">${icon('edit', 14)}</button>
      <button type="button" class="icon-btn sm mem-del-btn" data-action="delete-member" data-id="${escapeHTML(member.id)}" title="删除队员" aria-label="删除 ${escapeHTML(name)}">${icon('trash', 14)}</button>
    </td>
  </tr>`;
}

function memberListHTML(list, ctx) {
  return `<div class="mem-list card">
    <div class="table-wrap mem-table-wrap">
      <table class="table mem-table">
        <thead>
          <tr>
            <th>队员</th>
            <th>组别</th>
            <th>学号</th>
            <th>任务</th>
            <th>平均完成度</th>
            <th>工作负荷</th>
            <th>状态</th>
            <th class="td-actions">操作</th>
          </tr>
        </thead>
        <tbody>${list.map((member) => memberRowHTML(member, ctx)).join('')}</tbody>
      </table>
    </div>
  </div>`;
}

/* --------------------------------------------------------------------------
   Empty states & result router
   -------------------------------------------------------------------------- */

function emptyStateHTML(ctx) {
  const total = (ctx.summary.members || []).length;
  if (!total) {
    return `<div class="card mem-empty-state">${emptyHTML({
      iconName: 'users',
      title: '还没有队员',
      text: '把队友加入名册，按组别分工并分配任务；队员卡片会自动汇总任务数、平均完成度与工作负荷。',
      action: `<button class="btn primary" type="button" data-action="add-member">${icon('plus', 15)}新增第一位队员</button>`,
    })}</div>`;
  }
  return `<div class="card mem-empty-state">${emptyHTML({
    iconName: 'search',
    title: '没有符合条件的队员',
    text: '换一个关键词，或切换到其它组别；也可以直接把新队员加入当前组别。',
    action: `<div class="mem-empty-actions"><button class="btn subtle" type="button" data-action="reset-filters">${icon('rotate', 14)}清除筛选</button><button class="btn primary" type="button" data-action="add-member">${icon('plus', 14)}新增队员</button></div>`,
  })}</div>`;
}

function resultsInner(ctx) {
  const all = ctx.summary.members || [];
  if (!all.length) return emptyStateHTML(ctx);
  const banner = all.some((member) => member.id === memUI.member) ? focusBannerHTML(ctx) : '';
  const list = sortedMembers(ctx);
  if (!list.length) return `${banner}${emptyStateHTML(ctx)}`;
  return `${banner}${memUI.view === 'list' ? memberListHTML(list, ctx) : memberCardsHTML(list, ctx)}`;
}

/* --------------------------------------------------------------------------
   Member detail modal
   -------------------------------------------------------------------------- */

function detailTaskHTML(task, ctx) {
  const tone = TASK_TONE[task.status] || 'todo';
  const overdue = taskOverdue(task);
  const due = dueLabel(task.dueDate, task.status === '已完成');
  const progress = clamp(round(num(task.progress)), 0, 100);
  const vehicle = (ctx.data.vehicles || []).find((item) => item.id === task.vehicleId);
  const metaParts = [task.category || task.group || '未分组', vehicle ? vehicle.name : '公共任务'];
  if (task.dueDate) metaParts.push(due.text);
  else metaParts.push('未设截止');
  const barTone = overdue ? 'danger' : tone === 'done' ? 'success' : tone === 'blocked' ? 'danger' : tone === 'review' ? 'warning' : '';
  return `<button type="button" class="mem-detail-task ${overdue ? 'is-overdue' : ''} ${task.status === '已完成' ? 'is-done' : ''}" data-detail-task="${escapeHTML(task.id)}" title="编辑任务「${escapeHTML(task.title || '未命名任务')}」">
    <span class="mem-detail-task-main">
      <span class="mem-detail-task-title">${escapeHTML(task.title || '未命名任务')}</span>
      <span class="mem-detail-task-meta">${escapeHTML(metaParts.join(' · '))}</span>
    </span>
    <span class="mem-detail-task-status tone-${tone}">${escapeHTML(task.status || '—')}</span>
    <span class="mem-detail-task-progress"><b>${progress}%</b>${progressHTML(progress, { tone: barTone, size: 'thin', label: `${task.title || '任务'} 完成度` })}</span>
    ${icon('chevronRight', 14)}
  </button>`;
}

function memberDetailHTML(member, ctx) {
  const load = loadMeta(member);
  const skills = splitSkills(member.skills);
  const doing = countByStatus(member, '进行中');
  const blocked = countByStatus(member, '受阻');
  const tasks = sortMemberTasks(member.tasks);
  const name = member.name || '未命名队员';
  const taskRows = tasks.map((task) => detailTaskHTML(task, ctx)).join('');

  return `<div class="mem-detail">
    <div class="mem-detail-hero">
      ${avatarHTML(member.name, { size: 'xl' })}
      <div class="mem-detail-id">
        <div class="mem-name-row">
          <h3 class="mem-detail-name">${escapeHTML(name)}</h3>
          ${member.status !== '在队' ? statusBadge(member.status) : ''}
          ${blocked > 0 ? `<span class="mem-alert">${icon('alert', 12)}受阻 ${blocked}</span>` : ''}
        </div>
        <div class="mem-role-line"><span>${escapeHTML(member.role || '队员')}</span><i>·</i><span class="mem-group-ink c-${groupKey(member.group)}">${escapeHTML(member.group || '未分组')}</span></div>
        <div class="mem-detail-chips">${skills.length ? skills.map((skill) => `<span class="tag mem-skill">${escapeHTML(skill)}</span>`).join('') : '<span class="dim small">暂未填写技能标签</span>'}</div>
      </div>
      ${ringHTML(member.workloadPct, { size: 76, stroke: 7, tone: load.tone === 'warning' ? 'warning' : load.tone === 'success' ? 'success' : 'accent', label: '工作负荷', ariaLabel: `${name} 工作负荷 ${num(member.workloadPct)}%` })}
    </div>

    <div class="mem-detail-meta">
      ${member.studentId ? `<span class="mem-detail-meta-item">${icon('file', 12)}学号 ${escapeHTML(member.studentId)}</span>` : ''}
      ${member.contact ? `<span class="mem-detail-meta-item">${icon('phone', 12)}${escapeHTML(member.contact)}</span>` : ''}
      <span class="mem-detail-meta-item mem-load-note tone-${load.tone}">${icon('activity', 12)}负荷 ${num(member.workloadPct)}% · ${load.label}</span>
    </div>

    <div class="mem-detail-metrics">
      <div class="mem-detail-metric"><span>任务总数</span><b>${num(member.taskCount)}</b></div>
      <div class="mem-detail-metric"><span>进行中</span><b>${doing}</b></div>
      <div class="mem-detail-metric"><span>在办</span><b>${num(member.activeCount)}</b></div>
      <div class="mem-detail-metric"><span>已完成</span><b>${num(member.doneCount)}</b></div>
      <div class="mem-detail-metric"><span>平均完成度</span><b>${num(member.avgProgress)}<small>%</small></b></div>
    </div>

    <div class="mem-detail-bars">
      <div class="mem-bar">
        <div class="mem-bar-head"><span>${icon('target', 12)}平均任务完成度</span><b>${num(member.avgProgress)}<small>%</small></b></div>
        ${progressHTML(member.avgProgress, { tone: avgBarTone(member), size: 'thick', label: `${name} 平均完成度` })}
      </div>
      <div class="mem-bar">
        <div class="mem-bar-head"><span>${icon('activity', 12)}工作负荷 <span class="mem-load-note tone-${load.tone}">${load.label}</span></span><b>${num(member.workloadPct)}<small>%</small></b></div>
        ${progressHTML(member.workloadPct, { tone: workloadBarTone(load), size: 'thick', label: `${name} 工作负荷` })}
      </div>
    </div>

    <div class="mem-formula">${icon('info', 13)}<span>工作负荷 = 进行中×1.5 + 待验收×1 + 受阻×1 + 待开始×0.5，按 6 分满载折算为百分比；≥70% 或在办 ≥4 项视为高负荷。</span></div>

    ${member.note ? `<div class="mem-detail-note"><div class="mem-detail-label">${icon('file', 13)}备注</div><p>${escapeHTML(member.note)}</p></div>` : ''}

    <div class="mem-detail-tasks-head">
      <div class="mem-detail-tasks-title">${icon('kanban', 15)}完整任务列表 <span class="mem-detail-count">${tasks.length} 项</span></div>
      <div class="mem-detail-task-actions">
        <button type="button" class="btn ghost sm" data-detail-action="view-tasks">${icon('arrowUpRight', 13)}在进度页查看</button>
        <button type="button" class="btn subtle sm" data-detail-action="add-task">${icon('plus', 13)}新增任务</button>
      </div>
    </div>
    ${tasks.length
      ? `<div class="mem-detail-tasks">${taskRows}</div>`
      : `<div class="mem-detail-empty">${icon('inbox', 20)}<span>该队员还没有任务，可以新增一项并直接归属给 TA。</span></div>`}
  </div>`;
}

/* --------------------------------------------------------------------------
   Page render
   -------------------------------------------------------------------------- */

export async function render(root, ctx) {
  const query = ctx.route?.query || {};
  const focusId = typeof query.focus === 'string' ? query.focus : '';
  const memberId = typeof query.member === 'string' ? query.member : '';
  if (STATE_KEYS.some((key) => Object.prototype.hasOwnProperty.call(query, key))) applyQuery(query);
  if (memberId) memUI.member = memberId.slice(0, 80);
  if (focusId || memberId) {
    memUI.q = '';
    memUI.group = '';
    memUI.load = '';
  }
  sanitize(ctx);
  const missingMember = Boolean(memberId && memUI.member !== memberId);

  root.innerHTML = `<div class="mem-page">
    ${pageHead({
      eyebrow: 'ROSTER',
      title: '队员进度',
      subtitle: '看见每位队员的任务负荷与交付节奏，让分工更均衡、进度更透明。从组别出发，找到最需要支援的人。',
      actions: `<button class="btn subtle" type="button" data-import-target="members">${icon('upload', 15)}导入队员表格</button><button class="btn primary mem-add-btn" type="button" data-action="add-member">${icon('plus', 15)}新增队员</button>`,
    })}
    ${memKpisHTML(ctx)}
    <div class="mem-viz-host" id="mem-viz-host">${memVizHTML(ctx)}</div>
    ${memToolbarHTML(ctx)}
    <div class="mem-results" id="mem-results">${resultsInner(ctx)}</div>
  </div>`;

  syncHash();

  const resultsEl = root.querySelector('#mem-results');
  const memVizHost = root.querySelector('#mem-viz-host');
  let unbindCharts = () => {};
  let scrollTimer = 0;

  /* ---------------- Visualization charts ---------------- */

  function handleVizSelect(scope, key) {
    if (scope === 'mem-groups') {
      if (!GROUPS.includes(key)) return;
      memUI.group = memUI.group === key ? '' : key;
    } else if (scope === 'mem-load') {
      if (!LOAD_KEYS.includes(key)) return;
      memUI.load = memUI.load === key ? '' : key;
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

  function refreshViz() {
    if (!memVizHost || !memVizHost.isConnected) return;
    memVizHost.innerHTML = memVizHTML(ctx);
    bindCharts();
  }

  bindCharts();

  function nextOrder() {
    return (ctx.summary.members || []).reduce((max, member) => Math.max(max, num(member.order, 0)), 0) + 1;
  }

  function addMember() {
    openRecordForm('members', {
      defaults: { group: memUI.group || '机械', order: nextOrder() },
    });
  }

  /* ---------------- Member detail modal ---------------- */

  function openMemberDetail(memberId) {
    const member = (ctx.summary.members || []).find((item) => item.id === memberId);
    if (!member) {
      toast('队员不存在或已被删除', 'warning');
      return;
    }
    let modal = null;
    modal = openModal({
      title: member.name || '未命名队员',
      subtitle: `${member.role || '队员'} · ${member.group || '未分组'}${member.studentId ? ` · 学号 ${member.studentId}` : ''}`,
      iconName: 'users',
      size: 'lg',
      className: 'mem-detail-modal',
      body: memberDetailHTML(member, ctx),
      footer: `<button type="button" class="btn ghost mem-detail-delete" data-detail-action="delete">${icon('trash', 14)}删除队员</button><span class="mem-foot-gap"></span><button type="button" class="btn ghost" data-modal-close>关闭</button><button type="button" class="btn primary" data-detail-action="edit">${icon('edit', 14)}编辑队员</button>`,
      onMount(el, close) {
        el.querySelectorAll('[data-detail-task]').forEach((btn) => {
          btn.addEventListener('click', () => {
            openRecordForm('tasks', { id: btn.dataset.detailTask });
          });
        });
        el.querySelector('[data-detail-action="edit"]')?.addEventListener('click', () => {
          openRecordForm('members', { id: member.id });
        });
        el.querySelector('[data-detail-action="delete"]')?.addEventListener('click', () => {
          confirmDeleteMember(member.id);
        });
        el.querySelector('[data-detail-action="add-task"]')?.addEventListener('click', () => {
          openRecordForm('tasks', {
    defaults: { ownerId: member.id, assigneeIds: [member.id], category: member.group || '机械' },
          });
        });
        el.querySelector('[data-detail-action="view-tasks"]')?.addEventListener('click', () => {
          if (modal && modal.isConnected) close();
          window.location.hash = `#/progress?owner=${encodeURIComponent(member.id)}`;
        });
      },
    });
  }

  async function confirmDeleteMember(memberId) {
    const member = (ctx.summary.members || []).find((item) => item.id === memberId);
    if (!member) {
      toast('队员不存在或已被删除', 'warning');
      return;
    }
    const name = truncate(member.name || '未命名队员', 20);
    const taskCount = num(member.taskCount);
    const taskNote = taskCount > 0
      ? `其名下 ${taskCount} 项任务不会被级联删除：ownerId 会保留，但任务将显示为「未分配」。如需保留归属，请先在「进度跟踪」改派负责人。`
      : '其名下暂无任务；如果任务保留了该队员的 ownerId，将显示为「未分配」，不会级联删除。';
    const ok = await confirmDialog({
      title: `删除队员「${name}」？`,
      message: `删除后，该队员将从名册与统计中移除。${taskNote} 此操作无法在界面中撤销。`,
      confirmText: '删除队员',
      iconName: 'trash',
    });
    if (!ok) return;
    try {
      await deleteRecord('members', memberId);
      toast(`已删除队员「${name}」${taskCount > 0 ? ` · ${taskCount} 项任务待重新分配` : ''}`, 'success');
    } catch (error) {
      toast(error?.message || '删除队员失败', 'error');
    }
  }

  /* ---------------- Toolbar state sync ---------------- */

  function syncControls() {
    root.querySelectorAll('[data-action="set-view"]').forEach((btn) => {
      const active = btn.dataset.view === memUI.view;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-selected', String(active));
    });
    root.querySelectorAll('[data-action="set-group"]').forEach((btn) => {
      const active = (btn.dataset.group || '') === memUI.group;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', String(active));
    });
    const sortSelect = root.querySelector('select[data-mem-sort]');
    if (sortSelect && sortSelect.value !== memUI.sort) sortSelect.value = memUI.sort;
    const input = root.querySelector('#mem-search');
    if (input && input.value !== memUI.q) input.value = memUI.q;
  }

  function syncSearchChrome() {
    const wrap = root.querySelector('.mem-search');
    if (wrap) wrap.classList.toggle('has-value', Boolean(memUI.q));
    const clear = root.querySelector('.mem-search-clear');
    if (clear) clear.hidden = !memUI.q;
  }

  function syncChipCounts() {
    const members = ctx.summary.members || [];
    const query = memUI.q.trim().toLowerCase();
    const searched = members.filter((member) => !query || memberHaystack(member).includes(query));
    root.querySelectorAll('[data-action="set-group"]').forEach((btn) => {
      const group = btn.dataset.group || '';
      const count = group ? searched.filter((member) => member.group === group).length : searched.length;
      const label = btn.querySelector('b');
      if (label) label.textContent = String(count);
    });
  }

  function updateDynamic() {
    if (!resultsEl.isConnected) return;
    resultsEl.innerHTML = resultsInner(ctx);
    const resultLine = root.querySelector('#mem-result-line');
    if (resultLine) resultLine.innerHTML = memResultLineHTML(ctx);
    syncSearchChrome();
    syncChipCounts();
    refreshViz();
  }

  function resetFilters() {
    memUI.q = '';
    memUI.group = '';
    memUI.load = '';
    window.clearTimeout(searchTimer);
    searchTimer = 0;
    syncHash();
    syncControls();
    updateDynamic();
  }

  function removeFilter(key) {
    if (key === 'q') memUI.q = '';
    else if (key === 'group') memUI.group = '';
    else if (key === 'load') memUI.load = '';
    else return;
    window.clearTimeout(searchTimer);
    searchTimer = 0;
    syncHash();
    syncControls();
    updateDynamic();
  }

  /* ---------------- Delegated events ---------------- */

  root.addEventListener('click', (event) => {
    if (event.target.closest('select, input, textarea')) return;
    const chartModeButton = event.target.closest('[data-chart-mode]');
    if (chartModeButton && root.contains(chartModeButton)) {
      const mode = chartModeButton.dataset.mode === 'pie' ? 'pie' : 'donut';
      if (memUI.loadChartMode !== mode) {
        memUI.loadChartMode = mode;
        refreshViz();
      }
      return;
    }
    const el = event.target.closest('[data-action]');
    if (!el || !root.contains(el)) return;
    const action = el.dataset.action;

    if (action === 'add-member') {
      addMember();
    } else if (action === 'open-member') {
      const id = el.dataset.memberId || el.closest('[data-member-id]')?.dataset.memberId;
      if (id) openMemberDetail(id);
    } else if (action === 'edit-member') {
      openRecordForm('members', { id: el.dataset.id });
    } else if (action === 'delete-member') {
      confirmDeleteMember(el.dataset.id);
    } else if (action === 'set-group') {
      const next = el.dataset.group || '';
      if (next === memUI.group) return;
      memUI.group = next;
      syncHash();
      syncControls();
      updateDynamic();
    } else if (action === 'set-view') {
      const next = el.dataset.view === 'list' ? 'list' : 'cards';
      if (next === memUI.view) return;
      memUI.view = next;
      syncHash();
      syncControls();
      updateDynamic();
    } else if (action === 'reset-filters') {
      resetFilters();
    } else if (action === 'clear-member-focus') {
      memUI.member = '';
      focusedScrolled = '';
      updateDynamic();
    } else if (action === 'clear-search') {
      window.clearTimeout(searchTimer);
      searchTimer = 0;
      memUI.q = '';
      syncHash();
      syncControls();
      updateDynamic();
      root.querySelector('#mem-search')?.focus();
    } else if (action === 'remove-filter') {
      removeFilter(el.dataset.removeFilter);
    }
  });

  root.addEventListener('change', (event) => {
    const target = event.target;
    if (target.matches('select[data-mem-sort]')) {
      memUI.sort = SORT_KEYS.includes(target.value) ? target.value : 'default';
      syncHash();
      updateDynamic();
    }
  });

  root.addEventListener('input', (event) => {
    if (event.target.id !== 'mem-search') return;
    memUI.q = event.target.value.slice(0, 80);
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
    if (target.id === 'mem-search') {
      if (event.key === 'Escape' && memUI.q) {
        event.preventDefault();
        window.clearTimeout(searchTimer);
        searchTimer = 0;
        memUI.q = '';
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
    if (target.closest('button, a, select, input, textarea')) return;
    const el = target.closest('[data-action="open-member"]');
    if (!el || el !== target) return;
    event.preventDefault();
    const id = el.dataset.memberId || el.closest('[data-member-id]')?.dataset.memberId;
    if (id) openMemberDetail(id);
  });

  if (focusId) {
    const exists = (ctx.summary.members || []).some((member) => member.id === focusId);
    if (exists) openMemberDetail(focusId);
    else toast('未找到该队员，可能已被删除', 'warning');
  }
  if (missingMember) {
    toast('未找到该队员，可能已被删除', 'warning');
  } else if (memUI.member && focusedScrolled !== memUI.member) {
    const targetId = memUI.member;
    scrollTimer = window.setTimeout(() => {
      scrollTimer = 0;
      if (!resultsEl.isConnected) return;
      const target = [...resultsEl.querySelectorAll('.mem-card[data-member-id], .mem-row[data-member-id]')]
        .find((el) => el.dataset.memberId === targetId);
      if (!target) return;
      focusedScrolled = targetId;
      target.scrollIntoView({ block: 'center', behavior: 'smooth' });
      try { target.focus({ preventScroll: true }); } catch (_) { /* 忽略聚焦限制 */ }
    }, 90);
  }

  return () => {
    window.clearTimeout(searchTimer);
    searchTimer = 0;
    window.clearTimeout(scrollTimer);
    scrollTimer = 0;
    unbindCharts();
  };
}
