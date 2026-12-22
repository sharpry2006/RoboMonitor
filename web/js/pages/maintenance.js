/* 车辆维护 · 在编管理：100% 自动在编、运行状态切换与状态变更记录 */
import { icon } from '../icons.js';
import { openRecordForm } from '../forms.js';
import { createLinkedTask, ensurePreMatchChecklist, saveRecord, state } from '../store.js';
import {
  avatarHTML, emptyHTML, linkHTML, openModal, pageHead, progressHTML, sectionHead, toast,
} from '../ui.js';
import {
  byOrderThenId, clamp, escapeHTML, fmtDate, fmtDateTime, fmtMoney, fmtNumber, num, relativeTime,
  round, todayISO,
} from '../utils.js';
import {
  SERVICE_STATUS_META, VEHICLE_SERVICE_STATUSES, checklistStats, ensureChecklist, normalizeVehicleExtended,
  partsSummary,
  recordStatusChange, vehicleFinance, vehicleOverall, vehicleTaskStats, vehicleVisual,
} from '../vehicle-model.js';

/* --------------------------------------------------------------------------
   Constants & module-level view state (persists across rm:data re-renders)
   -------------------------------------------------------------------------- */

const STATUS_FALLBACK_META = {
  待命中: { tone: 'success', icon: 'checkCircle', label: '待命中', desc: '车辆状态完好，随时可投入调试、测试或比赛。' },
  调试中: { tone: 'info', icon: 'activity', label: '调试中', desc: '正在进行代码联调、参数整定或走位测试。' },
  维护中: { tone: 'warning', icon: 'wrench', label: '维护中', desc: '正在检修、保养或更换零件，暂不参与联调。' },
  退役: { tone: 'neutral', icon: 'power', label: '退役', desc: '已退出当前赛季主力阵容，保留在册与全部历史记录。' },
};

const MS_STATUS_FILTERS = ['全部', ...VEHICLE_SERVICE_STATUSES, '研发中'];

const VEHICLE_DIMS = [
  { key: 'mechanical', label: '机械', tone: 'mechanical', iconName: 'wrench' },
  { key: 'electrical', label: '电控', tone: 'electrical', iconName: 'zap' },
  { key: 'algorithm', label: '算法', tone: 'algorithm', iconName: 'cpu' },
  { key: 'hardware', label: '硬件', tone: 'hardware', iconName: 'layers' },
];

const NOTE_PLACEHOLDERS = {
  待命中: '例如：联调完成，恢复待命',
  调试中: '例如：开始底盘走位与自瞄联调',
  维护中: '例如：更换摩擦轮并检查电机',
  退役: '例如：赛季结束退役，保留整车与记录',
};

const LOG_PREVIEW = 3;

const RULES = [
  {
    tone: 'accent', iconName: 'shield', title: '100% 自动入编',
    text: '机械、电控、算法、硬件四维进度的平均值达到 100% 时，车辆自动转为正式在编并记录入编时间，入编后不会自动撤销。',
  },
  {
    tone: 'success', iconName: 'activity', title: '状态实时切换',
    text: '在编车辆可随时在待命中 / 调试中 / 维护中 / 退役之间切换，每次切换都会记入该车的状态变更记录，可附备注。',
  },
  {
    tone: 'violet', iconName: 'cloudCheck', title: '随同步与备份保留',
    text: '在编时间、运行状态与状态记录都保存在车辆记录内，随现有同步与备份一并保留，不新增额外数据集合。',
  },
  {
    tone: 'warning', iconName: 'folder', title: '退役留档可查',
    text: '退役车辆仍保留在册与全部历史记录，可在正式在编区按「退役」筛选查看，之后也可以重新启用为其它状态。',
  },
];

const msUI = {
  status: '全部',
  search: '',
  vehicle: '',
  expandedLogs: new Set(),
  pendingFocus: null,
};

let lastQuerySig = null;
let scrollPendingVehicle = '';

/* --------------------------------------------------------------------------
   Small helpers
   -------------------------------------------------------------------------- */

function metaFor(status) {
  const base = STATUS_FALLBACK_META[status]
    || { tone: 'neutral', icon: 'circle', label: String(status || '未设置'), desc: '' };
  const meta = SERVICE_STATUS_META && typeof SERVICE_STATUS_META === 'object'
    ? SERVICE_STATUS_META[status] || {}
    : {};
  return {
    ...base,
    ...meta,
    tone: meta.tone || base.tone,
    icon: meta.icon || base.icon,
    label: meta.label || base.label || String(status || '未设置'),
    desc: meta.desc || base.desc || '',
  };
}

function normalizeServiceStatus(value) {
  return VEHICLE_SERVICE_STATUSES.includes(value) ? value : '待命中';
}

function safeCall(fn, fallback, ...args) {
  try {
    const result = fn(...args);
    return result && typeof result === 'object' ? result : fallback;
  } catch (_) {
    return fallback;
  }
}

function computeOverall(vehicle) {
  try {
    return clamp(round(num(vehicleOverall(vehicle))), 0, 100);
  } catch (_) {
    return 0;
  }
}

function formatCommissionedAt(value) {
  if (!value) return '—';
  return fmtDate(value, { year: true });
}

function normalizeLog(rawLog) {
  const list = Array.isArray(rawLog) ? rawLog : [];
  const entries = [];
  for (const entry of list) {
    if (!entry || typeof entry !== 'object') continue;
    const to = String(entry.to ?? entry.status ?? entry.next ?? entry.serviceStatus ?? '').trim();
    const from = String(entry.from ?? entry.prev ?? entry.previous ?? '').trim();
    const at = String(entry.at ?? entry.time ?? entry.changedAt ?? entry.createdAt ?? entry.date ?? '').trim();
    const note = String(entry.note ?? entry.reason ?? entry.remark ?? entry.message ?? '').trim();
    if (!to && !from && !at && !note) continue;
    entries.push({ at, from, to, note });
  }
  /* 车辆记录按「旧 → 新」追加（保留最近 30 条），展示时最新在前 */
  return entries.reverse();
}

/* --------------------------------------------------------------------------
   Query state <-> URL hash (initial values only)
   -------------------------------------------------------------------------- */

function applyRouteQuery(query) {
  const source = query && typeof query === 'object' ? query : {};
  const rawStatus = String(source.status ?? '').trim();
  const rawVehicle = String(source.vehicle ?? '').trim();
  const sig = JSON.stringify([rawStatus, rawVehicle]);
  if (sig === lastQuerySig) return false;
  lastQuerySig = sig;
  msUI.status = MS_STATUS_FILTERS.includes(rawStatus) ? rawStatus : '全部';
  msUI.search = '';
  msUI.vehicle = rawVehicle ? rawVehicle.slice(0, 120) : '';
  scrollPendingVehicle = msUI.vehicle;
  return true;
}

function sanitize(ctx) {
  if (!MS_STATUS_FILTERS.includes(msUI.status)) msUI.status = '全部';
  msUI.search = String(msUI.search ?? '').slice(0, 80);
  if (!(msUI.expandedLogs instanceof Set)) msUI.expandedLogs = new Set();
  const vehicles = Array.isArray(ctx?.data?.vehicles) ? ctx.data.vehicles : [];
  if (msUI.vehicle && !vehicles.some((item) => String(item?.id) === msUI.vehicle)) {
    msUI.vehicle = '';
  }
}

/* --------------------------------------------------------------------------
   Data model
   -------------------------------------------------------------------------- */

