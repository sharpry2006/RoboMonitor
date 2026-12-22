/* 赞助商汇总 · 承诺、回款、权益与到账进度 */
import {
  barsLegendHTML, barsSVG, bindChartInteractions, donutSVG, legendHTML,
} from '../charts.js';
import { icon } from '../icons.js';
import { openRecordForm } from '../forms.js';
import { deleteRecord, syncSponsorTransaction } from '../store.js';
import {
  confirmDialog, emptyHTML, pageHead, progressHTML, ringHTML, statusBadge, statusTone, toast,
} from '../ui.js';
import {
  SPONSOR_STATUSES, clamp, daysUntil, escapeHTML, fmtDate, fmtMoney, num,
} from '../utils.js';

/* 搜索 / 筛选 / 排序在模块级保存，rm:data 触发重渲染后仍保留 */
const spoUI = {
  search: '',
  status: '全部',
  type: '全部',
  sort: 'default',
  chartMode: 'donut',
  pendingFocus: null,
};

const SPO_TYPES = ['现金', '物资', '技术'];

const SPO_TYPE_META = {
  现金: { cls: 'cash', icon: 'wallet' },
  物资: { cls: 'material', icon: 'cube' },
  技术: { cls: 'tech', icon: 'cpu' },
};
const SPO_TYPE_FALLBACK = { cls: 'other', icon: 'handshake' };

const SPO_SORTS = [
  { value: 'default', label: '默认排序' },
  { value: 'amount', label: '承诺金额从高到低' },
  { value: 'received', label: '已到账从高到低' },
  { value: 'pending', label: '待回款从高到低' },
  { value: 'rate', label: '到账率从高到低' },
  { value: 'due', label: '截止日期从近到远' },
];

/* --------------------------------------------------------------------------
   纯函数
   -------------------------------------------------------------------------- */

function typeMeta(type) {
  return SPO_TYPE_META[type] || SPO_TYPE_FALLBACK;
}

function splitList(value) {
  return String(value ?? '')
    .split(/[,，、;；\n\r]+/)
    .map((part) => part.trim())
    .filter(Boolean);
}

function pendingOf(item) {
  return Math.max(0, num(item.amount) - num(item.received));
}

function progressOf(item) {
  const amount = num(item.amount);
  const fallback = amount > 0 ? Math.round((num(item.received) / amount) * 100) : 0;
  return clamp(Math.round(num(item.progress, fallback)), 0, 100);
}

function progressTone(item, progress) {
  if (progress >= 100) return 'success';
  if (progress > 0) return 'warning';
  if (item.status === '已到账') return 'warning';
  if (item.status === '已签约') return 'violet';
  if (item.status === '已结束') return 'spo-progress-idle';
  return '';
}

function rateTone(rate) {
  if (rate >= 100) return 'success';
  if (rate >= 60) return 'accent';
  return 'warning';
}

function matchesQuery(haystack, query) {
  const q = String(query || '').trim().toLowerCase();
  if (!q) return true;
  const text = String(haystack || '').toLowerCase();
  return q.split(/\s+/).every((term) => text.includes(term));
}

function compareSponsors(a, b, sort) {
  const x = a.item;
  const y = b.item;
  let diff = 0;
  if (sort === 'amount') diff = num(y.amount) - num(x.amount);
  else if (sort === 'received') diff = num(y.received) - num(x.received);
  else if (sort === 'pending') diff = pendingOf(y) - pendingOf(x);
  else if (sort === 'rate') diff = progressOf(y) - progressOf(x);
  else if (sort === 'due') {
    const dx = x.dueDate ? String(x.dueDate) : '9999-12-31';
    const dy = y.dueDate ? String(y.dueDate) : '9999-12-31';
    diff = dx.localeCompare(dy);
  }
  return diff || a.index - b.index;
}

function filterSponsors(summary) {
  const items = Array.isArray(summary?.items) ? summary.items : [];
  const ranked = items
    .map((item, index) => ({ item, index }))
    .filter(({ item }) => {
      if (spoUI.status !== '全部' && item.status !== spoUI.status) return false;
      if (spoUI.type !== '全部' && item.type !== spoUI.type) return false;
      return matchesQuery(
        [item.name, item.contact, item.benefits, item.note].join(' '),
        spoUI.search,
      );
    });
  ranked.sort((a, b) => compareSponsors(a, b, spoUI.sort));
  return ranked.map(({ item }) => item);
}

