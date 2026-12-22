// All-in-One 总控层：提醒中心、快捷操作、队伍战报、采购导出与命令面板扩展
import { icon } from './icons.js';
import { ALERT_LEVEL_META, buildAlerts, buildProcurementCSV, buildTeamReport, fleetProcurement } from './insights.js';
import { CNC_QUOTE_SITES, vehicleVisual } from './vehicle-model.js';
import { closeModal, copyText, emptyHTML, openModal, toast } from './ui.js';
import { openAppearancePanel } from './appearance.js';
import { escapeHTML, fmtMoney, fmtNumber, todayISO } from './utils.js';

let alertsCleanup = null;

export function downloadTextFile(filename, text, mime = 'text/plain;charset=utf-8') {
  try {
    const blob = new Blob([text], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.style.display = 'none';
    document.body.append(a);
    a.click();
    a.remove();
    window.setTimeout(() => { try { URL.revokeObjectURL(url); } catch (_) {} }, 800);
    return true;
  } catch (_) {
    toast('下载失败，请检查浏览器下载权限', 'error');
    return false;
  }
}

export function exportProcurementCSV(state) {
  const csv = buildProcurementCSV(state?.data || {});
  const ok = downloadTextFile(`采购与报价清单-${todayISO()}.csv`, csv, 'text/csv;charset=utf-8');
  if (ok) toast('已导出采购与报价清单 CSV', 'success');
  return ok;
}

/* --------------------------------------------------------------------------
   提醒中心（顶栏铃铛）
   -------------------------------------------------------------------------- */

export function currentAlerts(state) {
  return buildAlerts(state?.data || {}, state?.summary || null, { status: state?.status || {} });
}

export function bellBadge(state) {
  const alerts = currentAlerts(state);
  const count = alerts.counts.danger + alerts.counts.warning;
  return {
    count,
    total: alerts.counts.total,
    level: alerts.counts.danger > 0 ? 'danger' : alerts.counts.warning > 0 ? 'warning' : 'info',
    alerts,
  };
}

export function closeAlertsPanel() {
  if (typeof alertsCleanup === 'function') {
    try { alertsCleanup(); } catch (_) {}
    alertsCleanup = null;
  }
  document.querySelectorAll('.aa-alerts-pop').forEach((el) => el.remove());
}

function runAlertAction(action, handlers) {
  if (!action) return;
  if (action.type === 'route') handlers.navigate(action.route, action.query || {});
  else if (action.type === 'form') handlers.openRecordForm(action.collection, { id: action.id });
  else if (action.type === 'sync') document.getElementById('sync-pill')?.click();
  else if (action.type === 'launch') handlers.launchShortcut?.(action.target);
}

export function openAlertsPanel(state, handlers = {}) {
  const existing = document.querySelector('.aa-alerts-pop');
  if (existing) {
    closeAlertsPanel();
    return;
  }
  closeAlertsPanel();
  const alerts = currentAlerts(state);
  const anchor = document.getElementById('aa-alerts-btn');
  const pop = document.createElement('div');
  pop.className = 'aa-alerts-pop';
  pop.setAttribute('role', 'dialog');
  pop.setAttribute('aria-label', '提醒中心');
  if (anchor) {
    const rect = anchor.getBoundingClientRect();
    pop.style.top = `${Math.round(rect.bottom + 6)}px`;
    pop.style.right = `${Math.max(8, Math.round(window.innerWidth - rect.right))}px`;
  }
  const counts = alerts.counts;
  const itemsHTML = alerts.items.length
    ? alerts.items.map((item, index) => {
      const meta = ALERT_LEVEL_META[item.level] || ALERT_LEVEL_META.info;
      const category = alerts.categoryLabel?.[item.category] || '';
      return `<button type="button" class="aa-alert-item level-${escapeHTML(item.level)}" data-aa-alert-index="${index}">
        <span class="aa-alert-ico">${icon(meta.icon || 'bell', 15)}</span>
        <span class="aa-alert-main">
          <span class="aa-alert-title">${escapeHTML(item.title || '')}</span>
          ${item.detail ? `<span class="aa-alert-detail">${escapeHTML(item.detail)}</span>` : ''}
          <span class="aa-alert-meta"><span class="aa-alert-tag">${escapeHTML(meta.label || '')}</span>${category ? `<span class="aa-alert-cat">${escapeHTML(category)}</span>` : ''}</span>
        </span>
        <span class="aa-alert-arrow">${icon('chevronRight', 13)}</span>
      </button>`;
    }).join('')
    : emptyHTML({ iconName: 'checkCircle', title: '当前没有需要关注的提醒', text: '任务、预算、报销、在编维护、打印与赞助节点都在正轨上。' });
  pop.innerHTML = `
    <div class="aa-alerts-head">
      <div class="aa-alerts-title">${icon('bell', 16)}<b>提醒中心</b><span class="aa-alerts-total">${counts.total} 条</span></div>
      <button type="button" class="icon-btn sm" data-aa-alerts-close aria-label="关闭提醒中心">${icon('close', 14)}</button>
    </div>
    <div class="aa-alerts-chips">
      <span class="aa-level-chip danger">${icon('alert', 11)}紧急 ${counts.danger}</span>
      <span class="aa-level-chip warning">${icon('bell', 11)}关注 ${counts.warning}</span>
      <span class="aa-level-chip info">${icon('info', 11)}提示 ${counts.info}</span>
    </div>
    <div class="aa-alerts-list">${itemsHTML}</div>
    <div class="aa-alerts-foot">
      <button type="button" class="btn subtle sm" data-aa-open-report>${icon('file', 13)}生成队伍战报</button>
      <a class="btn ghost sm" href="#/procurement" data-aa-goto-procurement>${icon('receipt', 13)}采购与报价中心</a>
      <button type="button" class="btn ghost sm" data-aa-open-import>${icon('upload', 13)}导入表格</button>
    </div>`;
  document.body.append(pop);

  const closeOnOutside = (event) => {
    if (!pop.contains(event.target) && !(anchor && anchor.contains(event.target))) closeAlertsPanel();
  };
  const closeOnKey = (event) => {
    if (event.key === 'Escape') {
      closeAlertsPanel();
      anchor?.focus?.();
    }
  };
  window.setTimeout(() => {
    document.addEventListener('mousedown', closeOnOutside);
    document.addEventListener('keydown', closeOnKey);
  }, 0);
  alertsCleanup = () => {
    document.removeEventListener('mousedown', closeOnOutside);
    document.removeEventListener('keydown', closeOnKey);
  };

  pop.addEventListener('click', (event) => {
    const target = event.target instanceof Element ? event.target : null;
    if (!target) return;
    if (target.closest('[data-aa-alerts-close]')) {
      closeAlertsPanel();
      return;
    }
    if (target.closest('[data-aa-open-report]')) {
      closeAlertsPanel();
      openReportModal(state);
      return;
    }
    if (target.closest('[data-aa-open-import]')) {
      closeAlertsPanel();
      handlers.openImport?.();
      return;
    }
    if (target.closest('[data-aa-goto-procurement]')) {
      closeAlertsPanel();
      return;
    }
    const itemBtn = target.closest('[data-aa-alert-index]');
    if (itemBtn) {
      const item = alerts.items[Number(itemBtn.dataset.aaAlertIndex)];
      closeAlertsPanel();
      runAlertAction(item?.action, handlers);
    }
  });
}

/* --------------------------------------------------------------------------
   快捷操作面板
   -------------------------------------------------------------------------- */

export function openQuickActions(handlers = {}) {
  const { state, navigate, openRecordForm, launchShortcut, refresh, openImport } = handlers;
  const groups = [
    {
      title: '新建记录',
      items: [
        { label: '任务', sub: '研发待办', icon: 'kanban', run: () => openRecordForm('tasks') },
        { label: '收支流水', sub: '采购 / 收入', icon: 'receipt', run: () => openRecordForm('transactions') },
        { label: '报销单', sub: '提交报销', icon: 'wallet', run: () => openRecordForm('reimbursements') },
        { label: '车辆', sub: '研发车辆', icon: 'car', run: () => openRecordForm('vehicles') },
        { label: '队员', sub: '成员信息', icon: 'users', run: () => openRecordForm('members') },
        { label: '额外项目', sub: '独立核算', icon: 'rocket', run: () => openRecordForm('projects') },
        { label: '加工商', sub: '外协供应商', icon: 'factory', run: () => openRecordForm('manufacturers') },
        { label: '赞助商', sub: '赞助与回款', icon: 'handshake', run: () => openRecordForm('sponsors') },
        { label: '预算分类', sub: '额度设置', icon: 'folder', run: () => openRecordForm('budgets') },
      ],
    },
    {
      title: '导入与数据',
      items: [
        { label: '导入表格 / 文档', sub: 'CSV · XLSX · DOCX · Markdown', icon: 'upload', run: () => openImport?.() },
        { label: '导出采购清单 CSV', sub: '全车队零件与报价', icon: 'download', run: () => exportProcurementCSV(state) },
        { label: '刷新数据', sub: '重新载入本地数据', icon: 'refresh', run: () => refresh?.() },
        { label: '立即同步', sub: state?.localSettings?.syncServerUrl ? '推送并拉取' : '前往同步设置', icon: 'sync', run: () => document.getElementById('sync-pill')?.click() },
      ],
    },
    {
      title: '总控与分析',
      items: [
        { label: '生成队伍战报', sub: 'Markdown 一键汇总', icon: 'file', run: () => openReportModal(state) },
        { label: '采购与报价中心', sub: '全车队比价与整批询价', icon: 'receipt', run: () => navigate?.('procurement') },
        { label: '车辆维护 · 在编管理', sub: '状态切换与维护记录', icon: 'wrench', run: () => navigate?.('maintenance') },
        { label: '大屏展示', sub: '对外展示 · 队伍进度 / 任务 / 队员', icon: 'monitor', run: () => navigate?.('display') },
        { label: '任务协作', sub: '轻量任务 · 未完成 / 完成 · 日周月赛季', icon: 'checkCircle', run: () => navigate?.('tasks') },
        { label: '文档归档', sub: 'Markdown 文档 · 导入 / 导出 / 模板', icon: 'file', run: () => navigate?.('docs') },
        { label: '车辆与 3D', sub: 'STEP / SLDPRT 预览与零件', icon: 'car', run: () => navigate?.('vehicles') },
        { label: '外观与个性化', sub: '皮肤 · 背景图（仅本机）· 强调色 · 密度', icon: 'sparkles', run: () => (handlers.openAppearance ? handlers.openAppearance() : openAppearancePanel()) },
        { label: '打开 SolidWorks', sub: '本机快捷启动', icon: 'cube', run: () => launchShortcut?.('solidworks') },
      ],
    },
    {
      title: 'CNC 在线报价',
      items: CNC_QUOTE_SITES.map((site) => ({
        label: site.name,
        sub: site.tag || '在线报价',
        icon: 'external',
        run: () => { window.open(site.url, '_blank', 'noopener,noreferrer'); },
      })),
    },
  ];
  const body = `<div class="aa-quick-groups">${groups.map((group, gi) => `
    <section class="aa-quick-group">
      <div class="aa-quick-group-title">${escapeHTML(group.title)}</div>
      <div class="aa-quick-grid">
        ${group.items.map((item, ii) => `<button type="button" class="aa-quick-btn" data-aa-quick="${gi}-${ii}">
          <span class="aa-quick-ico">${icon(item.icon, 17)}</span>
          <span class="aa-quick-text"><b>${escapeHTML(item.label)}</b><small>${escapeHTML(item.sub || '')}</small></span>
        </button>`).join('')}
      </div>
    </section>`).join('')}</div>`;
  const modal = openModal({
    title: '快捷操作',
    subtitle: 'All-in-One 一站式工作台 · 新建、导入、分析、报价与维护入口',
    iconName: 'sparkles',
    size: 'lg',
    body,
    footer: `<button type="button" class="btn ghost" data-modal-close>关闭</button>`,
    onMount(el) {
      el.addEventListener('click', (event) => {
        const btn = event.target instanceof Element ? event.target.closest('[data-aa-quick]') : null;
        if (!btn) return;
        const [gi, ii] = String(btn.dataset.aaQuick).split('-').map(Number);
        const item = groups[gi]?.items[ii];
        if (!item) return;
        closeModal();
        window.setTimeout(() => item.run(), 30);
      });
    },
  });
  return modal;
}

/* --------------------------------------------------------------------------
   队伍战报弹窗
   -------------------------------------------------------------------------- */

export function openReportModal(state) {
  const markdown = buildTeamReport(state?.data || {}, state?.summary || null, { status: state?.status || {} });
  const stamp = todayISO();
  const modal = openModal({
    title: '队伍战报 · Markdown',
    subtitle: '一键汇总队伍进度、预算、采购、在编维护、打印与待关注提醒',
    iconName: 'file',
    size: 'lg',
    body: `<div class="aa-report-wrap">
      <div class="aa-report-meta">
        <span>${icon('info', 13)} 共 ${fmtNumber(markdown.length)} 字符 · 可直接粘贴到群公告 / 周报，或交给 AI 分析</span>
        <span class="aa-report-stamp">${escapeHTML(stamp)}</span>
      </div>
      <pre class="aa-report" data-aa-report>${escapeHTML(markdown)}</pre>
    </div>`,
    footer: `<button type="button" class="btn ghost" data-modal-close>关闭</button>
      <button type="button" class="btn subtle" data-aa-copy-report>${icon('copy', 14)}复制 Markdown</button>
      <button type="button" class="btn primary" data-aa-download-report>${icon('download', 14)}下载 .md</button>`,
    onMount(el) {
      el.querySelector('[data-aa-copy-report]')?.addEventListener('click', () => { void copyText(markdown, '已复制队伍战报 Markdown'); });
      el.querySelector('[data-aa-download-report]')?.addEventListener('click', () => {
        const ok = downloadTextFile(`RoboMonitor-队伍战报-${stamp}.md`, markdown, 'text/markdown;charset=utf-8');
        if (ok) toast('已下载队伍战报 Markdown', 'success');
      });
    },
  });
  return modal;
}

/* --------------------------------------------------------------------------
   命令面板扩展：加工商 / 赞助商 / 预算分类 / 采购零件 / 在编车辆 / 导入与战报动作
   -------------------------------------------------------------------------- */

export function extraCommandItems(state, handlers = {}) {
  const items = [];
  const data = state?.data || {};
  for (const mfr of data.manufacturers || []) {
    items.push({
      id: `mfr:${mfr.id}`,
      group: '加工商', title: String(mfr.name || '未命名加工商'),
      sub: `${mfr.status || '合作中'} · 评分 ${Number(mfr.rating || 0).toFixed(1)} · ${mfr.processes || '未登记工艺'}${mfr.favorite === true ? ' · ★ 优质收藏' : ''}`,
      aliases: `${mfr.processes || ''} ${mfr.contact || ''} cnc 供应商 加工 收藏`,
      icon: 'factory',
      action: () => handlers.openRecordForm?.('manufacturers', { id: mfr.id }),
    });
  }
  for (const sponsor of data.sponsors || []) {
    items.push({
      id: `sponsor:${sponsor.id}`,
      group: '赞助商', title: String(sponsor.name || '未命名赞助商'),
      sub: `${sponsor.type || '现金'} · ${sponsor.status || '洽谈中'} · ${fmtMoney(sponsor.amount)}`,
      aliases: `${sponsor.type || ''} ${sponsor.status || ''} 赞助 回款`,
      icon: 'handshake',
      action: () => handlers.openRecordForm?.('sponsors', { id: sponsor.id }),
    });
  }
  for (const budget of data.budgets || []) {
    items.push({
      id: `budget:${budget.id}`,
      group: '预算分类', title: String(budget.name || '未命名分类'),
      sub: `额度 ${fmtMoney(budget.amount)}${budget.note ? ` · ${budget.note}` : ''}`,
      aliases: '预算 财务 分类',
      icon: 'folder',
      action: () => handlers.openRecordForm?.('budgets', { id: budget.id }),
    });
  }
  const fleet = fleetProcurement(data);
  let partCount = 0;
  for (const group of fleet.groups) {
    for (const item of group.items) {
      if (partCount >= 60) break;
      partCount += 1;
      items.push({
        id: `part:${item.vehicleId}:${item.id}`,
        group: '采购零件', title: `${item.name}${item.spec ? ` · ${item.spec}` : ''}`,
        sub: `${item.vehicleName} · ${item.kind === 'machined' ? '加工件' : '标准件'} · ${fmtMoney(item.subtotal, { decimals: true })} · ${item.supplierName}`,
        aliases: `${item.spec || ''} ${item.supplierName} ${item.vehicleName} 零件 采购 报价`,
        icon: item.kind === 'machined' ? 'wrench' : 'link',
        action: () => handlers.navigate?.('vehicles', { vehicle: item.vehicleId }),
      });
    }
    if (partCount >= 60) break;
  }
  for (const vehicle of state?.summary?.vehicles || []) {
    if (vehicle.commissioned !== true) continue;
    const visual = vehicleVisual(vehicle);
    items.push({
      id: `maint:${vehicle.id}`,
      group: '在编车辆', title: String(vehicle.name || '未命名车辆'),
      sub: `正式在编 · ${vehicle.serviceStatus || '待命中'} · ${vehicle.code || '—'}`,
      aliases: `${vehicle.code || ''} 维护 在编 状态`,
      icon: visual.icon,
      action: () => handlers.navigate?.('maintenance', { vehicle: vehicle.id }),
    });
  }
  items.push(
    {
      id: 'act:report', isAction: true, group: '快捷操作', title: '生成队伍战报（Markdown）',
      sub: '一键汇总进度、预算、采购、维护与提醒', aliases: '周报 战报 总结 导出 markdown report',
      icon: 'file', action: () => openReportModal(state),
    },
    {
      id: 'act:import', isAction: true, group: '快捷操作', title: '导入表格 / 文档',
      sub: 'CSV / TSV / Markdown / JSON / Excel(.xlsx) / Word(.docx) 智能识别', aliases: '导入 表格 文档 excel csv docx xlsx 识别 import',
      icon: 'upload', action: () => handlers.openImport?.(),
    },
    {
      id: 'act:procurement', isAction: true, group: '快捷操作', title: '打开采购与报价中心',
      sub: '全车队零件、供应商比价与整批询价', aliases: '采购 报价 供应商 零件 比价 procurement',
      icon: 'receipt', action: () => handlers.navigate?.('procurement'),
    },
    {
      id: 'act:maintenance', isAction: true, group: '快捷操作', title: '打开车辆维护 · 在编管理',
      sub: '状态切换（待命中 / 调试中 / 维护中 / 退役）与记录', aliases: '维护 在编 退役 调试 maintenance',
      icon: 'wrench', action: () => handlers.navigate?.('maintenance'),
    },
    {
      id: 'act:export-csv', isAction: true, group: '快捷操作', title: '导出全车队采购清单 CSV',
      sub: '含车辆、类型、数量、单价、小计、供应商/加工商', aliases: '导出 csv excel 采购 表格',
      icon: 'download', action: () => exportProcurementCSV(state),
    },
    {
      id: 'act:appearance', isAction: true, group: '快捷操作', title: '外观与个性化（背景图 / 强调色 / 密度）',
      sub: '更换艺术风格、背景图片、强调色与界面密度；背景图仅保存在本机浏览器，登录偏好可同步至个人配置', aliases: '外观 背景 背景图 壁纸 主题色 强调色 密度 个性化 appearance theme',
      icon: 'sparkles', action: () => (handlers.openAppearance ? handlers.openAppearance() : openAppearancePanel()),
    },
  );
  for (const site of CNC_QUOTE_SITES) {
    items.push({
      id: `act:cnc:${site.id}`, isAction: true, group: '快捷操作', title: `CNC 在线报价：${site.name}`,
      sub: `${site.tag || '在线报价'} · ${site.desc || ''}`, aliases: `cnc 报价 加工 ${site.name}`,
      icon: 'external', action: () => { window.open(site.url, '_blank', 'noopener,noreferrer'); },
    });
  }
  void ALERT_LEVEL_META;
  return items;
}

export function disposeAllInOne() {
  closeAlertsPanel();
}
