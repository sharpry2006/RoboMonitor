/* 采购与报价中心 · 全车队标准件 / 加工件统一比价、整批询价与在线 CNC 报价 */
import { icon } from '../icons.js';
import { buildFleetQuoteText, buildProcurementCSV, fleetProcurement } from '../insights.js';
import { createReimbursementFromParts } from '../store.js';
import {
  badgeHTML, copyText, emptyHTML, openModal, pageHead, progressHTML, sectionHead, toast,
} from '../ui.js';
import {
  byOrderThenId, clamp, escapeHTML, fmtMoney, fmtNumber, num, safeUrl, todayISO,
} from '../utils.js';
import {
  CNC_QUOTE_SITES, SERVICE_STATUS_META, VEHICLE_SERVICE_STATUSES, partsSummary, quoteText, vehicleVisual,
} from '../vehicle-model.js';

/* 筛选 / 展开等 UI 状态在模块级保存，rm:data 触发整页重渲染后仍保留 */
const procUI = {
  vehicle: 'all',
  kind: 'all',
  supplier: 'all',
  search: '',
  favOnly: false,
  expanded: new Set(),
  collapsed: new Set(),
  pendingFocus: null,
};

const KINDS = ['all', 'standard', 'machined'];
const KIND_LABELS = { all: '全部', standard: '标准件', machined: '加工件' };
const KIND_ICONS = { all: 'list', standard: 'link', machined: 'wrench' };
const SUPPLIER_STATUS_TONES = {
  核心合作: 'success',
  合作中: 'accent',
  观察中: 'warning',
  暂停合作: 'danger',
};

let lastQuerySig = null;

/* --------------------------------------------------------------------------
   Small helpers
   -------------------------------------------------------------------------- */

function asArray(value) {
  return Array.isArray(value) ? value : [];
}

function round2(value) {
  return Math.round((num(value) + Number.EPSILON) * 100) / 100;
}

/* fmtMoney 默认忽略负号，这里统一按数值正负输出，避免结余/节省显示成正数 */
function money(value, opts = {}) {
  const n = num(value);
  if (n < 0) return `-${fmtMoney(Math.abs(n), opts)}`;
  return fmtMoney(n, opts);
}

function money2(value) {
  return money(value, { decimals: true });
}

function kindOf(item) {
  return item && item.kind === 'machined' ? 'machined' : 'standard';
}

function partLinked(item) {
  if (!item || typeof item !== 'object') return false;
  return item.purchased === true
    || String(item.reimbId ?? '').trim() !== ''
    || String(item.txnId ?? '').trim() !== '';
}

function partStatusBadgeHTML(item) {
  if (!item || typeof item !== 'object') return '';
  const txnId = String(item.txnId ?? '').trim();
  const reimbId = String(item.reimbId ?? '').trim();
  if (txnId) {
    return `<span class="proc-part-flag is-txn" title="已关联采购流水 ${escapeHTML(txnId)}">${icon('checkCircle', 10)}已入账</span>`;
  }
  if (reimbId) {
    return `<span class="proc-part-flag is-reimb" title="已关联报销单 ${escapeHTML(reimbId)}">${icon('receipt', 10)}已发起报销</span>`;
  }
  if (item.purchased === true) {
    return `<span class="proc-part-flag is-bought" title="已标记采购">${icon('check', 10)}已采购</span>`;
  }
  return '';
}

function guessBudgetId(budgets, parts, kind = '') {
  const list = Array.isArray(budgets) ? budgets : [];
  if (!list.length) return '';
  const haystack = (Array.isArray(parts) ? parts : [])
    .map((part) => `${part?.name || ''} ${part?.spec || ''} ${part?.note || ''}`)
    .join(' ');
  const find = (pattern) => list.find((budget) => pattern.test(String(budget?.name || '')));
  if (/电机|电调|主控|电控|线束|电源|电池|舵机|驱动|编码器|传感器/.test(haystack)) {
    const hit = find(/电控|电子|电气/);
    if (hit) return String(hit.id ?? '');
  }
  if (/相机|视觉|算力|算法/.test(haystack)) {
    const hit = find(/算法|算力|视觉/);
    if (hit) return String(hit.id ?? '');
  }
  if (/3D\s*打印|打印|PLA|PETG|ABS|耗材|线材|喷嘴/.test(haystack)) {
    const hit = find(/打印|耗材/);
    if (hit) return String(hit.id ?? '');
  }
  if (kind === 'machined' || /CNC|钣金|加工|阳极|6061|7075|激光|线切割/.test(haystack)) {
    const hit = find(/机械|加工|钣金/);
    if (hit) return String(hit.id ?? '');
  }
  if (/轴承|螺丝|紧固|工具|垫片/.test(haystack)) {
    const hit = find(/硬件|耗材|工具/);
    if (hit) return String(hit.id ?? '');
  }
  const fallback = find(/机械|加工/) || list[0];
  return String(fallback?.id ?? '');
}

function hasActiveFilter() {
  return procUI.vehicle !== 'all'
    || procUI.kind !== 'all'
    || procUI.supplier !== 'all'
    || procUI.favOnly === true
    || String(procUI.search || '').trim() !== '';
}

function countText(shown, total) {
  return `显示 ${fmtNumber(shown)} / ${fmtNumber(total)} 项`;
}

/* --------------------------------------------------------------------------
   Query state <-> URL hash (initial values only, keeps UI state across rm:data)
   -------------------------------------------------------------------------- */

function applyRouteQuery(query, fleet) {
  const source = query && typeof query === 'object' ? query : {};
  const qVehicle = String(source.vehicle ?? '').trim();
  const qKind = String(source.kind ?? '').trim();
  const qSupplier = String(source.supplier ?? '').trim();
  const sig = JSON.stringify([qVehicle, qKind, qSupplier]);
  if (sig === lastQuerySig) return;
  lastQuerySig = sig;

  const vehicleIds = new Set(fleet.vehicles.map((item) => String(item.id)));
  procUI.vehicle = qVehicle && vehicleIds.has(qVehicle) ? qVehicle : 'all';
  const kindMap = {
    standard: 'standard', 标准件: 'standard',
    machined: 'machined', 加工件: 'machined',
    all: 'all',
  };
  procUI.kind = kindMap[qKind] || 'all';
  const groupKeys = new Set(fleet.groups.map((group) => String(group.key)));
  procUI.supplier = qSupplier && groupKeys.has(qSupplier) ? qSupplier : 'all';
  procUI.search = '';
  procUI.favOnly = false;
}

function sanitize(fleet) {
  const vehicleIds = new Set(fleet.vehicles.map((item) => String(item.id)));
  if (procUI.vehicle !== 'all' && !vehicleIds.has(String(procUI.vehicle))) procUI.vehicle = 'all';
  if (!KINDS.includes(procUI.kind)) procUI.kind = 'all';
  const groupKeys = new Set(fleet.groups.map((group) => String(group.key)));
  if (procUI.supplier !== 'all' && !groupKeys.has(String(procUI.supplier))) procUI.supplier = 'all';
  procUI.search = String(procUI.search ?? '').slice(0, 80);
  procUI.favOnly = procUI.favOnly === true;
  if (!(procUI.expanded instanceof Set)) procUI.expanded = new Set();
  if (!(procUI.collapsed instanceof Set)) procUI.collapsed = new Set();
}

