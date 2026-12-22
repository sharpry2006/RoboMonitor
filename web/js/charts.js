/**
 * web/js/charts.js — 零依赖纯函数 SVG 可视化组件库
 * 仅输出 SVG / HTML 字符串，支持主题 CSS 变量、严格 CSP 与键盘/指针事件委托。
 */
import { escapeHTML, num } from './utils.js';

const TAU = Math.PI * 2;
const DEFAULT_PALETTE = [
  'var(--cat-mechanical)',
  'var(--cat-electrical)',
  'var(--cat-algorithm)',
  'var(--cat-hardware)',
  'var(--cat-operations)',
  'var(--accent)',
  'var(--success)',
  'var(--warning)',
  'var(--danger)',
];

function clampNum(value, min, max) {
  const n = Number(value);
  if (!Number.isFinite(n)) return min;
  return Math.min(max, Math.max(min, n));
}

function decimalsForStep(step) {
  if (!Number.isFinite(step) || step <= 0) return 0;
  let decimals = 0;
  let scaled = step;
  while (decimals < 8 && Math.abs(scaled - Math.round(scaled)) > 1e-9) {
    scaled *= 10;
    decimals += 1;
  }
  return decimals;
}

function formatTick(value, decimals) {
  if (!Number.isFinite(value)) return '0';
  if (!decimals) return String(Math.round(value));
  return value.toFixed(decimals).replace(/\.?0+$/, '');
}

function integerStep(maxRaw) {
  let fallback = 1;
  for (let exp = 0; exp <= 15; exp += 1) {
    for (const multiplier of [1, 2, 5]) {
      const candidate = multiplier * 10 ** exp;
      fallback = candidate;
      if (Math.ceil(maxRaw / candidate) <= 5) return candidate;
    }
  }
  return fallback;
}

function niceScale(maxRaw, fixedMax, allIntegers) {
  if (fixedMax) {
    const maxVal = Number(fixedMax);
    const step = maxVal / 4;
    return { maxVal, ticks: 4, step, decimals: decimalsForStep(step) };
  }
  if (!(maxRaw > 0)) return { maxVal: 4, ticks: 4, step: 1, decimals: 0 };
  if (allIntegers) {
    const step = integerStep(maxRaw);
    const ticks = Math.max(1, Math.ceil(maxRaw / step));
    return { maxVal: ticks * step, ticks, step, decimals: 0 };
  }
  const magnitude = Math.pow(10, Math.floor(Math.log10(maxRaw)));
  const scaled = maxRaw / magnitude;
  const stepPerTick = [0.25, 0.5, 0.6, 0.75, 1, 1.25, 1.5, 2, 2.5].find((s) => scaled <= s * 4) || 2.5;
  const ticks = 4;
  const step = stepPerTick * magnitude;
  return { maxVal: step * ticks, ticks, step, decimals: decimalsForStep(step) };
}

function barTopPath(x, y, w, h, r) {
  const rad = Math.min(r, w / 2, h);
  if (rad <= 0.4) return `M ${x.toFixed(1)} ${(y + h).toFixed(1)} V ${y.toFixed(1)} H ${(x + w).toFixed(1)} V ${(y + h).toFixed(1)} Z`;
  return `M ${x.toFixed(1)} ${(y + h).toFixed(1)} V ${(y + rad).toFixed(1)} Q ${x.toFixed(1)} ${y.toFixed(1)} ${(x + rad).toFixed(1)} ${y.toFixed(1)} H ${(x + w - rad).toFixed(1)} Q ${(x + w).toFixed(1)} ${y.toFixed(1)} ${(x + w).toFixed(1)} ${(y + rad).toFixed(1)} V ${(y + h).toFixed(1)} Z`;
}

