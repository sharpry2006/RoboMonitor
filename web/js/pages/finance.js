import { icon } from '../icons.js';
import { openRecordForm } from '../forms.js';
import {
  barsLegendHTML, barsSVG, bindChartInteractions, donutSVG, legendHTML,
} from '../charts.js';
import { deleteRecord, findRecord, saveRecord, state } from '../store.js';
import {
  avatarHTML, badgeHTML, confirmDialog, emptyHTML, openModal, pageHead, pivotHTML, progressHTML,
  ringHTML, stageBarHTML, statusTone, toast,
} from '../ui.js';
import {
  REIMB_PENDING, REIMB_PROGRESS, REIMB_STATUSES, clamp, dateParts, dueLabel, escapeHTML,
  fmtDate, fmtMoney, num, round, sum, todayISO, toneForRate,
} from '../utils.js';

/* --------------------------------------------------------------------------
   Page-level view state (persists across the global rm:data re-render)
   -------------------------------------------------------------------------- */

const TAB_KEYS = ['budget', 'transactions', 'reimbursements', 'projects'];
const TAB_LABELS = {
  budget: '预算检测', transactions: '收支流水', reimbursements: '报销进度', projects: '额外项目',
};

const view = {
  tab: 'budget',
  txQuery: '',
  txType: 'all',
  txBudget: 'all',
  txMonth: 'all',
  budgetChartMode: 'donut',
  budgetFocus: '',
  reimbFilter: 'all',
  reimbQuery: '',
  reimbSort: 'default',
  focusReimb: '',
};

const CAT_COLORS = [
  'var(--cat-mechanical)', 'var(--cat-electrical)', 'var(--cat-algorithm)', 'var(--cat-hardware)',
  'var(--cat-operations)', 'var(--cyan)', 'var(--amber)', 'var(--violet)', 'var(--pink)',
];

const HEALTH_META = {
  good: { label: '健康', tone: 'success', icon: 'checkCircle' },
  warn: { label: '预警', tone: 'warning', icon: 'alert' },
  over: { label: '超支', tone: 'danger', icon: 'xCircle' },
};

const OVERALL_HEALTH_LABEL = { good: '预算健康', warn: '预算预警', over: '预算超支' };

const REIMB_ICON = {
  待审核: 'clock', 审核中: 'activity', 已批准: 'check', 已打款: 'checkCircle', 已驳回: 'xCircle',
};
const REIMB_STATUS_ORDER = { 待审核: 0, 审核中: 1, 已批准: 2, 已打款: 3, 已驳回: 4 };
const REIMB_STAGE_TONES = {
  待审核: 'warning', 审核中: 'accent', 已批准: 'violet', 已打款: 'success', 已驳回: 'danger',
};
const REIMB_SORTS = {
  default: '默认流程',
  submitted: '提交时间',
  amount: '金额',
  stay: '停留天数',
};
const REIMB_SORT_KEYS = Object.keys(REIMB_SORTS);

const NEXT_STEP = {
  待审核: { status: '审核中', label: '提交审核', icon: 'send', className: 'accent-soft' },
  审核中: { status: '已批准', label: '审核通过', icon: 'check', className: 'accent-soft' },
  已批准: { status: '已打款', label: '确认打款', icon: 'wallet', className: 'primary' },
  已驳回: { status: '待审核', label: '重新提交', icon: 'rotate', className: 'subtle' },
};

/* --------------------------------------------------------------------------
   Small pure helpers
   -------------------------------------------------------------------------- */

function safeArray(value) {
  return Array.isArray(value) ? value : [];
}

function optionHTML(value, label, selected) {
  return `<option value="${escapeHTML(value)}"${selected ? ' selected' : ''}>${escapeHTML(label)}</option>`;
}

function monthLabel(value) {
  const [year, month] = String(value).split('-');
  return `${year}年${Number(month)}月`;
}

function weekdayCN(value) {
  const p = dateParts(value);
  if (!p) return '';
  const date = new Date(Date.UTC(p.year, p.month - 1, p.day));
  return `周${'日一二三四五六'[date.getUTCDay()]}`;
}

function budgetIcon(name) {
  const text = String(name || '');
  if (/打印|线材|耗材/.test(text)) return 'printer';
  if (/备用|应急|储备/.test(text)) return 'shield';
  if (/运营|差旅|宣传|队服|报名/.test(text)) return 'flag';
  if (/算法|算力|视觉|相机/.test(text)) return 'cpu';
  if (/电控|电子|电气|电机/.test(text)) return 'zap';
  if (/机械|加工|结构|钣金/.test(text)) return 'wrench';
  if (/硬件|工具|紧固/.test(text)) return 'layers';
  return 'wallet';
}

function barWidths(amount, spent, pending) {
  const total = num(amount);
  const spentValue = Math.max(0, num(spent));
  const pendingValue = Math.max(0, num(pending));
  if (total > 0) {
    const spentWidth = clamp((spentValue / total) * 100, 0, 100);
    const pendingWidth = clamp((pendingValue / total) * 100, 0, 100 - spentWidth);
    return { spent: spentWidth, pending: pendingWidth };
  }
  if (spentValue > 0) return { spent: 100, pending: 0 };
  if (pendingValue > 0) return { spent: 0, pending: 100 };
  return { spent: 0, pending: 0 };
}

function catHealth(cat) {
  if (cat.health === 'over' || cat.health === 'warn') return cat.health;
  if (num(cat.amount) <= 0 && num(cat.used) > 0) return 'over';
  if (cat.health === 'good') return 'good';
  return num(cat.rate) >= 85 ? 'warn' : 'good';
}

function overallHealth(budget) {
  if (budget.health === 'over' || budget.health === 'warn') return budget.health;
  if (budget.health === 'good' && num(budget.available) >= 0) return 'good';
  if (num(budget.available) < 0) return 'over';
  return num(budget.executionRate) >= 85 ? 'warn' : 'good';
}

function linkedReimbId(txn) {
  if (!txn || typeof txn !== 'object') return '';
  if (txn.reimbursementId) return String(txn.reimbursementId);
  if (txn.source === 'reimbursement' && String(txn.id || '').startsWith('reimb-')) {
    return String(txn.id).slice('reimb-'.length);
  }
  return '';
}

function linkedReimbOf(txn) {
  const id = linkedReimbId(txn);
  return id ? findRecord('reimbursements', id) : null;
}

function reimbProgressOf(item) {
  const value = Number(item.progress);
  if (Number.isFinite(value)) return value;
  return REIMB_PROGRESS[item.status] ?? 0;
}

function money(value, opts = {}) {
  return fmtMoney(value, { decimals: true, ...opts });
}

function signedMoney(value) {
  const n = num(value);
  return n < 0 ? `-${money(Math.abs(n))}` : money(n);
}

function budgetNameOf(model, budgetId) {
  const cat = model.catLookup.get(budgetId);
  return cat ? cat.name : '未分类';
}

function budgetColorOf(model, budgetId) {
  const cat = model.catLookup.get(budgetId);
  return cat ? cat.color : 'var(--text-3)';
}

function uncategorizedExpense(model) {
  return sum(
    model.transactions.filter((txn) => txn.type === '支出' && (!txn.budgetId || !model.catLookup.has(txn.budgetId))),
    (txn) => num(txn.amount),
  );
}

function stayDaysOf(item) {
  const submitted = dateParts(item?.submittedAt);
  if (!submitted) return null;
  const refValue = item.status === '已打款' && item.paidAt ? item.paidAt : todayISO();
  const ref = dateParts(refValue);
  if (!ref) return null;
  const a = Date.UTC(submitted.year, submitted.month - 1, submitted.day);
  const b = Date.UTC(ref.year, ref.month - 1, ref.day);
  return Math.max(0, Math.round((b - a) / 86400000));
}

function reimbHaystack(model, item) {
  const applicant = model.members.get(item.applicantId);
  const vehicle = item.vehicleId ? model.vehicles.get(String(item.vehicleId)) : null;
  const sponsor = item.sponsorId ? model.sponsors.get(String(item.sponsorId)) : null;
  const manufacturer = item.manufacturerId ? model.manufacturers.get(String(item.manufacturerId)) : null;
  return [item.title, item.note, applicant?.name, vehicle?.name, sponsor?.name, manufacturer?.name, item.supplierName]
    .filter(Boolean).join(' ').toLowerCase();
}

function relationTagsHTML(model, item) {
  if (!item || typeof item !== 'object') return '';
  const tags = [];
  const vehicle = item.vehicleId ? model.vehicles.get(String(item.vehicleId)) : null;
  if (vehicle) {
    const name = String(vehicle.name || '未命名车辆');
    tags.push(`<span class="fin-vehicle" title="关联车辆：${escapeHTML(name)}">${icon('car', 13)}${escapeHTML(name)}</span>`);
  }
  const sponsor = item.sponsorId ? model.sponsors.get(String(item.sponsorId)) : null;
  if (sponsor) {
    const name = String(sponsor.name || '未命名赞助商');
    tags.push(`<span class="fin-relation is-sponsor" title="关联赞助商：${escapeHTML(name)}">${icon('handshake', 11)}${escapeHTML(name)}</span>`);
  }
  const manufacturer = item.manufacturerId ? model.manufacturers.get(String(item.manufacturerId)) : null;
  if (manufacturer) {
    const name = String(manufacturer.name || '未命名加工商');
    tags.push(`<span class="fin-relation is-manufacturer" title="关联加工商：${escapeHTML(name)}">${icon('factory', 11)}${escapeHTML(name)}</span>`);
  }
  return tags.join('');
}

function filteredReimbursements(model) {
  const query = view.reimbQuery.trim().toLowerCase();
  const rows = model.reimbursements.filter((item) => {
    if (view.reimbFilter !== 'all' && item.status !== view.reimbFilter) return false;
    if (query && !reimbHaystack(model, item).includes(query)) return false;
    return true;
  });
  const rank = (item) => REIMB_STATUS_ORDER[item.status] ?? 9;
  const submitted = (item) => String(item.submittedAt || '');
  return [...rows].sort((a, b) => {
    if (view.reimbSort === 'submitted') {
      return submitted(b).localeCompare(submitted(a)) || rank(a) - rank(b);
    }
    if (view.reimbSort === 'amount') {
      return num(b.amount) - num(a.amount) || rank(a) - rank(b);
    }
    if (view.reimbSort === 'stay') {
      const sa = stayDaysOf(a) ?? -1;
      const sb = stayDaysOf(b) ?? -1;
      return sb - sa || rank(a) - rank(b);
    }
    return rank(a) - rank(b) || submitted(b).localeCompare(submitted(a));
  });
}

