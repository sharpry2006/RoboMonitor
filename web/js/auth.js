/**
 * web/js/auth.js — 登录 / 首次初始化 / 账户面板 / 修改密码 / 用户与权限管理
 * ---------------------------------------------------------------------------
 * 零依赖 ES module：同源 fetch（经 api.js，带 credentials:'same-origin' 与 JSON 头），
 * 复用 ui.js（openModal / closeModal / toast / confirmDialog / avatarHTML / emptyHTML）。
 *
 * 导出：
 *   fetchAuthStatus / fetchMePrefs / updateMyPrefs / logoutSession
 *   renderAuthScreen
 *   openAccountPanel / openChangePasswordModal / openUserAdminModal
 *
 * 约定：
 *   - 清除角色/组别页面模板：PUT /api/auth/role-presets，body 为
 *     { byRole: { [role]: null } } 或 { byGroup: { [group]: null } }，
 *     值为 null 表示清除该模板键（后端深合并，null 即删除该键）。
 *   - 账户面板的「修改密码」直接调用 openChangePasswordModal，并把
 *     handlers.onChangePassword 作为 onDone 回调（密码修改成功后触发）。
 *   - 用户新增/编辑/启停/删除，以及模板保存/清除成功后，若提供 handlers.onChanged 均会调用。
 *   - 所有接口错误优先展示后端中文 error；所有动态值经 escapeHTML；不使用内联事件。
 *   - 模块顶层不访问 document / window，所有 DOM 操作均在函数内并判空。
 */

import { api } from './api.js';
import { icon } from './icons.js';
import {
  avatarHTML, closeModal, confirmDialog, emptyHTML, openModal, toast,
} from './ui.js';
import { escapeHTML, fmtDateTime } from './utils.js';

const DEFAULT_ROLES = ['admin', 'lead', 'member', 'viewer'];
const DEFAULT_ROLE_LABELS = { admin: '管理员', lead: '组负责人', member: '队员', viewer: '只读' };
const DEFAULT_GROUPS = ['机械', '电控', '算法', '硬件', '运营'];
const ROLE_TONES = { admin: 'violet', lead: 'accent', member: 'success', viewer: 'neutral' };
const TEMPLATE_ROLES = ['lead', 'member', 'viewer'];
const USERNAME_RE = /^[A-Za-z0-9_-]{3,32}$/;
const PASSWORD_MIN = 6;
const PREFS_KEYS = [['dashboardLayout', '看板布局'], ['appearance', '外观'], ['nav', '导航']];
const ROLE_GUIDE = [
  { role: 'admin', text: '管理员：全部权限，可管理用户、角色与系统设置' },
  { role: 'lead', text: '组负责人：业务数据增删改，不可管理用户 / 系统设置' },
  { role: 'member', text: '队员：可推进自己 / 本组任务' },
  { role: 'viewer', text: '只读：仅查看，不可修改数据' },
];

/* --------------------------------------------------------------------------
   Helpers · normalize / error / callbacks
   -------------------------------------------------------------------------- */

function normalizeStatus(raw) {
  const data = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const roles = Array.isArray(data.roles) && data.roles.length
    ? data.roles.map(String)
    : [...DEFAULT_ROLES];
  const roleLabels = { ...DEFAULT_ROLE_LABELS };
  if (data.roleLabels && typeof data.roleLabels === 'object') {
    for (const [key, value] of Object.entries(data.roleLabels)) {
      if (typeof value === 'string' && value.trim()) roleLabels[key] = value;
    }
  }
  const groups = Array.isArray(data.groups) && data.groups.length
    ? data.groups.map(String)
    : [...DEFAULT_GROUPS];
  const user = data.user && typeof data.user === 'object' && !Array.isArray(data.user) ? data.user : null;
  return {
    ...data,
    ok: data.ok !== false,
    authEnabled: data.authEnabled === true,
    needsSetup: data.needsSetup === true,
    user,
    roles,
    roleLabels,
    groups,
  };
}

function normalizePrefsPayload(raw) {
  const data = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const prefs = data.prefs && typeof data.prefs === 'object' && !Array.isArray(data.prefs) ? data.prefs : {};
  return { ...data, ok: data.ok !== false, prefs, own: data.own === true };
}

function normalizePresets(raw) {
  const data = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const byRole = data.byRole && typeof data.byRole === 'object' && !Array.isArray(data.byRole) ? { ...data.byRole } : {};
  const byGroup = data.byGroup && typeof data.byGroup === 'object' && !Array.isArray(data.byGroup) ? { ...data.byGroup } : {};
  return { byRole, byGroup };
}

function resolveMeta(status) {
  const st = status && typeof status === 'object' && !Array.isArray(status) ? status : {};
  const roles = Array.isArray(st.roles) && st.roles.length ? st.roles.map(String) : [...DEFAULT_ROLES];
  const roleLabels = { ...DEFAULT_ROLE_LABELS };
  if (st.roleLabels && typeof st.roleLabels === 'object') {
    for (const [key, value] of Object.entries(st.roleLabels)) {
      if (typeof value === 'string' && value.trim()) roleLabels[key] = value;
    }
  }
  const groups = Array.isArray(st.groups) && st.groups.length ? st.groups.map(String) : [...DEFAULT_GROUPS];
  return { roles, roleLabels, groups };
}

function errorMessage(error, fallback = '操作失败，请稍后重试') {
  if (!error) return fallback;
  const raw = typeof error === 'string' ? error : error.message;
  const text = typeof raw === 'string' ? raw.trim() : '';
  return text || fallback;
}

function invokeCallback(fn, ...args) {
  if (typeof fn !== 'function') return undefined;
  try {
    const result = fn(...args);
    if (result && typeof result.then === 'function') {
      result.catch((error) => {
        console.error('[auth] 回调执行失败', error);
        toast(errorMessage(error, '操作失败'), 'error');
      });
    }
    return result;
  } catch (error) {
    console.error('[auth] 回调执行失败', error);
    toast(errorMessage(error, '操作失败'), 'error');
    return undefined;
  }
}

function notifyAuthenticated(callback, user) {
  if (typeof callback !== 'function') return;
  try {
    const result = callback(user);
    if (result && typeof result.then === 'function') {
      result.catch((error) => console.error('[auth] onAuthenticated 执行失败', error));
    }
  } catch (error) {
    console.error('[auth] onAuthenticated 执行失败', error);
  }
}

function reloadPage() {
  if (typeof window !== 'undefined' && window.location && typeof window.location.reload === 'function') {
    window.location.reload();
  }
}

function roleBadgeHTML(role, roleLabels, opts = {}) {
  const key = String(role || 'member');
  const labels = { ...DEFAULT_ROLE_LABELS, ...(roleLabels && typeof roleLabels === 'object' ? roleLabels : {}) };
  const label = labels[key] || key;
  const group = opts.group ? String(opts.group) : '';
  const withGroup = Boolean(opts.withGroup && group && (key === 'lead' || key === 'member'));
  const text = withGroup ? `${label} · ${group}` : label;
  return `<span class="badge ${ROLE_TONES[key] || 'neutral'} auth-role-badge" data-role="${escapeHTML(key)}">${icon('shield', 11)}${escapeHTML(text)}</span>`;
}

/* --------------------------------------------------------------------------
   Public API · status & prefs
   -------------------------------------------------------------------------- */

export async function fetchAuthStatus() {
  const data = await api.get('/api/auth/status');
  return normalizeStatus(data);
}

export async function fetchMePrefs() {
  const data = await api.get('/api/me/prefs');
  return normalizePrefsPayload(data);
}

export async function updateMyPrefs(patch) {
  const body = patch && typeof patch === 'object' && !Array.isArray(patch) ? patch : {};
  const data = await api.put('/api/me/prefs', body);
  return normalizePrefsPayload(data);
}

export async function logoutSession() {
  const data = await api.post('/api/auth/logout', {});
  return data && typeof data === 'object' ? data : { ok: true };
}

/* --------------------------------------------------------------------------
   Form helpers
   -------------------------------------------------------------------------- */

function setFormError(el, message) {
  if (!el) return;
  const text = message === undefined || message === null ? '' : String(message);
  el.textContent = text;
  el.hidden = !text;
}

function clearInvalidFields(form) {
  if (!form || typeof form.querySelectorAll !== 'function') return;
  form.querySelectorAll('.field.invalid').forEach((field) => field.classList.remove('invalid'));
}

function markInvalidField(form, name) {
  if (!form || typeof form.querySelector !== 'function') return;
  const input = form.querySelector(`[name="${name}"]`);
  if (!input) return;
  if (typeof input.closest === 'function') {
    const field = input.closest('.field');
    if (field) field.classList.add('invalid');
  }
  if (typeof input.focus === 'function') {
    try { input.focus(); } catch (_) {}
  }
}