function arcPath(cx, cy, rOuter, rInner, a0, a1) {
  const pt = (r, a) => [cx + r * Math.cos(a), cy + r * Math.sin(a)];
  const [x0, y0] = pt(rOuter, a0);
  const [x1, y1] = pt(rOuter, a1);
  const large = (a1 - a0) > Math.PI ? 1 : 0;
  if (rInner <= 0.01) {
    return `M ${cx} ${cy} L ${x0.toFixed(2)} ${y0.toFixed(2)} A ${rOuter} ${rOuter} 0 ${large} 1 ${x1.toFixed(2)} ${y1.toFixed(2)} Z`;
  }
  const [x2, y2] = pt(rInner, a1);
  const [x3, y3] = pt(rInner, a0);
  return `M ${x0.toFixed(2)} ${y0.toFixed(2)} A ${rOuter} ${rOuter} 0 ${large} 1 ${x1.toFixed(2)} ${y1.toFixed(2)} L ${x2.toFixed(2)} ${y2.toFixed(2)} A ${rInner} ${rInner} 0 ${large} 0 ${x3.toFixed(2)} ${y3.toFixed(2)} Z`;
}

/**
 * 归一化切片：过滤 <=0、按需合并超出 maxSlices 的长尾项为「其他」。
 */
export function normalizeSlices(rawSlices = [], maxSlices = 6) {
  const positive = (Array.isArray(rawSlices) ? rawSlices : [])
    .filter((s) => s && num(s.value) > 0)
    .map((s, idx) => ({
      key: String(s.key ?? idx),
      label: String(s.label ?? `项 ${idx + 1}`),
      value: num(s.value),
      color: s.color || DEFAULT_PALETTE[idx % DEFAULT_PALETTE.length],
      legendValue: s.legendValue,
      tip: s.tip,
      ariaLabel: s.ariaLabel,
      isOther: false,
    }));
  if (!positive.length) return [];
  if (maxSlices > 1 && positive.length > maxSlices) {
    const head = positive.slice(0, maxSlices - 1);
    const tail = positive.slice(maxSlices - 1);
    const otherSum = tail.reduce((acc, item) => acc + item.value, 0);
    head.push({
      key: '__other__',
      label: '其他',
      value: otherSum,
      color: 'var(--text-3)',
      legendValue: tail[0]?.legendValue && typeof tail[0].legendValue === 'string' && tail[0].legendValue.startsWith('¥')
        ? `¥${Math.round(otherSum).toLocaleString('zh-CN')}`
        : String(Math.round(otherSum * 100) / 100),
      tip: `其他（${tail.length} 项合并）|${Math.round(otherSum * 100) / 100}`,
      ariaLabel: `其他 ${tail.length} 项`,
      isOther: true,
    });
    return head;
  }
  return positive;
}

/**
 * 环形图 / 饼图 SVG。mode='pie' 时内径为 0 且不绘制中心汇总文本。
 */
