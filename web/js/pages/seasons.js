/* 赛季与归档 · 新建赛季、归档旧赛季、只读回看历史赛季 */
import { icon } from '../icons.js';
import {
  createSeason, getSeasonSnapshot, setActiveSeason, setViewSeason, state, updateSeasonArchive,
} from '../store.js';
import {
  confirmDialog, openModal, pageHead, progressHTML, sectionHead, toast,
} from '../ui.js';
import {
  clamp, escapeHTML, fmtDate, fmtDateTime, fmtMoney, fmtNumber, num, round, todayISO,
} from '../utils.js';

const MAX_NAME_LENGTH = 40;
const MAX_NOTE_LENGTH = 2000;
/* 旧数据（无 team.seasons）且 store 尚未提供 state.seasons 时合成的当前赛季 id（与 store.DEFAULT_SEASON_ID 一致） */
const LEGACY_SEASON_ID = 'season-default';
const STAT_KEYS = [
  'vehicleCount', 'taskTotal', 'taskDone', 'avgProgress', 'averageProgress', 'budgetTotal', 'spent',
  'memberCount', 'topVehicleName',
];

/* --------------------------------------------------------------------------
   权限：未启用登录（无 user）视为管理员；admin 全量，lead 可编辑归档说明
   -------------------------------------------------------------------------- */

function currentUser(ctx) {
  const user = ctx?.state?.user ?? ctx?.user ?? state.user ?? null;
  return user && typeof user === 'object' ? user : null;
}

function isAdmin(ctx) {
  const user = currentUser(ctx);
  return !user || user.role === 'admin';
}

function canEditArchive(ctx) {
  const user = currentUser(ctx);
  return !user || user.role === 'admin' || user.role === 'lead';
}

/* --------------------------------------------------------------------------
   数据规范化（只读展示；存取逻辑全部走 store.js）
   -------------------------------------------------------------------------- */

function getTeam(ctx) {
  const settings = ctx?.data?.settings ?? state.data?.settings ?? [];
  const team = Array.isArray(settings) ? settings.find((item) => item && item.id === 'team') : null;
  return team && typeof team === 'object' ? team : {};
}

function mapSeasonEntry(entry, index) {
  const id = String(entry.id ?? '').trim() || `season-${index + 1}`;
  const name = String(entry.name ?? '').trim() || `赛季 ${index + 1}`;
  return {
    id,
    name,
    status: entry.status === 'archived' ? 'archived' : 'active',
    startDate: String(entry.startDate ?? '').trim(),
    endDate: String(entry.endDate ?? '').trim(),
    archivedAt: entry.archivedAt ? String(entry.archivedAt) : '',
    archiveNote: entry.archiveNote === null || entry.archiveNote === undefined ? '' : String(entry.archiveNote),
    summary: entry.summary && typeof entry.summary === 'object' ? entry.summary : null,
  };
}

function normalizeSeasons(team) {
  const raw = Array.isArray(team?.seasons) ? team.seasons : [];
  const list = [];
  raw.forEach((entry, index) => {
    if (entry && typeof entry === 'object') list.push(mapSeasonEntry(entry, index));
  });
  if (list.length) return { list, legacy: false, resolved: true };

  /* 旧数据（无 team.seasons）：优先采用 store 规范化后的 state.seasons（带真实赛季 id） */
  const storeSeasons = Array.isArray(state.seasons) ? state.seasons : [];
  const normalized = [];
  storeSeasons.forEach((entry, index) => {
    if (entry && typeof entry === 'object') normalized.push(mapSeasonEntry(entry, index));
  });
  if (normalized.length) return { list: normalized, legacy: true, resolved: true };

  const name = String(team?.season ?? '').trim() || '2027 赛季';
  const id = String(team?.activeSeasonId ?? '').trim() || LEGACY_SEASON_ID;
  return {
    legacy: true,
    resolved: false,
    list: [{
      id, name, status: 'active', startDate: '', endDate: '', archivedAt: '', archiveNote: '', summary: null,
    }],
  };
}

function normalizeStats(source) {
  const s = source && typeof source === 'object' ? source : {};
  return {
    vehicleCount: Math.max(0, round(num(s.vehicleCount))),
    taskTotal: Math.max(0, round(num(s.taskTotal))),
    taskDone: Math.max(0, round(num(s.taskDone))),
    avgProgress: clamp(round(num(s.avgProgress ?? s.averageProgress)), 0, 100),
    budgetTotal: Math.max(0, num(s.budgetTotal)),
    spent: Math.max(0, num(s.spent)),
    memberCount: Math.max(0, round(num(s.memberCount))),
    topVehicleName: String(s.topVehicleName ?? '').trim(),
  };
}

function hasStoredSummary(summary) {
  if (!summary || typeof summary !== 'object') return false;
  return STAT_KEYS.some((key) => summary[key] !== undefined && summary[key] !== null && summary[key] !== '');
}

