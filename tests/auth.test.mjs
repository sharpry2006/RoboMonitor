import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { startMonitorServer } from '../src/server.mjs';
import {
  GROUPS,
  ROLES,
  ROLE_LABELS,
  canDeleteRecord,
  canWriteRecord,
  deepMerge,
  publicAuthUser,
  sanitizeUser,
} from '../src/auth.mjs';
import { AppError } from '../src/util.mjs';
import { cleanDir, cleanEnv, createWebFixture, httpJson, makeTempDir, memoryLogger, quietLogger } from './helpers.mjs';

const FAKE_LAUNCHER = {
  detectApps: () => ({ solidworks: { found: false, path: '' }, bambustudio: { found: false, path: '' } }),
  launchTarget: ({ target }) => ({ ok: true, message: `已启动 ${target}`, target }),
};

async function startAuthLocal(overrides = {}) {
  const dir = overrides.dir || makeTempDir('rmm-auth-');
  const webDir = overrides.webDir || createWebFixture(dir);
  const dataDir = path.join(dir, 'data');
  const bambuDir = overrides.bambuDir || path.join(dir, 'bambu');
  mkdirSync(bambuDir, { recursive: true });
  const env = cleanEnv({
    RM_BAMBU_DATA_DIR: bambuDir,
    RM_BAMBU_MQTT: '0',
    RM_BAMBU_AUTO_IMPORT: '0',
    ...(overrides.env || {}),
  });
  const logger = overrides.logger || quietLogger;
  const app = await startMonitorServer({
    mode: 'local',
    dataDir,
    port: 0,
    host: '127.0.0.1',
    backupIntervalMin: 0,
    env,
    webDir,
    logger,
    launcher: overrides.launcher || FAKE_LAUNCHER,
    platform: 'linux',
    scanRegistry: false,
    skipDetect: true,
    now: overrides.now,
  });
  return { app, dir, webDir, dataDir, bambuDir, env, logger, base: app.url };
}

async function startAuthServer(envOverrides = {}, extra = {}) {
  const dir = extra.dir || makeTempDir('rmm-auth-srv-');
  const env = cleanEnv({
    RM_SYNC_TOKEN: 'srv-secret-token',
    RM_BOT_TOKEN: 'bot-secret-token',
    RM_ONEBOT_WEBHOOK_TOKEN: 'hook-secret-token',
    RM_AI_TOKEN: 'ai-secret-token',
    ...envOverrides,
  });
  const logger = extra.logger || quietLogger;
  const app = await startMonitorServer({
    mode: 'server',
    dataDir: path.join(dir, 'data'),
    port: 0,
    host: '127.0.0.1',
    backupIntervalMin: 0,
    env,
    logger,
    platform: 'linux',
    scanRegistry: false,
  });
  return { app, dir, env, logger, base: app.url };
}

async function setupAdmin(base, body = {}) {
  const res = await httpJson(base, 'POST', '/api/auth/setup', {
    body: { username: 'admin', password: 'admin-pass-123', displayName: '管理员', ...body },
  });
  assert.equal(res.status, 200, res.text);
  const token = res.json.token;
  return { res, token, cookie: `rm_session=${token}`, user: res.json.user };
}

async function createUser(base, adminToken, body) {
  const res = await httpJson(base, 'POST', '/api/auth/users', { token: adminToken, body });
  assert.equal(res.status, 200, res.text);
  return res.json.user;
}

function login(base, username, password) {
  return httpJson(base, 'POST', '/api/auth/login', { body: { username, password } });
}

test('认证未启用（无用户）：status 显示 needsSetup，既有 local 接口行为不变', async () => {
  const ctx = await startAuthLocal({ env: { RM_SYNC_TOKEN: 'local-secret-token' } });
  try {
    const status = await httpJson(ctx.base, 'GET', '/api/auth/status');
    assert.equal(status.status, 200);
    assert.equal(status.json.ok, true);
    assert.equal(status.json.authEnabled, false);
    assert.equal(status.json.needsSetup, true);
    assert.equal(status.json.user, null);
    assert.deepEqual(status.json.roles, ['admin', 'lead', 'member', 'viewer']);
    assert.deepEqual(status.json.roleLabels, { admin: '管理员', lead: '组负责人', member: '队员', viewer: '只读' });
    assert.deepEqual(status.json.groups, ['机械', '电控', '算法', '硬件', '运营']);

    // 原有接口无需认证，行为不变
    const boot = await httpJson(ctx.base, 'GET', '/api/bootstrap');
    assert.equal(boot.status, 200);
    assert.equal(boot.json.localSettings.syncToken, 'local-secret-token');
    const put = await httpJson(ctx.base, 'PUT', '/api/records/vehicles/veh-unauth', { body: { name: '未启用认证也能写' } });
    assert.equal(put.status, 200);
    const settings = await httpJson(ctx.base, 'GET', '/api/local-settings');
    assert.equal(settings.status, 200);
    assert.equal(settings.json.settings.syncToken, 'local-secret-token');

    // 静态资源可访问（登录页需要加载 JS/CSS）
    const html = await fetch(`${ctx.base}/`);
    assert.equal(html.status, 200);
    assert.match(await html.text(), /RM Monitor/);

    // 认证接口始终要求登录
    assert.equal((await httpJson(ctx.base, 'GET', '/api/auth/me')).status, 401);
    assert.equal((await httpJson(ctx.base, 'GET', '/api/auth/users')).status, 401);
    assert.equal((await httpJson(ctx.base, 'GET', '/api/me/prefs')).status, 401);

    // health 不泄露用户信息
    const health = await httpJson(ctx.base, 'GET', '/api/health');
    assert.equal(health.status, 200);
    assert.equal(JSON.stringify(health.json).includes('user'), false);
  } finally {
    await ctx.app.close();
    cleanDir(ctx.dir);
  }
});