/* --------------------------------------------------------------------------
   Data model: 筛选作用于零件条目，并按分组 / 按车辆重新汇总
   -------------------------------------------------------------------------- */

function buildView(fleet) {
  const terms = String(procUI.search || '').trim().toLowerCase().split(/\s+/).filter(Boolean);
  const vehicleFilter = procUI.vehicle;
  const kindFilter = procUI.kind;
  const supplierFilter = procUI.supplier;
  const favOnly = procUI.favOnly === true;

  const groups = [];
  for (const group of fleet.groups) {
    if (supplierFilter !== 'all' && String(group.key) !== supplierFilter) continue;
    if (favOnly && group.favorite !== true) continue;
    const items = [];
    let standardTotal = 0;
    let machinedTotal = 0;
    let qty = 0;
    for (const item of asArray(group.items)) {
      if (vehicleFilter !== 'all' && String(item.vehicleId) !== vehicleFilter) continue;
      const kind = kindOf(item);
      if (kindFilter !== 'all' && kind !== kindFilter) continue;
      if (terms.length) {
        const haystack = [
          item.name, item.spec, item.vehicleName, item.vehicleCode, group.name, item.note,
        ].map((value) => String(value ?? '')).join(' ').toLowerCase();
        if (!terms.every((term) => haystack.includes(term))) continue;
      }
      items.push(item);
      qty += num(item.qty);
      if (kind === 'machined') machinedTotal += num(item.subtotal);
      else standardTotal += num(item.subtotal);
    }
    if (!items.length) continue;
    const groupStandard = round2(standardTotal);
    const groupMachined = round2(machinedTotal);
    groups.push({
      ...group,
      items,
      count: items.length,
      qty,
      unlinkedCount: items.filter((item) => !partLinked(item)).length,
      standardTotal: groupStandard,
      machinedTotal: groupMachined,
      total: round2(groupStandard + groupMachined),
    });
  }
  groups.sort((a, b) => {
    if (a.favorite !== b.favorite) return a.favorite ? -1 : 1;
    if (b.total !== a.total) return b.total - a.total;
    return String(a.name || '').localeCompare(String(b.name || ''), 'zh-Hans-CN');
  });

  const activeItemFilter = kindFilter !== 'all'
    || supplierFilter !== 'all'
    || favOnly
    || terms.length > 0;

  const perVehicle = new Map();
  let shownCount = 0;
  for (const group of groups) {
    for (const item of group.items) {
      shownCount += 1;
      const vehicleKey = String(item.vehicleId ?? '');
      let stat = perVehicle.get(vehicleKey);
      if (!stat) {
        stat = {
          standardCount: 0, standardTotal: 0,
          machinedCount: 0, machinedTotal: 0,
          count: 0, qty: 0, total: 0,
        };
        perVehicle.set(vehicleKey, stat);
      }
      stat.count += 1;
      stat.qty += num(item.qty);
      if (kindOf(item) === 'machined') {
        stat.machinedCount += 1;
        stat.machinedTotal += num(item.subtotal);
      } else {
        stat.standardCount += 1;
        stat.standardTotal += num(item.subtotal);
      }
    }
  }
  for (const stat of perVehicle.values()) {
    stat.standardTotal = round2(stat.standardTotal);
    stat.machinedTotal = round2(stat.machinedTotal);
    stat.total = round2(stat.standardTotal + stat.machinedTotal);
  }

  const totalVehicles = fleet.vehicles.length;
  const vehicleRows = fleet.vehicles
    .filter((row) => vehicleFilter === 'all' || String(row.id) === vehicleFilter)
    .map((row) => {
      const stat = perVehicle.get(String(row.id)) || {
        standardCount: 0, standardTotal: 0,
        machinedCount: 0, machinedTotal: 0,
        count: 0, qty: 0, total: 0,
      };
      return { ...row, stat };
    })
    .filter((row) => !activeItemFilter || row.stat.count > 0);

  return {
    groups,
    vehicleRows,
    shownCount,
    totalCount: fleet.itemCount,
    totalVehicles,
    activeItemFilter,
  };
}

/* --------------------------------------------------------------------------
   HTML fragments: header / KPI / toolbar
   -------------------------------------------------------------------------- */

function headHTML() {
  return pageHead({
    eyebrow: 'SUPPLY CHAIN · PROCUREMENT',
    title: '采购与报价中心',
    subtitle: '汇总全车队标准件与加工件清单，按供应商/加工商统一比价、整批询价与在线 CNC 报价；收藏的优质供应商优先展示。',
    actions: [
      `<button type="button" class="btn primary" data-proc-action="copy-fleet">${icon('copy', 15)}复制全队询价清单</button>`,
      `<button type="button" class="btn" data-proc-action="export-csv">${icon('download', 15)}导出 CSV</button>`,
      `<a class="btn ghost" href="#/manufacturers">${icon('factory', 15)}管理加工商收藏</a>`,
    ].join(''),
  });
}

