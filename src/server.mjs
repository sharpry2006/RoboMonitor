/**
 * src/server.mjs — HTTP 服务入口：local（完整本机应用）与 server（同步服务器）。
 *
 * local：静态前端 + bootstrap + records CRUD + local-settings + 快捷启动 + 打印机服务 + 同步客户端 + 备份。
 * server：只提供 JSON 接口（同步 push/pull、打印机上报、备份、机器人），绝不托管 web/。
 *
 * 可测试：导出 createMonitorServer(options) / startMonitorServer(options)；
 * 直接运行 `node src/server.mjs` 时进入 main()。
 */
import http from 'node:http';
import { createReadStream, existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  HELP_TEXT,
  LocalSettingsService,
  loadConfig,
  parseCliArgs,
  resolveBambuDataDir,
} from './config.mjs';
import { Store, validateRecordId } from './db.mjs';
import {
  AppError,
  COLLECTIONS,
  canonicalJSON,
  compactStamp,
  createLogger,
  isCollection,
  isPlainObject,
  nowIso,
  safeTokenEqual,
  VERSION,
} from './util.mjs';
import {
  BackupScheduler,
  SyncClient,
  hasConfiguredSyncTargets,
  ingestPrinters,
  requestRemoteBackup,
  serverPull,
  serverPush,
} from './sync.mjs';
import { buildReply, handleOneBotEvent } from './bot.mjs';
import {
  AI_API_VERSION,
  aiQuerySlice,
  buildAiManifest,
  buildAiReport,
  buildAiSnapshot,
  buildDisplayPayload,
  VEHICLE_SERVICE_STATUSES,
} from './domain.mjs';
import { detectApps, launchTarget } from './launcher.mjs';
import { PrinterService } from './printers.mjs';
import {
  AuthService,
  GROUPS,
  ROLES,
  ROLE_LABELS,
  buildClearSessionCookie,
  buildSessionCookie,
  canDeleteRecord,
  canWriteRecord,
  isAdmin,
  publicAuthUser,
  sanitizeLocalSettings,
} from './auth.mjs';

const MAX_BODY_BYTES = 4 * 1024 * 1024;
const MAX_PREFS_BODY_BYTES = 8 * 1024 * 1024;
const API_PREFIX = '/api';
const LAUNCH_TARGETS = new Set(['solidworks', 'bambustudio', 'forum']);
const LOCAL_HOSTNAMES = new Set(['127.0.0.1', 'localhost', '[::1]']);
const STATE_CHANGING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

const MIME_TYPES = Object.freeze({
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.txt': 'text/plain; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.wasm': 'application/wasm',
});
const TEXT_EXTENSIONS = new Set(['.html', '.css', '.js', '.mjs', '.json', '.webmanifest', '.svg', '.txt', '.map', '.xml']);
const NO_CACHE_EXTENSIONS = new Set(['.html', '.css', '.js', '.mjs', '.webmanifest']);
const STATIC_TOP_DIRS = new Set(['css', 'js', 'assets']);

function isFile(filePath) {
  try {
    return Boolean(filePath) && existsSync(filePath) && statSync(filePath).isFile();
  } catch {
    return false;
  }
}

/** 对非 admin 用户脱敏本地设置：沿用 auth 脱敏，并清空 syncPeers[].token。 */
function redactLocalSettingsForUser(settings, user) {
  if (!(user && !isAdmin(user))) return settings;
  const sanitized = sanitizeLocalSettings(settings);
  if (!isPlainObject(sanitized) || !Array.isArray(sanitized.syncPeers)) return sanitized;
  return {
    ...sanitized,
    syncPeers: sanitized.syncPeers.map((peer) => (isPlainObject(peer) ? { ...peer, token: '' } : peer)),
  };
}

function normalizeLaunchStatus(raw) {
  const out = {};
  for (const target of ['solidworks', 'bambustudio']) {
    const item = raw && typeof raw === 'object' ? raw[target] : null;
    if (item && item.found && typeof item.path === 'string' && item.path) {
      out[target] = { found: true, path: item.path, source: typeof item.source === 'string' && item.source ? item.source : 'detected' };
    } else {
      out[target] = { found: false, path: '', source: 'missing' };
    }
  }
  return out;
}

/** 响应辅助：统一 JSON + 安全响应头。 */
function sendJson(res, status, payload, extraHeaders = {}) {
  if (res.writableEnded) return;
  let body;
  try {
    body = Buffer.from(JSON.stringify(payload === undefined ? { ok: true } : payload), 'utf8');
  } catch {
    status = 500;
    body = Buffer.from(JSON.stringify({ ok: false, error: '响应序列化失败' }), 'utf8');
  }
  const headers = {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...extraHeaders,
  };
  if (status === 413) headers.Connection = 'close';
  try {
    res.writeHead(status, headers);
    res.end(body);
  } catch {
    try {
      res.destroy();
    } catch {
      /* ignore */
    }
  }
}

function readBody(req, limit = MAX_BODY_BYTES) {
  return new Promise((resolve, reject) => {
    const tooLarge = () => new AppError(`请求体过大（上限 ${Math.max(1, Math.round(limit / (1024 * 1024)))} MB）`, 413);
    const declared = Number(req.headers['content-length']);
    if (Number.isFinite(declared) && declared > limit) {
      req.resume();
      reject(tooLarge());
      return;
    }
    const chunks = [];
    let total = 0;
    let done = false;
    const fail = (err) => {
      if (done) return;
      done = true;
      reject(err);
    };
    req.on('data', (chunk) => {
      if (done) return;
      total += chunk.length;
      if (total > limit) {
        fail(tooLarge());
        req.resume();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (done) return;
      done = true;
      resolve(Buffer.concat(chunks));
    });
    req.on('error', (err) => fail(new AppError(`读取请求体失败：${err?.message || '连接中断'}`, 400)));
    req.on('aborted', () => fail(new AppError('请求被中断', 400)));
  });
}

async function readJsonBody(req, { allowEmpty = true, limit = MAX_BODY_BYTES } = {}) {
  const buf = await readBody(req, limit);
  const text = buf.toString('utf8').trim();
  if (text === '') {
    if (allowEmpty) return {};
    throw new AppError('请求体不能为空', 400);
  }
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new AppError('请求体不是合法 JSON', 400);
  }
  return parsed;
}

function authorize(req, expectedToken) {
  if (!expectedToken) return true; // 未配置令牌：不鉴权（启动日志会警告）
  const header = req.headers.authorization;
  if (typeof header !== 'string') return false;
  const m = /^Bearer\s+(.+)$/i.exec(header.trim());
  if (!m) return false;
  return safeTokenEqual(expectedToken, m[1].trim());
}