function hasActiveFilter() {
  return spoUI.status !== '全部' || spoUI.type !== '全部' || spoUI.search.trim() !== '';
}

function countText(shown, total) {
  return `显示 ${shown} / ${total} 家`;
}

function sponsorStats(summary) {
  const items = Array.isArray(summary?.items) ? summary.items : [];
  const committed = num(summary?.committed);
  const received = num(summary?.received);
  const pending = Math.max(0, committed - received);
  const rate = clamp(Math.round(num(summary?.collectionRate)), 0, 100);
  const activeCount = num(summary?.activeCount);
  const negotiatingCount = num(summary?.negotiatingCount);
  const pendingItems = items.filter((item) => pendingOf(item) > 0);
  const types = SPO_TYPES.map((type) => {
    const list = items.filter((item) => item.type === type);
    return {
      type,
      count: list.length,
      amount: list.reduce((total, item) => total + num(item.amount), 0),
      received: list.reduce((total, item) => total + num(item.received), 0),
    };
  });
  return {
    items, committed, received, pending, rate, activeCount, negotiatingCount, pendingItems, types,
  };
}

function dueFlagHTML(item) {
  if (!item.dueDate || item.status === '已到账' || item.status === '已结束') return '';
  const days = daysUntil(item.dueDate);
  if (days === null) return '';
  if (days < 0) return `<span class="spo-due-flag danger">${icon('alert', 11)}逾期 ${Math.abs(days)} 天</span>`;
  if (days === 0) return `<span class="spo-due-flag warning">${icon('clock', 11)}今天截止</span>`;
  if (days <= 7) return `<span class="spo-due-flag warning">${icon('clock', 11)}${days} 天后截止</span>`;
  return '';
}

function sponsorSyncStatus(item, ctx) {
  if (!item || item.type !== '现金' || !(num(item.received) > 0)) return null;
  const id = String(item.id ?? '');
  const transactions = Array.isArray(ctx?.data?.transactions) ? ctx.data.transactions : [];
  const linked = transactions.find((txn) => txn && String(txn.id) === `spo-${id}`);
  if (!linked) {
    return { key: 'pending', label: '未同步', tone: 'warning', iconName: 'cloud' };
  }
  if (Math.abs(num(linked.amount) - num(item.received)) > 0.005) {
    return { key: 'mismatch', label: '金额不一致', tone: 'danger', iconName: 'alert' };
  }
  return { key: 'synced', label: '已同步', tone: 'success', iconName: 'cloudCheck' };
}

function syncBlockHTML(item, ctx) {
  const status = sponsorSyncStatus(item, ctx);
  if (!status) return '';
  const id = String(item.id ?? '');
  const title = status.key === 'synced'
    ? '重新同步到收入流水（按最新已到账金额覆盖）'
    : '调用同步到收入流水（确定性 ID spo-<id>，不会重复生成）';
  return `<div class="spo-sync is-${status.key}">
    <span class="spo-sync-badge ${escapeHTML(status.tone)}" title="关联收入流水 spo-${escapeHTML(id)}">${icon(status.iconName, 11)}${escapeHTML(status.label)}</span>
    <button type="button" class="btn subtle sm spo-sync-btn" data-spo-action="sync-txn" title="${escapeHTML(title)}">${icon('sync', 12)}同步到收入流水</button>
  </div>`;
}

/* --------------------------------------------------------------------------
   HTML 片段
   -------------------------------------------------------------------------- */

function headHTML() {
  return pageHead({
    eyebrow: 'PARTNERS',
    title: '赞助商汇总',
    subtitle: '把承诺、到账与权益回报放在同一本台账里，让每一笔赞助都有迹可循。',
    actions: `<button type="button" class="btn subtle" data-import-target="sponsors">${icon('upload', 15)}导入赞助商表格</button><button type="button" class="btn primary" data-spo-action="add">${icon('plus', 15)}新增赞助商</button>`,
  });
}