function kpisHTML(fleet) {
  const savings = num(fleet.savings);
  const savingsTone = savings > 0 ? 'success' : savings < 0 ? 'danger' : 'neutral';
  const savingsValue = savings === 0 ? '未议价' : money2(savings);
  const savingsSub = savings > 0
    ? '整批议价低于明细预估'
    : savings < 0
      ? '整批议价高于明细预估'
      : (num(fleet.quotedVehicles) > 0 ? '整批报价与明细一致' : '尚未填写整批报价');
  const totalVehicles = asArray(fleet.vehicles).length;
  const totalText = money2(fleet.total);
  const standardText = money2(fleet.totalStandard);
  const machinedText = money2(fleet.totalMachined);
  const quotedText = money2(fleet.quotedTotal);
  const favoriteCount = num(fleet.favoriteCount);

  return `<section class="proc-kpis" aria-label="采购与报价关键指标">
    <div class="kpi proc-kpi is-accent">
      <span class="proc-kpi-ico" aria-hidden="true">${icon('receipt', 16)}</span>
      <div class="kpi-label">采购项</div>
      <div class="kpi-value proc-kpi-value-split" title="${escapeHTML(fmtNumber(fleet.itemCount))} 项 / ${escapeHTML(fmtNumber(fleet.qty))} 件">${escapeHTML(fmtNumber(fleet.itemCount))}<small>项</small><span class="proc-kpi-slash">/</span>${escapeHTML(fmtNumber(fleet.qty))}<small>件</small></div>
      <div class="kpi-sub">涉及 ${escapeHTML(fmtNumber(fleet.vehiclesWithParts))} 台车</div>
    </div>
    <div class="kpi proc-kpi is-cyan">
      <span class="proc-kpi-ico" aria-hidden="true">${icon('wallet', 16)}</span>
      <div class="kpi-label">明细预估合计</div>
      <div class="kpi-value" title="${escapeHTML(totalText)}">${escapeHTML(totalText)}</div>
      <div class="kpi-sub" title="标准件 ${escapeHTML(standardText)} · 加工件 ${escapeHTML(machinedText)}">标准件 ${escapeHTML(standardText)} · 加工件 ${escapeHTML(machinedText)}</div>
    </div>
    <div class="kpi proc-kpi is-violet">
      <span class="proc-kpi-ico" aria-hidden="true">${icon('handshake', 16)}</span>
      <div class="kpi-label">整批议价合计</div>
      <div class="kpi-value" title="${escapeHTML(quotedText)}">${escapeHTML(quotedText)}</div>
      <div class="kpi-sub">${escapeHTML(fmtNumber(fleet.quotedVehicles))} 台车已填写整批报价</div>
    </div>
    <div class="kpi proc-kpi is-${savingsTone}">
      <span class="proc-kpi-ico" aria-hidden="true">${icon('trendingUp', 16)}</span>
      <div class="kpi-label">较明细节省</div>
      <div class="kpi-value proc-kpi-value-${savingsTone}" title="${escapeHTML(savingsValue)}">${escapeHTML(savingsValue)}</div>
      <div class="kpi-sub">${escapeHTML(savingsSub)}</div>
    </div>
    <div class="kpi proc-kpi is-warning">
      <span class="proc-kpi-ico" aria-hidden="true">${icon('star', 16)}</span>
      <div class="kpi-label">收藏供应商</div>
      <div class="kpi-value">${escapeHTML(fmtNumber(favoriteCount))}<small>家</small></div>
      <div class="kpi-sub">清单内优先展示</div>
    </div>
    <div class="kpi proc-kpi is-success">
      <span class="proc-kpi-ico" aria-hidden="true">${icon('car', 16)}</span>
      <div class="kpi-label">覆盖车辆</div>
      <div class="kpi-value">${escapeHTML(fmtNumber(fleet.vehiclesWithParts))}<small>/ ${escapeHTML(fmtNumber(totalVehicles))} 台</small></div>
      <div class="kpi-sub">有采购清单的车辆 / 全队车辆</div>
    </div>
  </section>`;
}

function vehicleOptionsHTML(fleet) {
  return fleet.vehicles.map((row) => {
    const id = String(row.id ?? '');
    const label = `${row.name || '未命名车辆'}${row.code ? `（${row.code}）` : ''}`;
    return `<option value="${escapeHTML(id)}"${procUI.vehicle === id ? ' selected' : ''}>${escapeHTML(label)}</option>`;
  }).join('');
}

function supplierOptionsHTML(fleet) {
  const favorites = fleet.groups.filter((group) => group.favorite === true);
  const others = fleet.groups.filter((group) => group.favorite !== true);
  const toOptions = (list, mark) => list.map((group) => {
    const key = String(group.key ?? '');
    const prefix = mark ? '★ ' : '';
    const label = `${prefix}${group.name || '未指定供应商'}`;
    return `<option value="${escapeHTML(key)}"${procUI.supplier === key ? ' selected' : ''}>${escapeHTML(label)}</option>`;
  }).join('');
  let html = '';
  if (favorites.length) {
    html += `<optgroup label="★ 优质收藏供应商">${toOptions(favorites, true)}</optgroup>`;
  }
  if (others.length) {
    html += `<optgroup label="${favorites.length ? '其他供应商 / 加工商' : '供应商 / 加工商'}">${toOptions(others, false)}</optgroup>`;
  }
  return html;
}

function toolbarHTML(fleet, view) {
  const kindButtons = KINDS.map((kind) => {
    const active = procUI.kind === kind;
    return `<button type="button" class="seg-btn${active ? ' active' : ''}" data-proc-kind="${escapeHTML(kind)}" aria-pressed="${active}">${icon(KIND_ICONS[kind], 12)}${escapeHTML(KIND_LABELS[kind])}</button>`;
  }).join('');
  const favoriteCount = fleet.groups.filter((group) => group.favorite === true).length;
  const supplierTotal = fleet.groups.length;

  return `<section class="card proc-toolbar" aria-label="采购条目筛选">
    <div class="proc-toolbar-row">
      <div class="proc-filter">
        <span class="proc-filter-label">${icon('car', 13)}车辆</span>
        <select class="select proc-select proc-select-vehicle" data-proc-filter="vehicle" aria-label="按车辆筛选">
          <option value="all"${procUI.vehicle === 'all' ? ' selected' : ''}>全部车辆（${escapeHTML(fmtNumber(fleet.vehicles.length))} 台）</option>
          ${vehicleOptionsHTML(fleet)}
        </select>
      </div>
      <div class="proc-filter">
        <span class="proc-filter-label">${icon('layers', 13)}类型</span>
        <div class="segmented proc-kind-seg" role="group" aria-label="按类型筛选">${kindButtons}</div>
      </div>
      <div class="proc-filter">
        <span class="proc-filter-label">${icon('factory', 13)}供应商</span>
        <select class="select proc-select proc-select-supplier" data-proc-filter="supplier" aria-label="按供应商筛选">
          <option value="all"${procUI.supplier === 'all' ? ' selected' : ''}>全部供应商（${escapeHTML(fmtNumber(supplierTotal))} 家${favoriteCount ? ` · ★ ${escapeHTML(fmtNumber(favoriteCount))}` : ''}）</option>
          ${supplierOptionsHTML(fleet)}
        </select>
      </div>
      <div class="search-field proc-search${procUI.search ? ' has-value' : ''}">
        ${icon('search', 15)}
        <input class="input" type="search" data-proc-search value="${escapeHTML(procUI.search)}" placeholder="搜索零件名、规格、车辆、供应商或备注…" maxlength="80" autocomplete="off" spellcheck="false" aria-label="搜索采购条目">
        <button type="button" class="proc-search-clear" data-proc-action="clear-search" aria-label="清空搜索"${procUI.search ? '' : ' hidden'}>${icon('close', 12)}</button>
      </div>
      <button type="button" class="chip proc-fav-toggle${procUI.favOnly ? ' active' : ''}" data-proc-action="toggle-fav" aria-pressed="${procUI.favOnly === true}">${icon('star', 12)}仅看收藏供应商</button>
    </div>
    <div class="proc-toolbar-foot">
      <span class="proc-count" data-proc-count aria-live="polite">${escapeHTML(countText(view.shownCount, fleet.itemCount))}</span>
      <span class="proc-toolbar-hint">${icon('info', 12)}筛选作用于零件条目；供应商小计与车辆汇总同步重算</span>
      <button type="button" class="link-btn proc-reset" data-proc-action="reset-filters"${hasActiveFilter() ? '' : ' hidden'}>${icon('rotate', 13)}重置筛选</button>
    </div>
  </section>`;
}