function buildModel(ctx) {
  const data = ctx?.data || {};
  const rawVehicles = Array.isArray(data.vehicles) ? data.vehicles : [];
  const summaryVehicles = Array.isArray(ctx?.summary?.vehicles) ? ctx.summary.vehicles : [];
  const overallById = new Map();
  for (const item of summaryVehicles) {
    if (item && item.id !== undefined) {
      overallById.set(String(item.id), clamp(round(num(item.overall)), 0, 100));
    }
  }
  const memberById = new Map();
  for (const member of (Array.isArray(data.members) ? data.members : [])) {
    if (member && member.id !== undefined) memberById.set(String(member.id), member);
  }
  const transactions = Array.isArray(data.transactions) ? data.transactions : [];
  const reimbursements = Array.isArray(data.reimbursements) ? data.reimbursements : [];
  const manufacturers = Array.isArray(data.manufacturers) ? data.manufacturers : [];
  const tasks = Array.isArray(data.tasks) ? data.tasks : [];
  const today = todayISO();

  const all = [...rawVehicles].sort(byOrderThenId).map((raw) => {
    const source = raw && typeof raw === 'object' ? raw : {};
    const extendedRaw = safeCall(normalizeVehicleExtended, source, source);
    const extended = extendedRaw && typeof extendedRaw === 'object' ? extendedRaw : source;
    const id = String(extended.id ?? source.id ?? '');
    const overall = overallById.has(id)
      ? overallById.get(id)
      : computeOverall(extended);
    const commissioned = Boolean(extended.commissioned) || overall >= 100;
    const serviceStatus = normalizeServiceStatus(extended.serviceStatus);
    const owner = memberById.get(String(extended.ownerId ?? source.ownerId ?? '')) || null;
    const name = String(extended.name ?? source.name ?? '').trim() || '未命名车辆';
    const code = String(extended.code ?? source.code ?? '').trim();
    const type = String(extended.type ?? source.type ?? '').trim();
    const commissionedAt = String(extended.commissionedAt ?? source.commissionedAt ?? '').trim();
    const progress = { ...(extended.progress || source.progress || {}) };
    const finance = safeCall(vehicleFinance, {}, extended, transactions, reimbursements);
    const parts = safeCall(partsSummary, {}, extended, manufacturers);
    const taskStats = safeCall(vehicleTaskStats, {}, extended, tasks, today);
    const statusLog = normalizeLog(extended.statusLog);
    const checklistMerged = safeCall(ensureChecklist, { checklist: [] }, extended);
    const checklist = Array.isArray(checklistMerged?.checklist) ? checklistMerged.checklist : [];
    const checklistStat = safeCall(checklistStats, { total: 0, done: 0, pending: 0, rate: 0, complete: false }, checklist);
    const ownerName = owner ? String(owner.name || '') : '';
    return {
      id,
      name,
      code,
      type,
      overall,
      commissioned,
      commissionedAt,
      serviceStatus,
      statusMeta: metaFor(serviceStatus),
      statusLog,
      progress,
      owner,
      ownerName,
      finance,
      parts,
      taskStats,
      checklist,
      checklistStats: checklistStat,
      haystack: [name, code, ownerName].join(' ').toLowerCase(),
    };
  });

  return {
    all,
    commissioned: all.filter((item) => item.commissioned),
    developing: all.filter((item) => !item.commissioned),
  };
}

function filterModel(model) {
  const terms = msUI.search.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const matches = (item) => !terms.length || terms.every((term) => item.haystack.includes(term));
  const { status } = msUI;
  const showCommissioned = status === '全部' || VEHICLE_SERVICE_STATUSES.includes(status);
  const showDeveloping = status === '全部' || status === '研发中';
  const listedCommissioned = showCommissioned
    ? model.commissioned.filter((item) => (status === '全部' || item.serviceStatus === status) && matches(item))
    : [];
  const listedDeveloping = showDeveloping ? model.developing.filter(matches) : [];
  return {
    showCommissioned,
    showDeveloping,
    listedCommissioned,
    listedDeveloping,
  };
}

function buildView(ctx) {
  const model = buildModel(ctx);
  return { model, matched: filterModel(model) };
}

function hasActiveFilter() {
  return msUI.status !== '全部' || msUI.search.trim() !== '';
}

function countHTML(view) {
  const total = view.model.all.length;
  const shown = view.matched.listedCommissioned.length + view.matched.listedDeveloping.length;
  if (!total) return '共 <b>0</b> 台车辆';
  if (shown === total) return `共 <b>${total}</b> 台车辆`;
  return `筛选出 <b>${shown}</b> / ${total} 台车辆`;
}

/* --------------------------------------------------------------------------
   HTML fragments
   -------------------------------------------------------------------------- */

function headHTML() {
  return pageHead({
    eyebrow: 'FLEET · SERVICE',
    title: '车辆维护 · 在编管理',
    subtitle: '四维进度达到 100% 的车辆自动转为正式在编；在这里实时切换待命中 / 调试中 / 维护中 / 退役并记录状态变更。',
    actions: `<a class="btn" href="#/vehicles">${icon('car', 15)}车辆与 3D</a><button type="button" class="btn subtle ms-refresh-btn" data-ms-action="refresh">${icon('refresh', 15)}刷新数据</button>`,
  });
}

function kpisHTML(model) {
  const total = model.all.length;
  const commissioned = model.commissioned;
  const cTotal = commissioned.length;
  const counts = Object.fromEntries(VEHICLE_SERVICE_STATUSES.map((status) => [status, 0]));
  for (const item of commissioned) {
    if (counts[item.serviceStatus] !== undefined) counts[item.serviceStatus] += 1;
  }
  const retired = counts['退役'] || 0;
  const active = cTotal - retired;
  const dev = model.developing;
  const devAvg = dev.length
    ? round(dev.reduce((acc, item) => acc + item.overall, 0) / dev.length)
    : 0;
  const pct = (value, base) => (base > 0 ? Math.round((value / base) * 100) : 0);

  const items = [
    {
      tone: 'accent', iconName: 'shield', label: '正式在编总数', value: cTotal,
      sub: cTotal ? `在役 ${active} 台 · 退役 ${retired} 台` : '进度达成 100% 自动入编',
      track: pct(cTotal, total),
    },
    {
      tone: 'success', iconName: 'checkCircle', label: '待命中', value: counts['待命中'],
      sub: counts['待命中'] ? `可随时上场 · 占在编 ${pct(counts['待命中'], cTotal)}%` : '当前没有待命车辆',
      track: pct(counts['待命中'], cTotal),
    },
    {
      tone: 'info', iconName: 'activity', label: '调试中', value: counts['调试中'],
      sub: counts['调试中'] ? `联调整定中 · 占在编 ${pct(counts['调试中'], cTotal)}%` : '当前没有调试中车辆',
      track: pct(counts['调试中'], cTotal),
    },
    {
      tone: 'warning', iconName: 'wrench', label: '维护中', value: counts['维护中'],
      sub: counts['维护中'] ? `检修保养中 · 占在编 ${pct(counts['维护中'], cTotal)}%` : '当前没有维护中车辆',
      track: pct(counts['维护中'], cTotal),
    },
    {
      tone: 'neutral', iconName: 'power', label: '退役', value: retired,
      sub: retired ? '保留在册与历史记录' : '当前没有退役车辆',
      track: pct(retired, cTotal),
    },
    {
      tone: 'violet', iconName: 'rocket', label: '研发中', value: dev.length,
      sub: dev.length
        ? `平均进度 ${devAvg}% · 距入编还差 ${Math.max(0, 100 - devAvg)}%`
        : '所有车辆均已转为在编',
      track: devAvg,
    },
  ];

  return `<section class="ms-kpis" aria-label="车辆在编与维护关键指标">${items.map((item) => `<div class="ms-kpi is-${item.tone}">
    <div class="ms-kpi-head"><span class="ms-kpi-ico" aria-hidden="true">${icon(item.iconName, 15)}</span><span class="ms-kpi-label">${escapeHTML(item.label)}</span></div>
    <div class="ms-kpi-value">${fmtNumber(item.value)}<small>台</small></div>
    <div class="ms-kpi-sub" title="${escapeHTML(item.sub)}">${escapeHTML(item.sub)}</div>
    <div class="ms-kpi-track" aria-hidden="true"><i style="width:${clamp(round(item.track), 0, 100)}%"></i></div>
  </div>`).join('')}</section>`;
}