function showFormError(form, errorEl, message, fieldName = '') {
  clearInvalidFields(form);
  if (fieldName) markInvalidField(form, fieldName);
  setFormError(errorEl, message);
}

function bindErrorClear(form, errorEl) {
  if (!form || typeof form.addEventListener !== 'function') return;
  const handler = (event) => {
    const target = event && event.target;
    const field = target && typeof target.closest === 'function' ? target.closest('.field') : null;
    if (field) field.classList.remove('invalid');
    setFormError(errorEl, '');
  };
  form.addEventListener('input', handler);
  form.addEventListener('change', handler);
}

function passwordToggleHTML(inputId) {
  return `<button type="button" class="auth-eye" data-auth-toggle="${escapeHTML(inputId)}" aria-label="显示密码" aria-pressed="false" title="显示密码">${icon('eye', 16)}</button>`;
}

function bindPasswordToggles(scope) {
  if (!scope || typeof scope.addEventListener !== 'function') return;
  scope.addEventListener('click', (event) => {
    const target = event && event.target;
    const btn = target && typeof target.closest === 'function' ? target.closest('[data-auth-toggle]') : null;
    if (!btn) return;
    if (typeof scope.contains === 'function' && !scope.contains(btn)) return;
    const inputId = btn.getAttribute('data-auth-toggle');
    const input = inputId && typeof scope.querySelector === 'function' ? scope.querySelector(`#${inputId}`) : null;
    if (!input) return;
    const show = input.type === 'password';
    input.type = show ? 'text' : 'password';
    btn.innerHTML = icon(show ? 'eyeOff' : 'eye', 16);
    btn.setAttribute('aria-label', show ? '隐藏密码' : '显示密码');
    btn.setAttribute('aria-pressed', String(show));
    btn.setAttribute('title', show ? '隐藏密码' : '显示密码');
  });
}

function bindBrandLogoFallback(scope) {
  if (!scope || typeof scope.querySelectorAll !== 'function') return;
  scope.querySelectorAll('.auth-brand-logo img, .auth-loading-logo img').forEach((img) => {
    img.addEventListener('error', () => {
      img.hidden = true;
      const wrap = img.parentElement;
      const fallback = wrap && typeof wrap.querySelector === 'function'
        ? wrap.querySelector('.auth-brand-logo-fallback')
        : null;
      if (fallback) fallback.hidden = false;
    });
  });
}

function setButtonBusy(btn, busy, busyText, idleText) {
  if (!btn) return;
  btn.disabled = busy;
  btn.classList.toggle('is-loading', busy);
  const label = typeof btn.querySelector === 'function' ? btn.querySelector('span') : null;
  if (label) label.textContent = busy ? busyText : idleText;
}

function focusLater(input, delay = 40) {
  if (!input || typeof input.focus !== 'function') return;
  const run = () => { try { input.focus(); } catch (_) {} };
  if (typeof setTimeout === 'function') setTimeout(run, delay);
  else run();
}

/* --------------------------------------------------------------------------
   Auth screen · brand / loading / login / setup
   -------------------------------------------------------------------------- */

const screenSeq = new WeakMap();

function brandHTML(mode) {
  const isSetup = mode === 'setup';
  const subtitle = isSetup
    ? '设置战队的首个管理员账号，开启成员协作与权限管理'
    : '让每位队员的进度、任务与页面各就各位';
  const kicker = isSetup ? '首次初始化' : '战队账号登录';
  const kickerIcon = isSetup ? 'rocket' : 'flag';
  const points = isSetup
    ? [
      { icon: 'shield', title: '管理员拥有全部权限', text: '可管理账号、角色权限与页面模板' },
      { icon: 'layers', title: '按角色与组别下发页面', text: '组负责人、队员与只读账号自动套用模板' },
      { icon: 'lock', title: '安全保存凭据', text: '密码加密存储，登录态使用 HttpOnly Cookie' },
    ]
    : [
      { icon: 'shield', title: '角色权限清晰', text: '管理员、组负责人、队员与只读各司其职' },
      { icon: 'users', title: '按组别协作', text: '机械、电控、算法、硬件、运营' },
      { icon: 'sparkles', title: '个性化页面', text: '进度、任务与页面配置按人按角色各就各位' },
    ];
  return `<aside class="auth-brand" aria-label="RoboMonitor">
    <div class="auth-brand-top">
      <span class="auth-brand-logo">
        <img src="/assets/logo.svg" alt="" width="38" height="38">
        <span class="auth-brand-logo-fallback" hidden>${icon('shield', 22)}</span>
      </span>
      <div class="auth-brand-id">
        <div class="auth-brand-eyebrow">ROBOMASTER · ROBOMONITOR</div>
        <h1 class="auth-brand-name">RoboMonitor</h1>
      </div>
    </div>
    <div class="auth-brand-copy">
      <div class="auth-brand-kicker">${icon(kickerIcon, 13)}<span>${escapeHTML(kicker)}</span></div>
      <p class="auth-brand-sub">${escapeHTML(subtitle)}</p>
    </div>
    <ul class="auth-brand-points">
      ${points.map((point) => `<li class="auth-brand-point">
        <span class="auth-brand-point-ico">${icon(point.icon, 15)}</span>
        <span class="auth-brand-point-text"><b>${escapeHTML(point.title)}</b><small>${escapeHTML(point.text)}</small></span>
      </li>`).join('')}
    </ul>
  </aside>`;
}

function renderAuthLoading(container) {
  container.innerHTML = `<div class="auth-screen">
    <div class="auth-shell auth-shell-single">
      <section class="auth-card auth-card-center" role="status" aria-live="polite">
        <span class="auth-loading-logo">
          <img src="/assets/logo.svg" alt="" width="44" height="44">
          <span class="auth-brand-logo-fallback" hidden>${icon('shield', 24)}</span>
        </span>
        <div class="auth-loading-title">RoboMonitor</div>
        <div class="auth-loading"><span class="auth-spinner" aria-hidden="true"></span><span>正在检查登录状态…</span></div>
      </section>
    </div>
  </div>`;
  bindBrandLogoFallback(container);
}

function renderAuthLoadError(container, error, retry) {
  container.innerHTML = `<div class="auth-screen">
    <div class="auth-shell auth-shell-single">
      <section class="auth-card auth-card-center">
        <span class="auth-single-glyph is-danger">${icon('alert', 22)}</span>
        <h1 class="auth-single-title">无法获取登录状态</h1>
        <div class="auth-error" role="alert">${escapeHTML(errorMessage(error, '无法获取登录状态，请确认本地服务正在运行'))}</div>
        <p class="auth-single-text">请确认 RoboMonitor 服务已启动，然后重新加载。</p>
        <button type="button" class="btn primary lg auth-submit" data-auth-retry>${icon('refresh', 16)}<span>重新加载</span></button>
      </section>
    </div>
  </div>`;
  bindBrandLogoFallback(container);
  const btn = typeof container.querySelector === 'function' ? container.querySelector('[data-auth-retry]') : null;
  if (btn && typeof btn.addEventListener === 'function') btn.addEventListener('click', retry);
}

function renderSignedInScreen(container, status, ctx) {
  const user = status.user || {};
  const name = String(user.displayName || user.username || '当前用户');
  container.innerHTML = `<div class="auth-screen">
    <div class="auth-shell auth-shell-single">
      <section class="auth-card auth-card-center">
        ${avatarHTML(name, { size: 'xl', title: name })}
        <h1 class="auth-single-title">已登录</h1>
        <div class="auth-single-user">
          <div class="auth-single-name">${escapeHTML(name)}</div>
          <div class="auth-single-handle">@${escapeHTML(user.username || '')}</div>
        </div>
        <div class="auth-single-badges">${roleBadgeHTML(user.role, status.roleLabels, { withGroup: true, group: user.group })}</div>
        <button type="button" class="btn primary lg auth-submit" data-auth-continue>${icon('arrowRight', 16)}<span>进入 RoboMonitor</span></button>
      </section>
    </div>
  </div>`;
  const btn = container.querySelector('[data-auth-continue]');
  if (btn) {
    btn.addEventListener('click', () => {
      if (typeof ctx.onAuthenticated === 'function') notifyAuthenticated(ctx.onAuthenticated, user);
      else reloadPage();
    });
  }
}

function renderNoAuthScreen(container, status, ctx) {
  container.innerHTML = `<div class="auth-screen">
    <div class="auth-shell auth-shell-single">
      <section class="auth-card auth-card-center">
        <span class="auth-single-glyph">${icon('shield', 22)}</span>
        <h1 class="auth-single-title">未启用登录保护</h1>
        <p class="auth-single-text">当前服务端未开启账号验证，可直接进入 RoboMonitor。如需启用，请在服务端配置中开启登录验证后刷新页面。</p>
        <button type="button" class="btn primary lg auth-submit" data-auth-continue>${icon('arrowRight', 16)}<span>进入 RoboMonitor</span></button>
      </section>
    </div>
  </div>`;
  const btn = container.querySelector('[data-auth-continue]');
  if (btn) {
    btn.addEventListener('click', () => {
      if (typeof ctx.onAuthenticated === 'function') notifyAuthenticated(ctx.onAuthenticated, status.user || null);
      else reloadPage();
    });
  }
}

