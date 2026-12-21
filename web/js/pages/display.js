import { icon } from '../icons.js';
import {
  avatarHTML, emptyHTML, progressHTML, ringHTML, toast,
} from '../ui.js';
import {
  byOrderThenId, clamp, dateParts, daysUntil, dueLabel, escapeHTML, fmtDate, fmtDateTime, num,
} from '../utils.js';
import {
  getDisplayData, getStorageInfo, initVault, onVaultChange, refreshVault, seedFromLegacy,
} from '../vault.js';

/* --------------------------------------------------------------------------
   Constants
   -------------------------------------------------------------------------- */

const GRANULARITIES = [
  { key: 'day', label: '今日', short: '日', tone: 'accent' },
  { key: 'week', label: '本周', short: '周', tone: 'violet' },
  { key: 'month', label: '本月', short: '月', tone: 'warning' },
  { key: 'season', label: '赛季', short: '赛季', tone: 'success' },
];
const GRAN_KEYS = GRANULARITIES.map((item) => item.key);
const GRAN_MAP = new Map(GRANULARITIES.map((item) => [item.key, item]));
const PANELS = ['vehicles', 'tasks', 'members'];
const WEEKDAYS = ['日', '一', '二', '三', '四', '五', '六'];
const AUTO_REFRESH_MS = 15000;
const SPOTLIGHT_MS = 8000;
const RECENT_LIMIT = 6;
const FOCUS_LIMIT = 6;
const MEMBER_TASK_LIMIT = 5;

/* --------------------------------------------------------------------------
   Small helpers
   -------------------------------------------------------------------------- */

function pad2(value) {
  return String(value).padStart(2, '0');
}

function numericOrNull(value) {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function isOverdue(due) {
  if (!due) return false;
  const days = daysUntil(due);
  return days !== null && days < 0;
}

function timeValue(value) {
  if (value === null || value === undefined || value === '') return 0;
  if (typeof value === 'number') return Number.isFinite(value) ? value : 0;
  const parts = dateParts(value);
  if (!parts) return 0;
  return Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour ?? 0, parts.minute ?? 0);
}

function dueSortValue(due) {
  if (!due) return Number.POSITIVE_INFINITY;
  const parts = dateParts(due);
  if (!parts) return Number.POSITIVE_INFINITY;
  return Date.UTC(parts.year, parts.month - 1, parts.day);
}

function compareDue(a, b) {
  const av = dueSortValue(a.due);
  const bv = dueSortValue(b.due);
  if (av !== bv) return av < bv ? -1 : 1;
  return String(a.title).localeCompare(String(b.title), 'zh-CN');
}

function formatUpdatedAt(value) {
  if (value === null || value === undefined || value === '') return '—';
  const target = typeof value === 'number' ? new Date(value) : value;
  return fmtDateTime(target, { year: true }) || '—';
}

function granTag(key) {
  const meta = GRAN_MAP.get(key);
  if (!meta) return '';
  return `<span class="display-tag ${meta.tone}">${escapeHTML(meta.short)}</span>`;
}

function readStorageInfo() {
  try {
    const info = getStorageInfo();
    if (info && typeof info === 'object') {
      return {
        kind: String(info.kind || 'unknown'),
        label: String(info.label || '存储状态未知'),
      };
    }
  } catch (_) { /* ignore storage probe failures */ }
  return { kind: 'unknown', label: '存储状态未知' };
}

/* --------------------------------------------------------------------------
   Data normalisation
   -------------------------------------------------------------------------- */

function buildStats(rawStats, tasks, members) {
  const raw = rawStats && typeof rawStats === 'object' ? rawStats : {};
  const taskTotal = tasks.length;
  const taskDone = tasks.filter((task) => task.status === 'done').length;
  const total = Math.max(0, numericOrNull(raw.total) ?? taskTotal);
  const done = Math.max(0, numericOrNull(raw.done) ?? taskDone);
  const todo = Math.max(0, numericOrNull(raw.todo) ?? Math.max(0, total - done));
  const overdue = Math.max(0, numericOrNull(raw.overdue) ?? tasks.filter((task) => task.status !== 'done' && isOverdue(task.due)).length);
  const rawRate = numericOrNull(raw.completionRate);
  const completionRate = clamp(
    Math.round(rawRate !== null ? rawRate : (total > 0 ? (done / total) * 100 : 0)),
    0,
    100,
  );

  const byGranularity = {};
  for (const key of GRAN_KEYS) {
    const source = raw.byGranularity && typeof raw.byGranularity === 'object' ? raw.byGranularity[key] : null;
    const list = tasks.filter((task) => task.granularity === key);
    const fallbackTotal = list.length;
    const fallbackDone = list.filter((task) => task.status === 'done').length;
    byGranularity[key] = {
      total: Math.max(0, numericOrNull(source?.total) ?? fallbackTotal),
      done: Math.max(0, numericOrNull(source?.done) ?? fallbackDone),
    };
  }

  const byMember = {};
  if (raw.byMember && typeof raw.byMember === 'object') {
    for (const [id, value] of Object.entries(raw.byMember)) {
      if (!value || typeof value !== 'object') continue;
      byMember[String(id)] = {
        total: Math.max(0, numericOrNull(value.total) ?? 0),
        done: Math.max(0, numericOrNull(value.done) ?? 0),
      };
    }
  }
  for (const member of members) {
    if (byMember[member.id]) continue;
    const list = tasks.filter((task) => task.assignees.includes(member.id));
    byMember[member.id] = {
      total: list.length,
      done: list.filter((task) => task.status === 'done').length,
    };
  }

  return { total, done, todo, overdue, completionRate, byGranularity, byMember };
}