function toolbarHTML(view) {
  const counts = {
    全部: view.model.all.length,
    研发中: view.model.developing.length,
  };
  for (const status of VEHICLE_SERVICE_STATUSES) {
    counts[status] = view.model.commissioned.filter((item) => item.serviceStatus === status).length;
  }
  const chips = MS_STATUS_FILTERS.map((status) => {
    const active = msUI.status === status;
    const dotTone = status === '全部' ? '' : status === '研发中' ? 'violet' : metaFor(status).tone;
    const dot = status === '全部' ? '' : `<span class="dot ${escapeHTML(dotTone)}"></span>`;
    return `<button type="button" class="chip ms-chip${active ? ' active' : ''}" data-ms-status-filter="${escapeHTML(status)}" aria-pressed="${active}">${dot}${escapeHTML(status)}<span class="ms-chip-count">${counts[status] || 0}</span></button>`;
  }).join('');

  return `<section class="card ms-toolbar" aria-label="车辆筛选与搜索">
    <div class="ms-toolbar-row">
      <div class="search-field ms-search${msUI.search ? ' has-value' : ''}">
        ${icon('search', 15)}
        <input class="input" type="search" data-ms-search value="${escapeHTML(msUI.search)}" placeholder="搜索车辆名称、车号或负责人…" maxlength="80" autocomplete="off" spellcheck="false" aria-label="搜索车辆">
        <button type="button" class="ms-search-clear" data-ms-action="clear-search" aria-label="清空搜索"${msUI.search ? '' : ' hidden'}>${icon('close', 12)}</button>
      </div>
      <div class="ms-toolbar-spacer"></div>
      <div class="ms-toolbar-meta">
        <span class="ms-count" data-ms-count aria-live="polite">${countHTML(view)}</span>
        <button type="button" class="btn ghost sm ms-reset" data-ms-action="reset-filters"${hasActiveFilter() ? '' : ' hidden'}>${icon('rotate', 13)}重置筛选</button>
      </div>
    </div>
    <div class="ms-chips" role="group" aria-label="按运行状态筛选">${chips}</div>
  </section>`;
}

function ownerHTML(owner) {
  if (!owner) {
    return `<span class="ms-owner-empty">${icon('users', 12)}未指定负责人</span>`;
  }
  const name = String(owner.name || '').trim() || '未命名队员';
  const role = String(owner.role || owner.group || '').trim();
  return `<span class="ms-owner">${avatarHTML(name, { size: 'sm' })}<span class="ms-owner-text"><span class="ms-owner-name">${escapeHTML(name)}</span>${role ? `<span class="ms-owner-role">${escapeHTML(role)}</span>` : ''}</span></span>`;
}

function logItemHTML(entry) {
  const meta = metaFor(entry.to);
  const toBadge = entry.to
    ? `<span class="ms-badge ${meta.tone}">${icon(meta.icon, 10)}${escapeHTML(meta.label || entry.to)}</span>`
    : '';
  const fromPart = entry.from && entry.from !== entry.to
    ? `<span class="ms-log-from">${escapeHTML(entry.from)}</span>${icon('arrowRight', 11, 'ms-log-arrow')}`
    : '';
  const timePart = entry.at
    ? `<time class="ms-log-time" datetime="${escapeHTML(entry.at)}" title="${escapeHTML(fmtDateTime(entry.at))}">${escapeHTML(relativeTime(entry.at))}</time>`
    : '';
  return `<li class="ms-log-item">
    <span class="ms-log-rail" aria-hidden="true"><span class="dot ${escapeHTML(meta.tone)}"></span></span>
    <div class="ms-log-main">
      <div class="ms-log-line">${fromPart}${toBadge}${timePart}</div>
      ${entry.note ? `<div class="ms-log-note">${escapeHTML(entry.note)}</div>` : ''}
    </div>
  </li>`;
}

function logHTML(vehicle) {
  const entries = vehicle.statusLog;
  const expanded = msUI.expandedLogs.has(vehicle.id);
  const visible = expanded ? entries : entries.slice(0, LOG_PREVIEW);
  const more = entries.length > LOG_PREVIEW;
  const body = entries.length
    ? `<ol class="ms-log-list">${visible.map((entry) => logItemHTML(entry)).join('')}</ol>${more ? `<div class="ms-log-more"><button type="button" class="link-btn ms-log-toggle" data-ms-action="toggle-log" data-ms-id="${escapeHTML(vehicle.id)}" aria-expanded="${expanded}">${icon('chevronDown', 12, expanded ? 'is-open' : '')}<span>${expanded ? '收起记录' : `展开全部 ${entries.length} 条记录`}</span></button></div>` : ''}`
    : `<div class="ms-log-empty">${icon('clock', 12)}暂无状态变更记录</div>`;
  return `<div class="ms-log">
    <div class="ms-log-head">
      <span class="ms-log-title">${icon('clock', 12)}状态变更记录</span>
      <span class="ms-log-count">${entries.length ? `共 ${entries.length} 条` : '暂无记录'}</span>
    </div>
    ${body}
  </div>`;
}