test('setup：校验、创建首个 admin、会话 Cookie 与脱敏，重复 setup 409', async () => {
  const ctx = await startAuthLocal();
  try {
    const invalidBodies = [
      { username: 'ab', password: 'secret123' },
      { username: 'bad name', password: 'secret123' },
      { username: 'a'.repeat(33), password: 'secret123' },
      { username: 'admin', password: '12345' },
      { username: 'admin', password: 'x'.repeat(129) },
      { username: 'admin', password: 'secret123', group: '不存在组' },
    ];
    for (const body of invalidBodies) {
      const r = await httpJson(ctx.base, 'POST', '/api/auth/setup', { body });
      assert.equal(r.status, 400, JSON.stringify(body));
      assert.equal(r.json.ok, false);
    }
    let r = await httpJson(ctx.base, 'POST', '/api/auth/setup', { body: [] });
    assert.equal(r.status, 400);

    const password = 'CaptainPass!2026';
    r = await httpJson(ctx.base, 'POST', '/api/auth/setup', { body: { username: 'Captain', password, displayName: '队长', group: '运营' } });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.json.ok, true);
    const { user, token } = r.json;
    assert.match(user.id, /^usr-[0-9a-f]+$/);
    assert.equal(user.username, 'Captain');
    assert.equal(user.displayName, '队长');
    assert.equal(user.role, 'admin');
    assert.equal(user.group, '运营');
    assert.equal(user.memberId, '');
    assert.equal(user.active, true);
    assert.deepEqual(user.prefs, {});
    assert.equal(typeof user.createdAt, 'string');
    assert.equal(typeof user.updatedAt, 'string');
    assert.equal(typeof user.lastLoginAt, 'string');
    assert.equal('passwordHash' in user, false);
    assert.equal('passwordSalt' in user, false);
    assert.equal(JSON.stringify(r.json).includes(password), false);
    assert.match(token, /^[0-9a-f]{64}$/);
    const setCookie = r.headers.get('set-cookie') || '';
    assert.match(setCookie, /^rm_session=[0-9a-f]{64}; Path=\/; HttpOnly; SameSite=Strict; Max-Age=2592000$/);
    assert.equal(setCookie.startsWith(`rm_session=${token};`), true);

    // 数据库中只存 hash + salt，不存明文
    const raw = ctx.app.store.authGetUserById(user.id);
    assert.match(raw.passwordHash, /^[0-9a-f]{128}$/);
    assert.match(raw.passwordSalt, /^[0-9a-f]{32}$/);
    assert.notEqual(raw.passwordHash, password);
    assert.equal(raw.passwordHash.includes(password), false);
    assert.equal(JSON.stringify(ctx.app.store.authListUsers()).includes(password), false);

    // 再次 setup → 409
    r = await httpJson(ctx.base, 'POST', '/api/auth/setup', { body: { username: 'other', password: 'secret123' } });
    assert.equal(r.status, 409);
    assert.deepEqual(r.json, { ok: false, error: '系统已初始化' });

    // status 带 Cookie 识别当前用户
    const status = await httpJson(ctx.base, 'GET', '/api/auth/status', { headers: { Cookie: `rm_session=${token}` } });
    assert.equal(status.status, 200);
    assert.equal(status.json.authEnabled, true);
    assert.equal(status.json.needsSetup, false);
    assert.equal(status.json.user.username, 'Captain');
    assert.equal('passwordHash' in status.json.user, false);
    assert.equal('passwordSalt' in status.json.user, false);
  } finally {
    await ctx.app.close();
    cleanDir(ctx.dir);
  }
});

test('认证启用后：未登录 401、Cookie/Bearer 访问、localSettings 对非 admin 脱敏', async () => {
  const ctx = await startAuthLocal({ env: { RM_SYNC_TOKEN: 'local-secret-token' } });
  try {
    const admin = await setupAdmin(ctx.base);

    // 未登录访问受保护 API → 401
    const protectedRequests = [
      ['GET', '/api/bootstrap', undefined],
      ['GET', '/api/local-settings', undefined],
      ['GET', '/api/export', undefined],
      ['GET', '/api/backups', undefined],
      ['GET', '/api/sync/status', undefined],
      ['PUT', '/api/records/vehicles/veh-x', { name: 'x' }],
      ['DELETE', '/api/records/vehicles/veh-x', undefined],
      ['GET', '/api/unknown', undefined],
      ['GET', '/api/printers/refresh', undefined],
    ];
    for (const [method, p, body] of protectedRequests) {
      const r = await httpJson(ctx.base, method, p, { body });
      assert.equal(r.status, 401, `${method} ${p}`);
      assert.equal(r.json.ok, false);
      assert.equal(r.json.error, '未登录或会话已过期');
    }
    // 无效 token → 401
    assert.equal((await httpJson(ctx.base, 'GET', '/api/bootstrap', { token: 'deadbeef' })).status, 401);

    // 公开接口与静态资源不受影响
    const health = await httpJson(ctx.base, 'GET', '/api/health');
    assert.equal(health.status, 200);
    assert.equal(JSON.stringify(health.json).includes('admin'), false);
    assert.equal((await httpJson(ctx.base, 'GET', '/api/ai/manifest')).status, 200);
    assert.equal((await fetch(`${ctx.base}/`)).status, 200);
    assert.equal((await fetch(`${ctx.base}/js/app.js`)).status, 200);
    // 公开的 auth 接口
    assert.equal((await httpJson(ctx.base, 'GET', '/api/auth/status')).status, 200);

    // 带 Cookie 或 Authorization: Bearer 均可访问
    const viaCookie = await httpJson(ctx.base, 'GET', '/api/bootstrap', { headers: { Cookie: admin.cookie } });
    assert.equal(viaCookie.status, 200);
    assert.equal(viaCookie.json.localSettings.syncToken, 'local-secret-token');
    const viaBearer = await httpJson(ctx.base, 'GET', '/api/bootstrap', { token: admin.token });
    assert.equal(viaBearer.status, 200);
    assert.equal(viaBearer.json.localSettings.syncToken, 'local-secret-token');

    // 新建 lead 并登录
    await createUser(ctx.base, admin.token, { username: 'lead01', password: 'lead-pass-123', role: 'lead', group: '机械' });
    const leadLogin = await login(ctx.base, 'lead01', 'lead-pass-123');
    assert.equal(leadLogin.status, 200);
    const leadToken = leadLogin.json.token;

    // lead 可读 bootstrap，但 localSettings 令牌置空（键保留）且非敏感项保留
    const boot = await httpJson(ctx.base, 'GET', '/api/bootstrap', { token: leadToken });
    assert.equal(boot.status, 200);
    assert.equal(boot.json.localSettings.syncToken, '');
    assert.equal('syncToken' in boot.json.localSettings, true);
    assert.equal(boot.json.localSettings.theme, 'system');
    assert.equal(boot.json.localSettings.forumUrl, 'https://bbs.robomaster.com');
    assert.equal(boot.json.localSettings.bambuDataDir, ctx.bambuDir);

    // GET /api/local-settings 对非 admin 同样脱敏（顶层平铺 / settings / localSettings）
    const ls = await httpJson(ctx.base, 'GET', '/api/local-settings', { token: leadToken });
    assert.equal(ls.status, 200);
    assert.equal(ls.json.syncToken, '');
    assert.equal(ls.json.settings.syncToken, '');
    assert.equal(ls.json.localSettings.syncToken, '');
    assert.equal(ls.json.settings.theme, 'system');
    assert.equal(ls.json.settings.forumUrl, 'https://bbs.robomaster.com');

    // admin 可见原值
    const adminLs = await httpJson(ctx.base, 'GET', '/api/local-settings', { token: admin.token });
    assert.equal(adminLs.status, 200);
    assert.equal(adminLs.json.settings.syncToken, 'local-secret-token');
    assert.equal(adminLs.json.syncToken, 'local-secret-token');
  } finally {
    await ctx.app.close();
    cleanDir(ctx.dir);
  }
});

