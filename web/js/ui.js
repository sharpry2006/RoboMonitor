import { icon } from './icons.js';
import { skinCornerSVG, skinDividerSVG, skinEmptySVG, skinSpotSVG } from './skin-art.js';
import {
  clamp, escapeHTML, fmtDate, hueFor, initials, num, round,
} from './utils.js';

const STATUS_TONES = {
  已完成: 'success', 已打款: 'success', 已到账: 'success', 核心合作: 'success', 在队: 'success',
  进行中: 'accent', 联调中: 'accent', 测试中: 'violet', 加工中: 'amber', 装配中: 'cyan',
  设计中: 'accent', 审核中: 'accent', 合作中: 'accent', 部分到账: 'amber',
  待验收: 'warning', 已批准: 'violet', 已签约: 'violet', 观察中: 'warning', 待审核: 'warning',
  受阻: 'danger', 失败: 'danger', 已驳回: 'danger', 暂停合作: 'danger', 逾期: 'danger',
  待开始: 'neutral', 规划中: 'neutral', 洽谈中: 'warning', 已结束: 'neutral',
  已暂停: 'neutral', 休假: 'warning', 离队: 'neutral', 预研中: 'violet',
};

export function statusTone(status) {
  return STATUS_TONES[status] || 'neutral';
}

export function badgeHTML(label, tone = 'neutral', iconName = '') {
  const iconPart = iconName ? icon(iconName, 11) : '';
  return `<span class="badge ${escapeHTML(tone)}">${iconPart}${escapeHTML(label)}</span>`;
}

export function statusBadge(status) {
  return badgeHTML(status || '未设置', statusTone(status));
}

export function categoryBadge(category) {
  return `<span class="badge ${statusTone(category === '运营' ? '进行中' : '设计中')}">${escapeHTML(category || '未分类')}</span>`;
}

export function avatarHTML(name, opts = {}) {
  const size = opts.size || 'md';
  const hue = opts.hue ?? hueFor(name);
  const square = opts.square ? ' square' : '';
  const title = opts.title || name || '';
  return `<span class="avatar ${escapeHTML(size)}${square}" style="--h:${hue}" title="${escapeHTML(title)}" aria-label="${escapeHTML(title)}">${escapeHTML(initials(name))}</span>`;
}

export function ringHTML(value, opts = {}) {
  const v = clamp(round(num(value)), 0, 100);
  const size = opts.size || 96;
  const stroke = opts.stroke || Math.max(6, Math.round(size * 0.09));
  const tone = opts.tone || 'accent';
  const label = opts.label ? `<span class="ring-label">${escapeHTML(opts.label)}</span>` : '';
  return `<div class="ring ${escapeHTML(tone)}" style="--size:${size}px;--stroke:${stroke}px;--p:${v}" role="img" aria-label="${escapeHTML(opts.ariaLabel || `${v}%`)}"><div class="ring-inner"><span class="ring-value">${v}<small>%</small></span>${label}</div></div>`;
}

export function progressHTML(value, opts = {}) {
  const v = clamp(round(num(value)), 0, 100);
  const classes = ['progress'];
  if (opts.tone) classes.push(opts.tone);
  if (opts.size) classes.push(opts.size);
  return `<div class="${classes.join(' ')}" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${v}" ${opts.label ? `aria-label="${escapeHTML(opts.label)}"` : ''}><i style="width:${v}%"></i></div>`;
}

export function progressRow(label, value, opts = {}) {
  const tone = opts.tone || '';
  const extra = opts.valueText || `${clamp(round(num(value)), 0, 100)}%`;
  return `<div class="progress-row"><div class="progress-meta"><span class="pm-label">${escapeHTML(label)}</span><span class="pm-value">${escapeHTML(extra)}</span></div>${progressHTML(value, { tone, size: opts.size })}</div>`;
}

export function emptyHTML(opts = {}) {
  const iconName = opts.iconName || 'inbox';
  const title = opts.title || '暂无数据';
  const text = opts.text || '';
  const action = opts.action || '';
  const art = skinEmptySVG();
  const visual = art
    ? `<div class="empty-art" data-skin-empty aria-hidden="true">${art}</div>`
    : `<div class="empty-icon">${icon(iconName, 22)}</div>`;
  return `<div class="empty">${visual}<div class="empty-title">${escapeHTML(title)}</div>${text ? `<div class="empty-text">${escapeHTML(text)}</div>` : ''}${action}</div>`;
}