function normalizeData(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const rawTeam = src.team && typeof src.team === 'object' ? src.team : {};
  const team = {
    teamName: String(rawTeam.teamName || ''),
    season: String(rawTeam.season || ''),
    goal: String(rawTeam.goal || ''),
    motto: String(rawTeam.motto || ''),
  };

  const members = (Array.isArray(src.members) ? src.members : [])
    .filter((member) => member && typeof member === 'object')
    .map((member, index) => ({
      id: String(member.id ?? `member-${index}`),
      name: String(member.name || '未命名队员'),
      role: String(member.role || ''),
      group: String(member.group || ''),
      order: num(member.order, index),
    }));
  const memberMap = new Map(members.map((member) => [member.id, member]));

  const vehicles = (Array.isArray(src.vehicles) ? src.vehicles : [])
    .filter((vehicle) => vehicle && typeof vehicle === 'object')
    .map((vehicle, index) => ({
      id: String(vehicle.id ?? `vehicle-${index}`),
      name: String(vehicle.name || '未命名车辆'),
      code: String(vehicle.code || ''),
      type: String(vehicle.type || ''),
      status: String(vehicle.status || ''),
      owners: (Array.isArray(vehicle.owners) ? vehicle.owners : (vehicle.ownerId ? [vehicle.ownerId] : []))
        .map((id) => String(id ?? ''))
        .filter(Boolean),
      modules: (Array.isArray(vehicle.modules) ? vehicle.modules : [])
        .filter((mod) => mod && typeof mod === 'object')
        .map((mod, modIndex) => ({
          id: String(mod.id ?? `module-${modIndex}`),
          name: String(mod.name || `模块 ${modIndex + 1}`),
          progress: clamp(num(mod.progress), 0, 100),
          total: Math.max(0, num(mod.total)),
          done: Math.max(0, num(mod.done)),
        })),
      overall: clamp(num(vehicle.overall), 0, 100),
    }));
  const vehicleMap = new Map(vehicles.map((vehicle) => [vehicle.id, vehicle.name]));

  const tasks = (Array.isArray(src.tasks) ? src.tasks : [])
    .filter((task) => task && typeof task === 'object')
    .map((task, index) => {
      const rawAssignees = Array.isArray(task.assignees)
        ? task.assignees
        : (Array.isArray(task.assigneeIds) ? task.assigneeIds : (task.ownerId ? [task.ownerId] : []));
      const assignees = [...new Set(rawAssignees.map((id) => String(id ?? '')).filter(Boolean))];
      const isDone = task.status === 'done' || task.status === '已完成' || task.done === true;
      return {
        id: String(task.id ?? `task-${index}`),
        title: String(task.title || '未命名任务'),
        status: isDone ? 'done' : 'todo',
        granularity: GRAN_KEYS.includes(task.granularity) ? task.granularity : '',
        due: task.due ? String(task.due) : '',
        assignees,
        vehicle: task.vehicle ? String(task.vehicle) : '',
        module: task.module ? String(task.module) : '',
        category: task.category ? String(task.category) : '',
        priority: task.priority ? String(task.priority) : '',
        completedAt: task.completedAt ?? '',
        completedBy: task.completedBy ?? '',
        description: task.description ? String(task.description) : '',
      };
    });

  const stats = buildStats(src.stats, tasks, members);
  return {
    team,
    members,
    memberMap,
    vehicles,
    vehicleMap,
    tasks,
    stats,
    docsCount: Math.max(0, num(src.docsCount)),
    updatedAt: src.updatedAt ?? '',
  };
}

function isEmptyData(data) {
  return data.stats.total === 0 && data.vehicles.length === 0 && data.members.length === 0;
}

/* --------------------------------------------------------------------------
   HTML builders (pure, all dynamic text escaped)
   -------------------------------------------------------------------------- */

function brandHTML(team) {
  const name = team.teamName || 'RoboMaster 战队';
  const subParts = [];
  if (team.goal) {
    subParts.push(`<span class="display-goal">${icon('target', 13)}<span>${escapeHTML(team.goal)}</span></span>`);
  }
  if (team.motto) {
    subParts.push(`<span class="display-motto" title="${escapeHTML(team.motto)}">“${escapeHTML(team.motto)}”</span>`);
  }
  if (!subParts.length) {
    subParts.push('<span class="display-motto">对外展示 · 队伍进度实时看板</span>');
  }
  return `<img class="display-logo" src="/assets/logo.svg" alt="" width="44" height="44" decoding="async">
    <div class="display-brand-text">
      <div class="display-brand-line">
        <h1 class="display-team-name" title="${escapeHTML(name)}">${escapeHTML(name)}</h1>
        ${team.season ? `<span class="display-season">${escapeHTML(team.season)}</span>` : ''}
      </div>
      <div class="display-brand-sub">${subParts.join('')}</div>
    </div>`;
}