function reimbResultLineHTML(model) {
  const all = model.reimbursements;
  const shown = filteredReimbursements(model).length;
  const active = view.reimbFilter !== 'all' || Boolean(view.reimbQuery.trim());
  if (!active) return `共 <b>${all.length}</b> 笔报销单`;
  const query = view.reimbQuery.trim();
  const scope = [
    view.reimbFilter !== 'all' ? escapeHTML(view.reimbFilter) : '',
    query ? `搜索「${escapeHTML(query.slice(0, 16))}」` : '',
  ].filter(Boolean).join(' · ');
  return `筛选出 <b>${shown}</b> / ${all.length} 笔${scope ? ` · ${scope}` : ''}`;
}

function reimbStageHTML(model) {
  const items = model.reimbursements;
  const stages = REIMB_STATUSES.map((status) => {
    const list = items.filter((item) => item.status === status);
    return {
      value: status,
      label: status,
      count: list.length,
      sub: money(sum(list, (item) => num(item.amount))),
      tone: REIMB_STAGE_TONES[status] || statusTone(status),
    };
  });
  return stageBarHTML(stages, view.reimbFilter === 'all' ? '' : view.reimbFilter, {
    ariaLabel: '报销五阶段概览',
  });
}

/* --------------------------------------------------------------------------
   Model
   -------------------------------------------------------------------------- */

function getModel(ctx) {
  const data = ctx.data || {};
  const summary = ctx.summary || {};
  const budget = summary.budget || {};
  const categories = safeArray(budget.categories);
  const transactions = safeArray(budget.transactions);
  const reimbursements = safeArray(budget.reimbursements);
  const projectsSummary = summary.projects || {};
  const projectItems = safeArray(projectsSummary.items);

  const members = new Map(safeArray(data.members).map((member) => [member.id, member]));
  const vehicles = new Map(safeArray(data.vehicles).map((vehicle) => [vehicle.id, vehicle]));
  const sponsors = new Map(safeArray(data.sponsors).map((sponsor) => [String(sponsor.id), sponsor]));
  const manufacturers = new Map(safeArray(data.manufacturers).map((manufacturer) => [String(manufacturer.id), manufacturer]));
  const reimbById = new Map(safeArray(data.reimbursements).map((item) => [item.id, item]));

  const catLookup = new Map();
  categories.forEach((cat, index) => {
    catLookup.set(cat.id, {
      id: cat.id,
      name: cat.name || '未命名分类',
      color: CAT_COLORS[index % CAT_COLORS.length],
      icon: budgetIcon(cat.name),
      index,
    });
  });

  const months = [...new Set(transactions
    .map((txn) => String(txn.date || '').slice(0, 7))
    .filter((month) => /^\d{4}-\d{2}$/.test(month)))].sort().reverse();

  const pendingReimbs = reimbursements.filter((item) => (
    typeof item.pending === 'boolean' ? item.pending : REIMB_PENDING.has(item.status)
  ));

  return {
    data,
    summary,
    budget,
    categories,
    transactions,
    reimbursements,
    projectItems,
    projects: {
      count: num(projectsSummary.count, projectItems.length),
      avgProgress: num(projectsSummary.avgProgress),
      totalBudget: num(projectsSummary.totalBudget),
      totalSpent: num(projectsSummary.totalSpent),
    },
    members,
    vehicles,
    sponsors,
    manufacturers,
    reimbById,
    catLookup,
    months,
    pendingCount: pendingReimbs.length,
    season: summary.team?.season || '',
  };
}

function normalizeView(model) {
  if (!TAB_KEYS.includes(view.tab)) view.tab = 'budget';
  if (!['all', '支出', '收入'].includes(view.txType)) view.txType = 'all';
  if (view.txBudget !== 'all' && view.txBudget !== '__none__' && !model.catLookup.has(view.txBudget)) {
    view.txBudget = 'all';
  }
  if (view.txBudget === '__none__'
    && !model.transactions.some((txn) => !txn.budgetId || !model.catLookup.has(txn.budgetId))) {
    view.txBudget = 'all';
  }
  if (view.txMonth !== 'all' && !model.months.includes(view.txMonth)) view.txMonth = 'all';
  if (view.reimbFilter !== 'all' && !REIMB_STATUSES.includes(view.reimbFilter)) view.reimbFilter = 'all';
  if (typeof view.txQuery !== 'string') view.txQuery = '';
  if (view.budgetChartMode !== 'pie') view.budgetChartMode = 'donut';
  if (typeof view.budgetFocus !== 'string') view.budgetFocus = '';
  if (view.budgetFocus && view.budgetFocus !== '__none__' && !model.catLookup.has(view.budgetFocus)) {
    view.budgetFocus = '';
  }
  if (view.budgetFocus === '__none__'
    && !model.transactions.some((txn) => !txn.budgetId || !model.catLookup.has(txn.budgetId))) {
    view.budgetFocus = '';
  }
  if (typeof view.reimbQuery !== 'string') view.reimbQuery = '';
  if (!REIMB_SORT_KEYS.includes(view.reimbSort)) view.reimbSort = 'default';
  if (typeof view.focusReimb !== 'string') view.focusReimb = '';
}

/* --------------------------------------------------------------------------
   Overview: hero + four KPI tiles
   -------------------------------------------------------------------------- */

function heroHTML(model) {
  const budget = model.budget;
  const total = num(budget.total);
  const spent = num(budget.spent);
  const pending = num(budget.pending);
  const used = num(budget.used, spent + pending);
  const available = num(budget.available, total - used);
  const rate = num(budget.executionRate, total > 0 ? round((used / total) * 100) : 0);
  const health = overallHealth(budget);
  const meta = HEALTH_META[health];
  const widths = barWidths(total, spent, pending);
  const remainingRate = total > 0 ? Math.max(0, Math.round((available / total) * 100)) : 0;

  const warnCount = model.categories.filter((cat) => catHealth(cat) === 'warn').length;
  const overCount = model.categories.filter((cat) => catHealth(cat) === 'over').length;
  let heroHint = `${model.categories.length} 个分类运行健康`;
  if (overCount > 0) heroHint = `${overCount} 个分类超支${warnCount ? ` · ${warnCount} 个预警` : ''}`;
  else if (warnCount > 0) heroHint = `${warnCount} 个分类预警 · 建议关注`;

  let availableSub = '尚未设置预算额度';
  if (available < 0) availableSub = `已超出 ${money(Math.abs(available))}，请立即调整`;
  else if (total > 0) availableSub = `剩余 ${remainingRate}% 预算空间`;

  const availableClass = available < 0 ? ' is-negative' : available === 0 ? ' is-zero' : '';
  const legendFree = available < 0
    ? `<span class="fin-legend-over"><i class="fin-swatch over"></i>已超支</span>`
    : `<span><i class="fin-swatch free"></i>剩余空间</span>`;

  return `<article class="fin-hero card is-${health}">
    <div class="fin-hero-head">
      <div class="fin-hero-heading">
        <div class="fin-hero-kicker">${icon('wallet', 14)}<span>可用余额</span>${model.season ? `<em>· ${escapeHTML(model.season)}</em>` : ''}</div>
        <div class="fin-hero-sub">${model.categories.length} 个预算分类 · ${escapeHTML(availableSub)}</div>
      </div>
      <div class="fin-hero-status">
        <span class="badge ${meta.tone}">${icon(meta.icon, 11)}${escapeHTML(OVERALL_HEALTH_LABEL[health])}</span>
      </div>
    </div>
    <div class="fin-hero-primary${availableClass}">
      <div class="fin-hero-value">${signedMoney(available)}</div>
      <div class="fin-hero-rate"><b>${rate}<small>%</small></b><span>总体执行率</span></div>
    </div>
    <div class="fin-meter-wrap">
      <div class="fin-meter" role="img" aria-label="总体预算执行进度 ${rate}%，已花 ${spent} 元，在途 ${pending} 元">
        <div class="fin-meter-track">
          <span class="fin-seg spent" style="width:${widths.spent.toFixed(2)}%"></span>
          <span class="fin-seg pending" style="width:${widths.pending.toFixed(2)}%"></span>
        </div>
        <i class="fin-tick warn" style="left:85%" aria-hidden="true"></i>
        <i class="fin-tick over" style="left:100%" aria-hidden="true"></i>
        <div class="fin-meter-scale" aria-hidden="true">
          <span class="fin-scale-zero">0%</span>
          <span class="fin-scale-warn">85% 预警</span>
          <span class="fin-scale-over">100% 超支</span>
        </div>
      </div>
    </div>
    <div class="fin-hero-foot">
      <div class="fin-legend">
        <span><i class="fin-swatch spent"></i>已花</span>
        <span><i class="fin-swatch pending"></i>在途</span>
        ${legendFree}
      </div>
      <span class="fin-hero-hint">${icon('info', 12)}${escapeHTML(heroHint)}</span>
    </div>
  </article>`;
}

function kpisHTML(model) {
  const budget = model.budget;
  const total = num(budget.total);
  const spent = num(budget.spent);
  const pending = num(budget.pending);
  const income = num(budget.incomeReceived);
  const netCash = income - spent;

  const spentRate = total > 0 ? Math.round((spent / total) * 100) : 0;
  const pendingRate = total > 0 ? Math.round((pending / total) * 100) : 0;
  const incomeRate = total > 0 ? clamp(Math.round((income / total) * 100), 0, 100) : (income > 0 ? 100 : 0);

  const cards = [
    {
      tone: 'accent', icon: 'wallet', label: '预算总额',
      value: money(total), sub: `${model.categories.length} 个分类 · 独立项目另计`,
      bar: total > 0 ? 100 : 0,
    },
    {
      tone: 'violet', icon: 'receipt', label: '已发生支出',
      value: money(spent), sub: `已入账 · 占总额 ${spentRate}%`, bar: spentRate,
    },
    {
      tone: 'warning', icon: 'clock', label: '在途报销',
      value: money(pending), sub: `${model.pendingCount} 笔待处理 · 占总额 ${pendingRate}%`, bar: pendingRate,
    },
    {
      tone: netCash < 0 ? 'danger' : 'success', icon: 'trendingUp', label: '收入已到账',
      value: money(income), sub: `净现金流 ${signedMoney(netCash)}`,
      bar: incomeRate,
    },
  ];

  return `<div class="fin-kpis">${cards.map((card) => `<article class="fin-kpi fin-kpi--${card.tone}">
      <div class="fin-kpi-top">
        <span class="fin-kpi-icon">${icon(card.icon, 14)}</span>
        <span class="fin-kpi-label">${escapeHTML(card.label)}</span>
      </div>
      <div class="fin-kpi-value">${card.value}</div>
      <div class="fin-kpi-sub">${escapeHTML(card.sub)}</div>
      <div class="fin-kpi-meter" aria-hidden="true"><i style="width:${clamp(card.bar, 0, 100).toFixed(1)}%"></i></div>
    </article>`).join('')}</div>`;
}

