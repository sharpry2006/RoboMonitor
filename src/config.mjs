/**
 * src/config.mjs — 运行配置、环境变量、本地设置默认值与校验。
 * 本地设置（路径/密钥）只保存在本地 SQLite 的 local_settings 表，绝不进入同步集合。
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AppError, isPlainObject, VERSION } from './util.mjs';

export const REPO_ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));

export const DEFAULT_LOCAL_SETTINGS = Object.freeze({
  theme: 'system',
  syncServerUrl: '',
  syncToken: '',
  syncPeers: [],
  syncIntervalSec: 20,
  autoSync: true,
  solidworksPath: '',
  bambuStudioPath: '',
  forumUrl: 'https://bbs.robomaster.com',
  bambuDataDir: '',
  bambuAutoImport: true,
  bambuMqttEnabled: true,
  dashboardLayout: null,
});

export const LOCAL_SETTING_KEYS = Object.freeze(Object.keys(DEFAULT_LOCAL_SETTINGS));

/** 环境变量 → 本地设置覆盖（仅作为默认值来源，用户显式保存的值优先）。 */
export const ENV_SETTING_MAP = Object.freeze({
  syncServerUrl: 'RM_SYNC_SERVER_URL',
  syncToken: 'RM_SYNC_TOKEN',
  solidworksPath: 'RM_SOLIDWORKS_PATH',
  bambuStudioPath: 'RM_BAMBU_STUDIO_PATH',
  forumUrl: 'RM_FORUM_URL',
  bambuDataDir: 'RM_BAMBU_DATA_DIR',
  bambuAutoImport: 'RM_BAMBU_AUTO_IMPORT',
  bambuMqttEnabled: 'RM_BAMBU_MQTT',
  theme: 'RM_THEME',
});

const THEMES = new Set(['system', 'light', 'dark']);
const MAX_PATH_LEN = 2048;
const MAX_TOKEN_LEN = 4096;
export const MAX_DASHBOARD_LAYOUT_BYTES = 32768;
const MAX_DASHBOARD_PRESETS = 6;
const MAX_DASHBOARD_WIDGETS = 40;
const MAX_DASHBOARD_TEXT_LEN = 200;
const DASHBOARD_WIDGET_SPANS = new Set([3, 4, 5, 6, 8, 12]);
const MAX_SYNC_PEERS = 16;

export function parseBoolEnv(value, fallback) {
  if (value === undefined || value === null || value === '') return fallback;
  const text = String(value).trim().toLowerCase();
  if (['1', 'true', 'yes', 'on'].includes(text)) return true;
  if (['0', 'false', 'no', 'off'].includes(text)) return false;
  return fallback;
}

