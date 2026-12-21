import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import {
  DEFAULT_LOCAL_SETTINGS,
  LocalSettingsService,
  loadConfig,
  MAX_DASHBOARD_LAYOUT_BYTES,
  parseCliArgs,
  resolveBambuDataDir,
  resolveLocalSettings,
  validateLocalSettingsPatch,
} from '../src/config.mjs';
import { Store } from '../src/db.mjs';
import { AppError } from '../src/util.mjs';
import { cleanDir, cleanEnv, makeTempDir, quietLogger } from './helpers.mjs';

const VALID_LAYOUT = {
  version: 1,
  activePresetId: 'preset-main',
  presets: [
    {
      id: 'preset-main',
      name: '默认看板',
      widgets: [
        { id: 'w-progress', type: 'overview', span: 12 },
        { id: 'w-budget', type: 'budget', span: 6 },
        { id: 'w-printers', type: 'printers', span: 4 },
      ],
    },
    { id: 'preset-mech', name: '机械组', widgets: [] },
  ],
};

test('本地设置默认值与契约 §4.5 完全一致', () => {
  assert.deepEqual(DEFAULT_LOCAL_SETTINGS, {
    theme: 'system',
    syncServerUrl: '',
    syncToken: '',
    syncIntervalSec: 20,
    autoSync: true,
    solidworksPath: '',
    bambuStudioPath: '',
    forumUrl: 'https://bbs.robomaster.com',
    bambuDataDir: 'D:\\Fishdsh\\bambu-auto-notify\\bambu-auto-notify\\data',
    bambuAutoImport: true,
    bambuMqttEnabled: true,
    dashboardLayout: null,
  });
  assert.deepEqual(resolveLocalSettings({ stored: {}, env: {} }), { ...DEFAULT_LOCAL_SETTINGS });
});

test('本地设置：环境变量覆盖默认值，已保存值覆盖环境变量', () => {
  const env = {
    RM_SYNC_SERVER_URL: 'https://sync.example.com',
    RM_SYNC_TOKEN: 'env-token',
    RM_BAMBU_DATA_DIR: '/tmp/bambu-env',
    RM_BAMBU_AUTO_IMPORT: '0',
    RM_BAMBU_MQTT: '1',
    RM_SOLIDWORKS_PATH: 'D:\\SW\\SLDWORKS.exe',
    RM_BAMBU_STUDIO_PATH: 'D:\\Bambu\\bambu-studio.exe',
    RM_FORUM_URL: 'https://forum.example.com',
    RM_THEME: 'dark',
  };
  const merged = resolveLocalSettings({ stored: {}, env });
  assert.equal(merged.syncServerUrl, 'https://sync.example.com');
  assert.equal(merged.syncToken, 'env-token');
  assert.equal(merged.bambuDataDir, '/tmp/bambu-env');
  assert.equal(merged.bambuAutoImport, false);
  assert.equal(merged.bambuMqttEnabled, true);
  assert.equal(merged.solidworksPath, 'D:\\SW\\SLDWORKS.exe');
  assert.equal(merged.bambuStudioPath, 'D:\\Bambu\\bambu-studio.exe');
  assert.equal(merged.forumUrl, 'https://forum.example.com');
  assert.equal(merged.theme, 'dark');

  const stored = {
    theme: 'light',
    syncServerUrl: '',
    syncToken: 'stored-token',
    bambuDataDir: 'D:\\stored',
    bambuMqttEnabled: false,
  };
  const overridden = resolveLocalSettings({ stored, env });
  assert.equal(overridden.theme, 'light');
  assert.equal(overridden.syncServerUrl, '', '已保存的空值可清除环境变量默认');
  assert.equal(overridden.syncToken, 'stored-token');
  assert.equal(overridden.bambuDataDir, 'D:\\stored');
  assert.equal(overridden.bambuMqttEnabled, false);

  // 非法的环境变量/已存值不会破坏运行时
  const bad = resolveLocalSettings({ stored: { theme: 'neon', syncIntervalSec: -1, autoSync: 'yes' }, env: { RM_THEME: 'purple', RM_SYNC_SERVER_URL: 'ftp://x' } });
  assert.equal(bad.theme, 'system');
  assert.equal(bad.syncIntervalSec, 20);
  assert.equal(bad.autoSync, true);
  assert.equal(bad.syncServerUrl, '');
});