/* --------------------------------------------------------------------------
   Tab 1 · 预算检测
   -------------------------------------------------------------------------- */

function categoryRowHTML(model, cat, index) {
  const info = model.catLookup.get(cat.id) || {
    color: CAT_COLORS[index % CAT_COLORS.length], icon: budgetIcon(cat.name),
  };
  const health = catHealth(cat);
  const meta = HEALTH_META[health];
  const amount = num(cat.amount);
  const spent = num(cat.spent);
  const pending = num(cat.pending);
  const used = num(cat.used, spent + pending);
  const available = num(cat.available, amount - used);
  const rate = num(cat.rate);
  const widths = barWidths(amount, spent, pending);
  const overAmount = Math.max(0, used - amount);
  const note = String(cat.note || '').trim();

  let footLeft;
  if (overAmount > 0) {
    footLeft = `<span class="fin-cat-over">${icon('alert', 12)}超出 ${money(overAmount)}</span>`;
  } else if (health === 'over') {
    footLeft = `<span class="fin-cat-over">${icon('alert', 12)}额度已用满</span>`;
  } else {
    footLeft = `<span class="fin-cat-remain">${icon('wallet', 12)}剩余 <b>${money(Math.max(0, available))}</b></span>`;
  }

  const barLabel = `${cat.name || '预算分类'}：额度 ${amount} 元，已花 ${spent} 元，在途 ${pending} 元，使用率 ${rate}%`;
  const freeWidth = Math.max(0, 100 - widths.spent - widths.pending);

  return `<article class="fin-cat is-${health}" style="--cat:${info.color}" data-budget-id="${escapeHTML(cat.id)}">
    <div class="fin-cat-ident">
      <span class="fin-cat-icon">${icon(info.icon, 17)}</span>
      <div class="fin-cat-namewrap">
        <div class="fin-cat-name" title="${escapeHTML(cat.name || '未命名分类')}">${escapeHTML(cat.name || '未命名分类')}</div>
        <div class="fin-cat-note" title="${escapeHTML(note)}">${note ? escapeHTML(note) : '未填写说明'}</div>
      </div>
    </div>
    <div class="fin-cat-metrics">
      <div class="fin-cat-figures">
        <span class="fin-fig"><em>额度</em><b>${money(amount)}</b></span>
        <span class="fin-fig"><em>已花</em><b>${money(spent)}</b></span>
        <span class="fin-fig is-pending"><em>在途</em><b>${money(pending)}</b></span>
      </div>
      <div class="fin-cat-bar" role="img" aria-label="${escapeHTML(barLabel)}">
        <span class="spent" style="width:${widths.spent.toFixed(2)}%"></span>
        <span class="pending" style="width:${widths.pending.toFixed(2)}%"></span>
        ${freeWidth > 0 ? `<span class="free" style="width:${freeWidth.toFixed(2)}%"></span>` : ''}
      </div>
      <div class="fin-cat-foot">
        ${footLeft}
        <span class="fin-cat-used">合计使用 <b>${money(used)}</b></span>
      </div>
    </div>
    <div class="fin-cat-side">
      <div class="fin-cat-rate">${rate}<small>%</small></div>
      <div class="fin-cat-side-stack">
        ${badgeHTML(meta.label, meta.tone, meta.icon)}
        <div class="fin-cat-actions">
          <button type="button" class="icon-btn sm" data-action="edit-budget" data-id="${escapeHTML(cat.id)}" title="编辑预算分类" aria-label="编辑预算分类 ${escapeHTML(cat.name || '')}">${icon('edit', 14)}</button>
          <button type="button" class="icon-btn sm fin-danger" data-action="delete-budget" data-id="${escapeHTML(cat.id)}" title="删除预算分类" aria-label="删除预算分类 ${escapeHTML(cat.name || '')}">${icon('trash', 14)}</button>
        </div>
      </div>
    </div>
  </article>`;
}

function budgetVizHTML(model) {
  const cats = model.categories;
  const slices = cats.map((cat, index) => {
    const info = model.catLookup.get(cat.id) || {
      name: cat.name || '未命名分类',
      color: CAT_COLORS[index % CAT_COLORS.length],
    };
    const used = num(cat.used, num(cat.spent) + num(cat.pending));
    return {
      key: cat.id,
      label: info.name,
      value: used,
      color: info.color,
      legendValue: money(used),
      tip: `${info.name}|已用 ${money(used)} · 使用率 ${num(cat.rate)}%`,
      ariaLabel: `${info.name} 已用 ${money(used)}`,
    };
  });
  const uncat = uncategorizedExpense(model);
  if (uncat > 0) {
    slices.push({
      key: '__none__',
      label: '未分类',
      value: uncat,
      color: 'var(--text-3)',
      legendValue: money(uncat),
      tip: `未分类|已支出 ${money(uncat)}`,
      ariaLabel: `未分类 已支出 ${money(uncat)}`,
    });
  }
  const totalUsed = sum(slices, (slice) => slice.value);
  const mode = view.budgetChartMode === 'pie' ? 'pie' : 'donut';
  const activeKey = view.budgetFocus || '';
  const donut = donutSVG({
    slices,
    size: 176,
    thickness: 22,
    mode,
    activeKey,
    centerValue: fmtMoney(totalUsed, { compact: true }),
    centerLabel: '已用预算',
    emptyText: '暂无已用预算记录',
    ariaLabel: `预算分类已用占比${mode === 'pie' ? '饼图' : '环形图'}`,
  });
  const legend = legendHTML(slices, { activeKey, maxSlices: 8 });

  const barCats = cats.slice(0, 8);
  const barGroups = barCats.map((cat) => ({ key: cat.id, label: cat.name || '未命名分类' }));
  const barSeries = [
    {
      key: 'spent',
      label: '已支出',
      color: 'var(--accent)',
      values: barCats.map((cat) => Math.max(0, num(cat.spent))),
      format: (value) => money(value),
    },
    {
      key: 'pending',
      label: '在途',
      color: 'var(--warning)',
      values: barCats.map((cat) => Math.max(0, num(cat.pending))),
      format: (value) => money(value),
    },
  ];
  const bars = barsSVG({
    groups: barGroups,
    series: barSeries,
    compact: true,
    interactive: true,
    activeKey,
    axisFormat: (value) => {
      const n = Math.max(0, Math.round(num(value)));
      if (n === 0) return '¥0';
      if (n >= 1000) return `¥${(n / 1000).toFixed(n % 1000 === 0 ? 0 : 1)}k`;
      return `¥${n}`;
    },
    emptyText: '暂无预算分类对比',
    ariaLabel: '各预算分类已支出与在途金额对比',
  });

  let focusDetail = '';
  if (activeKey) {
    if (activeKey === '__none__' && uncat > 0) {
      focusDetail = `<div class="fin-viz-focus">
        <div class="fin-viz-focus-main"><i style="--cat:var(--text-3)"></i><span>未分类</span><b>已支出 ${money(uncat)}</b></div>
        <button type="button" class="btn ghost sm" data-action="view-budget-tx" data-id="__none__">查看未分类流水${icon('arrowRight', 12)}</button>
      </div>`;
    } else {
      const cat = cats.find((item) => item.id === activeKey);
      if (cat) {
        const info = model.catLookup.get(cat.id);
        const used = num(cat.used, num(cat.spent) + num(cat.pending));
        focusDetail = `<div class="fin-viz-focus">
          <div class="fin-viz-focus-main"><i style="--cat:${escapeHTML(info?.color || 'var(--accent)')}"></i><span>${escapeHTML(cat.name || '未命名分类')}</span><b>已用 ${money(used)} · ${num(cat.rate)}%</b></div>
          <button type="button" class="btn ghost sm" data-action="view-budget-tx" data-id="${escapeHTML(cat.id)}">查看该分类流水${icon('arrowRight', 12)}</button>
        </div>`;
      }
    }
  }

  return `<div class="fin-viz widget-grid" aria-label="预算可视化总览">
    <article class="viz-card fin-viz-card" data-span="5" data-viz-scope="budget-cats">
      <div class="viz-card-head">
        <div class="fin-viz-heading">
          <div class="fin-viz-title">${icon('pieChart', 14)}预算分类已用占比</div>
          <div class="fin-viz-sub">已花 + 在途 · 点击扇区或图例查看对应流水</div>
        </div>
        <div class="segmented fin-chart-mode" role="group" aria-label="切换分类图表形态">
          <button type="button" class="seg-btn ${mode === 'donut' ? 'active' : ''}" data-chart-mode="budget" data-mode="donut" aria-pressed="${mode === 'donut'}">环形</button>
          <button type="button" class="seg-btn ${mode === 'pie' ? 'active' : ''}" data-chart-mode="budget" data-mode="pie" aria-pressed="${mode === 'pie'}">饼图</button>
        </div>
      </div>
      <div class="fin-viz-chart">${donut}</div>
      ${legend}
    </article>
    <article class="viz-card fin-viz-card" data-span="7" data-viz-scope="budget-bars">
      <div class="viz-card-head">
        <div class="fin-viz-heading">
          <div class="fin-viz-title">${icon('barChart', 14)}已支出 vs 在途</div>
          <div class="fin-viz-sub">按预算分类对比 · 点击柱体高亮分类${cats.length > 8 ? '（显示前 8 个分类）' : ''}</div>
        </div>
        ${barsLegendHTML(barSeries)}
      </div>
      <div class="fin-viz-chart">${bars}</div>
      ${focusDetail}
    </article>
  </div>`;
}