/** 解析 Host/authority 为本机允许的主机名与端口；非法返回 null。 */
function parseLocalAuthority(authority) {
  if (typeof authority !== 'string') return null;
  const raw = authority.trim().toLowerCase();
  if (!raw || /[\s/\\@?#]/.test(raw)) return null;
  let hostname;
  let portText;
  if (raw.startsWith('[')) {
    const m = /^\[([0-9a-f:.]+)\](?::(\d{1,5}))?$/.exec(raw);
    if (!m) return null;
    hostname = `[${m[1]}]`;
    portText = m[2];
  } else {
    const firstColon = raw.indexOf(':');
    if (firstColon !== -1 && raw.indexOf(':', firstColon + 1) !== -1) return null;
    if (firstColon === -1) {
      hostname = raw;
    } else {
      hostname = raw.slice(0, firstColon);
      portText = raw.slice(firstColon + 1);
    }
  }
  if (!LOCAL_HOSTNAMES.has(hostname)) return null;
  let port = null;
  if (portText !== undefined) {
    if (!/^\d{1,5}$/.test(portText)) return null;
    port = Number(portText);
    if (port < 1 || port > 65535) return null;
  }
  return { hostname, port };
}

/** local 模式 Host 头校验：仅允许 127.0.0.1 / localhost / [::1]（可带对应端口）。 */
function isAllowedLocalHost(hostHeader, expectedPort) {
  if (typeof hostHeader !== 'string') return false;
  const parsed = parseLocalAuthority(hostHeader);
  if (!parsed) return false;
  if (parsed.port !== null && Number.isInteger(expectedPort) && expectedPort > 0 && parsed.port !== expectedPort) {
    return false;
  }
  return true;
}

/** local 模式 Origin 校验：状态变更请求若携带 Origin，必须是本机同源 origin。 */
function isAllowedLocalOrigin(originHeader, expectedPort) {
  if (typeof originHeader !== 'string') return false;
  const text = originHeader.trim();
  if (!text || text.toLowerCase() === 'null') return false;
  let url;
  try {
    url = new URL(text);
  } catch {
    return false;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
  if (url.username || url.password || url.search || url.hash) return false;
  if (text.toLowerCase() !== url.origin.toLowerCase()) return false;
  if (!LOCAL_HOSTNAMES.has(url.hostname.toLowerCase())) return false;
  const originPort = url.port ? Number(url.port) : url.protocol === 'https:' ? 443 : 80;
  if (Number.isInteger(expectedPort) && expectedPort > 0 && originPort !== expectedPort) return false;
  return true;
}

function matchPath(pattern, segments) {
  const patternSegs = pattern.split('/').filter(Boolean);
  if (patternSegs.length !== segments.length) return null;
  const params = {};
  for (let i = 0; i < patternSegs.length; i += 1) {
    const p = patternSegs[i];
    if (p.startsWith(':')) params[p.slice(1)] = segments[i];
    else if (p !== segments[i]) return null;
  }
  return params;
}

function parseRequestPath(rawUrl) {
  const rawPathname = String(rawUrl || '/').split('?')[0] || '/';
  const rawSegments = rawPathname.split('/').filter((seg) => seg !== '');
  const segments = [];
  for (const seg of rawSegments) {
    let decoded;
    try {
      decoded = decodeURIComponent(seg);
    } catch {
      throw new AppError('请求路径编码不合法', 400);
    }
    if (decoded.includes('\u0000')) throw new AppError('请求路径含有非法字符', 400);
    segments.push(decoded);
  }
  const pathname = `/${segments.join('/')}`;
  let url;
  try {
    url = new URL(rawUrl || '/', 'http://localhost');
  } catch {
    url = new URL('http://localhost/');
  }
  return { pathname, segments, url };
}

/**
 * 创建监控服务（不监听端口）。测试可传入临时 dataDir / webDir / env / fetchImpl / launcher。
 */
export function createMonitorServer(options = {}) {
  const env = options.env || process.env;
  const baseConfig = options.config || loadConfig({ argv: options.argv || [], env, cwd: options.cwd || process.cwd() });
  const config = { ...baseConfig, rawEnv: baseConfig.rawEnv || { ...env } };

  if (options.mode !== undefined) {
    const m = String(options.mode).toLowerCase();
    if (m !== 'local' && m !== 'server') throw new AppError('运行模式必须是 local 或 server', 400);
    config.mode = m;
  }
  if (options.port !== undefined) config.port = Number(options.port);
  if (options.host !== undefined) config.host = String(options.host);
  if (options.dataDir !== undefined) {
    config.dataDir = path.resolve(options.dataDir);
    if (options.dbPath === undefined) config.dbPath = path.join(config.dataDir, 'rmmonitor.sqlite');
    if (options.backupDir === undefined) config.backupDir = path.join(config.dataDir, 'backups');
  }
  if (options.dbPath !== undefined) config.dbPath = path.resolve(options.dbPath);
  if (options.backupDir !== undefined) config.backupDir = path.resolve(options.backupDir);
  if (options.backupIntervalMin !== undefined) config.backupIntervalMin = Number(options.backupIntervalMin);
  if (options.backupKeep !== undefined) config.backupKeep = Math.max(1, Number(options.backupKeep) || 1);
  if (options.syncToken !== undefined) config.syncToken = String(options.syncToken || '').trim();
  if (options.peerSyncToken !== undefined) config.peerSyncToken = String(options.peerSyncToken || '').trim();
  if (options.botToken !== undefined) config.botToken = String(options.botToken || '').trim();
  if (options.onebotApiUrl !== undefined) config.onebotApiUrl = String(options.onebotApiUrl || '').trim().replace(/\/+$/, '');
  if (options.onebotToken !== undefined) config.onebotToken = String(options.onebotToken || '').trim();
  if (options.onebotWebhookToken !== undefined) config.onebotWebhookToken = String(options.onebotWebhookToken || '').trim();
  if (options.webDir !== undefined) config.webDir = path.resolve(options.webDir);
  if (options.syncToken !== undefined || options.botToken !== undefined) {
    if (options.botToken === undefined) config.botToken = config.botToken || config.syncToken;
    if (options.onebotWebhookToken === undefined) config.onebotWebhookToken = config.botToken || config.syncToken;
  }
  const mode = config.mode;
  const peerSyncToken = String(
    config.peerSyncToken ?? config.rawEnv?.RM_PEER_SYNC_TOKEN ?? env?.RM_PEER_SYNC_TOKEN ?? '',
  ).trim();
  config.peerSyncToken = peerSyncToken;
  const logger = options.logger || createLogger({ level: config.logLevel });
  const now = typeof options.now === 'function' ? options.now : () => new Date();
  const runtimeEnv = env;
  const launcher = options.launcher || { detectApps, launchTarget };
  const platform = options.platform || process.platform;
  const scanRegistry = options.scanRegistry !== false;
  const fetchImpl = options.fetchImpl || null;
  const startedAt = Date.now();
  const webRoot = path.resolve(config.webDir || path.join(config.repoRoot || process.cwd(), 'web'));

  // ---- Store（数据库无法打开时直接抛错，由 main 记录并退出）----
  const store = new Store({
    dbPath: config.dbPath,
    backupDir: config.backupDir,
    mode,
    logger,
    now,
    backupKeep: config.backupKeep,
    seed: false,
  });

  // 首次启动 local 且数据库为空时写入完整示例数据（dirty=1，updatedAt=2026-01-01T00:00:00.000Z）。
  if (mode === 'local') {
    try {
      const inserted = store.seedIfEmpty();
      if (inserted > 0) logger.info(`首次启动：已写入示例数据 ${inserted} 条`);
    } catch (err) {
      logger.error(`写入示例数据失败：${err?.message || err}`);
    }
  }

  // 用户认证（users / sessions 存本地 SQLite；无用户时认证不启用，保持原有行为）。
  const authService = new AuthService({ store, now });

  const settingsService = mode === 'local' ? new LocalSettingsService({ store, env: config.rawEnv || runtimeEnv, repoRoot: config.repoRoot }) : null;
  const getSettings = () => (settingsService ? settingsService.get() : {});
  const backupScheduler = new BackupScheduler({
    store,
    intervalMin: config.backupIntervalMin,
    keep: config.backupKeep,
    logger,
    now,
  });
  const syncClient =
    mode === 'local'
      ? new SyncClient({ store, getSettings, logger, fetchImpl, now })
      : null;
  const printerOptions = options.printerOptions || {};
  const printerService =
    mode === 'local'
      ? new PrinterService({
          store,
          getSettings,
          logger,
          now,
          repoRoot: config.repoRoot,
          ...printerOptions,
        })
      : null;

  let launchStatus = normalizeLaunchStatus(null);
  let closed = false;
  let listening = false;
  let boundPort = null;

  function refreshLaunchStatus() {
    if (mode !== 'local') return launchStatus;
    try {
      const detected = launcher.detectApps({
        settings: getSettings(),
        env: runtimeEnv,
        platform,
        scanRegistry,
      });
      launchStatus = normalizeLaunchStatus(detected);
    } catch (err) {
      logger.warn(`自动探测应用失败：${err?.message || err}`);
      launchStatus = normalizeLaunchStatus(null);
    }
    return launchStatus;
  }

  if (mode === 'local' && options.skipDetect !== true) {
    refreshLaunchStatus();
  }

  // ---- 路由处理 ----
  async function handleHealth() {
    const settings = mode === 'local' ? getSettings() : null;
    const syncConfigured = mode === 'local' ? hasConfiguredSyncTargets(settings || {}) : Boolean(config.syncToken);
    return {
      body: {
        ok: true,
        service: 'robo-master-monitor',
        brand: 'RoboMonitor',
        mode,
        version: config.version || VERSION,
        time: nowIso(now()),
        uptimeSec: Math.max(0, Math.floor((Date.now() - startedAt) / 1000)),
        syncConfigured,
        backupLastAt: store.getBackupLastAt(),
      },
    };
  }

  async function handleServerRoot() {
    return {
      body: {
        ok: true,
        service: 'RoboMonitor Sync Server',
        brand: 'RoboMonitor',
        mode: 'server',
        version: config.version || VERSION,
        time: nowIso(now()),
        message: '同步服务运行中。本服务不托管前端页面，请在本机 local 模式访问界面。',
        endpoints: {
          health: 'GET /api/health',
          syncPush: 'POST /api/sync/push',
          syncPull: 'GET /api/sync/pull?since=0&limit=500',
          printersIngest: 'POST /api/printers/ingest',
          backups: 'GET /api/backups',
          backup: 'POST /api/backup',
          backupDownload: 'GET /api/backups/:file',
          botQuery: 'POST /api/bot/query',
          onebot: 'POST /api/bot/onebot',
          aiManifest: 'GET /api/ai/manifest',
          aiSnapshot: 'GET /api/ai/snapshot',
          aiReport: 'GET /api/ai/report',
          aiQuery: 'POST /api/ai/query',
          aiApply: 'POST /api/ai/apply',
          display: 'GET /api/display',
        },
        auth: { required: Boolean(config.syncToken) },
      },
    };
  }

  async function handleBootstrap({ user } = {}) {
    const rawSettings = getSettings();
    // 认证启用后：非 admin 用户看到的本地设置令牌类字段置空（保持键存在）；admin / 未启用认证保持原值。
    const settings = redactLocalSettingsForUser(rawSettings, user);
    const collections = store.getCollections();
    // 保证 12 个白名单集合都存在（store 已保证，这里再做一次防御）。
    for (const name of COLLECTIONS) {
      if (!Array.isArray(collections[name])) collections[name] = [];
    }
    return {
      body: {
        ok: true,
        mode: 'local',
        version: config.version || VERSION,
        now: nowIso(now()),
        collections,
        localSettings: settings,
        capabilities: { ui: true, launch: true, printers: true, sync: true, backup: true },
        status: {
          sync: syncClient.status(),
          launch: launchStatus,
          printers: printerService.status(),
          backups: { dir: config.backupDir, latest: store.latestBackups(10) },
          bot: { queryEnabled: true, onebot: Boolean(config.onebotApiUrl) },
        },
      },
    };
  }

  async function handlePutRecord({ params, body, user }) {
    const { collection, id } = params;
    if (!isCollection(collection)) throw new AppError(`未知集合：${collection}`, 400);
    validateRecordId(id);
    if (!isPlainObject(body)) throw new AppError('记录必须是 JSON 对象', 400);
    if (body.id !== undefined && body.id !== null && String(body.id) !== id) {
      throw new AppError('记录 id 与路径不一致', 400);
    }
    if (user) {
      const row = store.getRow(collection, id);
      const existing = row && !row.deleted && isPlainObject(row.data) ? row.data : null;
      if (!canWriteRecord(user, { collection, id, data: body, existing })) {
        throw new AppError('没有权限执行此操作', 403);
      }
    }
    const saved = store.putLocalRecord(collection, id, body, { dirty: true });
    return { body: { ok: true, record: saved.data, updatedAt: saved.updatedAt, rev: saved.rev, deleted: false } };
  }

  async function handleDeleteRecord({ params, user }) {
    const { collection, id } = params;
    if (!isCollection(collection)) throw new AppError(`未知集合：${collection}`, 400);
    validateRecordId(id);
    if (user && !canDeleteRecord(user, { collection, id })) {
      throw new AppError('没有权限执行此操作', 403);
    }
    store.deleteLocalRecord(collection, id, {});
    return { body: { ok: true } };
  }

  async function handleGetLocalSettings({ user } = {}) {
    const raw = getSettings();
    const settings = redactLocalSettingsForUser(raw, user);
    return { body: { ok: true, ...settings, settings, localSettings: settings } };
  }

  async function handlePutLocalSettings({ body }) {
    if (!isPlainObject(body)) throw new AppError('设置必须是 JSON 对象', 400);
    const before = getSettings();
    const settings = settingsService.update(body);
    const changed = (key) => canonicalJSON(before[key]) !== canonicalJSON(settings[key]);
    const bambuChanged = ['bambuDataDir', 'bambuAutoImport', 'bambuMqttEnabled'].some(changed);
    const syncChanged = ['syncServerUrl', 'syncToken', 'syncPeers', 'syncIntervalSec', 'autoSync'].some(changed);
    const launchChanged = ['solidworksPath', 'bambuStudioPath', 'forumUrl'].some(changed);
    if (bambuChanged) {
      try {
        printerService.reload();
      } catch (err) {
        logger.warn(`重载打印机服务失败：${err?.message || err}`);
      }
    }
    if (syncChanged) {
      try {
        syncClient.reloadSettings();
      } catch (err) {
        logger.warn(`重载同步配置失败：${err?.message || err}`);
      }
    }
    if (launchChanged) refreshLaunchStatus();
    return { body: { ok: true, ...settings, settings, localSettings: settings } };
  }

  async function handleLaunch({ body }) {
    const target = isPlainObject(body) ? body.target : undefined;
    if (typeof target !== 'string' || !LAUNCH_TARGETS.has(target)) {
      throw new AppError('target 必须是 solidworks、bambustudio 或 forum', 400);
    }
    try {
      const result = launcher.launchTarget({
        target,
        settings: getSettings(),
        platform,
        env: runtimeEnv,
        logger,
      });
      if (result && result.ok === false) throw new Error(result.error || result.message || '启动失败');
      return { body: { ok: true, message: result?.message || '已启动', target: result?.target || target } };
    } catch (err) {
      throw new AppError(err?.message || '启动失败', 400);
    }
  }

  async function handleLocalDetect() {
    const before = getSettings();
    let detected;
    try {
      detected = launcher.detectApps({ settings: before, env: runtimeEnv, platform, scanRegistry });
    } catch (err) {
      throw new AppError(`自动探测失败：${err?.message || err}`, 500);
    }
    const apps = normalizeLaunchStatus(detected);
    launchStatus = apps;
    const patch = {};
    if (apps.solidworks.found && apps.solidworks.path && (!before.solidworksPath || !isFile(before.solidworksPath))) {
      patch.solidworksPath = apps.solidworks.path;
    }
    if (apps.bambustudio.found && apps.bambustudio.path && (!before.bambuStudioPath || !isFile(before.bambuStudioPath))) {
      patch.bambuStudioPath = apps.bambustudio.path;
    }
    if (Object.keys(patch).length > 0) {
      try {
        settingsService.update(patch);
        refreshLaunchStatus();
      } catch (err) {
        logger.warn(`写入探测到的应用路径失败：${err?.message || err}`);
      }
    }
    return { body: { ok: true, apps: launchStatus } };
  }

  async function handlePrinterRefresh() {
    const result = printerService.refresh();
    return { body: { ok: true, status: result.status } };
  }

  async function handlePrinterImportCsv({ body }) {
    if (!isPlainObject(body)) throw new AppError('请求体必须是 JSON 对象', 400);
    if (typeof body.csv !== 'string') throw new AppError('csv 必须是字符串', 400);
    const source = typeof body.source === 'string' && body.source.trim() ? body.source.trim().slice(0, 60) : 'csv-upload';
    try {
      const stats = printerService.importCsvText(body.csv, { source, deleteMissing: false });
      return { body: { ok: true, imported: stats.imported, inserted: stats.inserted, updated: stats.updated } };
    } catch (err) {
      throw new AppError(err?.message || 'CSV 解析失败', 400);
    }
  }

  async function handleExport({ res }) {
    const data = store.exportData({ mode: 'local' });
    const filename = `rmmonitor-export-${compactStamp(now())}.json`;
    const body = Buffer.from(JSON.stringify(data, null, 2), 'utf8');
    res.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Disposition': `attachment; filename="${filename}"`,
      'Content-Length': body.length,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    });
    res.end(body);
    return undefined;
  }

  async function handleListBackups() {
    return { body: { ok: true, backups: store.listBackups() } };
  }

  async function handleCreateBackup() {
    try {
      const backup = backupScheduler.backupNow('manual');
      return { body: { ok: true, backup } };
    } catch (err) {
      throw new AppError(`创建备份失败：${err?.message || err}`, 500);
    }
  }

  async function handleDownloadBackup({ params, res }) {
    const target = store.resolveBackupFile(params.file);
    if (!target) throw new AppError('备份文件不存在或文件名不合法', 404);
    let st;
    try {
      st = statSync(target);
    } catch {
      throw new AppError('备份文件不存在', 404);
    }
    if (!st.isFile()) throw new AppError('备份文件不存在', 404);
    res.writeHead(200, {
      'Content-Type': 'application/octet-stream',
      'Content-Disposition': `attachment; filename="${path.basename(target)}"`,
      'Content-Length': st.size,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    });
    const stream = createReadStream(target);
    stream.on('error', () => {
      try {
        res.destroy();
      } catch {
        /* ignore */
      }
    });
    stream.pipe(res);
    return undefined;
  }

  /* ---------------- 数据生命周期（local 模式；认证启用后仅 admin） ---------------- */

  async function handleClearSeedData({ body }) {
    if (body !== undefined && !isPlainObject(body)) throw new AppError('请求体必须是 JSON 对象', 400);
    const payload = isPlainObject(body) ? body : {};
    const mode = payload.mode === undefined || payload.mode === null || payload.mode === '' ? 'seed' : payload.mode;
    if (mode !== 'seed' && mode !== 'all') throw new AppError('mode 必须是 seed 或 all', 400);
    if (mode === 'all' && payload.confirm !== 'CLEAR_ALL') {
      throw new AppError("清空全部数据必须提供 confirm: 'CLEAR_ALL'", 400);
    }
    return { body: store.clearSeedData({ mode, team: payload.team ?? null }) };
  }

  async function handleImport({ body }) {
    if (!isPlainObject(body)) throw new AppError('请求体必须是 JSON 对象', 400);
    let mode;
    const rawMode = body.mode;
    if (rawMode !== undefined && rawMode !== null && rawMode !== '') {
      if (rawMode === 'merge' || rawMode === 'replace') mode = rawMode;
      else if (rawMode !== 'local' && rawMode !== 'server') {
        // 导出 JSON 顶层的 mode: 'local'/'server' 属于元数据，不当作导入模式。
        throw new AppError('mode 必须是 merge 或 replace', 400);
      }
    }
    return { body: store.importSnapshot(body, mode === undefined ? {} : { mode }) };
  }

  async function handleRestoreBackup({ params, body }) {
    if (!isPlainObject(body) || body.confirm !== 'RESTORE') {
      throw new AppError("请求体必须包含 { \"confirm\": \"RESTORE\" }", 400);
    }
    return { body: store.restoreBackup(params.file) };
  }

  async function handleSyncStatus() {
    const status = syncClient.status();
    return {
      body: {
        ok: true,
        status,
        peers: status.peers,
        conflictCount: status.conflictCount,
        lastBackupAt: store.getBackupLastAt(),
        backups: store.latestBackups(10),
      },
    };
  }

  async function handleSyncConflicts({ query } = {}) {
    const get = (name) => (typeof query?.get === 'function' ? query.get(name) : query?.[name] ?? null);
    const includeRaw = String(get('includeResolved') ?? '').toLowerCase();
    const includeResolved = includeRaw === 'true' || includeRaw === '1';
    const rawLimit = Number(get('limit'));
    const limit = Number.isFinite(rawLimit) && rawLimit >= 1 ? Math.min(500, Math.floor(rawLimit)) : 100;
    const items = store.listSyncConflicts({ includeResolved, limit });
    return { body: { ok: true, items, unresolvedCount: store.countUnresolvedConflicts() } };
  }

  async function handleResolveSyncConflict({ params, body, user, authEnabled }) {
    if (!isPlainObject(body)) throw new AppError('请求体必须是 JSON 对象', 400);
    const choice = body.choice;
    if (choice !== 'keep' && choice !== 'apply_loser' && choice !== 'dismiss') {
      throw new AppError('choice 必须是 keep、apply_loser 或 dismiss', 400);
    }
    if (choice === 'apply_loser' && authEnabled && user && user.role !== 'admin') {
      const existing = store.getSyncConflict(params.id);
      if (existing && existing.collection === 'settings') {
        throw new AppError('没有权限执行此操作', 403);
      }
    }
    const resolved = store.resolveSyncConflict(params.id, { choice });
    const out = { ok: true, conflict: resolved.conflict };
    if (resolved.record) out.record = resolved.record;
    return { body: out };
  }

  async function handleSyncNow() {
    const result = await syncClient.runOnce('manual');
    return {
      body: {
        ok: true,
        result: result || { ok: false, skipped: true, error: '未配置同步服务器', pushed: 0, pulled: 0 },
      },
    };
  }

  async function handleSyncBackup() {
    const result = await requestRemoteBackup({
      settings: getSettings(),
      fetchImpl: fetchImpl || globalThis.fetch,
      now,
    });
    return { body: { ok: true, backup: result.backup, remote: result.remote } };
  }

  async function handleSyncPush({ body }) {
    return { body: serverPush(store, body) };
  }

  async function handleSyncPull({ url }) {
    return { body: serverPull(store, url.searchParams) };
  }

  async function handlePrintersIngest({ body }) {
    return { body: ingestPrinters(store, body, { logger, now }) };
  }

  async function handleBotQuery({ body }) {
    if (body !== undefined && !isPlainObject(body)) throw new AppError('请求体必须是 JSON 对象', 400);
    const rawText = isPlainObject(body) ? body.text : '';
    if (rawText !== undefined && rawText !== null && typeof rawText !== 'string') {
      throw new AppError('text 必须为字符串', 400);
    }
    const text = typeof rawText === 'string' ? rawText : '';
    const { intent, reply } = buildReply(text, store.snapshot(), { now: now() });
    return { body: { ok: true, intent, reply } };
  }

  async function handleOneBot({ body }) {
    const result = await handleOneBotEvent(body, {
      config: { onebotApiUrl: config.onebotApiUrl, onebotToken: config.onebotToken },
      store,
      logger,
      fetchImpl: fetchImpl || null,
      now,
    });
    return { body: result };
  }

  /* ---------------- AI 分析接口（多 Agent 协作） ---------------- */

  function aiAgentId(req) {
    const raw = req?.headers?.['x-agent-id'];
    return typeof raw === 'string' ? raw.trim().slice(0, 80) : '';
  }

  function aiCollectionSnapshot() {
    const collections = store.getCollections();
    for (const name of COLLECTIONS) {
      if (!Array.isArray(collections[name])) collections[name] = [];
    }
    return collections;
  }

  async function handleAiManifest({ req }) {
    const manifest = buildAiManifest({ mode, now: now() });
    manifest.auth.tokenConfigured = mode === 'server' ? Boolean(config.aiToken) : false;
    manifest.auth.tokenSource = mode === 'server'
      ? (config.rawEnv?.RM_AI_TOKEN ? 'RM_AI_TOKEN' : config.rawEnv?.RM_BOT_TOKEN ? 'RM_BOT_TOKEN' : config.rawEnv?.RM_SYNC_TOKEN ? 'RM_SYNC_TOKEN' : 'none')
      : 'local';
    manifest.agent = aiAgentId(req);
    return { body: manifest };
  }

  async function handleDisplay() {
    const payload = buildDisplayPayload(aiCollectionSnapshot(), { now: now() });
    return { body: { ok: true, ...payload } };
  }

  async function handleAiSnapshot({ req, res, query }) {
    const compact = ['1', 'true', 'yes'].includes(String(query.get('compact') || '').toLowerCase());
    const snapshot = buildAiSnapshot(aiCollectionSnapshot(), {
      mode,
      agentId: aiAgentId(req),
      compact,
      status: mode === 'local' ? { sync: syncClient.status() } : {},
      now: now(),
    });
    const etag = `"${snapshot.dataRev}"`;
    const ifNoneMatch = String(req.headers['if-none-match'] || '');
    if (ifNoneMatch) {
      const tags = ifNoneMatch.split(',').map((part) => part.trim().replace(/^W\//i, '').replace(/^"|"$/g, ''));
      if (tags.includes(snapshot.dataRev)) {
        res.writeHead(304, { ETag: etag, 'Cache-Control': 'no-store', 'X-AI-Api-Version': AI_API_VERSION });
        res.end();
        return undefined;
      }
    }
    return { body: snapshot, headers: { ETag: etag } };
  }

  async function handleAiReport({ req, res, query }) {
    const collections = aiCollectionSnapshot();
    const snapshot = buildAiSnapshot(collections, { mode, agentId: aiAgentId(req), compact: true, now: now() });
    const markdown = buildAiReport(collections, {
      mode,
      now: now(),
      status: mode === 'local' ? { sync: syncClient.status() } : {},
    });
    if (['1', 'true', 'yes'].includes(String(query.get('raw') || '').toLowerCase())) {
      const body = Buffer.from(markdown, 'utf8');
      res.writeHead(200, {
        'Content-Type': 'text/markdown; charset=utf-8',
        'Content-Length': body.length,
        'Cache-Control': 'no-store',
        'X-Agent-Id': aiAgentId(req),
      });
      res.end(body);
      return undefined;
    }
    return {
      body: {
        ok: true,
        apiVersion: AI_API_VERSION,
        generatedAt: snapshot.generatedAt,
        dataRev: snapshot.dataRev,
        etag: snapshot.dataRev,
        format: 'markdown',
        agent: snapshot.agent,
        markdown,
        attention: snapshot.attention,
      },
    };
  }

  async function handleAiQuery({ req, body }) {
    if (body !== undefined && !isPlainObject(body)) throw new AppError('请求体必须是 JSON 对象', 400);
    const payload = isPlainObject(body) ? body : {};
    const question = payload.question ?? payload.text ?? payload.prompt;
    if (typeof question !== 'string' || question.trim() === '') {
      throw new AppError('question 必须是非空字符串', 400);
    }
    if (question.length > 2000) throw new AppError('question 过长（最多 2000 字符）', 400);
    const collections = aiCollectionSnapshot();
    const snapshot = buildAiSnapshot(collections, {
      mode,
      agentId: aiAgentId(req),
      compact: true,
      status: mode === 'local' ? { sync: syncClient.status() } : {},
      now: now(),
    });
    const { intent, reply } = buildReply(question, collections, { now: now() });
    const data = aiQuerySlice(intent, snapshot);
    if (Array.isArray(payload.include)) {
      const extra = {};
      for (const section of payload.include.slice(0, 12)) {
        if (typeof section !== 'string') continue;
        if (section === 'collections') extra.collections = snapshot.collections || aiCollectionSnapshot();
        else if (section === 'attention') extra.attention = snapshot.attention;
        else if (section === 'procurement') extra.procurement = snapshot.procurement;
        else if (section === 'maintenance') extra.maintenance = snapshot.maintenance;
        else if (section === 'team') extra.team = snapshot.team;
        else if (section === 'salient') extra[section] = snapshot.summary?.[section] ?? snapshot[section] ?? null;
      }
      Object.assign(data, extra);
    }
    return {
      body: {
        ok: true,
        apiVersion: AI_API_VERSION,
        generatedAt: snapshot.generatedAt,
        dataRev: snapshot.dataRev,
        agent: snapshot.agent,
        question: question.trim(),
        intent,
        reply,
        data,
      },
    };
  }

  async function handleAiApply({ req, body }) {
    if (!isPlainObject(body)) throw new AppError('请求体必须是 JSON 对象', 400);
    if (!Array.isArray(body.changes)) throw new AppError('changes 必须是数组', 400);
    if (body.changes.length === 0) throw new AppError('changes 不能为空', 400);
    if (body.changes.length > 500) throw new AppError('单次最多提交 500 条变更', 400);
    const failsOnConflict = body.failsOnConflict !== false;
    const dryRun = body.dryRun === true;
    const agent = String(body.agentId ?? aiAgentId(req) ?? '').trim().slice(0, 80);
    const validated = [];
    body.changes.forEach((change, index) => {
      if (!isPlainObject(change)) throw new AppError(`第 ${index + 1} 项变更必须是对象`, 400);
      const { collection, id } = change;
      if (!isCollection(collection)) throw new AppError(`第 ${index + 1} 项变更：未知集合 ${collection}`, 400);
      try {
        validateRecordId(id);
      } catch (err) {
        throw new AppError(`第 ${index + 1} 项变更：${err?.message || 'id 无效'}`, 400);
      }
      if (change.data !== undefined && !isPlainObject(change.data)) {
        throw new AppError(`第 ${index + 1} 项变更：data 必须是 JSON 对象`, 400);
      }
      const deleted = change.deleted === true;
      if (deleted && change.data !== undefined && Object.keys(change.data).length > 0) {
        throw new AppError(`第 ${index + 1} 项变更：deleted=true 时不要同时提供非空 data`, 400);
      }
      const hasBaseUpdatedAt = typeof change.baseUpdatedAt === 'string';
      const hasBaseRev = Number.isInteger(change.baseRev) && change.baseRev >= 0;
      if (!hasBaseUpdatedAt && !hasBaseRev) {
        throw new AppError(`第 ${index + 1} 项变更：必须提供 baseUpdatedAt 或 baseRev（新建可传 baseUpdatedAt:""）`, 400);
      }
      validated.push({
        index,
        collection,
        id: String(id),
        data: deleted ? {} : (change.data || {}),
        deleted,
        baseUpdatedAt: hasBaseUpdatedAt ? change.baseUpdatedAt : null,
        baseRev: hasBaseRev ? change.baseRev : null,
      });
    });

    const conflicts = [];
    const plans = [];
    for (const item of validated) {
      const current = store.getRow(item.collection, item.id);
      let conflict = false;
      if (item.baseUpdatedAt !== null) {
        const currentUpdatedAt = current && !current.deleted ? current.updatedAt : '';
        if (item.baseUpdatedAt === '') conflict = Boolean(current);
        else conflict = !current || current.deleted || current.updatedAt !== item.baseUpdatedAt;
      } else if (item.baseRev !== null) {
        const currentRev = current ? Number(current.rev) || 0 : 0;
        if (item.baseRev === 0) conflict = Boolean(current);
        else conflict = !current || currentRev !== item.baseRev;
      }
      if (conflict) {
        conflicts.push({
          index: item.index,
          collection: item.collection,
          id: item.id,
          reason: 'baseUpdatedAt / baseRev 与当前记录不一致',
          current: current ? { updatedAt: current.updatedAt, rev: current.rev, deleted: current.deleted === true } : null,
        });
      } else {
        plans.push(item);
      }
    }
    if (conflicts.length && failsOnConflict) {
      return {
        status: 409,
        body: {
          ok: false,
          error: `存在 ${conflicts.length} 项并发冲突，未写入任何记录；请重新读取快照后重试`,
          apiVersion: AI_API_VERSION,
          agent,
          conflicts,
        },
      };
    }
    if (dryRun) {
      return {
        body: {
          ok: true,
          apiVersion: AI_API_VERSION,
          dryRun: true,
          agent,
          applied: 0,
          wouldApply: plans.length,
          conflicts,
          results: plans.map((item) => ({ collection: item.collection, id: item.id, status: 'would_apply' })),
        },
      };
    }
    const results = [];
    store.withTransaction(() => {
      let rev = store.maxRev();
      for (const item of plans) {
        try {
          if (mode === 'local') {
            if (item.deleted) store.deleteLocalRecord(item.collection, item.id, {});
            else store.putLocalRecord(item.collection, item.id, { ...item.data, id: item.id }, { dirty: true });
          } else {
            rev += 1;
            const updatedAt = nowIso(now());
            store.upsertSyncedRecord(item.collection, item.id, {
              data: item.deleted ? {} : { ...item.data, id: item.id },
              updatedAt,
              deleted: item.deleted,
              dirty: false,
              rev,
            });
          }
          const saved = store.getRow(item.collection, item.id);
          results.push({
            collection: item.collection,
            id: item.id,
            status: 'applied',
            updatedAt: saved?.updatedAt || '',
            rev: Number(saved?.rev) || 0,
            deleted: saved?.deleted === true,
          });
        } catch (err) {
          results.push({
            collection: item.collection,
            id: item.id,
            status: 'error',
            error: String(err?.message || err).slice(0, 200),
          });
        }
      }
    });
    const applied = results.filter((item) => item.status === 'applied').length;
    return {
      body: {
        ok: true,
        apiVersion: AI_API_VERSION,
        agent,
        applied,
        conflicts,
        results,
      },
    };
  }

  /* ---------------- 认证 / 角色权限 / 个人配置（local 与 server 均可用） ---------------- */

  async function handleAuthStatus({ user, authEnabled }) {
    return {
      body: {
        ok: true,
        authEnabled,
        needsSetup: !authEnabled,
        user: user ? publicAuthUser(user) : null,
        roles: [...ROLES],
        roleLabels: { ...ROLE_LABELS },
        groups: [...GROUPS],
      },
    };
  }

  async function handleAuthSetup({ body }) {
    if (authService.hasUsers()) throw new AppError('系统已初始化', 409);
    if (!isPlainObject(body)) throw new AppError('请求体必须是 JSON 对象', 400);
    const { user, token } = authService.setup(body);
    return {
      body: { ok: true, user, token },
      headers: { 'Set-Cookie': buildSessionCookie(token) },
    };
  }

  async function handleAuthLogin({ body }) {
    if (!isPlainObject(body)) throw new AppError('请求体必须是 JSON 对象', 400);
    const { user, token } = authService.login(body);
    return {
      body: { ok: true, user, token },
      headers: { 'Set-Cookie': buildSessionCookie(token) },
    };
  }

  async function handleAuthLogout({ req }) {
    for (const token of authService.getSessionTokens(req)) authService.logout(token);
    return {
      body: { ok: true },
      headers: { 'Set-Cookie': buildClearSessionCookie() },
    };
  }

  async function handleAuthMe({ user }) {
    return { body: { ok: true, user: publicAuthUser(user) } };
  }

  async function handleAuthPassword({ req, user, body }) {
    if (!isPlainObject(body)) throw new AppError('请求体必须是 JSON 对象', 400);
    const keepToken = authService.getActiveSessionToken(req);
    authService.changePassword(user.id, body.currentPassword, body.newPassword, { keepToken });
    return { body: { ok: true } };
  }

  async function handleGetPrefs({ user }) {
    return {
      body: {
        ok: true,
        prefs: authService.resolvePrefs(user),
        own: authService.getOwnPrefs(user.id),
      },
    };
  }

  async function handlePutPrefs({ user, body }) {
    if (!isPlainObject(body)) throw new AppError('请求体必须是 JSON 对象', 400);
    const result = authService.updatePrefs(user.id, body);
    return { body: { ok: true, prefs: result.prefs, own: result.own } };
  }

  async function handleGetRolePresets() {
    return { body: { ok: true, presets: authService.getRolePresets() } };
  }

  async function handlePutRolePresets({ body }) {
    if (!isPlainObject(body)) throw new AppError('请求体必须是 JSON 对象', 400);
    const presets = authService.updateRolePresets(body);
    return { body: { ok: true, presets } };
  }

  async function handleListUsers() {
    return { body: { ok: true, users: authService.listUsers() } };
  }

  async function handleCreateUser({ body }) {
    if (!isPlainObject(body)) throw new AppError('请求体必须是 JSON 对象', 400);
    const user = authService.createUser(body);
    return { body: { ok: true, user } };
  }

  async function handleUpdateUser({ params, body, req, user: actor }) {
    if (!isPlainObject(body)) throw new AppError('请求体必须是 JSON 对象', 400);
    const user = authService.updateUser(params.id, body, {
      actorId: actor?.id || null,
      currentToken: authService.getActiveSessionToken(req),
    });
    return { body: { ok: true, user } };
  }

  async function handleDeleteUser({ params, user: actor }) {
    authService.deleteUser(params.id, actor?.id || null);
    return { body: { ok: true } };
  }

  const routes = [
    // access: public（无需用户会话）/ user（任意已登录角色）/ admin / lead（admin+lead）/ recordWrite / recordDelete
    { method: 'GET', path: '/api/health', modes: ['local', 'server'], access: 'public', handler: handleHealth },
    { method: 'GET', path: '/api/bootstrap', modes: ['local'], access: 'user', handler: handleBootstrap },
    { method: 'PUT', path: '/api/records/:collection/:id', modes: ['local'], access: 'recordWrite', handler: handlePutRecord },
    { method: 'DELETE', path: '/api/records/:collection/:id', modes: ['local'], access: 'recordDelete', handler: handleDeleteRecord },
    { method: 'GET', path: '/api/local-settings', modes: ['local'], access: 'user', handler: handleGetLocalSettings },
    { method: 'PUT', path: '/api/local-settings', modes: ['local'], access: 'admin', handler: handlePutLocalSettings },
    { method: 'POST', path: '/api/launch', modes: ['local'], access: 'lead', handler: handleLaunch },
    { method: 'POST', path: '/api/local/detect', modes: ['local'], access: 'admin', handler: handleLocalDetect },
    { method: 'GET', path: '/api/printers/refresh', modes: ['local'], access: 'user', handler: handlePrinterRefresh },
    { method: 'POST', path: '/api/printers/refresh', modes: ['local'], access: 'admin', handler: handlePrinterRefresh },
    { method: 'POST', path: '/api/printers/import-csv', modes: ['local'], access: 'admin', handler: handlePrinterImportCsv },
    { method: 'POST', path: '/api/printers/ingest', modes: ['server'], access: 'public', handler: handlePrintersIngest },
    { method: 'GET', path: '/api/export', modes: ['local'], access: 'user', handler: handleExport },
    { method: 'GET', path: '/api/backups', modes: ['local', 'server'], access: { local: 'user', server: 'public' }, handler: handleListBackups },
    { method: 'POST', path: '/api/backup', modes: ['local', 'server'], access: { local: 'admin', server: 'public' }, handler: handleCreateBackup },
    { method: 'GET', path: '/api/backups/:file', modes: ['local', 'server'], access: { local: 'user', server: 'public' }, handler: handleDownloadBackup },
    { method: 'POST', path: '/api/backups/:file/restore', modes: ['local'], access: 'admin', handler: handleRestoreBackup },
    { method: 'POST', path: '/api/data/clear-seed', modes: ['local'], access: 'admin', handler: handleClearSeedData },
    { method: 'POST', path: '/api/import', modes: ['local'], access: 'admin', handler: handleImport },
    { method: 'GET', path: '/api/sync/status', modes: ['local'], access: 'user', handler: handleSyncStatus },
    { method: 'GET', path: '/api/sync/conflicts', modes: ['local'], access: 'user', handler: handleSyncConflicts },
    { method: 'POST', path: '/api/sync/conflicts/:id/resolve', modes: ['local'], access: 'lead', handler: handleResolveSyncConflict },
    { method: 'POST', path: '/api/sync/now', modes: ['local'], access: 'admin', handler: handleSyncNow },
    { method: 'POST', path: '/api/sync/backup', modes: ['local'], access: 'admin', handler: handleSyncBackup },
    { method: 'POST', path: '/api/sync/push', modes: ['server'], access: 'public', handler: handleSyncPush },
    { method: 'GET', path: '/api/sync/pull', modes: ['server'], access: 'public', handler: handleSyncPull },
    { method: 'POST', path: '/api/sync/push', modes: ['local'], access: 'public', localPeer: true, handler: handleSyncPush },
    { method: 'GET', path: '/api/sync/pull', modes: ['local'], access: 'public', localPeer: true, handler: handleSyncPull },
    { method: 'GET', path: '/', modes: ['server'], access: 'public', handler: handleServerRoot },
    { method: 'POST', path: '/api/bot/query', modes: ['local', 'server'], access: { local: 'user', server: 'public' }, handler: handleBotQuery },
    { method: 'POST', path: '/api/bot/onebot', modes: ['local', 'server'], access: { local: 'user', server: 'public' }, handler: handleOneBot },
    { method: 'GET', path: '/api/ai/manifest', modes: ['local', 'server'], access: 'public', handler: handleAiManifest },
    { method: 'GET', path: '/api/ai/snapshot', modes: ['local', 'server'], access: 'public', handler: handleAiSnapshot },
    { method: 'GET', path: '/api/ai/report', modes: ['local', 'server'], access: 'public', handler: handleAiReport },
    { method: 'POST', path: '/api/ai/query', modes: ['local', 'server'], access: 'public', handler: handleAiQuery },
    { method: 'POST', path: '/api/ai/apply', modes: ['local', 'server'], access: 'public', handler: handleAiApply },
    { method: 'GET', path: '/api/display', modes: ['local', 'server'], access: 'public', handler: handleDisplay },
    // 认证与个人配置（local / server 均可用；server 模式这些路径不走机器令牌）
    { method: 'GET', path: '/api/auth/status', modes: ['local', 'server'], access: 'public', handler: handleAuthStatus },
    { method: 'POST', path: '/api/auth/setup', modes: ['local', 'server'], access: 'public', handler: handleAuthSetup },
    { method: 'POST', path: '/api/auth/login', modes: ['local', 'server'], access: 'public', handler: handleAuthLogin },
    { method: 'POST', path: '/api/auth/logout', modes: ['local', 'server'], access: 'public', handler: handleAuthLogout },
    { method: 'GET', path: '/api/auth/me', modes: ['local', 'server'], access: 'user', handler: handleAuthMe },
    { method: 'POST', path: '/api/auth/password', modes: ['local', 'server'], access: 'user', handler: handleAuthPassword },
    { method: 'GET', path: '/api/me/prefs', modes: ['local', 'server'], access: 'user', handler: handleGetPrefs },
    { method: 'PUT', path: '/api/me/prefs', modes: ['local', 'server'], access: 'user', handler: handlePutPrefs },
    { method: 'GET', path: '/api/auth/role-presets', modes: ['local', 'server'], access: 'user', handler: handleGetRolePresets },
    { method: 'PUT', path: '/api/auth/role-presets', modes: ['local', 'server'], access: 'admin', handler: handlePutRolePresets },
    { method: 'GET', path: '/api/auth/users', modes: ['local', 'server'], access: 'admin', handler: handleListUsers },
    { method: 'POST', path: '/api/auth/users', modes: ['local', 'server'], access: 'admin', handler: handleCreateUser },
    { method: 'PUT', path: '/api/auth/users/:id', modes: ['local', 'server'], access: 'admin', handler: handleUpdateUser },
    { method: 'DELETE', path: '/api/auth/users/:id', modes: ['local', 'server'], access: 'admin', handler: handleDeleteUser },
  ];

  function routeAccess(route, currentMode) {
    const access = route.access;
    if (typeof access === 'string') return access;
    if (access && typeof access === 'object') return access[currentMode] || 'public';
    return 'public';
  }

  /** local 模式认证启用后仍公开的 API 路径（静态资源始终公开）。 */
  function isLocalPublicApiPath(pathname) {
    if (pathname === '/api/health') return true;
    if (pathname === '/api/auth/status' || pathname === '/api/auth/setup' || pathname === '/api/auth/login' || pathname === '/api/auth/logout') return true;
    if (pathname.startsWith('/api/ai/')) return true;
    if (pathname === '/api/display') return true;
    return false;
  }

  // ---- 静态文件（仅 local）----
  const staticCache = new Map();
  const MAX_STATIC_CACHE_ENTRIES = 128;

  function serveStatic(req, res, segments) {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      return sendJson(res, 405, { ok: false, error: '请求方法不允许' }, { Allow: 'GET, HEAD' });
    }
    let rel = null;
    if (segments.length === 0) rel = 'index.html';
    else if (segments.length === 1 && (segments[0] === 'index.html' || segments[0] === 'manifest.webmanifest')) rel = segments[0];
    else if (STATIC_TOP_DIRS.has(segments[0])) {
      if (segments.length < 2) return sendJson(res, 404, { ok: false, error: '资源不存在' });
      const bad = segments.some(
        (seg) => seg === '' || seg === '.' || seg === '..' || seg.includes('/') || seg.includes('\\') || seg.includes('\u0000'),
      );
      if (bad) return sendJson(res, 404, { ok: false, error: '资源不存在' });
      rel = segments.join('/');
    } else {
      return sendJson(res, 404, { ok: false, error: '资源不存在' });
    }
    const target = path.resolve(webRoot, ...rel.split('/'));
    const within = target === webRoot || target.startsWith(webRoot + path.sep);
    if (!within) return sendJson(res, 404, { ok: false, error: '资源不存在' });
    let st;
    try {
      st = statSync(target);
    } catch {
      return sendJson(res, 404, { ok: false, error: '资源不存在' });
    }
    if (!st.isFile()) return sendJson(res, 404, { ok: false, error: '资源不存在' });
    const ext = path.extname(target).toLowerCase();
    const mime = MIME_TYPES[ext] || 'application/octet-stream';
    const isText = TEXT_EXTENSIONS.has(ext);
    const cacheControl = NO_CACHE_EXTENSIONS.has(ext) ? 'no-cache' : 'public, max-age=86400';
    let entry = staticCache.get(target);
    if (!entry || entry.mtimeMs !== st.mtimeMs || entry.size !== st.size) {
      let data;
      try {
        data = readFileSync(target);
      } catch {
        return sendJson(res, 500, { ok: false, error: '读取静态资源失败' });
      }
      let gzip = null;
      if (isText && data.length > 1024) {
        try {
          gzip = gzipSync(data, { level: 6 });
        } catch {
          gzip = null;
        }
      }
      const etag = `W/"${st.size.toString(16)}-${Math.trunc(st.mtimeMs).toString(16)}"`;
      entry = { mtimeMs: st.mtimeMs, size: st.size, data, gzip, etag };
      if (staticCache.size >= MAX_STATIC_CACHE_ENTRIES) {
        const oldestKey = staticCache.keys().next().value;
        if (oldestKey !== undefined) staticCache.delete(oldestKey);
      }
      staticCache.set(target, entry);
    }
    const headers = {
      'Content-Type': mime,
      'Cache-Control': cacheControl,
      ETag: entry.etag,
      'X-Content-Type-Options': 'nosniff',
    };
    if (entry.gzip) headers.Vary = 'Accept-Encoding';
    const ifNoneMatch = String(req.headers['if-none-match'] || '');
    if (ifNoneMatch && ifNoneMatch.split(',').some((tag) => tag.trim() === entry.etag)) {
      res.writeHead(304, headers);
      res.end();
      return undefined;
    }
    let body = entry.data;
    const acceptEncoding = String(req.headers['accept-encoding'] || '');
    if (entry.gzip && /(?:^|,|\s)gzip(?:;|,|\s|$)/i.test(acceptEncoding)) {
      body = entry.gzip;
      headers['Content-Encoding'] = 'gzip';
      headers.Vary = 'Accept-Encoding';
    }
    headers['Content-Length'] = body.length;
    res.writeHead(200, headers);
    if (req.method === 'HEAD') res.end();
    else res.end(body);
    return undefined;
  }

  async function handleRequest(req, res) {
    const started = Date.now();
    let method = String(req.method || 'GET').toUpperCase();
    let pathname = '/';
    try {
      const parsedPath = parseRequestPath(req.url);
      pathname = parsedPath.pathname;
      const { segments, url } = parsedPath;
      const isLocalPeerEndpoint =
        mode === 'local' &&
        peerSyncToken !== '' &&
        (pathname === '/api/sync/push' || pathname === '/api/sync/pull');
      // local 模式防 DNS rebinding / 跨站请求：校验 Host（全部请求）与 Origin（状态变更请求）。
      // 仅当显式配置 RM_PEER_SYNC_TOKEN 时，对等同步端点跳过浏览器 Host/Origin 校验（仍严格校验 Bearer 令牌）。
      if (mode === 'local' && !isLocalPeerEndpoint) {
        const expectedPort = boundPort || (Number(config.port) > 0 ? Number(config.port) : null);
        if (!isAllowedLocalHost(req.headers.host, expectedPort)) {
          sendJson(res, 403, { ok: false, error: '拒绝访问：Host 头缺失或不是本机地址（仅允许 127.0.0.1、localhost、[::1]）' });
          return;
        }
        if (STATE_CHANGING_METHODS.has(method) && req.headers.origin !== undefined && !isAllowedLocalOrigin(req.headers.origin, expectedPort)) {
          sendJson(res, 403, { ok: false, error: '拒绝访问：Origin 不是本机来源' });
          return;
        }
      }
      const isApi = pathname === API_PREFIX || pathname.startsWith(`${API_PREFIX}/`);
      // 用户会话接口（/api/auth/* 与 /api/me/*）：server 模式不走机器令牌，由路由层的用户会话校验处理。
      const isSessionApiPath =
        pathname === '/api/auth' ||
        pathname.startsWith('/api/auth/') ||
        pathname === '/api/me' ||
        pathname.startsWith('/api/me/');

      // server 模式鉴权：/api/health 与 / 公开；其余 /api/** 按路径选择令牌。
      if (mode === 'server' && isApi && pathname !== '/api/health' && !isSessionApiPath) {
        let expected = config.syncToken;
        if (pathname === '/api/bot/onebot') expected = config.onebotWebhookToken || config.botToken || config.syncToken;
        else if (pathname === '/api/bot/query') expected = config.botToken || config.syncToken;
        else if (pathname.startsWith('/api/ai/') || pathname === '/api/display') expected = config.aiToken || config.botToken || config.syncToken;
        if (!authorize(req, expected)) {
          sendJson(res, 401, { ok: false, error: '未授权：缺少或无效的访问令牌' }, { 'WWW-Authenticate': 'Bearer' });
          return;
        }
      }

      // 可选局域网直连对等模式：local 模式仅在显式配置 RM_PEER_SYNC_TOKEN 时开放 /api/sync/push|pull，
      // 严格要求 Authorization: Bearer <RM_PEER_SYNC_TOKEN>（跳过用户会话要求）。
      if (isLocalPeerEndpoint) {
        if (!authorize(req, peerSyncToken)) {
          sendJson(res, 401, { ok: false, error: '未授权：缺少或无效的对等同步令牌' }, { 'WWW-Authenticate': 'Bearer' });
          return;
        }
      }

      // 用户会话解析：系统无用户时认证不启用（保持原有全部行为）。
      const authEnabled = isApi ? authService.hasUsers() : false;
      const currentUser = authEnabled && isApi ? authService.authenticateRequest(req) : null;

      // local 模式认证启用后：除公开接口（health / 登录相关 / AI）与静态资源外，/api 一律要求有效用户会话。
      if (mode === 'local' && authEnabled && isApi && !isLocalPublicApiPath(pathname) && !isLocalPeerEndpoint && !currentUser) {
        sendJson(res, 401, { ok: false, error: '未登录或会话已过期' });
        return;
      }

      // 路由匹配
      let matched = null;
      const allowedMethods = new Set();
      for (const route of routes) {
        if (!route.modes.includes(mode)) continue;
        if (route.localPeer && !isLocalPeerEndpoint) continue;
        const params = matchPath(route.path, segments);
        if (!params) continue;
        if (route.method === method) {
          matched = { route, params };
          break;
        }
        allowedMethods.add(route.method);
      }

      if (!matched) {
        if (allowedMethods.size > 0) {
          sendJson(res, 405, { ok: false, error: '请求方法不允许' }, { Allow: [...allowedMethods].sort().join(', ') });
          return;
        }
        if (mode === 'local' && !isApi) {
          serveStatic(req, res, segments);
          return;
        }
        sendJson(res, 404, { ok: false, error: '接口不存在' });
        return;
      }

      // 路由级用户会话 / 角色权限校验。
      // - 认证启用后的 local 模式：所有非公开路由都需要会话，并按 access 校验角色。
      // - server 模式与 /api/auth/*、/api/me/*：始终需要用户会话（与认证是否启用无关）。
      // - 认证未启用的 local 模式：非认证路由保持原有行为（不要求会话）。
      const access = routeAccess(matched.route, mode);
      if (access !== 'public') {
        const needsSession = authEnabled || isSessionApiPath;
        if (needsSession) {
          if (!currentUser) {
            sendJson(res, 401, { ok: false, error: '未登录或会话已过期' });
            return;
          }
          if (access === 'admin' && !isAdmin(currentUser)) {
            sendJson(res, 403, { ok: false, error: '没有权限执行此操作' });
            return;
          }
          if (access === 'lead' && currentUser.role !== 'admin' && currentUser.role !== 'lead') {
            sendJson(res, 403, { ok: false, error: '没有权限执行此操作' });
            return;
          }
        }
      }

      // 读取请求体（POST/PUT/PATCH）
      let body;
      if (['POST', 'PUT', 'PATCH'].includes(method)) {
        const bodyLimit = pathname === '/api/me/prefs' ? MAX_PREFS_BODY_BYTES : MAX_BODY_BYTES;
        body = await readJsonBody(req, { allowEmpty: true, limit: bodyLimit });
      }
      const ctx = {
        req,
        res,
        params: matched.params,
        query: url.searchParams,
        url,
        body,
        method,
        pathname,
        user: currentUser,
        authEnabled,
        auth: authService,
      };
      const result = await matched.route.handler(ctx);
      if (result !== undefined && !res.writableEnded) {
        sendJson(res, result.status || 200, result.body, result.headers || {});
      }
    } catch (err) {
      if (err instanceof AppError) {
        sendJson(res, err.status, { ok: false, error: err.message });
      } else {
        logger.error(`请求处理失败：${method} ${pathname}：${err?.message || err}`);
        if (err?.stack) logger.debug(String(err.stack).split('\n').slice(0, 6).join(' | '));
        sendJson(res, 500, { ok: false, error: '服务器内部错误' });
      }
    } finally {
      const ms = Date.now() - started;
      logger.debug(`${method} ${pathname} ${res.statusCode} ${ms}ms`);
    }
  }

  // requireHostHeader:false 让缺失 Host 的请求进入统一路由层，由 local 模式返回 403 JSON（而不是解析器 400 纯文本）。
  const server = http.createServer({ requireHostHeader: false }, (req, res) => {
    handleRequest(req, res).catch((err) => {
      logger.error(`未捕获的请求异常：${err?.message || err}`);
      sendJson(res, 500, { ok: false, error: '服务器内部错误' });
    });
  });
  server.requestTimeout = 30000;
  server.headersTimeout = 20000;
  server.keepAliveTimeout = 5000;
  server.on('clientError', (err, socket) => {
    try {
      if (socket.writable) socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
    } catch {
      /* ignore */
    }
  });

  const app = {
    config,
    mode,
    store,
    auth: authService,
    settingsService,
    printerService,
    syncClient,
    backupScheduler,
    logger,
    server,
    url: null,
    port: null,
    getLaunchStatus: () => launchStatus,
    refreshLaunchStatus,
    /** 启动后台服务并监听端口。 */
    async listen() {
      if (listening) return app;
      await new Promise((resolve, reject) => {
        const onError = (err) => {
          server.removeListener('listening', onListening);
          reject(err);
        };
        const onListening = () => {
          server.removeListener('error', onError);
          resolve();
        };
        server.once('error', onError);
        server.once('listening', onListening);
        server.listen(config.port, config.host);
      });
      listening = true;
      const addr = server.address();
      const actualPort = typeof addr === 'object' && addr ? addr.port : config.port;
      const displayHost = config.host === '0.0.0.0' || config.host === '::' ? '127.0.0.1' : config.host;
      app.port = actualPort;
      boundPort = actualPort;
      app.url = `http://${displayHost}:${actualPort}`;

      // 后台服务：打印机、同步客户端、定时备份（失败只记录日志，不影响 HTTP 服务可用）
      try {
        backupScheduler.start({ deferStartup: true });
      } catch (err) {
        logger.warn(`启动备份调度失败：${err?.message || err}`);
      }
      if (mode === 'local') {
        try {
          printerService.start();
        } catch (err) {
          logger.warn(`启动打印机服务失败：${err?.message || err}`);
        }
        try {
          syncClient.start();
        } catch (err) {
          logger.warn(`启动同步客户端失败：${err?.message || err}`);
        }
      }

      const modeText = mode === 'local' ? 'local（本机完整应用）' : 'server（同步服务，不托管前端）';
      logger.info(`RoboMonitor ${config.version || VERSION} 已启动：${modeText}`);
      logger.info(`监听地址：http://${config.host}:${actualPort}（测试/浏览器可访问 ${app.url}）`);
      logger.info(`数据目录：${config.dataDir}｜数据库：${config.dbPath}｜备份目录：${config.backupDir}`);
      if (mode === 'local') {
        logger.info(`前端目录：${webRoot}${existsSync(path.join(webRoot, 'index.html')) ? '' : '（未找到 index.html）'}`);
        const settings = getSettings();
        const resolvedBambu = resolveBambuDataDir(settings, { repoRoot: config.repoRoot, existsSync });
        logger.info(`Bambu 数据目录：${resolvedBambu.dataDir}｜同步服务器：${settings.syncServerUrl ? '已配置' : '未配置'}`);
        logger.info(`同步 Peer：${Array.isArray(settings.syncPeers) ? settings.syncPeers.length : 0} 个｜局域网对等同步令牌（RM_PEER_SYNC_TOKEN）：${peerSyncToken ? '已配置' : '未配置'}`);
        logger.info(`同步令牌：${settings.syncToken ? '已配置' : '未配置'}｜QQ 机器人：查询接口已启用${config.onebotApiUrl ? '（OneBot 已配置）' : '（OneBot 未配置）'}`);
      } else {
        logger.info(`同步令牌：${config.syncToken ? '已配置' : '未配置'}`);
        if (!config.syncToken) {
          logger.warn('RM_SYNC_TOKEN 未配置：同步接口将不要求鉴权，请仅在可信内网使用或尽快配置令牌');
        }
        if (!config.botToken && !config.syncToken) logger.warn('未配置 RM_BOT_TOKEN / RM_SYNC_TOKEN：/api/bot/query 不要求鉴权');
      }
      return app;
    },
    /** 优雅退出：停定时器/连接 → 关 HTTP → 关数据库。 */
    async close() {
      if (closed) return;
      closed = true;
      try {
        syncClient?.stop();
        if (syncClient?.waitIdle) await syncClient.waitIdle(2000);
      } catch {
        /* ignore */
      }
      try {
        printerService?.stop();
      } catch {
        /* ignore */
      }
      try {
        backupScheduler.stop();
      } catch {
        /* ignore */
      }
      if (listening) {
        await new Promise((resolve) => {
          let done = false;
          const finish = () => {
            if (done) return;
            done = true;
            resolve();
          };
          try {
            server.close(() => finish());
            server.closeIdleConnections?.();
          } catch {
            finish();
          }
          const timer = setTimeout(() => {
            try {
              server.closeAllConnections?.();
            } catch {
              /* ignore */
            }
            finish();
          }, 1500);
          if (typeof timer.unref === 'function') timer.unref();
        });
        listening = false;
      }
      try {
        store.close();
      } catch {
        /* ignore */
      }
    },
    async start() {
      return app.listen();
    },
  };
  return app;
}

/** 创建并启动服务（测试/嵌入使用）；返回的 app.close() 可安全重复调用。 */
export async function startMonitorServer(options = {}) {
  const app = createMonitorServer(options);
  try {
    await app.listen();
  } catch (err) {
    try {
      await app.close();
    } catch {
      /* ignore */
    }
    throw err;
  }
  return app;
}

/** 命令行入口。 */
export async function main(argv = process.argv.slice(2)) {
  const args = parseCliArgs(argv);
  if (args.help) {
    console.log(HELP_TEXT);
    return;
  }
  let config;
  try {
    config = loadConfig({ argv });
  } catch (err) {
    console.error(`配置错误：${err?.message || err}`);
    process.exitCode = 1;
    return;
  }
  const logger = createLogger({ level: config.logLevel });
  process.on('uncaughtException', (err) => {
    logger.error(`未捕获异常：${err?.stack || err?.message || err}`);
  });
  process.on('unhandledRejection', (reason) => {
    logger.error(`未处理的 Promise 拒绝：${reason?.stack || reason?.message || reason || '未知错误'}`);
  });

  let app;
  try {
    app = createMonitorServer({ config, logger });
    await app.listen();
  } catch (err) {
    logger.error(`启动失败：${err?.message || err}`);
    try {
      await app?.close?.();
    } catch {
      /* ignore */
    }
    process.exitCode = 1;
    return;
  }

  let shuttingDown = false;
  const shutdown = async (signal) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info(`收到 ${signal}，正在优雅退出…`);
    try {
      await app.close();
      logger.info('已安全退出');
    } catch (err) {
      logger.error(`退出过程出错：${err?.message || err}`);
    }
    process.exit(0);
  };
  process.on('SIGINT', () => {
    shutdown('SIGINT');
  });
  process.on('SIGTERM', () => {
    shutdown('SIGTERM');
  });
}

const isMain = (() => {
  try {
    if (!process.argv[1]) return false;
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
})();

if (isMain) {
  main().catch((err) => {
    console.error(`致命错误：${err?.stack || err?.message || err}`);
    process.exitCode = 1;
  });
}