function financeHTML(vehicle) {
  const fin = vehicle.finance || {};
  const parts = vehicle.parts || {};
  const budget = num(fin.budget);
  const spent = num(fin.spent);
  const pending = num(fin.pending);
  const partsTotal = num(fin.partsTotal);
  const remaining = num(fin.remaining);
  const estimatedRemaining = num(fin.estimatedRemaining);
  const rawUsage = round(num(fin.usageRate));
  const usage = clamp(rawUsage, 0, 100);
  const hasBudget = budget > 0;
  const usageTone = rawUsage > 100 || remaining < 0 ? 'danger' : rawUsage >= 85 ? 'warning' : 'success';
  const remainingClass = remaining < 0 ? 'is-danger' : hasBudget ? 'is-success' : '';
  const batchQuote = num(parts.batchQuoteTotal);
  const hasBatch = batchQuote > 0;
  const quotedTotal = num(parts.quotedTotal);
  const savings = num(parts.savings);
  const partsQty = num(parts.qty);
  const quoteText = hasBatch
    ? `整批议价 ${fmtMoney(quotedTotal)} · 较清单${savings >= 0 ? `省 ${fmtMoney(savings)}` : `多 ${fmtMoney(Math.abs(savings))}`}`
    : `清单合计 ${fmtMoney(quotedTotal)}`;

  return `<div class="ms-fin">
    <div class="ms-fin-head">
      <span class="ms-block-label">${icon('wallet', 12)}预算与采购</span>
      <span class="ms-fin-usage ${usageTone}">${hasBudget ? `已占用 ${rawUsage}%` : '未设预算'}</span>
    </div>
    <div class="ms-fin-grid">
      <div class="ms-fin-cell"><span class="ms-fin-label">预算</span><b class="ms-fin-value" title="${escapeHTML(fmtMoney(budget))}">${escapeHTML(fmtMoney(budget))}</b></div>
      <div class="ms-fin-cell"><span class="ms-fin-label">已花支出</span><b class="ms-fin-value" title="${escapeHTML(fmtMoney(spent))}">${escapeHTML(fmtMoney(spent))}</b></div>
      <div class="ms-fin-cell"><span class="ms-fin-label">在途报销</span><b class="ms-fin-value" title="${escapeHTML(fmtMoney(pending))}">${escapeHTML(fmtMoney(pending))}</b></div>
      <div class="ms-fin-cell"><span class="ms-fin-label">预算剩余</span><b class="ms-fin-value ${remainingClass}" title="${escapeHTML(fmtMoney(remaining))}">${escapeHTML(fmtMoney(remaining))}</b></div>
      <div class="ms-fin-cell"><span class="ms-fin-label">采购预估</span><b class="ms-fin-value" title="${escapeHTML(fmtMoney(partsTotal))}">${escapeHTML(fmtMoney(partsTotal))}</b></div>
      <div class="ms-fin-cell"><span class="ms-fin-label">预计结余</span><b class="ms-fin-value ${estimatedRemaining < 0 ? 'is-danger' : ''}" title="预算剩余扣除未关联采购预估 ${escapeHTML(fmtMoney(partsTotal))}">${escapeHTML(fmtMoney(estimatedRemaining))}</b></div>
    </div>
    ${hasBudget ? `<div class="ms-fin-bar">${progressHTML(usage, { tone: usageTone, size: 'thin', label: `${vehicle.name} 预算使用率 ${rawUsage}%` })}</div>` : ''}
    <div class="ms-fin-note">
      <span class="ms-fin-note-item">${icon('layers', 11)}标准件 ${fmtMoney(num(parts.standardTotal))} · 加工件 ${fmtMoney(num(parts.machinedTotal))}${partsQty > 0 ? ` · 共 ${fmtNumber(partsQty)} 件` : ''}${hasBatch ? ` · 议价 ${fmtMoney(batchQuote)}` : ''}</span>
      <span class="ms-fin-note-item">${icon('receipt', 11)}${escapeHTML(quoteText)}</span>
    </div>
  </div>`;
}

function taskStatsHTML(vehicle) {
  const stats = vehicle.taskStats || {};
  const total = num(stats.total);
  const done = num(stats.done);
  const doing = num(stats.doing);
  const overdue = num(stats.overdue);
  if (!total) {
    return `<span class="ms-task-stats"><span class="ms-task-sum">${icon('kanban', 11)}暂无关联任务</span></span>`;
  }
  return `<span class="ms-task-stats">
    <span class="ms-task-sum" title="关联该车辆的任务完成情况">${icon('kanban', 11)}任务 <b>${fmtNumber(done)}</b> / ${fmtNumber(total)} 完成</span>
    ${doing > 0 ? `<span class="ms-task-doing" title="进行中的关联任务">${icon('activity', 11)}进行中 ${fmtNumber(doing)}</span>` : ''}
    ${overdue > 0 ? `<span class="ms-badge danger" title="已逾期且未完成的关联任务">${icon('alert', 10)}逾期 ${fmtNumber(overdue)}</span>` : ''}
  </span>`;
}

function checklistEntryHTML(vehicle) {
  const stats = vehicle.checklistStats || {};
  const total = num(stats.total);
  const done = num(stats.done);
  const rate = clamp(round(num(stats.rate)), 0, 100);
  const complete = stats.complete === true;
  const pending = Math.max(0, total - done);
  const tone = complete ? 'success' : (done > 0 ? 'accent' : 'neutral');
  return `<div class="ms-check-entry" data-ms-check="${escapeHTML(vehicle.id)}">
    <div class="ms-check-head">
      <button type="button" class="btn subtle sm ms-check-open" data-ms-action="open-checklist" data-ms-id="${escapeHTML(vehicle.id)}" aria-haspopup="dialog" title="打开出赛检录清单（勾选直接保存到车辆记录）">
        ${icon('list', 13)}<span>出赛检录</span><b class="ms-check-count">（${fmtNumber(done)}/${fmtNumber(total)}）</b>
      </button>
      <span class="ms-check-state${complete ? ' is-complete' : ''}">${complete ? `${icon('checkCircle', 11)}全部就绪` : (total ? `${icon('clock', 11)}待检 ${fmtNumber(pending)} 项` : `${icon('info', 11)}待补齐`)}</span>
    </div>
    <div class="ms-check-bar">${progressHTML(rate, { tone, size: 'thin', label: `${vehicle.name} 出赛检录进度 ${rate}%` })}</div>
  </div>`;
}

function statusButtonsHTML(vehicle) {
  return VEHICLE_SERVICE_STATUSES.map((status) => {
    const meta = metaFor(status);
    const active = status === vehicle.serviceStatus;
    const title = active ? `当前状态：${meta.label || status}` : `切换为「${meta.label || status}」`;
    return `<button type="button" class="ms-status-btn tone-${escapeHTML(meta.tone)}${active ? ' active' : ''}" data-ms-action="set-status" data-ms-id="${escapeHTML(vehicle.id)}" data-ms-status="${escapeHTML(status)}" aria-pressed="${active}" title="${escapeHTML(title)}"${active ? ' disabled' : ''}>${icon(meta.icon, 13)}<span>${escapeHTML(meta.label || status)}</span></button>`;
  }).join('');
}

function commissionedCardHTML(vehicle) {
  const id = vehicle.id;
  const name = vehicle.name;
  const visual = vehicleVisual(vehicle);
  const meta = vehicle.statusMeta;
  const focused = msUI.vehicle === id;
  const retired = vehicle.serviceStatus === '退役';
  const at = vehicle.commissionedAt;
  const atDate = formatCommissionedAt(at);
  const atLabel = at ? `在编 ${atDate}` : '已正式在编';
  const atTitle = at ? `入编时间：${fmtDateTime(at)}` : '入编时间未记录';
  const href = `#/vehicles?vehicle=${encodeURIComponent(id)}`;
  const classes = ['card', 'ms-card', `tone-${meta.tone}`];
  if (focused) classes.push('is-focus');
  if (retired) classes.push('is-retired');

  return `<article class="${classes.join(' ')}" data-ms-card="${escapeHTML(id)}" aria-label="${escapeHTML(name)}，${escapeHTML(meta.label || vehicle.serviceStatus)}">
    <header class="ms-card-head">
      <div class="ms-card-id">
        <span class="ms-code v-badge" style="--v-color:${visual.color}" title="${escapeHTML(vehicle.code || '—')}" aria-hidden="true">${icon(visual.icon, 20)}</span>
        <div class="ms-id-main">
          <div class="ms-name-row">
            <h3 class="ms-name" title="${escapeHTML(name)}">${escapeHTML(name)}</h3>
            <span class="tag">${escapeHTML(vehicle.type || '未设车型')}</span>
          </div>
          <div class="ms-meta">
            <span class="ms-meta-item">${icon('checkCircle', 12)}四维总进度 ${vehicle.overall}%</span>
            <span class="ms-meta-item" title="${escapeHTML(atTitle)}">${icon('shield', 12)}${escapeHTML(atLabel)}</span>
          </div>
        </div>
      </div>
      <span class="ms-badge ${escapeHTML(meta.tone)} ms-card-status">${icon(meta.icon, 11)}${escapeHTML(meta.label || vehicle.serviceStatus)}</span>
    </header>

    <div class="ms-card-body">
      <div class="ms-owner-row">
        ${ownerHTML(vehicle.owner)}
        ${taskStatsHTML(vehicle)}
      </div>

      <div class="ms-status-block">
        <div class="ms-status-head">
          <span class="ms-block-label">${icon('activity', 12)}运行状态</span>
          <span class="ms-status-desc" title="${escapeHTML(meta.desc || '')}">${escapeHTML(meta.desc || '')}</span>
        </div>
        <div class="ms-status-group" role="group" aria-label="切换「${escapeHTML(name)}」的运行状态">${statusButtonsHTML(vehicle)}</div>
      </div>

      ${financeHTML(vehicle)}
      ${checklistEntryHTML(vehicle)}
    </div>

    ${logHTML(vehicle)}

    <footer class="ms-card-foot">
      <button type="button" class="btn ghost sm" data-ms-action="edit" data-ms-id="${escapeHTML(id)}">${icon('edit', 13)}编辑车辆</button>
      <button type="button" class="btn subtle sm" data-ms-action="create-maintenance-task" data-ms-id="${escapeHTML(id)}" title="为当前在编车辆创建高优先级维护待办">${icon('wrench', 13)}创建维护待办</button>
      <a class="btn ghost sm ms-card-link" href="${escapeHTML(href)}">${icon('cube', 13)}车辆与 3D${icon('arrowUpRight', 12)}</a>
    </footer>
  </article>`;
}