function budgetPanelHTML(model) {
  const cats = model.categories;
  const counts = { good: 0, warn: 0, over: 0 };
  cats.forEach((cat) => { counts[catHealth(cat)] += 1; });

  let note = '暂无预算分类，新增后开始检测';
  if (cats.length) {
    note = `${counts.warn} 个分类进入预警，${counts.over} 个超支${counts.good ? `，${counts.good} 个健康` : ''}`;
  }

  return `<div class="fin-panel-head">
      <div class="fin-panel-heading">
        <h2 class="fin-panel-title">${icon('activity', 17)}预算检测<span class="fin-panel-count">${cats.length}</span></h2>
        <p class="fin-panel-sub">已花 + 在途 = 合计使用 · 达到 <b>85%</b> 预警，达到 <b>100%</b> 超支</p>
      </div>
      <button type="button" class="btn subtle sm" data-action="new-budget">${icon('plus', 14)}新增分类</button>
    </div>
    ${cats.length ? budgetVizHTML(model) : ''}
    <div class="fin-detect-bar">
      <div class="fin-detect-pills">
        <span class="fin-detect-pill good${counts.good ? '' : ' is-zero'}"><i class="dot success"></i>健康 <b>${counts.good}</b></span>
        <span class="fin-detect-pill warn${counts.warn ? '' : ' is-zero'}"><i class="dot warning"></i>预警 <b>${counts.warn}</b></span>
        <span class="fin-detect-pill over${counts.over ? '' : ' is-zero'}"><i class="dot danger"></i>超支 <b>${counts.over}</b></span>
      </div>
      <span class="fin-detect-note">${icon('info', 13)}${escapeHTML(note)}</span>
      <span class="fin-detect-legend"><span><i class="fin-swatch spent"></i>已花</span><span><i class="fin-swatch pending"></i>在途</span></span>
    </div>
    ${cats.length
      ? `<div class="fin-cat-list">${cats.map((cat, index) => categoryRowHTML(model, cat, index)).join('')}</div>`
      : emptyHTML({
        iconName: 'wallet',
        title: '还没有预算分类',
        text: '先建立战队的预算盘子，再记录每一笔支出；预算检测会自动计算已花、在途与健康度。',
        action: `<button type="button" class="btn primary sm" data-action="new-budget">${icon('plus', 14)}新增预算分类</button>`,
      })}`;
}

/* --------------------------------------------------------------------------
   Tab 2 · 收支流水
   -------------------------------------------------------------------------- */

function filterTransactions(model) {
  const query = view.txQuery.trim().toLowerCase();
  const rows = model.transactions.filter((txn) => {
    if (view.txType !== 'all' && txn.type !== view.txType) return false;
    if (view.txBudget === '__none__') {
      if (txn.budgetId && model.catLookup.has(txn.budgetId)) return false;
    } else if (view.txBudget !== 'all' && txn.budgetId !== view.txBudget) {
      return false;
    }
    if (view.txMonth !== 'all' && String(txn.date || '').slice(0, 7) !== view.txMonth) return false;
    if (query) {
      const handler = model.members.get(txn.handlerId);
      const vehicle = model.vehicles.get(txn.vehicleId);
      const sponsor = txn.sponsorId ? model.sponsors.get(String(txn.sponsorId)) : null;
      const manufacturer = txn.manufacturerId ? model.manufacturers.get(String(txn.manufacturerId)) : null;
      const category = model.catLookup.get(txn.budgetId);
      const haystack = [txn.title, txn.note, handler?.name, vehicle?.name, sponsor?.name, manufacturer?.name, category?.name]
        .filter(Boolean).join(' ').toLowerCase();
      if (!haystack.includes(query)) return false;
    }
    return true;
  });
  const expense = sum(rows.filter((txn) => txn.type !== '收入'), (txn) => num(txn.amount));
  const income = sum(rows.filter((txn) => txn.type === '收入'), (txn) => num(txn.amount));
  return {
    rows,
    expense,
    income,
    net: income - expense,
    filtered: Boolean(query) || view.txType !== 'all' || view.txBudget !== 'all' || view.txMonth !== 'all',
  };
}

function transactionRowHTML(model, txn) {
  const rid = linkedReimbId(txn);
  const linked = Boolean(rid && model.reimbById.has(rid));
  const isIncome = txn.type === '收入';
  const handler = model.members.get(txn.handlerId);
  const category = model.catLookup.get(txn.budgetId);
  const categoryName = category ? category.name : '未分类';
  const categoryColor = category ? category.color : 'var(--text-3)';
  const note = String(txn.note || '').trim();
  const date = dateParts(txn.date);
  const dateSub = date ? `${date.year} · ${weekdayCN(txn.date)}` : '日期待补';
  const title = txn.title || '未命名流水';

  const handlerHTML = handler?.name
    ? `<span class="fin-person">${avatarHTML(handler.name, { size: 'sm' })}<span>${escapeHTML(handler.name)}</span></span>`
    : '<span class="dim">—</span>';
  const relationHTML = relationTagsHTML(model, txn);
  const relatedHTML = relationHTML
    ? `<div class="fin-relations">${relationHTML}</div>`
    : '<span class="dim">—</span>';
  const actionsHTML = linked
    ? `<button type="button" class="btn ghost sm fin-view-reimb" data-action="view-reimb" data-id="${escapeHTML(rid)}" title="查看关联的报销单">查看报销${icon('arrowRight', 12)}</button>`
    : `<button type="button" class="icon-btn sm" data-action="edit-txn" data-id="${escapeHTML(txn.id)}" title="编辑流水" aria-label="编辑流水 ${escapeHTML(title)}">${icon('edit', 14)}</button><button type="button" class="icon-btn sm fin-danger" data-action="delete-txn" data-id="${escapeHTML(txn.id)}" title="删除流水" aria-label="删除流水 ${escapeHTML(title)}">${icon('trash', 14)}</button>`;

  return `<tr data-tx-id="${escapeHTML(txn.id)}">
    <td><div class="fin-tx-date"><b>${escapeHTML(fmtDate(txn.date))}</b><span>${escapeHTML(dateSub)}</span></div></td>
    <td class="fin-td-title">
      <div class="fin-tx-title" title="${escapeHTML(title)}">${escapeHTML(title)}</div>
      ${note ? `<div class="fin-tx-note" title="${escapeHTML(note)}">${escapeHTML(note)}</div>` : ''}
      ${linked ? `<span class="fin-linked-tag">${icon('link', 11)}报销联动</span>` : ''}
    </td>
    <td><span class="fin-cat-tag"><i style="--cat:${categoryColor}"></i>${escapeHTML(categoryName)}</span></td>
    <td>${handlerHTML}</td>
    <td>${relatedHTML}</td>
    <td><span class="fin-type ${isIncome ? 'income' : 'expense'}"><i></i>${isIncome ? '收入' : '支出'}</span></td>
    <td class="td-num"><span class="fin-tx-amount ${isIncome ? 'income' : 'expense'}">${isIncome ? '+' : '-'}${money(num(txn.amount))}</span></td>
    <td class="td-actions">${actionsHTML}</td>
  </tr>`;
}

function transactionResultsHTML(model) {
  normalizeView(model);
  const all = model.transactions;
  if (!all.length) {
    return emptyHTML({
      iconName: 'receipt',
      title: '还没有收支流水',
      text: '记录第一笔采购或赞助到账，预算检测与分类使用率会立即更新。',
      action: `<button type="button" class="btn primary sm" data-action="new-transaction">${icon('plus', 14)}记一笔</button>`,
    });
  }

  const result = filterTransactions(model);
  if (!result.rows.length) {
    return emptyHTML({
      iconName: 'search',
      title: '没有匹配的流水',
      text: '换一个关键词，或清除筛选条件后再看看。',
      action: `<button type="button" class="btn subtle sm" data-action="reset-tx-filter">${icon('rotate', 13)}清除筛选</button>`,
    });
  }

  return `<div class="table-wrap fin-tx-tablewrap">
      <table class="table fin-tx-table">
        <thead>
          <tr>
            <th scope="col">日期</th>
            <th scope="col">事项</th>
            <th scope="col">分类</th>
            <th scope="col">经办人</th>
            <th scope="col">关联对象</th>
            <th scope="col">类型</th>
            <th scope="col" class="td-num">金额</th>
            <th scope="col" class="td-actions">操作</th>
          </tr>
        </thead>
        <tbody>${result.rows.map((txn) => transactionRowHTML(model, txn)).join('')}</tbody>
      </table>
    </div>
    <div class="fin-tx-summary">
      <div class="fin-tx-summary-left">
        <span>${result.filtered ? `筛选结果 <b>${result.rows.length}</b> / ${all.length} 笔` : `共 <b>${all.length}</b> 笔流水`}</span>
        ${result.filtered ? `<button type="button" class="fin-tx-reset" data-action="reset-tx-filter">${icon('rotate', 11)}清除筛选</button>` : ''}
      </div>
      <div class="fin-tx-summary-right">
        <span class="out">支出合计 <b>${money(result.expense)}</b></span>
        <span class="in">收入合计 <b>${money(result.income)}</b></span>
        <span class="net">净额 <b>${money(result.net, { sign: true })}</b></span>
      </div>
    </div>
    <div class="fin-tx-hint">${icon('info', 12)}<span>带有「报销联动」标记的流水由报销单自动生成；如需修改金额或分类，请前往「报销进度」编辑对应报销单，避免破坏联动关系。</span></div>`;
}

