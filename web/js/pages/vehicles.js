import { barsLegendHTML, barsSVG, bindChartInteractions, radarSVG } from '../charts.js';
import { icon } from '../icons.js';
import { launchShortcut } from '../launch.js';
import { openRecordForm } from '../forms.js';
import { createReimbursementFromParts, deleteRecord, saveRecord } from '../store.js';
import { drawCadModel, parseCadFile, cadSummary, CAD_ACCEPT } from '../cad-viewer.js';
import {
  CNC_QUOTE_SITES, SERVICE_STATUS_META, VEHICLE_ICON_OPTIONS, VEHICLE_SERVICE_STATUSES,
  VEHICLE_TONE_OPTIONS, defaultModulesForType, normalizeModules, normalizePart, partsSummary, quoteText,
  resolvePartSupplier, vehicleFinance, vehicleModuleRows, vehicleOverallWithTasks, vehicleTaskStats, vehicleVisual,
} from '../vehicle-model.js';
import {
  avatarHTML, badgeHTML, confirmDialog as uiConfirmDialog, copyText, emptyHTML, linkHTML, openModal, pageHead,
  progressHTML, ringHTML, sectionHead, statusBadge, toast,
} from '../ui.js';
import {
  escapeHTML, fmtDate, fmtNumber, fmtMoney, dueLabel, num, clamp, round, formatBytes, safeUrl, uid, byOrderThenId,
  taskAssigneeIds, canEditTask, todayISO,
} from '../utils.js';

const BLUEPRINTS = ['hero', 'infantry', 'sentry', 'engineer', 'air', 'generic'];
const VIEW_DEFAULTS = { yaw: -24, pitch: 10, zoom: 1, auto: false };
const VEH_VIEWS_KEY = 'rm.veh.views.v1';
const previews = new Map();
const views = new Map();
let compareVehicleId = '';
let unloadBound = false;

const PART_META = {
  standard: { key: 'standard', label: '标准件', field: 'standardParts', unitLabel: '供应商', iconName: 'link' },
  machined: { key: 'machined', label: '加工件', field: 'machinedParts', unitLabel: '加工商', iconName: 'wrench' },
};

function readSavedView(vehicleId) {
  try {
    const raw = JSON.parse(localStorage.getItem(VEH_VIEWS_KEY) || '{}');
    const saved = raw?.[vehicleId];
    if (saved && typeof saved === 'object') {
      return {
        yaw: clamp(num(saved.yaw, VIEW_DEFAULTS.yaw), -3600, 3600),
        pitch: clamp(num(saved.pitch, VIEW_DEFAULTS.pitch), -52, 78),
        zoom: clamp(num(saved.zoom, VIEW_DEFAULTS.zoom), 0.62, 1.9),
        auto: false,
      };
    }
  } catch (_) {}
  return null;
}

function saveViewState(vehicleId, view) {
  try {
    const raw = JSON.parse(localStorage.getItem(VEH_VIEWS_KEY) || '{}');
    const next = raw && typeof raw === 'object' ? raw : {};
    next[vehicleId] = { yaw: Number(view.yaw.toFixed(1)), pitch: Number(view.pitch.toFixed(1)), zoom: Number(view.zoom.toFixed(2)) };
    localStorage.setItem(VEH_VIEWS_KEY, JSON.stringify(next));
  } catch (_) {}
}

function blueprintFor(vehicle) {
  return BLUEPRINTS.includes(vehicle?.blueprint) ? vehicle.blueprint : 'generic';
}

function defaultBlueprintUrl(vehicle) {
  return `/assets/blueprints/${blueprintFor(vehicle)}.svg`;
}

function revokePreviews() {
  for (const preview of previews.values()) {
    if (preview?.url) { try { URL.revokeObjectURL(preview.url); } catch (_) {} }
  }
  previews.clear();
}

function bindUnload() {
  if (unloadBound) return;
  unloadBound = true;
  window.addEventListener('beforeunload', revokePreviews);
}

function getView(vehicleId) {
  if (!views.has(vehicleId)) views.set(vehicleId, readSavedView(vehicleId) || { ...VIEW_DEFAULTS });
  return views.get(vehicleId);
}

function viewTransform(view) {
  return `rotateX(${view.pitch.toFixed(1)}deg) rotateY(${view.yaw.toFixed(1)}deg) scale3d(${view.zoom.toFixed(2)}, ${view.zoom.toFixed(2)}, ${view.zoom.toFixed(2)})`;
}

function cadPalette() {
  // 全息舞台在深浅主题下都是深色底，使用固定的高亮全息色保证线框始终清晰可见
  return {
    line: '#7fe3ff',
    accent: '#62e6d6',
    fill: '#60cdff',
    point: '#8be7ff',
  };
}

/** 大模型降采样：保留原始统计，仅减少绘制量，避免交互卡顿 */
function compactModel(model) {
  if (!model) return model;
  const edges = Array.isArray(model.edges) ? model.edges : [];
  const triangles = Array.isArray(model.triangles) ? model.triangles : [];
  const MAX_EDGES = 24000;
  const MAX_TRIS = 18000;
  const next = { ...model, edges, triangles };
  if (edges.length > MAX_EDGES) {
    const step = Math.ceil(edges.length / MAX_EDGES);
    next.edges = edges.filter((_, index) => index % step === 0);
  }
  if (triangles.length > MAX_TRIS) {
    const step = Math.ceil(triangles.length / MAX_TRIS);
    next.triangles = triangles.filter((_, index) => index % step === 0);
  }
  return next;
}

function previewInfo(vehicle) {
  const preview = previews.get(vehicle.id);
  if (preview) {
    if (preview.kind === 'image') {
      return {
        mode: 'image', src: preview.url, aspect: preview.aspect, imported: true,
        badge: '临时导入 · 未上传', name: preview.name, detail: preview.detail, iconName: 'image',
      };
    }
    if (preview.kind === 'sldprt') {
      return {
        mode: 'image', src: preview.url, aspect: preview.aspect, imported: true,
        badge: 'SLDPRT 内嵌预览 · 未上传', name: preview.name, detail: preview.detail, iconName: 'cube',
      };
    }
    if (preview.kind === 'step') {
      return {
        mode: 'cad', imported: true, badge: 'STEP 临时预览 · 未上传',
        name: preview.name, detail: preview.detail, iconName: 'cube',
      };
    }
    return {
      mode: 'meta', imported: true, badge: preview.badge || '文件信息',
      name: preview.name, detail: preview.detail, iconName: 'cube',
    };
  }
  return {
    mode: 'image', src: defaultBlueprintUrl(vehicle), aspect: 1.5, imported: false,
    badge: '内置参考图', name: `${blueprintFor(vehicle)}.svg`,
    detail: '内置参考原理图 · 可导入 STEP / SLDPRT 整车设计或图片进行临时 3D 预览',
    iconName: 'file',
  };
}

function vehiclePickerHTML(vehicles, selected) {
  return `<div class="veh-fleet" role="tablist" aria-label="选择车辆">${vehicles.map((vehicle) => {
    const commissioned = vehicle.commissioned === true;
    const visual = vehicleVisual(vehicle);
    const metaText = commissioned
      ? `${vehicle.code ? `${vehicle.code} · ` : ''}${vehicle.type || '自定义'} · 在编 · ${vehicle.serviceStatus || '待命中'}`
      : `${vehicle.code ? `${vehicle.code} · ` : ''}${vehicle.type || '自定义'} · ${vehicle.status || '未设置'}`;
    return `
    <a class="veh-pick ${vehicle.id === selected?.id ? 'active' : ''}" role="tab" aria-selected="${vehicle.id === selected?.id}" href="#/vehicles?vehicle=${encodeURIComponent(vehicle.id)}">
      <span class="veh-pick-code v-badge" style="--v-color:${visual.color}" title="${escapeHTML(vehicle.code || '—')} · ${escapeHTML(vehicle.name || '未命名车辆')}">${icon(visual.icon, 18)}</span>
      <span class="veh-pick-main">
        <span class="veh-pick-name">${escapeHTML(vehicle.name || '未命名车辆')}</span>
        <span class="veh-pick-meta">${escapeHTML(metaText)}</span>
        <span class="veh-pick-bar">${progressHTML(vehicle.overall, { size: 'thin', label: `${vehicle.name} 总进度` })}</span>
      </span>
      <span class="veh-pick-pct"><b>${escapeHTML(vehicle.overall)}</b><small>%</small></span>
    </a>`;
  }).join('')}
    <button class="veh-pick veh-pick-add" type="button" data-action="add-vehicle">
      <span class="veh-pick-add-ico">${icon('plus', 17)}</span>
      <span class="veh-pick-main"><span class="veh-pick-name">新增车辆</span><span class="veh-pick-meta">添加下一台研发车辆</span></span>
    </button>
  </div>`;
}

function viewerHTML(vehicle, info) {
  const view = getView(vehicle.id);
  const accept = `${CAD_ACCEPT},image/png,image/jpeg,image/webp,image/gif,image/svg+xml,.png,.jpg,.jpeg,.webp,.gif,.svg`;
  return `
  <section class="card veh-viewer-card">
    <div class="veh-viewer-head">
      <div class="veh-viewer-title">
        <span class="veh-viewer-glyph">${icon('cube', 19)}</span>
        <div>
          <div class="card-title">3D 全息预览台</div>
          <div class="card-sub">STEP / SLDPRT 整车设计预览 · 拖动旋转 · 完全在本机渲染</div>
        </div>
      </div>
      <div class="veh-viewer-actions">
        <span class="badge ${info.imported ? 'accent' : 'neutral'}" data-preview-badge>${escapeHTML(info.badge)}</span>
        <button class="btn sm" type="button" data-action="import-blueprint">${icon('upload', 14)}导入设计 / 原理图</button>
        <button class="btn sm subtle" type="button" data-action="remove-preview" ${previews.has(vehicle.id) ? '' : 'hidden'}>${icon('rotate', 14)}还原</button>
        <button class="icon-btn sm" type="button" data-action="fullscreen-viewer" title="全屏预览（Esc 退出）" aria-label="全屏预览">${icon('maximize', 14)}</button>
      </div>
    </div>
    <div class="veh-stage" id="veh-stage" tabindex="0" aria-label="${escapeHTML(vehicle.name)} 3D 整车设计预览，拖动旋转，滚轮缩放，双击复位">
      <div class="veh-stage-vignette"></div>
      <div class="veh-floor" aria-hidden="true"></div>
      <div class="veh-hud veh-hud-tl">
        <div class="veh-hud-kicker">HOLO VIEWER · ${escapeHTML(vehicle.code || 'RM')}</div>
        <div class="veh-hud-title">${escapeHTML(vehicle.name || '未命名车辆')}</div>
        <div class="veh-hud-sub">${escapeHTML(vehicle.type || '自定义')} / ${escapeHTML(vehicle.commissioned ? `在编 · ${vehicle.serviceStatus || '待命中'}` : (vehicle.status || '未设置'))}</div>
      </div>
      <div class="veh-hud veh-hud-tr" aria-hidden="true">
        <div class="veh-hud-stat"><span>YAW</span><b data-hud-yaw>${view.yaw.toFixed(0)}°</b></div>
        <div class="veh-hud-stat"><span>PITCH</span><b data-hud-pitch>${view.pitch.toFixed(0)}°</b></div>
        <div class="veh-hud-stat"><span>ZOOM</span><b data-hud-zoom>${view.zoom.toFixed(2)}×</b></div>
      </div>
      <div class="veh-world"${info.mode === 'image' ? '' : ' hidden'}>
        <div class="veh-orbit" id="veh-orbit" style="--aspect:${info.aspect || 1.5};transform:${viewTransform(view)}">
          <div class="veh-plane-glow" aria-hidden="true"></div>
          <div class="veh-plane" id="veh-plane" style="aspect-ratio:${info.aspect || 1.5}">
            <img id="veh-image" src="${escapeHTML(info.mode === 'image' ? info.src : defaultBlueprintUrl(vehicle))}" alt="${escapeHTML(vehicle.name)} 原理图" draggable="false">
            <span class="veh-scan" aria-hidden="true"></span>
            <i class="veh-corner tl"></i><i class="veh-corner tr"></i><i class="veh-corner bl"></i><i class="veh-corner br"></i>
          </div>
        </div>
      </div>
      <canvas id="veh-cad" class="veh-cad"${info.mode === 'cad' ? '' : ' hidden'} aria-label="${escapeHTML(vehicle.name)} STEP 3D 线框预览"></canvas>
      <div id="veh-meta" class="veh-meta"${info.mode === 'meta' ? '' : ' hidden'}></div>
      <div class="veh-controls" role="group" aria-label="3D 视图控制">
        <button class="veh-ctl ${Math.abs(view.yaw + 24) < 1 && Math.abs(view.pitch - 10) < 1 ? 'active' : ''}" type="button" data-view="iso" title="等轴视角">${icon('cube', 15)}<span>等轴</span></button>
        <button class="veh-ctl" type="button" data-view="front" title="正视图">${icon('maximize', 15)}<span>正视</span></button>
        <button class="veh-ctl" type="button" data-view="top" title="俯视图">${icon('layers', 15)}<span>俯视</span></button>
        <span class="veh-ctl-sep"></span>
        <button class="veh-ctl" type="button" data-view="zoom-out" title="缩小">${icon('minus', 15)}</button>
        <button class="veh-ctl" type="button" data-view="zoom-in" title="放大">${icon('plus', 15)}</button>
        <button class="veh-ctl ${view.auto ? 'active' : ''}" type="button" data-view="auto" title="自动旋转" aria-pressed="${view.auto}">${icon('refresh', 15)}<span>自转</span></button>
        <button class="veh-ctl" type="button" data-view="reset" title="复位">${icon('rotate', 15)}<span>复位</span></button>
      </div>
      <div class="veh-hint">${icon('drag', 14)}拖动旋转 · 滚轮缩放 · 双击复位 · 方向键微调 · 支持 STEP / SLDPRT 整车设计</div>
      <div class="veh-drop" data-drop-overlay hidden>
        <div class="veh-drop-ico">${icon('cube', 30)}</div>
        <div class="veh-drop-title">释放以导入整车设计</div>
        <div class="veh-drop-sub">SLDPRT / SLDASM / STEP / STP 整车设计，或 PNG / JPG / WebP / SVG 图片 · 仅在本机临时预览，不会上传</div>
      </div>
      <input type="file" id="veh-file" class="veh-file" accept="${accept}" hidden>
    </div>
    <div class="veh-viewer-foot">
      <div class="veh-fileinfo">
        <span class="veh-fileinfo-ico">${icon(info.iconName || 'file', 15)}</span>
        <span class="veh-fileinfo-name" data-preview-name>${escapeHTML(info.name)}</span>
        <span class="veh-fileinfo-detail" data-preview-detail>${escapeHTML(info.detail)}</span>
      </div>
      <span class="veh-privacy">${icon('lock', 13)} 本地渲染 · 不上传</span>
    </div>
  </section>`;
}