/* 统计接口不可用时的兜底：由当前查看赛季的 ctx.summary 换算成同样的统计字段 */
function statsFromSummary(summary) {
  const vehicles = Array.isArray(summary?.vehicles) ? summary.vehicles : [];
  const members = Array.isArray(summary?.members) ? summary.members : [];
  const tasks = summary?.tasks && typeof summary.tasks === 'object' ? summary.tasks : {};
  const budget = summary?.budget && typeof summary.budget === 'object' ? summary.budget : {};
  let top = null;
  for (const vehicle of vehicles) {
    if (!top || num(vehicle?.overall) > num(top?.overall)) top = vehicle;
  }
  return normalizeStats({
    vehicleCount: vehicles.length,
    taskTotal: tasks.total,
    taskDone: tasks.done,
    avgProgress: summary?.team?.vehicleAverage ?? summary?.team?.overall ?? 0,
    budgetTotal: budget.total,
    spent: budget.spent,
    memberCount: members.length,
    topVehicleName: top?.name || '',
  });
}

function trySnapshot(id) {
  try {
    const result = getSeasonSnapshot(id);
    return result && typeof result === 'object' ? result : null;
  } catch (_) {
    return null;
  }
}

/* --------------------------------------------------------------------------
   文案与格式化
   -------------------------------------------------------------------------- */

function seasonRangeText(season) {
  const start = season?.startDate ? fmtDate(season.startDate, { year: true }) : '';
  const end = season?.endDate ? fmtDate(season.endDate, { year: true }) : '';
  if (start && end) return `${start} – ${end}`;
  if (start) return `${start} 起`;
  if (end) return `截至 ${end}`;
  return '未设置';
}

function archivedAtText(season) {
  if (!season?.archivedAt) return '—';
  return fmtDateTime(season.archivedAt, { year: true });
}

function cleanNote(note) {
  return String(note ?? '').replace(/\r\n?/g, '\n').trim();
}

function suggestNextSeasonName(name) {
  const text = String(name ?? '').trim();
  if (text && /\d{4}/.test(text)) return text.replace(/\d{4}/g, (year) => String(Number(year) + 1));
  return `${new Date().getFullYear() + 1} 赛季`;
}

function autoArchiveNote(name, stats) {
  return `${name} 归档：${stats.vehicleCount} 台车 · 平均进度 ${stats.avgProgress}% · 任务 ${stats.taskDone}/${stats.taskTotal} · 支出 ${fmtMoney(stats.spent)}`;
}

/* --------------------------------------------------------------------------
   HTML 片段
   -------------------------------------------------------------------------- */

function actionButton(opts) {
  const cls = opts.cls || 'btn sm';
  const ico = opts.iconName ? icon(opts.iconName, 13) : '';
  const idAttr = opts.id ? ` data-season-id="${escapeHTML(opts.id)}"` : '';
  const actionAttr = `data-season-action="${escapeHTML(opts.action)}"`;
  if (opts.enabled) {
    return `<button type="button" class="${escapeHTML(cls)}" ${actionAttr}${idAttr}>${ico}${escapeHTML(opts.label)}</button>`;
  }
  const denyTitle = opts.denyTitle || '仅管理员可操作';
  return `<span class="season-tip" title="${escapeHTML(denyTitle)}"><button type="button" class="${escapeHTML(cls)}" ${actionAttr}${idAttr} disabled aria-disabled="true">${ico}${escapeHTML(opts.label)}</button></span>`;
}

function headHTML(ctx, model) {
  const createBtn = actionButton({
    action: 'create',
    label: '新建赛季',
    iconName: 'plus',
    cls: 'btn primary',
    enabled: isAdmin(ctx),
    denyTitle: '仅管理员可操作',
  });
  const backBtn = model.viewingArchive
    ? `<button type="button" class="btn subtle" data-season-action="back-active">${icon('arrowLeft', 15)}返回当前赛季</button>`
    : '';
  return pageHead({
    eyebrow: 'SEASON · ARCHIVE',
    title: '赛季与归档',
    subtitle: '管理赛季周期：新建新赛季、归档旧赛季并沉淀归档说明与战绩快照；可以只读回看任意历史赛季的数据。',
    actions: `${backBtn}${createBtn}`,
  });
}

function archiveBarHTML(model) {
  if (!model.viewingArchive) return '';
  const viewedName = String(state.viewSeasonName || '').trim() || model.viewed?.name || '未知赛季';
  return `<div class="notice warning season-archive-bar" role="status">
    ${icon('lock', 16)}
    <div class="season-archive-main">
      <strong class="season-archive-title">正在查看归档赛季：${escapeHTML(viewedName)} · 只读视图</strong>
      <span class="season-archive-sub">当前展示的是归档赛季的数据，仅供回看；新增与修改请先回到当前赛季。</span>
    </div>
    <button type="button" class="btn sm season-archive-btn" data-season-action="back-active">${icon('arrowLeft', 14)}回到当前赛季</button>
  </div>`;
}

