/* 加工商汇总 · 工艺能力、评分、准时率与供应商对比 */
import {
  barsLegendHTML, barsSVG, bindChartInteractions, donutSVG, legendHTML,
} from '../charts.js';
import { icon } from '../icons.js';
import { openRecordForm } from '../forms.js';
import { deleteRecord, saveRecord } from '../store.js';
import {
  badgeHTML, confirmDialog, emptyHTML, pageHead, progressHTML, toast,
} from '../ui.js';
import {
  MANUFACTURER_STATUSES, clamp, escapeHTML, fmtMoney, fmtNumber, num,
} from '../utils.js';

/* 搜索 / 筛选 / 排序 / 对比维度在模块级保存，rm:data 触发重渲染后仍保留 */
const mfrUI = {
  search: '',
  status: '全部',
  sort: 'default',
  compare: 'onTime',
  chartMode: 'donut',
  pendingFocus: null,
};

const MFR_STATUS_TONES = {
  核心合作: 'success',
  合作中: 'accent',
  观察中: 'warning',
  暂停合作: 'danger',
};

const MFR_SORTS = [
  { value: 'default', label: '默认排序' },
  { value: 'rating', label: '评分从高到低' },
  { value: 'onTime', label: '准时率从高到低' },
  { value: 'amount', label: '累计金额从高到低' },
  { value: 'orders', label: '订单数从多到少' },
  { value: 'leadTime', label: '平均交期从短到长' },
];

/* --------------------------------------------------------------------------
   纯函数：格式化 / 过滤 / 排序
   -------------------------------------------------------------------------- */

function splitList(value) {
  return String(value ?? '')
    .split(/[,，、;；\n\r]+/)
    .map((part) => part.trim())
    .filter(Boolean);
}

function starRow(value, max = 5) {
  const v = clamp(num(value), 0, max);
  let html = `<span class="stars mfr-stars" role="img" aria-label="${escapeHTML(`${v.toFixed(1)} 分，满分 ${max} 分`)}">`;
  for (let i = 1; i <= max; i += 1) {
    html += icon('star', 12, i <= Math.round(v) ? 'on' : 'off');
  }
  return `${html}</span>`;
}

function onTimeTone(value) {
  const v = num(value);
  if (v >= 90) return 'success';
  if (v >= 75) return 'warning';
  return 'danger';
}

function onTimeLabel(value) {
  const v = num(value);
  if (v >= 90) return '交付节奏稳定';
  if (v >= 75) return '偶有延期，需跟进';
  return '交期风险偏高';
}

function matchesQuery(haystack, query) {
  const q = String(query || '').trim().toLowerCase();
  if (!q) return true;
  const text = String(haystack || '').toLowerCase();
  return q.split(/\s+/).every((term) => text.includes(term));
}

function compareManufacturers(a, b, sort) {
  const x = a.item;
  const y = b.item;
  let diff = 0;
  if (sort === 'rating') diff = num(y.rating) - num(x.rating);
  else if (sort === 'onTime') diff = num(y.onTimeRate) - num(x.onTimeRate);
  else if (sort === 'amount') diff = num(y.totalAmount) - num(x.totalAmount);
  else if (sort === 'orders') diff = num(y.orderCount) - num(x.orderCount);
  else if (sort === 'leadTime') {
    const lx = x.leadTimeDays === '' || x.leadTimeDays == null ? Infinity : num(x.leadTimeDays, Infinity);
    const ly = y.leadTimeDays === '' || y.leadTimeDays == null ? Infinity : num(y.leadTimeDays, Infinity);
    diff = lx === ly ? 0 : lx - ly;
  }
  return diff || a.index - b.index;
}

function filterManufacturers(summary) {
  const items = Array.isArray(summary?.items) ? summary.items : [];
  const ranked = items
    .map((item, index) => ({ item, index }))
    .filter(({ item }) => {
      if (mfrUI.status !== '全部' && item.status !== mfrUI.status) return false;
      return matchesQuery(
        [item.name, item.processes, item.contact, item.phone].join(' '),
        mfrUI.search,
      );
    });
  ranked.sort((a, b) => compareManufacturers(a, b, mfrUI.sort));
  return ranked.map(({ item }) => item);
}