test('login / logout / me / password：统一失败、Cookie、改密保留当前会话、禁用用户', async () => {
  const ctx = await startAuthLocal();
  try {
    const admin = await setupAdmin(ctx.base, { username: 'rootadmin', password: 'root-pass-123' });

    // 错误密码 / 不存在用户：统一 401 文案
    let r = await httpJson(ctx.base, 'POST', '/api/auth/login', { body: { username: 'rootadmin', password: 'wrong-pass' } });
    assert.equal(r.status, 401);
    assert.deepEqual(r.json, { ok: false, error: '用户名或密码错误' });
    r = await httpJson(ctx.base, 'POST', '/api/auth/login', { body: { username: 'nobody', password: 'whatever1' } });
    assert.equal(r.status, 401);
    assert.deepEqual(r.json, { ok: false, error: '用户名或密码错误' });

    // 用户名大小写不敏感登录
    r = await httpJson(ctx.base, 'POST', '/api/auth/login', { body: { username: 'ROOTADMIN', password: 'root-pass-123' } });
    assert.equal(r.status, 200);
    assert.equal(r.json.ok, true);
    assert.equal(r.json.user.username, 'rootadmin');
    assert.equal('passwordHash' in r.json.user, false);
    assert.match(r.headers.get('set-cookie'), /^rm_session=[0-9a-f]{64}; Path=\/; HttpOnly; SameSite=Strict; Max-Age=2592000$/);
    const token = r.json.token;

    // me
    r = await httpJson(ctx.base, 'GET', '/api/auth/me', { token });
    assert.equal(r.status, 200);
    assert.equal(r.json.user.id, admin.user.id);
    assert.equal(r.json.user.role, 'admin');
    assert.equal((await httpJson(ctx.base, 'GET', '/api/auth/me')).status, 401);

    // password
    r = await httpJson(ctx.base, 'POST', '/api/auth/password', { token, body: { currentPassword: 'wrong-current', newPassword: 'new-pass-456' } });
    assert.equal(r.status, 400);
    r = await httpJson(ctx.base, 'POST', '/api/auth/password', { token, body: { currentPassword: 'root-pass-123', newPassword: '12345' } });
    assert.equal(r.status, 400);
    r = await httpJson(ctx.base, 'POST', '/api/auth/password', { token, body: { currentPassword: 'root-pass-123', newPassword: 'new-pass-456' } });
    assert.equal(r.status, 200);
    assert.deepEqual(r.json, { ok: true });
    // 当前会话保留
    assert.equal((await httpJson(ctx.base, 'GET', '/api/auth/me', { token })).status, 200);
    // 旧密码失败、新密码成功
    r = await httpJson(ctx.base, 'POST', '/api/auth/login', { body: { username: 'rootadmin', password: 'root-pass-123' } });
    assert.equal(r.status, 401);
    r = await httpJson(ctx.base, 'POST', '/api/auth/login', { body: { username: 'rootadmin', password: 'new-pass-456' } });
    assert.equal(r.status, 200);
    const token2 = r.json.token;

    // logout：删除会话、清 Cookie；原 token 失效
    r = await httpJson(ctx.base, 'POST', '/api/auth/logout', { token: token2 });
    assert.equal(r.status, 200);
    assert.deepEqual(r.json, { ok: true });
    assert.equal(r.headers.get('set-cookie'), 'rm_session=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0');
    assert.equal((await httpJson(ctx.base, 'GET', '/api/auth/me', { token: token2 })).status, 401);
    assert.equal((await httpJson(ctx.base, 'GET', '/api/bootstrap', { token: token2 })).status, 401);
    // 未登录 logout 也返回 ok
    r = await httpJson(ctx.base, 'POST', '/api/auth/logout', { body: {} });
    assert.equal(r.status, 200);
    assert.equal(r.json.ok, true);

    // 禁用用户：登录 401，既有会话失效
    const member = await createUser(ctx.base, token, { username: 'member01', password: 'member-pass-1', role: 'member', group: '机械', memberId: 'mem-chen' });
    const mLogin = await login(ctx.base, 'member01', 'member-pass-1');
    assert.equal(mLogin.status, 200);
    const mToken = mLogin.json.token;
    assert.equal((await httpJson(ctx.base, 'GET', '/api/auth/me', { token: mToken })).status, 200);
    r = await httpJson(ctx.base, 'PUT', `/api/auth/users/${member.id}`, { token, body: { active: false } });
    assert.equal(r.status, 200);
    assert.equal(r.json.user.active, false);
    assert.equal((await httpJson(ctx.base, 'GET', '/api/auth/me', { token: mToken })).status, 401);
    r = await httpJson(ctx.base, 'POST', '/api/auth/login', { body: { username: 'member01', password: 'member-pass-1' } });
    assert.equal(r.status, 401);
    assert.equal(r.json.error, '用户名或密码错误');
  } finally {
    await ctx.app.close();
    cleanDir(ctx.dir);
  }
});