function transactionsPanelHTML(model) {
  const all = model.transactions;
  const typeCounts = { 支出: 0, 收入: 0 };
  all.forEach((txn) => { if (txn.type === '收入') typeCounts.收入 += 1; else typeCounts.支出 += 1; });

  const budgetOptions = [
    optionHTML('all', '全部分类', view.txBudget === 'all'),
    ...model.categories.map((cat) => optionHTML(cat.id, cat.name, view.txBudget === cat.id)),
  ];
  const hasUncategorized = all.some((txn) => !txn.budgetId || !model.catLookup.has(txn.budgetId));
  if (hasUncategorized) budgetOptions.push(optionHTML('__none__', '未分类', view.txBudget === '__none__'));

  const monthOptions = [
    optionHTML('all', '全部月份', view.txMonth === 'all'),
    ...model.months.map((month) => optionHTML(month, monthLabel(month), view.txMonth === month)),
  ];

  const typeDefs = [
    ['all', '全部', all.length],
    ['支出', '支出', typeCounts.支出],
    ['收入', '收入', typeCounts.收入],
  ];

  return `<div class="fin-panel-head">
      <div class="fin-panel-heading">
        <h2 class="fin-panel-title">${icon('receipt', 17)}收支流水<span class="fin-panel-count">${all.length}</span></h2>
        <p class="fin-panel-sub">最新流水在前 · 共 ${all.length} 笔 · 已发生支出 <b>${money(num(model.budget.spent))}</b> · 收入已到账 <b>${money(num(model.budget.incomeReceived))}</b></p>
      </div>
      <button type="button" class="btn primary sm" data-action="new-transaction">${icon('plus', 14)}记一笔</button>
    </div>
    <div class="fin-tx-toolbar">
      <div class="search-field fin-tx-search">
        ${icon('search', 15)}
        <input class="input" id="fin-tx-search" type="search" placeholder="搜索事项、经办人或备注…" value="${escapeHTML(view.txQuery)}" autocomplete="off" spellcheck="false" aria-label="搜索流水">
      </div>
      <div class="segmented fin-tx-type" role="group" aria-label="收支类型筛选">
        ${typeDefs.map(([value, label, count]) => `<button type="button" class="seg-btn${view.txType === value ? ' active' : ''}" data-tx-type="${escapeHTML(value)}" aria-pressed="${view.txType === value}">${escapeHTML(label)}<span class="fin-seg-count">${count}</span></button>`).join('')}
      </div>
      <select class="select fin-tx-select" data-tx-budget aria-label="按预算分类筛选">${budgetOptions.join('')}</select>
      <select class="select fin-tx-select fin-tx-month" data-tx-month aria-label="按月份筛选">${monthOptions.join('')}</select>
    </div>
    <div id="fin-tx-results">${transactionResultsHTML(model)}</div>`;
}

/* --------------------------------------------------------------------------
   Tab 3 · 报销进度
   -------------------------------------------------------------------------- */

function reimbCardHTML(model, item) {
  const status = item.status || '待审核';
  const tone = statusTone(status);
  const progress = reimbProgressOf(item);
  const applicant = model.members.get(item.applicantId);
  const applicantName = applicant?.name || '未指定申请人';
  const role = applicant?.role || '申请人';
  const categoryName = budgetNameOf(model, item.budgetId);
  const categoryColor = budgetColorOf(model, item.budgetId);
  const next = NEXT_STEP[status];
  const note = String(item.note || '').trim();
  const isPaid = status === '已打款';
  const isRejected = status === '已驳回';
  const isFocused = view.focusReimb === item.id;
  const title = item.title || '未命名报销';
  const submitted = item.submittedAt ? `提交于 ${fmtDate(item.submittedAt)}` : '未填写提交日期';
  const invoiceCount = num(item.invoiceCount, 0);
  const isPending = REIMB_PENDING.has(status);
  const stay = stayDaysOf(item);
  let stayTag = '';
  if (isPending && stay !== null) {
    const stayTone = stay >= 7 ? 'danger' : stay >= 3 ? 'warning' : '';
    stayTag = `<span class="tag${stayTone ? ` ${stayTone}` : ''}" title="提交于 ${escapeHTML(fmtDate(item.submittedAt, { year: true }))} · 已停留 ${stay} 天">${icon('clock', 10)}停留 ${stay} 天</span>`;
  }

  const nextButton = next
    ? `<button type="button" class="btn ${next.className} sm" data-action="advance-reimb" data-id="${escapeHTML(item.id)}">${icon(next.icon, 14)}${escapeHTML(next.label)}</button>`
    : '';
  const progressTone = tone === 'accent' ? '' : tone;

  return `<article class="fin-reimb tone-${tone}${isFocused ? ' is-focus' : ''}${isRejected ? ' is-rejected' : ''}" data-reimb-id="${escapeHTML(item.id)}">
    <div class="fin-reimb-top">
      <div class="fin-reimb-heading">
        <h3 class="fin-reimb-title" title="${escapeHTML(title)}">${escapeHTML(title)}</h3>
        <div class="fin-reimb-sub">${icon('calendar', 12)}${escapeHTML(submitted)}</div>
      </div>
      ${badgeHTML(status, tone, REIMB_ICON[status] || 'receipt')}
    </div>
    <div class="fin-reimb-main">
      <div class="fin-reimb-person">
        ${avatarHTML(applicant?.name || '未指定', { size: 'sm' })}
        <div class="fin-reimb-person-text">
          <div class="fin-reimb-person-name">${escapeHTML(applicantName)}</div>
          <div class="fin-reimb-person-role">${escapeHTML(role)}</div>
        </div>
      </div>
      <div class="fin-reimb-amount">${money(num(item.amount))}</div>
    </div>
    <div class="fin-reimb-tags">
      <span class="fin-cat-tag"><i style="--cat:${categoryColor}"></i>${escapeHTML(categoryName)}</span>
      ${relationTagsHTML(model, item)}
      ${String(item.supplierName || '').trim() ? `<span class="fin-relation is-manufacturer" title="供应商 / 加工商">${icon('factory', 11)}${escapeHTML(String(item.supplierName).trim())}</span>` : ''}
      <span class="fin-reimb-invoice">${icon('file', 12)}发票 ${escapeHTML(String(invoiceCount))} 张</span>
      ${stayTag}
      ${item.paidAt ? `<span class="fin-reimb-paid">${icon('checkCircle', 12)}${fmtDate(item.paidAt)} 打款</span>` : ''}
    </div>
    ${note ? `<div class="fin-reimb-note" title="${escapeHTML(note)}">${icon('info', 12)}<span>${escapeHTML(note)}</span></div>` : ''}
    <div class="fin-reimb-progress">
      <div class="fin-reimb-progress-head"><span>流程进度</span><b>${progress}%</b></div>
      ${progressHTML(progress, { tone: progressTone, size: 'thick', label: `${status} · 进度 ${progress}%` })}
    </div>
    <div class="fin-reimb-foot">
      <div class="fin-reimb-foot-main">
        ${nextButton}
        ${isPaid ? `<span class="fin-reimb-linked">${icon('link', 12)}已生成联动流水</span>` : ''}
      </div>
      <div class="fin-reimb-foot-tools">
        ${isPaid ? `<button type="button" class="btn ghost sm fin-reimb-txnlink" data-action="view-reimb-txn" data-id="${escapeHTML(item.id)}">查看流水${icon('arrowRight', 12)}</button>` : ''}
        <button type="button" class="icon-btn sm" data-action="edit-reimb" data-id="${escapeHTML(item.id)}" title="编辑报销单" aria-label="编辑报销单 ${escapeHTML(title)}">${icon('edit', 14)}</button>
        <button type="button" class="icon-btn sm fin-danger" data-action="delete-reimb" data-id="${escapeHTML(item.id)}" title="删除报销单" aria-label="删除报销单 ${escapeHTML(title)}">${icon('trash', 14)}</button>
      </div>
    </div>
  </article>`;
}

function reimbCardsHTML(model) {
  const all = model.reimbursements;
  if (!all.length) {
    return emptyHTML({
      iconName: 'receipt',
      title: '还没有报销单',
      text: '从待审核到已打款，每一步都会记录在这里；确认打款时会自动生成支出流水并计入预算。',
      action: `<button type="button" class="btn primary sm" data-action="new-reimb">${icon('plus', 14)}新增报销</button>`,
    });
  }
  const filtered = filteredReimbursements(model);
  if (!filtered.length) {
    const hasQuery = Boolean(view.reimbQuery.trim());
    const title = hasQuery
      ? '没有匹配的报销单'
      : (view.reimbFilter !== 'all' ? `「${view.reimbFilter}」状态下暂无报销单` : '暂无报销单');
    const text = hasQuery
      ? '换一个关键词，或清空搜索后查看全部报销单。'
      : '切换其他状态，或查看全部报销单。';
    return emptyHTML({
      iconName: hasQuery ? 'search' : 'inbox',
      title,
      text,
      action: `${hasQuery ? `<button type="button" class="btn subtle sm" data-action="clear-reimb-search">${icon('rotate', 13)}清空搜索</button>` : ''}<button type="button" class="btn subtle sm" data-reimb-filter="all">查看全部报销</button>`,
    });
  }
  return filtered.map((item) => reimbCardHTML(model, item)).join('');
}

function reimbursementsPanelHTML(model) {
  const items = model.reimbursements;
  const statusCounts = Object.fromEntries(REIMB_STATUSES.map((status) => [status, 0]));
  items.forEach((item) => {
    if (statusCounts[item.status] !== undefined) statusCounts[item.status] += 1;
  });
  const pendingAmount = num(model.budget.pending);
  const paidAmount = sum(items.filter((item) => item.status === '已打款'), (item) => num(item.amount));
  const pendingCount = model.pendingCount;

  const chips = [
    `<button type="button" class="fin-status-chip${view.reimbFilter === 'all' ? ' active' : ''}" data-reimb-filter="all" aria-pressed="${view.reimbFilter === 'all'}"><span>全部</span><b>${items.length}</b></button>`,
    ...REIMB_STATUSES.map((status) => `<button type="button" class="fin-status-chip${view.reimbFilter === status ? ' active' : ''}" data-reimb-filter="${escapeHTML(status)}" aria-pressed="${view.reimbFilter === status}"><i class="dot ${statusTone(status)}"></i><span>${escapeHTML(status)}</span><b>${statusCounts[status]}</b></button>`),
  ].join('');

  return `<div class="fin-panel-head">
      <div class="fin-panel-heading">
        <h2 class="fin-panel-title">${icon('send', 17)}报销进度<span class="fin-panel-count">${items.length}</span></h2>
        <p class="fin-panel-sub">在途 <b>${money(pendingAmount)}</b> · ${pendingCount} 笔待处理 · 已打款 <b>${money(paidAmount)}</b> · 确认打款会自动生成支出流水并计入预算</p>
      </div>
      <button type="button" class="btn primary sm" data-action="new-reimb">${icon('plus', 14)}新增报销</button>
    </div>
    <div class="fin-reimb-stage" id="fin-reimb-stage">${reimbStageHTML(model)}</div>
    <div class="fin-reimb-chips" role="group" aria-label="按报销状态筛选">
      ${chips}
      <span class="fin-reimb-inflight">${icon('clock', 13)}在途合计 <b>${money(pendingAmount)}</b></span>
    </div>
    <div class="fin-reimb-toolbar">
      <div class="search-field fin-reimb-search ${view.reimbQuery ? 'has-value' : ''}">
        ${icon('search', 15)}
        <input class="input" id="fin-reimb-search" type="search" placeholder="搜索报销标题、申请人或备注…" value="${escapeHTML(view.reimbQuery)}" maxlength="80" autocomplete="off" spellcheck="false" aria-label="搜索报销单">
        <button type="button" class="icon-btn sm fin-reimb-clear" data-action="clear-reimb-search" aria-label="清空报销搜索" ${view.reimbQuery ? '' : 'hidden'}>${icon('close', 12)}</button>
      </div>
      <span class="fin-reimb-sortwrap" title="报销单排序方式">${icon('barChart', 14)}<select class="select" data-reimb-sort aria-label="报销单排序">${REIMB_SORT_KEYS.map((key) => optionHTML(key, REIMB_SORTS[key], view.reimbSort === key)).join('')}</select></span>
      <span class="fin-reimb-result" id="fin-reimb-result">${reimbResultLineHTML(model)}</span>
    </div>
    <div class="fin-reimb-grid" id="fin-reimb-list">${reimbCardsHTML(model)}</div>`;
}