function isHttpUrl(value) {
  if (typeof value !== 'string' || value.trim() === '') return false;
  try {
    const url = new URL(value.trim());
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
}

function assertString(value, key, label, maxLen = 4096) {
  if (typeof value !== 'string') throw new AppError(`${label} 必须是字符串`, 400);
  if (value.length > maxLen) throw new AppError(`${label} 过长（最多 ${maxLen} 字符）`, 400);
  if (value.includes('\u0000')) throw new AppError(`${label} 含有非法字符`, 400);
  return value;
}

function assertNonEmptyText(value, label, maxLen = MAX_DASHBOARD_TEXT_LEN) {
  if (typeof value !== 'string') throw new AppError(`${label} 必须是字符串`, 400);
  if (value.trim() === '') throw new AppError(`${label} 不能为空`, 400);
  if (value.length > maxLen) throw new AppError(`${label} 过长（最多 ${maxLen} 字符）`, 400);
  if (value.includes('\u0000')) throw new AppError(`${label} 含有非法字符`, 400);
  return value;
}

/**
 * 校验本机看板布局（仅存 local_settings，不参与同步）。
 * 允许 null 或 { version:1, activePresetId, presets:[{id,name,widgets:[{span}]}] }。
 */
function validateDashboardLayout(raw) {
  if (raw === null) return null;
  if (!isPlainObject(raw)) throw new AppError('看板布局必须是 null 或布局对象', 400);
  if (raw.version !== 1) throw new AppError('看板布局 version 必须为 1', 400);
  assertNonEmptyText(raw.activePresetId, '看板布局 activePresetId');
  if (!Array.isArray(raw.presets) || raw.presets.length < 1 || raw.presets.length > MAX_DASHBOARD_PRESETS) {
    throw new AppError(`看板布局 presets 必须是长度 1–${MAX_DASHBOARD_PRESETS} 的数组`, 400);
  }
  for (const preset of raw.presets) {
    if (!isPlainObject(preset)) throw new AppError('看板布局中的 preset 必须是对象', 400);
    assertNonEmptyText(preset.id, '看板布局 preset.id');
    assertNonEmptyText(preset.name, '看板布局 preset.name');
    if (!Array.isArray(preset.widgets) || preset.widgets.length > MAX_DASHBOARD_WIDGETS) {
      throw new AppError(`看板布局 preset.widgets 必须是数组且不超过 ${MAX_DASHBOARD_WIDGETS} 项`, 400);
    }
    for (const widget of preset.widgets) {
      if (!isPlainObject(widget)) throw new AppError('看板布局中的组件必须是对象', 400);
      if (!DASHBOARD_WIDGET_SPANS.has(widget.span)) {
        throw new AppError('看板组件 span 必须是 3、4、5、6、8 或 12', 400);
      }
    }
  }
  let serialized;
  try {
    serialized = JSON.stringify(raw);
  } catch {
    throw new AppError('看板布局无法序列化为 JSON', 400);
  }
  if (typeof serialized !== 'string') throw new AppError('看板布局无法序列化为 JSON', 400);
  if (Buffer.byteLength(serialized, 'utf8') > MAX_DASHBOARD_LAYOUT_BYTES) {
    throw new AppError(`看板布局过大（最多 ${MAX_DASHBOARD_LAYOUT_BYTES} 字节）`, 400);
  }
  // 返回 JSON 安全的独立副本，避免外部对象引用/非 JSON 值写入数据库。
  return JSON.parse(serialized);
}

/**
 * 校验并提取 PUT /api/local-settings 的已知键。
 * 未知键静默忽略；已知键类型错误抛 AppError(400)。
 * @returns {Record<string, unknown>} 只包含合法且出现的设置项
 */
export function validateLocalSettingsPatch(patch) {
  if (!isPlainObject(patch)) throw new AppError('设置必须是 JSON 对象', 400);
  const values = {};
  for (const key of Object.keys(patch)) {
    if (!LOCAL_SETTING_KEYS.includes(key)) continue; // 未知键忽略
    const raw = patch[key];
    switch (key) {
      case 'theme': {
        const text = assertString(raw, key, '主题', 32).trim();
        if (!THEMES.has(text)) throw new AppError('主题必须是 system、light 或 dark', 400);
        values.theme = text;
        break;
      }
      case 'syncServerUrl': {
        const text = assertString(raw, key, '同步服务器地址', MAX_PATH_LEN).trim();
        if (text !== '' && !isHttpUrl(text)) {
          throw new AppError('同步服务器地址必须为空或 http(s) 地址', 400);
        }
        values.syncServerUrl = text;
        break;
      }
      case 'syncToken': {
        values.syncToken = assertString(raw, key, '同步令牌', MAX_TOKEN_LEN).trim();
        break;
      }
      case 'syncPeers': {
        if (!Array.isArray(raw)) throw new AppError('同步 Peer 列表必须是数组', 400);
        if (raw.length > MAX_SYNC_PEERS) throw new AppError(`同步 Peer 最多 ${MAX_SYNC_PEERS} 个`, 400);
        const seen = new Set();
        const peers = [];
        for (let i = 0; i < raw.length; i += 1) {
          const item = raw[i];
          if (!isPlainObject(item)) throw new AppError(`第 ${i + 1} 个同步 Peer 必须是对象`, 400);
          const id = assertString(item.id, key, `同步 Peer[${i}].id`, 64).trim();
          if (!id) throw new AppError(`同步 Peer[${i}].id 不能为空`, 400);
          if (seen.has(id)) throw new AppError(`同步 Peer id 不能重复：${id}`, 400);
          seen.add(id);
          const name = assertString(item.name, key, `同步 Peer[${i}].name`, 100).trim();
          const url = assertString(item.url, key, `同步 Peer[${i}].url`, MAX_PATH_LEN).trim();
          if (!isHttpUrl(url)) throw new AppError(`同步 Peer[${i}].url 必须是 http(s) 地址`, 400);
          const token = assertString(item.token, key, `同步 Peer[${i}].token`, MAX_TOKEN_LEN).trim();
          if (typeof item.enabled !== 'boolean') {
            throw new AppError(`同步 Peer[${i}].enabled 必须是布尔值`, 400);
          }
          peers.push({ id, name: name || id, url, token, enabled: item.enabled });
        }
        values.syncPeers = peers;
        break;
      }
      case 'syncIntervalSec': {
        if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < 0 || raw > 86400) {
          throw new AppError('同步间隔必须是非负整数（秒，0–86400）', 400);
        }
        values.syncIntervalSec = raw;
        break;
      }
      case 'autoSync':
      case 'bambuAutoImport':
      case 'bambuMqttEnabled': {
        if (typeof raw !== 'boolean') {
          const label = key === 'autoSync' ? '自动同步' : key === 'bambuAutoImport' ? 'CSV 自动导入' : 'MQTT 采集';
          throw new AppError(`${label} 必须是布尔值`, 400);
        }
        values[key] = raw;
        break;
      }
      case 'solidworksPath':
      case 'bambuStudioPath':
      case 'bambuDataDir': {
        const label = key === 'solidworksPath' ? 'SolidWorks 路径' : key === 'bambuStudioPath' ? 'Bambu Studio 路径' : 'Bambu 数据目录';
        values[key] = assertString(raw, key, label, MAX_PATH_LEN).trim();
        break;
      }
      case 'forumUrl': {
        const text = assertString(raw, key, '论坛地址', MAX_PATH_LEN).trim();
        if (text !== '' && !isHttpUrl(text)) {
          throw new AppError('论坛地址必须为空或 http(s) 地址', 400);
        }
        values.forumUrl = text;
        break;
      }
      case 'dashboardLayout': {
        values.dashboardLayout = validateDashboardLayout(raw);
        break;
      }
      default:
        break;
    }
  }
  return values;
}

