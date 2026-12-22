import { icon } from '../icons.js';
import {
  avatarHTML, emptyHTML, progressHTML, ringHTML, toast,
} from '../ui.js';
import {
  byOrderThenId, clamp, daysUntil, dueLabel, escapeHTML, fmtDate, fmtDateTime, num, todayISO,
} from '../utils.js';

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
const PANELS = ['vehicles', 'tasks', 'members', 'printers'];
const WEEKDAYS = ['日', '一', '二', '三', '四', '五', '六'];
const AUTO_REFRESH_MS = 15000;
const SPOTLIGHT_MS = 8000;
const RECENT_LIMIT = 6;
const FOCUS_LIMIT = 6;
const MEMBER_TASK_LIMIT = 5;
const DISPLAY_URL = '/api/display';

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

function compareDue(a, b) {
  const da = a.dueDate || '9999-99-99';
  const db = b.dueDate || '9999-99-99';
  if (da !== db) return da < db ? -1 : 1;
  return String(a.title).localeCompare(String(b.title), 'zh-CN');
}

function formatUpdatedAt(value) {
  if (value === null || value === undefined || value === '') return '—';
  const target = typeof value === 'number' ? new Date(value) : value;
  return fmtDateTime(target, { year: true }) || '—';
}

function formatRemaining(minutes) {
  const value = Math.max(0, Math.round(num(minutes, 0)));
  if (value >= 60) {
    const hours = Math.floor(value / 60);
    const rest = value % 60;
    return rest > 0 ? `${hours} 小时 ${rest} 分钟` : `${hours} 小时`;
  }
  return `${value} 分钟`;
}

function granTag(key) {
  const meta = GRAN_MAP.get(key);
  if (!meta) return '';
  return `<span class="display-tag ${meta.tone}">${escapeHTML(meta.short)}</span>`;
}

function countdownMeta(competitionDate, today = todayISO()) {
  const raw = String(competitionDate || '').trim();
  if (!raw) return null;
  const days = daysUntil(raw, today);
  if (days === null) return null;
  if (days > 0) {
    return {
      text: `距比赛 ${days} 天`,
      tone: days <= 3 ? 'danger' : days <= 7 ? 'warning' : 'accent',
      days,
    };
  }
  if (days === 0) return { text: '今日开赛', tone: 'danger', days: 0 };
  return { text: `已过 ${Math.abs(days)} 天`, tone: 'neutral', days };
}

/* --------------------------------------------------------------------------
   Data normalisation · GET /api/display 只读脱敏载荷
   -------------------------------------------------------------------------- */