function hasActiveFilter() {
  return mfrUI.status !== '全部' || mfrUI.search.trim() !== '';
}

function countText(shown, total) {
  return `显示 ${shown} / ${total} 家`;
}

/* --------------------------------------------------------------------------
   HTML 片段
   -------------------------------------------------------------------------- */

function headHTML() {
  return pageHead({
    eyebrow: 'SUPPLY CHAIN',
    title: '加工商汇总',
    subtitle: '管理外协加工商的工艺能力、交期与协作质量，让每一次选厂都有据可依。',
    actions: `<button type="button" class="btn subtle" data-import-target="manufacturers">${icon('upload', 15)}导入加工商表格</button><button type="button" class="btn primary" data-mfr-action="add">${icon('plus', 15)}新增加工商</button>`,
  });
}

function emptyStateHTML() {
  return `<div class="card mfr-empty">${emptyHTML({
    iconName: 'factory',
    title: '还没有加工商',
    text: '把合作工厂的工艺能力、准时率与报价沉淀下来，外协选厂、复盘和比价都会更有底气。',
    action: `<button type="button" class="btn primary" data-mfr-action="add">${icon('plus', 15)}新增加工商</button>`,
  })}</div>`;
}

function kpisHTML(summary, items) {
  const count = items.length;
  const core = items.filter((item) => item.status === '核心合作').length;
  const watching = items.filter((item) => item.status === '观察中').length;
  const favoriteCount = items.filter((item) => item.favorite === true).length;
  const processSet = new Set();
  for (const item of items) {
    for (const part of splitList(item.processes)) processSet.add(part);
  }
  const avgRating = clamp(num(summary.avgRating), 0, 5);
  const avgOnTime = clamp(num(summary.avgOnTime), 0, 100);
  const onTone = onTimeTone(avgOnTime);
  const orders = num(summary.orderCount);
  const amount = num(summary.totalAmount);
  const avgOrders = count ? orders / count : 0;
  const avgAmount = count ? amount / count : 0;

  return `<section class="mfr-kpis" aria-label="加工商关键指标">
    <div class="kpi mfr-kpi is-accent">
      <span class="mfr-kpi-ico" aria-hidden="true">${icon('factory', 16)}</span>
      <div class="kpi-label">合作加工商</div>
      <div class="kpi-value">${fmtNumber(count)}<small>家</small></div>
      <div class="kpi-sub">核心 ${core} 家 · 观察 ${watching} 家 · <span class="mfr-fav-inline" title="优质供应商收藏">${icon('star', 11)} ${favoriteCount} 家</span></div>
    </div>
    <div class="kpi mfr-kpi is-warning">
      <span class="mfr-kpi-ico" aria-hidden="true">${icon('star', 16)}</span>
      <div class="kpi-label">平均综合评分</div>
      <div class="kpi-value">${avgRating.toFixed(1)}<small>/ 5</small></div>
      <div class="kpi-sub mfr-kpi-sub-stars">${starRow(avgRating)}<span>${count} 家综合</span></div>
    </div>
    <div class="kpi mfr-kpi is-${onTone}">
      <span class="mfr-kpi-ico" aria-hidden="true">${icon('clock', 16)}</span>
      <div class="kpi-label">平均准时率</div>
      <div class="kpi-value">${fmtNumber(avgOnTime)}<small>%</small></div>
      <div class="kpi-sub mfr-kpi-sub-bar">${progressHTML(avgOnTime, { tone: onTone, size: 'thin', label: '平均准时率' })}</div>
    </div>
    <div class="kpi mfr-kpi is-violet">
      <span class="mfr-kpi-ico" aria-hidden="true">${icon('receipt', 16)}</span>
      <div class="kpi-label">累计订单数</div>
      <div class="kpi-value">${fmtNumber(orders)}<small>单</small></div>
      <div class="kpi-sub">户均 ${fmtNumber(avgOrders, 1)} 单 · ${processSet.size} 种工艺</div>
    </div>
    <div class="kpi mfr-kpi is-cyan">
      <span class="mfr-kpi-ico" aria-hidden="true">${icon('wallet', 16)}</span>
      <div class="kpi-label">累计加工额</div>
      <div class="kpi-value">${fmtMoney(amount)}</div>
      <div class="kpi-sub">户均 ${fmtMoney(avgAmount)}</div>
    </div>
  </section>`;
}