function renderLoginScreen(container, status, ctx) {
  container.innerHTML = `<div class="auth-screen">
    <div class="auth-shell">
      ${brandHTML('login')}
      <section class="auth-card" aria-labelledby="auth-card-title">
        <header class="auth-card-head">
          <span class="auth-card-glyph">${icon('lock', 18)}</span>
          <div class="auth-card-head-text">
            <h2 class="auth-card-title" id="auth-card-title">登录</h2>
            <p class="auth-card-sub">使用战队账号进入 RoboMonitor</p>
          </div>
        </header>
        <form class="auth-form" id="auth-login-form" novalidate>
          <div class="field auth-field">
            <label class="field-label" for="auth-login-username"><span>用户名</span></label>
            <input class="input auth-input" id="auth-login-username" name="username" type="text" autocomplete="username" autocapitalize="off" autocorrect="off" spellcheck="false" maxlength="32" placeholder="请输入用户名" required>
          </div>
          <div class="field auth-field">
            <label class="field-label" for="auth-login-password"><span>密码</span></label>
            <div class="auth-input-wrap">
              <input class="input auth-input" id="auth-login-password" name="password" type="password" autocomplete="current-password" maxlength="128" placeholder="请输入密码" required>
              ${passwordToggleHTML('auth-login-password')}
            </div>
          </div>
          <div class="auth-error" id="auth-login-error" role="alert" aria-live="assertive" hidden></div>
          <button class="btn primary lg auth-submit" type="submit" id="auth-login-submit">${icon('arrowRight', 16)}<span>登录</span></button>
        </form>
        <footer class="auth-card-foot">${icon('info', 13)}<span>登录状态保存在浏览器安全 Cookie 中；如需切换账号，请先退出登录。</span></footer>
      </section>
    </div>
  </div>`;
  bindBrandLogoFallback(container);
  const screen = container.querySelector('.auth-screen');
  const form = container.querySelector('#auth-login-form');
  const errorEl = container.querySelector('#auth-login-error');
  if (!form) return;
  bindPasswordToggles(screen || container);
  bindErrorClear(form, errorEl);
  const submitBtn = form.querySelector('#auth-login-submit');
  let submitting = false;

  form.addEventListener('submit', async (event) => {
    if (event && typeof event.preventDefault === 'function') event.preventDefault();
    if (submitting) return;
    const usernameInput = form.querySelector('#auth-login-username');
    const passwordInput = form.querySelector('#auth-login-password');
    const username = String(usernameInput && usernameInput.value ? usernameInput.value : '').trim();
    const password = String(passwordInput && passwordInput.value ? passwordInput.value : '');
    if (!username) {
      showFormError(form, errorEl, '请输入用户名', 'username');
      return;
    }
    if (!password) {
      showFormError(form, errorEl, '请输入密码', 'password');
      return;
    }
    setFormError(errorEl, '');
    clearInvalidFields(form);
    submitting = true;
    setButtonBusy(submitBtn, true, '登录中…', '登录');
    try {
      const result = await api.post('/api/auth/login', { username, password });
      const user = result && result.user && typeof result.user === 'object' ? result.user : null;
      if (!user) throw new Error('登录响应缺少用户信息，请检查服务端版本');
      setButtonBusy(submitBtn, true, '登录成功，正在进入…', '登录');
      notifyAuthenticated(ctx.onAuthenticated, user);
    } catch (error) {
      submitting = false;
      setButtonBusy(submitBtn, false, '登录中…', '登录');
      let message = errorMessage(error, '登录失败，请稍后重试');
      if (error && error.status === 401) {
        const raw = typeof error.message === 'string' ? error.message.trim() : '';
        if (!raw || raw === '请求失败（HTTP 401）') message = '用户名或密码错误';
      }
      setFormError(errorEl, message);
      if (passwordInput) {
        try { passwordInput.focus(); } catch (_) {}
      }
    }
  });
  focusLater(form.querySelector('#auth-login-username'));
}

function renderSetupScreen(container, status, ctx) {
  const groups = Array.isArray(status.groups) && status.groups.length ? status.groups : DEFAULT_GROUPS;
  const groupOptions = groups.map((group) => `<option value="${escapeHTML(group)}">${escapeHTML(group)}</option>`).join('');
  container.innerHTML = `<div class="auth-screen">
    <div class="auth-shell">
      ${brandHTML('setup')}
      <section class="auth-card" aria-labelledby="auth-card-title">
        <header class="auth-card-head">
          <span class="auth-card-glyph">${icon('shield', 18)}</span>
          <div class="auth-card-head-text">
            <h2 class="auth-card-title" id="auth-card-title">初始化管理员账号</h2>
            <p class="auth-card-sub">创建后将自动登录，并可继续配置成员账号</p>
          </div>
        </header>
        <form class="auth-form" id="auth-setup-form" novalidate>
          <div class="field auth-field">
            <label class="field-label" for="auth-setup-username"><span>用户名<span class="req">*</span></span><span class="hint">3–32 位字母、数字、_ 或 -</span></label>
            <input class="input auth-input" id="auth-setup-username" name="username" type="text" autocomplete="username" autocapitalize="off" autocorrect="off" spellcheck="false" maxlength="32" placeholder="例如：admin" required>
          </div>
          <div class="field auth-field">
            <label class="field-label" for="auth-setup-displayName"><span>显示名称</span><span class="hint">可选</span></label>
            <input class="input auth-input" id="auth-setup-displayName" name="displayName" type="text" autocomplete="name" maxlength="40" placeholder="例如：陈队长">
          </div>
          <div class="auth-form-row">
            <div class="field auth-field">
              <label class="field-label" for="auth-setup-password"><span>密码<span class="req">*</span></span><span class="hint">至少 6 位</span></label>
              <div class="auth-input-wrap">
                <input class="input auth-input" id="auth-setup-password" name="password" type="password" autocomplete="new-password" maxlength="128" placeholder="设置登录密码" required>
                ${passwordToggleHTML('auth-setup-password')}
              </div>
            </div>
            <div class="field auth-field">
              <label class="field-label" for="auth-setup-confirmPassword"><span>确认密码<span class="req">*</span></span></label>
              <div class="auth-input-wrap">
                <input class="input auth-input" id="auth-setup-confirmPassword" name="confirmPassword" type="password" autocomplete="new-password" maxlength="128" placeholder="再次输入密码" required>
                ${passwordToggleHTML('auth-setup-confirmPassword')}
              </div>
            </div>
          </div>
          <div class="field auth-field">
            <label class="field-label" for="auth-setup-group"><span>分组</span><span class="hint">可选</span></label>
            <select class="select auth-input" id="auth-setup-group" name="group">
              <option value="">不指定</option>
              ${groupOptions}
            </select>
          </div>
          <div class="auth-error" id="auth-setup-error" role="alert" aria-live="assertive" hidden></div>
          <button class="btn primary lg auth-submit" type="submit" id="auth-setup-submit">${icon('shield', 16)}<span>创建管理员账号</span></button>
          ${ctx.onCancel ? `<button type="button" class="btn ghost auth-cancel" data-auth-cancel>${icon('arrowLeft', 15)}<span>暂不启用 / 返回</span></button>` : ''}
        </form>
        <footer class="auth-card-foot">${icon('info', 13)}<span>该账号将拥有全部管理权限，登录后可继续创建其他成员账号与角色页面模板。</span></footer>
      </section>
    </div>
  </div>`;
  bindBrandLogoFallback(container);
  const screen = container.querySelector('.auth-screen');
  const form = container.querySelector('#auth-setup-form');
  const errorEl = container.querySelector('#auth-setup-error');
  if (!form) return;
  bindPasswordToggles(screen || container);
  bindErrorClear(form, errorEl);
  const submitBtn = form.querySelector('#auth-setup-submit');
  const cancelBtn = container.querySelector('[data-auth-cancel]');
  if (cancelBtn) {
    cancelBtn.addEventListener('click', () => {
      if (typeof ctx.onCancel === 'function') invokeCallback(ctx.onCancel);
    });
  }
  let submitting = false;

  form.addEventListener('submit', async (event) => {
    if (event && typeof event.preventDefault === 'function') event.preventDefault();
    if (submitting) return;
    const usernameInput = form.querySelector('#auth-setup-username');
    const displayNameInput = form.querySelector('#auth-setup-displayName');
    const passwordInput = form.querySelector('#auth-setup-password');
    const confirmInput = form.querySelector('#auth-setup-confirmPassword');
    const groupInput = form.querySelector('#auth-setup-group');
    const username = String(usernameInput && usernameInput.value ? usernameInput.value : '').trim();
    const displayName = String(displayNameInput && displayNameInput.value ? displayNameInput.value : '').trim();
    const password = String(passwordInput && passwordInput.value ? passwordInput.value : '');
    const confirmPassword = String(confirmInput && confirmInput.value ? confirmInput.value : '');
    const group = String(groupInput && groupInput.value ? groupInput.value : '');
    if (!username) {
      showFormError(form, errorEl, '请输入用户名', 'username');
      return;
    }
    if (!USERNAME_RE.test(username)) {
      showFormError(form, errorEl, '用户名需为 3–32 位字母、数字、下划线或短横线', 'username');
      return;
    }
    if (password.length < PASSWORD_MIN) {
      showFormError(form, errorEl, `密码至少需要 ${PASSWORD_MIN} 位`, 'password');
      return;
    }
    if (password !== confirmPassword) {
      showFormError(form, errorEl, '两次输入的密码不一致', 'confirmPassword');
      return;
    }
    setFormError(errorEl, '');
    clearInvalidFields(form);
    submitting = true;
    setButtonBusy(submitBtn, true, '创建中…', '创建管理员账号');
    try {
      const payload = { username, password };
      if (displayName) payload.displayName = displayName;
      if (group) payload.group = group;
      const result = await api.post('/api/auth/setup', payload);
      const user = result && result.user && typeof result.user === 'object' ? result.user : null;
      if (!user) throw new Error('初始化响应缺少用户信息，请检查服务端版本');
      setButtonBusy(submitBtn, true, '创建成功，正在进入…', '创建管理员账号');
      toast('管理员账号已创建，已自动登录', 'success');
      notifyAuthenticated(ctx.onAuthenticated, user);
    } catch (error) {
      submitting = false;
      setButtonBusy(submitBtn, false, '创建中…', '创建管理员账号');
      setFormError(errorEl, errorMessage(error, '初始化失败，请稍后重试'));
    }
  });
  focusLater(form.querySelector('#auth-setup-username'));
}