/* --------------------------------------------------------------------------
   Tab 4 · 额外项目
   -------------------------------------------------------------------------- */

function projectCardHTML(model, project) {
  const status = project.status || '规划中';
  const tone = statusTone(status);
  const owner = model.members.get(project.ownerId);
  const ownerName = owner?.name || '未指定负责人';
  const name = project.name || '未命名项目';
  const description = String(project.description || '').trim();
  const progress = clamp(round(num(project.progress)), 0, 100);
  const budget = num(project.budget);
  const spent = num(project.spent);
  const rate = budget > 0 ? round((spent / budget) * 100) : (spent > 0 ? 100 : 0);
  const overAmount = Math.max(0, spent - budget);
  const barTone = toneForRate(rate);
  const isOver = overAmount > 0 || (budget <= 0 && spent > 0);
  const ringTone = status === '已完成' ? 'success'
    : status === '待验收' ? 'warning'
      : status === '规划中' ? 'violet'
        : status === '已暂停' ? 'muted' : 'accent';
  const due = dueLabel(project.dueDate, status === '已完成');
  const dueClass = due.tone === 'danger' ? ' danger' : due.tone === 'warning' ? ' warning' : '';
  const dueHTML = project.dueDate
    ? `<span class="fin-proj-due${dueClass}" title="截止日期 ${escapeHTML(project.dueDate)}">${icon('calendar', 12)}<span>截止 ${escapeHTML(fmtDate(project.dueDate))}</span>${due.tone !== 'neutral' ? `<em>${escapeHTML(due.text)}</em>` : ''}</span>`
    : `<span class="fin-proj-due dim">${icon('calendar', 12)}<span>未设截止</span></span>`;

  let budgetFoot;
  if (overAmount > 0) {
    budgetFoot = `<span class="over">${icon('alert', 12)}超出 ${money(overAmount)}</span>`;
  } else if (barTone === 'danger') {
    budgetFoot = `<span class="over">${icon('alert', 12)}预算已用满</span>`;
  } else if (budget > 0) {
    budgetFoot = `<span class="remain">剩余 ${money(Math.max(0, budget - spent))}</span>`;
  } else {
    budgetFoot = '<span class="remain">未设预算</span>';
  }

  return `<article class="fin-proj card interactive" data-project-id="${escapeHTML(project.id)}">
    <div class="fin-proj-top">
      <span class="badge ${tone}">${escapeHTML(status)}</span>
      <div class="fin-proj-tools">
        <button type="button" class="icon-btn sm" data-action="edit-project" data-id="${escapeHTML(project.id)}" title="编辑项目" aria-label="编辑项目 ${escapeHTML(name)}">${icon('edit', 14)}</button>
        <button type="button" class="icon-btn sm fin-danger" data-action="delete-project" data-id="${escapeHTML(project.id)}" title="删除项目" aria-label="删除项目 ${escapeHTML(name)}">${icon('trash', 14)}</button>
      </div>
    </div>
    <div class="fin-proj-main">
      <div class="fin-proj-text">
        <h3 class="fin-proj-name" title="${escapeHTML(name)}">${escapeHTML(name)}</h3>
        <p class="fin-proj-desc${description ? '' : ' is-empty'}" title="${escapeHTML(description)}">${description ? escapeHTML(description) : '暂无项目说明'}</p>
      </div>
      ${ringHTML(progress, { size: 72, stroke: 6, tone: ringTone, label: '进度', ariaLabel: `${name} 项目进度 ${progress}%` })}
    </div>
    <div class="fin-proj-ownerline">
      <span class="fin-proj-owner">${avatarHTML(owner?.name || '未指定', { size: 'sm' })}<span class="fin-proj-owner-name">${escapeHTML(ownerName)}</span></span>
      ${dueHTML}
    </div>
    <div class="fin-proj-budget">
      <div class="fin-proj-budget-head">
        <span class="fin-proj-budget-title">${icon('wallet', 13)}独立预算</span>
        <span class="fin-proj-rate tone-${barTone}">使用率 ${rate}%</span>
      </div>
      <div class="fin-proj-budgetbar tone-${barTone}" role="img" aria-label="${escapeHTML(name)} 预算使用率 ${rate}%"><i style="width:${clamp(rate, 0, 100).toFixed(1)}%"></i></div>
      <div class="fin-proj-budget-foot">
        <span>预算 <b>${money(budget)}</b></span>
        <span>已花 <b>${money(spent)}</b></span>
        ${budgetFoot}
      </div>
    </div>
  </article>`;
}

function projectsPanelHTML(model) {
  const items = model.projectItems;
  const summary = model.projects;
  const count = num(summary.count, items.length);
  const avgProgress = num(summary.avgProgress);
  const totalBudget = num(summary.totalBudget);
  const totalSpent = num(summary.totalSpent);
  const overallRate = totalBudget > 0 ? round((totalSpent / totalBudget) * 100) : (totalSpent > 0 ? 100 : 0);
  const activeCount = items.filter((item) => item.status === '进行中').length;
  const doneCount = items.filter((item) => item.status === '已完成').length;

  const kpis = [
    { tone: 'violet', icon: 'rocket', label: '项目数', value: String(count), unit: '个', sub: `${activeCount} 个进行中 · ${doneCount} 个已完成` },
    { tone: 'accent', icon: 'activity', label: '平均进度', value: String(avgProgress), unit: '%', sub: count ? `按 ${count} 个项目等权平均` : '暂无项目' },
    { tone: 'cyan', icon: 'wallet', label: '独立预算合计', value: money(totalBudget), unit: '', sub: '独立核算，不占用主预算' },
    { tone: toneForRate(overallRate), icon: 'receipt', label: '已花费', value: money(totalSpent), unit: '', sub: `整体使用率 ${overallRate}%` },
  ];

  return `<div class="fin-panel-head">
      <div class="fin-panel-heading">
        <h2 class="fin-panel-title">${icon('rocket', 17)}额外项目<span class="fin-panel-count">${count}</span></h2>
        <p class="fin-panel-sub">飞镖预研、雷达标定等独立探索项目 · 独立核算，不占用队伍主预算额度</p>
      </div>
      <button type="button" class="btn primary sm" data-action="new-project">${icon('plus', 14)}新增项目</button>
    </div>
    <div class="fin-proj-kpis">
      ${kpis.map((kpi) => `<div class="fin-proj-kpi tone-${kpi.tone}">
        <span class="fin-proj-kpi-icon">${icon(kpi.icon, 16)}</span>
        <div class="fin-proj-kpi-main">
          <div class="fin-proj-kpi-label">${escapeHTML(kpi.label)}</div>
          <div class="fin-proj-kpi-value">${escapeHTML(kpi.value)}${kpi.unit ? `<small>${escapeHTML(kpi.unit)}</small>` : ''}</div>
          <div class="fin-proj-kpi-sub">${escapeHTML(kpi.sub)}</div>
        </div>
      </div>`).join('')}
    </div>
    <div class="fin-proj-grid">
      ${items.length
        ? items.map((project) => projectCardHTML(model, project)).join('')
        : emptyHTML({
          iconName: 'rocket',
          title: '还没有额外项目',
          text: '飞镖预研、雷达标定、专项工具……为独立核算的探索项目建立一张卡片，单独跟踪进度与预算。',
          action: `<button type="button" class="btn primary sm" data-action="new-project">${icon('plus', 14)}新增项目</button>`,
        })}
    </div>`;
}

/* --------------------------------------------------------------------------
   Page shell
   -------------------------------------------------------------------------- */

function pageHTML(ctx) {
  const model = getModel(ctx);
  normalizeView(model);

  let panelHTML = '';
  if (view.tab === 'transactions') panelHTML = transactionsPanelHTML(model);
  else if (view.tab === 'reimbursements') panelHTML = reimbursementsPanelHTML(model);
  else if (view.tab === 'projects') panelHTML = projectsPanelHTML(model);
  else panelHTML = budgetPanelHTML(model);

  const tabs = pivotHTML([
    { value: 'budget', label: '预算检测', count: model.categories.length },
    { value: 'transactions', label: '收支流水', count: model.transactions.length },
    { value: 'reimbursements', label: '报销进度', count: model.reimbursements.length },
    { value: 'projects', label: '额外项目', count: model.projectItems.length },
  ], view.tab, { ariaLabel: '财务分区切换' });

  return `<div class="fin-page">
    ${pageHead({
      eyebrow: 'FINANCE',
      title: '财务预算',
      subtitle: '实时检测预算健康，串联收支流水、报销打款与额外项目独立核算，让每一分钱都有迹可循。',
      actions: `<button type="button" class="btn subtle" data-import-target="">${icon('upload', 15)}<span>导入表格</span></button><button type="button" class="btn subtle" data-action="new-budget">${icon('folder', 15)}<span>新增预算分类</span></button><button type="button" class="btn primary" data-action="new-transaction">${icon('plus', 15)}<span>记一笔</span></button>`,
    })}
    <div class="fin-overview">
      ${heroHTML(model)}
      ${kpisHTML(model)}
    </div>
    <div class="fin-tabbar">
      ${tabs}
      <span class="fin-live" aria-hidden="true"><i class="fin-live-dot"></i>实时联动</span>
    </div>
    <section class="fin-panel card" role="tabpanel" aria-label="${escapeHTML(TAB_LABELS[view.tab] || '财务')}" data-panel="${escapeHTML(view.tab)}">
      ${panelHTML}
    </section>
    <p class="fin-footnote">${icon('info', 13)}<span><b>口径说明</b>：已用 = 已发生支出（含已打款报销联动流水）+ 在途报销（待审核 / 审核中 / 已批准）；已驳回与收入流水不计入。达到 85% 预警、100% 超支；额外项目独立核算，不占队伍主预算。</span></p>
  </div>`;
}