function devCardHTML(vehicle) {
  const id = vehicle.id;
  const focused = msUI.vehicle === id;
  const visual = vehicleVisual(vehicle);
  const overall = vehicle.overall;
  const gap = Math.max(0, 100 - overall);
  const href = `#/vehicles?vehicle=${encodeURIComponent(id)}`;
  const dims = VEHICLE_DIMS.map((dim) => {
    const value = clamp(round(num(vehicle.progress?.[dim.key])), 0, 100);
    return `<div class="ms-dev-dim c-${escapeHTML(dim.tone)}">
      <div class="ms-dev-dim-head">
        <span class="ms-dev-dim-label">${icon(dim.iconName, 11)}${escapeHTML(dim.label)}</span>
        <b class="ms-dev-dim-val">${value}%</b>
      </div>
      ${progressHTML(value, { tone: dim.tone, size: 'thin', label: `${vehicle.name} ${dim.label}进度 ${value}%` })}
    </div>`;
  }).join('');

  return `<article class="card ms-dev-card${focused ? ' is-focus' : ''}" data-ms-card="${escapeHTML(id)}" aria-label="研发中车辆 ${escapeHTML(vehicle.name)}">
    <header class="ms-dev-head">
      <div class="ms-card-id">
        <span class="ms-code ms-dev-code v-badge" style="--v-color:${visual.color}" title="${escapeHTML(vehicle.code || '—')}" aria-hidden="true">${icon(visual.icon, 18)}</span>
        <div class="ms-id-main">
          <div class="ms-name-row">
            <h3 class="ms-name" title="${escapeHTML(vehicle.name)}">${escapeHTML(vehicle.name)}</h3>
            <span class="tag">${escapeHTML(vehicle.type || '未设车型')}</span>
          </div>
          <div class="ms-dev-owner">${ownerHTML(vehicle.owner)}</div>
        </div>
      </div>
      <span class="ms-badge neutral">${icon('rocket', 10)}研发中</span>
    </header>

    <div class="ms-dev-progress">
      <div class="ms-dev-progress-head">
        <span class="ms-dev-progress-label">四维总进度</span>
        <span class="ms-dev-progress-val">${overall}<small>%</small></span>
      </div>
      ${progressHTML(overall, { tone: 'accent', size: 'thick', label: `${vehicle.name} 四维总进度 ${overall}%` })}
      <div class="ms-dev-gap">${icon('target', 12)}<span>距正式在编还差 <b>${gap}%</b></span><span class="ms-dev-gap-hint">四维平均达到 100% 自动入编</span></div>
    </div>

    <div class="ms-dev-dims">${dims}</div>

    <footer class="ms-dev-foot">
      <a class="btn subtle sm" href="${escapeHTML(href)}">${icon('arrowUpRight', 13)}去车辆页查看</a>
    </footer>
  </article>`;
}

function focusStripHTML(model, matched) {
  if (!msUI.vehicle) return '';
  const vehicle = model.all.find((item) => item.id === msUI.vehicle);
  if (!vehicle) return '';
  const inResults = matched.listedCommissioned.some((item) => item.id === vehicle.id)
    || matched.listedDeveloping.some((item) => item.id === vehicle.id);
  const meta = vehicle.statusMeta;
  const badge = vehicle.commissioned
    ? `<span class="ms-badge ${escapeHTML(meta.tone)}">${icon(meta.icon, 11)}正式在编 · ${escapeHTML(meta.label || vehicle.serviceStatus)}</span>`
    : `<span class="ms-badge neutral">${icon('rocket', 11)}研发中</span>`;
  const resetBtn = !inResults && hasActiveFilter()
    ? `<button type="button" class="btn subtle sm" data-ms-action="reset-filters">${icon('rotate', 12)}清除筛选</button>`
    : '';
  return `<div class="ms-focus" role="status">
    <span class="ms-focus-main">
      ${icon('pin', 14)}
      <span class="ms-focus-label">已定位车辆</span>
      <b class="ms-focus-name">${escapeHTML(vehicle.name)}</b>
      ${vehicle.code ? `<span class="ms-focus-code">${escapeHTML(vehicle.code)}</span>` : ''}
      ${badge}
      ${!inResults ? `<span class="ms-focus-note">${icon('info', 11)}当前筛选下未显示</span>` : ''}
    </span>
    <span class="ms-focus-actions">
      ${resetBtn}
      <button type="button" class="btn subtle sm" data-ms-action="clear-focus">${icon('close', 12)}取消定位</button>
    </span>
  </div>`;
}

function compactEmptyHTML({ iconName = 'info', title, text, action = '' }) {
  return `<div class="ms-empty-compact">
    <span class="ms-empty-compact-ico" aria-hidden="true">${icon(iconName, 16)}</span>
    <div class="ms-empty-compact-main">
      <div class="ms-empty-compact-title">${escapeHTML(title)}</div>
      ${text ? `<div class="ms-empty-compact-text">${escapeHTML(text)}</div>` : ''}
    </div>
    ${action ? `<div class="ms-empty-compact-act">${action}</div>` : ''}
  </div>`;
}