function showAuthScreen(container, status, ctx) {
  if (status.user) {
    if (typeof ctx.onAuthenticated === 'function') {
      notifyAuthenticated(ctx.onAuthenticated, status.user);
      return null;
    }
    renderSignedInScreen(container, status, ctx);
    return typeof container.querySelector === 'function' ? container.querySelector('.auth-screen') : null;
  }
  if (status.needsSetup) {
    renderSetupScreen(container, status, ctx);
    return container.querySelector('.auth-screen');
  }
  if (status.authEnabled) {
    renderLoginScreen(container, status, ctx);
    return container.querySelector('.auth-screen');
  }
  renderNoAuthScreen(container, status, ctx);
  return container.querySelector('.auth-screen');
}

/**
 * 全屏登录 / 首次初始化界面。
 * @param {Element} root 挂载容器（缺省为 #app）
 * @param {{ status?: object, onAuthenticated?: (user: object) => void, onCancel?: () => void }} [options]
 */
export function renderAuthScreen(root, options = {}) {
  const container = root || (typeof document !== 'undefined' ? document.getElementById('app') : null);
  if (!container) {
    console.error('[auth] renderAuthScreen 缺少挂载容器');
    return null;
  }
  const opts = options && typeof options === 'object' ? options : {};
  const ctx = {
    onAuthenticated: typeof opts.onAuthenticated === 'function' ? opts.onAuthenticated : null,
    onCancel: typeof opts.onCancel === 'function' ? opts.onCancel : null,
  };
  const seq = (screenSeq.get(container) || 0) + 1;
  screenSeq.set(container, seq);
  const isCurrent = () => screenSeq.get(container) === seq;

  const status = opts.status;
  if (!status) {
    renderAuthLoading(container);
    fetchAuthStatus().then((data) => {
      if (!isCurrent()) return;
      showAuthScreen(container, normalizeStatus(data), ctx);
    }).catch((error) => {
      if (!isCurrent()) return;
      renderAuthLoadError(container, error, () => renderAuthScreen(container, { ...opts, status: undefined }));
    });
    return typeof container.querySelector === 'function' ? container.querySelector('.auth-screen') : null;
  }
  if (typeof status.then === 'function') {
    renderAuthLoading(container);
    status.then((data) => {
      if (!isCurrent()) return;
      showAuthScreen(container, normalizeStatus(data), ctx);
    }).catch((error) => {
      if (!isCurrent()) return;
      renderAuthLoadError(container, error, () => renderAuthScreen(container, { ...opts, status: undefined }));
    });
    return typeof container.querySelector === 'function' ? container.querySelector('.auth-screen') : null;
  }
  return showAuthScreen(container, normalizeStatus(status), ctx);
}

/* --------------------------------------------------------------------------
   Account panel
   -------------------------------------------------------------------------- */

export function openAccountPanel(options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const handlers = opts.handlers && typeof opts.handlers === 'object' ? opts.handlers : {};
  const roleLabels = { ...DEFAULT_ROLE_LABELS, ...(opts.roleLabels && typeof opts.roleLabels === 'object' ? opts.roleLabels : {}) };
  const user = opts.user && typeof opts.user === 'object' ? opts.user : null;
  if (!user) {
    api.get('/api/auth/me').then((result) => {
      const me = result && result.user && typeof result.user === 'object' ? result.user : null;
      if (me) openAccountPanel({ ...opts, user: me });
      else toast('无法获取当前账号信息', 'error');
    }).catch((error) => {
      toast(errorMessage(error, '无法获取当前账号信息'), 'error');
    });
    return null;
  }

  const displayName = String(user.displayName || user.username || '未命名用户');
  const username = String(user.username || '');
  const role = String(user.role || 'member');
  const group = user.group ? String(user.group) : '';
  const memberId = user.memberId ? String(user.memberId) : '';
  const active = user.active !== false;
  const roleLabel = roleLabels[role] || role;

  const body = `<div class="auth-account">
    <div class="auth-account-hero">
      ${avatarHTML(displayName, { size: 'xl', title: displayName })}
      <div class="auth-account-id">
        <div class="auth-account-name">${escapeHTML(displayName)}</div>
        <div class="auth-account-handle">@${escapeHTML(username)}</div>
        <div class="auth-account-badges">
          ${roleBadgeHTML(role, roleLabels, { withGroup: true, group })}
          ${active ? '' : '<span class="badge danger auth-role-badge">已禁用</span>'}
        </div>
      </div>
    </div>
    <dl class="auth-account-meta">
      <div class="auth-meta-item"><dt>角色</dt><dd>${escapeHTML(roleLabel)}</dd></div>
      <div class="auth-meta-item"><dt>组别</dt><dd>${escapeHTML(group || '未指定')}</dd></div>
      <div class="auth-meta-item"><dt>关联队员</dt><dd>${memberId ? `<code class="auth-code">${escapeHTML(memberId)}</code>` : '未绑定'}</dd></div>
      <div class="auth-meta-item"><dt>账号状态</dt><dd>${active ? '启用' : '已禁用'}</dd></div>
    </dl>
    <div class="auth-account-actions" role="group" aria-label="账号操作">
      <button type="button" class="auth-action" data-account-action="appearance">
        <span class="auth-action-ico">${icon('sparkles', 16)}</span>
        <span class="auth-action-text"><b>外观与个性化</b><small>背景、强调色与界面密度</small></span>
        ${icon('chevronRight', 14)}
      </button>
      <button type="button" class="auth-action" data-account-action="password">
        <span class="auth-action-ico">${icon('lock', 16)}</span>
        <span class="auth-action-text"><b>修改密码</b><small>更新当前账号的登录密码</small></span>
        ${icon('chevronRight', 14)}
      </button>
      <button type="button" class="auth-action" data-account-action="refresh">
        <span class="auth-action-ico">${icon('refresh', 16)}</span>
        <span class="auth-action-text"><b>刷新数据</b><small>重新拉取最新战情数据</small></span>
        ${icon('chevronRight', 14)}
      </button>
      <button type="button" class="auth-action is-danger" data-account-action="logout">
        <span class="auth-action-ico">${icon('power', 16)}</span>
        <span class="auth-action-text"><b>退出登录</b><small>结束当前会话并返回登录页</small></span>
        ${icon('chevronRight', 14)}
      </button>
    </div>
  </div>`;

  const modal = openModal({
    title: '我的账号',
    subtitle: '查看账号信息与管理登录状态',
    iconName: 'users',
    size: 'sm',
    className: 'auth-account-modal',
    body,
    footer: '<button type="button" class="btn subtle" data-modal-close>关闭</button>',
  });

  const handleAction = async (action) => {
    if (action === 'appearance') {
      if (modal.isConnected) closeModal();
      if (typeof handlers.onOpenAppearance === 'function') invokeCallback(handlers.onOpenAppearance);
      else toast('暂未接入外观与个性化面板', 'info');
      return;
    }
    if (action === 'password') {
      if (modal.isConnected) closeModal();
      const onDone = typeof handlers.onChangePassword === 'function' ? handlers.onChangePassword : undefined;
      openChangePasswordModal({ onDone });
      return;
    }
    if (action === 'refresh') {
      if (modal.isConnected) closeModal();
      if (typeof handlers.onRefresh === 'function') invokeCallback(handlers.onRefresh);
      else toast('暂未接入刷新操作', 'info');
      return;
    }
    if (action === 'logout') {
      const confirmed = await confirmDialog({
        title: '退出登录',
        message: '确定要退出当前账号吗？退出后需要重新输入用户名和密码。',
        confirmText: '退出登录',
        cancelText: '取消',
        iconName: 'power',
        danger: true,
      });
      if (!confirmed) {
        openAccountPanel(opts);
        return;
      }
      try {
        await logoutSession();
      } catch (error) {
        if (!error || error.status !== 401) {
          toast(errorMessage(error, '退出登录失败，请稍后重试'), 'error');
          openAccountPanel(opts);
          return;
        }
      }
      toast('已退出登录', 'success');
      if (typeof handlers.onLogout === 'function') invokeCallback(handlers.onLogout);
      else reloadPage();
    }
  };

  if (typeof modal.addEventListener === 'function') {
    modal.addEventListener('click', (event) => {
      const target = event && event.target;
      const btn = target && typeof target.closest === 'function' ? target.closest('[data-account-action]') : null;
      if (!btn) return;
      if (typeof modal.contains === 'function' && !modal.contains(btn)) return;
      const action = btn.getAttribute('data-account-action');
      if (!action || btn.disabled) return;
      btn.disabled = true;
      Promise.resolve(handleAction(action)).catch((error) => {
        console.error('[auth] 账号操作失败', error);
      }).finally(() => {
        if (btn.isConnected) btn.disabled = false;
      });
    });
  }
  return modal;
}