/* --------------------------------------------------------------------------
   Interaction
   -------------------------------------------------------------------------- */

async function runDelete(task, successMessage) {
  try {
    await task();
    toast(successMessage, 'success');
  } catch (error) {
    toast(error?.message || '删除失败，请稍后重试', 'error');
  }
}

async function deleteBudget(id) {
  const rec = findRecord('budgets', id);
  if (!rec) { toast('预算分类不存在，可能已被删除', 'warning'); return; }
  const transactions = safeArray(state.data.transactions);
  const reimbursements = safeArray(state.data.reimbursements);
  const txCount = transactions.filter((txn) => txn.budgetId === id).length;
  const reimbCount = reimbursements.filter((item) => item.budgetId === id).length;
  const extra = txCount || reimbCount
    ? `关联的 ${txCount} 笔流水与 ${reimbCount} 张报销单将保留，并显示为“未分类”，不会被级联删除。`
    : '删除后该分类将从预算检测与筛选器中移除。';
  const ok = await confirmDialog({
    title: '删除预算分类？',
    iconName: 'trash',
    message: `确定删除「${rec.name || '未命名分类'}」？${extra}`,
    confirmText: '删除分类',
    cancelText: '取消',
  });
  if (!ok) return;
  await runDelete(() => deleteRecord('budgets', id), `预算分类「${rec.name || '未命名分类'}」已删除`);
}

async function deleteTransaction(id) {
  const rec = findRecord('transactions', id);
  if (!rec) { toast('流水不存在，可能已被删除', 'warning'); return; }
  if (linkedReimbOf(rec)) {
    toast('该流水由报销单自动生成，请前往「报销进度」处理对应报销单', 'info');
    return;
  }
  const isIncome = rec.type === '收入';
  const ok = await confirmDialog({
    title: '删除这笔流水？',
    iconName: 'trash',
    message: `将删除「${rec.title || '未命名流水'}」（${isIncome ? '收入' : '支出'} ${money(num(rec.amount))}）。${isIncome ? '已到账收入' : '预算执行与分类使用率'}会同步更新，且无法恢复。`,
    confirmText: '删除流水',
    cancelText: '取消',
  });
  if (!ok) return;
  await runDelete(() => deleteRecord('transactions', id), '流水已删除，预算统计已同步更新');
}

async function deleteReimbursement(id) {
  const rec = findRecord('reimbursements', id);
  if (!rec) { toast('报销单不存在，可能已被删除', 'warning'); return; }
  const paid = rec.status === '已打款';
  const message = paid
    ? `「${rec.title || '未命名报销'}」已打款。删除后将同时移除自动生成的支出流水 ${money(num(rec.amount))}，预算统计会同步回退；操作无法恢复。`
    : `将删除「${rec.title || '未命名报销'}」（${rec.status || '待审核'}，${money(num(rec.amount))}）。删除后无法恢复；若存在联动流水也会一并清理。`;
  const ok = await confirmDialog({
    title: '删除报销单？',
    iconName: 'trash',
    message,
    confirmText: '删除报销单',
    cancelText: '取消',
  });
  if (!ok) return;
  await runDelete(() => deleteRecord('reimbursements', id), paid ? '报销单已删除，联动流水与预算统计已同步回退' : '报销单已删除');
}

async function deleteProject(id) {
  const rec = findRecord('projects', id);
  if (!rec) { toast('项目不存在，可能已被删除', 'warning'); return; }
  const ok = await confirmDialog({
    title: '删除额外项目？',
    iconName: 'trash',
    message: `将删除项目「${rec.name || '未命名项目'}」及其独立核算记录（预算 ${money(num(rec.budget))} / 已花 ${money(num(rec.spent))}）。不影响队伍主预算，但无法恢复。`,
    confirmText: '删除项目',
    cancelText: '取消',
  });
  if (!ok) return;
  await runDelete(() => deleteRecord('projects', id), `项目「${rec.name || '未命名项目'}」已删除`);
}

function paymentPreviewHTML(model, rec) {
  const amount = num(rec.amount);
  const category = model.catLookup.get(rec.budgetId);
  const categoryName = category ? category.name : '未分类';
  const categoryColor = category ? category.color : 'var(--text-3)';
  const budget = model.budget;
  const total = num(budget.total);
  const spent = num(budget.spent);
  const pending = num(budget.pending);
  const linkedId = `reimb-${rec.id}`;
  const linkedExists = model.transactions.some((txn) => txn.id === linkedId);
  const reimbursement = model.reimbursements.find((item) => item.id === rec.id);
  const wasPending = reimbursement
    ? (typeof reimbursement.pending === 'boolean'
      ? reimbursement.pending
      : REIMB_PENDING.has(reimbursement.status))
    : REIMB_PENDING.has(rec.status);
  const estSpent = spent + (linkedExists ? 0 : amount);
  const estPending = Math.max(0, pending - (wasPending ? amount : 0));
  const estUsed = estSpent + estPending;
  const estRate = total > 0 ? round((estUsed / total) * 100) : (estUsed > 0 ? 100 : 0);
  const overAmount = Math.max(0, estUsed - total);
  const over = estUsed > total || (total <= 0 && estUsed > 0);
  const warn = !over && estRate >= 85;
  const rateTone = over ? 'danger' : warn ? 'warning' : 'success';
  let alert = '';
  if (over) {
    alert = `<div class="fin-pay-alert danger">${icon('alert', 15)}<div><b>预计执行率 ${estRate}%，将超出预算${overAmount > 0 ? ` ${money(overAmount)}` : ''}</b><span>仍可确认打款，系统会照常生成联动流水，但预算检测将标记为超支。</span></div></div>`;
  } else if (warn) {
    alert = `<div class="fin-pay-alert warning">${icon('alert', 15)}<div><b>预计执行率 ${estRate}%，进入预警区间（≥85%）</b><span>打款后预算仍可继续使用，建议关注后续支出。</span></div></div>`;
  } else {
    alert = `<div class="fin-pay-alert success">${icon('checkCircle', 15)}<div><b>预计执行率 ${estRate}%，预算健康</b><span>打款后将自动生成支出流水并计入对应预算分类。</span></div></div>`;
  }
  return `<div class="fin-pay-preview">
    <div class="fin-pay-lead">
      <div>
        <div class="fin-pay-title">${escapeHTML(rec.title || '未命名报销')}</div>
        <div class="fin-pay-sub">${icon('calendar', 12)}打款日期记为今天 · ${escapeHTML(fmtDate(todayISO(), { year: true }))}</div>
      </div>
      <div class="fin-pay-amount">${money(amount)}</div>
    </div>
    <dl class="fin-pay-rows">
      <div class="fin-pay-row">
        <dt>联动流水编号</dt>
        <dd><code class="mono">${escapeHTML(linkedId)}</code>${linkedExists ? '<span class="tag">更新已有流水</span>' : '<span class="tag accent">自动生成</span>'}</dd>
      </div>
      <div class="fin-pay-row">
        <dt>入账金额</dt>
        <dd><b>${money(amount)}</b><span class="dim">支出</span></dd>
      </div>
      <div class="fin-pay-row">
        <dt>计入预算分类</dt>
        <dd><span class="fin-cat-tag"><i style="--cat:${escapeHTML(categoryColor)}"></i>${escapeHTML(categoryName)}</span></dd>
      </div>
      <div class="fin-pay-row">
        <dt>预计执行率</dt>
        <dd><b class="tone-${rateTone}">${estRate}%</b>${total > 0 ? `<span class="dim">已用 ${money(estUsed)} / 总额 ${money(total)}</span>` : '<span class="dim">尚未设置预算总额</span>'}</dd>
      </div>
    </dl>
    <div class="fin-pay-meter">${progressHTML(clamp(estRate, 0, 100), { tone: rateTone, size: 'thick', label: `预计执行率 ${estRate}%` })}</div>
    ${alert}
  </div>`;
}

function confirmPaymentPreview(model, rec) {
  return new Promise((resolve) => {
    let settled = false;
    let modal = null;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      resolve(value);
      try { modal?.close?.(); } catch (_) { /* 已关闭 */ }
    };
    modal = openModal({
      title: '确认打款预览',
      subtitle: '报销状态将推进为「已打款」，并自动生成联动流水',
      iconName: 'wallet',
      className: 'fin-pay-modal',
      body: paymentPreviewHTML(model, rec),
      footer: `<button type="button" class="btn subtle" data-cancel>再想想</button><button type="button" class="btn primary" data-confirm autofocus>${icon('check', 14)}确认打款</button>`,
      closeOnBackdrop: true,
      onClose: () => {
        if (!settled) {
          settled = true;
          resolve(false);
        }
      },
    });
    modal.querySelector('[data-cancel]')?.addEventListener('click', () => finish(false));
    modal.querySelector('[data-confirm]')?.addEventListener('click', () => finish(true));
  });
}

async function advanceReimbursement(id, button, ctx) {
  const rec = findRecord('reimbursements', id);
  if (!rec) { toast('报销单不存在，可能已被删除', 'warning'); return; }
  const step = NEXT_STEP[rec.status];
  if (!step) return;

  if (step.status === '已打款') {
    const ok = await confirmPaymentPreview(getModel(ctx), rec);
    if (!ok) return;
  }

  if (button) {
    button.disabled = true;
    button.classList.add('is-loading');
  }
  try {
    await saveRecord('reimbursements', id, { ...rec, status: step.status });
    if (step.status === '已打款') {
      toast(`已确认打款，「${rec.title || '未命名报销'}」的支出流水已自动生成并计入预算`, 'success');
    } else {
      toast(`「${rec.title || '未命名报销'}」已更新为「${step.status}」`, 'success');
    }
  } catch (error) {
    toast(error?.message || '状态更新失败，请稍后重试', 'error');
    if (button) {
      button.disabled = false;
      button.classList.remove('is-loading');
    }
  }
}

function syncTabURL(tab) {
  const hash = tab === 'budget' ? '#/finance' : `#/finance?tab=${encodeURIComponent(tab)}`;
  try {
    window.history.replaceState(null, '', hash);
  } catch (_) {
    // History API may be unavailable in some embedded views; tab state still works.
  }
}