/* --------------------------------------------------------------------------
   HTML fragments: 供应商比价卡片
   -------------------------------------------------------------------------- */

function groupItemRowHTML(item) {
  const kind = kindOf(item);
  const kindLabel = KIND_LABELS[kind];
  const vehicleId = String(item.vehicleId ?? '');
  const vehicleName = item.vehicleName || '未命名车辆';
  const vehicleLabel = `${vehicleName}${item.vehicleCode ? ` · ${item.vehicleCode}` : ''}`;
  const vehicleHref = `#/vehicles?vehicle=${encodeURIComponent(vehicleId)}`;
  const linkHref = item.link ? safeUrl(item.link, '') : '';
  const subtotal = item.subtotal !== undefined && item.subtotal !== null
    ? num(item.subtotal)
    : round2(num(item.qty) * num(item.unitPrice));
  const companyLink = linkHref
    ? `<a class="icon-btn sm proc-link-btn" href="${escapeHTML(linkHref)}" target="_blank" rel="noopener noreferrer" title="打开购买 / 报价链接" aria-label="打开 ${escapeHTML(item.name || '零件')} 链接">${icon('external', 13)}</a>`
    : '<span class="proc-muted">—</span>';
  const status = partStatusBadgeHTML(item);

  return `<tr>
    <td><a class="proc-veh-link" href="${escapeHTML(vehicleHref)}" title="前往车辆与 3D 查看该车">${escapeHTML(vehicleLabel)}</a></td>
    <td><span class="tag ${kind === 'machined' ? 'violet' : 'accent'}">${escapeHTML(kindLabel)}</span></td>
    <td>
      <div class="proc-part-main">
        <b>${escapeHTML(item.name || '未命名零件')}</b>
        ${item.spec ? `<small>规格：${escapeHTML(item.spec)}</small>` : ''}
        ${item.note ? `<small class="proc-part-note">备注：${escapeHTML(item.note)}</small>` : ''}
        ${status ? `<span class="proc-part-flags">${status}</span>` : ''}
      </div>
    </td>
    <td class="td-num">${escapeHTML(fmtNumber(item.qty))}</td>
    <td class="td-num">${escapeHTML(money2(item.unitPrice))}</td>
    <td class="td-num"><b>${escapeHTML(money2(subtotal))}</b></td>
    <td class="td-actions">${companyLink}</td>
  </tr>`;
}

/* 有筛选条件时默认展开命中的供应商明细，便于直接核对条目；支持手动收起并保留状态 */
function isGroupExpanded(key) {
  if (procUI.collapsed.has(key)) return false;
  return procUI.expanded.has(key) || hasActiveFilter();
}

function supplierCardHTML(group) {
  const key = String(group.key ?? '');
  const name = group.name || '未指定供应商';
  const favorite = group.favorite === true;
  const expanded = isGroupExpanded(key);
  const rating = num(group.rating);
  const status = String(group.status || '').trim();
  const statusTone = SUPPLIER_STATUS_TONES[status] || 'neutral';
  const items = asArray(group.items);
  const count = num(group.count, items.length);

  const ratingHTML = rating > 0
    ? `<span class="proc-meta-item proc-meta-rating" title="综合评分 ${escapeHTML(rating.toFixed(1))} / 5">${icon('star', 12)}${escapeHTML(rating.toFixed(1))} 分</span>`
    : '';
  const statusBadge = status ? badgeHTML(status, statusTone) : '';

  return `<article class="card proc-supplier${favorite ? ' is-favorite' : ''}" data-proc-group="${escapeHTML(key)}" aria-label="${escapeHTML(name)}">
    <header class="proc-supplier-head">
      <button type="button" class="proc-supplier-main" data-proc-action="toggle-group" data-key="${escapeHTML(key)}" aria-expanded="${expanded}" title="${expanded ? '收起条目明细' : '展开条目明细'}">
        <span class="proc-fav-mark" aria-hidden="true">${icon('star', 16)}</span>
        <span class="proc-supplier-id">
          <span class="proc-supplier-name-row">
            <span class="proc-supplier-name">${escapeHTML(name)}</span>
            ${favorite ? `<span class="proc-fav-badge">${icon('star', 11)}优质收藏</span>` : ''}
          </span>
          <span class="proc-supplier-meta">
            <span class="proc-meta-item">${icon('receipt', 12)}${escapeHTML(fmtNumber(count))} 项 · ${escapeHTML(fmtNumber(group.qty))} 件</span>
            ${ratingHTML}
            ${statusBadge}
          </span>
        </span>
      </button>
      <div class="proc-supplier-side">
        <div class="proc-supplier-nums">
          <div class="proc-mini"><span>标准件</span><b>${escapeHTML(money2(group.standardTotal))}</b></div>
          <div class="proc-mini"><span>加工件</span><b>${escapeHTML(money2(group.machinedTotal))}</b></div>
          <div class="proc-mini is-total"><span>合计</span><b>${escapeHTML(money2(group.total))}</b></div>
        </div>
        <div class="proc-supplier-actions">
          <button type="button" class="btn subtle sm proc-reimb-btn" data-proc-action="create-reimb" data-key="${escapeHTML(key)}"${num(group.unlinkedCount) > 0 ? '' : ' disabled'} title="${num(group.unlinkedCount) > 0 ? `将 ${escapeHTML(fmtNumber(group.unlinkedCount))} 项未关联零件发起报销` : '该分组没有可发起报销的未关联零件'}">${icon('receipt', 12)}发起报销</button>
          ${group.supplierId ? `<a class="proc-mfr-link" href="#/manufacturers" title="前往加工商汇总页查看 / 管理收藏">${icon('factory', 12)}查看加工商</a>` : ''}
          <button type="button" class="btn subtle sm proc-toggle-btn" data-proc-action="toggle-group" data-key="${escapeHTML(key)}" aria-expanded="${expanded}">${icon('chevronDown', 13, expanded ? 'proc-rot' : '')}${expanded ? '收起明细' : '展开明细'}</button>
        </div>
      </div>
    </header>
    ${expanded ? `<div class="proc-supplier-body">
      <div class="table-wrap proc-group-wrap">
        <table class="table proc-table proc-group-table">
          <thead>
            <tr>
              <th>车辆</th>
              <th>类型</th>
              <th>零件名称 / 规格 / 备注</th>
              <th class="td-num">数量</th>
              <th class="td-num">单价</th>
              <th class="td-num">小计</th>
              <th class="td-actions">链接</th>
            </tr>
          </thead>
          <tbody>${items.map((item) => groupItemRowHTML(item)).join('')}</tbody>
        </table>
      </div>
    </div>` : ''}
  </article>`;
}

/* --------------------------------------------------------------------------
   HTML fragments: 按车辆汇总
   -------------------------------------------------------------------------- */