function resultsHTML(view) {
  const { model, matched } = view;
  if (!model.all.length) {
    return `<div class="card ms-empty">${emptyHTML({
      iconName: 'car',
      title: '还没有车辆记录',
      text: '先到「车辆与 3D」新增车辆，四维进度达 100% 后自动转为正式在编。',
      action: `<a class="btn primary" href="#/vehicles">${icon('car', 15)}前往车辆与 3D</a>`,
    })}</div>`;
  }

  const chunks = [];
  const focus = focusStripHTML(model, matched);
  if (focus) chunks.push(focus);

  const { listedCommissioned, listedDeveloping, showCommissioned, showDeveloping } = matched;

  if (showCommissioned) {
    let body;
    if (listedCommissioned.length) {
      body = `<div class="ms-grid">${listedCommissioned.map((item) => commissionedCardHTML(item)).join('')}</div>`;
    } else if (!model.commissioned.length) {
      body = `<div class="card ms-empty">${compactEmptyHTML({
        iconName: 'shield',
        title: '还没有正式在编车辆',
        text: '四维进度平均达到 100% 后自动入编。',
        action: `<a class="btn primary sm" href="#/vehicles">${icon('rocket', 14)}去车辆页推进</a>`,
      })}</div>`;
    } else {
      body = `<div class="card ms-empty">${compactEmptyHTML({
        iconName: 'search',
        title: '没有符合条件的在编车辆',
        text: '调整筛选条件或重置查看全部。',
        action: `<button type="button" class="btn subtle sm" data-ms-action="reset-filters">${icon('rotate', 13)}重置筛选</button>`,
      })}</div>`;
    }
    const countLabel = listedCommissioned.length === model.commissioned.length
      ? `共 ${model.commissioned.length} 台`
      : `${listedCommissioned.length} / ${model.commissioned.length} 台`;
    chunks.push(`<section class="ms-section" aria-label="正式在编车辆">
      ${sectionHead({
        iconName: 'shield',
        title: '正式在编车辆',
        subtitle: '四维进度达到 100% 自动入编，可随时切换运行状态并查看状态变更记录。',
        action: `<span class="ms-section-tools"><span class="ms-section-count">${icon('car', 12)}${countLabel}</span>${linkHTML('#/vehicles', '车辆与 3D', 'arrowUpRight')}</span>`,
      })}
      ${body}
    </section>`);
  }

  if (showDeveloping) {
    let body;
    if (listedDeveloping.length) {
      body = `<div class="ms-dev-grid">${listedDeveloping.map((item) => devCardHTML(item)).join('')}</div>`;
    } else if (!model.developing.length) {
      body = `<div class="card ms-dev-empty-card">${compactEmptyHTML({
        iconName: 'checkCircle',
        title: '没有研发中的车辆',
        text: '当前车辆已全部正式在编。',
      })}</div>`;
    } else if (msUI.status === '研发中') {
      body = `<div class="card ms-empty">${compactEmptyHTML({
        iconName: 'search',
        title: '没有符合条件的研发中车辆',
        text: '换个关键词或重置筛选查看全部。',
        action: `<button type="button" class="btn subtle sm" data-ms-action="reset-filters">${icon('rotate', 13)}重置筛选</button>`,
      })}</div>`;
    } else {
      body = `<div class="ms-inline-empty">${icon('search', 14)}<span>没有符合搜索条件的研发中车辆</span></div>`;
    }
    const countLabel = listedDeveloping.length === model.developing.length
      ? `共 ${model.developing.length} 台`
      : `${listedDeveloping.length} / ${model.developing.length} 台`;
    chunks.push(`<section class="ms-section" aria-label="研发中车辆">
      ${sectionHead({
        iconName: 'rocket',
        title: '研发中车辆',
        subtitle: '四维进度未达到 100% 的车辆，达成后自动转为正式在编；此处只读跟进。',
        action: `<span class="ms-section-count">${icon('rocket', 12)}${countLabel}</span>`,
      })}
      ${body}
    </section>`);
  }

  return chunks.join('');
}

function rulesHTML() {
  return `<section class="card ms-rules" aria-label="在编与维护规则">
    <div class="ms-rules-head">
      <div class="card-title">${icon('info', 15)}在编与维护规则</div>
      <div class="card-sub">状态与记录随车辆数据保存，同步、备份与既有数据集合契约保持不变。</div>
    </div>
    <div class="ms-rules-grid">${RULES.map((rule) => `<div class="ms-rule tone-${rule.tone}">
      <span class="ms-rule-ico" aria-hidden="true">${icon(rule.iconName, 15)}</span>
      <div class="ms-rule-main">
        <div class="ms-rule-title">${escapeHTML(rule.title)}</div>
        <div class="ms-rule-text">${escapeHTML(rule.text)}</div>
      </div>
    </div>`).join('')}</div>
  </section>`;
}

/* --------------------------------------------------------------------------
   Page render
   -------------------------------------------------------------------------- */