/* --------------------------------------------------------------------------
   Page render contract: export async function render(root, ctx)
   -------------------------------------------------------------------------- */

export async function render(root, ctx) {
  const queryTab = ctx.route?.query?.tab;
  view.tab = TAB_KEYS.includes(queryTab) ? queryTab : 'budget';
  view.focusReimb = '';
  let unbindCharts = () => {};

  function handleVizSelect(scope, key) {
    if (!key) return;
    const model = getModel(ctx);
    if (scope === 'budget-cats') {
      if (key !== '__none__' && !model.catLookup.has(key)) return;
      view.txBudget = key;
      view.txType = 'all';
      view.txQuery = '';
      view.txMonth = 'all';
      view.tab = 'transactions';
      view.focusReimb = '';
      syncTabURL('transactions');
      paint();
    } else if (scope === 'budget-bars') {
      if (key !== '__none__' && !model.catLookup.has(key)) return;
      view.budgetFocus = view.budgetFocus === key ? '' : key;
      paint();
    }
  }

  function bindCharts() {
    unbindCharts();
    const cleanups = [];
    root.querySelectorAll('[data-viz-scope]').forEach((scope) => {
      const scopeName = scope.dataset.vizScope || '';
      const cleanup = bindChartInteractions(scope, {
        onSelect: (key) => handleVizSelect(scopeName, key),
      });
      if (typeof cleanup === 'function') cleanups.push(cleanup);
    });
    unbindCharts = () => {
      for (const cleanup of cleanups.splice(0)) {
        try { cleanup(); } catch (_) { /* 忽略清理异常 */ }
      }
    };
  }

  const paint = () => {
    root.innerHTML = pageHTML(ctx);
    bindCharts();
    if (view.focusReimb) {
      const wanted = view.focusReimb;
      view.focusReimb = '';
      const target = [...root.querySelectorAll('[data-reimb-id]')].find((el) => el.dataset.reimbId === wanted);
      if (target) target.scrollIntoView({ block: 'center', behavior: 'smooth' });
    }
  };

  const updateTxResults = () => {
    const host = root.querySelector('#fin-tx-results');
    if (!host) return;
    host.innerHTML = transactionResultsHTML(getModel(ctx));
  };

  const setTxType = (value) => {
    if (!['all', '支出', '收入'].includes(value) || view.txType === value) return;
    view.txType = value;
    root.querySelectorAll('[data-tx-type]').forEach((button) => {
      const active = button.dataset.txType === value;
      button.classList.toggle('active', active);
      button.setAttribute('aria-pressed', String(active));
    });
    updateTxResults();
  };

  const updateReimbResults = () => {
    const model = getModel(ctx);
    const host = root.querySelector('#fin-reimb-list');
    if (host) host.innerHTML = reimbCardsHTML(model);
    const result = root.querySelector('#fin-reimb-result');
    if (result) result.innerHTML = reimbResultLineHTML(model);
    const clearBtn = root.querySelector('.fin-reimb-toolbar [data-action="clear-reimb-search"]');
    if (clearBtn) clearBtn.hidden = !view.reimbQuery.trim();
    const searchWrap = root.querySelector('.fin-reimb-search');
    if (searchWrap) searchWrap.classList.toggle('has-value', Boolean(view.reimbQuery.trim()));
  };

  const setReimbFilter = (value) => {
    if (value !== 'all' && !REIMB_STATUSES.includes(value)) return;
    view.reimbFilter = value;
    root.querySelectorAll('.fin-reimb-chips [data-reimb-filter]').forEach((chip) => {
      const active = chip.dataset.reimbFilter === value;
      chip.classList.toggle('active', active);
      chip.setAttribute('aria-pressed', String(active));
    });
    const stageHost = root.querySelector('#fin-reimb-stage');
    if (stageHost) stageHost.innerHTML = reimbStageHTML(getModel(ctx));
    updateReimbResults();
  };

  const switchTab = (tab) => {
    if (!TAB_KEYS.includes(tab) || view.tab === tab) return;
    view.tab = tab;
    view.focusReimb = '';
    syncTabURL(tab);
    paint();
  };

  const openEdit = (collection, id) => {
    const rec = findRecord(collection, id);
    if (!rec) {
      toast('记录不存在，可能已被删除，请刷新后重试', 'warning');
      return;
    }
    if (collection === 'transactions' && linkedReimbOf(rec)) {
      toast('该流水由报销单自动生成，请前往「报销进度」编辑对应报销单', 'info');
      return;
    }
    openRecordForm(collection, { id });
  };

  const handleAction = async (action, id, button) => {
    switch (action) {
      case 'new-budget':
        openRecordForm('budgets');
        break;
      case 'new-transaction':
        openRecordForm('transactions');
        break;
      case 'new-reimb':
        openRecordForm('reimbursements');
        break;
      case 'new-project':
        openRecordForm('projects');
        break;
      case 'edit-budget':
        openEdit('budgets', id);
        break;
      case 'edit-txn':
        openEdit('transactions', id);
        break;
      case 'edit-reimb':
        openEdit('reimbursements', id);
        break;
      case 'edit-project':
        openEdit('projects', id);
        break;
      case 'delete-budget':
        await deleteBudget(id);
        break;
      case 'delete-txn':
        await deleteTransaction(id);
        break;
      case 'delete-reimb':
        await deleteReimbursement(id);
        break;
      case 'delete-project':
        await deleteProject(id);
        break;
      case 'advance-reimb':
        await advanceReimbursement(id, button, ctx);
        break;
      case 'view-budget-tx': {
        view.txBudget = id === '__none__' ? '__none__' : (id || 'all');
        view.txType = 'all';
        view.txQuery = '';
        view.txMonth = 'all';
        view.tab = 'transactions';
        view.focusReimb = '';
        syncTabURL('transactions');
        paint();
        break;
      }
      case 'clear-reimb-search': {
        view.reimbQuery = '';
        const input = root.querySelector('#fin-reimb-search');
        if (input) input.value = '';
        updateReimbResults();
        break;
      }
      case 'reset-tx-filter':
        view.txQuery = '';
        view.txType = 'all';
        view.txBudget = 'all';
        view.txMonth = 'all';
        paint();
        break;
      case 'view-reimb': {
        const rec = findRecord('reimbursements', id);
        if (!rec) { toast('找不到对应的报销单，可能已被删除', 'warning'); break; }
        view.tab = 'reimbursements';
        view.reimbFilter = 'all';
        view.reimbQuery = '';
        view.focusReimb = id;
        syncTabURL('reimbursements');
        paint();
        break;
      }
      case 'view-reimb-txn': {
        const rec = findRecord('reimbursements', id);
        if (!rec) { toast('找不到对应的报销单，可能已被删除', 'warning'); break; }
        view.txQuery = rec.title || '';
        view.txType = 'all';
        view.txBudget = 'all';
        view.txMonth = 'all';
        view.tab = 'transactions';
        view.focusReimb = '';
        syncTabURL('transactions');
        paint();
        break;
      }
      default:
        break;
    }
  };

  const onClick = (event) => {
    if (!(event.target instanceof Element)) return;
    const chartModeButton = event.target.closest('[data-chart-mode]');
    if (chartModeButton && root.contains(chartModeButton)) {
      const mode = chartModeButton.dataset.mode === 'pie' ? 'pie' : 'donut';
      if (view.budgetChartMode !== mode) {
        view.budgetChartMode = mode;
        paint();
      }
      return;
    }
    const tabButton = event.target.closest('[data-tab]');
    if (tabButton && root.contains(tabButton)) {
      switchTab(tabButton.dataset.tab);
      return;
    }
    const typeButton = event.target.closest('[data-tx-type]');
    if (typeButton && root.contains(typeButton)) {
      setTxType(typeButton.dataset.txType);
      return;
    }
    const reimbFilterButton = event.target.closest('[data-reimb-filter]');
    if (reimbFilterButton && root.contains(reimbFilterButton)) {
      setReimbFilter(reimbFilterButton.dataset.reimbFilter);
      return;
    }
    const stageButton = event.target.closest('[data-stage]');
    if (stageButton && root.contains(stageButton)) {
      const value = stageButton.dataset.stage;
      if (!REIMB_STATUSES.includes(value)) return;
      setReimbFilter(view.reimbFilter === value ? 'all' : value);
      return;
    }
    const actionButton = event.target.closest('[data-action]');
    if (!actionButton || !root.contains(actionButton)) return;
    const { action, id } = actionButton.dataset;
    if (!action) return;
    Promise.resolve(handleAction(action, id || '', actionButton)).catch((error) => {
      toast(error?.message || '操作失败，请稍后重试', 'error');
    });
  };

  const onChange = (event) => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    if (target.matches('[data-tx-budget]')) {
      view.txBudget = target.value || 'all';
      updateTxResults();
    } else if (target.matches('[data-tx-month]')) {
      view.txMonth = target.value || 'all';
      updateTxResults();
    } else if (target.matches('[data-reimb-sort]')) {
      view.reimbSort = REIMB_SORT_KEYS.includes(target.value) ? target.value : 'default';
      updateReimbResults();
    }
  };

  const onInput = (event) => {
    const target = event.target;
    if (target instanceof HTMLInputElement && target.id === 'fin-tx-search') {
      view.txQuery = target.value;
      updateTxResults();
    } else if (target instanceof HTMLInputElement && target.id === 'fin-reimb-search') {
      view.reimbQuery = target.value.slice(0, 80);
      updateReimbResults();
    }
  };

  const onKeydown = (event) => {
    const target = event.target;
    if (event.key === 'Escape' && target instanceof HTMLInputElement && target.value) {
      if (target.id === 'fin-tx-search') {
        event.preventDefault();
        target.value = '';
        view.txQuery = '';
        updateTxResults();
      } else if (target.id === 'fin-reimb-search') {
        event.preventDefault();
        target.value = '';
        view.reimbQuery = '';
        updateReimbResults();
      }
    }
  };

  paint();
  root.addEventListener('click', onClick);
  root.addEventListener('change', onChange);
  root.addEventListener('input', onInput);
  root.addEventListener('keydown', onKeydown);

  return () => {
    unbindCharts();
    root.removeEventListener('click', onClick);
    root.removeEventListener('change', onChange);
    root.removeEventListener('input', onInput);
    root.removeEventListener('keydown', onKeydown);
  };
}