function loadingHTML() {
  return `<div class="display-loading">${icon('monitor', 28)}<span>正在读取 Markdown Vault 大屏数据…</span></div>`;
}

function errorHTML(message) {
  return `<div class="display-guide-wrap">
    <section class="display-guide" role="alert">
      <div class="display-guide-icon is-danger">${icon('alert', 34)}</div>
      <div class="display-guide-kicker">Display · Error</div>
      <h2 class="display-guide-title">大屏数据加载失败</h2>
      <p class="display-guide-text">${escapeHTML(message || '未知错误')}</p>
      <div class="display-guide-actions">
        <button type="button" class="btn primary display-btn" data-display-action="refresh">${icon('refresh', 16)}<span>重新加载</span></button>
        <a class="btn display-btn" href="#/dashboard">${icon('close', 15)}<span>退出大屏</span></a>
      </div>
    </section>
  </div>`;
}

function guideHTML() {
  return `<div class="display-guide-wrap">
    <section class="display-guide" aria-labelledby="display-guide-title">
      <div class="display-guide-icon">${icon('monitor', 34)}</div>
      <div class="display-guide-kicker">Markdown Vault · Empty</div>
      <h2 class="display-guide-title" id="display-guide-title">准备大屏数据</h2>
      <p class="display-guide-text">当前 Markdown Vault 为空，还没有队伍、成员、车辆与任务数据。可以从现有平台数据一键生成，随后这里会实时展示队伍进度、任务总览与队员分工。</p>
      <div class="display-guide-actions">
        <button type="button" class="btn primary display-btn" data-display-action="seed">${icon('sparkles', 16)}<span>从现有平台数据生成</span></button>
        <a class="btn display-btn" href="#/tasks">${icon('kanban', 15)}<span>前往任务协作</span></a>
        <a class="btn display-btn" href="#/docs">${icon('folder', 15)}<span>前往文档归档</span></a>
      </div>
      <div class="display-guide-note">生成后可随时刷新；大屏每 15 秒自动同步 Vault 最新数据。</div>
    </section>
  </div>`;
}

function kpisHTML(data, stats) {
  const rate = clamp(Math.round(stats.completionRate), 0, 100);
  const rateTone = rate >= 100 ? 'success' : rate >= 50 ? 'accent' : rate >= 25 ? 'warning' : 'danger';
  const membersWithTasks = data.members.filter((member) => (stats.byMember[member.id]?.total || 0) > 0).length;
  const avgVehicle = data.vehicles.length
    ? Math.round(data.vehicles.reduce((sum, vehicle) => sum + num(vehicle.overall), 0) / data.vehicles.length)
    : 0;
  const overdueTone = stats.overdue > 0 ? 'danger' : 'success';
  const items = [
    {
      label: '未完成', value: stats.todo, unit: '项', iconName: 'circle', tone: 'accent',
      sub: `任务总数 ${stats.total} 项`,
    },
    {
      label: '已完成', value: stats.done, unit: '项', iconName: 'checkCircle', tone: 'success',
      sub: `完成率 ${rate}%`,
    },
    {
      label: '逾期', value: stats.overdue, unit: '项', iconName: 'alert', tone: overdueTone,
      sub: stats.overdue > 0 ? '请优先处理逾期任务' : '当前无逾期任务', alert: stats.overdue > 0,
    },
    {
      label: '成员', value: data.members.length, unit: '人', iconName: 'users', tone: 'violet',
      sub: `有任务 ${membersWithTasks} 人`,
    },
    {
      label: '车辆', value: data.vehicles.length, unit: '台', iconName: 'car', tone: 'cyan',
      sub: data.vehicles.length ? `平均进度 ${avgVehicle}%` : '暂无车辆',
    },
  ];
  return `<section class="display-kpis" aria-label="核心指标">
    <div class="display-kpi display-kpi-rate is-${rateTone}">
      <div class="display-kpi-label">${icon('trendingUp', 14)}<span>整体任务完成率</span></div>
      <div class="display-kpi-rate-row">
        <div class="display-kpi-value tone">${rate}<small>%</small></div>
        <div class="display-kpi-rate-sub">${stats.done} / ${stats.total} 项已完成</div>
      </div>
      ${progressHTML(rate, { tone: rateTone, size: 'thick', label: '整体任务完成率' })}
    </div>
    ${items.map((item) => `<div class="display-kpi is-${item.tone}">
      <div class="display-kpi-label">${icon(item.iconName, 14)}<span>${escapeHTML(item.label)}</span></div>
      <div class="display-kpi-value${item.alert ? ' tone' : ''}">${escapeHTML(item.value)}<small>${escapeHTML(item.unit)}</small></div>
      <div class="display-kpi-sub">${escapeHTML(item.sub)}</div>
    </div>`).join('')}
  </section>`;
}

function panelHTML(key, iconName, title, meta, body) {
  return `<section class="display-panel display-panel-${key}" data-display-panel="${key}" aria-label="${escapeHTML(title)}">
    <header class="display-panel-head">
      <div class="display-panel-title">${icon(iconName, 18)}<span>${escapeHTML(title)}</span>${meta ? `<span class="display-panel-count">${escapeHTML(meta)}</span>` : ''}</div>
    </header>
    <div class="display-panel-body">${body}</div>
  </section>`;
}