function normalizeData(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const rawTeam = src.team && typeof src.team === 'object' ? src.team : {};
  const team = {
    teamName: String(rawTeam.teamName || ''),
    season: String(rawTeam.season || ''),
    goal: String(rawTeam.goal || ''),
    motto: String(rawTeam.motto || ''),
    competitionDate: String(rawTeam.competitionDate || ''),
    operations: clamp(Math.round(num(rawTeam.operations, 0)), 0, 100),
    overall: clamp(Math.round(num(rawTeam.overall, 0)), 0, 100),
    groups: {
      mechanical: clamp(Math.round(num(rawTeam.groups?.mechanical, 0)), 0, 100),
      electrical: clamp(Math.round(num(rawTeam.groups?.electrical, 0)), 0, 100),
      algorithm: clamp(Math.round(num(rawTeam.groups?.algorithm, 0)), 0, 100),
      hardware: clamp(Math.round(num(rawTeam.groups?.hardware, 0)), 0, 100),
    },
  };

  const members = (Array.isArray(src.members) ? src.members : [])
    .filter((member) => member && typeof member === 'object')
    .map((member, index) => ({
      id: String(member.id ?? `member-${index}`),
      name: String(member.name || '未命名队员'),
      group: String(member.group || ''),
      role: String(member.role || ''),
      status: String(member.status || ''),
      avgProgress: clamp(Math.round(num(member.avgProgress, 0)), 0, 100),
      taskCount: Math.max(0, Math.round(num(member.taskCount, 0))),
      activeCount: Math.max(0, Math.round(num(member.activeCount, 0))),
      doneCount: Math.max(0, Math.round(num(member.doneCount, 0))),
      workloadPct: clamp(Math.round(num(member.workloadPct, 0)), 0, 100),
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
      icon: String(vehicle.icon || ''),
      tone: String(vehicle.tone || ''),
      status: String(vehicle.status || ''),
      overall: clamp(Math.round(num(vehicle.overall, 0)), 0, 100),
      progress: {
        mechanical: clamp(Math.round(num(vehicle.progress?.mechanical, 0)), 0, 100),
        electrical: clamp(Math.round(num(vehicle.progress?.electrical, 0)), 0, 100),
        algorithm: clamp(Math.round(num(vehicle.progress?.algorithm, 0)), 0, 100),
        hardware: clamp(Math.round(num(vehicle.progress?.hardware, 0)), 0, 100),
      },
      commissioned: vehicle.commissioned === true,
      serviceStatus: String(vehicle.serviceStatus || ''),
      checklistDone: Math.max(0, Math.round(num(vehicle.checklistDone, 0))),
      checklistTotal: Math.max(0, Math.round(num(vehicle.checklistTotal, 0))),
      modules: (Array.isArray(vehicle.modules) ? vehicle.modules : [])
        .filter((mod) => mod && typeof mod === 'object')
        .map((mod, modIndex) => ({
          id: String(mod.id ?? `module-${modIndex}`),
          name: String(mod.name || `模块 ${modIndex + 1}`),
          progress: clamp(Math.round(num(mod.progress, 0)), 0, 100),
          manualProgress: clamp(Math.round(num(mod.manualProgress, 0)), 0, 100),
          drivenByTasks: mod.drivenByTasks === true,
          taskCount: Math.max(0, Math.round(num(mod.taskCount, 0))),
          doneCount: Math.max(0, Math.round(num(mod.doneCount, 0))),
        })),
    }));
  const vehicleMap = new Map(vehicles.map((vehicle) => [vehicle.id, vehicle]));

  const rawTasks = src.tasks && typeof src.tasks === 'object' ? src.tasks : {};
  const tasks = (Array.isArray(rawTasks.items) ? rawTasks.items : [])
    .filter((task) => task && typeof task === 'object')
    .map((task, index) => {
      const rawAssignees = Array.isArray(task.assigneeIds)
        ? task.assigneeIds
        : (task.ownerId ? [task.ownerId] : []);
      const assigneeIds = [...new Set(rawAssignees.map((id) => String(id ?? '').trim()).filter(Boolean))];
      const status = String(task.status || '待开始');
      return {
        id: String(task.id ?? `task-${index}`),
        title: String(task.title || '未命名任务'),
        vehicleId: String(task.vehicleId || ''),
        category: String(task.category || ''),
        ownerId: String(task.ownerId || ''),
        ownerName: String(task.ownerName || ''),
        assigneeIds,
        status,
        done: status === '已完成',
        priority: String(task.priority || ''),
        progress: clamp(Math.round(num(task.progress, 0)), 0, 100),
        dueDate: String(task.dueDate || ''),
        granularity: GRAN_KEYS.includes(task.granularity) ? task.granularity : '',
      };
    });

  const doneFallback = tasks.filter((task) => task.done).length;
  const totalFallback = tasks.length;
  const total = numericOrNull(rawTasks.total) === null ? totalFallback : Math.max(0, Math.round(num(rawTasks.total, totalFallback)));
  const done = numericOrNull(rawTasks.done) === null ? doneFallback : Math.max(0, Math.round(num(rawTasks.done, doneFallback)));
  const stats = {
    total,
    todo: Math.max(0, Math.round(num(rawTasks.todo, tasks.filter((task) => task.status === '待开始').length))),
    doing: Math.max(0, Math.round(num(rawTasks.doing, tasks.filter((task) => task.status === '进行中').length))),
    review: Math.max(0, Math.round(num(rawTasks.review, tasks.filter((task) => task.status === '待验收').length))),
    done,
    blocked: Math.max(0, Math.round(num(rawTasks.blocked, tasks.filter((task) => task.status === '受阻').length))),
    overdue: Math.max(0, Math.round(num(rawTasks.overdue, 0))),
    completionRate: clamp(
      Math.round(numericOrNull(rawTasks.completionRate) === null
        ? (total > 0 ? (done / total) * 100 : 0)
        : num(rawTasks.completionRate, 0)),
      0,
      100,
    ),
  };

  const byGranularity = {};
  for (const key of GRAN_KEYS) {
    const list = tasks.filter((task) => task.granularity === key);
    byGranularity[key] = {
      total: list.length,
      done: list.filter((task) => task.done).length,
    };
  }

  const rawPrinters = src.printers && typeof src.printers === 'object' ? src.printers : {};
  const printerItems = (Array.isArray(rawPrinters.items) ? rawPrinters.items : [])
    .filter((printer) => printer && typeof printer === 'object')
    .map((printer, index) => ({
      id: String(printer.id ?? `printer-${index}`),
      name: String(printer.name || `打印机 ${index + 1}`),
      state: String(printer.state || ''),
      stateLabel: String(printer.stateLabel || ''),
      percentage: numericOrNull(printer.percentage),
      remainingMinutes: numericOrNull(printer.remainingMinutes),
    }));
  const printers = {
    total: Math.max(0, Math.round(num(rawPrinters.total, printerItems.length))),
    online: Math.max(0, Math.round(num(rawPrinters.online, 0))),
    printing: Math.max(0, Math.round(num(rawPrinters.printing, 0))),
    items: printerItems,
  };

  return {
    team,
    members,
    memberMap,
    vehicles,
    vehicleMap,
    tasks,
    stats,
    byGranularity,
    printers,
    updatedAt: src.updatedAt ?? '',
  };
}