function chartsHTML(items) {
  const statusSlices = MANUFACTURER_STATUSES.map((status) => {
    const count = items.filter((item) => item.status === status).length;
    const tone = MFR_STATUS_TONES[status] || 'neutral';
    const color = tone === 'success' ? 'var(--success)' : tone === 'accent' ? 'var(--accent)' : tone === 'warning' ? 'var(--warning)' : 'var(--danger)';
    return { key: status, label: status, value: count, color, legendValue: `${count} 家` };
  });
  const top = [...items].sort((a, b) => num(b.onTimeRate) - num(a.onTimeRate)).slice(0, 7);
  const groups = top.map((it) => ({ key: String(it.id), label: String(it.name || '未命名').slice(0, 6) }));
  const series = [
    { key: 'onTime', label: '准时率 (%)', color: 'var(--accent)', values: top.map((it) => clamp(num(it.onTimeRate), 0, 100)), format: (v) => `${v}%` },
    { key: 'rating', label: '评分×20', color: 'var(--warning)', values: top.map((it) => Math.round(clamp(num(it.rating), 0, 5) * 20)), format: (v) => `${(v / 20).toFixed(1)} 分` },
  ];
  const activeKey = mfrUI.status === '全部' ? '' : mfrUI.status;
  return `<section class="widget-grid" style="margin-bottom:12px" aria-label="加工商可视化分析">
    <article class="card pad viz-card" data-span="5">
      <div class="viz-card-head">
        <div><div class="card-title">${icon('pieChart', 15)}合作状态构成</div><div class="card-sub">点击扇区或图例按状态筛选</div></div>
        <div class="segmented sm"><button type="button" class="seg-btn ${mfrUI.chartMode === 'donut' ? 'active' : ''}" data-mfr-chart="donut">环形</button><button type="button" class="seg-btn ${mfrUI.chartMode === 'pie' ? 'active' : ''}" data-mfr-chart="pie">饼图</button></div>
      </div>
      <div class="viz-split">
        <div class="viz-canvas">${donutSVG({ slices: statusSlices, mode: mfrUI.chartMode, size: 170, centerValue: `${items.length}`, centerLabel: '加工商', activeKey })}</div>
        ${legendHTML(statusSlices, { activeKey })}
      </div>
    </article>
    <article class="card pad viz-card" data-span="7">
      <div class="viz-card-head">
        <div><div class="card-title">${icon('barChart', 15)}准时率与综合评分对照</div><div class="card-sub">评分按满分 5 分折算百分制展示 · 点击柱体快速编辑</div></div>
        ${barsLegendHTML(series)}
      </div>
      ${barsSVG({ groups, series, fixedMax: 100, axisFormat: (v) => `${Math.round(v)}`, compact: true, ariaLabel: '加工商准时率与评分对比' })}
    </article>
  </section>`;
}

function toolsHTML(items, filtered) {
  const statuses = ['全部', ...MANUFACTURER_STATUSES];
  const chips = statuses.map((status) => {
    const n = status === '全部' ? items.length : items.filter((item) => item.status === status).length;
    const active = mfrUI.status === status;
    const dot = status === '全部' ? '' : `<span class="dot ${MFR_STATUS_TONES[status] || 'neutral'}"></span>`;
    return `<button type="button" class="chip mfr-chip${active ? ' active' : ''}" data-mfr-status="${escapeHTML(status)}" aria-pressed="${active}">${dot}${escapeHTML(status)}<span class="mfr-chip-count">${n}</span></button>`;
  }).join('');
  const options = MFR_SORTS.map((option) => `<option value="${escapeHTML(option.value)}"${mfrUI.sort === option.value ? ' selected' : ''}>${escapeHTML(option.label)}</option>`).join('');

  return `<div class="card mfr-tools">
    <div class="mfr-tools-row">
      <div class="search-field mfr-search">
        ${icon('search', 15)}
        <input class="input" type="search" data-mfr-search value="${escapeHTML(mfrUI.search)}" placeholder="搜索名称、工艺或联系人…" aria-label="搜索加工商" autocomplete="off" spellcheck="false">
      </div>
      <div class="spacer"></div>
      <label class="mfr-sort">
        <span class="mfr-sort-label">${icon('barChart', 14)}排序</span>
        <select class="select" data-mfr-sort aria-label="加工商排序方式">${options}</select>
      </label>
    </div>
    <div class="mfr-tools-row mfr-tools-row-2">
      <div class="mfr-chips" role="group" aria-label="按合作状态筛选">${chips}</div>
      <div class="mfr-tools-meta">
        <span class="mfr-count" data-mfr-count aria-live="polite">${countText(filtered.length, items.length)}</span>
        <button type="button" class="link-btn mfr-clear" data-mfr-action="clear-filters"${hasActiveFilter() ? '' : ' hidden'}>${icon('rotate', 12)}清除筛选</button>
      </div>
    </div>
  </div>`;
}