function commissionBadges(vehicle) {
  const commissioned = vehicle.commissioned === true || vehicle.overall >= 100;
  if (!commissioned) return `<span class="tag">距在编 ${Math.max(0, 100 - num(vehicle.overall))}%</span>`;
  const status = VEHICLE_SERVICE_STATUSES.includes(vehicle.serviceStatus) ? vehicle.serviceStatus : '待命中';
  const meta = SERVICE_STATUS_META[status] || { tone: 'neutral', icon: 'shield', label: status };
  return `${badgeHTML('正式在编', 'success', 'shield')}${badgeHTML(status, meta.tone || 'neutral', meta.icon || 'shield')}`;
}

function detailHTML(vehicle, ctx) {
  const members = [...(ctx.data.members || [])].sort(byOrderThenId);
  const ownerIds = (Array.isArray(vehicle.ownerIds) && vehicle.ownerIds.length
    ? vehicle.ownerIds
    : (vehicle.ownerId ? [vehicle.ownerId] : []));
  const owners = ownerIds.map((id) => members.find((item) => item.id === id)).filter(Boolean);
  const moduleRows = vehicleModuleRows(vehicle, ctx.data.tasks || []);
  const due = dueLabel(vehicle.dueDate, vehicle.status === '已完成');
  const visual = vehicleVisual(vehicle);
  const dims = [
    ['mechanical', '机械', 'wrench', 'mechanical'],
    ['electrical', '电控', 'zap', 'electrical'],
    ['algorithm', '算法', 'cpu', 'algorithm'],
    ['hardware', '硬件', 'layers', 'hardware'],
  ];
  const commissioned = vehicle.commissioned === true || vehicle.overall >= 100;
  const serviceStatus = commissioned ? (VEHICLE_SERVICE_STATUSES.includes(vehicle.serviceStatus) ? vehicle.serviceStatus : '待命中') : '';
  return `
  <section class="card pad veh-detail-card">
    <div class="veh-detail-top">
      <div class="veh-detail-id">
        <span class="veh-code v-badge" style="--v-color:${visual.color}" title="车辆图标：自定义图标与颜色">${icon(visual.icon, 20)}</span>
        <div>
          <h2 class="veh-detail-name">${escapeHTML(vehicle.name || '未命名车辆')}</h2>
          <div class="row gap-6 wrap mt-4">${vehicle.code ? `<span class="tag mono">${escapeHTML(vehicle.code)}</span>` : ''}${statusBadge(commissioned ? '已完成' : vehicle.status)}<span class="tag">${escapeHTML(vehicle.type || '自定义')}</span>${commissionBadges(vehicle)}</div>
        </div>
      </div>
      <div class="btn-group">
        <button class="icon-btn sm" type="button" data-action="edit-vehicle-modules" title="自定义进度模块">${icon('layers', 15)}</button>
        <button class="icon-btn sm" type="button" data-action="edit-vehicle-style" title="自定义图标与颜色">${icon('sparkles', 15)}</button>
        <button class="icon-btn sm" type="button" data-action="edit-vehicle" title="编辑车辆">${icon('edit', 15)}</button>
        <button class="icon-btn sm" type="button" data-action="delete-vehicle" title="删除车辆">${icon('trash', 15)}</button>
      </div>
    </div>
    <div class="veh-detail-progress">
      ${ringHTML(vehicle.overall, { size: 88, stroke: 8, label: '总进度', ariaLabel: `${vehicle.name} 总进度 ${vehicle.overall}%` })}
      <div class="veh-detail-dims">
        ${moduleRows.length ? moduleRows.map((row) => `
          <div class="veh-dim veh-mod-dim">
            <div class="veh-dim-head"><span class="veh-dim-label">${icon('layers', 13)}${escapeHTML(row.name)}</span><b>${row.progress}%</b></div>
            ${progressHTML(row.progress, { tone: row.progress >= 100 ? 'success' : 'accent', label: `${row.name}进度` })}
            <div class="veh-mod-sub">${row.taskCount ? `${row.doneCount}/${row.taskCount} 项任务` : '暂无任务 · 手动进度'}</div>
          </div>`).join('') : dims.map(([key, label, iconName, tone]) => `
          <div class="veh-dim">
            <div class="veh-dim-head"><span class="veh-dim-label">${icon(iconName, 13)}${label}</span><b>${escapeHTML(clamp(num(vehicle.progress?.[key]), 0, 100))}%</b></div>
            ${progressHTML(vehicle.progress?.[key], { tone, label: `${label}进度` })}
          </div>`).join('')}
      </div>
    </div>
    <div class="veh-detail-meta">
      <div class="veh-meta-item veh-meta-owner">
        <span class="veh-meta-label">${icon('users', 13)}负责人 <small class="dim">可多人</small></span>
        <span class="veh-meta-value veh-owner-quick">
          ${owners.length ? `${owners.slice(0, 3).map((m) => avatarHTML(m.name, { size: 'sm' })).join('')}<span class="veh-owner-names">${owners.map((m) => escapeHTML(m.name || '未命名队员')).join('、')}${owners.length > 3 ? ` 等 ${owners.length} 人` : ''}</span>` : '<span class="dim">未指定</span>'}
          <button class="btn ghost sm" type="button" data-action="edit-vehicle-owners">${icon('edit', 12)}修改</button>
        </span>
      </div>
      <div class="veh-meta-item">
        <span class="veh-meta-label">${icon('calendar', 13)}目标节点</span>
        <span class="veh-meta-value"><span>${escapeHTML(fmtDate(vehicle.dueDate))}</span>${vehicle.dueDate && vehicle.status !== '已完成' && due.tone !== 'neutral' ? `<span class="badge ${due.tone === 'danger' ? 'danger' : 'warning'}">${escapeHTML(due.text)}</span>` : ''}</span>
      </div>
      ${commissioned ? `<div class="veh-meta-item"><span class="veh-meta-label">${icon('shield', 13)}在编状态</span><span class="veh-meta-value"><span>${escapeHTML(serviceStatus)}</span><small>${vehicle.commissionedAt ? `在编于 ${escapeHTML(fmtDate(vehicle.commissionedAt))}` : '已达成 100% 进度'}</small></span></div>` : ''}
    </div>
    ${vehicle.description ? `<p class="veh-detail-desc">${escapeHTML(vehicle.description)}</p>` : ''}
    <div class="veh-detail-foot">
      <button class="btn subtle sm" type="button" data-action="edit-vehicle">${icon('edit', 14)}编辑车辆信息</button>
      <a class="btn ghost sm" href="#/progress?vehicle=${encodeURIComponent(vehicle.id)}">${icon('kanban', 14)}查看车辆任务</a>
      <a class="btn ghost sm" href="#/maintenance?vehicle=${encodeURIComponent(vehicle.id)}">${icon('wrench', 14)}维护 / 在编状态</a>
    </div>
  </section>`;
}

function financeHTML(vehicle, ctx, parts) {
  const fin = vehicleFinance(vehicle, ctx.data.transactions || [], ctx.data.reimbursements || []);
  const taskStat = vehicleTaskStats(vehicle, ctx.data.tasks || []);
  const commissioned = vehicle.commissioned === true || vehicle.overall >= 100;
  const serviceStatus = commissioned ? (VEHICLE_SERVICE_STATUSES.includes(vehicle.serviceStatus) ? vehicle.serviceStatus : '待命中') : '';
  const budgetText = fin.budget > 0 ? fmtMoney(fin.budget, { decimals: true }) : '未设预算';
  const remainTone = fin.remaining < 0 ? 'danger' : (fin.budget > 0 && fin.remaining === 0 ? 'warning' : 'success');
  const estimatedTone = fin.estimatedRemaining < 0 ? 'danger' : fin.usageRate >= 85 ? 'warning' : 'success';
  return `
  <section class="card pad veh-finance-card">
    <div class="card-head">
      <div><div class="card-title">${icon('wallet', 16)}本车预算与进度</div><div class="card-sub">车辆预算 · 已花支出 · 在途报销 · 预算剩余 · 未关联采购预估 · 预计结余一屏直达</div></div>
      ${commissioned
    ? `<span class="badge success">${icon('shield', 11)}在编 · ${escapeHTML(serviceStatus)}</span>`
    : `<span class="badge accent">${icon('target', 11)}距在编还差 ${Math.max(0, 100 - num(vehicle.overall))}%</span>`}
    </div>
    <div class="veh-fin-grid">
      <div class="veh-fin-cell"><span>车辆预算</span><b>${escapeHTML(budgetText)}</b></div>
      <div class="veh-fin-cell" title="关联本车的支出流水合计"><span>已花支出</span><b>${escapeHTML(fmtMoney(fin.spent, { decimals: true }))}</b></div>
      <div class="veh-fin-cell${fin.pending > 0 ? ' is-warning' : ''}" title="关联本车且待审核 / 审核中 / 已批准的报销单金额"><span>在途报销</span><b>${escapeHTML(fmtMoney(fin.pending, { decimals: true }))}</b></div>
      <div class="veh-fin-cell is-${remainTone}" title="预算 −（已花支出 + 在途报销）"><span>预算剩余</span><b>${escapeHTML(fmtMoney(fin.remaining, { decimals: true }))}</b></div>
      <div class="veh-fin-cell" title="仅统计未采购且未关联报销或流水的零件预估"><span>采购预估</span><b>${escapeHTML(fmtMoney(fin.partsTotal, { decimals: true }))}</b></div>
      <div class="veh-fin-cell is-${estimatedTone}" title="预算剩余扣除未关联采购预估后的预计结余"><span>预计结余</span><b>${escapeHTML(fmtMoney(fin.estimatedRemaining, { decimals: true }))}</b></div>
    </div>
    <div class="veh-fin-bar">
      ${progressHTML(clamp(fin.usageRate, 0, 100), { tone: estimatedTone, size: 'thick', label: '车辆预算使用率' })}
      <div class="veh-fin-bar-meta"><span>已占用 ${fmtMoney(fin.used, { decimals: true })}（已花 + 在途）· 含未关联采购预估 ${fmtMoney(fin.partsTotal, { decimals: true })}</span><span class="num">${fin.budget > 0 ? `${fin.usageRate}%` : '未设预算'}</span></div>
    </div>
    <div class="veh-fin-tasks">
      <span>${icon('kanban', 13)}关联任务 <b>${taskStat.done}/${taskStat.total}</b> 已完成 · ${taskStat.completionRate}%</span>
      ${taskStat.overdue > 0 ? `<span class="veh-fin-overdue">${icon('alert', 12)}逾期 ${taskStat.overdue} 项</span>` : `<span class="dim">${taskStat.doing > 0 ? `${taskStat.doing} 项进行中` : '无进行中任务'}</span>`}
      ${commissioned ? `<span class="dim">在编于 ${escapeHTML(fmtDate(vehicle.commissionedAt || ''))}</span>` : `<span class="dim">进度达 100% 自动转为正式在编</span>`}
    </div>
  </section>`;
}

function partLinked(part) {
  if (!part || typeof part !== 'object') return false;
  return part.purchased === true
    || String(part.reimbId ?? '').trim() !== ''
    || String(part.txnId ?? '').trim() !== '';
}

function partStatusBadgeHTML(part) {
  if (!part || typeof part !== 'object') return '';
  const txnId = String(part.txnId ?? '').trim();
  const reimbId = String(part.reimbId ?? '').trim();
  if (txnId) {
    return `<span class="veh-part-status is-txn" title="已关联采购流水 ${escapeHTML(txnId)}">${icon('checkCircle', 10)}已入账</span>`;
  }
  if (reimbId) {
    return `<span class="veh-part-status is-reimb" title="已关联报销单 ${escapeHTML(reimbId)}">${icon('receipt', 10)}已发起报销</span>`;
  }
  if (part.purchased === true) {
    return `<span class="veh-part-status is-bought" title="已标记采购">${icon('check', 10)}已采购</span>`;
  }
  return '';
}