function emptyStateHTML() {
  return `<div class="card spo-empty">${emptyHTML({
    iconName: 'handshake',
    title: '还没有赞助商',
    text: '从洽谈、签约到到账与权益回报，把每一笔赞助的进展都记录在这里。',
    action: `<button type="button" class="btn primary" data-spo-action="add">${icon('plus', 15)}新增赞助商</button>`,
  })}</div>`;
}

function typeBadgeHTML(type) {
  const meta = typeMeta(type);
  return `<span class="badge spo-type-badge ${meta.cls}">${icon(meta.icon, 11)}${escapeHTML(type || '未分类')}</span>`;
}

function typeStatHTML(stat, total) {
  const meta = typeMeta(stat.type);
  const share = total > 0 ? clamp(Math.round((stat.amount / total) * 100), 0, 100) : 0;
  return `<div class="spo-type-stat ${meta.cls}">
    <div class="spo-type-head">
      <span class="spo-type-ico" aria-hidden="true">${icon(meta.icon, 14)}</span>
      <span class="spo-type-name">${escapeHTML(stat.type)}</span>
      <span class="spo-type-count">${stat.count} 家</span>
      <span class="spo-type-amount">${fmtMoney(stat.amount)}</span>
    </div>
    <div class="spo-type-track" aria-hidden="true"><i style="width:${share}%"></i></div>
    <div class="spo-type-foot">已到账 ${fmtMoney(stat.received)} · 金额占比 ${share}%</div>
  </div>`;
}

function heroHTML(summary) {
  const t = sponsorStats(summary);
  const tone = rateTone(t.rate);
  const pendingShare = Math.max(0, 100 - t.rate);
  const pendingCopy = t.pending > 0
    ? `，还有 <strong>${fmtMoney(t.pending)}</strong> 待回款`
    : '，承诺款项已全部到账';

  return `<section class="spo-hero card" aria-label="赞助回款总览">
    <div class="spo-hero-main">
      <div class="spo-hero-head">
        <span class="spo-hero-mark" aria-hidden="true">${icon('handshake', 22)}</span>
        <div class="spo-hero-heading">
          <div class="spo-hero-kicker">PARTNER LEDGER · ${t.items.length} 家赞助商</div>
          <h2 class="spo-hero-title">赞助回款总览</h2>
          <p class="spo-hero-sub">承诺 <strong>${fmtMoney(t.committed)}</strong>，已到账 <strong>${fmtMoney(t.received)}</strong>${pendingCopy}。</p>
        </div>
      </div>
      <div class="spo-money-grid">
        <div class="spo-money is-committed">
          <div class="spo-money-label">${icon('file', 13)}承诺总额</div>
          <div class="spo-money-value">${fmtMoney(t.committed)}</div>
          <div class="spo-money-sub">${t.items.length} 家赞助商 · 含现金 / 物资 / 技术</div>
        </div>
        <div class="spo-money is-received">
          <div class="spo-money-label">${icon('checkCircle', 13)}已到账</div>
          <div class="spo-money-value">${fmtMoney(t.received)}</div>
          <div class="spo-money-sub">占承诺总额 ${t.rate}%</div>
        </div>
        <div class="spo-money is-pending${t.pending > 0 ? '' : ' is-zero'}">
          <div class="spo-money-label">${icon('clock', 13)}待回款</div>
          <div class="spo-money-value">${fmtMoney(t.pending)}</div>
          <div class="spo-money-sub">${t.pendingItems.length ? `${t.pendingItems.length} 家待跟进` : '全部到账，无待回款'}</div>
        </div>
      </div>
      <div class="spo-stack">
        <div class="spo-stack-bar" role="img" aria-label="已到账 ${t.rate}%，待回款 ${pendingShare}%">
          <i class="received" style="width:${t.rate}%"></i>
        </div>
        <div class="spo-stack-legend">
          <span><i class="dot success"></i>已到账 ${t.rate}%</span>
          <span><i class="dot warning"></i>待回款 ${pendingShare}%</span>
          <span class="spo-stack-note">到账率 = 已到账 ÷ 承诺总额</span>
        </div>
      </div>
    </div>
    <aside class="spo-hero-side">
      <div class="spo-ring-wrap">${ringHTML(t.rate, { size: 132, tone, label: '整体到账率', ariaLabel: `整体到账率 ${t.rate}%` })}</div>
      <div class="spo-hcounts">
        <div class="spo-hcount" title="未结束的赞助合作（含洽谈中）">
          <span class="spo-hcount-label">合作中</span>
          <strong class="spo-hcount-val">${t.activeCount}<small>家</small></strong>
          <span class="spo-hcount-note">未结束合作</span>
        </div>
        <div class="spo-hcount is-negotiating">
          <span class="spo-hcount-label">洽谈中</span>
          <strong class="spo-hcount-val">${t.negotiatingCount}<small>家</small></strong>
          <span class="spo-hcount-note">待签约转化</span>
        </div>
      </div>
    </aside>
    <div class="spo-hero-types" aria-label="赞助类型构成">
      ${t.types.map((stat) => typeStatHTML(stat, t.committed)).join('')}
    </div>
  </section>`;
}