export async function render(root, ctx) {
  applyRouteQuery(ctx?.route?.query || {});
  sanitize(ctx);

  let statusSaving = false;
  let refreshing = false;
  let flashTimer = 0;

  const recomputeView = () => buildView(ctx);

  const restoreSearchFocus = () => {
    if (!msUI.pendingFocus) return;
    const { start, end } = msUI.pendingFocus;
    msUI.pendingFocus = null;
    const input = root.querySelector('[data-ms-search]');
    if (!input) return;
    input.focus({ preventScroll: true });
    try {
      if (Number.isInteger(start) && Number.isInteger(end)) input.setSelectionRange(start, end);
    } catch (_) { /* 忽略不支持 selection 的输入类型 */ }
  };

  const paintResults = () => {
    const box = root.querySelector('[data-ms-results]');
    if (!box) return;
    const view = recomputeView();
    box.innerHTML = resultsHTML(view);
    const count = root.querySelector('[data-ms-count]');
    if (count) count.innerHTML = countHTML(view);
    syncToolbar();
  };

  const syncToolbar = () => {
    root.querySelectorAll('[data-ms-status-filter]').forEach((btn) => {
      const active = btn.dataset.msStatusFilter === msUI.status;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', String(active));
    });
    const reset = root.querySelector('.ms-reset');
    if (reset) reset.hidden = !hasActiveFilter();
    const clear = root.querySelector('[data-ms-action="clear-search"]');
    if (clear) clear.hidden = !msUI.search;
    const wrap = root.querySelector('.ms-search');
    if (wrap) wrap.classList.toggle('has-value', Boolean(msUI.search));
  };

  const focusSearchInput = () => {
    const input = root.querySelector('[data-ms-search]');
    if (input) input.focus({ preventScroll: true });
  };

  const resetFilters = () => {
    msUI.status = '全部';
    msUI.search = '';
    const input = root.querySelector('[data-ms-search]');
    if (input) input.value = '';
    paintResults();
    focusSearchInput();
  };

  const runRefresh = async (btn) => {
    if (refreshing) return;
    refreshing = true;
    if (btn instanceof HTMLElement) {
      btn.classList.add('is-loading');
      btn.setAttribute('aria-busy', 'true');
    }
    try {
      if (typeof ctx.refresh === 'function') await ctx.refresh('manual');
      toast('数据已刷新', 'success');
    } catch (error) {
      if (btn instanceof HTMLElement && btn.isConnected) {
        btn.classList.remove('is-loading');
        btn.removeAttribute('aria-busy');
      }
      toast(error?.message || '刷新失败，请稍后再试', 'error');
    } finally {
      refreshing = false;
    }
  };

  const openStatusModal = (vehicle, nextStatus) => {
    const nextMeta = metaFor(nextStatus);
    const currentMeta = metaFor(vehicle.serviceStatus);
    const id = vehicle.id;
    const name = vehicle.name;
    const notePlaceholder = NOTE_PLACEHOLDERS[nextStatus] || '补充本次状态变更说明（可选）';
    const bodyHTML = `<div class="ms-status-modal">
      <div class="ms-modal-flow">
        <span class="ms-modal-state"><span class="ms-modal-state-label">当前状态</span><span class="ms-badge ${escapeHTML(currentMeta.tone)}">${icon(currentMeta.icon, 11)}${escapeHTML(currentMeta.label || vehicle.serviceStatus)}</span></span>
        <span class="ms-modal-arrow" aria-hidden="true">${icon('arrowRight', 15)}</span>
        <span class="ms-modal-state"><span class="ms-modal-state-label">切换为</span><span class="ms-badge ${escapeHTML(nextMeta.tone)}">${icon(nextMeta.icon, 11)}${escapeHTML(nextMeta.label || nextStatus)}</span></span>
      </div>
      ${nextMeta.desc ? `<p class="ms-modal-desc">${escapeHTML(nextMeta.desc)}</p>` : ''}
      ${nextStatus === '退役' ? `<div class="notice warning">${icon('alert', 15)}<div>退役后车辆仍保留在册与全部状态记录，可在正式在编区继续查看，之后也可以重新启用为其它状态。</div></div>` : ''}
      <label class="field ms-modal-field">
        <span class="field-label">变更备注<span class="hint">可选 · 写入车辆状态记录</span></span>
        <textarea class="textarea ms-note-input" data-ms-note rows="3" maxlength="200" placeholder="${escapeHTML(notePlaceholder)}" aria-label="状态变更备注"></textarea>
      </label>
    </div>`;

    openModal({
      title: '切换运行状态',
      subtitle: `${name}${vehicle.code ? ` · ${vehicle.code}` : ''}`,
      iconName: nextMeta.icon,
      danger: nextStatus === '退役',
      body: bodyHTML,
      footer: `<button type="button" class="btn ghost" data-modal-close>取消</button><button type="button" class="btn ${nextStatus === '退役' ? 'danger' : 'primary'}" data-ms-confirm>${icon(nextMeta.icon, 14)}<span>确认切换为${escapeHTML(nextStatus)}</span></button>`,
      onMount(el, close) {
        const confirmBtn = el.querySelector('[data-ms-confirm]');
        const noteInput = el.querySelector('[data-ms-note]');
        if (!confirmBtn) return;
        const submit = async () => {
          if (statusSaving || confirmBtn.disabled) return;
          const latest = (state.data.vehicles || []).find((item) => String(item.id) === String(id));
          if (!latest) {
            close();
            toast('车辆不存在或已被删除', 'warning');
            return;
          }
          const latestNormalized = safeCall(normalizeVehicleExtended, latest, latest);
          if (!latestNormalized.commissioned) {
            close();
            toast('该车辆尚未正式在编，进度达到 100% 后自动入编', 'warning');
            return;
          }
          if (latestNormalized.serviceStatus === nextStatus) {
            close();
            toast('车辆状态未发生变化', 'info');
            return;
          }
          const note = String(noteInput?.value || '').trim().slice(0, 200);
          statusSaving = true;
          confirmBtn.disabled = true;
          confirmBtn.classList.add('is-loading');
          try {
            const result = recordStatusChange(latest, nextStatus, note);
            if (!result || !result.vehicle) throw new Error('状态变更失败，请稍后再试');
            if (result.changed === false) {
              close();
              toast('车辆状态未发生变化', 'info');
              return;
            }
            const payload = { ...latest, ...result.vehicle, id: latest.id };
            await saveRecord('vehicles', id, payload);
            close();
            toast(`「${name}」已切换为 ${nextStatus}`, 'success');
          } catch (error) {
            if (confirmBtn.isConnected) {
              confirmBtn.disabled = false;
              confirmBtn.classList.remove('is-loading');
            }
            toast(error?.message || '状态切换失败，请稍后再试', 'error');
          } finally {
            statusSaving = false;
          }
        };
        confirmBtn.addEventListener('click', submit);
        noteInput?.addEventListener('keydown', (event) => {
          if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
            event.preventDefault();
            confirmBtn.click();
          }
        });
      },
    });
  };

  const openChecklistModal = async (vehicleId, trigger) => {
    const id = String(vehicleId || '');
    const raw = (state.data.vehicles || []).find((item) => String(item?.id) === id);
    if (!raw) {
      toast('车辆不存在或已被删除', 'warning');
      return null;
    }
    if (trigger instanceof HTMLElement) {
      if (trigger.disabled) return null;
      trigger.disabled = true;
    }
    let ensured;
    try {
      ensured = await ensurePreMatchChecklist(raw);
    } catch (error) {
      if (trigger instanceof HTMLElement && trigger.isConnected) trigger.disabled = false;
      toast(error?.message || '补齐出赛检录清单失败，请稍后再试', 'error');
      return null;
    }
    if (trigger instanceof HTMLElement && trigger.isConnected) trigger.disabled = false;
    const vehicleName = String(raw.name || '未命名车辆');
    const draft = (Array.isArray(ensured?.checklist) ? ensured.checklist : []).map((item) => ({
      id: String(item?.id ?? '').trim(),
      label: String(item?.label ?? '检查项'),
      group: String(item?.group ?? ''),
      done: item?.done === true,
    })).filter((item) => item.id);
    if (!draft.length) {
      toast('未找到可用的检录检查项', 'warning');
      return null;
    }
    const groupOrder = ['电控', '机械', '硬件', '算法', '运营'];
    const groups = [];
    const groupMap = new Map();
    for (const item of draft) {
      const key = item.group || '其他';
      if (!groupMap.has(key)) {
        const bucket = { name: key, items: [] };
        groupMap.set(key, bucket);
        groups.push(bucket);
      }
      groupMap.get(key).items.push(item);
    }
    groups.sort((a, b) => {
      const ia = groupOrder.indexOf(a.name);
      const ib = groupOrder.indexOf(b.name);
      return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
    });
    const statsOf = (list) => safeCall(
      checklistStats,
      { total: list.length, done: 0, pending: list.length, rate: 0, complete: false },
      list,
    );
    const initialStats = statsOf(draft);
    const itemsHTML = groups.map((bucket) => `<div class="ms-check-group">
      <div class="ms-check-group-title"><span>${escapeHTML(bucket.name)}</span><span>${bucket.items.filter((item) => item.done).length}/${bucket.items.length}</span></div>
      <div class="ms-check-items">${bucket.items.map((item) => `<label class="ms-check-item${item.done ? ' is-done' : ''}">
        <input type="checkbox" data-ms-check-input="${escapeHTML(item.id)}"${item.done ? ' checked' : ''}>
        <span class="ms-check-item-label">${escapeHTML(item.label)}</span>
      </label>`).join('')}</div>
    </div>`).join('');

    const body = `<div class="ms-check-modal">
      <div class="ms-check-summary">
        <div class="ms-check-summary-main">
          <span class="ms-check-summary-label">${icon('list', 14)}出赛检录进度</span>
          <b data-ms-check-count>${initialStats.done}/${initialStats.total}</b>
          <span class="ms-check-summary-pct" data-ms-check-pct>${initialStats.rate}%</span>
        </div>
        <div data-ms-check-progress>${progressHTML(initialStats.rate, { tone: initialStats.complete ? 'success' : 'accent', size: 'thick', label: `${vehicleName} 出赛检录进度 ${initialStats.rate}%` })}</div>
      </div>
      <div class="notice accent ms-check-notice">${icon('info', 15)}<div>勾选 / 取消会实时写回 <code>vehicles.checklist[]</code>，随车辆记录同步与备份，不新增额外数据集合。</div></div>
      <div class="ms-check-groups">${itemsHTML}</div>
    </div>`;

    const modal = openModal({
      title: '出赛检录清单',
      subtitle: `${vehicleName}${raw.code ? ` · ${raw.code}` : ''} · 共 ${draft.length} 项检查`,
      iconName: 'list',
      size: 'lg',
      body,
      footer: `<button type="button" class="btn primary" data-modal-close>完成</button>`,
      onMount(el) {
        let saving = false;
        let dirty = false;
        const countEl = el.querySelector('[data-ms-check-count]');
        const pctEl = el.querySelector('[data-ms-check-pct]');
        const progressEl = el.querySelector('[data-ms-check-progress]');
        const paintProgress = () => {
          const stats = statsOf(draft);
          if (countEl) countEl.textContent = `${stats.done}/${stats.total}`;
          if (pctEl) pctEl.textContent = `${stats.rate}%`;
          if (progressEl) {
            progressEl.innerHTML = progressHTML(stats.rate, {
              tone: stats.complete ? 'success' : 'accent',
              size: 'thick',
              label: `${vehicleName} 出赛检录进度 ${stats.rate}%`,
            });
          }
        };
        const persist = async () => {
          if (saving) { dirty = true; return; }
          saving = true;
          try {
            const latest = (state.data.vehicles || []).find((item) => String(item?.id) === id);
            if (!latest) throw new Error('车辆不存在或已被删除');
            const checklist = draft.map((item) => ({
              id: item.id, label: item.label, group: item.group, done: item.done === true,
            }));
            await saveRecord('vehicles', id, { ...latest, checklist });
          } catch (error) {
            toast(error?.message || '保存检录清单失败，请稍后再试', 'error');
          } finally {
            saving = false;
            if (dirty) {
              dirty = false;
              void persist();
            }
          }
        };
        el.addEventListener('change', (event) => {
          const input = event.target;
          if (!(input instanceof HTMLInputElement) || !input.matches('[data-ms-check-input]')) return;
          const targetId = input.dataset.msCheckInput || '';
          const item = draft.find((entry) => entry.id === targetId);
          if (!item) return;
          item.done = input.checked;
          const row = input.closest('.ms-check-item');
          if (row) row.classList.toggle('is-done', item.done);
          paintProgress();
          void persist();
        });
      },
    });
    return modal;
  };

  const createMaintenanceTask = async (vehicleId, button) => {
    const id = String(vehicleId || '');
    const vehicle = buildModel(ctx).all.find((item) => item.id === id);
    const latest = (state.data.vehicles || []).find((item) => String(item?.id) === id);
    if (!vehicle || !latest) {
      toast('车辆不存在或已被删除', 'warning');
      return;
    }
    if (!vehicle.commissioned) {
      toast('仅正式在编车辆可创建维护待办', 'warning');
      return;
    }
    const existing = (state.data.tasks || []).find((task) => task
      && task.source === 'maintenance'
      && String(task.vehicleId) === id
      && task.status !== '已完成');
    if (existing) {
      toast(`该车辆已有未完成的维护待办：${existing.title || '维护待办'}`, 'info');
      return;
    }
    if (button instanceof HTMLButtonElement) {
      if (button.disabled) return;
      button.disabled = true;
      button.classList.add('is-loading');
    }
    const title = `维护待办：${vehicle.name}`;
    const ownerId = String(vehicle.owner?.id || latest.ownerId || '').trim();
    try {
      await createLinkedTask({
        title,
        category: '机械',
        vehicleId: id,
        ownerId,
        assigneeIds: ownerId ? [ownerId] : [],
        priority: '高',
        description: `由「车辆维护 · 在编管理」创建 · 当前状态：${vehicle.serviceStatus}${vehicle.code ? ` · 车号 ${vehicle.code}` : ''}`,
        source: 'maintenance',
        sourceId: id,
      });
      toast(`已创建维护待办「${title}」`, 'success');
    } catch (error) {
      if (button instanceof HTMLButtonElement && button.isConnected) {
        button.disabled = false;
        button.classList.remove('is-loading');
      }
      toast(error?.message || '创建维护待办失败，请稍后再试', 'error');
    }
  };

  const onClick = (event) => {
    const el = event.target instanceof Element
      ? event.target.closest('[data-ms-status-filter], [data-ms-action]')
      : null;
    if (!el || !root.contains(el)) return;

    if (el.dataset.msStatusFilter !== undefined) {
      const next = el.dataset.msStatusFilter;
      if (!MS_STATUS_FILTERS.includes(next) || next === msUI.status) return;
      msUI.status = next;
      paintResults();
      syncToolbar();
      return;
    }

    const action = el.dataset.msAction;
    if (!action) return;

    if (action === 'refresh') {
      void runRefresh(el);
      return;
    }
    if (action === 'clear-search') {
      msUI.search = '';
      const input = root.querySelector('[data-ms-search]');
      if (input) input.value = '';
      paintResults();
      focusSearchInput();
      return;
    }
    if (action === 'reset-filters') {
      resetFilters();
      return;
    }
    if (action === 'clear-focus') {
      msUI.vehicle = '';
      paintResults();
      return;
    }
    if (action === 'toggle-log') {
      const id = el.dataset.msId || '';
      if (!id) return;
      if (msUI.expandedLogs.has(id)) msUI.expandedLogs.delete(id);
      else msUI.expandedLogs.add(id);
      paintResults();
      const nextBtn = Array.from(root.querySelectorAll('[data-ms-action="toggle-log"]'))
        .find((btn) => btn.dataset.msId === id);
      if (nextBtn) nextBtn.focus({ preventScroll: true });
      return;
    }

    const id = el.dataset.msId || '';
    if (!id) return;
    if (action === 'create-maintenance-task') {
      void createMaintenanceTask(id, el);
      return;
    }
    if (action === 'open-checklist') {
      void openChecklistModal(id, el);
      return;
    }
    if (action === 'edit') {
      openRecordForm('vehicles', { id });
      return;
    }
    if (action === 'set-status') {
      const nextStatus = el.dataset.msStatus || '';
      if (!VEHICLE_SERVICE_STATUSES.includes(nextStatus)) return;
      const vehicle = buildModel(ctx).all.find((item) => item.id === id);
      if (!vehicle) {
        toast('车辆不存在或已被删除', 'warning');
        return;
      }
      if (!vehicle.commissioned) {
        toast('该车辆尚未正式在编，进度达到 100% 后自动入编', 'warning');
        return;
      }
      if (vehicle.serviceStatus === nextStatus) return;
      openStatusModal(vehicle, nextStatus);
    }
  };

  const onInput = (event) => {
    const input = event.target;
    if (!(input instanceof HTMLInputElement) || !input.matches('[data-ms-search]')) return;
    if (msUI.search === input.value) return;
    msUI.search = input.value;
    paintResults();
  };

  const onKeydown = (event) => {
    const input = event.target;
    if (event.key === 'Escape' && input instanceof HTMLInputElement
      && input.matches('[data-ms-search]') && input.value) {
      event.preventDefault();
      input.value = '';
      msUI.search = '';
      paintResults();
    }
  };

  const initialView = recomputeView();
  root.innerHTML = `<div class="ms-page">
    ${headHTML()}
    ${kpisHTML(initialView.model)}
    ${toolbarHTML(initialView)}
    <div class="ms-results" data-ms-results>${resultsHTML(initialView)}</div>
    ${rulesHTML()}
  </div>`;

  root.addEventListener('click', onClick);
  root.addEventListener('input', onInput);
  root.addEventListener('keydown', onKeydown);

  restoreSearchFocus();

  if (scrollPendingVehicle) {
    const targetId = scrollPendingVehicle;
    scrollPendingVehicle = '';
    if (msUI.vehicle === targetId) {
      const node = Array.from(root.querySelectorAll('[data-ms-card]'))
        .find((item) => item.dataset.msCard === targetId);
      if (node) {
        try {
          node.scrollIntoView({ block: 'center', behavior: 'smooth' });
        } catch (_) {
          try { node.scrollIntoView(); } catch (__) { /* 忽略滚动失败 */ }
        }
        node.classList.add('is-flash');
        flashTimer = window.setTimeout(() => {
          node.classList.remove('is-flash');
          flashTimer = 0;
        }, 1600);
      }
    }
  }

  return () => {
    root.removeEventListener('click', onClick);
    root.removeEventListener('input', onInput);
    root.removeEventListener('keydown', onKeydown);
    if (flashTimer) {
      window.clearTimeout(flashTimer);
      flashTimer = 0;
    }
    const active = document.activeElement;
    if (active && typeof active.matches === 'function' && active.matches('[data-ms-search]')) {
      let start = null;
      let end = null;
      try {
        start = active.selectionStart;
        end = active.selectionEnd;
      } catch (_) { /* ignore */ }
      msUI.pendingFocus = { start, end };
    }
  };
}