function cardHTML(item) {
  const id = String(item.id ?? '');
  const name = String(item.name ?? '').trim() || '未命名加工商';
  const status = String(item.status ?? '').trim() || '未设置';
  const tone = MFR_STATUS_TONES[status] || 'neutral';
  const isCore = status === '核心合作';
  const isFav = item.favorite === true;
  const onTime = clamp(num(item.onTimeRate), 0, 100);
  const onTone = onTimeTone(onTime);
  const rating = clamp(num(item.rating), 0, 5);
  const lead = item.leadTimeDays === '' || item.leadTimeDays == null ? null : num(item.leadTimeDays, null);
  const orders = num(item.orderCount);
  const amount = num(item.totalAmount);
  const processes = splitList(item.processes);
  const contact = String(item.contact ?? '').trim();
  const phone = String(item.phone ?? '').trim();
  const note = String(item.note ?? '').trim();

  const contactHTML = contact || phone
    ? `${contact ? `<span class="mfr-contact-item">${icon('users', 13)}<span>${escapeHTML(contact)}</span></span>` : ''}${phone ? `<span class="mfr-contact-item">${icon('phone', 13)}<span>${escapeHTML(phone)}</span></span>` : ''}`
    : `<span class="mfr-contact-item is-empty">${icon('users', 13)}<span>尚未登记联系人</span></span>`;
  const leadHTML = lead === null ? '—' : `${fmtNumber(lead)}<small>天</small>`;

  return `<article class="card mfr-card interactive${isCore ? ' is-core' : ''}${isFav ? ' is-favorite' : ''}" data-mfr-id="${escapeHTML(id)}" aria-label="${escapeHTML(name)}">
    <header class="mfr-card-head">
      <div class="mfr-id">
        <span class="mfr-mark tone-${tone}" aria-hidden="true">${icon('factory', 19)}</span>
        <div class="mfr-id-main">
          <div class="mfr-name-row">
            <h3 class="mfr-name">${escapeHTML(name)}</h3>
            ${badgeHTML(status, tone, isCore ? 'star' : '')}
            ${isFav ? `<span class="badge mfr-fav-badge" title="优质供应商收藏">${icon('star', 11)}优质收藏</span>` : ''}
          </div>
          <div class="mfr-contact">${contactHTML}</div>
        </div>
      </div>
      <div class="mfr-actions">
        <button type="button" class="icon-btn sm mfr-icon-btn mfr-fav-btn${isFav ? ' is-fav' : ''}" data-mfr-action="favorite" title="${isFav ? '取消收藏优质供应商' : '收藏为优质供应商'}" aria-label="${isFav ? '取消收藏' : '收藏'} ${escapeHTML(name)}" aria-pressed="${isFav}">${icon('star', 15)}</button>
        <button type="button" class="icon-btn sm mfr-icon-btn" data-mfr-action="edit" title="编辑" aria-label="编辑 ${escapeHTML(name)}">${icon('edit', 15)}</button>
        <button type="button" class="icon-btn sm mfr-icon-btn danger" data-mfr-action="delete" title="删除" aria-label="删除 ${escapeHTML(name)}">${icon('trash', 15)}</button>
      </div>
    </header>

    <div class="mfr-processes">
      <div class="mfr-block-label">${icon('wrench', 12)}<span>工艺能力</span></div>
      <div class="mfr-tags">${processes.length
    ? processes.map((part) => `<span class="tag mfr-proc">${escapeHTML(part)}</span>`).join('')
    : '<span class="mfr-missing">暂未登记工艺</span>'}</div>
    </div>

    <div class="mfr-scoreboard">
      <div class="mfr-rating-block">
        <div class="mfr-block-label">综合评分</div>
        <div class="mfr-rating-line"><strong class="mfr-rating-num">${rating.toFixed(1)}</strong><span class="mfr-rating-den">/ 5.0</span></div>
        ${starRow(rating)}
      </div>
      <div class="mfr-ontime-block">
        <div class="mfr-ontime-head">
          <div class="mfr-block-label">准时交付率</div>
          <strong class="mfr-ontime-num ${onTone}">${fmtNumber(onTime)}<small>%</small></strong>
        </div>
        ${progressHTML(onTime, { tone: onTone, size: 'thick', label: `${name} 准时交付率 ${Math.round(onTime)}%` })}
        <div class="mfr-ontime-note ${onTone}"><span class="dot ${onTone}"></span><span>${onTimeLabel(onTime)}</span></div>
      </div>
    </div>

    <div class="mfr-facts">
      <div class="mfr-fact">
        <span class="mfr-fact-label">${icon('clock', 12)}平均交期</span>
        <strong class="mfr-fact-val">${leadHTML}</strong>
      </div>
      <div class="mfr-fact">
        <span class="mfr-fact-label">${icon('receipt', 12)}累计订单</span>
        <strong class="mfr-fact-val">${fmtNumber(orders)}<small>单</small></strong>
      </div>
      <div class="mfr-fact">
        <span class="mfr-fact-label">${icon('wallet', 12)}累计加工额</span>
        <strong class="mfr-fact-val" title="${escapeHTML(fmtMoney(amount))}">${fmtMoney(amount)}</strong>
      </div>
    </div>

    <div class="mfr-note${note ? '' : ' is-empty'}">
      ${icon('file', 13)}
      <span class="mfr-note-text"${note ? ` title="${escapeHTML(note)}"` : ''}>${note ? escapeHTML(note) : '暂无合作备注'}</span>
    </div>
  </article>`;
}