test('用户管理（admin）：创建/列表脱敏/重复用户名/非 admin 403/最后一个管理员保护/重置密码', async () => {
  const ctx = await startAuthLocal();
  try {
    const admin = await setupAdmin(ctx.base);
    const lead = await createUser(ctx.base, admin.token, {
      username: 'lead-mech',
      password: 'lead-pass-123',
      displayName: '机械组长',
      role: 'lead',
      group: '机械',
      memberId: 'mem-chen',
    });
    assert.equal(lead.role, 'lead');
    assert.equal(lead.group, '机械');
    assert.equal(lead.memberId, 'mem-chen');
    const member = await createUser(ctx.base, admin.token, {
      username: 'member01',
      password: 'member-pass-123',
      role: 'member',
      group: '机械',
      memberId: 'mem-chen',
    });
    const viewer = await createUser(ctx.base, admin.token, { username: 'viewer01', password: 'viewer-pass-123', role: 'viewer' });
    // 默认角色 member、默认 active=true
    const defaultUser = await createUser(ctx.base, admin.token, { username: 'default-role', password: 'secret123' });
    assert.equal(defaultUser.role, 'member');
    assert.equal(defaultUser.active, true);
    assert.equal(defaultUser.group, '');
    assert.equal(defaultUser.memberId, '');

    // 重复用户名（忽略大小写）→ 400/409
    let r = await httpJson(ctx.base, 'POST', '/api/auth/users', { token: admin.token, body: { username: 'LEAD-MECH', password: 'secret123' } });
    assert.ok([400, 409].includes(r.status), `status=${r.status}`);
    assert.equal(r.json.ok, false);

    // 非法输入
    const invalid = [
      { username: 'x', password: 'secret123' },
      { username: 'validname', password: '123' },
      { username: 'validname', password: 'secret123', role: 'superuser' },
      { username: 'validname', password: 'secret123', group: '后勤' },
    ];
    for (const body of invalid) {
      const rr = await httpJson(ctx.base, 'POST', '/api/auth/users', { token: admin.token, body });
      assert.equal(rr.status, 400, JSON.stringify(body));
    }

    // 列表脱敏
    r = await httpJson(ctx.base, 'GET', '/api/auth/users', { token: admin.token });
    assert.equal(r.status, 200);
    assert.equal(r.json.users.length, 5);
    for (const u of r.json.users) {
      assert.equal('passwordHash' in u, false);
      assert.equal('passwordSalt' in u, false);
    }
    assert.equal(JSON.stringify(r.json).includes('passwordHash'), false);
    assert.equal(JSON.stringify(r.json).includes('admin-pass-123'), false);

    // 非 admin 不可管理用户 / 模板
    const leadToken = (await login(ctx.base, 'lead-mech', 'lead-pass-123')).json.token;
    const memberToken = (await login(ctx.base, 'member01', 'member-pass-123')).json.token;
    for (const token of [leadToken, memberToken]) {
      assert.equal((await httpJson(ctx.base, 'GET', '/api/auth/users', { token })).status, 403);
      r = await httpJson(ctx.base, 'POST', '/api/auth/users', { token, body: { username: 'made-by-nonadmin', password: 'secret123' } });
      assert.equal(r.status, 403);
      assert.equal(r.json.error, '没有权限执行此操作');
      assert.equal((await httpJson(ctx.base, 'PUT', `/api/auth/users/${viewer.id}`, { token, body: { role: 'admin' } })).status, 403);
      assert.equal((await httpJson(ctx.base, 'DELETE', `/api/auth/users/${viewer.id}`, { token })).status, 403);
      assert.equal((await httpJson(ctx.base, 'PUT', '/api/auth/role-presets', { token, body: { byRole: { lead: {} } } })).status, 403);
    }
    assert.equal((await httpJson(ctx.base, 'GET', '/api/auth/users')).status, 401);

    // 最后一个 active admin 不能降级/禁用/删除；admin 不能删自己
    r = await httpJson(ctx.base, 'PUT', `/api/auth/users/${admin.user.id}`, { token: admin.token, body: { role: 'member' } });
    assert.equal(r.status, 400);
    r = await httpJson(ctx.base, 'PUT', `/api/auth/users/${admin.user.id}`, { token: admin.token, body: { active: false } });
    assert.equal(r.status, 400);
    r = await httpJson(ctx.base, 'DELETE', `/api/auth/users/${admin.user.id}`, { token: admin.token });
    assert.equal(r.status, 400);

    // 更新普通用户字段
    r = await httpJson(ctx.base, 'PUT', `/api/auth/users/${member.id}`, {
      token: admin.token,
      body: { displayName: '陈昊', group: '电控', memberId: 'mem-chen', active: true },
    });
    assert.equal(r.status, 200);
    assert.equal(r.json.user.displayName, '陈昊');
    assert.equal(r.json.user.group, '电控');
    assert.equal(r.json.user.memberId, 'mem-chen');
    assert.equal('passwordHash' in r.json.user, false);

    // 创建第二个 admin 后可降级（仍保留至少一个 active admin）
    const admin2 = await createUser(ctx.base, admin.token, { username: 'admin2', password: 'admin2-pass-123', role: 'admin' });
    r = await httpJson(ctx.base, 'PUT', `/api/auth/users/${admin2.id}`, { token: admin.token, body: { role: 'viewer' } });
    assert.equal(r.status, 200);
    assert.equal(r.json.user.role, 'viewer');
    // 此时 admin 是唯一 active admin，仍不能降级自己
    r = await httpJson(ctx.base, 'PUT', `/api/auth/users/${admin.user.id}`, { token: admin.token, body: { role: 'viewer' } });
    assert.equal(r.status, 400);

    // 删除普通用户
    r = await httpJson(ctx.base, 'DELETE', `/api/auth/users/${viewer.id}`, { token: admin.token });
    assert.equal(r.status, 200);
    assert.deepEqual(r.json, { ok: true });
    assert.equal((await login(ctx.base, 'viewer01', 'viewer-pass-123')).status, 401);

    // 管理员重置密码：旧会话失效、旧密码失败、新密码成功
    const mLogin = await login(ctx.base, 'member01', 'member-pass-123');
    assert.equal(mLogin.status, 200);
    const mToken = mLogin.json.token;
    r = await httpJson(ctx.base, 'PUT', `/api/auth/users/${member.id}`, { token: admin.token, body: { password: 'reset-pass-999' } });
    assert.equal(r.status, 200);
    assert.equal((await httpJson(ctx.base, 'GET', '/api/auth/me', { token: mToken })).status, 401);
    assert.equal((await login(ctx.base, 'member01', 'member-pass-123')).status, 401);
    assert.equal((await login(ctx.base, 'member01', 'reset-pass-999')).status, 200);

    // 不存在的用户 → 404
    assert.equal((await httpJson(ctx.base, 'PUT', '/api/auth/users/usr-nope', { token: admin.token, body: { displayName: 'x' } })).status, 404);
    assert.equal((await httpJson(ctx.base, 'DELETE', '/api/auth/users/usr-nope', { token: admin.token })).status, 404);
  } finally {
    await ctx.app.close();
    cleanDir(ctx.dir);
  }
});