export function pageHead(opts = {}) {
  const eyebrow = opts.eyebrow
    ? `<div class="eyebrow">${escapeHTML(opts.eyebrow)}</div>`
    : '';
  const subtitle = opts.subtitle ? `<p class="page-sub">${opts.subtitle}</p>` : '';
  return `<header class="page-head"><span class="skin-card-corner" data-skin-corner aria-hidden="true">${skinCornerSVG()}</span><div class="page-head-main">${eyebrow}<div class="page-title-row"><h1 class="page-title">${escapeHTML(opts.title || '')}</h1><span class="page-head-spot" data-skin-spot aria-hidden="true">${skinSpotSVG()}</span></div>${subtitle}</div>${opts.actions ? `<div class="page-actions">${opts.actions}</div>` : ''}<div class="page-head-divider" data-skin-divider aria-hidden="true">${skinDividerSVG()}</div></header>`;
}

export function sectionHead(opts = {}) {
  const iconPart = opts.iconName ? icon(opts.iconName, 17) : '';
  const sub = opts.subtitle ? `<div class="section-sub">${escapeHTML(opts.subtitle)}</div>` : '';
  const action = opts.action || '';
  return `<div class="section-head"><div><div class="section-title">${iconPart}${escapeHTML(opts.title || '')}</div>${sub}</div>${action ? `<div>${action}</div>` : ''}</div>`;
}

export function linkHTML(href, label, iconName = 'chevronRight') {
  return `<a class="section-link" href="${escapeHTML(href)}">${escapeHTML(label)}${icon(iconName, 13)}</a>`;
}

export function starsHTML(rating, max = 5) {
  const value = num(rating);
  let out = '<span class="stars" aria-label="' + escapeHTML(`${value.toFixed(1)} / ${max}`) + '">';
  for (let i = 1; i <= max; i += 1) {
    out += `<span class="${i <= Math.round(value) ? 'on' : 'off'}">${icon('star', 12)}</span>`;
  }
  return `${out}<span class="micro dim" style="margin-left:5px">${value.toFixed(1)}</span></span>`;
}

export function tabsHTML(items, active, opts = {}) {
  const cls = opts.variant === 'pivot' ? 'pivot' : 'tabs';
  const itemCls = opts.variant === 'pivot' ? 'pivot-tab' : 'tab';
  const countCls = opts.variant === 'pivot' ? 'pivot-count' : 'count';
  return `<div class="${cls}" role="tablist"${opts.ariaLabel ? ` aria-label="${escapeHTML(opts.ariaLabel)}"` : ''}>${items.map((item) => {
    const value = typeof item === 'string' ? item : item.value;
    const label = typeof item === 'string' ? item : item.label;
    const count = typeof item === 'object' && item.count !== undefined
      ? `<span class="${countCls}">${escapeHTML(item.count)}</span>` : '';
    const isActive = value === active;
    return `<button type="button" class="${itemCls} ${isActive ? 'active' : ''}" data-tab="${escapeHTML(value)}" role="tab" aria-selected="${isActive}">${escapeHTML(label)}${count}</button>`;
  }).join('')}</div>`;
}

export function pivotHTML(items, active, opts = {}) {
  return tabsHTML(items, active, { ...opts, variant: 'pivot' });
}

export function stageBarHTML(stages = [], active = '', opts = {}) {
  const total = Math.max(1, stages.reduce((acc, s) => acc + Math.max(0, num(s.count)), 0));
  return `<div class="stage-bar" role="group" aria-label="${escapeHTML(opts.ariaLabel || '阶段概览')}">${stages.map((s) => {
    const isActive = active === s.value;
    const pct = Math.round((Math.max(0, num(s.count)) / total) * 100);
    return `<button type="button" class="stage-seg ${escapeHTML(s.tone || 'neutral')}${isActive ? ' active' : ''}" data-stage="${escapeHTML(s.value)}" aria-pressed="${isActive}">
      <span class="stage-seg-top"><span class="stage-seg-label"><i class="dot ${escapeHTML(s.tone || 'neutral')}"></i>${escapeHTML(s.label)}</span><b>${escapeHTML(s.count)}</b></span>
      ${s.sub ? `<span class="stage-seg-sub">${escapeHTML(s.sub)}</span>` : ''}
      <span class="stage-seg-bar"><i style="width:${pct}%"></i></span>
    </button>`;
  }).join('')}</div>`;
}