function compareHTML(items) {
  const isRating = mfrUI.compare === 'rating';
  const sorted = [...items].sort((a, b) => (isRating
    ? num(b.rating) - num(a.rating)
    : num(b.onTimeRate) - num(a.onTimeRate)));
  const max = isRating ? 5 : 100;
  const avg = items.length
    ? items.reduce((total, item) => total + (isRating ? num(item.rating) : num(item.onTimeRate)), 0) / items.length
    : 0;

  const rows = sorted.map((item, index) => {
    const raw = isRating ? clamp(num(item.rating), 0, 5) : clamp(num(item.onTimeRate), 0, 100);
    const pct = clamp(Math.round((raw / max) * 100), 0, 100);
    const tone = isRating ? 'warning' : onTimeTone(raw);
    const value = isRating ? raw.toFixed(1) : `${Math.round(raw)}%`;
    return `<li class="mfr-rank-item${index === 0 ? ' is-top' : ''}">
      <div class="mfr-rank-line">
        <span class="mfr-rank-no" aria-hidden="true">${String(index + 1).padStart(2, '0')}</span>
        <span class="mfr-rank-name" title="${escapeHTML(item.name || '')}">${escapeHTML(item.name || '未命名加工商')}</span>
        <span class="mfr-rank-val">${value}</span>
      </div>
      <div class="mfr-rank-track" aria-hidden="true"><i class="${tone}" style="width:${pct}%"></i></div>
    </li>`;
  }).join('');

  const footTone = isRating ? 'warning' : onTimeTone(avg);
  const footText = isRating
    ? `当前均分 ${avg.toFixed(1)} / 5.0 · 按综合评分排序`
    : `当前均值 ${Math.round(avg)}% · ≥ 90% 为稳定交付`;

  return `<aside class="card mfr-compare" aria-label="加工商对比">
    <div class="mfr-compare-head">
      <div class="card-title">${icon('barChart', 16)}加工商对比</div>
      <div class="card-sub">基于当前 ${items.length} 家${isRating ? ' · 综合评分满分 5.0' : ' · 准时率越高越稳'}。</div>
    </div>
    <div class="segmented mfr-compare-tabs" role="group" aria-label="对比维度">
      <button type="button" class="seg-btn${!isRating ? ' active' : ''}" data-mfr-compare="onTime" aria-pressed="${!isRating}">准时率</button>
      <button type="button" class="seg-btn${isRating ? ' active' : ''}" data-mfr-compare="rating" aria-pressed="${isRating}">综合评分</button>
    </div>
    <ol class="mfr-rank-list">${rows}</ol>
    <div class="mfr-compare-foot"><span class="dot ${footTone}"></span><span>${footText}</span></div>
  </aside>`;
}

