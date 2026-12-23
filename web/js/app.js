import { api } from './api.js';
import { icon } from './icons.js';
import { openRecordForm } from './forms.js';
import { launchShortcut } from './launch.js';
import {
  loadBootstrap, state, refreshData, syncNow, saveLocalSettings,
} from './store.js';
import { openModal, toast } from './ui.js';
import {
  daysUntil, escapeHTML, fmtDate, fmtTime, relativeTime, safeUrl,
} from './utils.js';
import {
  bellBadge, disposeAllInOne, extraCommandItems, openAlertsPanel, openQuickActions, openReportModal,
} from './allinone.js';
import {
  SKIN_PRESETS, initAppearance, openAppearancePanel, loadAppearance, saveAppearance,
} from './appearance.js';
import { skinBrandBadgeSVG, skinMascotSVG, skinNavIconSVG, updateSkinArt } from './skin-art.js';
import { setUserContext, setViewSeason } from './store.js';
import {
  fetchAuthStatus, fetchMePrefs, renderAuthScreen, openAccountPanel, openUserAdminModal, updateMyPrefs,
} from './auth.js';

const ROUTES = {
  display: { label: '大屏展示', title: '对外展示大屏', icon: 'monitor', load: () => import('./pages/display.js') },
  tasks: { label: '任务协作', title: '任务协作', icon: 'checkCircle', load: () => import('./pages/tasks-lite.js') },
  docs: { label: '文档归档', title: '文档与归档', icon: 'file', load: () => import('./pages/docs.js') },
  dashboard: { label: '总览', title: '队伍总览', icon: 'dashboard', load: () => import('./pages/dashboard.js') },
  vehicles: { label: '车辆与 3D', title: '车辆与 3D', icon: 'car', load: () => import('./pages/vehicles.js') },
  maintenance: { label: '车辆维护', title: '车辆维护 · 在编管理', icon: 'wrench', load: () => import('./pages/maintenance.js') },
  procurement: { label: '采购报价', title: '采购与报价中心', icon: 'receipt', load: () => import('./pages/procurement.js') },
  progress: { label: '进度跟踪', title: '进度跟踪', icon: 'kanban', load: () => import('./pages/progress.js') },
  finance: { label: '财务预算', title: '财务预算', icon: 'wallet', load: () => import('./pages/finance.js') },
  members: { label: '队员进度', title: '队员进度', icon: 'users', load: () => import('./pages/members.js') },
  manufacturers: { label: '加工商', title: '加工商汇总', icon: 'factory', load: () => import('./pages/manufacturers.js') },
  sponsors: { label: '赞助商', title: '赞助商汇总', icon: 'handshake', load: () => import('./pages/sponsors.js') },
  printers: { label: '打印机', title: '打印机与制造', icon: 'printer', load: () => import('./pages/printers.js') },
  seasons: { label: '赛季与归档', title: '赛季与归档', icon: 'layers', load: () => import('./pages/seasons.js') },
  settings: { label: '设置', title: '设置', icon: 'settings', load: () => import('./pages/settings.js') },
};

const pageModuleCache = new Map();
let importDialogPromise = null;
let moreMenuCleanup = null;
let moreMenuTimer = 0;
let appearanceSyncTimer = 0;
let sessionThemeOverride = '';

function loadRouteModule(name) {
  if (pageModuleCache.has(name)) return pageModuleCache.get(name);
  const route = ROUTES[name];
  if (!route) return Promise.reject(new Error(`未知页面：${name}`));
  const promise = route.load().catch((error) => {
    pageModuleCache.delete(name);
    throw error;
  });
  pageModuleCache.set(name, promise);
  return promise;
}

const NAV_SECTIONS = [
  { label: '工作台', routes: ['display', 'tasks', 'docs'] },
  { label: '战情', routes: ['dashboard', 'vehicles', 'maintenance', 'progress', 'members'] },
  { label: '经营', routes: ['finance', 'procurement', 'manufacturers', 'sponsors'] },
  { label: '制造与系统', routes: ['printers', 'seasons', 'settings'] },
];

let shellReady = false;
let currentRoute = null;
let cleanupPage = null;
let pageIntervals = [];
let globalTimer = 0;
let syncingUi = false;
let renderSeq = 0;
let pendingDataRender = false;