function vehicleStatusBadge(row) {
  if (row.commissioned === true) {
    const status = VEHICLE_SERVICE_STATUSES.includes(row.serviceStatus) ? row.serviceStatus : '待命中';
    const meta = SERVICE_STATUS_META[status] || {};
    return badgeHTML(`正式在编 · ${status}`, 'success', meta.icon || 'shield');
  }
  const gap = Math.max(0, 100 - num(row.overall));
  return badgeHTML(`研发中 · 差 ${gap}%`, 'accent', 'rocket');
}

function vehicleCellHTML(row) {
  const id = String(row.id ?? '');
  const name = row.name || '未命名车辆';
  const visual = vehicleVisual(row);
  const href = `#/vehicles?vehicle=${encodeURIComponent(id)}`;
  return `<div class="proc-veh-cell">
    <span class="proc-veh-code v-badge" style="--v-color:${visual.color}" title="${escapeHTML(row.code || '—')}" aria-hidden="true">${icon(visual.icon, 17)}</span>
    <div class="proc-veh-main">
      <a class="proc-veh-name" href="${escapeHTML(href)}" title="前往车辆与 3D 查看「${escapeHTML(name)}」">${escapeHTML(name)}</a>
      <div class="proc-veh-tags">
        ${vehicleStatusBadge(row)}
        ${row.type ? `<span class="tag">${escapeHTML(row.type)}</span>` : ''}
      </div>
    </div>
  </div>`;
}

function vehicleTableHTML(view) {
  if (!view.vehicleRows.length) {
    return `<div class="card proc-vehicles-empty">${emptyHTML({
      iconName: 'search',
      title: '当前筛选下没有车辆命中',
      text: '调整车辆、类型、供应商筛选或搜索关键词后再试试。',
      action: `<button type="button" class="btn subtle" data-proc-action="reset-filters">${icon('rotate', 14)}重置筛选</button>`,
    })}</div>`;
  }

  const rows = view.vehicleRows.map((row) => {
    const stat = row.stat;
    const budget = num(row.budget);
    const spent = num(row.spent);
    const pending = num(row.pending);
    const remaining = num(row.remaining);
    const estimatedRemaining = num(row.estimatedRemaining);
    const partsEstimate = num(row.partsEstimate);
    const batchQuote = num(row.batchQuoteTotal);
    const hasBatch = batchQuote > 0;
    const batchNote = String(row.batchQuoteNote || '').trim();
    const savings = hasBatch ? round2(num(stat.total) - batchQuote) : 0;
    const savingsHTML = hasBatch
      ? savings > 0
        ? `<span class="proc-saving is-good">${icon('trendingUp', 12)}节省 ${escapeHTML(money2(savings))}</span>`
        : savings < 0
          ? `<span class="proc-saving is-over">${icon('alert', 12)}超出 ${escapeHTML(money2(Math.abs(savings)))}</span>`
          : '<span class="proc-saving is-zero">持平</span>'
      : '<span class="proc-muted">—</span>';
    const batchHTML = hasBatch
      ? `<div class="proc-batch-cell" title="${escapeHTML(batchNote || '整批议价')}"><b>整批 ${escapeHTML(money2(batchQuote))}</b>${batchNote ? `<small>${escapeHTML(batchNote)}</small>` : ''}</div>`
      : '<span class="proc-muted">未填写</span>';
    const usageRate = num(row.usageRate);
    const usageTone = estimatedRemaining < 0 || usageRate > 100 ? 'danger' : usageRate >= 85 ? 'warning' : 'success';
    const usageBar = budget > 0
      ? `<div class="proc-fin-bar" title="预算已占用 ${escapeHTML(fmtNumber(usageRate))}%">${progressHTML(clamp(usageRate, 0, 100), { tone: usageTone, size: 'thin', label: `${row.name || '未命名车辆'} 预算使用率` })}</div>`
      : '';
    const id = String(row.id ?? '');
    const name = row.name || '未命名车辆';

    return `<tr data-proc-vehicle-row="${escapeHTML(id)}">
      <td>${vehicleCellHTML(row)}</td>
      <td class="td-num"><div class="proc-amt"><b>${escapeHTML(money2(stat.standardTotal))}</b><small>${escapeHTML(fmtNumber(stat.standardCount))} 项</small></div></td>
      <td class="td-num"><div class="proc-amt"><b>${escapeHTML(money2(stat.machinedTotal))}</b><small>${escapeHTML(fmtNumber(stat.machinedCount))} 项</small></div></td>
      <td class="td-num"><div class="proc-amt is-total"><b>${escapeHTML(money2(stat.total))}</b><small>${escapeHTML(fmtNumber(stat.count))} 项 / ${escapeHTML(fmtNumber(stat.qty))} 件</small></div></td>
      <td>${batchHTML}</td>
      <td class="td-num">${savingsHTML}</td>
      <td>
        <div class="proc-fin">
          <div class="proc-fin-line"><span>预算</span><b${budget > 0 ? '' : ' class="proc-muted"'}>${budget > 0 ? escapeHTML(money2(budget)) : '未设预算'}</b></div>
          <div class="proc-fin-line" title="关联本车的支出流水合计"><span>已花支出</span><b>${escapeHTML(money2(spent))}</b></div>
          <div class="proc-fin-line" title="关联本车的在途报销（待审核 / 审核中 / 已批准）"><span>在途报销</span><b>${escapeHTML(money2(pending))}</b></div>
          <div class="proc-fin-line${remaining < 0 ? ' is-danger' : ''}" title="预算 −（已花支出 + 在途报销）"><span>预算剩余</span><b>${escapeHTML(money2(remaining))}</b></div>
          <div class="proc-fin-line${estimatedRemaining < 0 ? ' is-danger' : ''}" title="预算剩余扣除未关联采购预估 ${escapeHTML(money2(partsEstimate))} 后的预计结余"><span>预计结余</span><b>${escapeHTML(money2(estimatedRemaining))}</b></div>
          ${usageBar}
        </div>
      </td>
      <td class="td-actions">
        <button type="button" class="btn subtle sm proc-copy-veh" data-proc-action="copy-vehicle" data-vehicle-id="${escapeHTML(id)}" title="复制「${escapeHTML(name)}」整批询价清单">${icon('copy', 13)}复制询价清单</button>
      </td>
    </tr>`;
  }).join('');

  return `<div class="table-wrap proc-vehicle-wrap">
    <table class="table proc-table proc-vehicle-table">
      <thead>
        <tr>
          <th>车辆</th>
          <th class="td-num">标准件</th>
          <th class="td-num">加工件</th>
          <th class="td-num">明细合计</th>
          <th>整批报价</th>
          <th class="td-num">节省</th>
          <th>预算 / 支出 / 结余</th>
          <th class="td-actions">操作</th>
        </tr>
      </thead>
      <tbody>${rows}</tbody>
    </table>
  </div>`;
}

/* --------------------------------------------------------------------------
   HTML fragments: results / empty / CNC
   -------------------------------------------------------------------------- */