function vehiclesHTML(data) {
  const { vehicles, memberMap } = data;
  if (!vehicles.length) {
    return emptyHTML({
      iconName: 'car',
      title: '暂无车辆数据',
      text: '在车辆页维护车辆与模块进度后，这里会按整车进度自动展示。',
    });
  }
  const sorted = [...vehicles].sort((a, b) => (
    num(b.overall) - num(a.overall) || String(a.name).localeCompare(String(b.name), 'zh-CN')
  ));
  const cards = sorted.map((vehicle) => {
    const overall = clamp(Math.round(num(vehicle.overall)), 0, 100);
    const tone = overall >= 100 ? 'success' : overall >= 60 ? 'accent' : overall >= 30 ? 'warning' : 'danger';
    const owners = vehicle.owners.map((id) => memberMap.get(id)).filter(Boolean);
    let ownersHTML = '<span class="display-owners-empty">未指定负责人</span>';
    if (owners.length) {
      const names = owners.map((member) => member.name);
      const label = names.length > 3 ? `${names.slice(0, 3).join('、')} 等 ${names.length} 人` : names.join('、');
      ownersHTML = `<span class="display-owners">
        ${owners.slice(0, 4).map((member) => avatarHTML(member.name, {
          size: 'sm',
          title: `${member.name}${member.role ? ` · ${member.role}` : ''}`,
        })).join('')}
        ${owners.length > 4 ? `<span class="display-owners-more">+${owners.length - 4}</span>` : ''}
        <span class="display-owner-names" title="${escapeHTML(label)}">${escapeHTML(label)}</span>
      </span>`;
    }
    const modulesHTML = vehicle.modules.length ? `<div class="display-modules">${vehicle.modules.map((mod) => {
      const pct = clamp(Math.round(num(mod.progress)), 0, 100);
      const value = mod.total > 0 ? `${mod.done}/${mod.total}` : `${pct}%`;
      const modTone = pct >= 100 ? 'success' : pct >= 50 ? 'accent' : 'warning';
      return `<div class="display-module" title="${escapeHTML(`${mod.name} · ${pct}%（${value}）`)}">
        <div class="display-module-head">
          <span class="display-module-name">${escapeHTML(mod.name)}</span>
          <b class="display-module-val">${escapeHTML(value)}</b>
        </div>
        ${progressHTML(pct, { tone: modTone, size: 'thin', label: `${vehicle.name} ${mod.name} 进度` })}
      </div>`;
    }).join('')}</div>` : '';
    return `<article class="display-vehicle">
      <div class="display-vehicle-head">
        <div class="display-vehicle-title">
          <div class="display-vehicle-tags">
            ${vehicle.type ? `<span class="display-tag accent">${escapeHTML(vehicle.type)}</span>` : ''}
            ${vehicle.status ? `<span class="display-tag">${escapeHTML(vehicle.status)}</span>` : ''}
            ${vehicle.code ? `<span class="display-vehicle-code">${escapeHTML(vehicle.code)}</span>` : ''}
          </div>
          <h3 class="display-vehicle-name" title="${escapeHTML(vehicle.name)}">${escapeHTML(vehicle.name)}</h3>
        </div>
        <div class="display-vehicle-pct ${tone}"><b>${overall}</b><small>%</small></div>
      </div>
      ${progressHTML(overall, { tone, size: 'thick', label: `${vehicle.name} 整车进度` })}
      <div class="display-vehicle-foot">${ownersHTML}</div>
      ${modulesHTML}
    </article>`;
  }).join('');
  return `<div class="display-vehicle-list">${cards}</div>`;
}