export function overdueBadge(date, done = false) {
  if (!date) return '';
  if (done) return `<span class="badge neutral">${escapeHTML(fmtDate(date))}</span>`;
  const target = new Date(`${date}T00:00:00`);
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const diff = Math.round((target.getTime() - today.getTime()) / 86400000);
  if (Number.isNaN(diff)) return '';
  if (diff < 0) return `<span class="badge danger">逾期 ${Math.abs(diff)} 天</span>`;
  if (diff === 0) return '<span class="badge warning">今天截止</span>';
  if (diff <= 7) return `<span class="badge warning">${diff} 天后</span>`;
  return `<span class="badge neutral">${escapeHTML(fmtDate(date))}</span>`;
}

/* --------------------------------------------------------------------------
   Modal
   -------------------------------------------------------------------------- */

let activeModal = null;

export function closeModal() {
  if (!activeModal) return;
  const { el, previousFocus, onClose, keyHandler } = activeModal;
  activeModal = null;
  document.removeEventListener('keydown', keyHandler);
  el.classList.add('leaving');
  const root = document.getElementById('modal-root');
  if (root) root.innerHTML = '';
  if (previousFocus && typeof previousFocus.focus === 'function') {
    try { previousFocus.focus({ preventScroll: true }); } catch (_) {}
  }
  if (typeof onClose === 'function') onClose();
}

export function openModal(options = {}) {
  if (activeModal) closeModal();
  const root = document.getElementById('modal-root');
  if (!root) throw new Error('缺少 modal-root');
  const size = options.size ? ` ${escapeHTML(options.size)}` : '';
  const glyph = options.iconName
    ? `<div class="modal-glyph ${options.danger ? 'danger' : ''}">${icon(options.iconName, 19)}</div>` : '';
  const subtitle = options.subtitle ? `<div class="modal-sub">${escapeHTML(options.subtitle)}</div>` : '';
  const foot = options.footer
    ? `<div class="modal-foot">${options.footer}</div>` : '';
  const closeButton = options.hideClose ? '' : `<button type="button" class="icon-btn sm modal-close" data-modal-close aria-label="关闭">${icon('close', 17)}</button>`;
  root.innerHTML = `<div class="modal-backdrop"><section class="modal${size} ${options.className || ''}" role="dialog" aria-modal="true" aria-labelledby="modal-title-${Date.now()}"><header class="modal-head"><div class="modal-head-main">${glyph}<div><div class="modal-title" id="modal-title-${Date.now()}">${escapeHTML(options.title || '')}</div>${subtitle}</div></div>${closeButton}</header><div class="modal-body"></div>${foot}</section></div>`;
  const backdrop = root.querySelector('.modal-backdrop');
  const modal = root.querySelector('.modal');
  const body = root.querySelector('.modal-body');
  if (options.body instanceof Node) body.append(options.body);
  else body.innerHTML = options.body || '';
  if (options.footer instanceof Node) {
    const footEl = root.querySelector('.modal-foot');
    if (footEl) footEl.append(options.footer);
  }
  const previousFocus = document.activeElement;
  let closed = false;
  const doClose = () => {
    if (closed) return;
    closed = true;
    const entry = activeModal;
    activeModal = null;
    document.removeEventListener('keydown', keyHandler);
    root.innerHTML = '';
    if (previousFocus && typeof previousFocus.focus === 'function') {
      try { previousFocus.focus({ preventScroll: true }); } catch (_) {}
    }
    if (entry && typeof entry.onClose === 'function') entry.onClose();
  };
  modal.close = doClose;

  const keyHandler = (event) => {
    if (event.key === 'Escape' && options.closeOnEsc !== false) {
      event.preventDefault();
      doClose();
      return;
    }
    if (event.key === 'Tab') {
      const focusable = modal.querySelectorAll('button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])');
      if (!focusable.length) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    }
  };

  activeModal = { el: modal, previousFocus, keyHandler, onClose: options.onClose };
  document.addEventListener('keydown', keyHandler);
  root.querySelectorAll('[data-modal-close]').forEach((btn) => btn.addEventListener('click', doClose));
  if (options.closeOnBackdrop !== false) {
    backdrop.addEventListener('mousedown', (event) => {
      if (event.target === backdrop) doClose();
    });
  }
  if (typeof options.onMount === 'function') options.onMount(modal, doClose);
  window.setTimeout(() => {
    const focusTarget = modal.querySelector('[autofocus]')
      || modal.querySelector('input:not([type="hidden"]), select, textarea')
      || modal.querySelector('.modal-foot .btn.primary:last-child')
      || modal.querySelector('.btn');
    if (focusTarget) {
      try { focusTarget.focus({ preventScroll: true }); } catch (_) {}
    }
  }, 30);
  return modal;
}