export function donutSVG(opts = {}) {
  const maxSlices = opts.maxSlices === undefined ? 6 : Number(opts.maxSlices);
  const slices = normalizeSlices(opts.slices, maxSlices);
  const total = slices.reduce((acc, s) => acc + s.value, 0);
  const size = Number(opts.size) || 200;
  if (!slices.length || total <= 0) {
    return `<div class="viz-empty">${escapeHTML(opts.emptyText || '暂无数据')}</div>`;
  }
  const mode = opts.mode === 'pie' ? 'pie' : 'donut';
  const cx = size / 2;
  const cy = size / 2;
  const rOuter = size * 0.43;
  const thickness = Number(opts.thickness) || Math.max(10, Math.round(size * 0.115));
  const rInner = mode === 'pie' ? 0 : Math.max(2, rOuter - thickness);
  const interactive = opts.interactive !== false;

  let cursor = -Math.PI / 2;
  let paths = '';
  for (const s of slices) {
    const frac = s.value / total;
    const pct = Math.round(frac * 100);
    const a0 = cursor;
    const rawA1 = cursor + frac * TAU;
    const a1 = frac >= 0.9999 ? a0 + TAU - 0.001 : rawA1;
    cursor = rawA1;
    const isDim = opts.activeKey && opts.activeKey !== s.key ? ' is-dim' : '';
    const isActive = opts.activeKey === s.key ? ' is-active' : '';
    const valText = s.legendValue !== undefined ? String(s.legendValue) : String(Math.round(s.value * 100) / 100);
    const tip = s.tip || `${s.label}|${valText} · ${pct}%`;
    const attrs = interactive && !s.isOther
      ? ` data-viz-key="${escapeHTML(s.key)}" data-slice-key="${escapeHTML(s.key)}" tabindex="0" role="button"`
      : '';
    paths += `<g class="viz-slice${isDim}${isActive}"${attrs} aria-label="${escapeHTML(s.ariaLabel || `${s.label} ${pct}%`)}" data-tip="${escapeHTML(tip)}"><path d="${arcPath(cx, cy, rOuter, rInner, a0, a1)}" fill="${escapeHTML(s.color)}" stroke="var(--surface-2)" stroke-width="1.5" stroke-linejoin="round"></path></g>`;
  }

  let center = '';
  if (mode !== 'pie' && opts.centerValue !== undefined && opts.centerValue !== null && opts.centerValue !== '') {
    const fs = Math.round(size * 0.14);
    const fsSub = Math.max(9.5, Math.round(size * 0.056));
    const baseY = opts.centerLabel ? cy + fs * 0.12 : cy + fs * 0.32;
    center = `<text x="${cx}" y="${baseY.toFixed(1)}" text-anchor="middle" font-size="${fs}" font-weight="680" letter-spacing="-0.03em" fill="var(--text)" style="font-family:var(--font-display)">${escapeHTML(opts.centerValue)}</text>`;
    if (opts.centerLabel) {
      center += `<text x="${cx}" y="${(baseY + fsSub + 6).toFixed(1)}" text-anchor="middle" font-size="${fsSub}" fill="var(--text-3)">${escapeHTML(opts.centerLabel)}</text>`;
    }
  }

  return `<svg class="viz-svg viz-donut" viewBox="0 0 ${size} ${size}" role="img" aria-label="${escapeHTML(opts.ariaLabel || (mode === 'pie' ? '饼图' : '环形图'))}" width="100%">${paths}${center}</svg>`;
}

/**
 * 扁平图例列表。
 */
export function legendHTML(slices = [], opts = {}) {
  const normalized = normalizeSlices(slices, opts.maxSlices === undefined ? 6 : Number(opts.maxSlices));
  if (!normalized.length) return '';
  const interactive = opts.interactive !== false;
  const activeKey = opts.activeKey || '';
  const total = normalized.reduce((acc, s) => acc + s.value, 0);
  return `<div class="viz-legend">${normalized.map((s) => {
    const pct = total > 0 ? Math.round((s.value / total) * 100) : 0;
    const val = s.legendValue !== undefined ? s.legendValue : `${pct}%`;
    const inner = `<span class="viz-swatch" style="background:${escapeHTML(s.color)}"></span><span class="viz-legend-label">${escapeHTML(s.label)}</span><span class="viz-legend-value">${escapeHTML(val)}</span>`;
    if (interactive && !s.isOther) {
      return `<button type="button" class="viz-legend-item${activeKey === s.key ? ' is-active' : ''}" data-viz-key="${escapeHTML(s.key)}" data-legend-key="${escapeHTML(s.key)}" aria-pressed="${activeKey === s.key}">${inner}</button>`;
    }
    return `<div class="viz-legend-item">${inner}</div>`;
  }).join('')}</div>`;
}

export function barsLegendHTML(series = []) {
  if (!Array.isArray(series) || !series.length) return '';
  return `<div class="viz-legend-inline">${series.map((s) => `<span class="viz-legend-inline-item"><span class="viz-swatch" style="background:${escapeHTML(s.color)}"></span>${escapeHTML(s.label)}</span>`).join('')}</div>`;
}

/**
 * 分组对比柱状图 SVG（零基线、1-3 系列、<=10 组）。
 */