function heroKpiHTML(opts) {
  const tone = opts.tone ? ` is-${escapeHTML(opts.tone)}` : '';
  const textCls = opts.text ? ' season-kpi-text' : '';
  const unit = opts.unit ? `<small>${escapeHTML(opts.unit)}</small>` : '';
  const sub = opts.sub ? `<div class="kpi-sub">${opts.sub}</div>` : '';
  return `<div class="kpi season-kpi${tone}${textCls}">
    <div class="kpi-label">${icon(opts.iconName, 13)}<span>${escapeHTML(opts.label)}</span></div>
    <div class="kpi-value">${opts.value}${unit}</div>
    ${sub}${opts.extra || ''}
  </div>`;
}

function noteBlockHTML(note) {
  const text = cleanNote(note);
  if (!text) {
    return `<div class="season-note is-empty">
      <div class="season-note-label">${icon('file', 12)}<span>归档说明</span></div>
      <div class="season-note-empty">暂无归档内容</div>
    </div>`;
  }
  return `<div class="season-note">
    <div class="season-note-label">${icon('file', 12)}<span>归档说明</span></div>
    <div class="season-note-text">${escapeHTML(text)}</div>
  </div>`;
}

function activeCardHTML(ctx, model) {
  const active = model.active;
  const stats = model.activeStats;
  const admin = isAdmin(ctx);
  const editor = canEditArchive(ctx);
  const taskRate = stats.taskTotal > 0 ? round((stats.taskDone / stats.taskTotal) * 100) : 0;
  const budgetRate = stats.budgetTotal > 0 ? round((stats.spent / stats.budgetTotal) * 100) : 0;
  const progressTone = stats.avgProgress >= 100 ? 'success'
    : stats.avgProgress >= 60 ? 'accent'
      : stats.avgProgress > 0 ? 'warning' : '';
  const progressExtra = `<div class="season-kpi-progress">${progressHTML(stats.avgProgress, {
    tone: progressTone, size: 'thin', label: `${active.name} 平均进度`,
  })}</div>`;

  const kpis = [
    heroKpiHTML({
      label: '车辆数', iconName: 'car', tone: 'accent', value: escapeHTML(fmtNumber(stats.vehicleCount)), unit: '台', sub: '本赛季在册车辆',
    }),
    heroKpiHTML({
      label: '平均进度', iconName: 'trendingUp', tone: 'cyan', value: escapeHTML(fmtNumber(stats.avgProgress)), unit: '%', sub: '四维进度平均值', extra: progressExtra,
    }),
    heroKpiHTML({
      label: '任务完成', iconName: 'kanban', tone: 'violet', value: escapeHTML(fmtNumber(stats.taskDone)), unit: `/ ${fmtNumber(stats.taskTotal)}`, sub: stats.taskTotal > 0 ? `完成率 ${taskRate}%` : '暂无任务',
    }),
    heroKpiHTML({
      label: '预算与支出', iconName: 'wallet', tone: 'warning', value: escapeHTML(fmtMoney(stats.spent, { compact: true })), sub: `预算 ${escapeHTML(fmtMoney(stats.budgetTotal, { compact: true }))}${stats.budgetTotal > 0 ? ` · 已用 ${budgetRate}%` : ''}`,
    }),
    heroKpiHTML({
      label: '队员数', iconName: 'users', tone: 'success', value: escapeHTML(fmtNumber(stats.memberCount)), unit: '人', sub: '参与本赛季的队员',
    }),
    heroKpiHTML({
      label: '最佳车辆', iconName: 'star', tone: 'amber', text: true, value: stats.topVehicleName ? escapeHTML(stats.topVehicleName) : '—', sub: stats.topVehicleName ? '平均进度最高' : '暂无车辆数据',
    }),
  ].join('');

  const editBtn = actionButton({
    action: 'edit-active',
    label: '编辑归档说明',
    iconName: 'edit',
    cls: 'btn sm',
    enabled: editor,
    denyTitle: '仅管理员或组负责人可编辑归档说明',
  });
  const viewBtn = `<button type="button" class="btn sm accent-soft" data-season-action="view-active">${icon('arrowUpRight', 13)}查看赛季数据</button>`;
  const createBtn = admin
    ? `<button type="button" class="btn sm primary" data-season-action="create">${icon('plus', 13)}新建赛季</button>`
    : '';
  const note = cleanNote(active.archiveNote);
  const viewedNote = model.viewingArchive
    ? `<span class="badge neutral">${icon('eye', 11)}正在回看：${escapeHTML(model.viewed.name)}</span>`
    : '';

  return `<section class="card season-hero" aria-label="当前赛季">
    <header class="season-hero-head">
      <div class="season-hero-id">
        <span class="season-mark" aria-hidden="true">${icon('flag', 21)}</span>
        <div class="season-hero-main">
          <div class="season-hero-kicker">CURRENT SEASON · 当前赛季</div>
          <h2 class="season-hero-title">${escapeHTML(active.name)}</h2>
          <div class="season-hero-meta">
            <span class="season-meta-item">${icon('calendar', 12)}<span>起止日期</span><strong>${escapeHTML(seasonRangeText(active))}</strong></span>
            <span class="badge success">${icon('checkCircle', 11)}活跃中</span>
            <span class="badge accent">${icon('flag', 11)}当前赛季</span>
            ${viewedNote}
          </div>
        </div>
      </div>
      <div class="season-hero-actions">${editBtn}${viewBtn}${createBtn}</div>
    </header>
    <div class="season-kpi-grid" aria-label="当前赛季统计">${kpis}</div>
    ${note ? noteBlockHTML(note) : ''}
  </section>`;
}