function chartsHTML(items) {
  const statusSlices = SPONSOR_STATUSES.map((status) => {
    const list = items.filter((it) => it.status === status);
    const tone = statusTone(status);
    const color = tone === 'success' ? 'var(--success)' : tone === 'amber' ? 'var(--warning)' : tone === 'violet' ? 'var(--violet)' : tone === 'warning' ? 'var(--amber)' : 'var(--text-3)';
    return { key: status, label: status, value: list.length, color, legendValue: `${list.length} 家` };
  });
  const top = [...items].sort((a, b) => num(b.amount) - num(a.amount)).slice(0, 7);
  const groups = top.map((it) => ({ key: String(it.id), label: String(it.name || '未命名').slice(0, 6) }));
  const series = [
    { key: 'amount', label: '承诺总额', color: 'var(--accent)', values: top.map((it) => num(it.amount)), format: (v) => fmtMoney(v) },
    { key: 'received', label: '已到账', color: 'var(--success)', values: top.map((it) => num(it.received)), format: (v) => fmtMoney(v) },
  ];
  const activeKey = spoUI.status === '全部' ? '' : spoUI.status;
  return `<section class="widget-grid" style="margin-bottom:12px" aria-label="赞助可视化分析">
    <article class="card pad viz-card" data-span="5">
      <div class="viz-card-head">
        <div><div class="card-title">${icon('pieChart', 15)}合作状态构成</div><div class="card-sub">点击扇区或图例筛选赞助商状态</div></div>
        <div class="segmented sm"><button type="button" class="seg-btn ${spoUI.chartMode === 'donut' ? 'active' : ''}" data-spo-chart="donut">环形</button><button type="button" class="seg-btn ${spoUI.chartMode === 'pie' ? 'active' : ''}" data-spo-chart="pie">饼图</button></div>
      </div>
      <div class="viz-split">
        <div class="viz-canvas">${donutSVG({ slices: statusSlices, mode: spoUI.chartMode, size: 170, centerValue: `${items.length}`, centerLabel: '赞助商', activeKey })}</div>
        ${legendHTML(statusSlices, { activeKey })}
      </div>
    </article>
    <article class="card pad viz-card" data-span="7">
      <div class="viz-card-head">
        <div><div class="card-title">${icon('barChart', 15)}承诺与到账对比</div><div class="card-sub">按承诺金额展示主要赞助商回款情况 · 点击柱体编辑</div></div>
        ${barsLegendHTML(series)}
      </div>
      ${barsSVG({ groups, series, axisFormat: (v) => v >= 1000 ? `${Math.round(v / 1000)}k` : String(Math.round(v)), compact: true, ariaLabel: '赞助商承诺与到账对比' })}
    </article>
  </section>`;
}