function resultsHTML(view) {
  const groupsHTML = view.groups.length
    ? `<div class="proc-suppliers">${view.groups.map((group) => supplierCardHTML(group)).join('')}</div>`
    : `<div class="card proc-noresult">${emptyHTML({
      iconName: 'search',
      title: '没有符合条件的采购条目',
      text: '换个关键词或筛选条件再试试，也可以重置筛选查看全部供应商与车辆清单。',
      action: `<button type="button" class="btn subtle" data-proc-action="reset-filters">${icon('rotate', 14)}重置筛选</button>`,
    })}</div>`;

  const supplierSubtitle = view.groups.length
    ? `按供应商 / 加工商汇总全车队零件条目；收藏的优质供应商优先展示，当前命中 ${view.groups.length} 家。`
    : '按供应商 / 加工商汇总全车队零件条目；收藏的优质供应商优先展示。';
  const vehicleCountLabel = view.vehicleRows.length === view.totalVehicles
    ? `共 ${fmtNumber(view.vehicleRows.length)} 台`
    : `${fmtNumber(view.vehicleRows.length)} / ${fmtNumber(view.totalVehicles)} 台`;

  return `<section class="section proc-suppliers-section" aria-label="供应商比价">
      ${sectionHead({
        iconName: 'factory',
        title: '供应商比价',
        subtitle: supplierSubtitle,
        action: `<span class="proc-section-count">${icon('receipt', 12)}显示 ${escapeHTML(fmtNumber(view.shownCount))} / ${escapeHTML(fmtNumber(view.totalCount))} 项</span>`,
      })}
      ${groupsHTML}
    </section>
    <section class="section proc-vehicles-section" aria-label="按车辆汇总">
      ${sectionHead({
        iconName: 'car',
        title: '按车辆汇总',
        subtitle: '每台车的标准件 / 加工件小计、明细合计、整批报价与预算结余；可一键复制该车询价清单。',
        action: `<span class="proc-section-count">${icon('car', 12)}${escapeHTML(vehicleCountLabel)}</span>`,
      })}
      ${vehicleTableHTML(view)}
    </section>`;
}

function emptyGuideHTML() {
  return `<div class="card proc-empty-guide">${emptyHTML({
    iconName: 'receipt',
    title: '车队还没有采购清单',
    text: '可以在「车辆与 3D」页为每台车添加标准件 / 加工件清单与预估单价，然后回到本页按供应商统一比价、整批询价与导出 CSV。',
    action: `<a class="btn primary" href="#/vehicles">${icon('car', 15)}前往车辆与 3D 添加清单</a>`,
  })}</div>`;
}

function cncSitesHTML() {
  return `<section class="section proc-cnc-section">
    ${sectionHead({
      title: 'CNC 在线报价入口',
      subtitle: '上传 STEP/STP 可直接在线估价；SLDPRT 请先在 SolidWorks 中另存为 STEP。',
      iconName: 'factory',
    })}
    <div class="veh-cnc-grid">
      ${CNC_QUOTE_SITES.map((site) => `<a class="card veh-cnc-site" href="${escapeHTML(safeUrl(site.url))}" target="_blank" rel="noopener noreferrer">
        <span class="veh-cnc-ico">${icon('external', 16)}</span>
        <span class="veh-cnc-main"><b>${escapeHTML(site.name)}</b><small>${escapeHTML(site.desc || '')}</small></span>
        <span class="tag veh-cnc-tag">${escapeHTML(site.tag || '在线报价')}</span>
      </a>`).join('')}
    </div>
  </section>`;
}

/* --------------------------------------------------------------------------
   Page render
   -------------------------------------------------------------------------- */