/** 合并默认值 → 环境变量覆盖 → 数据库已保存值（用户显式保存的值优先）。 */
export function resolveLocalSettings({ stored = {}, env = process.env, repoRoot = REPO_ROOT } = {}) {
  const settings = { ...DEFAULT_LOCAL_SETTINGS, syncPeers: [] };
  for (const [key, envName] of Object.entries(ENV_SETTING_MAP)) {
    const raw = env?.[envName];
    if (raw === undefined || raw === '') continue;
    if (key === 'bambuAutoImport' || key === 'bambuMqttEnabled') {
      settings[key] = parseBoolEnv(raw, settings[key]);
    } else if (key === 'syncServerUrl' || key === 'forumUrl') {
      const text = String(raw).trim();
      if (text === '' || isHttpUrl(text)) settings[key] = text;
    } else if (key === 'theme') {
      const text = String(raw).trim();
      if (THEMES.has(text)) settings.theme = text;
    } else {
      settings[key] = String(raw).trim();
    }
  }
  if (isPlainObject(stored)) {
    for (const key of LOCAL_SETTING_KEYS) {
      if (!(key in stored)) continue;
      const value = stored[key];
      // 防御性二次校验：数据库里的脏值不应破坏运行时。
      try {
        const checked = validateLocalSettingsPatch({ [key]: value });
        if (key in checked) settings[key] = checked[key];
      } catch {
        /* 忽略损坏的已存值，回退到默认/环境变量 */
      }
    }
  }
  return settings;
}