test('本地设置校验：合法键、未知键忽略、类型错误抛 AppError(400)', () => {
  const good = validateLocalSettingsPatch({
    theme: 'dark',
    syncServerUrl: 'https://sync.example.com',
    syncToken: '  abc  ',
    syncIntervalSec: 30,
    autoSync: false,
    solidworksPath: 'D:\\SW\\SLDWORKS.exe',
    bambuStudioPath: '',
    forumUrl: 'http://bbs.example.com',
    bambuDataDir: 'D:\\data',
    bambuAutoImport: false,
    bambuMqttEnabled: false,
    dashboardLayout: VALID_LAYOUT,
    unknownKey: 'ignored',
    foo: 1,
  });
  assert.deepEqual(good, {
    theme: 'dark',
    syncServerUrl: 'https://sync.example.com',
    syncToken: 'abc',
    syncIntervalSec: 30,
    autoSync: false,
    solidworksPath: 'D:\\SW\\SLDWORKS.exe',
    bambuStudioPath: '',
    forumUrl: 'http://bbs.example.com',
    bambuDataDir: 'D:\\data',
    bambuAutoImport: false,
    bambuMqttEnabled: false,
    dashboardLayout: VALID_LAYOUT,
  });
  assert.deepEqual(validateLocalSettingsPatch({ unknown: 1 }), {});
  assert.deepEqual(validateLocalSettingsPatch({ dashboardLayout: null }), { dashboardLayout: null });

  const oversizedLayout = {
    version: 1,
    activePresetId: 'preset-main',
    presets: [
      {
        id: 'preset-main',
        name: '超大布局',
        widgets: Array.from({ length: 40 }, (_, i) => ({ id: `w-${i}`, span: 4, note: 'x'.repeat(1000) })),
      },
    ],
  };
  const invalidPatches = [
    null,
    [],
    'x',
    { theme: 'neon' },
    { theme: 5 },
    { syncServerUrl: 'ftp://example.com' },
    { syncServerUrl: 123 },
    { syncToken: 123 },
    { syncIntervalSec: -1 },
    { syncIntervalSec: 1.5 },
    { syncIntervalSec: '20' },
    { syncIntervalSec: 999999 },
    { autoSync: 'true' },
    { bambuMqttEnabled: 1 },
    { solidworksPath: 42 },
    { bambuDataDir: null },
    { forumUrl: 'javascript:alert(1)' },
    { forumUrl: 'not a url' },
    { dashboardLayout: 'layout' },
    { dashboardLayout: [] },
    { dashboardLayout: { ...VALID_LAYOUT, version: 2 } },
    { dashboardLayout: { ...VALID_LAYOUT, activePresetId: '' } },
    { dashboardLayout: { ...VALID_LAYOUT, activePresetId: 1 } },
    { dashboardLayout: { ...VALID_LAYOUT, presets: 'x' } },
    { dashboardLayout: { ...VALID_LAYOUT, presets: [] } },
    {
      dashboardLayout: {
        version: 1,
        activePresetId: 'p0',
        presets: Array.from({ length: 7 }, (_, i) => ({ id: `p${i}`, name: `P${i}`, widgets: [] })),
      },
    },
    {
      dashboardLayout: {
        version: 1,
        activePresetId: 'p0',
        presets: [{ id: '', name: 'P0', widgets: [] }],
      },
    },
    {
      dashboardLayout: {
        version: 1,
        activePresetId: 'p0',
        presets: [{ id: 'p0', name: 123, widgets: [] }],
      },
    },
    {
      dashboardLayout: {
        version: 1,
        activePresetId: 'p0',
        presets: [{ id: 'p0', name: 'P0', widgets: 'x' }],
      },
    },
    {
      dashboardLayout: {
        version: 1,
        activePresetId: 'p0',
        presets: [{ id: 'p0', name: 'P0', widgets: Array.from({ length: 41 }, () => ({ span: 4 })) }],
      },
    },
    {
      dashboardLayout: {
        version: 1,
        activePresetId: 'p0',
        presets: [{ id: 'p0', name: 'P0', widgets: [{ span: 7 }] }],
      },
    },
    {
      dashboardLayout: {
        version: 1,
        activePresetId: 'p0',
        presets: [{ id: 'p0', name: 'P0', widgets: [{ span: '4' }] }],
      },
    },
    {
      dashboardLayout: {
        version: 1,
        activePresetId: 'p0',
        presets: [{ id: 'p0', name: 'P0', widgets: [null] }],
      },
    },
    { dashboardLayout: oversizedLayout },
  ];
  for (const patch of invalidPatches) {
    assert.throws(() => validateLocalSettingsPatch(patch), (err) => err instanceof AppError && err.status === 400, JSON.stringify(patch));
  }
  assert.throws(() => validateLocalSettingsPatch({ solidworksPath: 'a\u0000b' }), AppError);

  // 边界：6 个 preset × 40 个组件、合法 span 全部接受
  const spans = [3, 4, 5, 6, 8, 12];
  const maxLayout = {
    version: 1,
    activePresetId: 'p0',
    presets: Array.from({ length: 6 }, (_, i) => ({
      id: `p${i}`,
      name: `预设 ${i}`,
      widgets: Array.from({ length: 40 }, (_, j) => ({ id: `w${i}-${j}`, span: spans[j % spans.length] })),
    })),
  };
  assert.deepEqual(validateLocalSettingsPatch({ dashboardLayout: maxLayout }), { dashboardLayout: maxLayout });
  assert.ok(Buffer.byteLength(JSON.stringify(oversizedLayout), 'utf8') > MAX_DASHBOARD_LAYOUT_BYTES);
});