test('权限矩阵：admin / lead / member / viewer 的读写与管理边界', async () => {
  const ctx = await startAuthLocal();
  try {
    const admin = await setupAdmin(ctx.base);
    const lead = await createUser(ctx.base, admin.token, { username: 'lead01', password: 'lead-pass-123', role: 'lead', group: '机械', memberId: 'mem-lead' });
    const member = await createUser(ctx.base, admin.token, { username: 'member01', password: 'member-pass-123', role: 'member', group: '机械', memberId: 'mem-chen' });
    await createUser(ctx.base, admin.token, { username: 'member02', password: 'member-pass-123', role: 'member', group: '电控', memberId: 'mem-wang' });
    const viewer = await createUser(ctx.base, admin.token, { username: 'viewer01', password: 'viewer-pass-123', role: 'viewer' });
    assert.equal(lead.role, 'lead');
    assert.equal(viewer.role, 'viewer');

    const leadToken = (await login(ctx.base, 'lead01', 'lead-pass-123')).json.token;
    const memberToken = (await login(ctx.base, 'member01', 'member-pass-123')).json.token;
    const member2Token = (await login(ctx.base, 'member02', 'member-pass-123')).json.token;
    const viewerToken = (await login(ctx.base, 'viewer01', 'viewer-pass-123')).json.token;

    // ---- lead ----
    let r = await httpJson(ctx.base, 'PUT', '/api/records/vehicles/veh-lead', { token: leadToken, body: { name: '组负责人建的车' } });
    assert.equal(r.status, 200);
    r = await httpJson(ctx.base, 'DELETE', '/api/records/vehicles/veh-lead', { token: leadToken });
    assert.equal(r.status, 200);
    r = await httpJson(ctx.base, 'PUT', '/api/records/tasks/tsk-lead', { token: leadToken, body: { title: '组任务', category: '机械' } });
    assert.equal(r.status, 200);
    r = await httpJson(ctx.base, 'DELETE', '/api/records/tasks/tsk-lead', { token: leadToken });
    assert.equal(r.status, 200);
    // settings 记录写入仅 admin
    r = await httpJson(ctx.base, 'PUT', '/api/records/settings/team', { token: leadToken, body: { teamName: '组负责人改队名' } });
    assert.equal(r.status, 403);
    assert.equal(r.json.error, '没有权限执行此操作');
    // lead 不可管理本地设置/备份/同步/打印机/用户/模板
    const leadForbidden = [
      ['PUT', '/api/local-settings', { theme: 'dark' }],
      ['POST', '/api/backup', {}],
      ['POST', '/api/local/detect', {}],
      ['POST', '/api/printers/refresh', {}],
      ['POST', '/api/printers/import-csv', { csv: '' }],
      ['POST', '/api/sync/now', {}],
      ['POST', '/api/sync/backup', {}],
      ['POST', '/api/auth/users', { username: 'x-user', password: 'secret123' }],
      ['PUT', `/api/auth/users/${member.id}`, { role: 'admin' }],
      ['DELETE', `/api/auth/users/${viewer.id}`, undefined],
      ['PUT', '/api/auth/role-presets', { byRole: { lead: {} } }],
    ];
    for (const [method, p, body] of leadForbidden) {
      const rr = await httpJson(ctx.base, method, p, { token: leadToken, body });
      assert.equal(rr.status, 403, `${method} ${p}`);
      assert.equal(rr.json.error, '没有权限执行此操作');
    }
    // lead 可读、可启动快捷应用
    assert.equal((await httpJson(ctx.base, 'GET', '/api/bootstrap', { token: leadToken })).status, 200);
    assert.equal((await httpJson(ctx.base, 'GET', '/api/export', { token: leadToken })).status, 200);
    assert.equal((await httpJson(ctx.base, 'GET', '/api/sync/status', { token: leadToken })).status, 200);
    r = await httpJson(ctx.base, 'POST', '/api/launch', { token: leadToken, body: { target: 'forum' } });
    assert.equal(r.status, 200);
    assert.equal(r.json.ok, true);

    // ---- member ----
    assert.equal((await httpJson(ctx.base, 'GET', '/api/bootstrap', { token: memberToken })).status, 200);
    const ls = await httpJson(ctx.base, 'GET', '/api/local-settings', { token: memberToken });
    assert.equal(ls.status, 200);
    assert.equal(ls.json.settings.syncToken, '');

    // 新任务：assigneeIds 含自己 → 200
    r = await httpJson(ctx.base, 'PUT', '/api/records/tasks/tsk-mem-a', {
      token: memberToken,
      body: { title: '我的任务', category: '算法', ownerId: 'mem-other', assigneeIds: ['mem-chen'] },
    });
    assert.equal(r.status, 200);
    // 新任务：category 等于组别 → 200
    r = await httpJson(ctx.base, 'PUT', '/api/records/tasks/tsk-mem-b', {
      token: memberToken,
      body: { title: '机械任务', category: '机械', assigneeIds: [] },
    });
    assert.equal(r.status, 200);
    // 新任务：ownerId 等于 memberId → 200
    r = await httpJson(ctx.base, 'PUT', '/api/records/tasks/tsk-mem-c', {
      token: memberToken,
      body: { title: '我负责', category: '运营', ownerId: 'mem-chen' },
    });
    assert.equal(r.status, 200);
    // 新任务：与自己无关 → 403
    r = await httpJson(ctx.base, 'PUT', '/api/records/tasks/tsk-mem-x', {
      token: memberToken,
      body: { title: '无关任务', category: '算法', ownerId: 'mem-other', assigneeIds: ['mem-other'] },
    });
    assert.equal(r.status, 403);
    assert.equal(r.json.error, '没有权限执行此操作');

    // 修改别人创建且与自己无关的任务 → 403
    await httpJson(ctx.base, 'PUT', '/api/records/tasks/tsk-other', {
      token: admin.token,
      body: { title: '别人的任务', category: '算法', ownerId: 'mem-other', assigneeIds: ['mem-other'] },
    });
    r = await httpJson(ctx.base, 'PUT', '/api/records/tasks/tsk-other', {
      token: memberToken,
      body: { title: '想改别人的', category: '算法', ownerId: 'mem-other', assigneeIds: ['mem-other'] },
    });
    assert.equal(r.status, 403);

    // 修改已分配给自己的任务（现有记录 assigneeIds 含自己，即使新数据移除）→ 200
    await httpJson(ctx.base, 'PUT', '/api/records/tasks/tsk-assigned', {
      token: admin.token,
      body: { title: '分配任务', category: '算法', ownerId: 'mem-other', assigneeIds: ['mem-chen'] },
    });
    r = await httpJson(ctx.base, 'PUT', '/api/records/tasks/tsk-assigned', {
      token: memberToken,
      body: { title: '完成更新', category: '算法', ownerId: 'mem-other', assigneeIds: [] },
    });
    assert.equal(r.status, 200);

    // 修改现有 category 等于组别的任务 → 200
    await httpJson(ctx.base, 'PUT', '/api/records/tasks/tsk-mech', {
      token: admin.token,
      body: { title: '机械公共任务', category: '机械', ownerId: 'mem-other', assigneeIds: ['mem-other'] },
    });
    r = await httpJson(ctx.base, 'PUT', '/api/records/tasks/tsk-mech', {
      token: memberToken,
      body: { title: '机械公共任务-更新', category: '机械', ownerId: 'mem-other', assigneeIds: ['mem-other'] },
    });
    assert.equal(r.status, 200);
    // 电控组 member2 不能改机械组任务 → 403
    r = await httpJson(ctx.base, 'PUT', '/api/records/tasks/tsk-mech', {
      token: member2Token,
      body: { title: '跨组修改', category: '机械', ownerId: 'mem-other', assigneeIds: ['mem-other'] },
    });
    assert.equal(r.status, 403);

    // member 不能删除任何记录
    for (const [c, id] of [['tasks', 'tsk-mem-a'], ['vehicles', 'veh-hero'], ['tasks', 'tsk-other']]) {
      const rr = await httpJson(ctx.base, 'DELETE', `/api/records/${c}/${id}`, { token: memberToken });
      assert.equal(rr.status, 403, `DELETE ${c}/${id}`);
    }
    // member 不能改其它集合
    for (const [c, id] of [['vehicles', 'veh-hero'], ['members', 'mem-chen'], ['settings', 'team'], ['budgets', 'bud-mech']]) {
      const rr = await httpJson(ctx.base, 'PUT', `/api/records/${c}/${id}`, { token: memberToken, body: { name: 'x' } });
      assert.equal(rr.status, 403, `PUT ${c}/${id}`);
    }
    // member 不能管理设置/用户/模板，但可改自己的 prefs 与密码
    assert.equal((await httpJson(ctx.base, 'PUT', '/api/local-settings', { token: memberToken, body: { theme: 'dark' } })).status, 403);
    assert.equal((await httpJson(ctx.base, 'GET', '/api/auth/users', { token: memberToken })).status, 403);
    assert.equal((await httpJson(ctx.base, 'PUT', '/api/auth/role-presets', { token: memberToken, body: { byRole: { member: {} } } })).status, 403);
    assert.equal((await httpJson(ctx.base, 'PUT', '/api/me/prefs', { token: memberToken, body: { appearance: { accent: 'violet' } } })).status, 200);
    assert.equal(
      (await httpJson(ctx.base, 'POST', '/api/auth/password', { token: memberToken, body: { currentPassword: 'member-pass-123', newPassword: 'member-pass-456' } })).status,
      200,
    );

    // ---- viewer ----
    assert.equal((await httpJson(ctx.base, 'GET', '/api/bootstrap', { token: viewerToken })).status, 200);
    const viewerForbidden = [
      ['PUT', '/api/records/tasks/tsk-viewer', { title: '只读不能写', category: '机械' }],
      ['PUT', '/api/records/vehicles/veh-hero', { name: '只读不能写' }],
      ['DELETE', '/api/records/tasks/tsk-other', undefined],
      ['PUT', '/api/local-settings', { theme: 'dark' }],
      ['POST', '/api/backup', {}],
      ['POST', '/api/launch', { target: 'forum' }],
      ['POST', '/api/auth/users', { username: 'viewer-made', password: 'secret123' }],
    ];
    for (const [method, p, body] of viewerForbidden) {
      const rr = await httpJson(ctx.base, method, p, { token: viewerToken, body });
      assert.equal(rr.status, 403, `${method} ${p}`);
    }
    assert.equal((await httpJson(ctx.base, 'PUT', '/api/me/prefs', { token: viewerToken, body: { homeRoute: 'dashboard' } })).status, 200);

    // ---- admin ----
    r = await httpJson(ctx.base, 'PUT', '/api/records/settings/team', { token: admin.token, body: { teamName: '管理员改队名' } });
    assert.equal(r.status, 200);
    r = await httpJson(ctx.base, 'PUT', '/api/local-settings', { token: admin.token, body: { theme: 'dark' } });
    assert.equal(r.status, 200);
    assert.equal(r.json.settings.theme, 'dark');
    assert.equal((await httpJson(ctx.base, 'POST', '/api/backup', { token: admin.token, body: {} })).status, 200);
    assert.equal((await httpJson(ctx.base, 'POST', '/api/local/detect', { token: admin.token, body: {} })).status, 200);
    assert.equal((await httpJson(ctx.base, 'POST', '/api/printers/refresh', { token: admin.token, body: {} })).status, 200);
    assert.equal((await httpJson(ctx.base, 'POST', '/api/sync/now', { token: admin.token, body: {} })).status, 200);
  } finally {
    await ctx.app.close();
    cleanDir(ctx.dir);
  }
});