function parseHash() {
  const hash = window.location.hash.replace(/^#\/?/, '');
  const [name, queryString = ''] = hash.split('?');
  const key = ROUTES[name] ? name : 'dashboard';
  return { name: key, query: Object.fromEntries(new URLSearchParams(queryString)) };
}

async function launchImportWizard(options = {}) {
  try {
    if (!importDialogPromise) {
      importDialogPromise = import('./import-dialog.js').catch((err) => {
        importDialogPromise = null;
        throw err;
      });
    }
    const { openImportWizard } = await importDialogPromise;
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

function competitionCountdown(value) {
  const raw = String(value || '').trim();
  if (!raw) return null;
  const days = daysUntil(raw);
  if (days === null) return null;
  if (days > 0) {
    return {
      text: `距比赛 ${days} 天`,
      days,
      tone: days <= 3 ? 'danger' : days <= 7 ? 'warning' : '',
    };
  }
  if (days === 0) return { text: '今日开赛', days: 0, tone: 'danger' };
  return { text: `已过 ${Math.abs(days)} 天`, days, tone: '' };
}

function applyTheme(pref = state.localSettings?.theme || 'system') {
  const resolved = resolveTheme(pref);
  document.documentElement.dataset.theme = resolved;
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.content = resolved === 'dark' ? '#0c0e12' : '#f5f6f8';
  try { localStorage.setItem('rm-theme', resolved); } catch (_) {}
  const btn = document.getElementById('theme-btn');
  if (btn) {
    btn.innerHTML = icon(resolved === 'dark' ? 'sun' : 'moon', 17);
    btn.title = resolved === 'dark' ? '切换到浅色主题' : '切换到深色主题';
  }
}

function toSyncedAppearance(app) {
  if (!app || typeof app !== 'object' || !app.background || typeof app.background !== 'object') return app;
  const { image, ...background } = app.background;
  return { ...app, background };
}

function scheduleAppearanceSync(app) {
  if (!state.user) return;
  const payload = toSyncedAppearance(app);
  if (appearanceSyncTimer) window.clearTimeout(appearanceSyncTimer);
  appearanceSyncTimer = window.setTimeout(() => {
    appearanceSyncTimer = 0;
    void updateMyPrefs({ appearance: payload })
      .then((res) => { if (res?.prefs) state.userPrefs = res.prefs; })
      .catch(() => {});
  }, 350);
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
    return `<a class="nav-item" href="#/${name}" data-route="${name}" title="${escapeHTML(route.label)}"><span class="nav-ico" data-skin-nav-route="${escapeHTML(name)}">${skinNavIconSVG(name)}</span><span class="nav-text">${escapeHTML(route.label)}</span><span class="nav-count" data-count="${name}"></span></a>`;
  }).join('')}</div>`).join('');
}

function shellHTML() {
  return `
    <div class="app-shell" id="shell">
      <div class="nav-scrim" id="nav-scrim"></div>
      <aside class="sidebar" aria-label="主导航">
        <a class="sidebar-brand" href="#/dashboard" aria-label="RoboMonitor 首页">
          <span class="brand-mark-wrap"><img class="brand-mark" src="/assets/logo.svg" alt="" width="36" height="36"><span class="brand-skin-badge" data-skin-brand-badge aria-hidden="true">${skinBrandBadgeSVG()}</span></span>
          <div class="brand-text"><div class="brand-title">RoboMonitor</div><div class="brand-sub" id="sidebar-brand-sub">LOCAL FIRST</div></div>
        </a>
        <nav class="nav-scroll">${navHTML()}
        </nav>
        <div class="sidebar-foot">
          <a class="sidebar-status" href="#/settings" id="sidebar-status" title="同步与数据源设置">
            <span class="sidebar-status-mark" id="sidebar-status-mark" data-skin-mascot>${skinMascotSVG()}</span>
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
            <span class="season-dot"></span><strong id="season-label">2027 赛季</strong><span class="ctx-sep">·</span><span class="ctx-muted" id="ctx-label">冬季研发期</span><span class="ctx-sep" id="ctx-countdown-sep" hidden>·</span><span class="ctx-countdown" id="ctx-countdown" hidden></span>
          </div>
          <div class="topbar-spacer"></div>
          <button class="search-trigger" id="search-trigger" type="button" aria-label="打开全局搜索">
            ${icon('search', 15)}<span class="search-label">搜索车辆、零件、加工商、任务…</span><kbd>Ctrl K</kbd>
          </button>
          <button class="icon-btn topbar-icon" type="button" id="aa-quick-btn" title="快捷操作与一站式入口" aria-label="快捷操作">${icon('plus', 17)}</button>
          <button class="icon-btn topbar-icon aa-bell" type="button" id="aa-alerts-btn" title="提醒中心" aria-label="提醒中心">${icon('bell', 17)}<span class="aa-bell-badge" id="aa-bell-badge" hidden></span></button>
          <button class="sync-pill" type="button" id="sync-pill" title="同步状态">${icon('cloud', 15)}<span class="sync-text">本地模式</span></button>
          <span class="topbar-divider"></span>
          <button class="icon-btn topbar-icon" type="button" id="theme-btn" title="切换主题">${icon('sun', 17)}</button>
          <button class="icon-btn topbar-icon" type="button" id="topbar-more-btn" title="工具与账户" aria-label="更多工具与账户" aria-haspopup="menu" aria-expanded="false">${icon('more', 18)}</button>
        </header>
        <main class="content" id="content"><div class="view" id="view"></div></main>
      </div>
    </div>`;
}

function updateChrome() {
  if (!shellReady) return;
  const seasonLabel = document.getElementById('season-label');
  if (seasonLabel) seasonLabel.textContent = state.viewSeasonName || state.summary?.team?.season || state.localSettings?.season || '2027 赛季';
  const brandSub = document.getElementById('sidebar-brand-sub');
  if (brandSub) brandSub.textContent = state.viewSeasonName || state.summary?.team?.season || 'LOCAL FIRST';
  const ctxLabel = document.getElementById('ctx-label');
  if (ctxLabel) ctxLabel.textContent = `${fmtDate(new Date(), { year: true })} · ${state.summary?.team?.teamName || '战队战情'}${state.viewingArchive ? ' · 归档只读' : ''}`;
  const countdownEl = document.getElementById('ctx-countdown');
  const countdownSep = document.getElementById('ctx-countdown-sep');
  if (countdownEl) {
    const teamSetting = (state.data?.settings || state.rawData?.settings || []).find((item) => item?.id === 'team') || {};
    const targetDate = state.summary?.team?.competitionDate
      || state.seasons.find((item) => item.id === state.activeSeasonId)?.endDate
      || teamSetting.competitionDate
      || '';
    const cd = competitionCountdown(targetDate);
    if (cd) {
      countdownEl.hidden = false;
      countdownEl.className = `ctx-countdown${cd.tone ? ` tone-${cd.tone}` : ''}`;
      countdownEl.textContent = cd.text;
      countdownEl.title = `比赛日：${fmtDate(targetDate, { year: true })}（${cd.text}）`;
      if (countdownSep) countdownSep.hidden = false;
    } else {
      countdownEl.hidden = true;
      countdownEl.className = 'ctx-countdown';
      countdownEl.textContent = '';
      countdownEl.title = '';
      if (countdownSep) countdownSep.hidden = true;
    }
  }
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
  document.title = `${currentRoute ? ROUTES[currentRoute.name].title : '总览'} · RoboMonitor`;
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

function isSyncConfigured() {
  const settings = state.localSettings || {};
  const sync = state.status?.sync || {};
  if (sync.configured) return true;
  if (String(settings.syncServerUrl || '').trim()) return true;
  return Array.isArray(settings.syncPeers) && settings.syncPeers.some((p) => p && p.enabled && String(p.url || '').trim());
}

function updateSyncChrome() {
  const pill = document.getElementById('sync-pill');
  if (!pill) return;
  const sync = state.status?.sync || {};
  const configured = isSyncConfigured();
  const conflictCount = Math.max(0, Math.round(Number(sync.conflictCount) || 0));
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
  pill.className = `sync-pill${cls ? ` ${cls}` : ''}${conflictCount > 0 ? ' has-conflict' : ''}`;
  pill.innerHTML = `${icon(iconName, 15)}<span class="sync-text">${escapeHTML(text)}</span>${conflictCount > 0 ? `<span class="sync-conflict">· ${conflictCount} 冲突</span>` : ''}`;
  pill.title = conflictCount > 0
    ? `${title} · ${conflictCount} 条同步冲突待处理，点击前往设置处理`
    : title;

  const statusTitle = document.getElementById('sidebar-status-title');
  const statusSub = document.getElementById('sidebar-status-sub');
  if (statusTitle && statusSub) {
    if (configured) {
      statusTitle.textContent = sync.lastError ? '同步需要关注' : '多端同步';
      statusSub.innerHTML = `<span class="dot ${sync.lastError ? 'danger' : 'success'}"></span>${escapeHTML(sync.lastError ? '查看同步设置' : `${sync.pending || 0} 条待推送`)}`;
    } else {
      statusTitle.textContent = '本地优先';
      statusSub.innerHTML = `<span class="dot success"></span>数据已就绪 · v${escapeHTML(state.version || '1.0.0')}`;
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

function isEditingInView() {
  const active = document.activeElement;
  const view = document.getElementById('view');
  if (!active || !view || !view.contains(active)) return false;
  if (active.matches?.('textarea, select, [contenteditable="true"], [contenteditable=""]')) return true;
  if (active.matches?.('input')) {
    const type = String(active.getAttribute('type') || 'text').toLowerCase();
    return !['button', 'submit', 'reset', 'checkbox', 'radio'].includes(type);
  }
  return false;
}

async function renderRoute(opts = {}) {
  const seq = ++renderSeq;
  closeTopbarMoreMenu();
  const route = parseHash();
  const routeChanged = !currentRoute || currentRoute.name !== route.name
    || JSON.stringify(currentRoute.query) !== JSON.stringify(route.query);
  currentRoute = route;
  const content = document.getElementById('content');
  const view = document.getElementById('view');
  if (!content || !view) return;
  const scrollTop = opts.preserveScroll ? content.scrollTop : 0;
  const atomicSwap = Boolean(opts.preserveScroll && !routeChanged && view.childNodes.length);

  const buildArchiveBanner = () => {
    if (!state.viewingArchive) return null;
    const banner = document.createElement('div');
    banner.className = 'archive-banner';
    banner.innerHTML = `${icon('layers', 15)}<span>正在查看归档赛季「${escapeHTML(state.viewSeasonName || '历史赛季')}」· 只读视图</span><button class="btn subtle sm" type="button" data-archive-back>回到当前赛季</button>`;
    banner.querySelector('[data-archive-back]')?.addEventListener('click', () => {
      if (setViewSeason(state.activeSeasonId)) toast('已回到当前赛季', 'info');
    });
    return banner;
  };

  if (atomicSwap) {
    // 无闪烁后台原子刷新：旧 DOM 保持可见，离屏构建完再一次性替换并保持滚动位置
    const nextNodes = [];
    const banner = buildArchiveBanner();
    if (banner) nextNodes.push(banner);
    const nextPage = document.createElement('div');
    nextPage.className = 'page no-enter';
    nextNodes.push(nextPage);
    const ctx = makeContext(route);
    let maybeCleanup = null;
    try {
      const mod = await loadRouteModule(route.name);
      if (seq !== renderSeq) return;
      maybeCleanup = await mod.render(nextPage, ctx);
      if (seq !== renderSeq) {
        if (typeof maybeCleanup === 'function') {
          try { await maybeCleanup(); } catch (_) {}
        }
        return;
      }
      await runPageCleanup();
      if (seq !== renderSeq) {
        if (typeof maybeCleanup === 'function') {
          try { await maybeCleanup(); } catch (_) {}
        }
        return;
      }
      updateChrome();
      const prevBehavior = content.style.scrollBehavior;
      content.style.scrollBehavior = 'auto';
      view.replaceChildren(...nextNodes);
      content.scrollTop = scrollTop;
      content.style.scrollBehavior = prevBehavior;
      cleanupPage = typeof maybeCleanup === 'function' ? maybeCleanup : null;
    } catch (error) {
      if (typeof maybeCleanup === 'function') {
        try { await maybeCleanup(); } catch (cleanupError) { console.error('页面清理失败', cleanupError); }
      }
      if (seq !== renderSeq) return;
      console.error(`刷新 ${route.name} 失败`, error);
      toast('页面刷新失败，已保留当前内容', 'warning', { key: 'render-refresh-error' });
    }
    return;
  }

  await runPageCleanup();
  if (seq !== renderSeq) return;
  updateChrome();
  const nodes = [];
  const banner = buildArchiveBanner();
  if (banner) nodes.push(banner);
  const page = document.createElement('div');
  page.className = routeChanged ? 'page' : 'page no-enter';
  nodes.push(page);
  view.replaceChildren(...nodes);
  const ctx = makeContext(route);
  const loadingTimer = pageModuleCache.has(route.name)
    ? 0
    : window.setTimeout(() => {
      if (seq === renderSeq && !page.childNodes.length) {
        page.innerHTML = `<div class="page-loading" role="status" aria-live="polite"><span class="page-loading-dot"></span>正在加载「${escapeHTML(ROUTES[route.name].label)}」…</div>`;
      }
    }, 90);
  try {
    const mod = await loadRouteModule(route.name);
    if (loadingTimer) window.clearTimeout(loadingTimer);
    if (seq !== renderSeq) return;
    page.innerHTML = '';
    const maybeCleanup = await mod.render(page, ctx);
    if (seq !== renderSeq) {
      if (typeof maybeCleanup === 'function') {
        try { await maybeCleanup(); } catch (_) {}
      }
      return;
    }
    cleanupPage = typeof maybeCleanup === 'function' ? maybeCleanup : null;
  } catch (error) {
    if (loadingTimer) window.clearTimeout(loadingTimer);
    if (seq !== renderSeq) return;
    console.error(`渲染 ${route.name} 失败`, error);
    page.innerHTML = `<div class="error-banner">${icon('alert', 20)}<div><h3>页面加载失败</h3><p>${escapeHTML(error?.message || error)}</p><button class="btn subtle mt-10" type="button" data-retry>重新加载</button></div></div>`;
    page.querySelector('[data-retry]')?.addEventListener('click', () => renderRoute());
  }
  if (seq !== renderSeq) return;
  if (routeChanged) document.documentElement.scrollTop = 0;
  content.scrollTop = opts.preserveScroll ? scrollTop : 0;
  closeMobileNav();
}

function closeMobileNav() {
  document.getElementById('shell')?.classList.remove('nav-open');
}

function openMobileNav() {
  document.getElementById('shell')?.classList.add('nav-open');
}

async function applyThemeSuggest(pref) {
  if (pref !== 'dark' && pref !== 'light') return;
  applyTheme(pref);
  if (state.auth?.authEnabled && state.user?.role !== 'admin') {
    sessionThemeOverride = pref;
    return;
  }
  try {
    const res = await api.put('/api/local-settings', { theme: pref });
    const saved = res?.settings || res?.localSettings || null;
    state.localSettings = saved ? { ...state.localSettings, ...saved } : { ...state.localSettings, theme: pref };
    sessionThemeOverride = '';
  } catch (_) {
    sessionThemeOverride = pref;
  }
}

function switchSkinQuick(skinId) {
  const preset = SKIN_PRESETS.find((s) => s.id === skinId);
  if (!preset) return;
  if (appearanceSyncTimer) {
    window.clearTimeout(appearanceSyncTimer);
    appearanceSyncTimer = 0;
  }
  const next = saveAppearance({ skin: skinId });
  if (preset.theme) applyThemeSuggest(preset.theme);
  if (state.user) {
    void updateMyPrefs({ appearance: toSyncedAppearance(next) })
      .then((res) => { if (res?.prefs) state.userPrefs = res.prefs; })
      .catch(() => {});
  }
  toast(`已切换至「${preset.name}」风格`, 'success', { key: 'skin-switch' });
}

function openAppearanceSynced() {
  openAppearancePanel({
    onThemeSuggest: (theme) => applyThemeSuggest(theme),
    onChange: (next) => scheduleAppearanceSync(next),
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
        appearance: toSyncedAppearance(loadAppearance()),
        nav: state.userPrefs?.nav || null,
      }),
      onChanged: async () => {
        try {
          const res = await fetchMePrefs();
          if (res?.prefs) {
            state.userPrefs = res.prefs;
            if (res.prefs.appearance) saveAppearance(toSyncedAppearance(res.prefs.appearance));
          }
        } catch (_) {}
      },
    },
  });
}

function closeTopbarMoreMenu() {
  if (moreMenuTimer) {
    window.clearTimeout(moreMenuTimer);
    moreMenuTimer = 0;
  }
  if (typeof moreMenuCleanup === 'function') {
    try { moreMenuCleanup(); } catch (_) {}
    moreMenuCleanup = null;
  }
  document.querySelectorAll('.topbar-more-pop').forEach((el) => el.remove());
  const btn = document.getElementById('topbar-more-btn');
  if (btn) btn.setAttribute('aria-expanded', 'false');
}

function openTopbarMoreMenu() {
  if (document.querySelector('.topbar-more-pop')) {
    closeTopbarMoreMenu();
    return;
  }
  const anchor = document.getElementById('topbar-more-btn');
  if (!anchor) return;
  const pop = document.createElement('div');
  pop.className = 'topbar-more-pop';
  pop.setAttribute('role', 'menu');
  pop.setAttribute('aria-label', '工具与账户');
  const rect = anchor.getBoundingClientRect();
  pop.style.top = `${Math.round(rect.bottom + 6)}px`;
  pop.style.right = `${Math.max(8, Math.round(window.innerWidth - rect.right))}px`;
  const user = state.auth?.user || state.user;
  const isAdmin = user?.role === 'admin';
  const curSkin = loadAppearance().skin || 'standard';
  const skinBtns = SKIN_PRESETS.map((s) => `<button type="button" class="topbar-more-item${curSkin === s.id ? ' active' : ''}" role="menuitemradio" aria-checked="${curSkin === s.id}" data-more-skin="${escapeHTML(s.id)}">${icon(curSkin === s.id ? 'checkCircle' : 'sparkles', 14)}<span>${escapeHTML(s.name)}</span></button>`).join('');
  pop.innerHTML = `
    <div class="topbar-more-group">
      <div class="topbar-more-label">艺术风格</div>
      ${skinBtns}
    </div>
    <div class="topbar-more-sep"></div>
    <div class="topbar-more-group">
      <div class="topbar-more-label">快捷启动</div>
      <button type="button" class="topbar-more-item" role="menuitem" data-launch="solidworks">${icon('cube', 15)}<span>SolidWorks</span></button>
      <button type="button" class="topbar-more-item" role="menuitem" data-launch="bambustudio">${icon('printer', 15)}<span>Bambu Studio</span></button>
      <button type="button" class="topbar-more-item" role="menuitem" data-launch="forum">${icon('globe', 15)}<span>RoboMaster 论坛</span></button>
    </div>
    <div class="topbar-more-sep"></div>
    <div class="topbar-more-group">
      <div class="topbar-more-label">工具</div>
      <button type="button" class="topbar-more-item" role="menuitem" data-more-action="import">${icon('upload', 15)}<span>导入表格 / 文档</span></button>
      <button type="button" class="topbar-more-item" role="menuitem" data-more-action="refresh">${icon('refresh', 15)}<span>刷新数据</span></button>
      <button type="button" class="topbar-more-item" role="menuitem" data-more-action="appearance">${icon('sparkles', 15)}<span>外观与个性化</span></button>
    </div>
    ${state.auth?.needsSetup ? `
      <div class="topbar-more-sep"></div>
      <div class="topbar-more-group">
        <div class="topbar-more-label">安全</div>
        <button type="button" class="topbar-more-item" role="menuitem" data-more-action="enable-auth">${icon('shield', 15)}<span>启用登录保护</span></button>
      </div>` : ''}
    ${user ? `
      <div class="topbar-more-sep"></div>
      <div class="topbar-more-group">
        <div class="topbar-more-label">账户</div>
        ${isAdmin ? `<button type="button" class="topbar-more-item" role="menuitem" data-more-action="users">${icon('shield', 15)}<span>用户与权限</span></button>` : ''}
        <button type="button" class="topbar-more-item" role="menuitem" data-more-action="account">${icon('users', 15)}<span>${escapeHTML(user.displayName || '个人账户')}</span></button>
      </div>` : ''}`;
  document.body.append(pop);
  anchor.setAttribute('aria-expanded', 'true');
  updateLaunchChrome();

  pop.querySelectorAll('[data-more-skin]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.moreSkin;
      closeTopbarMoreMenu();
      switchSkinQuick(id);
    });
  });
  pop.querySelectorAll('[data-launch]').forEach((btn) => {
    btn.addEventListener('click', () => {
      closeTopbarMoreMenu();
      launchShortcut(btn.dataset.launch);
    });
  });
  pop.querySelectorAll('[data-more-action]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const action = btn.dataset.moreAction;
      closeTopbarMoreMenu();
      if (action === 'import') launchImportWizard({});
      else if (action === 'appearance') openAppearanceSynced();
      else if (action === 'enable-auth') {
        const app = document.getElementById('app');
        if (!app) return;
        if (globalTimer) { window.clearInterval(globalTimer); globalTimer = 0; }
        shellReady = false;
        void runPageCleanup();
        renderAuthScreen(app, {
          status: state.auth,
          onAuthenticated: () => window.location.reload(),
          onCancel: () => window.location.reload(),
        });
      }
      else if (action === 'users') openUsersAdmin();
      else if (action === 'account') {
        const current = state.auth?.user || state.user;
        if (!current) {
          toast('当前未启用登录（本地模式）', 'info');
          return;
        }
        openAccountPanel({
          user: current,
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
      } else if (action === 'refresh') {
        try {
          await refreshData('manual');
          toast('数据已刷新', 'success');
        } catch (error) {
          toast(error?.message || '刷新失败', 'error');
        }
      }
    });
  });

  const onDocClick = (event) => {
    if (!(event.target instanceof Node)) return;
    if (pop.contains(event.target) || anchor.contains(event.target)) return;
    closeTopbarMoreMenu();
  };
  const onKeyDown = (event) => {
    if (event.key === 'Escape') {
      closeTopbarMoreMenu();
      try { anchor.focus({ preventScroll: true }); } catch (_) {}
    }
  };
  const onResize = () => closeTopbarMoreMenu();
  moreMenuTimer = window.setTimeout(() => {
    moreMenuTimer = 0;
    document.addEventListener('mousedown', onDocClick);
    document.addEventListener('keydown', onKeyDown);
    window.addEventListener('resize', onResize);
  }, 0);
  moreMenuCleanup = () => {
    document.removeEventListener('mousedown', onDocClick);
    document.removeEventListener('keydown', onKeyDown);
    window.removeEventListener('resize', onResize);
  };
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
    if (state.auth?.authEnabled && state.user?.role !== 'admin') {
      sessionThemeOverride = next;
      return;
    }
    try {
      const res = await api.put('/api/local-settings', { theme: next });
      const saved = res?.settings || res?.localSettings || null;
      if (saved) state.localSettings = { ...state.localSettings, ...saved };
      else state.localSettings = { ...state.localSettings, theme: next };
      sessionThemeOverride = '';
    } catch (error) {
      sessionThemeOverride = next;
      toast(error?.message || '主题设置保存失败', 'error');
    }
  });
  document.getElementById('sync-pill')?.addEventListener('click', async () => {
    const conflictCount = Math.max(0, Math.round(Number(state.status?.sync?.conflictCount) || 0));
    if (conflictCount > 0) {
      navigate('settings', { section: 'set-sync' });
      return;
    }
    if (!isSyncConfigured()) {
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
  document.getElementById('topbar-more-btn')?.addEventListener('click', openTopbarMoreMenu);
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
  for (const skin of SKIN_PRESETS) {
    items.push({
      id: `act:skin:${skin.id}`,
      isAction: true,
      group: '快捷操作',
      title: `切换艺术风格：${skin.name}`,
      sub: skin.desc,
      aliases: `皮肤 风格 主题 skin theme ${skin.id} 赛博 手绘 厚涂`,
      icon: 'sparkles',
      action: () => switchSkinQuick(skin.id),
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
      sub: '即时切换深色 / 浅色外观', aliases: 'theme dark light 外观',
      icon: 'sun', action: () => document.getElementById('theme-btn')?.click(),
    },
    {
      id: 'act:sync', isAction: true, group: '快捷操作', title: '立即同步数据',
      sub: isSyncConfigured() ? '立即向已配置的同步节点推送与拉取' : '前往同步设置',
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
  app.innerHTML = `<div class="boot-fatal"><div class="boot-fatal-card"><img src="/assets/logo.svg" width="56" height="56" alt="" style="margin:0 auto 14px;border-radius:16px"><h1>RoboMonitor 没有启动成功</h1><p>${escapeHTML(error?.message || '未知错误')}</p><button class="btn primary" type="button" id="boot-retry">重新尝试</button><div class="dim tiny" style="margin-top:14px">如果问题持续，请查看本地服务终端输出。</div></div></div>`;
  document.getElementById('boot-retry')?.addEventListener('click', () => window.location.reload());
}

async function boot() {
  try {
    initAppearance();
    const authStatus = await fetchAuthStatus();
    state.auth = authStatus;
    const initialRoute = parseHash();
    const publicDisplay = initialRoute.name === 'display';
    if (!publicDisplay && authStatus.authEnabled && !authStatus.user) {
      const app = document.getElementById('app');
      app.innerHTML = '';
      renderAuthScreen(app, {
        status: authStatus,
        onAuthenticated: () => window.location.reload(),
      });
      return;
    }
    const currentUser = authStatus.user || null;
    if (publicDisplay && authStatus.authEnabled && !currentUser) {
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
      try { saveAppearance(toSyncedAppearance(prefs.appearance)); } catch (_) {}
    }
    await loadBootstrap();
    applyTheme();
    document.getElementById('app').innerHTML = shellHTML();
    shellReady = true;
    bindShell();
    await renderRoute();
    window.addEventListener('hashchange', () => renderRoute());
    window.addEventListener('rm:data', (event) => {
      applyTheme(sessionThemeOverride || state.localSettings?.theme || 'system');
      updateChrome();
      const name = parseHash().name;
      const reason = String(event?.detail?.reason || '');
      /* 文档归档不因全局数据刷新重建，保护编辑器光标与当前文档；大屏自行定时拉取 /api/display */
      if (name === 'docs' || name === 'display') return;
      /* 任务页已监听 store onData 做局部更新并保留搜索框焦点与筛选状态；
         弹窗打开的写入以及自身 save/delete 由页面自行对账，外部变更时在非编辑状态做原子刷新 */
      if (name === 'tasks') {
        if (document.querySelector('.modal-backdrop, .cmd-backdrop')) return;
        if (reason === 'save' || reason === 'delete' || reason === 'commission') return;
        if (isEditingInView()) {
          pendingDataRender = true;
          return;
        }
        pendingDataRender = false;
        renderRoute({ preserveScroll: true });
        return;
      }
      /* 若用户正在页面内输入框编辑，暂缓重建并在失焦后补刷，避免丢焦点或光标跳动 */
      if (isEditingInView()) {
        pendingDataRender = true;
        return;
      }
      pendingDataRender = false;
      renderRoute({ preserveScroll: true });
    });
    document.addEventListener('focusout', () => {
      if (!pendingDataRender) return;
      window.setTimeout(() => {
        if (!pendingDataRender || isEditingInView()) return;
        const name = parseHash().name;
        if (name === 'docs' || name === 'display') {
          pendingDataRender = false;
          return;
        }
        if (name === 'tasks' && document.querySelector('.modal-backdrop, .cmd-backdrop')) {
          pendingDataRender = false;
          return;
        }
        pendingDataRender = false;
        renderRoute({ preserveScroll: true });
      }, 160);
    });
    window.addEventListener('rm:skin', (ev) => {
      updateSkinArt(ev.detail?.skin);
    });
    window.matchMedia?.('(prefers-color-scheme: dark)').addEventListener?.('change', () => {
      if ((sessionThemeOverride || state.localSettings.theme || 'system') === 'system') applyTheme('system');
    });
    document.addEventListener('keydown', (event) => {
      if (!shellReady) return;
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        openCommandPalette();
      }
    });
    globalTimer = window.setInterval(async () => {
      if (document.visibilityState !== 'visible') return;
      if (document.querySelector('.modal-backdrop, .cmd-backdrop')) return;
      if (isEditingInView()) return;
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