/* --------------------------------------------------------------------------
   Change password
   -------------------------------------------------------------------------- */

export function openChangePasswordModal(options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const onDone = typeof opts.onDone === 'function' ? opts.onDone : null;
  const modal = openModal({
    title: '修改密码',
    subtitle: '修改后下次登录请使用新密码',
    iconName: 'lock',
    size: 'sm',
    className: 'auth-password-modal',
    body: `<form class="auth-form auth-password-form" id="auth-password-form" novalidate>
      <div class="field auth-field">
        <label class="field-label" for="auth-pw-current"><span>当前密码<span class="req">*</span></span></label>
        <div class="auth-input-wrap">
          <input class="input auth-input" id="auth-pw-current" name="currentPassword" type="password" autocomplete="current-password" maxlength="128" placeholder="请输入当前密码" required>
          ${passwordToggleHTML('auth-pw-current')}
        </div>
      </div>
      <div class="field auth-field">
        <label class="field-label" for="auth-pw-new"><span>新密码<span class="req">*</span></span><span class="hint">至少 6 位</span></label>
        <div class="auth-input-wrap">
          <input class="input auth-input" id="auth-pw-new" name="newPassword" type="password" autocomplete="new-password" maxlength="128" placeholder="设置新密码" required>
          ${passwordToggleHTML('auth-pw-new')}
        </div>
      </div>
      <div class="field auth-field">
        <label class="field-label" for="auth-pw-confirm"><span>确认新密码<span class="req">*</span></span></label>
        <div class="auth-input-wrap">
          <input class="input auth-input" id="auth-pw-confirm" name="confirmPassword" type="password" autocomplete="new-password" maxlength="128" placeholder="再次输入新密码" required>
          ${passwordToggleHTML('auth-pw-confirm')}
        </div>
      </div>
      <div class="auth-error" id="auth-password-error" role="alert" aria-live="assertive" hidden></div>
    </form>`,
    footer: `<button type="button" class="btn subtle" data-modal-close>取消</button><button type="submit" form="auth-password-form" class="btn primary" id="auth-password-submit">${icon('save', 15)}<span>保存新密码</span></button>`,
  });

  const form = modal.querySelector('#auth-password-form');
  const errorEl = modal.querySelector('#auth-password-error');
  const submitBtn = modal.querySelector('#auth-password-submit');
  bindPasswordToggles(modal);
  if (!form) return modal;
  bindErrorClear(form, errorEl);
  let submitting = false;

  form.addEventListener('submit', async (event) => {
    if (event && typeof event.preventDefault === 'function') event.preventDefault();
    if (submitting) return;
    const currentInput = form.querySelector('#auth-pw-current');
    const newInput = form.querySelector('#auth-pw-new');
    const confirmInput = form.querySelector('#auth-pw-confirm');
    const currentPassword = String(currentInput && currentInput.value ? currentInput.value : '');
    const newPassword = String(newInput && newInput.value ? newInput.value : '');
    const confirmPassword = String(confirmInput && confirmInput.value ? confirmInput.value : '');
    if (!currentPassword) {
      showFormError(form, errorEl, '请输入当前密码', 'currentPassword');
      return;
    }
    if (newPassword.length < PASSWORD_MIN) {
      showFormError(form, errorEl, `新密码至少需要 ${PASSWORD_MIN} 位`, 'newPassword');
      return;
    }
    if (newPassword !== confirmPassword) {
      showFormError(form, errorEl, '两次输入的新密码不一致', 'confirmPassword');
      return;
    }
    setFormError(errorEl, '');
    clearInvalidFields(form);
    submitting = true;
    setButtonBusy(submitBtn, true, '保存中…', '保存新密码');
    try {
      await api.post('/api/auth/password', { currentPassword, newPassword });
      submitting = false;
      setButtonBusy(submitBtn, false, '保存中…', '保存新密码');
      toast('密码已修改', 'success');
      if (modal.isConnected) closeModal();
      if (onDone) invokeCallback(onDone);
    } catch (error) {
      submitting = false;
      setButtonBusy(submitBtn, false, '保存中…', '保存新密码');
      setFormError(errorEl, errorMessage(error, '密码修改失败，请稍后重试'));
    }
  });
  return modal;
}

/* --------------------------------------------------------------------------
   User & role-preset admin
   -------------------------------------------------------------------------- */

function hasContent(value) {
  if (value === undefined || value === null || value === '') return false;
  if (typeof value === 'object') return Object.keys(value).length > 0;
  return true;
}

function pickPagePrefs(prefs) {
  if (!prefs || typeof prefs !== 'object' || Array.isArray(prefs)) return null;
  const out = {};
  for (const [key] of PREFS_KEYS) {
    const value = prefs[key];
    if (hasContent(value)) out[key] = value;
  }
  return Object.keys(out).length ? out : null;
}

function templateSummary(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return { empty: true, parts: [] };
  const keys = Object.keys(value).filter((key) => value[key] !== undefined && value[key] !== null);
  if (!keys.length) return { empty: true, parts: [] };
  const parts = [];
  const known = new Set(PREFS_KEYS.map(([key]) => key));
  for (const [key, label] of PREFS_KEYS) {
    if (keys.includes(key)) parts.push(label);
  }
  for (const key of keys) {
    if (!known.has(key)) parts.push(key);
  }
  return { empty: parts.length === 0, parts };
}

function mergeLocalPreset(current, kind, key, value) {
  const next = {
    byRole: { ...((current && current.byRole) || {}) },
    byGroup: { ...((current && current.byGroup) || {}) },
  };
  if (kind === 'role') next.byRole[key] = value;
  else next.byGroup[key] = value;
  return next;
}

function templateDisplayName(kind, key, roleLabels) {
  if (kind === 'role') return roleLabels[key] || key;
  return `${key}组`;
}

function templateItemHTML(kind, key, title, desc, value) {
  const summary = templateSummary(value);
  const chips = summary.empty
    ? '<span class="auth-template-empty">未设置模板</span>'
    : summary.parts.map((part) => `<span class="tag accent">${escapeHTML(part)}</span>`).join('');
  const kindAttr = escapeHTML(kind);
  const keyAttr = escapeHTML(key);
  return `<div class="auth-template" data-template-kind="${kindAttr}" data-template-key="${keyAttr}">
    <div class="auth-template-main">
      <div class="auth-template-title"><b>${escapeHTML(title)}</b><code class="auth-code">${keyAttr}</code></div>
      <div class="auth-template-desc">${escapeHTML(desc)}</div>
      <div class="auth-template-chips">${chips}</div>
    </div>
    <div class="auth-template-actions">
      <button type="button" class="btn sm accent-soft" data-user-action="save-template" data-template-kind="${kindAttr}" data-template-key="${keyAttr}" title="将当前我的页面配置保存为该模板">${icon('save', 13)}<span>保存当前配置为模板</span></button>
      <button type="button" class="btn sm subtle" data-user-action="clear-template" data-template-kind="${kindAttr}" data-template-key="${keyAttr}" title="清除该模板"${summary.empty ? ' disabled' : ''}>${icon('trash', 13)}<span>清除</span></button>
    </div>
  </div>`;
}