/** 有效 Bambu 数据目录：配置目录不存在时回退 `<repo>/integrations/bambu-auto-notify/data`。 */
export function resolveBambuDataDir(settings, { repoRoot = REPO_ROOT, existsSync } = {}) {
  const configuredRaw = String(settings?.bambuDataDir ?? '').trim();
  const configured = configuredRaw ? path.normalize(configuredRaw) : '';
  const fallback = path.join(repoRoot, 'integrations', 'bambu-auto-notify', 'data');
  const check = typeof existsSync === 'function' ? existsSync : () => false;
  if (configured && check(configured)) return { dataDir: configured, fallbackUsed: false, fallbackDir: fallback };
  if (check(fallback)) return { dataDir: fallback, fallbackUsed: true, fallbackDir: fallback };
  return { dataDir: configured || fallback, fallbackUsed: false, fallbackDir: fallback };
}

export class LocalSettingsService {
  constructor({ store, env = process.env, repoRoot = REPO_ROOT } = {}) {
    if (!store) throw new Error('LocalSettingsService 需要 store');
    this.store = store;
    this.env = env;
    this.repoRoot = repoRoot;
  }

  get() {
    return resolveLocalSettings({
      stored: this.store.getStoredLocalSettings(),
      env: this.env,
      repoRoot: this.repoRoot,
    });
  }

  /** 校验、保存并返回合并后的全部设置。 */
  update(patch) {
    const values = validateLocalSettingsPatch(patch);
    if (Object.keys(values).length > 0) this.store.setLocalSettings(values);
    return this.get();
  }
}

// ---------------------------------------------------------------------------
// 运行配置（CLI + 环境变量）
// ---------------------------------------------------------------------------

export function parseCliArgs(argv = process.argv.slice(2)) {
  const out = {};
  const list = Array.isArray(argv) ? argv : [];
  for (let i = 0; i < list.length; i += 1) {
    const arg = String(list[i]);
    if (arg === '--help' || arg === '-h') {
      out.help = true;
    } else if (arg === '--mode') {
      out.mode = list[++i];
    } else if (arg.startsWith('--mode=')) {
      out.mode = arg.slice('--mode='.length);
    } else if (arg === '--port') {
      out.port = list[++i];
    } else if (arg.startsWith('--port=')) {
      out.port = arg.slice('--port='.length);
    } else if (arg === '--host') {
      out.host = list[++i];
    } else if (arg.startsWith('--host=')) {
      out.host = arg.slice('--host='.length);
    }
  }
  return out;
}

function parsePort(value, fallback) {
  if (value === undefined || value === null || value === '') return fallback;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0 || n > 65535) {
    throw new AppError(`端口必须是 0–65535 的整数，收到：${value}`, 400);
  }
  return n;
}

function parseNonNegativeInt(value, fallback, label) {
  if (value === undefined || value === null || value === '') return fallback;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0) throw new AppError(`${label} 必须是非负整数`, 400);
  return n;
}

/**
 * 读取完整运行配置。命令行参数优先于环境变量。
 * mode=local 默认监听 127.0.0.1:8787；mode=server 默认监听 0.0.0.0:8787。
 */