test('本地设置：dashboardLayout 已存储值安全解析（合法保留、非法回退 null）', () => {
  const valid = resolveLocalSettings({ stored: { dashboardLayout: VALID_LAYOUT }, env: {} });
  assert.deepEqual(valid.dashboardLayout, VALID_LAYOUT);
  for (const bad of ['layout', [], { version: 2 }, { version: 1, activePresetId: '', presets: [] }]) {
    const resolved = resolveLocalSettings({ stored: { dashboardLayout: bad }, env: {} });
    assert.equal(resolved.dashboardLayout, null, JSON.stringify(bad));
  }
});

test('LocalSettingsService：局部合并保存、持久化、即时读取', () => {
  const dir = makeTempDir('rmm-cfg-');
  const store = new Store({ dbPath: path.join(dir, 'db.sqlite'), backupDir: path.join(dir, 'bk'), logger: quietLogger, mode: 'local' });
  try {
    const svc = new LocalSettingsService({ store, env: cleanEnv(), repoRoot: dir });
    assert.equal(svc.get().theme, 'system');
    const updated = svc.update({ theme: 'dark', autoSync: false });
    assert.equal(updated.theme, 'dark');
    assert.equal(updated.autoSync, false);
    assert.equal(updated.forumUrl, 'https://bbs.robomaster.com');
    assert.equal(svc.get().theme, 'dark');
    assert.equal(svc.get().autoSync, false);
    const second = svc.update({ autoSync: true, unknown: 'x' });
    assert.equal(second.theme, 'dark');
    assert.equal(second.autoSync, true);
    assert.throws(() => svc.update({ syncIntervalSec: 'bad' }), AppError);
    assert.equal(svc.get().syncIntervalSec, 20, '校验失败不应写入任何字段');
    // 未保存的设置不落库
    assert.equal('unknown' in store.getStoredLocalSettings(), false);
    assert.equal(store.getStoredLocalSettings().theme, 'dark');

    // dashboardLayout 持久化在 local_settings（不进入同步集合），非法更新不覆盖旧值
    const withLayout = svc.update({ dashboardLayout: VALID_LAYOUT });
    assert.deepEqual(withLayout.dashboardLayout, VALID_LAYOUT);
    assert.deepEqual(store.getStoredLocalSettings().dashboardLayout, VALID_LAYOUT);
    assert.throws(() => svc.update({ dashboardLayout: { ...VALID_LAYOUT, version: 99 } }), (err) => err instanceof AppError && err.status === 400);
    assert.deepEqual(svc.get().dashboardLayout, VALID_LAYOUT);
    assert.equal(JSON.stringify(store.getCollections()).includes('activePresetId'), false);
    const cleared = svc.update({ dashboardLayout: null });
    assert.equal(cleared.dashboardLayout, null);
  } finally {
    store.close();
    cleanDir(dir);
  }
});