function userRowHTML(user, currentUser, roleLabels) {
  const id = String(user.id === undefined || user.id === null ? '' : user.id);
  const username = String(user.username || '');
  const displayName = String(user.displayName || username || '未命名用户');
  const role = String(user.role || 'member');
  const group = user.group ? String(user.group) : '';
  const memberId = user.memberId ? String(user.memberId) : '';
  const active = user.active !== false;
  const isSelf = Boolean(currentUser && (
    String(currentUser.id === undefined || currentUser.id === null ? '' : currentUser.id) === id
    || (currentUser.username && currentUser.username === username)
  ));
  const lastLogin = user.lastLoginAt ? fmtDateTime(user.lastLoginAt, { empty: '从未登录' }) : '从未登录';
  const lastLoginTitle = user.lastLoginAt ? String(user.lastLoginAt) : '尚未登录';
  return `<tr data-user-row="${escapeHTML(id)}">
    <td>
      <div class="auth-user-cell">
        ${avatarHTML(displayName, { size: 'sm', title: displayName })}
        <div class="auth-user-id">
          <div class="auth-user-name"><span>${escapeHTML(displayName)}</span>${isSelf ? '<span class="auth-self-tag">当前</span>' : ''}</div>
          <div class="auth-user-handle">@${escapeHTML(username)}</div>
        </div>
      </div>
    </td>
    <td>${roleBadgeHTML(role, roleLabels)}</td>
    <td>${group ? `<span class="tag">${escapeHTML(group)}</span>` : '<span class="auth-muted">—</span>'}</td>
    <td>${memberId ? `<code class="auth-code">${escapeHTML(memberId)}</code>` : '<span class="auth-muted">—</span>'}</td>
    <td><span class="auth-status ${active ? 'is-active' : 'is-disabled'}"><i class="dot ${active ? 'success' : 'neutral'}"></i>${active ? '启用' : '禁用'}</span></td>
    <td class="auth-users-time" title="${escapeHTML(lastLoginTitle)}">${escapeHTML(lastLogin)}</td>
    <td class="auth-users-actions">
      <button type="button" class="btn sm icon-only" data-user-action="edit" data-user-id="${escapeHTML(id)}" title="编辑用户" aria-label="编辑 ${escapeHTML(displayName)}">${icon('edit', 14)}</button>
      <button type="button" class="btn sm icon-only" data-user-action="toggle" data-user-id="${escapeHTML(id)}" title="${active ? '禁用账号' : '启用账号'}" aria-label="${active ? '禁用' : '启用'} ${escapeHTML(displayName)}">${icon('power', 14)}</button>
      <button type="button" class="btn sm icon-only danger" data-user-action="delete" data-user-id="${escapeHTML(id)}" title="删除用户" aria-label="删除 ${escapeHTML(displayName)}">${icon('trash', 14)}</button>
    </td>
  </tr>`;
}

function adminBodyHTML(meta) {
  const guide = ROLE_GUIDE.map((item) => `<li class="auth-guide-item">${roleBadgeHTML(item.role, meta.roleLabels)}<span>${escapeHTML(item.text)}</span></li>`).join('');
  return `<div class="auth-users">
    <section class="auth-users-guide" aria-label="角色权限说明">
      <div class="auth-guide-title">${icon('shield', 14)}<span>角色权限说明</span></div>
      <ul class="auth-guide-list">${guide}</ul>
    </section>
    <section class="auth-users-section" aria-label="用户账号">
      <div class="auth-section-head">
        <div class="auth-section-head-main">
          <div class="auth-section-title">${icon('users', 15)}<span>用户账号</span><span class="auth-count" data-users-count></span></div>
          <div class="auth-section-sub">管理登录账号、角色与组别；禁用后无法登录但保留其数据</div>
        </div>
        <div class="auth-section-actions">
          <button type="button" class="btn sm subtle icon-only" data-user-action="refresh-users" title="刷新用户列表" aria-label="刷新用户列表">${icon('refresh', 14)}</button>
          <button type="button" class="btn sm primary" data-user-action="add-user">${icon('plus', 14)}<span>新增用户</span></button>
        </div>
      </div>
      <div class="auth-users-list" data-users-list></div>
    </section>
    <section class="auth-users-section" aria-label="角色页面模板">
      <div class="auth-section-head">
        <div class="auth-section-head-main">
          <div class="auth-section-title">${icon('layers', 15)}<span>角色页面模板</span></div>
          <div class="auth-section-sub">把当前账号的页面配置保存为角色 / 组别默认模板；用户没有个人覆盖时自动应用</div>
        </div>
        <div class="auth-section-actions">
          <button type="button" class="btn sm subtle icon-only" data-user-action="refresh-presets" title="刷新角色页面模板" aria-label="刷新角色页面模板">${icon('refresh', 14)}</button>
        </div>
      </div>
      <div class="auth-templates-list" data-templates-list></div>
    </section>
  </div>`;
}