export function barsSVG(opts = {}) {
  const groups = Array.isArray(opts.groups) ? opts.groups : [];
  const series = (Array.isArray(opts.series) ? opts.series : []).filter((s) => Array.isArray(s.values) && s.values.length);
  if (!groups.length || !series.length) {
    return `<div class="viz-empty">${escapeHTML(opts.emptyText || '暂无对比数据')}</div>`;
  }
  const compact = Boolean(opts.compact);
  const W = compact ? 440 : 540;
  const H = compact ? 186 : 224;
  const ml = opts.marginLeft || 44;
  const mr = 12;
  const mt = 12;
  const mb = 32;
  const plotW = W - ml - mr;
  const plotH = H - mt - mb;
  const allVals = series.flatMap((s) => s.values.map((v) => Math.max(0, num(v))));
  const maxRaw = Math.max(1, ...allVals);
  const allIntegers = allVals.every((v) => Number.isInteger(v));
  const { maxVal, ticks, step, decimals } = niceScale(maxRaw, opts.fixedMax, allIntegers);
  const gW = plotW / groups.length;
  const nSeries = series.length;
  const gap = nSeries > 2 ? 3 : 5;
  const barW = Math.max(5, Math.min(20, (gW - 14 - gap * (nSeries - 1)) / nSeries));
  const clusterW = nSeries * barW + gap * (nSeries - 1);
  const interactive = opts.interactive !== false;

  let out = '';
  for (let t = 0; t <= ticks; t += 1) {
    const val = step * t;
    const y = mt + plotH - (plotH * t) / ticks;
    const label = typeof opts.axisFormat === 'function' ? opts.axisFormat(val) : formatTick(val, decimals);
    const dash = t === 0 ? '' : ' stroke-dasharray="3 4"';
    out += `<line x1="${ml}" y1="${y.toFixed(1)}" x2="${W - mr}" y2="${y.toFixed(1)}" stroke="${t === 0 ? 'var(--stroke-strong)' : 'var(--grid-line)'}" stroke-width="1"${dash}></line>`;
    out += `<text x="${ml - 8}" y="${(y + 3.5).toFixed(1)}" text-anchor="end" font-size="10" fill="var(--text-3)">${escapeHTML(label)}</text>`;
  }

  groups.forEach((g, i) => {
    const gx = ml + i * gW;
    const startX = gx + (gW - clusterW) / 2;
    const key = String(g.key ?? i);
    const label = String(g.label ?? key);
    series.forEach((s, j) => {
      const v = Math.max(0, num(s.values[i]));
      const h = (plotH * v) / maxVal;
      const x = startX + j * (barW + gap);
      const y = mt + plotH - h;
      const isDim = opts.activeKey && opts.activeKey !== key ? ' is-dim' : '';
      const isActive = opts.activeKey === key ? ' is-active' : '';
      const fmt = typeof s.format === 'function' ? s.format(v, g) : String(Math.round(v * 100) / 100);
      const tip = `${label} · ${s.label}|${fmt}`;
      const attrs = interactive
        ? ` data-viz-key="${escapeHTML(key)}" data-bar-key="${escapeHTML(key)}" data-series-key="${escapeHTML(s.key || j)}" tabindex="0" role="button"`
        : '';
      if (v > 0) {
        out += `<path class="viz-bar${isDim}${isActive}"${attrs} aria-label="${escapeHTML(`${label} ${s.label} ${fmt}`)}" data-tip="${escapeHTML(tip)}" d="${barTopPath(x, y, barW, Math.max(1.5, h), 3.5)}" fill="${escapeHTML(s.color || DEFAULT_PALETTE[j % DEFAULT_PALETTE.length])}"></path>`;
      }
    });
    const shortLabel = label.length > 6 ? `${label.slice(0, 5)}…` : label;
    out += `<text x="${(gx + gW / 2).toFixed(1)}" y="${H - 11}" text-anchor="middle" font-size="10" fill="${opts.activeKey === key ? 'var(--accent)' : 'var(--text-2)'}" font-weight="${opts.activeKey === key ? '650' : '500'}">${escapeHTML(shortLabel)}</text>`;
  });

  return `<svg class="viz-svg viz-bars" viewBox="0 0 ${W} ${H}" role="img" aria-label="${escapeHTML(opts.ariaLabel || '分组柱状图')}" width="100%">${out}</svg>`;
}

/**
 * 雷达图 SVG（默认 5 轴、可选第二组对比数据 + 目标虚线）。
 */