function guessBudgetId(budgets, parts, kind) {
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

function launchHTML(ctx) {
  const launch = ctx.status?.launch || {};
  const items = [
    { target: 'solidworks', label: 'SolidWorks', sub: '结构设计与工程图', iconName: 'cube', tone: 'amber', info: launch.solidworks },
    { target: 'bambustudio', label: 'Bambu Studio', sub: '切片与打印准备', iconName: 'printer', tone: 'accent', info: launch.bambustudio },
    { target: 'forum', label: 'RoboMaster 论坛', sub: '规则、开源与交流', iconName: 'globe', tone: 'violet', info: { found: true } },
  ];
  return `
  <section class="card pad veh-launch-card">
    <div class="card-head">
      <div><div class="card-title">${icon('sparkles', 16)}本机快捷启动</div><div class="card-sub">仅在本机执行 · 不经过同步服务器</div></div>
    </div>
    <div class="veh-launch-list">
      ${items.map((item) => `
        <button class="veh-launch-item tone-${item.tone}" type="button" data-launch="${item.target}">
          <span class="veh-launch-ico">${icon(item.iconName, 19)}</span>
          <span class="veh-launch-main"><b>${item.label}</b><small>${item.sub}</small></span>
          <span class="veh-launch-status">${item.info?.found ? '<span class="dot success"></span>可用' : '<span class="dot"></span>未检测到'}</span>
          ${icon('arrowUpRight', 15)}
        </button>`).join('')}
    </div>
    <div class="veh-launch-note">${icon('info', 13)} 未检测到应用？到<a href="#/settings">设置</a>填写安装路径或重新自动检测。</div>
  </section>`;
}

function compareSectionHTML(vehicles, selected) {
  if (vehicles.length < 2) return '';
  const others = vehicles.filter((v) => v.id !== selected.id);
  const target = others.find((v) => v.id === compareVehicleId) || others[0];
  compareVehicleId = target.id;
  const dims = [
    ['mechanical', '机械', 'var(--cat-mechanical)'],
    ['electrical', '电控', 'var(--cat-electrical)'],
    ['algorithm', '算法', 'var(--cat-algorithm)'],
    ['hardware', '硬件', 'var(--cat-hardware)'],
  ];
  const axes = dims.map(([k, label, color]) => ({
    key: k,
    label,
    value: clamp(num(selected.progress?.[k]), 0, 100),
    color,
    tip: `${label}|${selected.name} ${clamp(num(selected.progress?.[k]), 0, 100)}% vs ${target.name} ${clamp(num(target.progress?.[k]), 0, 100)}%`,
  }));
  const compareValues = dims.map(([k]) => clamp(num(target.progress?.[k]), 0, 100));
  const series = [
    { key: 'cur', label: selected.name, color: 'var(--accent)', values: axes.map((a) => a.value), format: (v) => `${v}%` },
    { key: 'cmp', label: target.name, color: 'var(--violet)', values: compareValues, format: (v) => `${v}%` },
  ];
  return `
  <section class="section">
    ${sectionHead({
    title: '双车四维对比',
    subtitle: '雷达轮廓 + 分组柱状图直观对照两台车的机械/电控/算法/硬件短板',
    iconName: 'radar',
    action: `<label class="row gap-6"><span class="dim micro">对比车辆</span><select class="select sm" data-compare-vehicle aria-label="选择对比车辆">${others.map((v) => `<option value="${escapeHTML(v.id)}"${v.id === target.id ? ' selected' : ''}>${escapeHTML(v.name)}（${v.overall}%）</option>`).join('')}</select></label>`,
  })}
    <div class="widget-grid">
      <article class="card pad viz-card" data-span="5">
        <div class="viz-card-head">
          <div><div class="card-title">${icon('radar', 15)}四维雷达轮廓</div><div class="card-sub">${escapeHTML(selected.name)} vs ${escapeHTML(target.name)}</div></div>
        </div>
        ${radarSVG({ axes, compareValues, target: 85, interactive: true, compact: true, ariaLabel: '双车四维雷达对比' })}
        <div class="viz-legend-inline">
          <span class="viz-legend-inline-item"><span class="viz-swatch" style="background:var(--accent)"></span>${escapeHTML(selected.name)}</span>
          <span class="viz-legend-inline-item"><span class="viz-swatch" style="background:var(--violet)"></span>${escapeHTML(target.name)}</span>
        </div>
      </article>
      <article class="card pad viz-card" data-span="7">
        <div class="viz-card-head">
          <div><div class="card-title">${icon('barChart', 15)}分维度对比柱图</div><div class="card-sub">总进度差：${selected.overall - target.overall >= 0 ? '+' : ''}${selected.overall - target.overall}%</div></div>
          ${barsLegendHTML(series)}
        </div>
        ${barsSVG({ groups: dims.map(([k, l]) => ({ key: k, label: l })), series, fixedMax: 100, axisFormat: (v) => `${Math.round(v)}%`, ariaLabel: '双车分维度对比柱图' })}
      </article>
    </div>
  </section>`;
}

function matrixHTML(vehicles, ctx) {
  const dims = [
    ['mechanical', '机械', 'mechanical'],
    ['electrical', '电控', 'electrical'],
    ['algorithm', '算法', 'algorithm'],
    ['hardware', '硬件', 'hardware'],
  ];
  return `
  <section class="section veh-matrix-section">
    ${sectionHead({
    title: '车队进度矩阵',
    subtitle: '单车总进度 = 机械、电控、算法、硬件四维平均；点击行可切换上方 3D 预览',
    iconName: 'barChart',
    action: `<span class="veh-matrix-team">${icon('flag', 13)}队伍总进度 <b>${escapeHTML(ctx.summary.team.overall)}%</b></span>`,
  })}
    <div class="table-wrap veh-matrix-wrap">
      <table class="table veh-matrix">
        <thead><tr><th>车辆</th>${dims.map(([, label]) => `<th class="veh-matrix-dimcol">${label}</th>`).join('')}<th>单车总进度</th><th>状态</th><th>在编 / 维护</th><th>负责人</th></tr></thead>
        <tbody>
          ${vehicles.map((vehicle) => {
    const owner = (ctx.data.members || []).find((m) => m.id === vehicle.ownerId);
    const commissioned = vehicle.commissioned === true;
    const visual = vehicleVisual(vehicle);
    const serviceStatus = commissioned ? (VEHICLE_SERVICE_STATUSES.includes(vehicle.serviceStatus) ? vehicle.serviceStatus : '待命中') : '';
    const meta = SERVICE_STATUS_META[serviceStatus] || null;
    return `<tr class="clickable ${vehicle.id === ctx.route.query.vehicle ? 'is-selected' : ''}" data-vehicle-row="${escapeHTML(vehicle.id)}">
              <td><div class="veh-matrix-name"><span class="veh-matrix-code v-badge" style="--v-color:${visual.color}" title="${escapeHTML(vehicle.code || '—')}">${icon(visual.icon, 15)}</span><div><b>${escapeHTML(vehicle.name)}</b><small>${vehicle.code ? `${escapeHTML(vehicle.code)} · ` : ''}${escapeHTML(vehicle.type || '自定义')}</small></div></div></td>
              ${dims.map(([key, , tone]) => `<td class="veh-matrix-dimcol"><div class="veh-matrix-cell"><span>${escapeHTML(clamp(num(vehicle.progress?.[key]), 0, 100))}%</span>${progressHTML(vehicle.progress?.[key], { tone, size: 'thin', label: `${vehicle.name} ${key}` })}</div></td>`).join('')}
              <td><div class="veh-matrix-cell veh-matrix-total"><span><b>${escapeHTML(vehicle.overall)}%</b></span>${progressHTML(vehicle.overall, { size: 'thin', label: `${vehicle.name} 总进度` })}</div></td>
              <td>${statusBadge(commissioned ? '已完成' : vehicle.status)}</td>
              <td>${commissioned ? `${badgeHTML('正式在编', 'success', 'shield')} ${badgeHTML(serviceStatus, meta?.tone || 'neutral', meta?.icon || '')}` : `<span class="dim">研发中 · 差 ${Math.max(0, 100 - num(vehicle.overall))}%</span>`}</td>
              <td>${owner ? `<span class="veh-matrix-owner">${avatarHTML(owner.name, { size: 'sm' })}<span>${escapeHTML(owner.name)}</span></span>` : '<span class="dim">未指定</span>'}</td>
            </tr>`;
  }).join('')}
        </tbody>
      </table>
    </div>
  </section>`;
}

/* --------------------------------------------------------------------------
   标准件 / 加工件采购清单与整批报价
   -------------------------------------------------------------------------- */

function partListHTML(kind, section, vehicle, manufacturers) {
  const meta = PART_META[kind];
  const linkedCount = section.items.filter((part) => partLinked(part)).length;
  const unlinkedCount = section.items.length - linkedCount;
  const rows = section.items.map((part) => {
    const sup = resolvePartSupplier(part, manufacturers);
    const link = part.link ? `<a class="veh-part-link" href="${escapeHTML(safeUrl(part.link))}" target="_blank" rel="noopener noreferrer" title="打开购买 / 报价链接" aria-label="打开购买 / 报价链接">${icon('external', 12)}</a>` : '';
    const status = partStatusBadgeHTML(part);
    return `<tr data-part-row="${escapeHTML(part.id)}">
      <td><div class="veh-part-main"><b>${escapeHTML(part.name || '未命名零件')}</b>${part.spec ? `<small>${escapeHTML(part.spec)}</small>` : ''}${part.note ? `<small class="veh-part-note">${escapeHTML(part.note)}</small>` : ''}${status ? `<span class="veh-part-flags">${status}</span>` : ''}</div></td>
      <td class="num veh-part-qty">${escapeHTML(fmtNumber(part.qty))}</td>
      <td class="num">${escapeHTML(fmtMoney(part.unitPrice, { decimals: true }))}</td>
      <td class="num"><b>${escapeHTML(fmtMoney(part.subtotal, { decimals: true }))}</b></td>
      <td><span class="veh-part-sup${sup.favorite ? ' is-fav' : ''}">${sup.favorite ? `<span class="veh-part-fav" title="优质收藏供应商">${icon('star', 11)}</span>` : ''}<span>${escapeHTML(sup.name)}</span></span>${link}</td>
      <td class="veh-part-actions">
        <button class="icon-btn sm" type="button" data-part-edit="${escapeHTML(part.id)}" data-part-kind="${kind}" title="编辑${meta.label}" aria-label="编辑 ${escapeHTML(part.name || '')}">${icon('edit', 13)}</button>
        <button class="icon-btn sm danger" type="button" data-part-del="${escapeHTML(part.id)}" data-part-kind="${kind}" title="移除${meta.label}" aria-label="移除 ${escapeHTML(part.name || '')}">${icon('trash', 13)}</button>
      </td>
    </tr>`;
  }).join('');
  return `<article class="card veh-parts-card" data-parts-card="${kind}">
    <header class="veh-parts-head">
      <div class="veh-parts-title">
        <span class="veh-parts-glyph">${icon(meta.iconName, 16)}</span>
        <div>
          <div class="card-title">${meta.label}清单</div>
          <div class="card-sub">${section.count} 项 · 共 ${fmtNumber(section.qty)} 件 · 小计 ${escapeHTML(fmtMoney(section.total, { decimals: true }))}${linkedCount ? ` · ${linkedCount} 项已关联报销/流水` : ''}</div>
        </div>
      </div>
      <div class="veh-parts-actions">
        <button class="btn subtle sm" type="button" data-parts-reimb="${kind}"${unlinkedCount > 0 ? '' : ' disabled'} title="${unlinkedCount > 0 ? `将 ${unlinkedCount} 项未关联${meta.label}发起报销` : '没有可发起报销的未关联零件'}">${icon('receipt', 14)}发起报销</button>
        <button class="btn sm" type="button" data-part-add="${kind}">${icon('plus', 14)}添加${meta.label}</button>
      </div>
    </header>
    <div class="table-wrap">
      <table class="table veh-parts-table">
        <thead><tr><th>名称 / 规格</th><th class="num">数量</th><th class="num">单价</th><th class="num">小计</th><th>${meta.unitLabel}</th><th></th></tr></thead>
        <tbody>
          ${rows || `<tr><td colspan="6" class="veh-part-empty">${emptyHTML({
    iconName: meta.iconName,
    title: `还没有${meta.label}`,
    text: kind === 'machined' ? '把需要 CNC / 钣金 / 3D 打印的加工件列出来，附上预估单价与加工商，整批询价更省心。' : '把电机、电调、轴承等标准件列出来，记录参考单价与供应商，采购预算一目了然。',
    action: `<button class="btn subtle sm" type="button" data-part-add="${kind}">${icon('plus', 14)}添加第一个${meta.label}</button>`,
  })}</td></tr>`}
        </tbody>
      </table>
    </div>
  </article>`;
}

function batchCardHTML(vehicle, parts) {
  const groups = parts.groups.map((group) => {
    const fav = group.favorite;
    const favBtn = group.supplierId
      ? `<button class="veh-batch-fav${fav ? ' is-fav' : ''}" type="button" data-part-fav="${escapeHTML(group.supplierId)}" title="${fav ? '取消收藏优质供应商' : '收藏为优质供应商'}" aria-label="${fav ? '取消收藏' : '收藏'} ${escapeHTML(group.name)}" aria-pressed="${fav}">${icon('star', 12)}</button>`
      : '';
    return `<li class="veh-batch-group">
      <span class="veh-batch-group-main">
        <span class="veh-batch-group-name">${fav ? `<span class="veh-part-fav" title="优质收藏供应商">${icon('star', 11)}</span>` : ''}<b>${escapeHTML(group.name)}</b>${favBtn}</span>
        <small>${group.items.length} 项 · ${fmtNumber(group.qty)} 件 · 标准件 ${escapeHTML(fmtMoney(group.standardTotal, { decimals: true }))} / 加工件 ${escapeHTML(fmtMoney(group.machinedTotal, { decimals: true }))}</small>
      </span>
      <span class="veh-batch-group-amt num">${escapeHTML(fmtMoney(group.total, { decimals: true }))}</span>
    </li>`;
  }).join('');
  const favorites = parts.favorites.map((m) => `<a class="veh-fav-chip" href="#/manufacturers" title="${escapeHTML(m.name || '')} · 评分 ${escapeHTML(num(m.rating).toFixed(1))} · ${escapeHTML(m.status || '')}">${icon('star', 11)}${escapeHTML(m.name || '未命名加工商')}</a>`).join('');
  const hasBatch = parts.batchQuoteTotal > 0;
  const savings = parts.savings;
  const quoteInput = `<input class="input veh-batch-input" type="number" min="0" step="1" inputmode="decimal" data-batch-total placeholder="填写整批议价总价" value="${hasBatch ? escapeHTML(parts.batchQuoteTotal) : ''}" aria-label="整批报价总价">`;
  const noteInput = `<input class="input veh-batch-input" type="text" maxlength="120" data-batch-note placeholder="整批议价说明（如 95 折含表面处理）" value="${escapeHTML(parts.batchQuoteNote || '')}" aria-label="整批议价说明">`;
  return `<article class="card pad veh-batch-card">
    <div class="card-head">
      <div><div class="card-title">${icon('receipt', 16)}整批报价</div><div class="card-sub">按供应商/加工商分组小计，可填写整批议价总价并一键复制询价清单</div></div>
      <button class="btn sm" type="button" data-parts-action="copy-quote">${icon('copy', 14)}复制询价清单</button>
    </div>
    <div class="veh-batch-layout">
      <div class="veh-batch-col">
        <div class="veh-batch-totals">
          <div class="veh-batch-total-main">
            <span>${hasBatch ? '整批议价总价' : '明细预估合计'}</span>
            <b>${escapeHTML(fmtMoney(parts.quotedTotal, { decimals: true }))}</b>
            <small>${parts.standard.count + parts.machined.count} 项 · 共 ${fmtNumber(parts.qty)} 件${hasBatch ? ` · 明细合计 ${escapeHTML(fmtMoney(parts.total, { decimals: true }))}` : ''}</small>
          </div>
          ${hasBatch
    ? `<div class="veh-batch-saving${savings >= 0 ? ' is-good' : ' is-over'}">${icon(savings >= 0 ? 'trendingUp' : 'alert', 14)}<span>${savings >= 0 ? `较明细节省 ${escapeHTML(fmtMoney(savings, { decimals: true }))}` : `较明细超出 ${escapeHTML(fmtMoney(Math.abs(savings), { decimals: true }))}`}</span></div>`
    : '<div class="veh-batch-saving is-hint"><span>填写整批议价总价后自动计算节省额</span></div>'}
        </div>
        <div class="veh-batch-fields">
          <label class="veh-batch-field"><span>整批报价（元）</span>${quoteInput}</label>
          <label class="veh-batch-field"><span>议价说明</span>${noteInput}</label>
        </div>
        <div class="veh-batch-favs">
          <div class="veh-block-label">${icon('star', 12)}优质供应商收藏</div>
          ${favorites ? `<div class="veh-fav-chips">${favorites}</div>` : `<div class="veh-batch-empty">还没有收藏优质供应商，可在<a href="#/manufacturers">加工商页</a>点击 ★ 收藏，或在上方分组中收藏。</div>`}
        </div>
      </div>
      <div class="veh-batch-col">
        <div class="veh-batch-groups-wrap">
          <div class="veh-block-label">${icon('factory', 12)}按供应商 / 加工商分组</div>
          <ul class="veh-batch-groups">${groups || '<li class="veh-batch-empty">暂无采购项</li>'}</ul>
        </div>
      </div>
    </div>
  </article>`;
}

function cncSitesHTML() {
  return `<section class="section veh-cnc-section">
    ${sectionHead({
    title: 'CNC 在线报价入口',
    subtitle: '上传 STEP / STP 图纸即可在线估价；SLDPRT 请先在 SolidWorks 中另存为 STEP。加工件清单可与整批报价一起询价。',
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

function partsHTML(vehicle, ctx, parts) {
  const manufacturers = ctx.data.manufacturers || [];
  return `<section class="section veh-parts-section">
    ${sectionHead({
    title: '车辆标准件与加工件采购',
    subtitle: `「${vehicle.name || '未命名车辆'}」标准件清单与加工件清单：价格、供应商/加工商、分供应商小计与整批报价一屏管理；收藏的优质供应商优先展示。`,
    iconName: 'receipt',
    action: `<button class="btn ghost sm" type="button" data-import-target="standardParts" data-import-vehicle="${escapeHTML(vehicle.id)}">${icon('upload', 13)}导入标准件</button><button class="btn ghost sm" type="button" data-import-target="machinedParts" data-import-vehicle="${escapeHTML(vehicle.id)}">${icon('upload', 13)}导入加工件</button><a class="btn ghost sm" href="#/manufacturers">${icon('factory', 14)}管理加工商收藏</a>`,
  })}
    <div class="veh-parts-grid">
      ${partListHTML('standard', parts.standard, vehicle, manufacturers)}
      ${partListHTML('machined', parts.machined, vehicle, manufacturers)}
      ${batchCardHTML(vehicle, parts)}
    </div>
  </section>`;
}

function moduleTaskRowHTML(vehicle, task, ctx) {
  const user = ctx.state?.user || null;
  const editable = canEditTask(user, task);
  const assignees = taskAssigneeIds(task)
    .map((id) => (ctx.data.members || []).find((m) => m.id === id))
    .filter(Boolean);
  const progress = clamp(num(task.progress), 0, 100);
  const overdue = task.dueDate && task.dueDate < todayISO() && task.status !== '已完成';
  const tone = task.status === '已完成' ? 'success' : (task.status === '受阻' ? 'danger' : 'accent');
  return `<div class="veh-task-row" data-task-id="${escapeHTML(task.id)}">
    <div class="veh-task-main">
      <div class="veh-task-titleline">
        <b class="veh-task-title" title="${escapeHTML(task.title || '未命名任务')}">${escapeHTML(task.title || '未命名任务')}</b>
        ${statusBadge(task.status)}${task.category ? `<span class="tag">${escapeHTML(task.category)}</span>` : ''}${overdue ? `<span class="tag veh-task-overdue">${escapeHTML(task.dueDate)}</span>` : ''}
      </div>
      <div class="veh-task-meta">
        <span class="veh-task-assignees">${assignees.length
    ? `${assignees.slice(0, 3).map((m) => avatarHTML(m.name, { size: 'sm' })).join('')}<span>${assignees.map((m) => escapeHTML(m.name || '未命名队员')).join('、')}${assignees.length > 3 ? ` 等 ${assignees.length} 人` : ''}</span>`
    : '<span class="dim">未指派负责人</span>'}</span>
        <span class="veh-task-progress">${progressHTML(progress, { size: 'thin', tone, label: `${task.title || '任务'} 完成度` })}<b>${progress}%</b></span>
      </div>
    </div>
    <div class="veh-task-actions">
      ${editable ? `<button class="btn ghost sm" type="button" data-task-step="-10" data-task-id="${escapeHTML(task.id)}" title="完成度 -10%">-10%</button>
      <button class="btn ghost sm" type="button" data-task-step="10" data-task-id="${escapeHTML(task.id)}" title="完成度 +10%">+10%</button>
      <button class="btn ${task.status === '已完成' ? 'subtle' : 'primary'} sm" type="button" data-task-done data-task-id="${escapeHTML(task.id)}" ${task.status === '已完成' ? 'disabled' : ''}>${icon('check', 12)}完成</button>
      <button class="icon-btn sm" type="button" data-task-edit data-task-id="${escapeHTML(task.id)}" title="编辑任务">${icon('edit', 13)}</button>`
    : '<span class="tag">只读</span>'}
    </div>
  </div>`;
}

function modulesBoardHTML(vehicle, ctx) {
  const allTasks = (ctx.data.tasks || []).filter((task) => task.vehicleId === vehicle.id);
  const rows = vehicleModuleRows(vehicle, allTasks);
  const moduleIds = new Set(rows.map((row) => row.id));
  const unassigned = allTasks.filter((task) => !moduleIds.has(String(task.moduleId || '')));
  const user = ctx.state?.user || null;
  const canAdd = !user || ['admin', 'lead', 'member'].includes(user.role);
  const canManage = !user || ['admin', 'lead'].includes(user.role);
  const addBtn = (moduleId) => (canAdd
    ? `<button class="btn ghost sm veh-task-add" type="button" data-veh-task-add data-module-id="${escapeHTML(moduleId || '')}">${icon('plus', 12)}添加任务</button>`
    : '');
  const taskList = (list) => `<div class="veh-task-list">${list.map((task) => moduleTaskRowHTML(vehicle, task, ctx)).join('')}</div>`;
  if (!rows.length) {
    return `<section class="section veh-tasks-section" id="veh-tasks">
      ${sectionHead({
    title: '车辆任务与进度推进',
    subtitle: '完成一项任务，模块与整车进度立即推进；当前车辆使用传统四维进度，可切换为模块进度（底盘 / 云台 / 导航 / 镖架 / 镖体）。',
    iconName: 'kanban',
    action: canManage ? `<button class="btn subtle sm" type="button" data-action="edit-vehicle-modules">${icon('layers', 14)}模块化进度</button>` : '',
  })}
      <div class="card veh-legacy-tasks">
        <div class="veh-legacy-head"><span>${icon('info', 14)} 尚未配置进度模块</span>${addBtn('')}</div>
        ${unassigned.length ? taskList(unassigned) : emptyHTML({ iconName: 'kanban', title: '本车暂无任务', text: '点击「添加任务」为这辆车创建任务并开始推进进度。' })}
      </div>
    </section>`;
  }
  return `<section class="section veh-tasks-section" id="veh-tasks">
    ${sectionHead({
    title: '车辆任务与进度推进',
    subtitle: `按模块查看任务：${rows.map((row) => escapeHTML(row.name)).join(' / ')}；组员完成后模块与整车进度自动更新。`,
    iconName: 'kanban',
    action: `<div class="row gap-6 wrap">${canManage ? `<button class="btn subtle sm" type="button" data-action="edit-vehicle-modules">${icon('layers', 14)}管理模块</button>` : ''}${addBtn('')}</div>`,
  })}
    <div class="veh-mod-board">
      ${rows.map((row) => `<article class="card veh-mod-card" data-module-id="${escapeHTML(row.id)}">
        <header class="veh-mod-head">
          <div class="veh-mod-title"><span class="veh-mod-name">${escapeHTML(row.name)}</span><span class="veh-mod-count">${row.taskCount ? `${row.doneCount}/${row.taskCount} 项完成` : '手动进度'}</span></div>
          <b class="veh-mod-pct">${row.progress}%</b>
        </header>
        ${progressHTML(row.progress, { tone: row.progress >= 100 ? 'success' : 'accent', size: 'thick', label: `${row.name}进度 ${row.progress}%` })}
        <div class="veh-mod-tasks">${row.tasks.length ? taskList(row.tasks) : `<div class="veh-mod-empty">${icon('kanban', 15)}<span>暂无任务 · 当前按模块手动进度 ${row.manualProgress}% 显示</span></div>`}</div>
        <footer class="veh-mod-foot">${addBtn(row.id)}<span class="dim micro">${row.drivenByTasks ? '进度 = 本模块任务平均完成度' : '添加任务后由任务自动驱动'}</span></footer>
      </article>`).join('')}
      ${unassigned.length ? `<article class="card veh-mod-card is-unassigned">
        <header class="veh-mod-head"><div class="veh-mod-title"><span class="veh-mod-name">未归入模块的任务</span><span class="veh-mod-count">${unassigned.length} 项</span></div></header>
        ${taskList(unassigned)}
      </article>` : ''}
    </div>
  </section>`;
}

function openVehicleModulesModal(vehicle, ctx) {
  const rows = vehicleModuleRows(vehicle, ctx.data.tasks || []);
  const hasTasks = new Map(rows.map((row) => [row.id, row.taskCount]));
  let draft = (Array.isArray(vehicle.modules) && vehicle.modules.length
    ? normalizeModules(vehicle.modules)
    : defaultModulesForType(vehicle.type || '重装')).map((item) => ({ ...item }));
  const body = `<div class="veh-mod-editor">
    <div class="veh-mod-editor-note">${icon('info', 13)}<span>模块进度：该模块下有任务时按任务平均完成度计算；没有任务时使用「手动进度」。删除模块不会删除任务，它们会归入「未归入模块」。</span></div>
    <div class="veh-mod-editor-list" data-mod-editor-list></div>
    <div class="row gap-8 wrap">
      <button class="btn subtle sm" type="button" data-mod-add>${icon('plus', 13)}添加模块</button>
      <button class="btn ghost sm" type="button" data-mod-default>${icon('rotate', 13)}按车型恢复默认（${escapeHTML(vehicle.type || '自定义')}）</button>
    </div>
  </div>`;
  const modal = openModal({
    title: '自定义车辆进度模块',
    subtitle: `「${vehicle.name || '未命名车辆'}」· 模块可自由增删改名，进度由模块内任务驱动`,
    iconName: 'layers',
    body,
    footer: `<button type="button" class="btn ghost" data-modal-close>取消</button><button type="button" class="btn primary" data-mod-save>${icon('save', 15)}保存模块</button>`,
    onMount(el) {
      const host = el.querySelector('[data-mod-editor-list]');
      const renderList = () => {
        if (!host) return;
        host.innerHTML = draft.length ? draft.map((item, index) => `<div class="veh-mod-edit-row" data-mod-row="${index}">
          <span class="veh-mod-drag" aria-hidden="true">${icon('layers', 14)}</span>
          <input class="input" type="text" maxlength="16" value="${escapeHTML(item.name)}" data-mod-name="${index}" aria-label="模块名称" placeholder="模块名称">
          <label class="veh-mod-manual" title="${hasTasks.get(item.id) ? '该模块已有任务，进度由任务计算' : '暂无任务时生效的手动进度'}"><span>手动</span><input type="range" min="0" max="100" step="1" value="${clamp(round(num(item.progress)), 0, 100)}" data-mod-progress="${index}" ${hasTasks.get(item.id) ? 'disabled' : ''}><output data-mod-progress-out="${index}">${clamp(round(num(item.progress)), 0, 100)}%</output></label>
          <button class="icon-btn sm" type="button" data-mod-up="${index}" title="上移" ${index === 0 ? 'disabled' : ''}>↑</button>
          <button class="icon-btn sm" type="button" data-mod-down="${index}" title="下移" ${index === draft.length - 1 ? 'disabled' : ''}>↓</button>
          <button class="icon-btn sm danger" type="button" data-mod-del="${index}" title="删除模块">${icon('trash', 13)}</button>
        </div>`).join('') : '<div class="veh-mod-empty">暂无模块，点击下方「添加模块」。</div>';
      };
      const readDraft = () => {
        el.querySelectorAll('[data-mod-row]').forEach((row) => {
          const index = Number(row.dataset.modRow);
          const item = draft[index];
          if (!item) return;
          const nameEl = row.querySelector('[data-mod-name]');
          if (nameEl && nameEl.value.trim()) item.name = nameEl.value.trim();
          const progEl = row.querySelector('[data-mod-progress]');
          if (progEl && !progEl.disabled) item.progress = clamp(round(num(progEl.value)), 0, 100);
        });
      };
      renderList();
      el.addEventListener('input', (event) => {
        const target = event.target;
        if (target instanceof HTMLInputElement && target.matches('[data-mod-progress]')) {
          const out = el.querySelector(`[data-mod-progress-out="${target.dataset.modProgress}"]`);
          if (out) out.textContent = `${target.value}%`;
        }
      });
      el.addEventListener('click', (event) => {
        const target = event.target instanceof Element ? event.target : null;
        if (!target) return;
        if (target.closest('[data-mod-add]')) {
          readDraft();
          if (draft.length >= 12) { toast('最多 12 个模块', 'warning'); return; }
          draft.push({ id: uid('mod'), name: `新模块 ${draft.length + 1}`, progress: 0 });
          renderList();
          return;
        }
        if (target.closest('[data-mod-default]')) {
          draft = defaultModulesForType(vehicle.type || '重装').map((item) => ({ ...item }));
          renderList();
          toast(`已载入「${vehicle.type || '自定义'}」默认模块`, 'info');
          return;
        }
        const delBtn = target.closest('[data-mod-del]');
        if (delBtn) {
          readDraft();
          draft.splice(Number(delBtn.dataset.modDel), 1);
          renderList();
          return;
        }
        const upBtn = target.closest('[data-mod-up]');
        if (upBtn) {
          readDraft();
          const index = Number(upBtn.dataset.modUp);
          if (index > 0) { [draft[index - 1], draft[index]] = [draft[index], draft[index - 1]]; renderList(); }
          return;
        }
        const downBtn = target.closest('[data-mod-down]');
        if (downBtn) {
          readDraft();
          const index = Number(downBtn.dataset.modDown);
          if (index < draft.length - 1) { [draft[index + 1], draft[index]] = [draft[index], draft[index + 1]]; renderList(); }
          return;
        }
        if (target.closest('[data-mod-save]')) {
          readDraft();
          const saveBtn = el.querySelector('[data-mod-save]');
          if (saveBtn) saveBtn.disabled = true;
          const modules = normalizeModules(draft);
          const current = (ctx.data.vehicles || []).find((item) => item.id === vehicle.id) || vehicle;
          void saveRecord('vehicles', current.id, { ...current, modules })
            .then(() => {
              modal.close();
              toast('已保存车辆进度模块', 'success');
            })
            .catch((error) => {
              if (saveBtn) saveBtn.disabled = false;
              toast(error?.message || '保存模块失败', 'error');
            });
        }
      });
    },
  });
  return modal;
}

function openVehicleOwnersModal(vehicle, ctx) {
  const members = [...(ctx.data.members || [])].sort(byOrderThenId);
  const currentIds = Array.isArray(vehicle.ownerIds) && vehicle.ownerIds.length
    ? vehicle.ownerIds
    : (vehicle.ownerId ? [vehicle.ownerId] : []);
  const selected = new Set(currentIds);
  const body = `<div class="veh-owners-modal">
    <div class="veh-mod-editor-note">${icon('info', 13)}<span>可同时选择多位负责人（列表第一位为主负责人）；也可以取消全部选择。</span></div>
    <div class="multi-field veh-owner-list">${members.length ? members.map((member) => `<label class="multi-opt"><input type="checkbox" value="${escapeHTML(member.id)}" ${selected.has(member.id) ? 'checked' : ''} data-owner-check><span>${escapeHTML(member.name || '未命名队员')}${member.role ? ` · ${escapeHTML(member.role)}` : ''}</span></label>`).join('') : '<span class="dim micro">暂无队员，可先在队员页添加队员。</span>'}</div>
  </div>`;
  const modal = openModal({
    title: '设置车辆负责人',
    subtitle: `「${vehicle.name || '未命名车辆'}」· 支持多人共同负责`,
    iconName: 'users',
    body,
    footer: `<button type="button" class="btn ghost" data-modal-close>取消</button><button type="button" class="btn primary" data-veh-owners-save>${icon('save', 15)}保存</button>`,
    onMount(el) {
      el.addEventListener('click', (event) => {
        const target = event.target instanceof Element ? event.target : null;
        if (!target || !target.closest('[data-veh-owners-save]')) return;
        const checked = new Set(Array.from(el.querySelectorAll('[data-owner-check]:checked')).map((input) => input.value));
        const ids = members.map((member) => member.id).filter((id) => checked.has(id));
        const saveBtn = el.querySelector('[data-veh-owners-save]');
        if (saveBtn) saveBtn.disabled = true;
        const current = (ctx.data.vehicles || []).find((item) => item.id === vehicle.id) || vehicle;
        void saveRecord('vehicles', current.id, { ...current, ownerIds: ids, ownerId: ids[0] || '' })
          .then(() => {
            modal.close();
            toast(ids.length ? `已更新车辆负责人（${ids.length} 人）` : '已清除车辆负责人', 'success');
          })
          .catch((error) => {
            if (saveBtn) saveBtn.disabled = false;
            toast(error?.message || '保存负责人失败', 'error');
          });
      });
    },
  });
  return modal;
}

function openQuickTaskForm(vehicle, moduleId, ctx) {
  const user = ctx.state?.user || null;
  const defaults = { vehicleId: vehicle.id, moduleId: moduleId || '' };
  if (user?.group) defaults.category = user.group;
  if (user?.memberId) defaults.assigneeIds = [user.memberId];
  openRecordForm('tasks', { defaults });
}

async function quickAdvanceTask(vehicle, task, action, ctx) {
  const rawTask = (ctx.data.tasks || []).find((item) => item.id === task.id) || task;
  const rawVehicle = (ctx.data.vehicles || []).find((item) => item.id === vehicle.id) || vehicle;
  const tasksAll = ctx.data.tasks || [];
  const beforeModules = vehicleModuleRows(rawVehicle, tasksAll);
  const beforeOverall = vehicleOverallWithTasks(rawVehicle, tasksAll);
  const beforeModule = beforeModules.find((row) => row.id === String(rawTask.moduleId || ''));
  const user = ctx.state?.user || null;
  let patch;
  let label;
  if (action === 'done') {
    patch = { progress: 100, status: '已完成' };
    label = '标记完成';
  } else {
    const delta = Number(action) || 0;
    const before = clamp(round(num(rawTask.progress)), 0, 100);
    const nextProgress = clamp(before + delta, 0, 100);
    let status = rawTask.status || '待开始';
    if (nextProgress >= 100) status = '已完成';
    else if (status === '已完成') status = '进行中';
    else if (status === '待开始' && nextProgress > 0) status = '进行中';
    patch = { progress: nextProgress, status };
    label = delta > 0 ? `+${delta}%` : `${delta}%`;
  }
  const nextTask = { ...rawTask, ...patch };
  const updates = Array.isArray(rawTask.updates) ? rawTask.updates.slice(-19) : [];
  updates.push({
    at: new Date().toISOString(),
    by: user?.displayName || '本机',
    byId: user?.id || '',
    progress: nextTask.progress,
    status: nextTask.status,
    note: `快捷汇报 ${label}`,
  });
  nextTask.updates = updates;
  try {
    await saveRecord('tasks', rawTask.id, nextTask);
    const afterVehicle = (ctx.state?.summary?.vehicles || []).find((item) => item.id === rawVehicle.id);
    const afterTasks = ctx.state?.data?.tasks || [];
    const afterModules = vehicleModuleRows(afterVehicle || rawVehicle, afterTasks);
    const afterModule = afterModules.find((row) => row.id === String(rawTask.moduleId || ''));
    const afterOverall = afterVehicle?.overall ?? vehicleOverallWithTasks(rawVehicle, afterTasks);
    const parts = [];
    if (beforeModule && afterModule) parts.push(`${afterModule.name} ${beforeModule.progress}% → ${afterModule.progress}%`);
    parts.push(`整车 ${beforeOverall}% → ${afterOverall}%`);
    toast(`「${rawTask.title || '任务'}」${label} · ${parts.join(' · ')}`, 'success');
  } catch (error) {
    toast(error?.message || '任务更新失败', 'error');
  }
}

function openVehicleStyleModal(vehicle, ctx) {
  const visual = vehicleVisual(vehicle);
  let pickedIcon = visual.icon;
  let pickedTone = visual.tone;
  const body = `<div class="veh-style-wrap">
    <div class="veh-style-preview">
      <span class="v-ico veh-style-preview-ico" data-style-preview style="--v-color:${visual.color}">${icon(visual.icon, 26)}</span>
      <div class="veh-style-preview-text">
        <b>${escapeHTML(vehicle.name || '未命名车辆')}</b>
        <small>${escapeHTML(vehicle.code || '—')} · ${escapeHTML(vehicle.type || '自定义')} · 图标与主题色会显示在车辆选择、详情、进度矩阵、维护与采购页面</small>
      </div>
    </div>
    <div class="veh-style-section">
      <div class="veh-block-label">${icon('grid', 12)}选择车辆图标</div>
      <div class="veh-style-grid" role="group" aria-label="选择车辆图标">
        ${VEHICLE_ICON_OPTIONS.map((item) => `<button type="button" class="veh-style-opt${item.id === pickedIcon ? ' active' : ''}" data-style-icon="${escapeHTML(item.id)}" title="${escapeHTML(item.name)}" aria-label="${escapeHTML(item.name)}" aria-pressed="${item.id === pickedIcon}">${icon(item.id, 19)}</button>`).join('')}
      </div>
    </div>
    <div class="veh-style-section">
      <div class="veh-block-label">${icon('sparkles', 12)}选择主题色</div>
      <div class="veh-style-tones" role="group" aria-label="选择主题色">
        ${VEHICLE_TONE_OPTIONS.map((item) => `<button type="button" class="veh-style-tone${item.id === pickedTone ? ' active' : ''}" data-style-tone="${escapeHTML(item.id)}" data-tone-color="${escapeHTML(item.color)}" style="--tone-color:${escapeHTML(item.color)}" aria-pressed="${item.id === pickedTone}"><span class="veh-style-dot" aria-hidden="true"></span>${escapeHTML(item.name)}</button>`).join('')}
      </div>
    </div>
    <div class="veh-style-hint">${icon('info', 13)} 喜欢当前风格？也可以留空使用「按车型默认」：英雄=盾牌、步兵=准星、哨兵=雷达、工程=扳手、空中=火箭。</div>
  </div>`;
  const modal = openModal({
    title: '自定义车辆图标与颜色',
    subtitle: `「${vehicle.name || '未命名车辆'}」外观个性化`,
    iconName: 'sparkles',
    body,
    footer: `<button type="button" class="btn ghost" data-modal-close>取消</button><button type="button" class="btn primary" data-style-save>${icon('save', 15)}保存样式</button>`,
    onMount(el) {
      const preview = el.querySelector('[data-style-preview]');
      const paint = () => {
        const toneMeta = VEHICLE_TONE_OPTIONS.find((item) => item.id === pickedTone) || VEHICLE_TONE_OPTIONS[0];
        if (preview) {
          preview.innerHTML = icon(pickedIcon, 26);
          preview.style.setProperty('--v-color', toneMeta.color);
        }
      };
      el.addEventListener('click', (event) => {
        const target = event.target instanceof Element ? event.target : null;
        if (!target) return;
        const iconBtn = target.closest('[data-style-icon]');
        if (iconBtn) {
          pickedIcon = iconBtn.dataset.styleIcon;
          el.querySelectorAll('[data-style-icon]').forEach((btn) => {
            const active = btn.dataset.styleIcon === pickedIcon;
            btn.classList.toggle('active', active);
            btn.setAttribute('aria-pressed', String(active));
          });
          paint();
          return;
        }
        const toneBtn = target.closest('[data-style-tone]');
        if (toneBtn) {
          pickedTone = toneBtn.dataset.styleTone;
          el.querySelectorAll('[data-style-tone]').forEach((btn) => {
            const active = btn.dataset.styleTone === pickedTone;
            btn.classList.toggle('active', active);
            btn.setAttribute('aria-pressed', String(active));
          });
          paint();
          return;
        }
        if (target.closest('[data-style-save]')) {
          const button = el.querySelector('[data-style-save]');
          if (button) button.disabled = true;
          const current = (ctx.data.vehicles || []).find((item) => item.id === vehicle.id) || vehicle;
          void saveRecord('vehicles', current.id, { ...current, icon: pickedIcon, tone: pickedTone })
            .then(() => {
              modal.close();
              toast('已更新车辆图标与主题色', 'success');
            })
            .catch((error) => {
              if (button) button.disabled = false;
              toast(error?.message || '保存失败，请稍后再试', 'error');
            });
        }
      });
    },
  });
  return modal;
}

function openPartModal(kind, vehicle, ctx, existing) {
  const meta = PART_META[kind];
  const isMachined = kind === 'machined';
  const manufacturers = [...(ctx.data.manufacturers || [])].sort((a, b) => Number(b.favorite === true) - Number(a.favorite === true)
    || String(a.name || '').localeCompare(String(b.name || ''), 'zh-Hans-CN'));
  const selectedId = existing?.supplierId || '';
  const customName = existing?.supplierName || '';
  const customActive = !selectedId && Boolean(customName);
  const options = [
    '<option value="">未指定</option>',
    ...manufacturers.map((m) => {
      const fav = m.favorite === true;
      const proc = String(m.processes || '').split(/[,，、]/)[0].trim();
      return `<option value="${escapeHTML(m.id)}"${String(m.id) === String(selectedId) ? ' selected' : ''}>${fav ? '★ ' : ''}${escapeHTML(m.name || '未命名加工商')}${fav ? '（优质收藏）' : ''}${proc ? ` · ${escapeHTML(proc)}` : ''}</option>`;
    }),
    `<option value="__custom__"${customActive ? ' selected' : ''}>自定义（手动填写名称）</option>`,
  ].join('');
  const v = (x) => escapeHTML(x === undefined || x === null ? '' : String(x));
  const field = (id, label, control, full = false) => `<div class="field${full ? ' full' : ''}" data-part-field="${id}"><label class="field-label" for="${id}"><span>${label}</span></label>${control}<div class="field-error">请填写有效内容</div></div>`;
  const body = `<form id="veh-part-form" class="form-grid" novalidate>
    ${field('pp-name', '零件名称 *', `<input class="input" id="pp-name" name="name" type="text" maxlength="60" placeholder="${isMachined ? '如 云台底板' : '如 M3508 无刷电机'}" value="${v(existing?.name || '')}" autocomplete="off">`, true)}
    ${field('pp-spec', '规格 / 材质 / 工艺', `<input class="input" id="pp-spec" name="spec" type="text" maxlength="80" placeholder="${isMachined ? '如 6061-T6 · 阳极氧化黑' : '如 官方 P19 减速箱 · 24V'}" value="${v(existing?.spec || '')}" autocomplete="off">`, true)}
    ${field('pp-qty', '数量', `<input class="input" id="pp-qty" name="qty" type="number" min="1" step="1" inputmode="numeric" value="${v(existing?.qty ?? 1)}">`)}
    ${field('pp-price', '单价（元）', `<input class="input" id="pp-price" name="unitPrice" type="number" min="0" step="0.01" inputmode="decimal" placeholder="0.00" value="${v(existing?.unitPrice ?? '')}">`)}
    ${field('pp-supplier', isMachined ? '加工商 / 供应商' : '供应商', `<select class="select" id="pp-supplier" name="supplierId">${options}</select>`)}
    <div class="field" data-part-field="pp-custom"><label class="field-label" for="pp-custom"><span>自定义${meta.unitLabel}名称</span></label><input class="input" id="pp-custom" name="supplierName" type="text" maxlength="60" placeholder="如 大疆教育商城 / 本地五金店" value="${v(customName)}" autocomplete="off"><div class="field-error">请填写名称</div></div>
    ${field('pp-link', '购买 / 报价链接（可选）', `<input class="input" id="pp-link" name="link" type="url" maxlength="300" placeholder="https://..." value="${v(existing?.link || '')}" autocomplete="off">`, true)}
    ${field('pp-note', '备注（可选）', `<input class="input" id="pp-note" name="note" type="text" maxlength="120" placeholder="交期、备件、议价说明……" value="${v(existing?.note || '')}" autocomplete="off">`, true)}
  </form>`;
  const footer = `<button type="button" class="btn ghost" data-modal-close>取消</button><button type="submit" form="veh-part-form" class="btn primary" data-part-submit>${icon('save', 15)}${existing ? '保存修改' : `添加${meta.label}`}</button>`;
  const modal = openModal({
    title: existing ? `编辑${meta.label}` : `添加${meta.label}`,
    subtitle: `「${vehicle.name || '未命名车辆'}」· ${meta.label}清单`,
    iconName: meta.iconName,
    body,
    footer,
    onMount(el) {
      const form = el.querySelector('#veh-part-form');
      const sel = el.querySelector('#pp-supplier');
      const customWrap = el.querySelector('[data-part-field="pp-custom"]');
      const customInput = el.querySelector('#pp-custom');
      const syncCustom = () => {
        const show = sel.value === '__custom__';
        customWrap.hidden = !show;
      };
      syncCustom();
      sel.addEventListener('change', syncCustom);
      form.addEventListener('submit', async (event) => {
        event.preventDefault();
        const nameInc = form.querySelector('#pp-name');
        const qtyInc = form.querySelector('#pp-qty');
        const priceInc = form.querySelector('#pp-price');
        const linkInc = form.querySelector('#pp-link');
        const specInc = form.querySelector('#pp-spec');
        const noteInc = form.querySelector('#pp-note');
        const mark = (input, bad) => { const wrap = input.closest('.field'); if (wrap) wrap.classList.toggle('invalid', bad); };
        const nameVal = nameInc.value.trim();
        const qtyVal = Number(qtyInc.value);
        const priceVal = priceInc.value.trim() === '' ? 0 : Number(priceInc.value);
        const custom = sel.value === '__custom__';
        const customVal = customInput.value.trim();
        let bad = false;
        if (!nameVal) { mark(nameInc, true); bad = true; } else mark(nameInc, false);
        if (!Number.isFinite(qtyVal) || qtyVal < 1) { mark(qtyInc, true); bad = true; } else mark(qtyInc, false);
        if (!Number.isFinite(priceVal) || priceVal < 0) { mark(priceInc, true); bad = true; } else mark(priceInc, false);
        if (custom && !customVal) { mark(customInput, true); bad = true; } else mark(customInput, false);
        const linkVal = linkInc.value.trim();
        if (linkVal && !/^https?:\/\//i.test(linkVal)) { mark(linkInc, true); bad = true; } else mark(linkInc, false);
        if (bad) { toast('请检查标红的字段', 'warning'); return; }
        const parts = Array.isArray(vehicle[meta.field]) ? vehicle[meta.field] : [];
        const partId = existing?.id || uid('part');
        const nextPart = normalizePart({
          id: partId,
          name: nameVal,
          spec: specInc.value.trim(),
          qty: Math.round(qtyVal),
          unitPrice: priceVal,
          supplierId: custom ? '' : sel.value,
          supplierName: custom ? customVal : '',
          link: linkVal,
          note: noteInc.value.trim(),
          reimbId: existing?.reimbId || '',
          txnId: existing?.txnId || '',
          purchased: existing?.purchased === true,
        }, kind);
        const nextParts = existing
          ? parts.map((part) => (part.id === existing.id ? nextPart : part))
          : [...parts, nextPart];
        const submit = el.querySelector('[data-part-submit]');
        if (submit) submit.disabled = true;
        try {
          await saveRecord('vehicles', vehicle.id, { ...vehicle, [meta.field]: nextParts });
          modal.close();
          toast(`${meta.label}「${nameVal}」已保存`, 'success');
        } catch (error) {
          if (submit) submit.disabled = false;
          toast(error?.message || '保存失败，请稍后再试', 'error');
        }
      });
    },
  });
  return modal;
}

async function removePart(kind, vehicle, partId) {
  const meta = PART_META[kind];
  const parts = Array.isArray(vehicle[meta.field]) ? vehicle[meta.field] : [];
  const part = parts.find((item) => item.id === partId);
  if (!part) return;
  const ok = await uiConfirmDialog({
    title: `移除${meta.label}「${part.name || '未命名零件'}」？`,
    message: '该零件会从本车清单中移除，不影响其他车辆；已保存的采购记录将同步到其他设备。',
    confirmText: '移除',
    danger: true,
  });
  if (!ok) return;
  try {
    await saveRecord('vehicles', vehicle.id, { ...vehicle, [meta.field]: parts.filter((item) => item.id !== partId) });
    toast(`已移除${meta.label}「${part.name || '未命名零件'}」`, 'success');
  } catch (error) {
    toast(error?.message || '移除失败，请稍后再试', 'error');
  }
}

function openPartsReimbModal(kind, vehicle, ctx) {
  const meta = PART_META[kind] || PART_META.standard;
  const manufacturers = ctx.data.manufacturers || [];
  const summary = partsSummary(vehicle, manufacturers);
  const section = kind === 'machined' ? summary.machined : summary.standard;
  const unlinked = section.items.filter((part) => !partLinked(part));
  if (!unlinked.length) {
    toast(`没有可发起报销的${meta.label}（可能已关联报销或采购流水）`, 'info');
    return null;
  }
  const vehicleName = String(vehicle.name || '未命名车辆');
  const budgets = [...(ctx.data.budgets || [])].sort(byOrderThenId);
  const total = Math.round(unlinked.reduce((sum, part) => sum + num(part.subtotal), 0) * 100) / 100;
  const defaultTitle = `零件报销 · ${vehicleName} · ${meta.label}`;
  const defaultBudget = guessBudgetId(budgets, unlinked, kind);
  const budgetOptions = [
    '<option value="">未分类</option>',
    ...budgets.map((budget) => `<option value="${escapeHTML(budget.id)}"${String(budget.id) === String(defaultBudget) ? ' selected' : ''}>${escapeHTML(budget.name || '未命名分类')}</option>`),
  ].join('');
  const names = unlinked.slice(0, 4).map((part) => escapeHTML(part.name || '未命名零件')).join('、');
  const namesPreview = `${names}${unlinked.length > 4 ? ` 等 ${unlinked.length} 项` : ''}`;
  const body = `<form id="veh-reimb-form" class="form-grid" novalidate>
    <div class="field full"><label class="field-label" for="veh-reimb-title"><span>报销标题</span></label><input class="input" id="veh-reimb-title" type="text" maxlength="80" value="${escapeHTML(defaultTitle)}" autocomplete="off"><div class="field-error">请填写报销标题</div></div>
    <div class="field"><label class="field-label" for="veh-reimb-budget"><span>预算分类</span></label><select class="select" id="veh-reimb-budget">${budgetOptions}</select></div>
    <div class="field"><label class="field-label" for="veh-reimb-amount"><span>报销金额（元）</span></label><input class="input" id="veh-reimb-amount" type="number" min="0.01" step="0.01" inputmode="decimal" value="${escapeHTML(String(total))}"><div class="field-error">请输入大于 0 的金额</div></div>
    <div class="field full"><label class="field-label" for="veh-reimb-note"><span>备注<span class="hint">可选</span></span></label><input class="input" id="veh-reimb-note" type="text" maxlength="120" placeholder="采购说明、发票或交期备注" autocomplete="off"></div>
    <div class="notice accent veh-reimb-notice full">${icon('info', 15)}<div>将为「${escapeHTML(vehicleName)}」关联 <strong>${unlinked.length}</strong> 项未关联${escapeHTML(meta.label)}并回写 <code>reimbId</code>，避免重复报销：<span class="veh-reimb-names">${namesPreview}</span></div></div>
  </form>`;

  const modal = openModal({
    title: `发起${meta.label}报销`,
    subtitle: `${vehicleName}${vehicle.code ? ` · ${vehicle.code}` : ''} · 仅包含未关联报销或流水的零件`,
    iconName: 'receipt',
    body,
    footer: `<button type="button" class="btn ghost" data-modal-close>取消</button><button type="submit" form="veh-reimb-form" class="btn primary" data-veh-reimb-submit>${icon('receipt', 15)}确认发起报销</button>`,
    onMount(el) {
      const form = el.querySelector('#veh-reimb-form');
      const titleInput = el.querySelector('#veh-reimb-title');
      const amountInput = el.querySelector('#veh-reimb-amount');
      const budgetSelect = el.querySelector('#veh-reimb-budget');
      const noteInput = el.querySelector('#veh-reimb-note');
      const submit = el.querySelector('[data-veh-reimb-submit]');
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
          const latest = (ctx.data.vehicles || []).find((item) => String(item?.id) === String(vehicle.id)) || vehicle;
          await createReimbursementFromParts({
            vehicle: latest,
            title,
            budgetId: String(budgetSelect?.value || ''),
            amount: Math.round(amount * 100) / 100,
            note: String(noteInput?.value || '').trim(),
            parts: unlinked.map((part) => String(part.id || '')).filter(Boolean),
          });
          modal.close();
          toast(`已发起报销，${unlinked.length} 项${meta.label}已回写关联`, 'success');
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
}

/* --------------------------------------------------------------------------
   Page render
   -------------------------------------------------------------------------- */

export async function render(root, ctx) {
  bindUnload();
  const vehicles = ctx.summary.vehicles;
  const wanted = ctx.route.query.vehicle;
  const selected = vehicles.find((item) => item.id === wanted) || vehicles[0] || null;
  const actions = `<button class="btn subtle" type="button" data-import-target="vehicles">${icon('upload', 15)}导入车辆表格</button><button class="btn primary" type="button" data-action="add-vehicle">${icon('plus', 15)}新增车辆</button>`;

  if (!selected) {
    root.innerHTML = `
      ${pageHead({ eyebrow: 'FLEET · 3D LAB', title: '车辆与 3D 整车设计', subtitle: '把整车 STEP / SLDPRT 设计放在本地 3D 全息台上检视；每台车的四维进度、预算、标准件/加工件采购与在编状态都在这里。', actions })}
      <div class="card pad">${emptyHTML({ iconName: 'car', title: '还没有车辆', text: '创建第一台车辆后，即可查看四维进度、导入 STEP / SLDPRT 设计做 3D 临时预览，管理标准件与加工件采购，并一键启动 SolidWorks / Bambu Studio。', action: `<button class="btn primary" type="button" data-action="add-vehicle">${icon('plus', 15)}新增第一台车辆</button>` })}</div>`;
    root.querySelectorAll('[data-action="add-vehicle"]').forEach((btn) => btn.addEventListener('click', () => openRecordForm('vehicles')));
    return;
  }

  const info = previewInfo(selected);
  const manufacturers = ctx.data.manufacturers || [];
  const parts = partsSummary(selected, manufacturers);
  const rawVehicle = () => (ctx.data.vehicles || []).find((item) => item.id === selected.id) || selected;
  const saveVehiclePatch = async (patch, message) => {
    const current = rawVehicle();
    try {
      await saveRecord('vehicles', current.id, { ...current, ...patch });
      if (message) toast(message, 'success');
    } catch (error) {
      toast(error?.message || '保存失败，请稍后再试', 'error');
    }
  };

  root.innerHTML = `
    ${pageHead({
    eyebrow: 'FLEET · 3D LAB',
    title: '车辆与 3D 整车设计',
    subtitle: 'STEP / SLDPRT 整车设计本地 3D 预览；四维进度、预算、标准件/加工件采购与在编维护一屏掌握，文件不上传、不入库。',
    actions,
  })}
    ${vehiclePickerHTML(vehicles, selected)}
    <div class="veh-layout">
      ${viewerHTML(selected, info)}
      <aside class="veh-side">
        ${detailHTML(selected, ctx)}
        ${financeHTML(selected, ctx, parts)}
        ${launchHTML(ctx)}
        <section class="notice accent veh-privacy-note">
          ${icon('shield', 17)}
          <div><strong>临时预览说明</strong><br>导入的 STEP / SLDPRT / 图片只存在于浏览器内存，不会写入本地数据库、不会同步到服务器；刷新页面或点击“还原”即清除。解析、线框投影与渲染完全由本机完成。</div>
        </section>
      </aside>
    </div>
    ${modulesBoardHTML(selected, ctx)}
    ${partsHTML(selected, ctx, parts)}
    ${cncSitesHTML()}
    ${matrixHTML(vehicles, ctx)}
    <div data-veh-compare>${compareSectionHTML(vehicles, selected)}</div>`;

  /* ---------------- Viewer interaction ---------------- */
  const stage = root.querySelector('#veh-stage');
  const orbit = root.querySelector('#veh-orbit');
  const plane = root.querySelector('#veh-plane');
  const image = root.querySelector('#veh-image');
  const fileInput = root.querySelector('#veh-file');
  const dropOverlay = root.querySelector('[data-drop-overlay]');
  const view = getView(selected.id);
  let raf = 0;
  let lastTime = 0;
  let destroyed = false;
  let lastCadDraw = 0;

  const drawCad = (force = false) => {
    const preview = previews.get(selected.id);
    const canvas = root.querySelector('#veh-cad');
    if (!preview || preview.kind !== 'step' || !canvas) return;
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    if (!force && now - lastCadDraw < 40) return;
    lastCadDraw = now;
    try {
      drawCadModel(canvas, preview.model, view, cadPalette());
    } catch (_) {
      /* 绘制失败不打断交互 */
    }
  };

  const paintTransform = () => {
    orbit.style.transform = viewTransform(view);
    const yawEl = root.querySelector('[data-hud-yaw]');
    const pitchEl = root.querySelector('[data-hud-pitch]');
    const zoomEl = root.querySelector('[data-hud-zoom]');
    if (yawEl) yawEl.textContent = `${view.yaw.toFixed(0)}°`;
    if (pitchEl) pitchEl.textContent = `${view.pitch.toFixed(0)}°`;
    if (zoomEl) zoomEl.textContent = `${view.zoom.toFixed(2)}×`;
    const autoBtn = root.querySelector('[data-view="auto"]');
    if (autoBtn) {
      autoBtn.classList.toggle('active', view.auto);
      autoBtn.setAttribute('aria-pressed', String(view.auto));
    }
    const isoBtn = root.querySelector('[data-view="iso"]');
    if (isoBtn) isoBtn.classList.toggle('active', Math.abs(view.yaw - VIEW_DEFAULTS.yaw) < 1 && Math.abs(view.pitch - VIEW_DEFAULTS.pitch) < 1);
    drawCad(false);
  };

  const tick = (time) => {
    if (destroyed) return;
    if (!view.auto) { raf = 0; return; }
    if (!lastTime) lastTime = time;
    const delta = Math.min(64, time - lastTime);
    lastTime = time;
    if (document.visibilityState === 'visible') {
      view.yaw += delta * 0.022;
      if (view.yaw > 360) view.yaw -= 360;
      paintTransform();
    }
    raf = window.requestAnimationFrame(tick);
  };

  const setAuto = (enabled) => {
    view.auto = enabled;
    if (enabled && !raf) {
      lastTime = 0;
      raf = window.requestAnimationFrame(tick);
    }
    paintTransform();
  };

  const setView = (name) => {
    if (name === 'iso') { Object.assign(view, { yaw: VIEW_DEFAULTS.yaw, pitch: VIEW_DEFAULTS.pitch, zoom: 1, auto: false }); }
    else if (name === 'front') { Object.assign(view, { yaw: 0, pitch: 0, zoom: 1.04, auto: false }); }
    else if (name === 'top') { Object.assign(view, { yaw: 0, pitch: 62, zoom: 1, auto: false }); }
    else if (name === 'reset') { Object.assign(view, { ...VIEW_DEFAULTS }); }
    else if (name === 'zoom-in') { view.zoom = clamp(view.zoom + 0.12, 0.62, 1.9); }
    else if (name === 'zoom-out') { view.zoom = clamp(view.zoom - 0.12, 0.62, 1.9); }
    else if (name === 'auto') { setAuto(!view.auto); return; }
    if (!view.auto && raf) { window.cancelAnimationFrame(raf); raf = 0; }
    saveViewState(selected.id, view);
    paintTransform();
  };

  root.querySelectorAll('[data-view]').forEach((btn) => {
    btn.addEventListener('click', () => setView(btn.dataset.view));
  });

  // Pointer drag orbit
  let drag = null;
  stage.addEventListener('pointerdown', (event) => {
    if (event.button !== 0 && event.pointerType === 'mouse') return;
    if (event.target.closest('button, a, input, select, .veh-meta')) return;
    drag = { id: event.pointerId, x: event.clientX, y: event.clientY, yaw: view.yaw, pitch: view.pitch };
    stage.classList.add('dragging');
    try { stage.setPointerCapture(event.pointerId); } catch (_) {}
    if (view.auto) setAuto(false);
    event.preventDefault();
  });
  stage.addEventListener('pointermove', (event) => {
    if (!drag || event.pointerId !== drag.id) return;
    const dx = event.clientX - drag.x;
    const dy = event.clientY - drag.y;
    view.yaw = drag.yaw + dx * 0.34;
    view.pitch = clamp(drag.pitch - dy * 0.26, -52, 78);
    paintTransform();
  });
  const endDrag = (event) => {
    if (!drag || (event.pointerId !== undefined && event.pointerId !== drag.id)) return;
    drag = null;
    stage.classList.remove('dragging');
    saveViewState(selected.id, view);
    drawCad(true);
  };
  stage.addEventListener('pointerup', endDrag);
  stage.addEventListener('pointercancel', endDrag);
  stage.addEventListener('lostpointercapture', endDrag);
  stage.addEventListener('wheel', (event) => {
    event.preventDefault();
    view.zoom = clamp(view.zoom - Math.sign(event.deltaY) * 0.08, 0.62, 1.9);
    saveViewState(selected.id, view);
    paintTransform();
  }, { passive: false });
  stage.addEventListener('dblclick', (event) => {
    if (event.target.closest('button')) return;
    setView('reset');
  });
  stage.addEventListener('keydown', (event) => {
    const keys = ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', '+', '=', '-', '_', '0', 'r', 'R'];
    if (!keys.includes(event.key)) return;
    event.preventDefault();
    if (event.key === 'ArrowLeft') view.yaw -= 8;
    else if (event.key === 'ArrowRight') view.yaw += 8;
    else if (event.key === 'ArrowUp') view.pitch = clamp(view.pitch - 6, -52, 78);
    else if (event.key === 'ArrowDown') view.pitch = clamp(view.pitch + 6, -52, 78);
    else if (event.key === '+' || event.key === '=') view.zoom = clamp(view.zoom + 0.1, 0.62, 1.9);
    else if (event.key === '-' || event.key === '_') view.zoom = clamp(view.zoom - 0.1, 0.62, 1.9);
    else if (event.key === '0' || event.key === 'r' || event.key === 'R') Object.assign(view, { ...VIEW_DEFAULTS });
    paintTransform();
  });

  // Temporary blueprint / CAD import
  const paintPreview = () => {
    const next = previewInfo(selected);
    const world = root.querySelector('.veh-world');
    const canvas = root.querySelector('#veh-cad');
    const metaBox = root.querySelector('#veh-meta');
    if (world) world.hidden = next.mode !== 'image';
    if (canvas) canvas.hidden = next.mode !== 'cad';
    if (metaBox) {
      metaBox.hidden = next.mode !== 'meta';
      if (next.mode === 'meta') {
        metaBox.innerHTML = `<div class="veh-meta-card">
          <span class="veh-meta-ico">${icon('cube', 34)}</span>
          <div class="veh-meta-title">${escapeHTML(next.name || '未命名设计文件')}</div>
          <div class="veh-meta-detail">${escapeHTML(next.detail || '')}</div>
          <div class="veh-meta-actions">
            <button class="btn primary sm" type="button" data-launch="solidworks">${icon('cube', 14)}用 SolidWorks 打开</button>
            <a class="btn ghost sm" href="#/vehicles">返回内置参考图</a>
          </div>
          <div class="veh-meta-hint">SLDPRT / SLDASM 为 SolidWorks 专有格式；在 SolidWorks 中另存为 STEP / STP 后导入，可在本页获得 3D 线框 / 网格预览。</div>
        </div>`;
        metaBox.querySelector('[data-launch="solidworks"]')?.addEventListener('click', () => launchShortcut('solidworks'));
      }
    }
    if (next.mode === 'image') {
      orbit.style.setProperty('--aspect', String(next.aspect || 1.5));
      image.src = next.src;
      image.alt = `${selected.name} 原理图`;
      plane.style.aspectRatio = String(next.aspect || 1.5);
    }
    const badge = root.querySelector('[data-preview-badge]');
    if (badge) {
      badge.textContent = next.badge;
      badge.className = `badge ${next.imported ? 'accent' : 'neutral'}`;
    }
    const removeBtn = root.querySelector('[data-action="remove-preview"]');
    if (removeBtn) removeBtn.hidden = !previews.has(selected.id);
    const nameEl = root.querySelector('[data-preview-name]');
    if (nameEl) nameEl.textContent = next.name;
    const detailEl = root.querySelector('[data-preview-detail]');
    if (detailEl) detailEl.textContent = next.detail;
    const fileIcon = root.querySelector('.veh-fileinfo-ico');
    if (fileIcon) fileIcon.innerHTML = icon(next.iconName || 'file', 15);
    if (next.mode === 'cad') drawCad(true);
  };

  const replacePreview = (nextPreview) => {
    const old = previews.get(selected.id);
    if (old?.url) { try { URL.revokeObjectURL(old.url); } catch (_) {} }
    previews.set(selected.id, nextPreview);
  };

  const loadImage = (file) => {
    if (file.size > 15 * 1024 * 1024) {
      toast('图片超过 15 MB，请压缩后再导入（仅临时预览，建议小于 5 MB）', 'warning');
      return;
    }
    const url = URL.createObjectURL(file);
    const probe = new Image();
    probe.onload = () => {
      const width = probe.naturalWidth || 1200;
      const height = probe.naturalHeight || 800;
      replacePreview({
        kind: 'image',
        url,
        name: file.name || '未命名原理图',
        width,
        height,
        aspect: clamp(width / height, 0.62, 2.2),
        size: file.size,
        detail: `${width} × ${height} px · ${formatBytes(file.size)} · 仅本机内存`,
      });
      view.zoom = 1;
      paintTransform();
      paintPreview();
      toast(`已临时载入 ${file.name || '原理图'} · 仅在本机预览`, 'success');
    };
    probe.onerror = () => {
      URL.revokeObjectURL(url);
      toast('无法解析这张图片，请确认文件未损坏', 'error');
    };
    probe.src = url;
  };

  const loadCadBuffer = async (file, isSld) => {
    const name = file.name || '';
    let res;
    try {
      const buffer = await file.arrayBuffer();
      res = parseCadFile(name, buffer);
    } catch (error) {
      toast(error?.message || '文件读取失败', 'error');
      return;
    }
    if (res.kind === 'step') {
      const model = compactModel(res.model);
      const hasGeo = Boolean(model && Array.isArray(model.points) && model.points.length > 0);
      if (!hasGeo) {
        replacePreview({
          kind: 'meta',
          name,
          size: file.size,
          detail: (model && model.error) || '未在 STEP 文件中找到可预览的几何',
          badge: 'STEP 未解析到几何',
        });
        paintPreview();
        toast('未在 STEP 文件中解析到可预览的几何，已显示文件信息', 'warning');
        return;
      }
      replacePreview({
        kind: 'step',
        model,
        name,
        size: file.size,
        detail: cadSummary(res.model),
      });
      Object.assign(view, { yaw: VIEW_DEFAULTS.yaw, pitch: VIEW_DEFAULTS.pitch, zoom: 1, auto: false });
      if (raf) { window.cancelAnimationFrame(raf); raf = 0; }
      paintTransform();
      paintPreview();
      toast(`已载入 STEP 整车设计 · ${cadSummary(res.model)}`, 'success');
      return;
    }
    if (res.kind === 'sldprt') {
      const cadInfo = res.info || {};
      if (cadInfo.preview && cadInfo.preview.bytes && cadInfo.preview.bytes.length) {
        const blob = new Blob([cadInfo.preview.bytes], { type: cadInfo.preview.mime || 'image/png' });
        const url = URL.createObjectURL(blob);
        const probe = new Image();
        probe.onload = () => {
          const width = probe.naturalWidth || 800;
          const height = probe.naturalHeight || 600;
          replacePreview({
            kind: 'sldprt',
            url,
            info: cadInfo,
            name,
            width,
            height,
            aspect: clamp(width / height, 0.62, 2.2),
            size: file.size,
            detail: `SLDPRT 内嵌预览 · ${width} × ${height} px · ${formatBytes(file.size)} · 仅本机内存`,
          });
          view.zoom = 1;
          paintTransform();
          paintPreview();
          toast(`已载入 ${name} 的 SLDPRT 内嵌缩略图 · 仅在本机预览`, 'success');
        };
        probe.onerror = () => {
          URL.revokeObjectURL(url);
          replacePreview({
            kind: 'meta',
            name,
            size: file.size,
            detail: `SLDPRT · ${formatBytes(file.size)} · 内嵌缩略图无法解析，可用 SolidWorks 打开`,
            badge: 'SLDPRT 文件信息',
          });
          paintPreview();
          toast('SLDPRT 内嵌缩略图无法解析，已显示文件信息', 'warning');
        };
        probe.src = url;
      } else {
        replacePreview({
          kind: 'meta',
          name,
          size: file.size,
          detail: `SLDPRT · ${formatBytes(file.size)}${cadInfo.ole ? ' · OLE 复合文档' : ''} · 未找到内嵌缩略图，可用 SolidWorks 打开`,
          badge: 'SLDPRT 文件信息',
        });
        paintPreview();
        toast(`已识别 ${isSld ? 'SLDPRT' : '设计'} 文件 · 无内嵌缩略图，可用 SolidWorks 打开`, 'info');
      }
      return;
    }
    toast(`无法识别的文件格式${res.reason ? `：${res.reason}` : ''}`, 'warning');
  };

  const loadFile = (file) => {
    if (!file) return;
    const name = file.name || '';
    const ext = (name.split('.').pop() || '').toLowerCase();
    const isImage = /^image\/(png|jpeg|webp|gif|svg\+xml)$/i.test(file.type || '')
      || ['png', 'jpg', 'jpeg', 'webp', 'gif', 'svg'].includes(ext);
    const isStep = ['step', 'stp'].includes(ext);
    const isSld = ['sldprt', 'sldasm'].includes(ext);
    if (isImage) { loadImage(file); return; }
    if (!isStep && !isSld) {
      toast('仅支持 STEP / STP / SLDPRT / SLDASM 整车设计，或 PNG / JPG / WebP / SVG 图片', 'warning');
      return;
    }
    if (isStep && file.size > 80 * 1024 * 1024) { toast('STEP 文件超过 80 MB，请简化模型后再导入', 'warning'); return; }
    if (isSld && file.size > 120 * 1024 * 1024) { toast('SLDPRT 文件超过 120 MB，暂不支持本地预览', 'warning'); return; }
    toast(`正在本机解析 ${name}…`, 'info');
    void loadCadBuffer(file, isSld);
  };

  root.querySelector('[data-action="import-blueprint"]')?.addEventListener('click', () => fileInput.click());
  root.querySelector('[data-action="remove-preview"]')?.addEventListener('click', () => {
    const old = previews.get(selected.id);
    if (!old) return;
    if (old.url) { try { URL.revokeObjectURL(old.url); } catch (_) {} }
    previews.delete(selected.id);
    paintPreview();
    toast('已还原为内置参考原理图', 'info');
  });
  fileInput.addEventListener('change', () => {
    loadFile(fileInput.files?.[0]);
    fileInput.value = '';
  });
  let dragDepth = 0;
  stage.addEventListener('dragenter', (event) => {
    if (!event.dataTransfer?.types?.includes('Files')) return;
    event.preventDefault();
    dragDepth += 1;
    dropOverlay.hidden = false;
    stage.classList.add('is-dropping');
  });
  stage.addEventListener('dragover', (event) => {
    if (!event.dataTransfer?.types?.includes('Files')) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
  });
  stage.addEventListener('dragleave', () => {
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) {
      dropOverlay.hidden = true;
      stage.classList.remove('is-dropping');
    }
  });
  stage.addEventListener('drop', (event) => {
    if (!event.dataTransfer?.files?.length) return;
    event.preventDefault();
    dragDepth = 0;
    dropOverlay.hidden = true;
    stage.classList.remove('is-dropping');
    loadFile(event.dataTransfer.files[0]);
  });

  const onResize = () => drawCad(true);
  window.addEventListener('resize', onResize);

  /* ---------------- Vehicle actions ---------------- */
  root.querySelectorAll('[data-action="add-vehicle"]').forEach((btn) => {
    btn.addEventListener('click', () => openRecordForm('vehicles', {
      defaults: { order: vehicles.length + 1 },
    }));
  });
  root.querySelectorAll('[data-action="edit-vehicle"]').forEach((btn) => {
    btn.addEventListener('click', () => openRecordForm('vehicles', { id: selected.id }));
  });
  root.querySelectorAll('[data-action="edit-vehicle-style"]').forEach((btn) => {
    btn.addEventListener('click', () => openVehicleStyleModal(rawVehicle(), ctx));
  });
  root.querySelectorAll('[data-action="edit-vehicle-modules"]').forEach((btn) => {
    btn.addEventListener('click', () => openVehicleModulesModal(rawVehicle(), ctx));
  });
  root.querySelectorAll('[data-action="edit-vehicle-owners"]').forEach((btn) => {
    btn.addEventListener('click', () => openVehicleOwnersModal(rawVehicle(), ctx));
  });
  root.addEventListener('click', (event) => {
    const target = event.target instanceof Element ? event.target : null;
    if (!target) return;
    const taskBtn = target.closest('[data-task-step], [data-task-done], [data-task-edit]');
    if (taskBtn) {
      const task = (ctx.data.tasks || []).find((item) => item.id === taskBtn.dataset.taskId);
      if (!task) return;
      if (taskBtn.hasAttribute('data-task-edit')) {
        openRecordForm('tasks', { id: task.id });
        return;
      }
      const action = taskBtn.hasAttribute('data-task-done') ? 'done' : taskBtn.dataset.taskStep;
      void quickAdvanceTask(selected, task, action, ctx);
      return;
    }
    const addBtn = target.closest('[data-veh-task-add]');
    if (addBtn) openQuickTaskForm(rawVehicle(), addBtn.dataset.moduleId || '', ctx);
  });
  root.querySelector('[data-action="delete-vehicle"]')?.addEventListener('click', async () => {
    const ok = await uiConfirmDialog({
      title: `删除「${selected.name}」？`,
      message: '车辆记录会被移入删除队列并从界面移除，删除会同步到其他设备。关联任务与流水不会被级联删除，它们会显示为未关联车辆。如需恢复，请使用数据备份。',
      confirmText: '删除车辆',
    });
    if (!ok) return;
    try {
      await deleteRecord('vehicles', selected.id);
      toast(`已删除 ${selected.name}`, 'success');
      if (wanted === selected.id) window.location.hash = '#/vehicles';
    } catch (error) {
      toast(error?.message || '删除失败', 'error');
    }
  });
  root.querySelectorAll('[data-launch]').forEach((btn) => {
    btn.addEventListener('click', () => launchShortcut(btn.dataset.launch));
  });
  root.querySelectorAll('[data-vehicle-row]').forEach((row) => {
    row.addEventListener('click', (event) => {
      if (event.target.closest('a, button')) return;
      window.location.hash = `#/vehicles?vehicle=${encodeURIComponent(row.dataset.vehicleRow)}`;
    });
  });
  root.querySelector('[data-action="fullscreen-viewer"]')?.addEventListener('click', async () => {
    const card = root.querySelector('.veh-viewer-card');
    if (!card) return;
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else if (card.requestFullscreen) await card.requestFullscreen();
    } catch (_) {
      toast('当前浏览器不支持全屏预览', 'warning');
    }
  });

  /* ---------------- Parts purchase actions ---------------- */
  root.addEventListener('click', (event) => {
    const target = event.target instanceof Element
      ? event.target.closest('[data-part-add], [data-part-edit], [data-part-del], [data-part-fav], [data-parts-reimb], [data-parts-action]')
      : null;
    if (!target || !root.contains(target)) return;
    const vehicle = rawVehicle();
    if (target.dataset.partsReimb) {
      openPartsReimbModal(target.dataset.partsReimb === 'machined' ? 'machined' : 'standard', vehicle, ctx);
      return;
    }
    if (target.dataset.partAdd) {
      openPartModal(target.dataset.partAdd, vehicle, ctx, null);
      return;
    }
    if (target.dataset.partEdit) {
      const kind = target.dataset.partKind === 'machined' ? 'machined' : 'standard';
      const list = Array.isArray(vehicle[PART_META[kind].field]) ? vehicle[PART_META[kind].field] : [];
      const existing = list.find((part) => part.id === target.dataset.partEdit);
      if (existing) openPartModal(kind, vehicle, ctx, existing);
      return;
    }
    if (target.dataset.partDel) {
      const kind = target.dataset.partKind === 'machined' ? 'machined' : 'standard';
      void removePart(kind, vehicle, target.dataset.partDel);
      return;
    }
    if (target.dataset.partFav) {
      const manufacturersList = ctx.data.manufacturers || [];
      const mfr = manufacturersList.find((item) => item.id === target.dataset.partFav);
      if (!mfr) return;
      const nextFav = mfr.favorite !== true;
      void saveRecord('manufacturers', mfr.id, { ...mfr, favorite: nextFav })
        .then(() => toast(nextFav ? `已收藏「${mfr.name || '加工商'}」为优质供应商` : `已取消收藏「${mfr.name || '加工商'}」`, 'success'))
        .catch((error) => toast(error?.message || '保存失败', 'error'));
      return;
    }
    if (target.dataset.partsAction === 'copy-quote') {
      void copyText(quoteText(vehicle, partsSummary(selected, manufacturers)), '已复制整批询价清单');
    }
  });

  const unbindCharts = bindChartInteractions(root);
  root.addEventListener('change', (event) => {
    const target = event.target;
    if (target instanceof HTMLSelectElement && target.matches('[data-compare-vehicle]')) {
      compareVehicleId = target.value;
      const holder = root.querySelector('[data-veh-compare]');
      if (holder) holder.innerHTML = compareSectionHTML(vehicles, selected);
      return;
    }
    if (target instanceof HTMLInputElement && target.matches('[data-batch-total]')) {
      const value = target.value.trim() === '' ? 0 : Number(target.value);
      if (!Number.isFinite(value) || value < 0) {
        toast('整批报价需为不小于 0 的数字', 'warning');
        return;
      }
      void saveVehiclePatch({ batchQuoteTotal: Math.round(value * 100) / 100 }, value > 0 ? '已保存整批报价' : '已清除整批报价');
      return;
    }
    if (target instanceof HTMLInputElement && target.matches('[data-batch-note]')) {
      void saveVehiclePatch({ batchQuoteNote: target.value.trim().slice(0, 120) }, '已保存议价说明');
    }
  });

  paintTransform();
  paintPreview();
  return () => {
    destroyed = true;
    if (raf) window.cancelAnimationFrame(raf);
    window.removeEventListener('resize', onResize);
    unbindCharts();
  };
}