function openUserEditModal(ctx) {
  const { user, roles, roleLabels, groups, handlers } = ctx;
  const isEdit = Boolean(user && typeof user === 'object');
  const reopen = typeof ctx.onDone === 'function' ? ctx.onDone : null;
  const prefix = isEdit ? 'auth-user-edit' : 'auth-user-new';
  const username = isEdit ? String(user.username || '') : '';
  const displayName = isEdit ? String(user.displayName || '') : '';
  const role = isEdit ? String(user.role || 'member') : 'member';
  const group = isEdit ? String(user.group || '') : '';
  const memberId = isEdit ? String(user.memberId || '') : '';
  const active = isEdit ? user.active !== false : true;
  const roleChoices = roles.includes(role) ? roles : [role, ...roles];
  const groupChoices = groups.includes(group) || !group ? groups : [group, ...groups];
  const roleOptions = roleChoices.map((item) => `<option value="${escapeHTML(item)}"${item === role ? ' selected' : ''}>${escapeHTML(roleLabels[item] || item)}（${escapeHTML(item)}）</option>`).join('');
  const groupOptions = `<option value="">不指定</option>${groupChoices.map((item) => `<option value="${escapeHTML(item)}"${item === group ? ' selected' : ''}>${escapeHTML(item)}</option>`).join('')}`;
  const reqMark = isEdit ? '' : '<span class="req">*</span>';

  const modal = openModal({
    title: isEdit ? '编辑用户' : '新增用户',
    subtitle: isEdit ? `修改 @${username || 'user'} 的资料、角色与登录密码` : '创建一个新的 RoboMonitor 登录账号',
    iconName: isEdit ? 'edit' : 'plus',
    className: 'auth-user-edit-modal',
    body: `<form class="auth-form auth-user-form" id="${prefix}-form" novalidate>
      <div class="auth-user-form-grid">
        <div class="field auth-field">
          <label class="field-label" for="${prefix}-username"><span>用户名${reqMark}</span><span class="hint">${isEdit ? '不可修改' : '3–32 位字母、数字、_ 或 -'}</span></label>
          <input class="input auth-input" id="${prefix}-username" name="username" type="text" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" maxlength="32" placeholder="例如：chen" value="${escapeHTML(username)}"${isEdit ? ' disabled' : ' required'}>
        </div>
        <div class="field auth-field">
          <label class="field-label" for="${prefix}-displayName"><span>显示名称</span><span class="hint">可选</span></label>
          <input class="input auth-input" id="${prefix}-displayName" name="displayName" type="text" autocomplete="off" maxlength="40" placeholder="例如：陈队长" value="${escapeHTML(displayName)}">
        </div>
        <div class="field auth-field">
          <label class="field-label" for="${prefix}-password"><span>${isEdit ? '重置密码' : '密码'}${reqMark}</span><span class="hint">${isEdit ? '留空则不修改' : '至少 6 位'}</span></label>
          <div class="auth-input-wrap">
            <input class="input auth-input" id="${prefix}-password" name="password" type="password" autocomplete="new-password" maxlength="128" placeholder="${isEdit ? '留空不修改，填写则重置密码' : '设置登录密码'}"${isEdit ? '' : ' required'}>
            ${passwordToggleHTML(`${prefix}-password`)}
          </div>
        </div>
        <div class="field auth-field">
          <label class="field-label" for="${prefix}-role"><span>角色<span class="req">*</span></span></label>
          <select class="select auth-input" id="${prefix}-role" name="role">${roleOptions}</select>
        </div>
        <div class="field auth-field">
          <label class="field-label" for="${prefix}-group"><span>组别</span><span class="hint">可选</span></label>
          <select class="select auth-input" id="${prefix}-group" name="group">${groupOptions}</select>
        </div>
        <div class="field auth-field">
          <label class="field-label" for="${prefix}-memberId"><span>关联队员</span><span class="hint">可选</span></label>
          <input class="input auth-input" id="${prefix}-memberId" name="memberId" type="text" autocomplete="off" spellcheck="false" maxlength="80" placeholder="如 mem-chen" value="${escapeHTML(memberId)}">
          <div class="auth-hint">填写 members 集合的记录 id（如 mem-chen）；留空表示不绑定。</div>
        </div>
        <div class="field auth-field full">
          <label class="switch auth-switch"><input type="checkbox" name="active"${active ? ' checked' : ''}><span class="switch-track"></span><span>启用账号（禁用后无法登录，但保留其数据）</span></label>
        </div>
      </div>
      <div class="auth-error" id="${prefix}-error" role="alert" aria-live="assertive" hidden></div>
    </form>`,
    footer: `<button type="button" class="btn subtle" data-user-cancel>取消</button><button type="submit" form="${prefix}-form" class="btn primary" id="${prefix}-submit">${icon('save', 15)}<span>${isEdit ? '保存修改' : '创建用户'}</span></button>`,
  });

  const form = modal.querySelector(`#${prefix}-form`);
  const errorEl = modal.querySelector(`#${prefix}-error`);
  const submitBtn = modal.querySelector(`#${prefix}-submit`);
  const cancelBtn = modal.querySelector('[data-user-cancel]');
  bindPasswordToggles(modal);
  if (!form) return modal;
  bindErrorClear(form, errorEl);
  let submitting = false;

  if (cancelBtn && typeof cancelBtn.addEventListener === 'function') {
    cancelBtn.addEventListener('click', () => {
      if (modal.isConnected) closeModal();
      if (reopen) reopen();
    });
  }

  form.addEventListener('submit', async (event) => {
    if (event && typeof event.preventDefault === 'function') event.preventDefault();
    if (submitting) return;
    const usernameInput = form.querySelector(`#${prefix}-username`);
    const displayNameInput = form.querySelector(`#${prefix}-displayName`);
    const passwordInput = form.querySelector(`#${prefix}-password`);
    const roleInput = form.querySelector(`#${prefix}-role`);
    const groupInput = form.querySelector(`#${prefix}-group`);
    const memberInput = form.querySelector(`#${prefix}-memberId`);
    const activeInput = form.querySelector('input[name="active"]');
    const usernameValue = String(usernameInput && usernameInput.value ? usernameInput.value : '').trim();
    const displayNameValue = String(displayNameInput && displayNameInput.value ? displayNameInput.value : '').trim();
    const passwordValue = String(passwordInput && passwordInput.value ? passwordInput.value : '');
    const roleValue = String(roleInput && roleInput.value ? roleInput.value : 'member');
    const groupValue = String(groupInput && groupInput.value ? groupInput.value : '');
    const memberValue = String(memberInput && memberInput.value ? memberInput.value : '').trim();
    const activeValue = activeInput ? Boolean(activeInput.checked) : true;

    if (!isEdit) {
      if (!usernameValue) {
        showFormError(form, errorEl, '请输入用户名', 'username');
        return;
      }
      if (!USERNAME_RE.test(usernameValue)) {
        showFormError(form, errorEl, '用户名需为 3–32 位字母、数字、下划线或短横线', 'username');
        return;
      }
      if (passwordValue.length < PASSWORD_MIN) {
        showFormError(form, errorEl, `密码至少需要 ${PASSWORD_MIN} 位`, 'password');
        return;
      }
    } else if (passwordValue && passwordValue.length < PASSWORD_MIN) {
      showFormError(form, errorEl, `新密码至少需要 ${PASSWORD_MIN} 位`, 'password');
      return;
    }
    if (!roleChoices.includes(roleValue)) {
      showFormError(form, errorEl, '请选择有效的角色', 'role');
      return;
    }

    setFormError(errorEl, '');
    clearInvalidFields(form);
    submitting = true;
    setButtonBusy(submitBtn, true, '保存中…', isEdit ? '保存修改' : '创建用户');
    try {
      let result;
      if (isEdit) {
        const id = String(user.id === undefined || user.id === null ? '' : user.id);
        if (!id) throw new Error('缺少用户 id，无法保存');
        const payload = {
          displayName: displayNameValue,
          role: roleValue,
          group: groupValue,
          memberId: memberValue,
          active: activeValue,
        };
        if (passwordValue) payload.password = passwordValue;
        result = await api.put(`/api/auth/users/${encodeURIComponent(id)}`, payload);
      } else {
        result = await api.post('/api/auth/users', {
          username: usernameValue,
          password: passwordValue,
          displayName: displayNameValue,
          role: roleValue,
          group: groupValue,
          memberId: memberValue,
          active: activeValue,
        });
      }
      const savedUser = result && result.user && typeof result.user === 'object' ? result.user : null;
      const targetName = displayNameValue || usernameValue || String(savedUser && savedUser.username ? savedUser.username : '') || '用户';
      toast(isEdit ? `已更新用户 ${targetName}` : `已创建用户 ${targetName}`, 'success');
      if (modal.isConnected) closeModal();
      invokeCallback(handlers.onChanged);
      if (reopen) reopen();
    } catch (error) {
      submitting = false;
      setButtonBusy(submitBtn, false, '保存中…', isEdit ? '保存修改' : '创建用户');
      setFormError(errorEl, errorMessage(error, isEdit ? '保存用户失败，请稍后重试' : '创建用户失败，请稍后重试'));
    }
  });
  return modal;
}