function resultsHTML(filtered) {
  if (!filtered.length) {
    return `<div class="card mfr-noresult">${emptyHTML({
      iconName: 'search',
      title: '没有符合条件的加工商',
      text: '换个关键词，或清除筛选条件后再看看。',
      action: `<button type="button" class="btn subtle" data-mfr-action="clear-filters">${icon('rotate', 14)}清除筛选</button>`,
    })}</div>`;
  }
  return `<div class="mfr-layout">
    <div class="mfr-grid">${filtered.map((item) => cardHTML(item)).join('')}</div>
    ${compareHTML(filtered)}
  </div>`;
}

function focusBy(container, selector, key, value) {
  const target = Array.from(container.querySelectorAll(selector)).find((node) => node.dataset[key] === value);
  if (target) target.focus({ preventScroll: true });
}

/* --------------------------------------------------------------------------
   Page render
   -------------------------------------------------------------------------- */

export async function render(root, ctx) {
  const getSummary = () => ctx?.summary?.manufacturers || {};
  const allItems = () => {
    const list = getSummary().items;
    return Array.isArray(list) ? list : [];
  };

  const paintResults = () => {
    const items = allItems();
    const filtered = filterManufacturers(getSummary());
    const box = root.querySelector('[data-mfr-results]');
    if (!box) return;
    box.innerHTML = resultsHTML(filtered);
    const count = root.querySelector('[data-mfr-count]');
    if (count) count.textContent = countText(filtered.length, items.length);
    const clear = root.querySelector('[data-mfr-action="clear-filters"]');
    if (clear) clear.hidden = !hasActiveFilter();
  };

  const paintAll = () => {
    const summary = getSummary();
    const items = allItems();
    if (!items.length) {
      root.innerHTML = `${headHTML()}${emptyStateHTML()}`;
      return;
    }
    const filtered = filterManufacturers(summary);
    root.innerHTML = [
      headHTML(),
      kpisHTML(summary, items),
      chartsHTML(items),
      toolsHTML(items, filtered),
      `<div data-mfr-results>${resultsHTML(filtered)}</div>`,
    ].join('');
  };

  const handleDelete = async (id) => {
    const item = allItems().find((entry) => String(entry.id) === String(id));
    if (!item) return;
    const name = String(item.name ?? '').trim() || '未命名加工商';
    const ok = await confirmDialog({
      title: '删除加工商',
      subtitle: '该操作不可撤销',
      iconName: 'trash',
      message: `确定删除「${name}」吗？它的工艺、评分、交期与订单记录都会一并移除。`,
      confirmText: '删除加工商',
      cancelText: '再想想',
    });
    if (!ok) return;
    try {
      await deleteRecord('manufacturers', id);
      toast(`已删除「${name}」`, 'success');
    } catch (error) {
      toast(error?.message || '删除失败，请稍后再试', 'error');
    }
  };

  const onClick = (event) => {
    const el = event.target instanceof Element
      ? event.target.closest('[data-mfr-action], [data-mfr-status], [data-mfr-compare], [data-mfr-chart]')
      : null;
    if (!el || !root.contains(el)) return;

    if (el.dataset.mfrChart !== undefined) {
      mfrUI.chartMode = el.dataset.mfrChart === 'pie' ? 'pie' : 'donut';
      paintAll();
      return;
    }

    if (el.dataset.mfrStatus !== undefined) {
      const next = el.dataset.mfrStatus;
      if (next === mfrUI.status) return;
      mfrUI.status = next;
      paintAll();
      focusBy(root, '[data-mfr-status]', 'mfrStatus', next);
      return;
    }

    if (el.dataset.mfrCompare !== undefined) {
      const next = el.dataset.mfrCompare === 'rating' ? 'rating' : 'onTime';
      if (next === mfrUI.compare) return;
      mfrUI.compare = next;
      paintResults();
      focusBy(root, '[data-mfr-compare]', 'mfrCompare', next);
      return;
    }

    const action = el.dataset.mfrAction;
    if (action === 'add') {
      openRecordForm('manufacturers');
      return;
    }
    if (action === 'clear-filters') {
      mfrUI.search = '';
      mfrUI.status = '全部';
      paintAll();
      root.querySelector('[data-mfr-search]')?.focus();
      return;
    }

    const holder = el.closest('[data-mfr-id]');
    const id = holder?.dataset.mfrId;
    if (!id) return;
    if (action === 'edit') openRecordForm('manufacturers', { id });
    else if (action === 'favorite') {
      const item = allItems().find((entry) => String(entry.id) === String(id));
      if (!item) return;
      const nextFav = item.favorite !== true;
      void saveRecord('manufacturers', id, { ...item, favorite: nextFav })
        .then(() => toast(nextFav ? `已收藏「${item.name || '加工商'}」为优质供应商` : `已取消收藏「${item.name || '加工商'}」`, 'success'))
        .catch((error) => toast(error?.message || '保存失败，请稍后再试', 'error'));
    }
    else if (action === 'delete') void handleDelete(id);
  };

  const onInput = (event) => {
    const input = event.target;
    if (!(input instanceof HTMLInputElement) || !input.matches('[data-mfr-search]')) return;
    if (mfrUI.search === input.value) return;
    mfrUI.search = input.value;
    paintResults();
  };

  const onChange = (event) => {
    const select = event.target;
    if (select instanceof HTMLSelectElement && select.matches('[data-mfr-sort]')) {
      mfrUI.sort = select.value;
      paintResults();
    }
  };

  const onKeydown = (event) => {
    const input = event.target;
    if (event.key === 'Escape' && input instanceof HTMLInputElement && input.matches('[data-mfr-search]') && input.value) {
      event.preventDefault();
      input.value = '';
      mfrUI.search = '';
      paintResults();
    }
  };

  root.addEventListener('click', onClick);
  root.addEventListener('input', onInput);
  root.addEventListener('change', onChange);
  root.addEventListener('keydown', onKeydown);
  const unbindCharts = bindChartInteractions(root, {
    onSelect: (key, target) => {
      if (target.closest('[data-bar-key]')) {
        openRecordForm('manufacturers', { id: key });
      } else {
        mfrUI.status = mfrUI.status === key ? '全部' : key;
        paintAll();
      }
    },
  });

  paintAll();

  /* 自动刷新重渲染时，如果搜索框正处于输入状态，恢复焦点与光标 */
  if (mfrUI.pendingFocus) {
    const { start, end } = mfrUI.pendingFocus;
    mfrUI.pendingFocus = null;
    const input = root.querySelector('[data-mfr-search]');
    if (input) {
      input.focus({ preventScroll: true });
      try {
        if (Number.isInteger(start) && Number.isInteger(end)) input.setSelectionRange(start, end);
      } catch (_) { /* 忽略不支持 selection 的输入类型 */ }
    }
  }

  return () => {
    unbindCharts();
    root.removeEventListener('click', onClick);
    root.removeEventListener('input', onInput);
    root.removeEventListener('change', onChange);
    root.removeEventListener('keydown', onKeydown);
    const active = document.activeElement;
    if (active && typeof active.matches === 'function' && active.matches('[data-mfr-search]')) {
      let start = null;
      let end = null;
      try {
        start = active.selectionStart;
        end = active.selectionEnd;
      } catch (_) { /* ignore */ }
      mfrUI.pendingFocus = { start, end };
    }
  };
}