test('resolveBambuDataDir：配置目录不存在时回退 <repo>/integrations/bambu-auto-notify/data', () => {
  const dir = makeTempDir('rmm-bambu-');
  const cfgDir = path.join(dir, 'configured');
  const fallbackDir = path.join(dir, 'integrations', 'bambu-auto-notify', 'data');
  try {
    // 配置目录存在 → 用它
    mkdirSync(cfgDir, { recursive: true });
    let res = resolveBambuDataDir({ bambuDataDir: cfgDir }, { repoRoot: dir, existsSync });
    assert.equal(res.dataDir, cfgDir);
    assert.equal(res.fallbackUsed, false);

    // 配置目录不存在、回退目录存在 → 回退
    mkdirSync(fallbackDir, { recursive: true });
    res = resolveBambuDataDir({ bambuDataDir: path.join(dir, 'missing') }, { repoRoot: dir, existsSync });
    assert.equal(res.dataDir, fallbackDir);
    assert.equal(res.fallbackUsed, true);

    // 都不存在 → 仍返回配置目录（用于展示路径）
    res = resolveBambuDataDir({ bambuDataDir: path.join(dir, 'missing2') }, { repoRoot: path.join(dir, 'repo2'), existsSync });
    assert.equal(res.dataDir, path.join(dir, 'missing2'));
    assert.equal(res.fallbackUsed, false);
  } finally {
    cleanDir(dir);
  }
});