test('个人配置与角色模板：优先级、深合并、未知键忽略、dashboardLayout 校验、4MB 上限', async () => {
  const ctx = await startAuthLocal();
  try {
    const admin = await setupAdmin(ctx.base);
    const lead = await createUser(ctx.base, admin.token, { username: 'lead01', password: 'lead-pass-123', role: 'lead', group: '机械', memberId: 'mem-chen' });
    const member = await createUser(ctx.base, admin.token, { username: 'member01', password: 'member-pass-123', role: 'member', group: '机械' });
    const leadToken = (await login(ctx.base, 'lead01', 'lead-pass-123')).json.token;
    const memberToken = (await login(ctx.base, 'member01', 'member-pass-123')).json.token;

    // 默认 prefs
    let r = await httpJson(ctx.base, 'GET', '/api/me/prefs', { token: leadToken });
    assert.equal(r.status, 200);
    assert.equal(r.json.ok, true);
    assert.deepEqual(r.json.own, {});
    assert.equal(r.json.prefs.dashboardLayout, null);
    assert.equal((await httpJson(ctx.base, 'GET', '/api/me/prefs')).status, 401);

    // admin 设置角色模板与组模板
    r = await httpJson(ctx.base, 'PUT', '/api/auth/role-presets', {
      token: admin.token,
      body: {
        byRole: { lead: { appearance: { density: 'compact' } }, member: { homeRoute: 'tasks' } },
        byGroup: { 机械: { nav: { order: ['progress'] } }, 电控: { nav: { order: ['vehicles'] } } },
      },
    });
    assert.equal(r.status, 200);
    assert.equal(r.json.presets.byRole.lead.appearance.density, 'compact');
    assert.deepEqual(r.json.presets.byRole.admin, {});
    assert.deepEqual(r.json.presets.byRole.viewer, {});
    assert.deepEqual(r.json.presets.byGroup['机械'].nav.order, ['progress']);
    assert.deepEqual(r.json.presets.byGroup['运营'], {});

    // lead（机械组）：角色模板 + 组模板
    r = await httpJson(ctx.base, 'GET', '/api/me/prefs', { token: leadToken });
    assert.equal(r.json.prefs.appearance.density, 'compact');
    assert.deepEqual(r.json.prefs.nav.order, ['progress']);
    assert.deepEqual(r.json.own, {});

    // member（机械组）：只应用角色模板，不应用 lead 模板与组模板
    r = await httpJson(ctx.base, 'GET', '/api/me/prefs', { token: memberToken });
    assert.equal(r.json.prefs.appearance.density, undefined);
    assert.equal(r.json.prefs.nav.order, undefined);
    assert.equal(r.json.prefs.homeRoute, 'tasks');

    // lead 保存个人配置：深合并 + 个人覆盖模板 + 未知键忽略
    const layout = { version: 1, activePresetId: 'p1', presets: [{ id: 'p1', name: '默认', widgets: [] }] };
    r = await httpJson(ctx.base, 'PUT', '/api/me/prefs', {
      token: leadToken,
      body: {
        appearance: { accent: 'violet' },
        dashboardLayout: layout,
        nav: { order: ['dashboard'], hidden: ['sponsors'] },
        unknownKey: 'ignored',
      },
    });
    assert.equal(r.status, 200);
    assert.equal(r.json.prefs.appearance.density, 'compact');
    assert.equal(r.json.prefs.appearance.accent, 'violet');
    assert.deepEqual(r.json.prefs.nav.order, ['dashboard']);
    assert.deepEqual(r.json.prefs.nav.hidden, ['sponsors']);
    assert.deepEqual(r.json.prefs.dashboardLayout, layout);
    assert.equal('unknownKey' in r.json.own, false);
    assert.equal('unknownKey' in r.json.prefs, false);
    assert.equal(r.json.own.appearance.accent, 'violet');

    // GET 持久化一致
    r = await httpJson(ctx.base, 'GET', '/api/me/prefs', { token: leadToken });
    assert.equal(r.json.prefs.appearance.accent, 'violet');
    assert.equal(r.json.prefs.appearance.density, 'compact');
    assert.deepEqual(r.json.own.nav.order, ['dashboard']);
    assert.deepEqual(r.json.own.dashboardLayout, layout);

    // dashboardLayout 校验：必须为 null 或含 version:1 的对象
    assert.equal((await httpJson(ctx.base, 'PUT', '/api/me/prefs', { token: leadToken, body: { dashboardLayout: { version: 2 } } })).status, 400);
    assert.equal((await httpJson(ctx.base, 'PUT', '/api/me/prefs', { token: leadToken, body: { dashboardLayout: 'bad' } })).status, 400);
    r = await httpJson(ctx.base, 'PUT', '/api/me/prefs', { token: leadToken, body: { dashboardLayout: null } });
    assert.equal(r.status, 200);
    assert.equal(r.json.prefs.dashboardLayout, null);
    assert.equal((await httpJson(ctx.base, 'PUT', '/api/me/prefs', { token: leadToken, body: [] })).status, 400);

    // 非 admin 不可改模板（403），可读
    assert.equal(
      (await httpJson(ctx.base, 'PUT', '/api/auth/role-presets', { token: leadToken, body: { byRole: { lead: { homeRoute: 'x' } } } })).status,
      403,
    );
    assert.equal(
      (await httpJson(ctx.base, 'PUT', '/api/auth/role-presets', { token: memberToken, body: { byRole: { member: {} } } })).status,
      403,
    );
    r = await httpJson(ctx.base, 'GET', '/api/auth/role-presets', { token: leadToken });
    assert.equal(r.status, 200);
    assert.equal(r.json.presets.byRole.lead.appearance.density, 'compact');
    assert.equal((await httpJson(ctx.base, 'GET', '/api/auth/role-presets')).status, 401);

    // admin 再次 PUT 深合并（保留已有字段）
    r = await httpJson(ctx.base, 'PUT', '/api/auth/role-presets', { token: admin.token, body: { byRole: { lead: { nav: { order: ['all'] } } } } });
    assert.equal(r.status, 200);
    assert.equal(r.json.presets.byRole.lead.appearance.density, 'compact');
    assert.deepEqual(r.json.presets.byRole.lead.nav.order, ['all']);
    assert.deepEqual(r.json.presets.byGroup['机械'].nav.order, ['progress']);
    // 个人 nav.order 覆盖更新后的模板
    r = await httpJson(ctx.base, 'GET', '/api/me/prefs', { token: leadToken });
    assert.deepEqual(r.json.prefs.nav.order, ['dashboard']);

    // 4MB 上限：合并后超过 4MB → 400（service 直调 + HTTP）
    assert.throws(
      () => ctx.app.auth.updatePrefs(lead.id, { appearance: { background: 'x'.repeat(4 * 1024 * 1024 + 100) } }),
      (err) => err instanceof AppError && err.status === 400,
    );
    const huge = { appearance: { background: 'y'.repeat(4 * 1024 * 1024 + 100) } };
    r = await httpJson(ctx.base, 'PUT', '/api/me/prefs', { token: memberToken, body: huge });
    assert.equal(r.status, 400);
    assert.match(r.json.error, /4 MB/);
  } finally {
    await ctx.app.close();
    cleanDir(ctx.dir);
  }
});