function toolsHTML(items, filtered) {
  const statuses = ['全部', ...SPONSOR_STATUSES];
  const statusChips = statuses.map((status) => {
    const n = status === '全部' ? items.length : items.filter((item) => item.status === status).length;
    const active = spoUI.status === status;
    const dot = status === '全部' ? '' : `<span class="dot ${statusTone(status)}"></span>`;
    return `<button type="button" class="chip spo-chip${active ? ' active' : ''}" data-spo-status="${escapeHTML(status)}" aria-pressed="${active}">${dot}${escapeHTML(status)}<span class="spo-chip-count">${n}</span></button>`;
  }).join('');
  const typeButtons = ['全部', ...SPO_TYPES].map((type) => `<button type="button" class="seg-btn${spoUI.type === type ? ' active' : ''}" data-spo-type="${escapeHTML(type)}" aria-pressed="${spoUI.type === type}">${escapeHTML(type)}</button>`).join('');
  const options = SPO_SORTS.map((option) => `<option value="${escapeHTML(option.value)}"${spoUI.sort === option.value ? ' selected' : ''}>${escapeHTML(option.label)}</option>`).join('');

  return `<div class="card spo-tools">
    <div class="spo-tools-row">
      <div class="search-field spo-search">
        ${icon('search', 15)}
        <input class="input" type="search" data-spo-search value="${escapeHTML(spoUI.search)}" placeholder="搜索赞助商、对接人或权益…" aria-label="搜索赞助商" autocomplete="off" spellcheck="false">
      </div>
      <div class="spo-type-filter">
        <span class="spo-filter-label">${icon('filter', 13)}类型</span>
        <div class="segmented spo-type-seg" role="group" aria-label="按赞助类型筛选">${typeButtons}</div>
      </div>
      <div class="spacer"></div>
      <label class="spo-sort">
        <span class="spo-sort-label">${icon('barChart', 14)}排序</span>
        <select class="select" data-spo-sort aria-label="赞助商排序方式">${options}</select>
      </label>
    </div>
    <div class="spo-tools-row spo-tools-row-2">
      <div class="spo-chips" role="group" aria-label="按合作状态筛选">${statusChips}</div>
      <div class="spo-tools-meta">
        <span class="spo-count" data-spo-count aria-live="polite">${countText(filtered.length, items.length)}</span>
        <button type="button" class="link-btn spo-clear" data-spo-action="clear-filters"${hasActiveFilter() ? '' : ' hidden'}>${icon('rotate', 12)}清除筛选</button>
      </div>
    </div>
  </div>`;
}