function statGridHTML(stats) {
  const items = [
    ['车辆', `${escapeHTML(fmtNumber(stats.vehicleCount))}<small>台</small>`],
    ['平均进度', `${escapeHTML(fmtNumber(stats.avgProgress))}<small>%</small>`],
    ['任务完成', `${escapeHTML(fmtNumber(stats.taskDone))}<small>/ ${escapeHTML(fmtNumber(stats.taskTotal))}</small>`],
    ['预算', escapeHTML(fmtMoney(stats.budgetTotal, { compact: true }))],
    ['支出', escapeHTML(fmtMoney(stats.spent, { compact: true }))],
    ['队员', `${escapeHTML(fmtNumber(stats.memberCount))}<small>人</small>`],
  ].map(([label, value]) => `<div class="season-stat">
      <span class="season-stat-label">${escapeHTML(label)}</span>
      <strong class="season-stat-value">${value}</strong>
    </div>`).join('');
  const top = `<div class="season-stat is-text">
      <span class="season-stat-label">最佳车辆</span>
      <strong class="season-stat-value">${stats.topVehicleName ? escapeHTML(stats.topVehicleName) : '—'}</strong>
    </div>`;
  return `<div class="season-stat-grid" aria-label="赛季统计快照">${items}${top}</div>`;
}

function timelineCardHTML(ctx, model, season) {
  const isActive = season.id === model.activeId;
  const isViewed = season.id === model.viewingId;
  const admin = isAdmin(ctx);
  const editor = canEditArchive(ctx);
  const stats = model.statsOf(season);

  const statusBadge = isActive
    ? `<span class="badge success">${icon('checkCircle', 11)}活跃中</span>`
    : `<span class="badge neutral">${icon('folder', 11)}已归档</span>`;
  const viewedBadge = isViewed ? `<span class="badge accent">${icon('eye', 11)}正在查看</span>` : '';

  const viewBtn = `<button type="button" class="btn sm accent-soft" data-season-action="view" data-season-id="${escapeHTML(season.id)}">${icon('arrowUpRight', 13)}查看数据</button>`;
  let actionsHTML = '';
  if (isActive) {
    const editBtn = actionButton({
      action: 'edit',
      id: season.id,
      label: '编辑归档说明',
      iconName: 'edit',
      cls: 'btn sm',
      enabled: editor,
      denyTitle: '仅管理员或组负责人可编辑归档说明',
    });
    actionsHTML = `${editBtn}${model.viewingArchive ? viewBtn : ''}`;
  } else {
    const editBtn = actionButton({
      action: 'edit',
      id: season.id,
      label: '编辑归档',
      iconName: 'edit',
      cls: 'btn sm',
      enabled: editor,
      denyTitle: '仅管理员或组负责人可编辑归档说明',
    });
    const activateBtn = actionButton({
      action: 'activate',
      id: season.id,
      label: '设为当前赛季',
      iconName: 'flag',
      cls: 'btn sm',
      enabled: admin,
      denyTitle: '仅管理员可操作',
    });
    actionsHTML = `${viewBtn}${editBtn}${activateBtn}`;
  }

  const dotCls = isViewed ? ' is-viewed' : isActive ? ' is-active' : '';
  return `<li class="season-tl-item">
    <div class="season-tl-rail" aria-hidden="true"><span class="season-tl-dot${dotCls}">${icon(isActive ? 'flag' : 'folder', 13)}</span></div>
    <article class="card season-card${isViewed ? ' is-viewed' : ''}${isActive ? ' is-active' : ''}" data-season-id="${escapeHTML(season.id)}" aria-label="${escapeHTML(season.name)}">
      <header class="season-card-head">
        <div class="season-card-heading">
          <div class="season-card-title">
            <h3 class="season-card-name">${escapeHTML(season.name)}</h3>
            ${statusBadge}${viewedBadge}
          </div>
          <div class="season-card-meta">
            <span>${icon('calendar', 12)}<span>起止日期</span><strong>${escapeHTML(seasonRangeText(season))}</strong></span>
            <span>${icon('clock', 12)}<span>归档时间</span><strong>${escapeHTML(archivedAtText(season))}</strong></span>
          </div>
        </div>
        <div class="season-card-actions">${actionsHTML}</div>
      </header>
      ${statGridHTML(stats)}
      ${noteBlockHTML(season.archiveNote)}
    </article>
  </li>`;
}