function tasksHTML(data, stats) {
  const { tasks, memberMap, vehicleMap } = data;

  const granHTML = `<div class="display-gran-grid">${GRANULARITIES.map(({ key, label }) => {
    const source = stats.byGranularity[key] || { total: 0, done: 0 };
    const total = Math.max(0, num(source.total));
    const done = Math.min(total, Math.max(0, num(source.done)));
    const todo = Math.max(0, total - done);
    const rate = total > 0 ? Math.round((done / total) * 100) : 0;
    const tone = total === 0 ? 'accent' : rate >= 100 ? 'success' : rate >= 50 ? 'accent' : 'warning';
    return `<div class="display-gran${total === 0 ? ' is-empty' : ''}">
      <div class="display-gran-head">
        <span class="display-gran-label">${icon('calendar', 13)}<span>${escapeHTML(label)}</span></span>
        <span class="display-gran-todo${todo > 0 ? ' has-todo' : ''}">未完成 <b>${todo}</b></span>
      </div>
      <div class="display-gran-body">
        ${ringHTML(rate, { size: 58, stroke: 6, tone, ariaLabel: `${label}完成率 ${rate}%` })}
        <div class="display-gran-meta">
          <div class="display-gran-count"><b>${done}</b><span>/ ${total}</span></div>
          <div class="display-gran-caption">已完成 / 总数</div>
        </div>
      </div>
    </div>`;
  }).join('')}</div>`;

  const completed = tasks
    .filter((task) => task.status === 'done')
    .sort((a, b) => timeValue(b.completedAt) - timeValue(a.completedAt) || String(a.title).localeCompare(String(b.title), 'zh-CN'))
    .slice(0, RECENT_LIMIT);
  const recentHTML = completed.length ? `<ul class="display-recent-list">${completed.map((task) => {
    const completer = memberMap.get(String(task.completedBy))?.name
      || String(task.completedBy || '')
      || task.assignees.map((id) => memberMap.get(id)?.name).filter(Boolean)[0]
      || '未记录';
    const when = task.completedAt ? fmtDateTime(task.completedAt) : '时间未记录';
    return `<li class="display-recent-item">
      <span class="display-recent-ico success">${icon('checkCircle', 15)}</span>
      <div class="display-recent-main">
        <div class="display-recent-title" title="${escapeHTML(task.title)}">${escapeHTML(task.title)}</div>
        <div class="display-recent-sub">${escapeHTML(completer)} · ${escapeHTML(when)}</div>
      </div>
      ${granTag(task.granularity)}
    </li>`;
  }).join('')}</ul>` : '<div class="display-inline-empty">暂无已完成任务</div>';

  const pending = tasks
    .filter((task) => task.status !== 'done')
    .sort(compareDue)
    .slice(0, FOCUS_LIMIT);
  const focusHTML = pending.length ? `<ul class="display-focus-list">${pending.map((task) => {
    const due = dueLabel(task.due, false);
    const overdue = due.tone === 'danger';
    const assignees = task.assignees.map((id) => memberMap.get(id)?.name).filter(Boolean);
    const vehicleName = task.vehicle ? (vehicleMap.get(task.vehicle) || task.vehicle) : '';
    const metaParts = [];
    if (assignees.length) {
      metaParts.push(assignees.length > 2 ? `${assignees.slice(0, 2).join('、')} 等 ${assignees.length} 人` : assignees.join('、'));
    } else {
      metaParts.push('待认领');
    }
    if (vehicleName) metaParts.push(vehicleName);
    return `<li class="display-focus-item${overdue ? ' is-overdue' : ''}">
      <span class="display-focus-ico">${icon(overdue ? 'alert' : 'circle', 15)}</span>
      <div class="display-focus-main">
        <div class="display-focus-title" title="${escapeHTML(task.title)}">${escapeHTML(task.title)}</div>
        <div class="display-focus-sub">${escapeHTML(metaParts.join(' · '))}</div>
      </div>
      <div class="display-focus-meta">
        ${granTag(task.granularity)}
        ${task.due ? `<span class="display-due ${due.tone}">${escapeHTML(due.text)}</span>` : '<span class="display-due">未设截止</span>'}
      </div>
    </li>`;
  }).join('')}</ul>` : '<div class="display-inline-empty">暂无未完成任务</div>';

  const notice = tasks.length === 0
    ? `<div class="display-notice">${icon('info', 14)}<span>Vault 中还没有任务，四个颗粒度均为 0/0。</span></div>`
    : '';
  const focusMeta = pending.length
    ? `${stats.overdue > 0 ? `逾期 ${stats.overdue} 项 · ` : ''}按截止日期`
    : '全部完成';
  return `${notice}${granHTML}
    <div class="display-subhead">
      <span class="display-subhead-title">${icon('sparkles', 14)}<span>最近完成</span></span>
      <span class="display-subhead-meta">${completed.length ? `最近 ${completed.length} 项` : '暂无记录'}</span>
    </div>
    ${recentHTML}
    <div class="display-subhead">
      <span class="display-subhead-title">${icon('alert', 14)}<span>逾期 / 未完成重点</span></span>
      <span class="display-subhead-meta">${escapeHTML(focusMeta)}</span>
    </div>
    ${focusHTML}`;
}