function isEmptyData(data) {
  return data.stats.total === 0
    && data.tasks.length === 0
    && data.vehicles.length === 0
    && data.members.length === 0
    && data.printers.total === 0;
}

/* --------------------------------------------------------------------------
   HTML builders (pure, all dynamic text escaped)
   -------------------------------------------------------------------------- */

function brandHTML(team) {
  const name = team.teamName || 'RoboMaster 战队';
  const cd = countdownMeta(team.competitionDate);
  const subParts = [];
  if (team.goal) {
    subParts.push(`<span class="display-goal">${icon('target', 13)}<span>${escapeHTML(team.goal)}</span></span>`);
  }
  if (cd) {
    subParts.push(`<span class="display-brand-countdown tone-${cd.tone}">${icon('flag', 13)}<span>${escapeHTML(cd.text)}</span></span>`);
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
  return `<div class="display-loading">${icon('monitor', 28)}<span>正在加载实时大屏数据…</span></div>`;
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
        <a class="btn display-btn" href="#/dashboard">${icon('arrowLeft', 15)}<span>返回工作台</span></a>
      </div>
    </section>
  </div>`;
}

function guideHTML() {
  return `<div class="display-guide-wrap">
    <section class="display-guide" aria-labelledby="display-guide-title">
      <div class="display-guide-icon">${icon('monitor', 34)}</div>
      <div class="display-guide-kicker">Display · Empty</div>
      <h2 class="display-guide-title" id="display-guide-title">暂无可展示的队伍数据</h2>
      <p class="display-guide-text">后端还没有队伍、车辆、任务或队员数据，大屏当前为空。请先返回工作台，在「总览 / 车辆与 3D / 任务协作 / 队员进度」中录入当前赛季的数据；大屏来自只读脱敏接口，会每 15 秒自动同步最新内容。</p>
      <div class="display-guide-actions">
        <a class="btn primary display-btn" href="#/dashboard">${icon('arrowLeft', 16)}<span>返回工作台</span></a>
        <a class="btn display-btn" href="#/tasks">${icon('kanban', 15)}<span>前往任务协作</span></a>
        <a class="btn display-btn" href="#/vehicles">${icon('car', 15)}<span>前往车辆与 3D</span></a>
        <button type="button" class="btn display-btn" data-display-action="refresh">${icon('refresh', 15)}<span>刷新数据</span></button>
      </div>
      <div class="display-guide-note">对外大屏 · 只读脱敏 · 每 15 秒自动刷新</div>
    </section>
  </div>`;
}

function teamOverviewHTML(team) {
  const overall = clamp(Math.round(num(team.overall, 0)), 0, 100);
  const tone = overall >= 100 ? 'success' : overall >= 60 ? 'accent' : overall >= 30 ? 'warning' : 'danger';
  const cd = countdownMeta(team.competitionDate);
  const groups = [
    { key: 'mechanical', label: '机械', value: team.groups.mechanical },
    { key: 'electrical', label: '电控', value: team.groups.electrical },
    { key: 'algorithm', label: '算法', value: team.groups.algorithm },
    { key: 'hardware', label: '硬件', value: team.groups.hardware },
    { key: 'operations', label: '运营', value: team.operations },
  ];
  return `<section class="display-team" aria-label="队伍总览">
    <div class="display-team-card">
      <div class="display-team-goal-wrap">
        <div class="display-team-label">${icon('target', 14)}<span>赛季目标</span></div>
        <div class="display-team-goal" title="${escapeHTML(team.goal || '')}">${escapeHTML(team.goal || '尚未填写赛季目标')}</div>
        <div class="display-team-meta">
          ${team.season ? `<span>${escapeHTML(team.season)}</span>` : ''}
          ${team.motto ? `<span class="display-team-motto" title="${escapeHTML(team.motto)}">“${escapeHTML(team.motto)}”</span>` : ''}
        </div>
      </div>
      <div class="display-team-overall">
        <div class="display-team-label">${icon('trendingUp', 14)}<span>队伍总进度</span></div>
        <div class="display-team-overall-row">
          <b class="display-team-overall-value">${overall}<small>%</small></b>
          ${progressHTML(overall, { tone, size: 'thick', label: '队伍总进度' })}
        </div>
      </div>
      ${cd ? `<div class="display-countdown tone-${cd.tone}" title="比赛日：${escapeHTML(fmtDate(team.competitionDate, { year: true }))}">
        <div class="display-team-label">${icon('flag', 14)}<span>比赛日倒计时</span></div>
        <b class="display-countdown-value">${escapeHTML(cd.text)}</b>
        <span class="display-countdown-date">${escapeHTML(fmtDate(team.competitionDate, { year: true }))}</span>
      </div>` : ''}
    </div>
    <div class="display-team-groups">${groups.map((group) => {
    const value = clamp(Math.round(num(group.value, 0)), 0, 100);
    const groupTone = value >= 100 ? 'success' : value >= 60 ? 'accent' : value >= 30 ? 'warning' : 'danger';
    return `<div class="display-group" title="${escapeHTML(group.label)}进度 ${value}%">
      <div class="display-group-head">
        <span class="display-group-label">${escapeHTML(group.label)}</span>
        <b class="display-group-value">${value}<small>%</small></b>
      </div>
      ${progressHTML(value, { tone: groupTone, size: 'thin', label: `${group.label}进度` })}
    </div>`;
  }).join('')}</div>
  </section>`;
}

function kpisHTML(data, stats) {
  const rate = clamp(Math.round(stats.completionRate), 0, 100);
  const rateTone = rate >= 100 ? 'success' : rate >= 50 ? 'accent' : rate >= 25 ? 'warning' : 'danger';
  const undone = Math.max(0, stats.total - stats.done);
  const active = stats.doing + stats.review + stats.blocked;
  const membersWithTasks = data.members.filter((member) => member.taskCount > 0).length;
  const avgVehicle = data.vehicles.length
    ? Math.round(data.vehicles.reduce((sum, vehicle) => sum + num(vehicle.overall), 0) / data.vehicles.length)
    : 0;
  const commissioned = data.vehicles.filter((vehicle) => vehicle.commissioned).length;
  const overdueTone = stats.overdue > 0 ? 'danger' : 'success';
  const items = [
    {
      label: '未完成', value: undone, unit: '项', iconName: 'circle', tone: 'accent',
      sub: `待开始 ${stats.todo} · 进行中 ${stats.doing} · 待验收/受阻 ${stats.review + stats.blocked}`,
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
      sub: data.vehicles.length ? `在编 ${commissioned} 台 · 平均 ${avgVehicle}%` : '暂无车辆',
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
  const { vehicles } = data;
  if (!vehicles.length) {
    return emptyHTML({
      iconName: 'car',
      title: '暂无车辆数据',
      text: '在「车辆与 3D」维护车辆与模块进度后，这里会按整车进度与在编状态自动展示。',
    });
  }
  const sorted = [...vehicles].sort((a, b) => (
    num(b.overall) - num(a.overall) || String(a.name).localeCompare(String(b.name), 'zh-CN')
  ));
  const cards = sorted.map((vehicle) => {
    const overall = clamp(Math.round(num(vehicle.overall)), 0, 100);
    const tone = overall >= 100 ? 'success' : overall >= 60 ? 'accent' : overall >= 30 ? 'warning' : 'danger';
    const commissionedLabel = vehicle.commissioned
      ? `正式在编${vehicle.serviceStatus ? ` · ${vehicle.serviceStatus}` : ''}`
      : '非在编';
    const commissionedTone = vehicle.commissioned
      ? (vehicle.serviceStatus === '维护中' ? 'warning' : 'success')
      : 'neutral';
    const checklistHTML = vehicle.checklistTotal > 0
      ? `<span class="display-tag ${vehicle.checklistDone >= vehicle.checklistTotal ? 'success' : 'accent'}" title="出赛检录进度">检录 ${vehicle.checklistDone}/${vehicle.checklistTotal}</span>`
      : '';
    const modulesHTML = vehicle.modules.length ? `<div class="display-modules">${vehicle.modules.map((mod) => {
      const pct = clamp(Math.round(num(mod.progress)), 0, 100);
      const value = mod.taskCount > 0 ? `${mod.doneCount}/${mod.taskCount}` : `${pct}%`;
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
            <span class="display-tag ${commissionedTone}">${escapeHTML(commissionedLabel)}</span>
            ${checklistHTML}
            ${vehicle.code ? `<span class="display-vehicle-code">${escapeHTML(vehicle.code)}</span>` : ''}
          </div>
          <h3 class="display-vehicle-name" title="${escapeHTML(vehicle.name)}">${escapeHTML(vehicle.name)}</h3>
        </div>
        <div class="display-vehicle-pct ${tone}"><b>${overall}</b><small>%</small></div>
      </div>
      ${progressHTML(overall, { tone, size: 'thick', label: `${vehicle.name} 整车进度` })}
      ${modulesHTML}
    </article>`;
  }).join('');
  return `<div class="display-vehicle-list">${cards}</div>`;
}

function tasksHTML(data, stats) {
  const { tasks, memberMap, vehicleMap } = data;

  const granHTML = `<div class="display-gran-grid">${GRANULARITIES.map(({ key, label }) => {
    const source = data.byGranularity[key] || { total: 0, done: 0 };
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

  const statusStrip = `<div class="display-status-strip">
    <span class="display-status-pill">待开始 <b>${stats.todo}</b></span>
    <span class="display-status-pill">进行中 <b>${stats.doing}</b></span>
    <span class="display-status-pill">待验收 <b>${stats.review}</b></span>
    <span class="display-status-pill${stats.blocked > 0 ? ' danger' : ''}">受阻 <b>${stats.blocked}</b></span>
    <span class="display-status-pill success">已完成 <b>${stats.done}</b></span>
    <span class="display-status-pill${stats.overdue > 0 ? ' danger' : ''}">逾期 <b>${stats.overdue}</b></span>
  </div>`;

  const completed = tasks
    .filter((task) => task.done)
    .sort(compareDue)
    .slice(0, RECENT_LIMIT);
  const recentHTML = completed.length ? `<ul class="display-recent-list">${completed.map((task) => {
    const names = task.assigneeIds.map((id) => memberMap.get(id)?.name).filter(Boolean);
    const completer = names.length
      ? (names.length > 2 ? `${names.slice(0, 2).join('、')} 等 ${names.length} 人` : names.join('、'))
      : (task.ownerName || '未指派');
    return `<li class="display-recent-item">
      <span class="display-recent-ico success">${icon('checkCircle', 15)}</span>
      <div class="display-recent-main">
        <div class="display-recent-title" title="${escapeHTML(task.title)}">${escapeHTML(task.title)}</div>
        <div class="display-recent-sub">${escapeHTML(completer)} · 进度 ${task.progress}%</div>
      </div>
      ${granTag(task.granularity)}
    </li>`;
  }).join('')}</ul>` : '<div class="display-inline-empty">暂无已完成任务</div>';

  const pending = tasks
    .filter((task) => !task.done)
    .sort(compareDue)
    .slice(0, FOCUS_LIMIT);
  const focusHTML = pending.length ? `<ul class="display-focus-list">${pending.map((task) => {
    const due = dueLabel(task.dueDate, false);
    const overdue = due.tone === 'danger';
    const assignees = task.assigneeIds.map((id) => memberMap.get(id)?.name).filter(Boolean);
    const vehicleName = task.vehicleId ? (vehicleMap.get(task.vehicleId)?.name || task.vehicleId) : '';
    const metaParts = [];
    if (assignees.length) {
      metaParts.push(assignees.length > 2 ? `${assignees.slice(0, 2).join('、')} 等 ${assignees.length} 人` : assignees.join('、'));
    } else if (task.ownerName) {
      metaParts.push(task.ownerName);
    } else {
      metaParts.push('待认领');
    }
    if (vehicleName) metaParts.push(vehicleName);
    if (task.status && task.status !== '待开始') metaParts.push(task.status);
    return `<li class="display-focus-item${overdue ? ' is-overdue' : ''}">
      <span class="display-focus-ico">${icon(overdue ? 'alert' : 'circle', 15)}</span>
      <div class="display-focus-main">
        <div class="display-focus-title" title="${escapeHTML(task.title)}">${escapeHTML(task.title)}</div>
        <div class="display-focus-sub">${escapeHTML(metaParts.join(' · '))}</div>
      </div>
      <div class="display-focus-meta">
        ${granTag(task.granularity)}
        ${task.dueDate ? `<span class="display-due ${due.tone}">${escapeHTML(due.text)}</span>` : '<span class="display-due">未设截止</span>'}
      </div>
    </li>`;
  }).join('')}</ul>` : '<div class="display-inline-empty">暂无未完成任务</div>';

  const notice = tasks.length === 0
    ? `<div class="display-notice">${icon('info', 14)}<span>当前赛季还没有任务，可在工作台「任务协作」中创建。</span></div>`
    : '';
  const focusMeta = pending.length
    ? `${stats.overdue > 0 ? `逾期 ${stats.overdue} 项 · ` : ''}按截止日期`
    : '全部完成';
  return `${notice}${granHTML}${statusStrip}
    <div class="display-subhead">
      <span class="display-subhead-title">${icon('sparkles', 14)}<span>已完成任务</span></span>
      <span class="display-subhead-meta">${completed.length ? `展示 ${completed.length} 项` : '暂无记录'}</span>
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
      text: '在「队员进度」维护队员与分工后，这里会实时展示队员任务与工作负荷。',
    });
  }
  const sorted = [...members].sort(byOrderThenId);
  const cards = sorted.map((member) => {
    const memberTasks = tasks.filter((task) => task.assigneeIds.includes(member.id));
    const total = Math.max(0, member.taskCount || memberTasks.length);
    const done = Math.min(total, Math.max(0, member.doneCount || memberTasks.filter((task) => task.done).length));
    const rate = total > 0 ? Math.round((done / total) * 100) : 0;
    const tone = total === 0 ? 'accent' : rate >= 100 ? 'success' : rate >= 50 ? 'accent' : 'warning';
    const workload = member.workloadPct;
    const loadTone = workload >= 85 ? 'danger' : workload >= 60 ? 'warning' : 'accent';
    const ordered = [...memberTasks].sort((a, b) => {
      if (a.done !== b.done) return a.done ? 1 : -1;
      return compareDue(a, b);
    });
    const shown = ordered.slice(0, MEMBER_TASK_LIMIT);
    const rest = ordered.length - shown.length;
    const roleText = [member.role, member.group].filter(Boolean).join(' · ') || '队员';
    const listHTML = shown.length
      ? `<ul class="display-member-tasks">${shown.map((task) => {
        const isDone = task.done;
        const due = dueLabel(task.dueDate, isDone);
        const overdue = !isDone && due.tone === 'danger';
        const dueText = task.dueDate ? (isDone ? fmtDate(task.dueDate) : due.text) : '';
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
      <div class="display-member-load">
        <span class="display-member-load-text">工作负荷 <b>${workload}%</b></span>
        <span class="display-member-load-meta">进行中 ${member.activeCount} · 平均进度 ${member.avgProgress}%</span>
      </div>
      <div class="display-member-load-bar">${progressHTML(workload, { tone: loadTone, size: 'thin', label: `${member.name} 工作负荷` })}</div>
      ${listHTML}
    </article>`;
  }).join('');
  return `<div class="display-members-grid">${cards}</div>`;
}

function printersHTML(data) {
  const { printers } = data;
  if (!printers.items.length) {
    return emptyHTML({
      iconName: 'printer',
      title: '暂无打印机数据',
      text: '在「打印机」页配置 Bambu 打印机后，这里会实时显示在线状态与打印进度。',
    });
  }
  const cards = printers.items.map((printer) => {
    const pct = printer.percentage === null ? null : clamp(Math.round(printer.percentage), 0, 100);
    const stateText = printer.stateLabel || printer.state || '未知状态';
    const stateRaw = printer.state.toLowerCase();
    const printing = stateRaw === 'printing' || /打印中|printing/i.test(stateText);
    const offline = stateRaw === 'offline' || /离线|offline/i.test(stateText);
    const errorState = stateRaw === 'error' || /错误|异常|error|failed/i.test(stateText);
    const tone = errorState || offline ? 'neutral' : printing ? 'accent' : (stateRaw === 'idle' || /空闲|待机|完成|idle/i.test(stateText) ? 'success' : 'accent');
    const remaining = printer.remainingMinutes !== null ? formatRemaining(printer.remainingMinutes) : '';
    const footLeft = remaining
      ? `剩余 ${remaining}`
      : (printing ? '正在打印' : (offline ? '设备离线' : '无进行中任务'));
    const footRight = pct !== null ? `进度 ${pct}%` : '等待进度';
    return `<article class="display-printer${printing ? ' is-printing' : ''}">
      <div class="display-printer-head">
        <div class="display-printer-id">
          <span class="display-printer-ico" aria-hidden="true">${icon('printer', 16)}</span>
          <div class="display-printer-name-wrap">
            <h3 class="display-printer-name" title="${escapeHTML(printer.name)}">${escapeHTML(printer.name)}</h3>
            <span class="display-printer-state tone-${tone}">${escapeHTML(stateText)}</span>
          </div>
        </div>
        <div class="display-printer-pct ${tone}">${pct === null ? '—' : `<b>${pct}</b><small>%</small>`}</div>
      </div>
      ${pct !== null ? progressHTML(pct, { tone: printing ? 'accent' : pct >= 100 ? 'success' : 'warning', size: 'thin', label: `${printer.name} 打印进度` }) : ''}
      <div class="display-printer-foot">
        <span>${escapeHTML(footLeft)}</span>
        <span>${escapeHTML(footRight)}</span>
      </div>
    </article>`;
  }).join('');
  return `<div class="display-printer-list">${cards}</div>`;
}

function bodyHTML(data) {
  if (isEmptyData(data)) return guideHTML();
  const { stats } = data;
  const rate = clamp(Math.round(stats.completionRate), 0, 100);
  const printerMeta = `${data.printers.online}/${data.printers.total} 在线${data.printers.printing ? ` · ${data.printers.printing} 台打印中` : ''}`;
  return `${teamOverviewHTML(data.team)}
    ${kpisHTML(data, stats)}
    <div class="display-main">
      ${panelHTML('vehicles', 'car', '车辆进度', `${data.vehicles.length} 台`, vehiclesHTML(data))}
      ${panelHTML('tasks', 'kanban', '任务总览', `共 ${stats.total} 项 · 完成率 ${rate}%`, tasksHTML(data, stats))}
      ${panelHTML('members', 'users', '队员负荷', `${data.members.length} 人`, membersHTML(data, stats))}
      ${panelHTML('printers', 'printer', '打印机实时状态', printerMeta, printersHTML(data))}
    </div>`;
}

function footerHTML(data, spotlightOn, autoOn) {
  const empty = isEmptyData(data);
  const spotlight = empty ? '' : `<span class="display-foot-item">${icon('sparkles', 13)}<span>聚焦轮播</span></span>
      <button type="button" class="btn display-btn sm" data-display-action="spotlight" aria-pressed="${spotlightOn ? 'true' : 'false'}">${spotlightOn ? `${icon('pause', 13)}<span>暂停轮播</span>` : `${icon('play', 13)}<span>开始轮播</span>`}</button>`;
  return `<div class="display-foot-left">
      <span class="display-foot-item">${icon('clock', 14)}<span>更新时间 <b>${escapeHTML(formatUpdatedAt(data.updatedAt))}</b></span></span>
      <span class="display-foot-item">${icon('database', 14)}<span>数据源 <b>/api/display</b> · 只读脱敏</span></span>
      <span class="display-foot-item">${icon('refresh', 13)}<span>${autoOn ? `每 ${AUTO_REFRESH_MS / 1000} 秒自动刷新` : '自动刷新已暂停'}</span></span>
    </div>
    <div class="display-foot-right">
      <button type="button" class="btn display-btn sm" data-display-action="auto" aria-pressed="${autoOn ? 'true' : 'false'}">${autoOn ? `${icon('pause', 13)}<span>暂停自动刷新</span>` : `${icon('play', 13)}<span>恢复自动刷新</span>`}</button>
      ${spotlight}
    </div>`;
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
          <span class="display-storage" data-display-storage title="数据连接状态"><span class="dot accent" aria-hidden="true"></span><span class="display-storage-label" data-display-storage-label>加载中</span></span>
          <button type="button" class="btn display-btn" data-display-action="fullscreen" aria-pressed="false">${icon('maximize', 15)}<span>全屏</span></button>
          <button type="button" class="btn display-btn" data-display-action="refresh">${icon('refresh', 15)}<span>刷新数据</span></button>
          <a class="btn display-btn display-exit" href="#/dashboard">${icon('arrowLeft', 15)}<span>返回工作台</span></a>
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
  let autoBusy = false;
  let lastAutoAt = 0;
  let clockTimer = 0;
  let autoTimer = 0;
  let spotlightTimer = 0;
  let spotlightIndex = 0;
  let lastDataSig = '';
  const reduceMotion = Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches);
  let spotlightOn = !reduceMotion;
  let autoOn = true;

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

  const setStorageLabel = (label, tone = 'accent') => {
    if (storageLabelEl) storageLabelEl.textContent = label;
    if (storageEl) {
      storageEl.title = `数据连接状态：${label}`;
      const dot = storageEl.querySelector('.dot');
      if (dot) dot.className = `dot ${tone}`;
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
    const scrollTop = root.scrollTop;
    const panelScroll = new Map();
    root.querySelectorAll('[data-display-panel]').forEach((panel) => {
      const scroller = panel.querySelector('.display-panel-body');
      if (scroller) panelScroll.set(panel.dataset.displayPanel, scroller.scrollTop);
    });

    if (brandEl) brandEl.innerHTML = brandHTML(normalized.team);
    if (bodyEl) bodyEl.innerHTML = bodyHTML(normalized);
    if (footEl) footEl.innerHTML = footerHTML(normalized, spotlightOn, autoOn);
    applySpotlight();

    root.querySelectorAll('[data-display-panel]').forEach((panel) => {
      const key = panel.dataset.displayPanel;
      if (!panelScroll.has(key)) return;
      const scroller = panel.querySelector('.display-panel-body');
      if (scroller) scroller.scrollTop = panelScroll.get(key);
    });
    root.scrollTop = preserveScroll ? scrollTop : 0;
  };

  /** 只读脱敏大屏接口（认证启用后免登录也可访问）。 */
  const fetchDisplayData = async () => {
    let res;
    try {
      res = await fetch(DISPLAY_URL, {
        method: 'GET',
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { Accept: 'application/json' },
      });
    } catch (_) {
      throw new Error('无法连接本地服务，请确认 RoboMonitor 正在运行');
    }
    const contentType = res.headers.get('content-type') || '';
    let payload = null;
    try {
      if (contentType.includes('application/json')) payload = await res.json();
      else {
        const text = await res.text();
        payload = text ? { error: text } : null;
      }
    } catch (_) {
      payload = null;
    }
    if (!res.ok) {
      throw new Error(payload?.error || payload?.message || `请求失败（HTTP ${res.status}）`);
    }
    return payload && typeof payload === 'object' ? payload : {};
  };

  const load = async ({ reason = 'auto', preserveScroll = true } = {}) => {
    const token = (loadToken += 1);
    try {
      const next = await fetchDisplayData();
      if (disposed || token !== loadToken) return false;
      const { updatedAt: _ignored, ...rest } = next;
      const sig = JSON.stringify(rest);
      const label = autoOn ? '实时只读数据' : '自动刷新已暂停';
      if (sig === lastDataSig) {
        data = next;
        if (footEl) footEl.innerHTML = footerHTML(normalizeData(data), spotlightOn, autoOn);
        setStorageLabel(label, 'success');
        return true;
      }
      lastDataSig = sig;
      data = next;
      draw({ preserveScroll });
      setStorageLabel(label, 'success');
      return true;
    } catch (error) {
      if (disposed || token !== loadToken) return false;
      if (!data) {
        if (bodyEl) bodyEl.innerHTML = errorHTML(error?.message || '无法获取大屏数据');
        if (footEl) footEl.innerHTML = '';
      }
      setStorageLabel('连接异常', 'danger');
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

  const toggleAuto = () => {
    autoOn = !autoOn;
    if (data && footEl) footEl.innerHTML = footerHTML(normalizeData(data), spotlightOn, autoOn);
    if (data) setStorageLabel(autoOn ? '实时只读数据' : '自动刷新已暂停', autoOn ? 'success' : 'warning');
    toast(autoOn ? `已恢复自动刷新（每 ${AUTO_REFRESH_MS / 1000} 秒）` : '已暂停自动刷新', 'info');
    if (autoOn) void autoRefresh();
  };

  const handleRefresh = async () => {
    if (disposed || refreshing) return;
    refreshing = true;
    const btn = root.querySelector('[data-display-action="refresh"]');
    btn?.classList.add('is-loading');
    try {
      const ok = await load({ reason: 'manual', preserveScroll: true });
      if (ok && !disposed) toast('大屏数据已刷新', 'success');
    } finally {
      refreshing = false;
      btn?.classList.remove('is-loading');
    }
  };

  const autoRefresh = async () => {
    if (!autoOn) return;
    if (disposed || autoBusy || refreshing) return;
    if (document.visibilityState === 'hidden') return;
    autoBusy = true;
    try {
      await load({ reason: 'auto', preserveScroll: true });
    } catch (error) {
      console.warn('大屏自动刷新失败', error);
    } finally {
      autoBusy = false;
      lastAutoAt = Date.now();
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
    } else if (action === 'auto') {
      event.preventDefault();
      toggleAuto();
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

  updateClock();
  clockTimer = window.setInterval(updateClock, 1000);
  autoTimer = window.setInterval(() => { void autoRefresh(); }, AUTO_REFRESH_MS);
  restartSpotlight();
  syncFullscreenButton();
  root.addEventListener('click', onClick);
  document.addEventListener('fullscreenchange', onFullscreenChange);
  document.addEventListener('visibilitychange', onVisibilityChange);

  await load({ reason: 'initial', preserveScroll: false });

  return () => {
    if (disposed) return;
    disposed = true;
    window.clearInterval(clockTimer);
    window.clearInterval(autoTimer);
    if (spotlightTimer) window.clearInterval(spotlightTimer);
    root.removeEventListener('click', onClick);
    document.removeEventListener('fullscreenchange', onFullscreenChange);
    document.removeEventListener('visibilitychange', onVisibilityChange);
    root.classList.remove('display-page');
    root.innerHTML = '';
  };
}