function timelineHTML(ctx, model) {
  const ordered = [...model.seasons].reverse();
  const archivedCount = ordered.filter((season) => season.id !== model.activeId).length;
  const action = model.viewingArchive
    ? `<span class="badge accent">${icon('eye', 11)}只读回看中：${escapeHTML(model.viewed.name)}</span>`
    : `<span class="badge neutral">${icon('layers', 11)}共 ${ordered.length} 个赛季 · ${archivedCount} 个已归档</span>`;
  return `<section class="season-timeline-section" aria-label="赛季时间线">
    ${sectionHead({
    iconName: 'layers',
    title: '赛季时间线',
    subtitle: '按时间从新到旧排列 · 「查看数据」切换到对应赛季视图（历史赛季为只读回看）',
    action,
  })}
    <ol class="season-timeline">${ordered.map((season) => timelineCardHTML(ctx, model, season)).join('')}</ol>
  </section>`;
}

function rulesHTML(model) {
  const total = model.seasons.length;
  const archived = model.seasons.filter((season) => season.id !== model.activeId).length;
  const rules = [
    {
      iconName: 'layers',
      title: '赛季数据隔离',
      text: '新赛季的车辆、任务与预算独立存储，从空白开始；队员档案与加工商 / 供应商名单可在新建时按勾选沿用。',
    },
    {
      iconName: 'lock',
      title: '旧赛季只读回看',
      text: '归档赛季保留归档说明与统计快照，可随时切换到任意历史赛季只读查看其数据，不影响当前赛季的录入与编辑。',
    },
    {
      iconName: 'database',
      title: '归档内容随数据同步',
      text: '归档说明与统计快照保存在 settings/team 记录的 seasons 字段中，随同步与备份一并保留。',
    },
    {
      iconName: 'rocket',
      title: '车型默认模块',
      text: '新赛季采用最新规则，默认提供重装、步兵、哨兵、雷达、空中、飞镖六类车型模块。',
    },
  ];
  const list = rules.map((rule) => `<li class="season-rule">
      <span class="season-rule-ico" aria-hidden="true">${icon(rule.iconName, 14)}</span>
      <div>
        <strong>${escapeHTML(rule.title)}</strong>
        <p>${escapeHTML(rule.text)}</p>
      </div>
    </li>`).join('');
  return `<aside class="card pad season-rules" aria-label="赛季规则说明">
    <div class="card-title">${icon('info', 15)}赛季规则说明</div>
    <ul class="season-rule-list">${list}</ul>
    <div class="season-rules-foot">${icon('database', 12)}<span>当前共 ${total} 个赛季 · 1 个活跃中 · ${archived} 个已归档</span></div>
  </aside>`;
}

function setFieldError(wrap, message) {
  if (!wrap) return;
  wrap.classList.toggle('invalid', Boolean(message));
  if (message) {
    const errorEl = wrap.querySelector('.field-error');
    if (errorEl) errorEl.textContent = message;
  }
}

/* --------------------------------------------------------------------------
   Page render
   -------------------------------------------------------------------------- */