export async function render(root, ctx) {
  const getData = () => (ctx && ctx.data ? ctx.data : {});
  const getFleet = () => {
    const data = getData();
    const fleet = fleetProcurement(data);
    const rawById = new Map((Array.isArray(data.vehicles) ? data.vehicles : []).map((v) => [String(v.id), v]));
    fleet.vehicles = fleet.vehicles.map((row) => {
      const raw = rawById.get(String(row.id));
      return raw ? { ...row, icon: raw.icon || '', tone: raw.tone || '' } : row;
    });
    return fleet;
  };
  const initialFleet = getFleet();
  applyRouteQuery(ctx && ctx.route ? ctx.route.query : {}, initialFleet);
  sanitize(initialFleet);

  const syncToolbar = () => {
    root.querySelectorAll('[data-proc-kind]').forEach((btn) => {
      const active = btn.dataset.procKind === procUI.kind;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', String(active));
    });
    const favBtn = root.querySelector('[data-proc-action="toggle-fav"]');
    if (favBtn) {
      const active = procUI.favOnly === true;
      favBtn.classList.toggle('active', active);
      favBtn.setAttribute('aria-pressed', String(active));
    }
    const resetBtn = root.querySelector('.proc-reset');
    if (resetBtn) resetBtn.hidden = !hasActiveFilter();
    const clearBtn = root.querySelector('[data-proc-action="clear-search"]');
    if (clearBtn) clearBtn.hidden = !procUI.search;
    const searchWrap = root.querySelector('.proc-search');
    if (searchWrap) searchWrap.classList.toggle('has-value', Boolean(procUI.search));
  };

  const paintResults = () => {
    const box = root.querySelector('[data-proc-results]');
    if (!box) return;
    const fleet = getFleet();
    const view = buildView(fleet);
    box.innerHTML = resultsHTML(view);
    const countEl = root.querySelector('[data-proc-count]');
    if (countEl) countEl.textContent = countText(view.shownCount, fleet.itemCount);
    syncToolbar();
  };

  const focusToggle = (key) => {
    const btn = Array.from(root.querySelectorAll('[data-proc-action="toggle-group"][data-key]'))
      .find((node) => node.dataset.key === key);
    if (btn) {
      try { btn.focus({ preventScroll: true }); } catch (_) { /* ignore */ }
    }
  };

  const resetFilters = () => {
    procUI.vehicle = 'all';
    procUI.kind = 'all';
    procUI.supplier = 'all';
    procUI.search = '';
    procUI.favOnly = false;
    const searchInput = root.querySelector('[data-proc-search]');
    if (searchInput instanceof HTMLInputElement) searchInput.value = '';
    const vehicleSelect = root.querySelector('[data-proc-filter="vehicle"]');
    if (vehicleSelect instanceof HTMLSelectElement) vehicleSelect.value = 'all';
    const supplierSelect = root.querySelector('[data-proc-filter="supplier"]');
    if (supplierSelect instanceof HTMLSelectElement) supplierSelect.value = 'all';
    paintResults();
    if (searchInput instanceof HTMLInputElement) {
      try { searchInput.focus({ preventScroll: true }); } catch (_) { /* ignore */ }
    }
  };

  const exportCSV = () => {
    try {
      const csv = buildProcurementCSV(getData());
      const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const stamp = todayISO().replaceAll('-', '');
      const link = document.createElement('a');
      link.href = url;
      link.download = `采购与报价清单-${stamp}.csv`;
      link.style.display = 'none';
      document.body.append(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
      toast(`已导出 采购与报价清单-${stamp}.csv`, 'success');
    } catch (_) {
      toast('导出 CSV 失败，请稍后再试', 'error');
    }
  };

  const copyVehicleQuote = (vehicleId) => {
    const rawVehicle = asArray(getData().vehicles)
      .find((item) => String(item && item.id) === String(vehicleId));
    if (!rawVehicle) {
      toast('车辆不存在或已被删除', 'warning');
      return;
    }
    const manufacturers = asArray(getData().manufacturers);
    const summary = partsSummary(rawVehicle, manufacturers);
    const text = quoteText(rawVehicle, summary);
    const name = String(rawVehicle.name || '未命名车辆');
    void copyText(text, `已复制「${name}」询价清单`);
  };

  const openGroupReimbModal = (groupKey) => {
    const key = String(groupKey || '');
    if (!key) return null;
    const fleet = getFleet();
    const view = buildView(fleet);
    const group = view.groups.find((item) => String(item.key) === key)
      || fleet.groups.find((item) => String(item.key) === key);
    if (!group) {
      toast('供应商分组不存在或已被筛选隐藏', 'warning');
      return null;
    }
    const unlinked = asArray(group.items).filter((item) => !partLinked(item));
    if (!unlinked.length) {
      toast('该分组没有可发起报销的未关联零件', 'info');
      return null;
    }
    const rawVehicles = asArray(getData().vehicles);
    const vehicleMap = new Map();
    for (const item of unlinked) {
      const vid = String(item.vehicleId ?? '').trim();
      if (!vid) continue;
      if (!vehicleMap.has(vid)) {
        const raw = rawVehicles.find((vehicle) => String(vehicle?.id) === vid);
        if (!raw) continue;
        vehicleMap.set(vid, {
          id: vid,
          raw,
          name: String(raw.name || item.vehicleName || '未命名车辆'),
          code: String(raw.code || item.vehicleCode || ''),
          parts: [],
        });
      }
      vehicleMap.get(vid).parts.push(item);
    }
    const entries = [...vehicleMap.values()];
    if (!entries.length) {
      toast('未找到对应车辆，无法发起报销', 'warning');
      return null;
    }
    const supplierName = group.name && group.name !== '未指定供应商' ? String(group.name) : '';
    const budgets = [...asArray(getData().budgets)].sort(byOrderThenId);
    const vehicleLabel = (entry) => `${entry.name}${entry.code ? `（${entry.code}）` : ''}（${entry.parts.length} 项）`;
    const titleFor = (entry) => `零件报销 · ${entry.name}${supplierName ? ` · ${supplierName}` : ''}`;
    const amountFor = (entry) => round2(entry.parts.reduce((total, part) => total + num(part.subtotal), 0));
    const kindFor = (entry) => (entry.parts.length && entry.parts.every((part) => kindOf(part) === 'machined') ? 'machined' : '');
    const budgetFor = (entry) => guessBudgetId(budgets, entry.parts, kindFor(entry));
    const first = entries[0];
    const vehicleField = entries.length > 1
      ? `<div class="field full"><label class="field-label" for="proc-reimb-vehicle"><span>车辆</span></label><select class="select" id="proc-reimb-vehicle">${entries.map((entry) => `<option value="${escapeHTML(entry.id)}">${escapeHTML(vehicleLabel(entry))}</option>`).join('')}</select></div>`
      : `<div class="field full"><span class="field-label">车辆</span><div class="proc-reimb-vehicle">${icon('car', 13)}<b>${escapeHTML(first.name)}</b>${first.code ? `<span class="tag mono">${escapeHTML(first.code)}</span>` : ''}<span class="dim">${first.parts.length} 项未关联零件</span></div></div>`;
    const body = `<form id="proc-reimb-form" class="form-grid" novalidate>
      ${vehicleField}
      <div class="field full"><label class="field-label" for="proc-reimb-title"><span>报销标题</span></label><input class="input" id="proc-reimb-title" type="text" maxlength="80" value="${escapeHTML(titleFor(first))}" autocomplete="off"><div class="field-error">请填写报销标题</div></div>
      <div class="field"><label class="field-label" for="proc-reimb-budget"><span>预算分类</span></label><select class="select" id="proc-reimb-budget"></select></div>
      <div class="field"><label class="field-label" for="proc-reimb-amount"><span>报销金额（元）</span></label><input class="input" id="proc-reimb-amount" type="number" min="0.01" step="0.01" inputmode="decimal" value="${escapeHTML(String(amountFor(first)))}"><div class="field-error">请输入大于 0 的金额</div></div>
      <div class="field full"><label class="field-label" for="proc-reimb-note"><span>备注<span class="hint">可选</span></span></label><input class="input" id="proc-reimb-note" type="text" maxlength="120" placeholder="采购说明、发票或交期备注" autocomplete="off"></div>
      <div class="notice accent proc-reimb-notice full" data-reimb-preview></div>
    </form>`;

    const modal = openModal({
      title: '发起零件报销',
      subtitle: `${supplierName || '未指定供应商'} · 仅包含未关联报销或流水的零件`,
      iconName: 'receipt',
      body,
      footer: `<button type="button" class="btn ghost" data-modal-close>取消</button><button type="submit" form="proc-reimb-form" class="btn primary" data-proc-reimb-submit>${icon('receipt', 15)}确认发起报销</button>`,
      onMount(el) {
        const form = el.querySelector('#proc-reimb-form');
        const vehicleSelect = el.querySelector('#proc-reimb-vehicle');
        const titleInput = el.querySelector('#proc-reimb-title');
        const budgetSelect = el.querySelector('#proc-reimb-budget');
        const amountInput = el.querySelector('#proc-reimb-amount');
        const noteInput = el.querySelector('#proc-reimb-note');
        const preview = el.querySelector('[data-reimb-preview]');
        const submit = el.querySelector('[data-proc-reimb-submit]');
        let current = first;

        const fillBudget = (entry) => {
          if (!budgetSelect) return;
          const selected = budgetFor(entry);
          budgetSelect.innerHTML = [
            '<option value="">未分类</option>',
            ...budgets.map((budget) => `<option value="${escapeHTML(budget.id)}"${String(budget.id) === String(selected) ? ' selected' : ''}>${escapeHTML(budget.name || '未命名分类')}</option>`),
          ].join('');
        };
        const paintPreview = (entry) => {
          if (!preview) return;
          const names = entry.parts.slice(0, 4).map((part) => escapeHTML(part.name || '未命名零件')).join('、');
          const more = entry.parts.length > 4 ? ` 等 ${entry.parts.length} 项` : '';
          preview.innerHTML = `${icon('info', 15)}<div>将为「${escapeHTML(entry.name)}」关联 <strong>${entry.parts.length}</strong> 项未关联零件并回写 <code>reimbId</code>，避免重复报销：<span class="proc-reimb-names">${names}${more}</span></div>`;
        };
        const syncFor = (entry) => {
          current = entry;
          if (titleInput) titleInput.value = titleFor(entry);
          if (amountInput) amountInput.value = String(amountFor(entry));
          fillBudget(entry);
          paintPreview(entry);
        };
        syncFor(first);
        vehicleSelect?.addEventListener('change', () => {
          const next = entries.find((entry) => entry.id === vehicleSelect.value);
          if (next) syncFor(next);
        });

        form?.addEventListener('submit', async (event) => {
          event.preventDefault();
          if (!submit || submit.disabled) return;
          const title = String(titleInput?.value || '').trim();
          const amount = Number(amountInput?.value);
          const mark = (input, bad) => { const wrap = input?.closest('.field'); if (wrap) wrap.classList.toggle('invalid', bad); };
          let bad = false;
          if (!title) { mark(titleInput, true); bad = true; } else mark(titleInput, false);
          if (!Number.isFinite(amount) || amount <= 0) { mark(amountInput, true); bad = true; } else mark(amountInput, false);
          if (bad) { toast('请检查标红的字段', 'warning'); return; }
          submit.disabled = true;
          submit.classList.add('is-loading');
          try {
            const latestVehicles = asArray(getData().vehicles);
            const raw = latestVehicles.find((vehicle) => String(vehicle?.id) === current.id) || current.raw;
            const partIds = current.parts.map((part) => String(part.id ?? '').trim()).filter(Boolean);
            await createReimbursementFromParts({
              vehicle: raw,
              supplierName,
              title,
              budgetId: String(budgetSelect?.value || ''),
              amount: Math.round(amount * 100) / 100,
              note: String(noteInput?.value || '').trim(),
              partIds,
            });
            modal.close();
            toast(`已发起报销，${current.parts.length} 项零件已回写关联`, 'success');
          } catch (error) {
            if (submit.isConnected) {
              submit.disabled = false;
              submit.classList.remove('is-loading');
            }
            toast(error?.message || '发起报销失败，请稍后再试', 'error');
          }
        });
      },
    });
    return modal;
  };

  const onClick = (event) => {
    const target = event.target instanceof Element ? event.target : null;
    if (!target) return;
    const el = target.closest('[data-proc-action], [data-proc-kind]');
    if (!el || !root.contains(el)) return;

    if (el.dataset.procKind !== undefined) {
      const next = el.dataset.procKind;
      if (!KINDS.includes(next) || procUI.kind === next) return;
      procUI.kind = next;
      paintResults();
      return;
    }

    const action = el.dataset.procAction;
    if (!action) return;

    if (action === 'copy-fleet') {
      void copyText(buildFleetQuoteText(getData()), '已复制全队询价清单');
      return;
    }
    if (action === 'export-csv') {
      exportCSV();
      return;
    }
    if (action === 'reset-filters') {
      resetFilters();
      return;
    }
    if (action === 'clear-search') {
      procUI.search = '';
      const input = root.querySelector('[data-proc-search]');
      if (input instanceof HTMLInputElement) input.value = '';
      paintResults();
      if (input instanceof HTMLInputElement) {
        try { input.focus({ preventScroll: true }); } catch (_) { /* ignore */ }
      }
      return;
    }
    if (action === 'toggle-fav') {
      procUI.favOnly = !procUI.favOnly;
      paintResults();
      return;
    }
    if (action === 'toggle-group') {
      const key = el.dataset.key || '';
      if (!key) return;
      const autoExpanded = hasActiveFilter();
      const expandedNow = isGroupExpanded(key);
      if (expandedNow) {
        procUI.expanded.delete(key);
        if (autoExpanded) procUI.collapsed.add(key);
      } else {
        procUI.collapsed.delete(key);
        procUI.expanded.add(key);
      }
      paintResults();
      focusToggle(key);
      return;
    }
    if (action === 'create-reimb') {
      openGroupReimbModal(el.dataset.key || '');
      return;
    }
    if (action === 'copy-vehicle') {
      copyVehicleQuote(el.dataset.vehicleId || '');
    }
  };

  const onChange = (event) => {
    const select = event.target;
    if (!(select instanceof HTMLSelectElement)) return;
    const field = select.dataset.procFilter;
    if (field === 'vehicle') {
      const next = select.value || 'all';
      if (procUI.vehicle === next) return;
      procUI.vehicle = next;
      paintResults();
      return;
    }
    if (field === 'supplier') {
      const next = select.value || 'all';
      if (procUI.supplier === next) return;
      procUI.supplier = next;
      paintResults();
    }
  };

  const onInput = (event) => {
    const input = event.target;
    if (!(input instanceof HTMLInputElement) || !input.matches('[data-proc-search]')) return;
    if (procUI.search === input.value) return;
    procUI.search = input.value;
    paintResults();
  };

  const onKeydown = (event) => {
    const input = event.target;
    if (event.key === 'Escape' && input instanceof HTMLInputElement
      && input.matches('[data-proc-search]') && input.value) {
      event.preventDefault();
      input.value = '';
      procUI.search = '';
      paintResults();
    }
  };

  const initialView = buildView(initialFleet);
  root.innerHTML = `<div class="proc-page">
    ${headHTML()}
    ${initialFleet.itemCount > 0
    ? `${kpisHTML(initialFleet)}${toolbarHTML(initialFleet, initialView)}<div data-proc-results>${resultsHTML(initialView)}</div>`
    : emptyGuideHTML()}
    ${cncSitesHTML()}
  </div>`;

  root.addEventListener('click', onClick);
  root.addEventListener('change', onChange);
  root.addEventListener('input', onInput);
  root.addEventListener('keydown', onKeydown);

  /* 自动刷新整页重渲染后，恢复搜索框焦点与光标 */
  if (procUI.pendingFocus) {
    const { start, end } = procUI.pendingFocus;
    procUI.pendingFocus = null;
    const input = root.querySelector('[data-proc-search]');
    if (input instanceof HTMLInputElement) {
      try { input.focus({ preventScroll: true }); } catch (_) { /* ignore */ }
      try {
        if (Number.isInteger(start) && Number.isInteger(end)) input.setSelectionRange(start, end);
      } catch (_) { /* 忽略不支持 selection 的输入类型 */ }
    }
  }

  return () => {
    root.removeEventListener('click', onClick);
    root.removeEventListener('change', onChange);
    root.removeEventListener('input', onInput);
    root.removeEventListener('keydown', onKeydown);
    const active = document.activeElement;
    if (active && typeof active.matches === 'function' && active.matches('[data-proc-search]')) {
      let start = null;
      let end = null;
      try {
        start = active.selectionStart;
        end = active.selectionEnd;
      } catch (_) { /* ignore */ }
      procUI.pendingFocus = { start, end };
    }
  };
}