test('server 模式：认证接口可用、机器接口仍用令牌、AI 令牌回退、未登录 401', async () => {
  const ctx = await startAuthServer();
  try {
    // 认证未启用
    let r = await httpJson(ctx.base, 'GET', '/api/auth/status');
    assert.equal(r.status, 200);
    assert.equal(r.json.authEnabled, false);
    assert.equal(r.json.needsSetup, true);

    // 用户会话接口未登录 → 401（不是机器令牌错误）
    r = await httpJson(ctx.base, 'GET', '/api/auth/users');
    assert.equal(r.status, 401);
    assert.equal(r.json.error, '未登录或会话已过期');
    assert.equal((await httpJson(ctx.base, 'GET', '/api/me/prefs')).status, 401);
    // 机器令牌不能当用户会话
    assert.equal((await httpJson(ctx.base, 'GET', '/api/auth/users', { token: 'srv-secret-token' })).status, 401);

    // 机器接口仍需 RM_SYNC_TOKEN
    assert.equal((await httpJson(ctx.base, 'POST', '/api/sync/push', { body: { records: [] } })).status, 401);
    r = await httpJson(ctx.base, 'POST', '/api/sync/push', { token: 'srv-secret-token', body: { records: [] } });
    assert.equal(r.status, 200);
    assert.equal(r.json.ok, true);

    // AI 接口使用 RM_AI_TOKEN
    assert.equal((await httpJson(ctx.base, 'GET', '/api/ai/manifest')).status, 401);
    assert.equal((await httpJson(ctx.base, 'GET', '/api/ai/manifest', { token: 'srv-secret-token' })).status, 401);
    r = await httpJson(ctx.base, 'GET', '/api/ai/manifest', { token: 'ai-secret-token' });
    assert.equal(r.status, 200);
    assert.equal(r.json.auth.tokenSource, 'RM_AI_TOKEN');

    // setup admin 后用户接口需 admin 会话
    const admin = await setupAdmin(ctx.base);
    r = await httpJson(ctx.base, 'GET', '/api/auth/users', { token: admin.token });
    assert.equal(r.status, 200);
    assert.equal(r.json.users.length, 1);
    assert.equal(r.json.users[0].username, 'admin');
    assert.equal((await httpJson(ctx.base, 'GET', '/api/auth/users', { token: 'srv-secret-token' })).status, 401);

    // 认证启用后机器接口仍用机器令牌、无需用户会话
    r = await httpJson(ctx.base, 'POST', '/api/sync/push', {
      token: 'srv-secret-token',
      body: { records: [{ collection: 'vehicles', id: 'veh-srv', data: { name: '服务端车' }, updatedAt: '2026-12-20T06:00:00.000Z', deleted: false }] },
    });
    assert.equal(r.status, 200);
    assert.equal(r.json.results[0].accepted, true);
    assert.equal((await httpJson(ctx.base, 'GET', '/api/sync/pull?since=0', { token: 'srv-secret-token' })).status, 200);
    assert.equal((await httpJson(ctx.base, 'GET', '/api/backups', { token: 'srv-secret-token' })).status, 200);
    assert.equal((await httpJson(ctx.base, 'GET', '/')).status, 200);
    // 用户会话 token 不能访问机器接口
    const userToken = (await login(ctx.base, 'admin', 'admin-pass-123')).json.token;
    assert.equal((await httpJson(ctx.base, 'GET', '/api/backups', { token: userToken })).status, 401);

    // 用户会话接口：me / prefs / role-presets
    assert.equal((await httpJson(ctx.base, 'GET', '/api/auth/me', { token: userToken })).status, 200);
    assert.equal((await httpJson(ctx.base, 'GET', '/api/me/prefs', { token: userToken })).status, 200);
    assert.equal((await httpJson(ctx.base, 'PUT', '/api/me/prefs', { token: userToken, body: { homeRoute: 'dashboard' } })).status, 200);
    assert.equal((await httpJson(ctx.base, 'GET', '/api/auth/role-presets', { token: userToken })).status, 200);

    // 二次 setup 409；health 不泄露用户信息
    r = await httpJson(ctx.base, 'POST', '/api/auth/setup', { body: { username: 'other', password: 'secret123' } });
    assert.equal(r.status, 409);
    const health = await httpJson(ctx.base, 'GET', '/api/health');
    assert.equal(JSON.stringify(health.json).includes('admin'), false);
  } finally {
    await ctx.app.close();
    cleanDir(ctx.dir);
  }

  // 未配置 RM_AI_TOKEN / RM_BOT_TOKEN 时回退到 RM_SYNC_TOKEN
  const ctx2 = await startAuthServer({ RM_AI_TOKEN: '', RM_BOT_TOKEN: '' });
  try {
    assert.equal((await httpJson(ctx2.base, 'GET', '/api/ai/manifest')).status, 401);
    const r = await httpJson(ctx2.base, 'GET', '/api/ai/manifest', { token: 'srv-secret-token' });
    assert.equal(r.status, 200);
    assert.equal(r.json.auth.tokenSource, 'RM_SYNC_TOKEN');
  } finally {
    await ctx2.app.close();
    cleanDir(ctx2.dir);
  }
});