export async function render(root, ctx) {
  const buildModel = () => {
    const team = getTeam(ctx);
    const { list, legacy, resolved } = normalizeSeasons(team);
    const teamActiveId = String(team?.activeSeasonId ?? '').trim();
    const active = list.find((season) => season.id === teamActiveId)
      || list.find((season) => season.status === 'active')
      || list[list.length - 1];
    let activeId = active.id;

    const snapshots = new Map();
    const snapshotOf = (id) => {
      const key = String(id ?? '');
      if (!snapshots.has(key)) snapshots.set(key, trySnapshot(key));
      return snapshots.get(key);
    };

    /* 旧数据且没有可用的规范化列表：尝试从 store 的快照中取真实赛季 id */
    if (legacy && !resolved) {
      const candidates = teamActiveId ? [teamActiveId, ''] : [''];
      for (const candidate of candidates) {
        const snap = trySnapshot(candidate);
        const resolvedId = snap && snap.season && snap.season.id ? String(snap.season.id) : '';
        if (resolvedId) {
          active.id = resolvedId;
          activeId = resolvedId;
          snapshots.set(resolvedId, snap);
          break;
        }
      }
    }

    const rawViewingId = String(state.viewSeasonId ?? '').trim();
    const viewingId = rawViewingId && list.some((season) => season.id === rawViewingId)
      ? rawViewingId
      : activeId;
    const viewingArchive = state.viewingArchive === undefined || state.viewingArchive === null
      ? viewingId !== activeId
      : Boolean(state.viewingArchive);
    const viewed = list.find((season) => season.id === viewingId) || active;

    const statsOf = (season) => {
      if (!season) return normalizeStats(null);
      const isActive = season.id === activeId;
      const snap = snapshotOf(season.id);
      const snapStats = snap && (snap.stats || (snap.season && snap.season.summary))
        ? (snap.stats || snap.season.summary)
        : null;
      if (isActive) {
        if (snapStats) return normalizeStats(snapStats);
        if (hasStoredSummary(season.summary)) return normalizeStats(season.summary);
      } else {
        if (hasStoredSummary(season.summary)) return normalizeStats(season.summary);
        if (snapStats) return normalizeStats(snapStats);
      }
      if (season.id === viewingId) return statsFromSummary(ctx?.summary);
      return normalizeStats(null);
    };

    return {
      team,
      legacy,
      seasons: list,
      active,
      activeId,
      viewingId,
      viewingArchive,
      viewed,
      activeStats: statsOf(active),
      statsOf,
    };
  };

  /* store 的赛季操作若未触发 rm:data 重渲染，则兜底刷新一次；已重渲染则跳过 */
  const refreshIfStale = async () => {
    await Promise.resolve();
    if (!root.isConnected) return;
    try {
      if (typeof ctx?.refresh === 'function') await ctx.refresh('season');
    } catch (_) { /* 忽略：下一次自动刷新会兜底 */ }
  };

  const paint = () => {
    const model = buildModel();
    root.innerHTML = `<div class="season-page">
      ${headHTML(ctx, model)}
      ${archiveBarHTML(model)}
      ${activeCardHTML(ctx, model)}
      <div class="season-columns">
        ${timelineHTML(ctx, model)}
        ${rulesHTML(model)}
      </div>
    </div>`;
  };

  const openEditArchiveModal = (season) => {
    if (!season) return;
    if (!canEditArchive(ctx)) {
      toast('仅管理员或组负责人可编辑归档说明', 'warning');
      return;
    }
    const seasonId = String(season.id);
    const isActive = seasonId === buildModel().activeId;
    const current = cleanNote(season.archiveNote);
    let busy = false;

    openModal({
      title: '编辑归档说明',
      subtitle: `${season.name} · ${isActive ? '当前赛季' : '已归档赛季'} · 归档内容随 settings/team 同步与备份`,
      iconName: 'edit',
      className: 'season-modal',
      body: `<form id="season-archive-form" novalidate>
        <div class="field" data-field-wrap="note">
          <label class="field-label" for="season-archive-note"><span>归档说明</span><span class="hint"><span data-season-note-count>${current.length}</span> / ${MAX_NOTE_LENGTH} · 支持 Markdown 文本</span></label>
          <textarea class="textarea season-note-input" id="season-archive-note" name="archiveNote" rows="8" maxlength="${MAX_NOTE_LENGTH}" data-season-note placeholder="记录本赛季的成果、经验与待改进事项…">${escapeHTML(current)}</textarea>
          <div class="field-error" data-season-note-error>归档说明不能超过 ${MAX_NOTE_LENGTH} 个字符</div>
        </div>
      </form>`,
      footer: `<button type="button" class="btn ghost" data-modal-close>取消</button><button type="submit" form="season-archive-form" class="btn primary" data-season-save>${icon('save', 15)}保存归档</button>`,
      onMount(el, close) {
        const form = el.querySelector('#season-archive-form');
        const textarea = el.querySelector('[data-season-note]');
        const counter = el.querySelector('[data-season-note-count]');
        const saveBtn = el.querySelector('[data-season-save]');
        const noteWrap = textarea.closest('.field');
        const original = saveBtn.innerHTML;
        const syncCount = () => {
          if (counter) counter.textContent = String(textarea.value.length);
        };
        textarea.addEventListener('input', () => {
          syncCount();
          if (noteWrap) noteWrap.classList.remove('invalid');
        });
        syncCount();

        form.addEventListener('submit', async (event) => {
          event.preventDefault();
          if (busy) return;
          const note = textarea.value.trim();
          if (note.length > MAX_NOTE_LENGTH) {
            setFieldError(noteWrap, `归档说明不能超过 ${MAX_NOTE_LENGTH} 个字符`);
            textarea.focus();
            return;
          }
          busy = true;
          saveBtn.disabled = true;
          saveBtn.classList.add('is-loading');
          saveBtn.innerHTML = `${icon('refresh', 15)}保存中…`;
          try {
            await updateSeasonArchive(seasonId, note);
            if (el.isConnected) close();
            toast('已保存归档内容', 'success');
            await refreshIfStale();
          } catch (error) {
            busy = false;
            saveBtn.disabled = false;
            saveBtn.classList.remove('is-loading');
            saveBtn.innerHTML = original;
            toast(error?.message || '保存归档内容失败，请稍后再试', 'error');
          }
        });
      },
    });
  };

  const openCreateModal = () => {
    if (!isAdmin(ctx)) {
      toast('仅管理员可操作', 'warning');
      return;
    }
    const model = buildModel();
    const active = model.active;
    const suggestedName = suggestNextSeasonName(active.name);
    const defaultNote = autoArchiveNote(active.name, model.activeStats);
    let busy = false;

    openModal({
      title: '新建赛季',
      subtitle: `当前赛季「${active.name}」将归档 · 仅管理员可操作`,
      iconName: 'plus',
      size: 'lg',
      className: 'season-modal season-create-modal',
      body: `<form id="season-create-form" novalidate>
        <div class="season-wizard">
          <div class="form-grid">
            <div class="field" data-field-wrap="name">
              <label class="field-label" for="season-new-name"><span>新赛季名称<span class="req">*</span></span><span class="hint">最多 ${MAX_NAME_LENGTH} 个字符</span></label>
              <input class="input" id="season-new-name" name="name" type="text" maxlength="${MAX_NAME_LENGTH}" data-season-name value="${escapeHTML(suggestedName)}" placeholder="如 2028 赛季" autocomplete="off" spellcheck="false" autofocus>
              <div class="field-error" data-season-name-error>请填写赛季名称</div>
            </div>
            <div class="field" data-field-wrap="startDate">
              <label class="field-label" for="season-new-start"><span>开始日期</span><span class="hint">默认今天</span></label>
              <input class="input" id="season-new-start" name="startDate" type="date" data-season-start value="${escapeHTML(todayISO())}">
            </div>
            <div class="field full" data-field-wrap="archiveNote">
              <label class="field-label" for="season-new-note"><span>当前赛季归档说明</span><span class="hint"><span data-season-note-count>${defaultNote.length}</span> / ${MAX_NOTE_LENGTH} · 已预填自动摘要，可编辑</span></label>
              <textarea class="textarea season-note-input" id="season-new-note" name="archiveNote" rows="4" maxlength="${MAX_NOTE_LENGTH}" data-season-note>${escapeHTML(defaultNote)}</textarea>
              <div class="field-error" data-season-note-error>归档说明不能超过 ${MAX_NOTE_LENGTH} 个字符</div>
            </div>
          </div>
          <div class="season-copy-options">
            <label class="check-field" for="season-copy-members">
              <input type="checkbox" class="checkbox" id="season-copy-members" data-season-copy="members" checked>
              <span class="check-text">沿用当前队员档案到新赛季</span>
            </label>
            <label class="check-field" for="season-copy-manufacturers">
              <input type="checkbox" class="checkbox" id="season-copy-manufacturers" data-season-copy="manufacturers" checked>
              <span class="check-text">沿用加工商 / 供应商名单到新赛季</span>
            </label>
          </div>
          <div class="notice warning season-wizard-notice">${icon('alert', 15)}<div>新建后当前赛季「<strong>${escapeHTML(active.name)}</strong>」将变为<strong>已归档</strong>并只读回看；新赛季从空的车辆 / 任务 / 预算开始（队员 / 加工商按勾选复制）。仅管理员可操作。</div></div>
        </div>
      </form>`,
      footer: `<button type="button" class="btn ghost" data-modal-close>取消</button><button type="submit" form="season-create-form" class="btn primary" data-season-submit>${icon('flag', 15)}创建新赛季</button>`,
      onMount(el, close) {
        const form = el.querySelector('#season-create-form');
        const nameInput = el.querySelector('[data-season-name]');
        const nameWrap = nameInput.closest('.field');
        const startInput = el.querySelector('[data-season-start]');
        const noteInput = el.querySelector('[data-season-note]');
        const noteWrap = noteInput.closest('.field');
        const counter = el.querySelector('[data-season-note-count]');
        const submitBtn = el.querySelector('[data-season-submit]');
        const original = submitBtn.innerHTML;
        const syncCount = () => {
          if (counter) counter.textContent = String(noteInput.value.length);
        };

        nameInput.addEventListener('input', () => nameWrap.classList.remove('invalid'));
        noteInput.addEventListener('input', () => {
          syncCount();
          noteWrap.classList.remove('invalid');
        });
        syncCount();
        setTimeout(() => {
          if (!nameInput.isConnected) return;
          nameInput.focus();
          try { nameInput.select(); } catch (_) { /* ignore */ }
        }, 60);

        form.addEventListener('submit', async (event) => {
          event.preventDefault();
          if (busy) return;
          const name = nameInput.value.trim();
          if (!name) {
            setFieldError(nameWrap, '请填写新赛季名称');
            nameInput.focus();
            return;
          }
          if (name.length > MAX_NAME_LENGTH) {
            setFieldError(nameWrap, `新赛季名称不能超过 ${MAX_NAME_LENGTH} 个字符`);
            nameInput.focus();
            return;
          }
          if (buildModel().seasons.some((season) => season.name.trim() === name)) {
            setFieldError(nameWrap, `已存在同名赛季「${name}」，请换一个名称`);
            nameInput.focus();
            return;
          }
          const note = noteInput.value.trim();
          if (note.length > MAX_NOTE_LENGTH) {
            setFieldError(noteWrap, `归档说明不能超过 ${MAX_NOTE_LENGTH} 个字符`);
            noteInput.focus();
            return;
          }
          const startDate = startInput.value || todayISO();
          const copyMembers = Boolean(el.querySelector('[data-season-copy="members"]')?.checked);
          const copyManufacturers = Boolean(el.querySelector('[data-season-copy="manufacturers"]')?.checked);

          busy = true;
          submitBtn.disabled = true;
          submitBtn.classList.add('is-loading');
          submitBtn.innerHTML = `${icon('refresh', 15)}创建中…`;
          try {
            const result = await createSeason({
              name, startDate, archiveNote: note, copyMembers, copyManufacturers,
            });
            if (result && result.ok === false) {
              throw new Error(result.error || result.message || '创建赛季失败');
            }
            const createdName = String(result?.season?.name || name);
            if (el.isConnected) close();
            toast(`已创建新赛季「${createdName}」，旧赛季已归档`, 'success');
            await refreshIfStale();
          } catch (error) {
            busy = false;
            submitBtn.disabled = false;
            submitBtn.classList.remove('is-loading');
            submitBtn.innerHTML = original;
            toast(error?.message || '创建赛季失败，请稍后再试', 'error');
          }
        });
      },
    });
  };

  const viewSeason = async (seasonId) => {
    let ok;
    try {
      ok = await Promise.resolve(setViewSeason(seasonId));
    } catch (error) {
      toast(error?.message || '切换查看赛季失败，请稍后再试', 'error');
      return;
    }
    if (ok === false) {
      toast('该赛季不存在或已被移除，请刷新后重试', 'warning');
      return;
    }
    ctx.navigate('dashboard');
  };

  const goActive = async () => {
    const model = buildModel();
    let ok;
    try {
      ok = await Promise.resolve(setViewSeason(model.activeId));
    } catch (error) {
      toast(error?.message || '切换回当前赛季失败，请稍后再试', 'error');
      return;
    }
    if (ok === false) {
      toast('当前赛季不可用，请刷新后重试', 'warning');
      return;
    }
    ctx.navigate('dashboard');
  };

  const confirmActivate = async (season) => {
    if (!isAdmin(ctx)) {
      toast('仅管理员可操作', 'warning');
      return;
    }
    const model = buildModel();
    const activeName = model.active.name;
    const ok = await confirmDialog({
      title: '设为当前赛季',
      subtitle: `${season.name} · 归档赛季恢复为当前赛季`,
      iconName: 'flag',
      danger: false,
      message: `确定将「${season.name}」设为当前赛季吗？当前赛季「${activeName}」将转为已归档，之后新增的车辆、任务与预算都会记入「${season.name}」。`,
      confirmText: '设为当前赛季',
      cancelText: '取消',
    });
    if (!ok) return;
    try {
      await setActiveSeason(season.id);
    } catch (error) {
      toast(error?.message || '切换当前赛季失败，请稍后再试', 'error');
      return;
    }
    toast(`已将「${season.name}」设为当前赛季`, 'success');
    await refreshIfStale();
  };

  const onClick = (event) => {
    const trigger = event.target instanceof Element ? event.target.closest('[data-season-action]') : null;
    if (!trigger || !root.contains(trigger)) return;
    const button = trigger.closest('button') || trigger;
    if (button.disabled) return;
    const action = trigger.dataset.seasonAction;

    if (action === 'create') {
      openCreateModal();
      return;
    }
    if (action === 'back-active') {
      void goActive();
      return;
    }

    const model = buildModel();
    if (action === 'view-active') {
      void viewSeason(model.activeId);
      return;
    }
    if (action === 'edit-active') {
      openEditArchiveModal(model.active);
      return;
    }

    const seasonId = trigger.dataset.seasonId || trigger.closest('[data-season-id]')?.dataset.seasonId || '';
    const season = model.seasons.find((item) => item.id === seasonId);
    if (!season) return;
    if (action === 'view') {
      void viewSeason(season.id);
    } else if (action === 'edit') {
      openEditArchiveModal(season);
    } else if (action === 'activate') {
      void confirmActivate(season);
    }
  };

  paint();
  root.addEventListener('click', onClick);

  return () => {
    root.removeEventListener('click', onClick);
  };
}