function cardHTML(item, ctx) {
  const id = String(item.id ?? '');
  const name = String(item.name ?? '').trim() || '未命名赞助商';
  const type = String(item.type ?? '').trim() || '未分类';
  const status = String(item.status ?? '').trim() || '未设置';
  const meta = typeMeta(type);
  const amount = num(item.amount);
  const received = num(item.received);
  const pending = pendingOf(item);
  const progress = progressOf(item);
  const tone = progressTone(item, progress);
  const benefits = splitList(item.benefits);
  const contact = String(item.contact ?? '').trim();
  const note = String(item.note ?? '').trim();
  const signed = item.signedAt ? fmtDate(item.signedAt, { year: true }) : '未签约';
  const due = item.dueDate ? fmtDate(item.dueDate, { year: true }) : '未设置';
  const flag = dueFlagHTML(item);

  const benefitsHTML = benefits.length
    ? benefits.map((benefit) => `<span class="spo-benefit">${icon('check', 11)}${escapeHTML(benefit)}</span>`).join('')
    : '<span class="spo-missing">暂未约定权益回报</span>';

  return `<article class="card spo-card interactive${status === '部分到账' ? ' is-partial' : ''}" data-spo-id="${escapeHTML(id)}" aria-label="${escapeHTML(name)}">
    <header class="spo-card-head">
      <div class="spo-id">
        <span class="spo-mark ${meta.cls}" aria-hidden="true">${icon(meta.icon, 19)}</span>
        <div class="spo-id-main">
          <h3 class="spo-name">${escapeHTML(name)}</h3>
          <div class="spo-badges">${typeBadgeHTML(type)}${statusBadge(status)}</div>
        </div>
      </div>
      <div class="spo-actions">
        <button type="button" class="icon-btn sm spo-icon-btn" data-spo-action="edit" title="编辑" aria-label="编辑 ${escapeHTML(name)}">${icon('edit', 15)}</button>
        <button type="button" class="icon-btn sm spo-icon-btn danger" data-spo-action="delete" title="删除" aria-label="删除 ${escapeHTML(name)}">${icon('trash', 15)}</button>
      </div>
    </header>

    <div class="spo-contact">
      ${contact
    ? `<span class="spo-contact-item">${icon('users', 13)}<span class="spo-contact-label">对接人</span><strong>${escapeHTML(contact)}</strong></span>`
    : `<span class="spo-contact-item is-empty">${icon('users', 13)}<span>未登记对接人</span></span>`}
    </div>

    <div class="spo-ledger">
      <div class="spo-ledger-col">
        <span class="spo-ledger-label">承诺金额</span>
        <strong class="spo-ledger-value">${fmtMoney(amount)}</strong>
      </div>
      <div class="spo-ledger-col is-received${received > 0 ? ' has-received' : ''}">
        <span class="spo-ledger-label">已到账</span>
        <strong class="spo-ledger-value">${fmtMoney(received)}</strong>
      </div>
      <div class="spo-ledger-col is-pending${pending > 0 ? ' has-pending' : ''}">
        <span class="spo-ledger-label">待回款</span>
        <strong class="spo-ledger-value">${fmtMoney(pending)}</strong>
      </div>
    </div>

    <div class="spo-progress">
      <div class="spo-progress-head">
        <span class="spo-progress-label">${icon('trendingUp', 12)}回款进度</span>
        <strong class="spo-progress-val${tone ? ` ${tone}` : ''}">${progress}%</strong>
      </div>
      ${progressHTML(progress, { tone, size: 'thick', label: `${name} 回款进度 ${progress}%` })}
    </div>

    <div class="spo-benefits">
      <div class="spo-block-label">${icon('sparkles', 12)}<span>权益回报</span></div>
      <div class="spo-benefit-tags">${benefitsHTML}</div>
    </div>

    <div class="spo-dates">
      <span class="spo-date">${icon('calendar', 12)}<span class="spo-date-label">签约</span><span class="spo-date-value">${escapeHTML(signed)}</span></span>
      <span class="spo-date">${icon('flag', 12)}<span class="spo-date-label">截止</span><span class="spo-date-value">${escapeHTML(due)}</span>${flag}</span>
    </div>

    ${syncBlockHTML(item, ctx)}

    <div class="spo-note${note ? '' : ' is-empty'}">
      ${icon('file', 13)}
      <span class="spo-note-text"${note ? ` title="${escapeHTML(note)}"` : ''}>${note ? escapeHTML(note) : '暂无备注'}</span>
    </div>
  </article>`;
}

function followupHTML(items) {
  const pendingItems = items
    .filter((item) => pendingOf(item) > 0)
    .sort((a, b) => {
      const da = a.dueDate ? String(a.dueDate) : '9999-12-31';
      const db = b.dueDate ? String(b.dueDate) : '9999-12-31';
      return da.localeCompare(db) || pendingOf(b) - pendingOf(a);
    });

  if (!pendingItems.length) {
    return `<section class="card spo-followup is-clear" aria-label="回款跟进">
      <div class="spo-followup-head">
        <div class="card-title">${icon('checkCircle', 16)}回款跟进</div>
        <span class="badge success">${icon('check', 11)}当前无待回款</span>
      </div>
      <p class="spo-followup-empty">当前筛选范围内的承诺款项已全部到账。</p>
    </section>`;
  }

  const pendingTotal = pendingItems.reduce((total, item) => total + pendingOf(item), 0);
  const rows = pendingItems.map((item) => {
    const id = String(item.id ?? '');
    const name = String(item.name ?? '').trim() || '未命名赞助商';
    const type = String(item.type ?? '').trim() || '未分类';
    const meta = typeMeta(type);
    const due = item.dueDate ? fmtDate(item.dueDate, { year: true }) : '未设置';
    return `<li class="spo-followup-item" data-spo-id="${escapeHTML(id)}">
      <span class="spo-followup-mark ${meta.cls}" aria-hidden="true">${icon(meta.icon, 15)}</span>
      <div class="spo-followup-main">
        <div class="spo-followup-name">${escapeHTML(name)}${statusBadge(item.status || '未设置')}</div>
        <div class="spo-followup-sub">${icon('calendar', 11)}<span>截止 ${escapeHTML(due)}</span>${dueFlagHTML(item)}</div>
      </div>
      <div class="spo-followup-amt"><strong>${fmtMoney(pendingOf(item))}</strong><span>待回款</span></div>
      <button type="button" class="btn sm subtle spo-followup-btn" data-spo-action="edit" aria-label="跟进 ${escapeHTML(name)}">${icon('edit', 13)}跟进</button>
    </li>`;
  }).join('');

  return `<section class="card spo-followup" aria-label="回款跟进">
    <div class="spo-followup-head">
      <div>
        <div class="card-title">${icon('clock', 16)}回款跟进</div>
        <div class="card-sub">按截止日期从近到远 · ${pendingItems.length} 家待跟进 · 合计 ${fmtMoney(pendingTotal)}</div>
      </div>
      <span class="badge warning">${icon('clock', 11)}${pendingItems.length} 家待回款</span>
    </div>
    <ul class="spo-followup-list">${rows}</ul>
  </section>`;
}