test('敏感信息：API 与日志不含明文密码/哈希/盐/会话令牌', async () => {
  const logger = memoryLogger();
  const ctx = await startAuthLocal({ logger });
  try {
    const adminPassword = 'SuperSecret!Admin#2026';
    const admin = await setupAdmin(ctx.base, { username: 'admin', password: adminPassword });
    const userPassword = 'AnotherSecret!User#2026';
    const created = await createUser(ctx.base, admin.token, { username: 'member01', password: userPassword, role: 'member', group: '机械', memberId: 'mem-chen' });
    const loginRes = await login(ctx.base, 'member01', userPassword);
    assert.equal(loginRes.status, 200);
    const sessionToken = loginRes.json.token;

    // 响应脱敏
    for (const payload of [admin.res.json, loginRes.json]) {
      const text = JSON.stringify(payload);
      assert.equal(text.includes('passwordHash'), false);
      assert.equal(text.includes('passwordSalt'), false);
    }
    const users = await httpJson(ctx.base, 'GET', '/api/auth/users', { token: admin.token });
    const usersText = JSON.stringify(users.json);
    for (const secret of [adminPassword, userPassword, created.passwordHash, created.passwordSalt, admin.token, sessionToken]) {
      assert.equal(usersText.includes(secret), false);
    }

    // 数据库中只有 hash + salt，不存明文
    const raw = ctx.app.store.authGetUserById(created.id);
    assert.match(raw.passwordHash, /^[0-9a-f]{128}$/);
    assert.match(raw.passwordSalt, /^[0-9a-f]{32}$/);
    assert.notEqual(raw.passwordHash, userPassword);

    // 日志不含密码、hash、salt、会话令牌、cookie
    const logText = logger.lines.join('\n');
    for (const secret of [adminPassword, userPassword, raw.passwordHash, raw.passwordSalt, admin.token, sessionToken]) {
      assert.equal(logText.includes(secret), false, '日志泄露敏感信息');
    }
    assert.equal(/rm_session=[0-9a-f]{32,}/i.test(logText), false);
    assert.equal(logText.includes('passwordHash'), false);
  } finally {
    await ctx.app.close();
    cleanDir(ctx.dir);
  }
});

test('会话 30 天过期清理与登录连续失败锁定', async () => {
  let nowMs = Date.parse('2026-06-01T00:00:00.000Z');
  const ctx = await startAuthLocal({ now: () => new Date(nowMs) });
  try {
    const admin = await setupAdmin(ctx.base);
    assert.equal((await httpJson(ctx.base, 'GET', '/api/auth/me', { token: admin.token })).status, 200);
    // 29 天后仍有效
    nowMs += 29 * 24 * 60 * 60 * 1000;
    assert.equal((await httpJson(ctx.base, 'GET', '/api/auth/me', { token: admin.token })).status, 200);
    // 再 31 天（共 60 天）后过期 → 401 且会话被清理
    nowMs += 31 * 24 * 60 * 60 * 1000;
    assert.equal((await httpJson(ctx.base, 'GET', '/api/auth/me', { token: admin.token })).status, 401);
    assert.equal(ctx.app.store.authGetSession(admin.token), null);

    // 重新登录
    const relogin = await login(ctx.base, 'admin', 'admin-pass-123');
    assert.equal(relogin.status, 200);
    const freshToken = relogin.json.token;

    // 连续 5 次失败后锁定 30 秒（期间正确密码也拒绝）
    const goodPassword = 'lock-test-pass-123';
    await createUser(ctx.base, freshToken, { username: 'lockuser', password: goodPassword, role: 'viewer' });
    for (let i = 0; i < 5; i += 1) {
      const r = await httpJson(ctx.base, 'POST', '/api/auth/login', { body: { username: 'lockuser', password: 'wrong-password' } });
      assert.equal(r.status, 401);
    }
    let r = await httpJson(ctx.base, 'POST', '/api/auth/login', { body: { username: 'lockuser', password: goodPassword } });
    assert.equal(r.status, 401);
    assert.equal(r.json.error, '用户名或密码错误');
    // 30 秒后可正常登录
    nowMs += 31 * 1000;
    r = await httpJson(ctx.base, 'POST', '/api/auth/login', { body: { username: 'lockuser', password: goodPassword } });
    assert.equal(r.status, 200);
  } finally {
    await ctx.app.close();
    cleanDir(ctx.dir);
  }
});

test('auth 模块导出与权限辅助纯函数', () => {
  assert.deepEqual([...ROLES], ['admin', 'lead', 'member', 'viewer']);
  assert.deepEqual([...GROUPS], ['机械', '电控', '算法', '硬件', '运营']);
  assert.deepEqual({ ...ROLE_LABELS }, { admin: '管理员', lead: '组负责人', member: '队员', viewer: '只读' });

  const sanitized = sanitizeUser({
    id: 'usr-1',
    username: 'u1',
    displayName: '用户',
    role: 'admin',
    group: '机械',
    memberId: 'mem-chen',
    active: true,
    prefs: { appearance: { accent: 'violet' } },
    passwordHash: 'secret-hash',
    passwordSalt: 'secret-salt',
    createdAt: 'c',
    updatedAt: 'u',
    lastLoginAt: null,
  });
  assert.equal('passwordHash' in sanitized, false);
  assert.equal('passwordSalt' in sanitized, false);
  assert.equal(JSON.stringify(sanitized).includes('secret-hash'), false);
  assert.deepEqual(publicAuthUser(sanitized), sanitized);
  assert.equal(sanitizeUser(null), null);

  assert.deepEqual(
    deepMerge({ a: { b: 1, c: 2 }, arr: [1, 2] }, { a: { c: 3, d: 4 }, arr: [9] }),
    { a: { b: 1, c: 3, d: 4 }, arr: [9] },
  );
  const polluted = deepMerge({}, JSON.parse('{"__proto__":{"polluted":true},"a":1}'));
  assert.equal({}.polluted, undefined);
  assert.equal(Object.getPrototypeOf(polluted), Object.prototype);
  assert.equal(polluted.a, 1);

  const member = { role: 'member', active: true, memberId: 'mem-chen', group: '机械' };
  assert.equal(canWriteRecord(member, { collection: 'tasks', data: { assigneeIds: ['mem-chen'] } }), true);
  assert.equal(canWriteRecord(member, { collection: 'tasks', data: { category: '机械' } }), true);
  assert.equal(canWriteRecord(member, { collection: 'tasks', data: { ownerId: 'mem-chen' } }), true);
  assert.equal(canWriteRecord(member, { collection: 'tasks', data: { category: '算法', ownerId: 'x', assigneeIds: [] } }), false);
  assert.equal(canWriteRecord(member, { collection: 'vehicles', data: {} }), false);
  assert.equal(
    canWriteRecord(member, { collection: 'tasks', data: { category: '算法' }, existing: { assigneeIds: ['mem-chen'] } }),
    true,
  );
  assert.equal(canDeleteRecord(member, { collection: 'tasks' }), false);
  assert.equal(canWriteRecord({ role: 'lead', active: true }, { collection: 'vehicles', data: {} }), true);
  assert.equal(canWriteRecord({ role: 'lead', active: true }, { collection: 'settings', data: {} }), false);
  assert.equal(canDeleteRecord({ role: 'lead', active: true }, { collection: 'settings' }), false);
  assert.equal(canWriteRecord({ role: 'viewer', active: true }, { collection: 'tasks', data: {} }), false);
  assert.equal(canWriteRecord({ role: 'admin', active: false }, { collection: 'vehicles', data: {} }), false);
  assert.equal(canWriteRecord({ role: 'admin', active: true }, { collection: 'settings', data: {} }), true);
});