export function openUserAdminModal(options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const handlers = opts.handlers && typeof opts.handlers === 'object' ? opts.handlers : {};
  const currentUser = opts.currentUser && typeof opts.currentUser === 'object' ? opts.currentUser : null;
  const meta = resolveMeta(opts.status);
  const { roles, roleLabels, groups } = meta;

  let users = [];
  let usersLoading = true;
  let usersError = '';
  let usersSeq = 0;
  let presets = { byRole: {}, byGroup: {} };
  let presetsLoading = true;
  let presetsError = '';
  let presetsSeq = 0;
  const pendingUsers = new Set();

  const modal = openModal({
    title: '用户与权限管理',
    subtitle: '管理登录账号、角色权限与角色默认页面模板',
    iconName: 'users',
    size: 'lg',
    className: 'auth-users-modal',
    body: adminBodyHTML(meta),
    footer: '<button type="button" class="btn subtle" data-modal-close>关闭</button>',
  });

  const usersHost = modal.querySelector('[data-users-list]');
  const usersCountEl = modal.querySelector('[data-users-count]');
  const templatesHost = modal.querySelector('[data-templates-list]');

  const reopen = () => openUserAdminModal(opts);

  function renderUsers() {
    if (!usersHost || !modal.isConnected) return;
    if (usersCountEl) {
      usersCountEl.textContent = usersLoading || usersError ? '' : `${users.length} 个账号`;
    }
    if (usersLoading) {
      usersHost.innerHTML = `<div class="auth-list-state" role="status"><span class="auth-spinner" aria-hidden="true"></span><span>正在加载用户列表…</span></div>`;
      return;
    }
    if (usersError) {
      usersHost.innerHTML = `<div class="auth-list-state is-error" role="alert">${icon('alert', 16)}<span>${escapeHTML(usersError)}</span><button type="button" class="btn sm" data-user-action="retry-users">${icon('refresh', 13)}<span>重试</span></button></div>`;
      return;
    }
    if (!users.length) {
      usersHost.innerHTML = emptyHTML({ iconName: 'users', title: '暂无用户账号', text: '点击右上角「新增用户」创建第一个账号。' });
      return;
    }
    const rows = users.map((user) => userRowHTML(user, currentUser, roleLabels)).join('');
    usersHost.innerHTML = `<div class="auth-users-table-wrap"><table class="auth-users-table">
      <thead><tr><th>用户</th><th>角色</th><th>组别</th><th>关联队员</th><th>状态</th><th>最近登录</th><th class="auth-users-col-actions">操作</th></tr></thead>
      <tbody>${rows}</tbody>
    </table></div>`;
  }

  function renderTemplates() {
    if (!templatesHost || !modal.isConnected) return;
    if (presetsLoading) {
      templatesHost.innerHTML = `<div class="auth-list-state" role="status"><span class="auth-spinner" aria-hidden="true"></span><span>正在加载角色页面模板…</span></div>`;
      return;
    }
    if (presetsError) {
      templatesHost.innerHTML = `<div class="auth-list-state is-error" role="alert">${icon('alert', 16)}<span>${escapeHTML(presetsError)}</span><button type="button" class="btn sm" data-user-action="retry-presets">${icon('refresh', 13)}<span>重试</span></button></div>`;
      return;
    }
    const roleItems = TEMPLATE_ROLES.map((role) => {
      const title = roleLabels[role] || role;
      const value = presets.byRole ? presets.byRole[role] : null;
      return templateItemHTML('role', role, title, `未设置个人页面配置的「${title}」账号将自动套用该模板`, value);
    }).join('');
    const groupList = groups.length ? groups : Object.keys(presets.byGroup || {});
    const groupItems = groupList.map((group) => {
      const value = presets.byGroup ? presets.byGroup[group] : null;
      return templateItemHTML('group', group, `${group}组`, `未设置个人页面配置的「${group}」组账号将自动套用该模板`, value);
    }).join('');
    templatesHost.innerHTML = `<div class="auth-templates-block">
        <div class="auth-templates-label">${icon('shield', 13)}<span>按角色</span></div>
        <div class="auth-templates-grid">${roleItems}</div>
      </div>
      <div class="auth-templates-block">
        <div class="auth-templates-label">${icon('users', 13)}<span>按组别</span></div>
        <div class="auth-templates-grid">${groupItems}</div>
      </div>
      <div class="auth-templates-note">${icon('info', 13)}<span>模板保存当前账号的看板布局、外观与导航配置；清除模板时向服务端提交 <code>null</code>。用户拥有个人覆盖时优先使用个人配置。</span></div>`;
  }

  async function loadUsers() {
    const seq = ++usersSeq;
    usersLoading = true;
    usersError = '';
    renderUsers();
    try {
      const result = await api.get('/api/auth/users');
      if (seq !== usersSeq || !modal.isConnected) return;
      users = Array.isArray(result && result.users) ? result.users : [];
      usersLoading = false;
      usersError = '';
      renderUsers();
    } catch (error) {
      if (seq !== usersSeq || !modal.isConnected) return;
      usersLoading = false;
      usersError = errorMessage(error, '用户列表加载失败，请重试');
      renderUsers();
    }
  }

  async function loadPresets() {
    const seq = ++presetsSeq;
    presetsLoading = true;
    presetsError = '';
    renderTemplates();
    try {
      const result = await api.get('/api/auth/role-presets');
      if (seq !== presetsSeq || !modal.isConnected) return;
      presets = normalizePresets(result && result.presets);
      presetsLoading = false;
      presetsError = '';
      renderTemplates();
    } catch (error) {
      if (seq !== presetsSeq || !modal.isConnected) return;
      presetsLoading = false;
      presetsError = errorMessage(error, '角色页面模板加载失败，请重试');
      renderTemplates();
    }
  }

  async function handleToggleUser(user, btn) {
    const id = String(user.id === undefined || user.id === null ? '' : user.id);
    if (!id || pendingUsers.has(id)) return;
    pendingUsers.add(id);
    if (btn) btn.disabled = true;
    const nextActive = user.active === false;
    const name = String(user.displayName || user.username || '该用户');
    try {
      const result = await api.put(`/api/auth/users/${encodeURIComponent(id)}`, { active: nextActive });
      const updated = result && result.user && typeof result.user === 'object' ? result.user : null;
      users = users.map((item) => {
        if (String(item.id === undefined || item.id === null ? '' : item.id) !== id) return item;
        return updated ? { ...item, ...updated } : { ...item, active: nextActive };
      });
      toast(nextActive ? `已启用 ${name}` : `已禁用 ${name}`, 'success');
      invokeCallback(handlers.onChanged);
    } catch (error) {
      toast(errorMessage(error, nextActive ? '启用用户失败' : '禁用用户失败'), 'error');
    } finally {
      pendingUsers.delete(id);
      if (modal.isConnected) renderUsers();
    }
  }

  async function handleDeleteUser(user) {
    const id = String(user.id === undefined || user.id === null ? '' : user.id);
    if (!id) return;
    const name = String(user.displayName || user.username || '该用户');
    const handle = String(user.username || '');
    const confirmed = await confirmDialog({
      title: '删除用户',
      message: `确定删除账号「${name}」${handle ? `（@${handle}）` : ''}吗？该操作无法撤销。`,
      confirmText: '删除',
      cancelText: '取消',
      iconName: 'trash',
      danger: true,
    });
    if (!confirmed) {
      reopen();
      return;
    }
    try {
      await api.del(`/api/auth/users/${encodeURIComponent(id)}`);
      toast(`已删除用户 ${name}`, 'success');
      invokeCallback(handlers.onChanged);
    } catch (error) {
      toast(errorMessage(error, '删除用户失败'), 'error');
    }
    reopen();
  }

  async function handleSaveTemplate(btn) {
    const kind = btn.getAttribute('data-template-kind') === 'group' ? 'group' : 'role';
    const key = btn.getAttribute('data-template-key') || '';
    if (!key) return;
    if (typeof handlers.getCurrentPrefs !== 'function') {
      toast('未接入当前页面配置读取，无法保存模板', 'warning');
      return;
    }
    let prefs;
    try {
      prefs = await Promise.resolve(handlers.getCurrentPrefs());
    } catch (error) {
      toast(errorMessage(error, '读取当前页面配置失败'), 'error');
      return;
    }
    const picked = pickPagePrefs(prefs);
    if (!picked) {
      toast('当前没有可保存的页面配置（看板布局、外观、导航均为空）', 'warning');
      return;
    }
    const label = templateDisplayName(kind, key, roleLabels);
    const original = btn.innerHTML;
    btn.disabled = true;
    btn.innerHTML = `${icon('refresh', 13)}<span>保存中…</span>`;
    try {
      const payload = kind === 'role' ? { byRole: { [key]: picked } } : { byGroup: { [key]: picked } };
      const result = await api.put('/api/auth/role-presets', payload);
      presets = result && result.presets ? normalizePresets(result.presets) : mergeLocalPreset(presets, kind, key, picked);
      presetsLoading = false;
      presetsError = '';
      toast(`已保存「${label}」页面模板`, 'success');
      invokeCallback(handlers.onChanged);
    } catch (error) {
      toast(errorMessage(error, '保存页面模板失败'), 'error');
    } finally {
      if (btn.isConnected) {
        btn.disabled = false;
        btn.innerHTML = original;
      }
      if (modal.isConnected) renderTemplates();
    }
  }

  async function handleClearTemplate(btn) {
    const kind = btn.getAttribute('data-template-kind') === 'group' ? 'group' : 'role';
    const key = btn.getAttribute('data-template-key') || '';
    if (!key) return;
    const label = templateDisplayName(kind, key, roleLabels);
    const original = btn.innerHTML;
    btn.disabled = true;
    btn.innerHTML = `${icon('refresh', 13)}<span>清除中…</span>`;
    try {
      const payload = kind === 'role' ? { byRole: { [key]: null } } : { byGroup: { [key]: null } };
      const result = await api.put('/api/auth/role-presets', payload);
      presets = result && result.presets ? normalizePresets(result.presets) : mergeLocalPreset(presets, kind, key, null);
      presetsLoading = false;
      presetsError = '';
      toast(`已清除「${label}」页面模板`, 'success');
      invokeCallback(handlers.onChanged);
    } catch (error) {
      toast(errorMessage(error, '清除页面模板失败'), 'error');
    } finally {
      if (btn.isConnected) {
        btn.disabled = false;
        btn.innerHTML = original;
      }
      if (modal.isConnected) renderTemplates();
    }
  }

  if (typeof modal.addEventListener === 'function') {
    modal.addEventListener('click', (event) => {
      const target = event && event.target;
      const btn = target && typeof target.closest === 'function' ? target.closest('[data-user-action]') : null;
      if (!btn) return;
      if (typeof modal.contains === 'function' && !modal.contains(btn)) return;
      const action = btn.getAttribute('data-user-action');
      if (!action) return;
      if (action === 'add-user') {
        openUserEditModal({ user: null, roles, roleLabels, groups, handlers, onDone: reopen });
        return;
      }
      if (action === 'retry-users' || action === 'refresh-users') {
        loadUsers();
        return;
      }
      if (action === 'retry-presets' || action === 'refresh-presets') {
        loadPresets();
        return;
      }
      if (action === 'save-template') {
        handleSaveTemplate(btn);
        return;
      }
      if (action === 'clear-template') {
        handleClearTemplate(btn);
        return;
      }
      const userId = btn.getAttribute('data-user-id') || '';
      const user = users.find((item) => String(item.id === undefined || item.id === null ? '' : item.id) === userId) || null;
      if (!user) return;
      if (action === 'edit') {
        openUserEditModal({ user, roles, roleLabels, groups, handlers, onDone: reopen });
        return;
      }
      if (action === 'toggle') {
        handleToggleUser(user, btn);
        return;
      }
      if (action === 'delete') {
        handleDeleteUser(user);
      }
    });
  }

  renderUsers();
  renderTemplates();
  loadUsers();
  loadPresets();
  return modal;
}