test('loadConfig：默认值、CLI 覆盖、环境变量与令牌回退链', () => {
  const cwd = makeTempDir('rmm-load-');
  try {
    const local = loadConfig({ argv: [], env: cleanEnv(), cwd });
    assert.equal(local.mode, 'local');
    assert.equal(local.port, 8787);
    assert.equal(local.host, '127.0.0.1');
    assert.equal(local.dataDir, path.join(cwd, 'data'));
    assert.equal(local.dbPath, path.join(cwd, 'data', 'rmmonitor.sqlite'));
    assert.equal(local.backupDir, path.join(cwd, 'data', 'backups'));
    assert.equal(local.backupIntervalMin, 720);
    assert.equal(local.backupKeep, 14);
    assert.equal(local.syncToken, '');
    assert.equal(local.botToken, '');
    assert.equal(local.onebotApiUrl, '');
    assert.equal(local.onebotToken, '');
    assert.equal(local.onebotWebhookToken, '');
    assert.equal(local.tz, 'Asia/Shanghai');
    assert.equal(local.version, '1.0.0');
    assert.equal(local.webDir, path.join(local.repoRoot, 'web'));

    const server = loadConfig({ argv: ['--mode', 'server', '--port=9000', '--host', '0.0.0.0'], env: cleanEnv(), cwd });
    assert.equal(server.mode, 'server');
    assert.equal(server.port, 9000);
    assert.equal(server.host, '0.0.0.0');

    const serverDefaultHost = loadConfig({ argv: ['--mode=server'], env: cleanEnv(), cwd });
    assert.equal(serverDefaultHost.host, '0.0.0.0');
    assert.equal(serverDefaultHost.port, 8787);

    const fromEnv = loadConfig({
      argv: [],
      env: cleanEnv({
        RM_MODE: 'server',
        PORT: '9010',
        HOST: '127.0.0.1',
        RM_DATA_DIR: 'custom-data',
        RM_DB_PATH: 'custom/db.sqlite',
        RM_BACKUP_DIR: 'custom/backups',
        RM_BACKUP_INTERVAL_MIN: '0',
        RM_BACKUP_KEEP: '3',
        RM_SYNC_TOKEN: 'sync-tok',
        RM_ONEBOT_TOKEN: 'ob-tok',
        RM_ONEBOT_API_URL: 'http://127.0.0.1:3001/',
      }),
      cwd,
    });
    assert.equal(fromEnv.mode, 'server');
    assert.equal(fromEnv.port, 9010);
    assert.equal(fromEnv.host, '127.0.0.1');
    assert.equal(fromEnv.dataDir, path.resolve(cwd, 'custom-data'));
    assert.equal(fromEnv.dbPath, path.resolve(cwd, 'custom/db.sqlite'));
    assert.equal(fromEnv.backupDir, path.resolve(cwd, 'custom/backups'));
    assert.equal(fromEnv.backupIntervalMin, 0);
    assert.equal(fromEnv.backupKeep, 3);
    assert.equal(fromEnv.syncToken, 'sync-tok');
    assert.equal(fromEnv.botToken, 'sync-tok', 'RM_BOT_TOKEN 未设时回退同步令牌');
    assert.equal(fromEnv.onebotWebhookToken, 'sync-tok', 'webhook 令牌未设时回退');
    assert.equal(fromEnv.onebotApiUrl, 'http://127.0.0.1:3001', '去掉末尾斜杠');
    assert.equal(fromEnv.onebotToken, 'ob-tok');

    const botToken = loadConfig({
      argv: [],
      env: cleanEnv({ RM_SYNC_TOKEN: 's', RM_BOT_TOKEN: 'b', RM_ONEBOT_WEBHOOK_TOKEN: 'w' }),
      cwd,
    });
    assert.equal(botToken.botToken, 'b');
    assert.equal(botToken.onebotWebhookToken, 'w');
    assert.equal(loadConfig({ argv: [], env: cleanEnv({ RM_BOT_TOKEN: 'b' }), cwd }).onebotWebhookToken, 'b', '无 webhook 令牌时回退 RM_BOT_TOKEN');

    // 命令行优先于环境变量
    const cliWins = loadConfig({ argv: ['--mode=local', '--port', '9100'], env: cleanEnv({ RM_MODE: 'server', PORT: '9010' }), cwd });
    assert.equal(cliWins.mode, 'local');
    assert.equal(cliWins.port, 9100);
    assert.equal(cliWins.host, '127.0.0.1', 'local 默认 host 不受环境变量缺失影响');

    // 非法值
    assert.throws(() => loadConfig({ argv: ['--mode=cloud'], env: cleanEnv(), cwd }), AppError);
    assert.throws(() => loadConfig({ argv: ['--port=abc'], env: cleanEnv(), cwd }), AppError);
    assert.throws(() => loadConfig({ argv: ['--port=70000'], env: cleanEnv(), cwd }), AppError);
    assert.throws(() => loadConfig({ argv: [], env: cleanEnv({ RM_BACKUP_KEEP: '-1' }), cwd }), AppError);

    assert.deepEqual(parseCliArgs(['--mode=server', '--port', '1234', '--host=0.0.0.0', '--help']), {
      mode: 'server',
      port: '1234',
      host: '0.0.0.0',
      help: true,
    });
  } finally {
    cleanDir(cwd);
  }
});