export function radarSVG(opts = {}) {
  const axes = Array.isArray(opts.axes || opts.groups) ? (opts.axes || opts.groups) : [];
  if (axes.length < 3) {
    return `<div class="viz-empty">${escapeHTML(opts.emptyText || '维度不足，无法绘制雷达图')}</div>`;
  }
  const compact = Boolean(opts.compact);
  const W = compact ? 320 : 360;
  const H = compact ? 226 : 272;
  const cx = W / 2;
  const cy = compact ? 108 : 132;
  const R = compact ? 62 : 84;
  const labelR = compact ? 86 : 114;
  const n = axes.length;
  const interactive = opts.interactive !== false;
  const angleAt = (i) => -Math.PI / 2 + (TAU * i) / n;
  const point = (i, value) => {
    const a = angleAt(i);
    const r = R * (clampNum(value, 0, 100) / 100);
    return [cx + Math.cos(a) * r, cy + Math.sin(a) * r];
  };
  const polygon = (vals) => vals.map((v, i) => point(i, v).map((x) => x.toFixed(1)).join(',')).join(' ');

  let out = '';
  for (const lv of [25, 50, 75, 100]) {
    out += `<polygon points="${polygon(axes.map(() => lv))}" fill="none" stroke="var(--grid-line)" stroke-width="1"></polygon>`;
  }
  axes.forEach((_, i) => {
    const [x, y] = point(i, 100);
    out += `<line x1="${cx}" y1="${cy}" x2="${x.toFixed(1)}" y2="${y.toFixed(1)}" stroke="var(--grid-line)" stroke-width="1"></line>`;
  });

  if (opts.target !== null && opts.target !== false) {
    const target = Number.isFinite(Number(opts.target)) ? clampNum(opts.target, 0, 100) : 85;
    out += `<polygon points="${polygon(axes.map(() => target))}" fill="none" stroke="var(--text-3)" stroke-width="1.3" stroke-dasharray="4 4" opacity="0.72"></polygon>`;
  }

  if (Array.isArray(opts.compareValues) && opts.compareValues.length === n) {
    out += `<polygon points="${polygon(opts.compareValues)}" fill="var(--violet-soft)" stroke="var(--violet)" stroke-width="1.8" stroke-linejoin="round"></polygon>`;
  }

  out += `<polygon points="${polygon(axes.map((a) => num(a.value)))}" fill="var(--accent-soft)" stroke="var(--accent)" stroke-width="2" stroke-linejoin="round"></polygon>`;

  const targetVal = Number.isFinite(Number(opts.target)) ? Number(opts.target) : null;
  axes.forEach((g, i) => {
    const val = clampNum(g.value, 0, 100);
    const a = angleAt(i);
    const cos = Math.cos(a);
    const lx = cx + Math.cos(a) * labelR;
    const ly = cy + Math.sin(a) * labelR;
    const anchor = cos > 0.25 ? 'start' : cos < -0.25 ? 'end' : 'middle';
    const baseY = (cos > 0.25 || cos < -0.25) ? ly + 4 : (Math.sin(a) < 0 ? ly - 4 : ly + 10);
    const fs = compact ? 10 : 11;
    const key = String(g.key ?? i);
    const label = String(g.label ?? key);
    out += `<text x="${lx.toFixed(1)}" y="${baseY.toFixed(1)}" text-anchor="${anchor}" font-size="${fs}" font-weight="600" fill="${opts.activeKey === key ? 'var(--accent)' : 'var(--text-2)'}">${escapeHTML(label)}</text>`;
    out += `<text x="${lx.toFixed(1)}" y="${(baseY + (compact ? 11 : 12)).toFixed(1)}" text-anchor="${anchor}" font-size="${compact ? 9 : 9.5}" fill="var(--text-3)">${val}%</text>`;

    const [px, py] = point(i, val);
    const isActive = opts.activeKey === key ? ' is-active' : '';
    const gap = targetVal !== null ? val - targetVal : null;
    const subTip = gap !== null ? `目标 ${targetVal}% · 差距 ${gap >= 0 ? '+' : ''}${gap}` : `${val}%`;
    const tip = g.tip || `${label} · ${val}%|${subTip}`;
    const attrs = interactive
      ? ` data-viz-key="${escapeHTML(key)}" data-radar-key="${escapeHTML(key)}" tabindex="0" role="button"`
      : '';
    out += `<g class="viz-point${isActive}"${attrs} aria-label="${escapeHTML(`${label} ${val}%`)}" data-tip="${escapeHTML(tip)}"><circle class="viz-hit" cx="${px.toFixed(1)}" cy="${py.toFixed(1)}" r="11" fill="transparent" pointer-events="all"></circle><circle class="pt-dot" cx="${px.toFixed(1)}" cy="${py.toFixed(1)}" r="4" fill="${escapeHTML(g.color || 'var(--accent)')}" stroke="var(--surface-2)" stroke-width="2"></circle></g>`;
  });

  return `<svg class="viz-svg viz-radar" viewBox="0 0 ${W} ${H}" role="img" aria-label="${escapeHTML(opts.ariaLabel || '五维雷达图')}" width="100%">${out}</svg>`;
}

