import { api } from './api.js';
import { icon } from './icons.js';
import { openRecordForm } from './forms.js';
import { launchShortcut } from './launch.js';
import {
  loadBootstrap, state, refreshData, syncNow, saveLocalSettings,
} from './store.js';
import { openModal, toast } from './ui.js';
import {
  escapeHTML, fmtDate, fmtTime, relativeTime, safeUrl,
} from './utils.js';
import {
  bellBadge, disposeAllInOne, extraCommandItems, openAlertsPanel, openQuickActions, openReportModal,
} from './allinone.js';
import { openImportWizard } from './import-dialog.js';
import { initAppearance, openAppearancePanel, loadAppearance, saveAppearance } from './appearance.js';
import { setUserContext, setViewSeason } from './store.js';
import {
  fetchAuthStatus, fetchMePrefs, renderAuthScreen, openAccountPanel, openUserAdminModal, updateMyPrefs,
} from './auth.js';
import * as seasons from './pages/seasons.js';
import * as display from './pages/display.js';
import * as tasksLite from './pages/tasks-lite.js';
import * as docs from './pages/docs.js';

import * as dashboard from './pages/dashboard.js';
import * as vehicles from './pages/vehicles.js';
import * as maintenance from './pages/maintenance.js';
import * as procurement from './pages/procurement.js';
import * as progress from './pages/progress.js';
import * as finance from './pages/finance.js';
import * as members from './pages/members.js';
import * as manufacturers from './pages/manufacturers.js';
import * as sponsors from './pages/sponsors.js';
import * as printers from './pages/printers.js';
import * as settings from './pages/settings.js';

const ROUTES = {
  display: { label: '大屏展示', title: '对外展示大屏', icon: 'monitor', render: display.render },
  tasks: { label: '任务协作', title: '任务协作', icon: 'checkCircle', render: tasksLite.render },
  docs: { label: '文档归档', title: '文档与归档', icon: 'file', render: docs.render },
  dashboard: { label: '总览', title: '队伍总览', icon: 'dashboard', render: dashboard.render },
  vehicles: { label: '车辆与 3D', title: '车辆与 3D', icon: 'car', render: vehicles.render },
  maintenance: { label: '车辆维护', title: '车辆维护 · 在编管理', icon: 'wrench', render: maintenance.render },
  procurement: { label: '采购报价', title: '采购与报价中心', icon: 'receipt', render: procurement.render },
  progress: { label: '进度跟踪', title: '进度跟踪', icon: 'kanban', render: progress.render },
  finance: { label: '财务预算', title: '财务预算', icon: 'wallet', render: finance.render },
  members: { label: '队员进度', title: '队员进度', icon: 'users', render: members.render },
  manufacturers: { label: '加工商', title: '加工商汇总', icon: 'factory', render: manufacturers.render },
  sponsors: { label: '赞助商', title: '赞助商汇总', icon: 'handshake', render: sponsors.render },
  printers: { label: '打印机', title: '打印机与制造', icon: 'printer', render: printers.render },
  seasons: { label: '赛季与归档', title: '赛季与归档', icon: 'layers', render: seasons.render },
  settings: { label: '设置', title: '设置', icon: 'settings', render: settings.render },
};

const NAV_SECTIONS = [
  { label: '工作台', routes: ['display', 'tasks', 'docs'] },
  { label: '战情', routes: ['dashboard', 'vehicles', 'maintenance'] },
  { label: '研发', routes: ['progress', 'members'] },
  { label: '经营', routes: ['finance', 'procurement', 'manufacturers', 'sponsors'] },
  { label: '智造', routes: ['printers'] },
  { label: '系统', routes: ['seasons', 'settings'] },
];

let shellReady = false;
let currentRoute = null;
let cleanupPage = null;
let pageIntervals = [];
let globalTimer = 0;
let syncingUi = false;

function parseHash() {
  const hash = window.location.hash.replace(/^#\/?/, '');
  const [name, queryString = ''] = hash.split('?');
  const key = ROUTES[name] ? name : 'dashboard';
  return { name: key, query: Object.fromEntries(new URLSearchParams(queryString)) };
}

function launchImportWizard(options = {}) {
  try {
    openImportWizard(options);
  } catch (error) {
    toast(error?.message || '导入向导加载失败，请刷新后重试', 'error');
  }
}

function navigate(name, query = {}) {
  const qs = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined && value !== null && value !== '') qs.set(key, value);
  }
  window.location.hash = `#/${name}${qs.toString() ? `?${qs}` : ''}`;
}