function resultsHTML(filtered, ctx) {
  if (!filtered.length) {
    return `<div class="card spo-noresult">${emptyHTML({
      iconName: 'search',
      title: '没有符合条件的赞助商',
      text: '换个关键词，或清除筛选条件后再看看。',
      action: `<button type="button" class="btn subtle" data-spo-action="clear-filters">${icon('rotate', 14)}清除筛选</button>`,
    })}</div>`;
  }
  return `<div class="spo-grid">${filtered.map((item) => cardHTML(item, ctx)).join('')}</div>${followupHTML(filtered)}`;
}

function focusBy(container, selector, key, value) {
  const target = Array.from(container.querySelectorAll(selector)).find((node) => node.dataset[key] === value);
  if (target) target.focus({ preventScroll: true });
}

/* --------------------------------------------------------------------------
   Page render
   -------------------------------------------------------------------------- */

export async function render(root, ctx) {
  const getSummary = () => ctx?.summary?.sponsors || {};
  const allItems = () => {
    const list = getSummary().items;
    return Array.isArray(list) ? list : [];
  };

  const paintResults = () => {
    const items = allItems();
    const filtered = filterSponsors(getSummary());
    const box = root.querySelector('[data-spo-results]');
    if (!box) return;
    box.innerHTML = resultsHTML(filtered, ctx);
    const count = root.querySelector('[data-spo-count]');
    if (count) count.textContent = countText(filtered.length, items.length);
    const clear = root.querySelector('[data-spo-action="clear-filters"]');
    if (clear) clear.hidden = !hasActiveFilter();
  };

  const paintAll = () => {
    const summary = getSummary();
    const items = allItems();
    if (!items.length) {
      root.innerHTML = `${headHTML()}${emptyStateHTML()}`;
      return;
    }
    const filtered = filterSponsors(summary);
    root.innerHTML = [
      headHTML(),
      heroHTML(summary),
      chartsHTML(items),
      toolsHTML(items, filtered),
      `<div data-spo-results>${resultsHTML(filtered, ctx)}</div>`,
    ].join('');
  };

  const handleDelete = async (id) => {
    const item = allItems().find((entry) => String(entry.id) === String(id));
    if (!item) return;
    const name = String(item.name ?? '').trim() || '未命名赞助商';
    const ok = await confirmDialog({
      title: '删除赞助商',
      subtitle: '该操作不可撤销',
      iconName: 'trash',
      message: `确定删除「${name}」吗？它的承诺金额、回款进度与权益记录都会一并移除。`,
      confirmText: '删除赞助商',
      cancelText: '再想想',
    });
    if (!ok) return;
    try {
      await deleteRecord('sponsors', id);
      toast(`已删除「${name}」`, 'success');
    } catch (error) {
      toast(error?.message || '删除失败，请稍后再试', 'error');
    }
  };

  const handleSync = async (id, button) => {
    const raw = (ctx?.data?.sponsors || []).find((entry) => String(entry?.id) === String(id));
    if (!raw) {
      toast('赞助商不存在或已被删除', 'warning');
      return;
    }
    if (button instanceof HTMLButtonElement) {
      if (button.disabled) return;
      button.disabled = true;
      button.classList.add('is-loading');
    }
    try {
      await syncSponsorTransaction({ ...raw });
      const name = String(raw.name ?? '').trim() || '未命名赞助商';
      toast(`已将「${name}」同步到收入流水`, 'success');
    } catch (error) {
      if (button instanceof HTMLButtonElement && button.isConnected) {
        button.disabled = false;
        button.classList.remove('is-loading');
      }
      toast(error?.message || '同步失败，请稍后再试', 'error');
    }
  };

  const onClick = (event) => {
    const el = event.target instanceof Element
      ? event.target.closest('[data-spo-action], [data-spo-status], [data-spo-type], [data-spo-chart]')
      : null;
    if (!el || !root.contains(el)) return;

    if (el.dataset.spoChart !== undefined) {
      spoUI.chartMode = el.dataset.spoChart === 'pie' ? 'pie' : 'donut';
      paintAll();
      return;
    }

    if (el.dataset.spoStatus !== undefined) {
      const next = el.dataset.spoStatus;
      if (next === spoUI.status) return;
      spoUI.status = next;
      paintAll();
      focusBy(root, '[data-spo-status]', 'spoStatus', next);
      return;
    }

    if (el.dataset.spoType !== undefined) {
      const next = el.dataset.spoType;
      if (next === spoUI.type) return;
      spoUI.type = next;
      paintAll();
      focusBy(root, '[data-spo-type]', 'spoType', next);
      return;
    }

    const action = el.dataset.spoAction;
    if (action === 'add') {
      openRecordForm('sponsors');
      return;
    }
    if (action === 'clear-filters') {
      spoUI.search = '';
      spoUI.status = '全部';
      spoUI.type = '全部';
      paintAll();
      root.querySelector('[data-spo-search]')?.focus();
      return;
    }

    const holder = el.closest('[data-spo-id]');
    const id = holder?.dataset.spoId;
    if (!id) return;
    if (action === 'edit') openRecordForm('sponsors', { id });
    else if (action === 'delete') void handleDelete(id);
    else if (action === 'sync-txn') void handleSync(id, el);
  };

  const onInput = (event) => {
    const input = event.target;
    if (!(input instanceof HTMLInputElement) || !input.matches('[data-spo-search]')) return;
    if (spoUI.search === input.value) return;
    spoUI.search = input.value;
    paintResults();
  };

  const onChange = (event) => {
    const select = event.target;
    if (select instanceof HTMLSelectElement && select.matches('[data-spo-sort]')) {
      spoUI.sort = select.value;
      paintResults();
    }
  };

  const onKeydown = (event) => {
    const input = event.target;
    if (event.key === 'Escape' && input instanceof HTMLInputElement && input.matches('[data-spo-search]') && input.value) {
      event.preventDefault();
      input.value = '';
      spoUI.search = '';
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
        openRecordForm('sponsors', { id: key });
      } else {
        spoUI.status = spoUI.status === key ? '全部' : key;
        paintAll();
      }
    },
  });

  paintAll();

  /* 自动刷新重渲染时，如果搜索框正处于输入状态，恢复焦点与光标 */
  if (spoUI.pendingFocus) {
    const { start, end } = spoUI.pendingFocus;
    spoUI.pendingFocus = null;
    const input = root.querySelector('[data-spo-search]');
    if (input) {
      input.focus({ preventScroll: true });
      try {
        if (Number.isInteger(start) && Number.isInteger(end)) input.setSelectionRange(start, end);
      } catch (_) { /* ignore */ }
    }
  }

  return () => {
    unbindCharts();
    root.removeEventListener('click', onClick);
    root.removeEventListener('input', onInput);
    root.removeEventListener('change', onChange);
    root.removeEventListener('keydown', onKeydown);
    const active = document.activeElement;
    if (active && typeof active.matches === 'function' && active.matches('[data-spo-search]')) {
      let start = null;
      let end = null;
      try {
        start = active.selectionStart;
        end = active.selectionEnd;
      } catch (_) { /* ignore */ }
      spoUI.pendingFocus = { start, end };
    }
  };
}