/**
 * 为容器绑定单一 tooltip 与 [data-viz-key] 点击/键盘委托。
 */
export function bindChartInteractions(container, { onSelect } = {}) {
  if (!container) return () => {};
  let tipEl = document.getElementById('viz-tip');
  if (!tipEl && typeof document !== 'undefined') {
    tipEl = document.createElement('div');
    tipEl.id = 'viz-tip';
    tipEl.className = 'viz-tip';
    tipEl.setAttribute('role', 'tooltip');
    tipEl.hidden = true;
    document.body.append(tipEl);
  }

  const showTip = (target, clientX, clientY) => {
    if (!tipEl) return;
    const raw = target?.getAttribute('data-tip');
    if (!raw) {
      tipEl.hidden = true;
      return;
    }
    const [head, body] = raw.split('|');
    tipEl.innerHTML = `<div class="viz-tip-head">${escapeHTML(head)}</div>${body ? `<div class="viz-tip-body">${escapeHTML(body)}</div>` : ''}`;
    tipEl.hidden = false;
    const rect = tipEl.getBoundingClientRect();
    let left = clientX + 14;
    let top = clientY - rect.height - 10;
    if (left + rect.width > window.innerWidth - 10) left = Math.max(10, clientX - rect.width - 14);
    if (top < 10) top = clientY + 16;
    tipEl.style.left = `${Math.round(left)}px`;
    tipEl.style.top = `${Math.round(top)}px`;
  };

  const hideTip = () => {
    if (tipEl) tipEl.hidden = true;
  };

  const onMove = (event) => {
    const target = event.target?.closest?.('[data-tip]');
    if (!target || !container.contains(target)) {
      hideTip();
      return;
    }
    showTip(target, event.clientX, event.clientY);
  };

  const onFocusIn = (event) => {
    const target = event.target?.closest?.('[data-tip]');
    if (!target || !container.contains(target)) return;
    const r = target.getBoundingClientRect();
    showTip(target, r.left + r.width / 2, r.top);
  };

  const triggerSelect = (event) => {
    const el = event.target?.closest?.('[data-viz-key]');
    if (!el || !container.contains(el)) return;
    const key = el.getAttribute('data-viz-key');
    if (key && typeof onSelect === 'function') {
      onSelect(key, el, event);
    }
  };

  const onKeyDown = (event) => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    const el = event.target?.closest?.('[data-viz-key]');
    if (!el || !container.contains(el)) return;
    event.preventDefault();
    triggerSelect(event);
  };

  container.addEventListener('mousemove', onMove);
  container.addEventListener('mouseleave', hideTip);
  container.addEventListener('focusin', onFocusIn);
  container.addEventListener('focusout', hideTip);
  container.addEventListener('click', triggerSelect);
  container.addEventListener('keydown', onKeyDown);

  return () => {
    hideTip();
    container.removeEventListener('mousemove', onMove);
    container.removeEventListener('mouseleave', hideTip);
    container.removeEventListener('focusin', onFocusIn);
    container.removeEventListener('focusout', hideTip);
    container.removeEventListener('click', triggerSelect);
    container.removeEventListener('keydown', onKeyDown);
  };
}