function membersHTML(data, stats) {
  const { members, tasks } = data;
  if (!members.length) {
    return emptyHTML({
      iconName: 'users',
      title: '暂无成员数据',
      text: '从现有平台数据生成，或在任务协作中维护队员与任务分工。',
      action: '<button type="button" class="btn sm" data-display-action="seed">从现有平台数据生成</button>',
    });
  }
  const sorted = [...members].sort(byOrderThenId);
  const cards = sorted.map((member) => {
    const memberTasks = tasks.filter((task) => task.assignees.includes(member.id));
    const rawStat = stats.byMember[member.id];
    const total = rawStat ? Math.max(0, num(rawStat.total)) : memberTasks.length;
    const done = rawStat
      ? Math.min(total, Math.max(0, num(rawStat.done)))
      : memberTasks.filter((task) => task.status === 'done').length;
    const rate = total > 0 ? Math.round((done / total) * 100) : 0;
    const tone = total === 0 ? 'accent' : rate >= 100 ? 'success' : rate >= 50 ? 'accent' : 'warning';
    const ordered = [...memberTasks].sort((a, b) => {
      if (a.status !== b.status) return a.status === 'done' ? 1 : -1;
      return compareDue(a, b);
    });
    const shown = ordered.slice(0, MEMBER_TASK_LIMIT);
    const rest = ordered.length - shown.length;
    const roleText = [member.role, member.group].filter(Boolean).join(' · ') || '队员';
    const listHTML = shown.length
      ? `<ul class="display-member-tasks">${shown.map((task) => {
        const isDone = task.status === 'done';
        const due = dueLabel(task.due, isDone);
        const overdue = !isDone && due.tone === 'danger';
        const dueText = task.due ? (isDone ? fmtDate(task.due) : due.text) : '';
        return `<li class="display-member-task${isDone ? ' is-done' : ''}${overdue ? ' is-overdue' : ''}">
          <span class="display-task-state">${icon(isDone ? 'checkCircle' : 'circle', 14)}</span>
          <span class="display-task-title" title="${escapeHTML(task.title)}">${escapeHTML(task.title)}</span>
          ${granTag(task.granularity)}
          ${dueText ? `<span class="display-task-due${overdue ? ' danger' : ''}">${escapeHTML(dueText)}</span>` : ''}
        </li>`;
      }).join('')}</ul>${rest > 0 ? `<div class="display-member-more">另有 ${rest} 项任务</div>` : ''}`
      : '<div class="display-member-empty">暂无任务</div>';
    return `<article class="display-member">
      <div class="display-member-head">
        ${avatarHTML(member.name, { size: 'md' })}
        <div class="display-member-id">
          <div class="display-member-name" title="${escapeHTML(member.name)}">${escapeHTML(member.name)}</div>
          <div class="display-member-role" title="${escapeHTML(roleText)}">${escapeHTML(roleText)}</div>
        </div>
        <div class="display-member-stat" title="已完成 / 总任务"><b>${done}/${total}</b><small>${rate}%</small></div>
      </div>
      ${progressHTML(rate, { tone, size: 'thin', label: `${member.name} 任务完成度` })}
      ${listHTML}
    </article>`;
  }).join('');
  return `<div class="display-members-grid">${cards}</div>`;
}

function bodyHTML(data) {
  if (isEmptyData(data)) return guideHTML();
  const { stats } = data;
  const rate = clamp(Math.round(stats.completionRate), 0, 100);
  return `${kpisHTML(data, stats)}
    <div class="display-main">
      ${panelHTML('vehicles', 'car', '车辆进度', `${data.vehicles.length} 台`, vehiclesHTML(data))}
      ${panelHTML('tasks', 'kanban', '任务总览', `共 ${stats.total} 项 · 完成率 ${rate}%`, tasksHTML(data, stats))}
      ${panelHTML('members', 'users', '队员任务', `${data.members.length} 人`, membersHTML(data, stats))}
    </div>`;
}

function footerHTML(data, spotlightOn) {
  const empty = isEmptyData(data);
  const spotlight = empty ? '' : `<span class="display-foot-item">${icon('sparkles', 13)}<span>聚焦轮播</span></span>
      <button type="button" class="btn display-btn sm" data-display-action="spotlight" aria-pressed="${spotlightOn ? 'true' : 'false'}">${spotlightOn ? `${icon('pause', 13)}<span>暂停轮播</span>` : `${icon('play', 13)}<span>开始轮播</span>`}</button>`;
  return `<div class="display-foot-left">
      <span class="display-foot-item">${icon('folder', 14)}<span>文档归档 <b>${escapeHTML(data.docsCount)}</b> 篇文档</span></span>
      <span class="display-foot-item">${icon('clock', 14)}<span>更新时间 <b>${escapeHTML(formatUpdatedAt(data.updatedAt))}</b></span></span>
      <span class="display-foot-item">${icon('refresh', 13)}<span>每 ${AUTO_REFRESH_MS / 1000} 秒自动刷新</span></span>
    </div>
    <div class="display-foot-right">${spotlight}</div>`;
}

function shellHTML() {
  return `<header class="display-top">
      <div class="display-brand" data-display-brand></div>
      <div class="display-live" aria-label="对外展示进行中"><span class="display-live-dot" aria-hidden="true"></span><span>对外展示 · LIVE</span></div>
      <div class="display-top-right">
        <div class="display-clock-wrap">
          <div class="display-clock" data-display-clock aria-label="当前时间">--:--:--</div>
          <div class="display-date" data-display-date></div>
        </div>
        <div class="display-top-actions">
          <span class="display-storage" data-display-storage title="存储状态"><span class="dot accent" aria-hidden="true"></span><span class="display-storage-label" data-display-storage-label>读取中</span></span>
          <button type="button" class="btn display-btn" data-display-action="fullscreen" aria-pressed="false">${icon('maximize', 15)}<span>全屏</span></button>
          <button type="button" class="btn display-btn" data-display-action="refresh">${icon('refresh', 15)}<span>刷新数据</span></button>
          <a class="btn display-btn display-exit" href="#/dashboard">${icon('close', 15)}<span>退出大屏</span></a>
        </div>
      </div>
    </header>
    <div class="display-body" data-display-body>${loadingHTML()}</div>
    <footer class="display-foot" data-display-foot></footer>`;
}

/* --------------------------------------------------------------------------
   Page render
   -------------------------------------------------------------------------- */