export function loadConfig({ argv = process.argv.slice(2), env = process.env, cwd = process.cwd() } = {}) {
  const args = parseCliArgs(argv);
  const modeRaw = String(args.mode ?? env.RM_MODE ?? 'local').trim().toLowerCase();
  if (modeRaw !== 'local' && modeRaw !== 'server') {
    throw new AppError('运行模式必须是 local 或 server（可用 --mode 或 RM_MODE 指定）', 400);
  }
  const mode = modeRaw;
  const port = parsePort(args.port ?? env.PORT, 8787);
  const host = String(args.host ?? env.HOST ?? (mode === 'server' ? '0.0.0.0' : '127.0.0.1')).trim() || (mode === 'server' ? '0.0.0.0' : '127.0.0.1');

  const dataDir = path.resolve(cwd, env.RM_DATA_DIR && env.RM_DATA_DIR.trim() !== '' ? env.RM_DATA_DIR : 'data');
  const dbPath = env.RM_DB_PATH && env.RM_DB_PATH.trim() !== '' ? path.resolve(cwd, env.RM_DB_PATH) : path.join(dataDir, 'rmmonitor.sqlite');
  const backupDir = env.RM_BACKUP_DIR && env.RM_BACKUP_DIR.trim() !== '' ? path.resolve(cwd, env.RM_BACKUP_DIR) : path.join(dataDir, 'backups');
  const backupIntervalMin = parseNonNegativeInt(env.RM_BACKUP_INTERVAL_MIN, 720, 'RM_BACKUP_INTERVAL_MIN');
  const backupKeepRaw = parseNonNegativeInt(env.RM_BACKUP_KEEP, 14, 'RM_BACKUP_KEEP');
  const backupKeep = Math.max(1, backupKeepRaw);
  const syncToken = String(env.RM_SYNC_TOKEN ?? '').trim();
  const peerSyncToken = String(env.RM_PEER_SYNC_TOKEN ?? '').trim();
  const botToken = String(env.RM_BOT_TOKEN ?? '').trim() || syncToken;
  const aiToken = String(env.RM_AI_TOKEN ?? '').trim() || botToken;
  const onebotApiUrl = String(env.RM_ONEBOT_API_URL ?? '').trim().replace(/\/+$/, '');
  const onebotToken = String(env.RM_ONEBOT_TOKEN ?? '').trim();
  const onebotWebhookToken = String(env.RM_ONEBOT_WEBHOOK_TOKEN ?? '').trim() || botToken;
  const tz = String(env.RM_TZ ?? '').trim() || 'Asia/Shanghai';

  // Node 在部分平台允许运行时设置 TZ；尽量在创建任何 Date 之前生效。
  if (env.RM_TZ && env.RM_TZ.trim() !== '') {
    try {
      process.env.TZ = env.RM_TZ.trim();
    } catch {
      /* 忽略 */
    }
  }

  return {
    mode,
    port,
    host,
    dataDir,
    dbPath,
    backupDir,
    backupIntervalMin,
    backupKeep,
    syncToken,
    peerSyncToken,
    botToken,
    aiToken,
    onebotApiUrl,
    onebotToken,
    onebotWebhookToken,
    tz,
    webDir: path.join(REPO_ROOT, 'web'),
    repoRoot: REPO_ROOT,
    version: VERSION,
    logLevel: String(env.RM_LOG_LEVEL ?? 'info').trim().toLowerCase() || 'info',
    rawEnv: { ...env },
  };
}

export const HELP_TEXT = `RoboMonitor ${VERSION}

用法：
  node src/server.mjs [--mode=local|server] [--port=8787] [--host=127.0.0.1]

环境变量（常用）：
  RM_MODE=local|server      运行模式（默认 local）
  PORT / HOST               监听端口 / 地址（local 默认 127.0.0.1，server 默认 0.0.0.0）
  RM_DATA_DIR=./data        数据目录（SQLite 与备份）
  RM_SYNC_TOKEN=            同步服务令牌（server 模式）
  RM_PEER_SYNC_TOKEN=       局域网直连对等同步令牌（local 模式；未设时不开放 /api/sync/push|pull）
  RM_BOT_TOKEN=             QQ 机器人查询令牌（未设回退 RM_SYNC_TOKEN）
  RM_AI_TOKEN=              AI 分析接口令牌（未设回退 RM_BOT_TOKEN / RM_SYNC_TOKEN）
  RM_BACKUP_INTERVAL_MIN=720  定时备份间隔（分钟，0 禁用）
  RM_BACKUP_KEEP=14         备份保留数量
  RM_BAMBU_DATA_DIR=        Bambu 数据目录（print_log.csv / config.json）
  RM_ONEBOT_API_URL=        OneBot 11 HTTP API 地址

示例：
  node src/server.mjs
  RM_MODE=server RM_SYNC_TOKEN=*** node src/server.mjs --mode=server --port=8787
`;