function resolveTheme(pref) {
  if (pref === 'dark' || pref === 'light') return pref;
  return window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

function applyTheme(pref = state.localSettings?.theme || 'system') {
  const resolved = resolveTheme(pref);
  document.documentElement.dataset.theme = resolved;
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.content = resolved === 'dark' ? '#1b1c1f' : '#f2f3f5';
  try { localStorage.setItem('rm-theme', resolved); } catch (_) {}
  const btn = document.getElementById('theme-btn');
  if (btn) {
    btn.innerHTML = icon(resolved === 'dark' ? 'sun' : 'moon', 17);
    btn.title = resolved === 'dark' ? '切换到浅色主题' : '切换到深色主题';
  }
}

function navCount(route) {
  const summary = state.summary;
  if (route === 'progress') {
    const active = summary?.tasks ? summary.tasks.doing + summary.tasks.review + summary.tasks.blocked : 0;
    return active || '';
  }
  if (route === 'finance') return summary?.budget?.counts?.pendingCount || '';
  if (route === 'printers') return summary?.printers?.printing || '';
  if (route === 'maintenance') {
    const attention = (summary?.vehicles || []).filter((v) => v.serviceStatus === '维护中').length;
    return attention || '';
  }
  return '';
}

function navHTML() {
  return NAV_SECTIONS.map((section) => `<div class="nav-section"><div class="nav-label">${escapeHTML(section.label)}</div>${section.routes.map((name) => {
    const route = ROUTES[name];
    return `<a class="nav-item" href="#/${name}" data-route="${name}" title="${escapeHTML(route.label)}"><span class="nav-ico">${icon(route.icon, 18)}</span><span class="nav-text">${escapeHTML(route.label)}</span><span class="nav-count" data-count="${name}"></span></a>`;
  }).join('')}</div>`).join('');
}

function shellHTML() {
  return `
    <div class="app-shell" id="shell">
      <div class="nav-scrim" id="nav-scrim"></div>
      <aside class="sidebar" aria-label="主导航">
        <a class="sidebar-brand" href="#/dashboard" aria-label="RM 战情台首页">
          <img class="brand-mark" src="/assets/logo.svg" alt="" width="36" height="36">
          <div class="brand-text"><div class="brand-title">RM 战情台</div><div class="brand-sub">PROGRESS HUB · 2027</div></div>
        </a>
        <nav class="nav-scroll">${navHTML()}
        </nav>
        <div class="sidebar-foot">
          <a class="sidebar-status" href="#/settings" id="sidebar-status" title="同步与数据源设置">
            <span class="sidebar-status-mark" id="sidebar-status-mark">${icon('database', 16)}</span>
            <span class="sidebar-status-text">
              <span class="sidebar-status-title" id="sidebar-status-title">本地优先</span>
              <span class="sidebar-status-sub" id="sidebar-status-sub"><span class="dot success"></span>数据已就绪</span>
            </span>
          </a>
        </div>
      </aside>
      <div class="main">
        <header class="topbar">
          <button class="icon-btn topbar-menu" id="menu-btn" type="button" aria-label="打开导航">${icon('menu', 19)}</button>
          <div class="topbar-context" id="topbar-context">
            <span class="season-dot"></span><strong id="season-label">2027 赛季</strong><span class="ctx-sep">·</span><span class="ctx-muted" id="ctx-label">冬季研发期</span>
          </div>
          <div class="topbar-spacer"></div>
          <button class="search-trigger" id="search-trigger" type="button" aria-label="打开全局搜索">
            ${icon('search', 15)}<span class="search-label">搜索车辆、零件、加工商、任务…</span><kbd>Ctrl K</kbd>
          </button>
          <div class="quick-actions" aria-label="快捷启动">
            <button class="quick-action" type="button" data-launch="solidworks" title="打开 SolidWorks">${icon('cube', 15)}<span class="qa-label">SW</span></button>
            <button class="quick-action" type="button" data-launch="bambustudio" title="打开 Bambu Studio">${icon('printer', 15)}<span class="qa-label">Bambu</span></button>
            <button class="quick-action" type="button" data-launch="forum" title="打开 RoboMaster 论坛">${icon('globe', 15)}<span class="qa-label">论坛</span></button>
          </div>
          <button class="icon-btn topbar-icon" type="button" id="aa-import-btn" title="导入表格 / 文档（CSV / XLSX / DOCX / Markdown / JSON）" aria-label="导入表格或文档">${icon('upload', 17)}</button>
          <button class="icon-btn topbar-icon" type="button" id="aa-quick-btn" title="快捷操作与一站式入口" aria-label="快捷操作">${icon('plus', 17)}</button>
          <button class="icon-btn topbar-icon aa-bell" type="button" id="aa-alerts-btn" title="提醒中心" aria-label="提醒中心">${icon('bell', 17)}<span class="aa-bell-badge" id="aa-bell-badge" hidden></span></button>
          <button class="sync-pill" type="button" id="sync-pill" title="同步状态">${icon('cloud', 15)}<span class="sync-text">本地模式</span></button>
          <span class="topbar-divider"></span>
          <button class="icon-btn topbar-icon" type="button" id="aa-users-btn" title="用户与权限" aria-label="用户与权限" ${state.user?.role === 'admin' ? '' : 'hidden'}>${icon('shield', 17)}</button>
          <button class="icon-btn topbar-icon" type="button" id="aa-user-btn" title="${escapeHTML(state.user?.displayName || '账户')}" aria-label="账户与权限" ${state.user ? '' : 'hidden'}>${icon('users', 17)}</button>
          <button class="icon-btn topbar-icon" type="button" id="theme-btn" title="切换主题">${icon('sun', 17)}</button>
          <button class="icon-btn topbar-icon" type="button" id="refresh-btn" title="刷新数据">${icon('refresh', 17)}</button>
        </header>
        <main class="content" id="content"><div class="view" id="view"></div></main>
      </div>
    </div>`;
}

function updateChrome() {
  if (!shellReady) return;
  const seasonLabel = document.getElementById('season-label');
  if (seasonLabel) seasonLabel.textContent = state.viewSeasonName || state.summary?.team?.season || state.localSettings?.season || '2027 赛季';
  const ctxLabel = document.getElementById('ctx-label');
  if (ctxLabel) ctxLabel.textContent = `${fmtDate(new Date(), { year: true })} · ${state.summary?.team?.teamName || '战队战情'}${state.viewingArchive ? ' · 归档只读' : ''}`;
  document.documentElement.dataset.archive = state.viewingArchive ? '1' : '';
  for (const name of Object.keys(ROUTES)) {
    const el = document.querySelector(`.nav-item[data-route="${name}"]`);
    if (el) {
      el.classList.toggle('active', currentRoute?.name === name);
      const count = el.querySelector('[data-count]');
      if (count) {
        const value = navCount(name);
        count.textContent = value;
        count.style.display = value ? '' : 'none';
      }
    }
  }
  updateSyncChrome();
  updateLaunchChrome();
  updateBellChrome();
  document.title = `${currentRoute ? ROUTES[currentRoute.name].title : '总览'} · RM 战情台`;
}

function updateBellChrome() {
  const btn = document.getElementById('aa-alerts-btn');
  const badge = document.getElementById('aa-bell-badge');
  if (!btn || !badge) return;
  try {
    const info = bellBadge(state);
    if (info.count > 0) {
      badge.hidden = false;
      badge.textContent = info.count > 99 ? '99+' : String(info.count);
      badge.className = `aa-bell-badge level-${info.level}`;
    } else {
      badge.hidden = true;
      badge.textContent = '';
    }
    btn.title = info.total > 0
      ? `提醒中心 · ${info.alerts.counts.danger} 紧急 / ${info.alerts.counts.warning} 关注 / ${info.alerts.counts.info} 提示`
      : '提醒中心 · 暂无提醒';
    btn.setAttribute('aria-label', `提醒中心，${info.total} 条提醒`);
  } catch (_) {
    badge.hidden = true;
  }
}

function updateLaunchChrome() {
  const launch = state.status?.launch || {};
  document.querySelectorAll('[data-launch]').forEach((btn) => {
    const target = btn.dataset.launch;
    const info = target === 'forum' ? { found: true } : launch[target];
    const enabled = state.mode === 'local' && (target === 'forum' || info?.found);
    btn.classList.toggle('disabled', !enabled);
    btn.setAttribute('aria-disabled', String(!enabled));
    if (target === 'forum') btn.title = '打开 RoboMaster 论坛（bbs.robomaster.com）';
    else if (info?.found) btn.title = `打开 ${target === 'solidworks' ? 'SolidWorks' : 'Bambu Studio'}`;
    else btn.title = `未检测到 ${target === 'solidworks' ? 'SolidWorks' : 'Bambu Studio'}，点击前往设置`;
  });
}

function updateSyncChrome() {
  const pill = document.getElementById('sync-pill');
  if (!pill) return;
  const settings = state.localSettings || {};
  const sync = state.status?.sync || {};
  const configured = Boolean(settings.syncServerUrl);
  let text = '本地模式';
  let cls = '';
  let iconName = 'database';
  let title = '数据保存在本地，点击配置同步服务';
  if (configured) {
    if (syncingUi || sync.running) {
      text = '同步中';
      cls = 'spinning';
      iconName = 'sync';
      title = '正在与服务器同步';
    } else if (sync.lastError) {
      text = '同步异常';
      cls = 'error';
      iconName = 'alert';
      title = sync.lastError;
    } else if (sync.lastSyncAt) {
      const rel = relativeTime(sync.lastSyncAt);
      text = rel ? `已同步 · ${rel}` : '已同步';
      cls = 'ok';
      iconName = 'cloudCheck';
      title = `最近同步：${fmtDate(sync.lastSyncAt, { year: true })} ${fmtTime(sync.lastSyncAt)}（点击立即同步）`;
    } else {
      text = '待同步';
      cls = 'warn';
      iconName = 'cloud';
      title = '已配置同步服务器，等待第一次同步';
    }
  }
  pill.className = `sync-pill ${cls}`;
  pill.innerHTML = `${icon(iconName, 15)}<span class="sync-text">${escapeHTML(text)}</span>`;
  pill.title = title;

  const statusTitle = document.getElementById('sidebar-status-title');
  const statusSub = document.getElementById('sidebar-status-sub');
  const statusMark = document.getElementById('sidebar-status-mark');
  if (statusTitle && statusSub) {
    if (configured) {
      statusTitle.textContent = sync.lastError ? '同步需要关注' : '多端同步';
      statusSub.innerHTML = `<span class="dot ${sync.lastError ? 'danger' : 'success'}"></span>${escapeHTML(sync.lastError ? '查看同步设置' : `${sync.pending || 0} 条待推送`)}`;
      if (statusMark) statusMark.innerHTML = icon('cloudCheck', 16);
    } else {
      statusTitle.textContent = '本地优先';
      statusSub.innerHTML = `<span class="dot success"></span>数据已就绪 · v${escapeHTML(state.version || '1.0.0')}`;
      if (statusMark) statusMark.innerHTML = icon('database', 16);
    }
  }
}

function makeContext(route) {
  return {
    route,
    state,
    get summary() { return state.summary; },
    get data() { return state.data; },
    get localSettings() { return state.localSettings; },
    get capabilities() { return state.capabilities; },
    get status() { return state.status; },
    navigate,
    refresh: (reason = 'manual') => refreshData(reason),
    setInterval(fn, ms) {
      const id = window.setInterval(fn, ms);
      pageIntervals.push(id);
      return id;
    },
    openRecordForm,
  };
}

async function runPageCleanup() {
  for (const id of pageIntervals) window.clearInterval(id);
  pageIntervals = [];
  const cleanup = cleanupPage;
  cleanupPage = null;
  if (typeof cleanup === 'function') {
    try { await cleanup(); } catch (err) { console.error('页面清理失败', err); }
  }
}

async function renderRoute(opts = {}) {
  const route = parseHash();
  const routeChanged = !currentRoute || currentRoute.name !== route.name
    || JSON.stringify(currentRoute.query) !== JSON.stringify(route.query);
  currentRoute = route;
  const content = document.getElementById('content');
  const view = document.getElementById('view');
  if (!content || !view) return;
  const scrollTop = opts.preserveScroll ? content.scrollTop : 0;
  await runPageCleanup();
  updateChrome();
  view.innerHTML = '';
  if (state.viewingArchive) {
    const banner = document.createElement('div');
    banner.className = 'archive-banner';
    banner.innerHTML = `${icon('layers', 15)}<span>正在查看归档赛季「${escapeHTML(state.viewSeasonName || '历史赛季')}」· 只读视图</span><button class="btn subtle sm" type="button" data-archive-back>回到当前赛季</button>`;
    banner.querySelector('[data-archive-back]')?.addEventListener('click', () => {
      if (setViewSeason(state.activeSeasonId)) toast('已回到当前赛季', 'info');
    });
    view.append(banner);
  }
  const page = document.createElement('div');
  page.className = routeChanged ? 'page' : 'page no-enter';
  view.append(page);
  const ctx = makeContext(route);
  try {
    const maybeCleanup = await ROUTES[route.name].render(page, ctx);
    cleanupPage = typeof maybeCleanup === 'function' ? maybeCleanup : null;
  } catch (error) {
    console.error(`渲染 ${route.name} 失败`, error);
    page.innerHTML = `<div class="error-banner">${icon('alert', 20)}<div><h3>页面加载失败</h3><p>${escapeHTML(error?.message || error)}</p><button class="btn subtle mt-10" type="button" data-retry>重新加载</button></div></div>`;
    page.querySelector('[data-retry]')?.addEventListener('click', () => renderRoute());
  }
  if (routeChanged) document.documentElement.scrollTop = 0;
  if (opts.preserveScroll) content.scrollTop = scrollTop;
  else content.scrollTop = 0;
  closeMobileNav();
}

function closeMobileNav() {
  document.getElementById('shell')?.classList.remove('nav-open');
}

function openMobileNav() {
  document.getElementById('shell')?.classList.add('nav-open');
}

function openAppearanceSynced() {
  openAppearancePanel({
    onChange: (next) => {
      if (!state.user) return;
      void updateMyPrefs({ appearance: next })
        .then((res) => { if (res?.prefs) state.userPrefs = res.prefs; })
        .catch(() => {});
    },
  });
}

function openUsersAdmin() {
  const user = state.user || state.auth?.user;
  if (!user || user.role !== 'admin') {
    toast('仅管理员可管理用户与权限', 'warning');
    return;
  }
  openUserAdminModal({
    currentUser: user,
    status: state.auth || { roleLabels: {}, groups: [] },
    handlers: {
      getCurrentPrefs: () => ({
        dashboardLayout: state.localSettings?.dashboardLayout,
        appearance: loadAppearance(),
        nav: state.userPrefs?.nav || null,
      }),
      onChanged: async () => {
        try {
          const res = await fetchMePrefs();
          if (res?.prefs) {
            state.userPrefs = res.prefs;
            if (res.prefs.appearance) saveAppearance(res.prefs.appearance);
          }
        } catch (_) {}
      },
    },
  });
}

function bindShell() {
  const shell = document.getElementById('shell');
  document.getElementById('menu-btn')?.addEventListener('click', () => {
    if (shell?.classList.contains('nav-open')) closeMobileNav();
    else openMobileNav();
  });
  document.getElementById('nav-scrim')?.addEventListener('click', closeMobileNav);
  document.querySelectorAll('.nav-scroll .nav-item').forEach((item) => {
    item.addEventListener('click', () => closeMobileNav());
  });
  document.getElementById('search-trigger')?.addEventListener('click', openCommandPalette);
  document.getElementById('theme-btn')?.addEventListener('click', async () => {
    const current = document.documentElement.dataset.theme;
    const next = current === 'dark' ? 'light' : 'dark';
    applyTheme(next);
    try {
      const res = await api.put('/api/local-settings', { theme: next });
      const saved = res?.settings || res?.localSettings || null;
      if (saved) state.localSettings = { ...state.localSettings, ...saved };
      else state.localSettings = { ...state.localSettings, theme: next };
    } catch (error) {
      toast(error?.message || '主题设置保存失败', 'error');
    }
  });
  document.getElementById('refresh-btn')?.addEventListener('click', async (event) => {
    const btn = event.currentTarget;
    btn.classList.add('is-loading');
    try {
      await refreshData('manual');
    } catch (error) {
      toast(error?.message || '刷新失败', 'error');
    } finally {
      btn.classList.remove('is-loading');
    }
  });
  document.getElementById('sync-pill')?.addEventListener('click', async () => {
    if (!state.localSettings?.syncServerUrl) {
      navigate('settings');
      return;
    }
    if (syncingUi) return;
    syncingUi = true;
    updateSyncChrome();
    try {
      const res = await syncNow();
      const result = res?.result || {};
      if (result.ok === false) toast(result.error || '同步未完成', 'warning');
      else toast(`同步完成 · 推送 ${result.pushed || 0} / 拉取 ${result.pulled || 0}`, 'success');
    } catch (error) {
      toast(error?.message || '同步失败', 'error');
    } finally {
      syncingUi = false;
      updateSyncChrome();
    }
  });
  document.querySelectorAll('[data-launch]').forEach((btn) => {
    btn.addEventListener('click', () => launchShortcut(btn.dataset.launch));
  });
  document.getElementById('aa-import-btn')?.addEventListener('click', () => launchImportWizard({}));
  document.getElementById('aa-quick-btn')?.addEventListener('click', () => openQuickActions({
    state,
    navigate,
    openRecordForm,
    launchShortcut,
    refresh: () => refreshData('manual'),
    openImport: () => launchImportWizard({}),
    openAppearance: openAppearanceSynced,
    openUserAdmin: openUsersAdmin,
  }));
  document.getElementById('aa-alerts-btn')?.addEventListener('click', () => openAlertsPanel(state, {
    navigate,
    openRecordForm,
    launchShortcut,
    openImport: () => launchImportWizard({}),
  }));
  document.addEventListener('click', (event) => {
    const target = event.target instanceof Element ? event.target : null;
    if (!target) return;
    if (target.closest('[data-open-appearance]')) {
      event.preventDefault();
      openAppearanceSynced();
      return;
    }
    const btn = target.closest('[data-import-target]');
    if (!btn) return;
    event.preventDefault();
    launchImportWizard({
      target: btn.dataset.importTarget || undefined,
      vehicleId: btn.dataset.importVehicle || undefined,
    });
  });
  document.getElementById('topbar-context')?.addEventListener('click', () => navigate('seasons'));
  document.getElementById('aa-users-btn')?.addEventListener('click', openUsersAdmin);
  document.getElementById('aa-user-btn')?.addEventListener('click', () => {
    const user = state.auth?.user || state.user;
    if (!user) {
      toast('当前未启用登录（本地模式）', 'info');
      return;
    }
    openAccountPanel({
      user,
      roleLabels: state.auth?.roleLabels,
      groups: state.auth?.groups,
      handlers: {
        onOpenAppearance: openAppearanceSynced,
        onRefresh: async () => {
          await refreshData('manual');
          toast('数据已刷新', 'success');
        },
        onLogout: () => window.location.reload(),
        onChangePassword: () => toast('密码已更新', 'success'),
      },
    });
  });
}

const CMDK_RECENT_KEY = 'rm.cmdk.recent.v1';

function readRecentCmdKeys() {
  try {
    const raw = JSON.parse(localStorage.getItem(CMDK_RECENT_KEY) || '[]');
    return Array.isArray(raw) ? raw.filter((k) => typeof k === 'string').slice(0, 5) : [];
  } catch {
    return [];
  }
}

function recordRecentCmdKey(key) {
  if (!key) return;
  try {
    const next = [key, ...readRecentCmdKeys().filter((k) => k !== key)].slice(0, 5);
    localStorage.setItem(CMDK_RECENT_KEY, JSON.stringify(next));
  } catch (_) {}
}

const ROUTE_ALIASES = {
  display: '大屏 展示 对外 屏幕 tv 大屏展示 进度 任务 队员 display',
  tasks: '任务 协作 飞书 待办 todo done 今日 本周 本月 赛季 轻量',
  docs: '文档 归档 markdown md 知识库 文件 导入 导出 模板 规范 复盘 会议',
  dashboard: '总览 看板 战情 雷达 自定义 组件',
  vehicles: '车辆 3d 全息 原理图 重装 步兵 哨兵 雷达 飞镖 空中 底盘 云台 导航 镖架 镖体 step sldprt 标准件 加工件 采购 报价 预算 cnc',
  maintenance: '车辆 维护 在编 正式在编 状态 待命中 调试中 维护中 退役 检修',
  procurement: '采购 报价 供应商 零件 标准件 加工件 比价 整批询价 csv 导出',
  progress: '任务 看板 进度 逾期 研发',
  finance: '财务 预算 报销 流水 额外项目 现金流',
  members: '队员 成员 负荷 分组',
  manufacturers: '加工 外协 cnc 供应商 交期',
  sponsors: '赞助 回款 权益 现金 物资',
  printers: '打印机 拓竹 bambu mqtt csv 耗材',
  seasons: '赛季 归档 新赛季 历史 赛季管理 归档内容 快照',
  settings: '设置 主题 外观 背景 壁纸 强调色 密度 同步 备份 机器人 docker 看板',
};

function commandItems() {
  const items = [];
  for (const [name, route] of Object.entries(ROUTES)) {
    items.push({
      id: `route:${name}`,
      group: '页面', title: route.label, sub: `跳转到 ${route.title}`,
      aliases: ROUTE_ALIASES[name] || '',
      icon: route.icon, action: () => navigate(name),
    });
  }
  for (const vehicle of state.summary?.vehicles || []) {
    items.push({
      id: `veh:${vehicle.id}`,
      group: '车辆', title: vehicle.name, sub: `${vehicle.code || '—'} · ${vehicle.status} · ${vehicle.overall}%`,
      aliases: `${vehicle.type || ''} ${vehicle.code || ''}`,
      icon: 'car', action: () => navigate('vehicles', { vehicle: vehicle.id }),
    });
  }
  for (const member of state.summary?.members || []) {
    items.push({
      id: `mem:${member.id}`,
      group: '队员', title: member.name, sub: `${member.group} · ${member.role || '队员'} · ${member.taskCount} 项任务`,
      aliases: `${member.group} ${member.skills || ''}`,
      icon: 'users', action: () => navigate('members', { member: member.id }),
    });
  }
  for (const task of [...(state.data.tasks || [])].filter((item) => item.status !== '已完成').slice(0, 30)) {
    items.push({
      id: `task:${task.id}`,
      group: '任务', title: task.title,
      sub: `${task.category} · ${task.status} · ${task.progress || 0}%`,
      aliases: `${task.category} ${task.status} ${task.priority || ''}`,
      icon: 'kanban', action: () => openRecordForm('tasks', { id: task.id }),
    });
  }
  for (const project of state.summary?.projects?.items || []) {
    items.push({
      id: `prj:${project.id}`,
      group: '项目', title: project.name, sub: `${project.status} · ${project.progress || 0}%`,
      aliases: '额外项目 研发',
      icon: 'rocket', action: () => openRecordForm('projects', { id: project.id }),
    });
  }
  const presetViews = [
    ['captain', '队长总览'],
    ['rd', '研发视角'],
    ['finance', '财务经营'],
    ['fab', '智造运维'],
  ];
  for (const [vid, vname] of presetViews) {
    items.push({
      id: `act:view:${vid}`,
      isAction: true,
      group: '快捷操作', title: `切换看板视角：${vname}`, sub: '打开总览并切换到对应预设视角',
      aliases: '视角 看板 dashboard preset',
      icon: 'dashboard', action: () => navigate('dashboard', { view: vid }),
    });
  }
  items.push(
    {
      id: 'act:edit-dash', isAction: true, group: '快捷操作', title: '编辑总览看板布局 / 添加自定义组件',
      sub: '进入总览编辑模式与组件库', aliases: '自定义 组件 饼图 雷达图 布局',
      icon: 'sliders', action: () => navigate('dashboard', { edit: '1' }),
    },
    {
      id: 'act:theme', isAction: true, group: '快捷操作', title: '切换深色 / 浅色主题',
      sub: '即时切换 Magpie WinUI 双主题', aliases: 'theme dark light 外观',
      icon: 'sun', action: () => document.getElementById('theme-btn')?.click(),
    },
    {
      id: 'act:sync', isAction: true, group: '快捷操作', title: '立即同步数据',
      sub: state.localSettings?.syncServerUrl ? '立即向同步服务器推送与拉取' : '前往同步设置',
      aliases: 'sync push pull',
      icon: 'sync', action: () => document.getElementById('sync-pill')?.click(),
    },
    {
      id: 'act:new-task', isAction: true, group: '快捷操作', title: '新增任务',
      sub: '创建一个新的研发任务', aliases: '新建 添加 task',
      icon: 'plus', action: () => openRecordForm('tasks'),
    },
    {
      id: 'act:new-tx', isAction: true, group: '快捷操作', title: '记一笔收支流水',
      sub: '登记采购支出或经费收入', aliases: '记账 流水 财务',
      icon: 'receipt', action: () => openRecordForm('transactions'),
    },
    {
      id: 'act:new-reimb', isAction: true, group: '快捷操作', title: '提交报销单',
      sub: '新增一条报销申请', aliases: '报销 财务',
      icon: 'wallet', action: () => openRecordForm('reimbursements'),
    },
    {
      id: 'act:new-veh', isAction: true, group: '快捷操作', title: '新增车辆',
      sub: '添加新研发车辆与四维进度', aliases: '车辆 3d',
      icon: 'car', action: () => openRecordForm('vehicles'),
    },
    {
      id: 'act:set-dash', isAction: true, group: '快捷操作', title: '管理看板视角与组件配置',
      sub: '跳转到设置 · 看板与组件', aliases: '导入 导出 重置 看板',
      icon: 'settings', action: () => navigate('settings', { section: 'set-dashboard' }),
    },
    {
      id: 'act:sw', isAction: true, group: '快捷操作', title: '打开 SolidWorks',
      sub: '本机快捷启动', aliases: 'sw cad', icon: 'cube', action: () => launchShortcut('solidworks'),
    },
    {
      id: 'act:bambu', isAction: true, group: '快捷操作', title: '打开 Bambu Studio',
      sub: '本机快捷启动', aliases: '切片 打印', icon: 'printer', action: () => launchShortcut('bambustudio'),
    },
    {
      id: 'act:forum', isAction: true, group: '快捷操作', title: '打开 RoboMaster 论坛',
      sub: 'bbs.robomaster.com', aliases: 'forum 论坛', icon: 'globe', action: () => launchShortcut('forum'),
    },
  );
  items.push(...extraCommandItems(state, {
    navigate,
    openRecordForm,
    openImport: () => launchImportWizard({}),
  }));
  return items;
}

function scoreCommand(item, query) {
  const title = String(item.title || '').toLowerCase();
  const sub = String(item.sub || '').toLowerCase();
  const group = String(item.group || '').toLowerCase();
  const aliases = String(item.aliases || '').toLowerCase();
  if (title === query) return 100;
  if (title.startsWith(query)) return 80;
  if (title.includes(query)) return 60;
  if (aliases.includes(query)) return 40;
  if (sub.includes(query) || group.includes(query)) return 20;
  return 0;
}

function openCommandPalette() {
  if (document.querySelector('.cmd-backdrop')) return;
  const triggerBtn = document.activeElement instanceof HTMLElement ? document.activeElement : document.getElementById('search-trigger');
  const all = commandItems();
  const byId = new Map(all.map((it) => [it.id, it]));
  let filtered = all;
  let activeIndex = 0;
  const overlay = document.createElement('div');
  overlay.className = 'cmd-backdrop';
  overlay.innerHTML = `<section class="cmdk" role="dialog" aria-modal="true" aria-label="全局搜索与命令面板"><div class="cmdk-input-wrap">${icon('search', 18)}<input class="cmdk-input" id="cmdk-input" role="combobox" aria-expanded="true" aria-controls="cmdk-results" aria-autocomplete="list" placeholder="搜索页面、车辆、队员、任务…（输入 > 仅看动作）" autocomplete="off" spellcheck="false"><kbd>Esc</kbd></div><div class="cmdk-results" id="cmdk-results" role="listbox"></div><div class="cmdk-foot"><span class="row">${icon('arrowRight', 12)} 打开</span><span class="row"><kbd>↑</kbd><kbd>↓</kbd> 选择</span><span class="row"><kbd>Enter</kbd> 确认</span><span class="row"><kbd>&gt;</kbd> 动作模式</span><span id="cmdk-count" style="margin-left:auto" aria-live="polite">${all.length} 条索引</span></div></section>`;
  document.body.append(overlay);
  const input = overlay.querySelector('#cmdk-input');
  const results = overlay.querySelector('#cmdk-results');
  const countEl = overlay.querySelector('#cmdk-count');

  function renderResults() {
    const raw = input.value.trim();
    const actionOnly = raw.startsWith('>');
    const q = (actionOnly ? raw.slice(1) : raw).trim().toLowerCase();

    if (!q) {
      if (actionOnly) {
        filtered = all.filter((it) => it.isAction);
      } else {
        const recent = readRecentCmdKeys().map((k) => byId.get(k)).filter(Boolean).map((it) => ({ ...it, displayGroup: '最近使用' }));
        const rest = all.filter((it) => !recent.some((r) => r.id === it.id)).map((it) => ({ ...it, displayGroup: it.group }));
        filtered = [...recent, ...rest];
      }
    } else {
      const pool = actionOnly ? all.filter((it) => it.isAction) : all;
      filtered = pool
        .map((it) => ({ item: it, score: scoreCommand(it, q) }))
        .filter((entry) => entry.score > 0)
        .sort((a, b) => b.score - a.score)
        .map((entry) => ({ ...entry.item, displayGroup: entry.item.group }));
    }

    if (activeIndex >= filtered.length) activeIndex = Math.max(0, filtered.length - 1);
    if (countEl) countEl.textContent = q || actionOnly ? `匹配 ${filtered.length} 条` : `${all.length} 条索引`;
    if (!filtered.length) {
      input.removeAttribute('aria-activedescendant');
      results.innerHTML = `<div class="empty"><div class="empty-icon">${icon('search', 20)}</div><div class="empty-title">没有找到匹配项</div><div class="empty-text">试试车辆名、队员姓名、任务关键词，或输入 &gt; 查看快捷动作</div></div>`;
      return;
    }
    const visible = filtered.slice(0, 40);
    let lastGroup = '';
    const rows = [];
    visible.forEach((item, index) => {
      const grp = item.displayGroup || item.group;
      if (grp !== lastGroup) {
        rows.push(`<div class="cmdk-group-label">${escapeHTML(grp)}</div>`);
        lastGroup = grp;
      }
      const optId = `cmdk-opt-${index}`;
      rows.push(`<button type="button" id="${optId}" role="option" aria-selected="${index === activeIndex}" class="cmdk-item ${index === activeIndex ? 'active' : ''}" data-index="${index}"><span class="cmdk-ico">${icon(item.icon, 16)}</span><span class="cmdk-item-main"><span class="cmdk-item-title">${escapeHTML(item.title)}</span><span class="cmdk-item-sub">${escapeHTML(item.sub)}</span></span>${index === activeIndex ? icon('arrowRight', 14) : ''}</button>`);
    });
    results.innerHTML = rows.join('');
    input.setAttribute('aria-activedescendant', `cmdk-opt-${activeIndex}`);
    const activeBtn = results.querySelector('.cmdk-item.active');
    if (activeBtn) activeBtn.scrollIntoView({ block: 'nearest' });

    results.querySelectorAll('.cmdk-item').forEach((btn) => {
      btn.addEventListener('click', () => choose(Number(btn.dataset.index)));
      btn.addEventListener('mousemove', () => {
        const nextIdx = Number(btn.dataset.index);
        if (activeIndex !== nextIdx) {
          activeIndex = nextIdx;
          results.querySelectorAll('.cmdk-item').forEach((el) => {
            const on = Number(el.dataset.index) === activeIndex;
            el.classList.toggle('active', on);
            el.setAttribute('aria-selected', String(on));
          });
          input.setAttribute('aria-activedescendant', `cmdk-opt-${activeIndex}`);
        }
      });
    });
  }

  function choose(index) {
    const item = filtered[index];
    if (!item) return;
    recordRecentCmdKey(item.id);
    close();
    window.setTimeout(() => item.action(), 20);
  }

  function close() {
    document.removeEventListener('keydown', onKey);
    overlay.remove();
    if (triggerBtn && typeof triggerBtn.focus === 'function') {
      try { triggerBtn.focus({ preventScroll: true }); } catch (_) {}
    }
  }
  function onKey(event) {
    const maxLen = Math.min(40, filtered.length);
    if (event.key === 'Escape') { event.preventDefault(); close(); }
    else if (event.key === 'ArrowDown') { event.preventDefault(); activeIndex = Math.min(Math.max(0, maxLen - 1), activeIndex + 1); renderResults(); }
    else if (event.key === 'ArrowUp') { event.preventDefault(); activeIndex = Math.max(0, activeIndex - 1); renderResults(); }
    else if (event.key === 'Enter') { event.preventDefault(); choose(activeIndex); }
  }
  overlay.addEventListener('mousedown', (event) => { if (event.target === overlay) close(); });
  input.addEventListener('input', () => { activeIndex = 0; renderResults(); });
  document.addEventListener('keydown', onKey);
  renderResults();
  window.setTimeout(() => input.focus(), 20);
}

function fatalScreen(error) {
  const app = document.getElementById('app');
  if (!app) return;
  app.innerHTML = `<div class="boot-fatal"><div class="boot-fatal-card"><img src="/assets/logo.svg" width="56" height="56" alt="" style="margin:0 auto 14px;border-radius:16px"><h1>战情台没有启动成功</h1><p>${escapeHTML(error?.message || '未知错误')}</p><button class="btn primary" type="button" id="boot-retry">重新尝试</button><div class="dim tiny" style="margin-top:14px">如果问题持续，请查看本地服务终端输出。</div></div></div>`;
  document.getElementById('boot-retry')?.addEventListener('click', () => window.location.reload());
}

async function boot() {
  try {
    initAppearance();
    const authStatus = await fetchAuthStatus();
    state.auth = authStatus;
    const initialRoute = parseHash();
    const publicDisplay = initialRoute.name === 'display';
    if (!publicDisplay && (authStatus.needsSetup || (authStatus.authEnabled && !authStatus.user))) {
      const app = document.getElementById('app');
      app.innerHTML = '';
      renderAuthScreen(app, {
        status: authStatus,
        onAuthenticated: () => window.location.reload(),
      });
      return;
    }
    const currentUser = authStatus.user || null;
    if (publicDisplay && !currentUser) {
      setUserContext({ user: null, prefs: {} });
      state.loaded = true;
      document.getElementById('app').innerHTML = shellHTML();
      shellReady = true;
      bindShell();
      await renderRoute();
      window.addEventListener('hashchange', () => {
        if (state.auth?.authEnabled && parseHash().name !== 'display') { window.location.reload(); return; }
        renderRoute();
      });
      return;
    }
    let prefs = {};
    if (currentUser) {
      try {
        const prefRes = await fetchMePrefs();
        prefs = prefRes?.prefs || {};
      } catch (_) {
        prefs = {};
      }
    }
    setUserContext({ user: currentUser, prefs });
    if (prefs.appearance && typeof prefs.appearance === 'object') {
      try { saveAppearance(prefs.appearance); } catch (_) {}
    }
    await loadBootstrap();
    applyTheme();
    document.getElementById('app').innerHTML = shellHTML();
    shellReady = true;
    bindShell();
    await renderRoute();
    window.addEventListener('hashchange', () => renderRoute());
    window.addEventListener('rm:data', () => {
      applyTheme();
      updateChrome();
      /* 大屏 / 任务 / 文档由浏览器 Markdown Vault 独立管理数据并监听 Vault 变更，
         后台数据刷新（打印机 MQTT 进度、定时拉取等）不应重建页面，避免文档被重置到最近编辑的文档 */
      const name = parseHash().name;
      if (name === 'docs' || name === 'tasks' || name === 'display') return;
      renderRoute({ preserveScroll: true });
    });
    window.matchMedia?.('(prefers-color-scheme: dark)').addEventListener?.('change', () => {
      if ((state.localSettings.theme || 'system') === 'system') applyTheme('system');
    });
    document.addEventListener('keydown', (event) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        openCommandPalette();
      }
    });
    globalTimer = window.setInterval(async () => {
      if (document.visibilityState !== 'visible') return;
      if (document.querySelector('.modal-backdrop, .cmd-backdrop')) return;
      try { await refreshData('auto'); } catch (_) {}
    }, 30000);
  } catch (error) {
    console.error('启动失败', error);
    fatalScreen(error);
  }
}

window.addEventListener('beforeunload', () => {
  if (globalTimer) window.clearInterval(globalTimer);
  void runPageCleanup();
});

boot();