export async function render(root, ctx) {
  let disposed = false;
  let data = null;
  let loadToken = 0;
  let refreshing = false;
  let seeding = false;
  let autoBusy = false;
  let lastAutoAt = 0;
  let clockTimer = 0;
  let autoTimer = 0;
  let spotlightTimer = 0;
  let spotlightIndex = 0;
  let lastDataSig = '';
  let unsubscribe = null;
  const reduceMotion = Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches);
  let spotlightOn = !reduceMotion;

  root.classList.add('display-page');
  root.innerHTML = shellHTML();

  const brandEl = root.querySelector('[data-display-brand]');
  const bodyEl = root.querySelector('[data-display-body]');
  const footEl = root.querySelector('[data-display-foot]');
  const storageEl = root.querySelector('[data-display-storage]');
  const storageLabelEl = root.querySelector('[data-display-storage-label]');
  const clockEl = root.querySelector('[data-display-clock]');
  const dateEl = root.querySelector('[data-display-date]');

  const updateClock = () => {
    const now = new Date();
    if (clockEl) {
      clockEl.textContent = `${pad2(now.getHours())}:${pad2(now.getMinutes())}:${pad2(now.getSeconds())}`;
    }
    if (dateEl) {
      const text = `${now.getFullYear()}年${now.getMonth() + 1}月${now.getDate()}日 星期${WEEKDAYS[now.getDay()]}`;
      if (dateEl.textContent !== text) dateEl.textContent = text;
    }
  };

  const applySpotlight = () => {
    root.querySelectorAll('[data-display-panel]').forEach((panel) => {
      const active = spotlightOn && panel.dataset.displayPanel === PANELS[spotlightIndex % PANELS.length];
      panel.classList.toggle('is-spotlight', active);
    });
  };

  const syncSpotlightButton = () => {
    const btn = root.querySelector('[data-display-action="spotlight"]');
    if (!btn) return;
    btn.setAttribute('aria-pressed', spotlightOn ? 'true' : 'false');
    btn.innerHTML = spotlightOn
      ? `${icon('pause', 13)}<span>暂停轮播</span>`
      : `${icon('play', 13)}<span>开始轮播</span>`;
  };

  const restartSpotlight = () => {
    if (spotlightTimer) {
      window.clearInterval(spotlightTimer);
      spotlightTimer = 0;
    }
    if (spotlightOn) {
      spotlightTimer = window.setInterval(() => {
        if (disposed || document.visibilityState === 'hidden') return;
        if (!root.querySelector('[data-display-panel]')) return;
        spotlightIndex = (spotlightIndex + 1) % PANELS.length;
        applySpotlight();
      }, SPOTLIGHT_MS);
    }
    applySpotlight();
    syncSpotlightButton();
  };

  const draw = ({ preserveScroll = true } = {}) => {
    if (disposed) return;
    const normalized = normalizeData(data);
    const storage = readStorageInfo();
    const scrollTop = root.scrollTop;
    const panelScroll = new Map();
    root.querySelectorAll('[data-display-panel]').forEach((panel) => {
      const scroller = panel.querySelector('.display-panel-body');
      if (scroller) panelScroll.set(panel.dataset.displayPanel, scroller.scrollTop);
    });

    if (brandEl) brandEl.innerHTML = brandHTML(normalized.team);
    if (storageLabelEl) storageLabelEl.textContent = storage.label;
    if (storageEl) storageEl.title = `存储状态：${storage.label}`;
    if (bodyEl) bodyEl.innerHTML = bodyHTML(normalized);
    if (footEl) footEl.innerHTML = footerHTML(normalized, spotlightOn);
    applySpotlight();

    root.querySelectorAll('[data-display-panel]').forEach((panel) => {
      const key = panel.dataset.displayPanel;
      if (!panelScroll.has(key)) return;
      const scroller = panel.querySelector('.display-panel-body');
      if (scroller) scroller.scrollTop = panelScroll.get(key);
    });
    root.scrollTop = preserveScroll ? scrollTop : 0;
  };

  const load = async ({ reason = 'auto', preserveScroll = true } = {}) => {
    const token = (loadToken += 1);
    try {
      const next = await getDisplayData();
      if (disposed || token !== loadToken) return false;
      const sig = JSON.stringify(next);
      if (sig === lastDataSig) return true;
      lastDataSig = sig;
      data = next && typeof next === 'object' ? next : {};
      draw({ preserveScroll });
      return true;
    } catch (error) {
      if (disposed || token !== loadToken) return false;
      if (!data) {
        if (bodyEl) bodyEl.innerHTML = errorHTML(error?.message || '无法读取 Vault 数据');
        if (footEl) footEl.innerHTML = '';
      }
      if (reason !== 'auto' && reason !== 'change') {
        toast(`读取大屏数据失败：${error?.message || '未知错误'}`, 'error');
      }
      return false;
    }
  };

  const syncFullscreenButton = () => {
    const btn = root.querySelector('[data-display-action="fullscreen"]');
    if (!btn) return;
    const active = Boolean(document.fullscreenElement);
    btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    btn.innerHTML = active
      ? `${icon('close', 15)}<span>退出全屏</span>`
      : `${icon('maximize', 15)}<span>全屏</span>`;
  };

  const toggleFullscreen = async () => {
    try {
      if (document.fullscreenElement) {
        await document.exitFullscreen();
      } else if (typeof document.documentElement.requestFullscreen === 'function') {
        await document.documentElement.requestFullscreen();
      } else {
        toast('当前浏览器不支持全屏显示', 'warning');
      }
    } catch (error) {
      toast(`全屏切换失败：${error?.message || '浏览器拒绝了全屏请求'}`, 'warning');
    }
  };

  const toggleSpotlight = () => {
    spotlightOn = !spotlightOn;
    restartSpotlight();
  };

  const handleRefresh = async () => {
    if (disposed || refreshing || seeding) return;
    refreshing = true;
    const btn = root.querySelector('[data-display-action="refresh"]');
    btn?.classList.add('is-loading');
    try {
      // initVault 幂等：初始化失败后点击「重新加载」也能恢复
      await initVault();
      if (disposed) return;
      await refreshVault();
      if (disposed) return;
      const ok = await load({ reason: 'manual' });
      if (ok && !disposed) toast('大屏数据已刷新', 'success');
    } catch (error) {
      if (!disposed) toast(`刷新数据失败：${error?.message || '未知错误'}`, 'error');
    } finally {
      refreshing = false;
      btn?.classList.remove('is-loading');
    }
  };

  const autoRefresh = async () => {
    if (disposed || autoBusy || refreshing || seeding) return;
    if (document.visibilityState === 'hidden') return;
    autoBusy = true;
    try {
      await refreshVault();
      if (disposed) return;
      await load({ reason: 'auto', preserveScroll: true });
    } catch (error) {
      console.warn('大屏自动刷新失败', error);
    } finally {
      autoBusy = false;
      lastAutoAt = Date.now();
    }
  };

  const handleSeed = async () => {
    if (disposed || seeding) return;
    seeding = true;
    root.querySelectorAll('[data-display-action="seed"]').forEach((btn) => {
      btn.disabled = true;
      btn.classList.add('is-loading');
    });
    try {
      const state = ctx?.state || {};
      const legacy = state.rawData || state.data || ctx?.data || null;
      await seedFromLegacy(legacy);
      if (disposed) return;
      const ok = await load({ reason: 'seed', preserveScroll: false });
      if (ok && !disposed) {
        const stillEmpty = isEmptyData(normalizeData(data));
        if (stillEmpty) toast('现有平台数据为空，未能生成大屏数据', 'warning');
        else toast('已从现有平台数据生成大屏数据', 'success');
      }
    } catch (error) {
      if (!disposed) toast(`生成大屏数据失败：${error?.message || '未知错误'}`, 'error');
    } finally {
      seeding = false;
      if (!disposed) {
        root.querySelectorAll('[data-display-action="seed"]').forEach((btn) => {
          btn.disabled = false;
          btn.classList.remove('is-loading');
        });
      }
    }
  };

  const onClick = (event) => {
    const target = event.target instanceof Element ? event.target.closest('[data-display-action]') : null;
    if (!target || !root.contains(target)) return;
    const action = target.dataset.displayAction;
    if (action === 'fullscreen') {
      event.preventDefault();
      void toggleFullscreen();
    } else if (action === 'refresh') {
      event.preventDefault();
      void handleRefresh();
    } else if (action === 'seed') {
      event.preventDefault();
      void handleSeed();
    } else if (action === 'spotlight') {
      event.preventDefault();
      toggleSpotlight();
    }
  };

  const onFullscreenChange = () => syncFullscreenButton();

  const onVisibilityChange = () => {
    if (disposed || document.visibilityState === 'hidden') return;
    if (Date.now() - lastAutoAt < 3000) return;
    void autoRefresh();
  };

  const boot = async () => {
    try {
      await initVault();
    } catch (error) {
      if (disposed) return;
      if (bodyEl) bodyEl.innerHTML = errorHTML(error?.message || '初始化 Markdown Vault 失败');
      if (footEl) footEl.innerHTML = '';
      toast(`初始化 Markdown Vault 失败：${error?.message || '未知错误'}`, 'error');
      return;
    }
    if (disposed) return;
    await load({ reason: 'initial', preserveScroll: false });
  };

  try {
    unsubscribe = onVaultChange(() => {
      if (disposed || seeding) return;
      void load({ reason: 'change', preserveScroll: true });
    });
  } catch (error) {
    console.warn('订阅 Vault 变更失败', error);
  }

  updateClock();
  clockTimer = window.setInterval(updateClock, 1000);
  autoTimer = window.setInterval(() => { void autoRefresh(); }, AUTO_REFRESH_MS);
  restartSpotlight();
  syncFullscreenButton();
  root.addEventListener('click', onClick);
  document.addEventListener('fullscreenchange', onFullscreenChange);
  document.addEventListener('visibilitychange', onVisibilityChange);

  await boot();

  return () => {
    if (disposed) return;
    disposed = true;
    window.clearInterval(clockTimer);
    window.clearInterval(autoTimer);
    if (spotlightTimer) window.clearInterval(spotlightTimer);
    root.removeEventListener('click', onClick);
    document.removeEventListener('fullscreenchange', onFullscreenChange);
    document.removeEventListener('visibilitychange', onVisibilityChange);
    if (typeof unsubscribe === 'function') {
      try { unsubscribe(); } catch (_) { /* ignore */ }
    }
    root.classList.remove('display-page');
    root.innerHTML = '';
  };
}