export function confirmDialog(options = {}) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      resolve(value);
      closeModal();
    };
    const modal = openModal({
      title: options.title || '确认操作',
      subtitle: options.subtitle || '',
      iconName: options.iconName || 'alert',
      danger: options.danger !== false,
      size: 'sm',
      body: `<p class="muted" style="line-height:1.65">${escapeHTML(options.message || '此操作无法撤销，确定继续吗？')}</p>`,
      footer: `<button type="button" class="btn subtle" data-cancel>${escapeHTML(options.cancelText || '取消')}</button><button type="button" class="btn ${options.danger === false ? 'primary' : 'danger'}" data-confirm autofocus>${escapeHTML(options.confirmText || '确认')}</button>`,
      closeOnBackdrop: true,
      onClose: () => {
        if (!settled) {
          settled = true;
          resolve(false);
        }
      },
    });
    modal.querySelector('[data-cancel]').addEventListener('click', () => finish(false));
    modal.querySelector('[data-confirm]').addEventListener('click', () => finish(true));
  });
}

/* --------------------------------------------------------------------------
   Toasts
   -------------------------------------------------------------------------- */

const TOAST_ICONS = { success: 'checkCircle', error: 'xCircle', warning: 'alert', info: 'info' };

export function toast(message, type = 'info', options = {}) {
  const root = document.getElementById('toast-root');
  if (!root) return;
  if (options.key) {
    root.querySelectorAll(`[data-toast-key="${CSS.escape ? CSS.escape(options.key) : options.key}"]`).forEach((old) => old.remove());
  }
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  if (options.key) el.dataset.toastKey = String(options.key);
  el.setAttribute('role', type === 'error' ? 'alert' : 'status');
  el.innerHTML = `${icon(TOAST_ICONS[type] || 'info', 17)}<div class="toast-main">${options.title ? `<div class="toast-title">${escapeHTML(options.title)}</div>` : ''}<div>${escapeHTML(message)}</div></div><button type="button" class="icon-btn sm toast-close" aria-label="关闭提示">${icon('close', 14)}</button>`;
  root.append(el);
  while (root.children.length > 4) root.firstElementChild.remove();
  let timer = 0;
  const dismiss = () => {
    if (!el.isConnected) return;
    window.clearTimeout(timer);
    el.classList.add('leaving');
    window.setTimeout(() => el.remove(), 220);
  };
  el.querySelector('.toast-close')?.addEventListener('click', dismiss);
  el.addEventListener('mouseenter', () => window.clearTimeout(timer));
  el.addEventListener('mouseleave', () => { timer = window.setTimeout(dismiss, 1600); });
  timer = window.setTimeout(dismiss, options.duration || 4200);
}

export async function copyText(text, successMessage = '已复制到剪贴板') {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(String(text));
    } else {
      const area = document.createElement('textarea');
      area.value = String(text);
      area.style.position = 'fixed';
      area.style.opacity = '0';
      document.body.append(area);
      area.select();
      document.execCommand('copy');
      area.remove();
    }
    toast(successMessage, 'success');
    return true;
  } catch (_) {
    toast('复制失败，请手动选择文本', 'error');
    return false;
  }
}
