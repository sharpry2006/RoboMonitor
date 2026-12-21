import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { commonCandidates, detectApps, launchTarget } from '../src/launcher.mjs';
import { cleanDir, makeTempDir, memoryLogger } from './helpers.mjs';

function fakeSpawn() {
  const calls = [];
  const fn = (cmd, args, opts) => {
    const child = {
      handlers: {},
      on(event, handler) {
        child.handlers[event] = handler;
        return child;
      },
      unref() {
        calls.unrefCount = (calls.unrefCount || 0) + 1;
      },
    };
    calls.push({ cmd, args, opts, child });
    return child;
  };
  fn.calls = calls;
  return fn;
}

function makeExe(dir, name) {
  const full = path.join(dir, name);
  writeFileSync(full, 'fake exe');
  return full;
}

test('detectApps：settings > env > 常见候选，source 标注正确', () => {
  const dir = makeTempDir('rmm-launch-');
  try {
    const swSetting = makeExe(dir, 'SLDWORKS-set.exe');
    const swEnv = makeExe(dir, 'SLDWORKS-env.exe');
    const swCand = makeExe(dir, 'SLDWORKS-cand.exe');
    const bsCand = makeExe(dir, 'bambu-studio.exe');

    // 1) 设置路径存在 → source settings，优先于 env 与候选
    let res = detectApps({
      settings: { solidworksPath: swSetting, bambuStudioPath: path.join(dir, 'missing.exe') },
      env: { RM_SOLIDWORKS_PATH: swEnv },
      platform: 'win32',
      candidates: { solidworks: [swCand], bambustudio: [bsCand] },
      scanRegistry: false,
    });
    assert.deepEqual(res.solidworks, { found: true, path: swSetting, source: 'settings' });
    assert.equal(res.bambustudio.found, true);
    assert.equal(res.bambustudio.source, 'detected');

    // 2) 设置路径无效 → 用环境变量 source env
    res = detectApps({
      settings: { solidworksPath: path.join(dir, 'nope.exe') },
      env: { RM_SOLIDWORKS_PATH: swEnv, RM_BAMBU_STUDIO_PATH: bsCand },
      platform: 'win32',
      candidates: { solidworks: [swCand], bambustudio: [] },
      scanRegistry: false,
    });
    assert.deepEqual(res.solidworks, { found: true, path: swEnv, source: 'env' });
    assert.deepEqual(res.bambustudio, { found: true, path: bsCand, source: 'env' });

    // 3) 都没有 → 常见候选 source detected
    res = detectApps({
      settings: {},
      env: {},
      platform: 'win32',
      candidates: { solidworks: [path.join(dir, 'no1.exe'), swCand], bambustudio: [bsCand] },
      scanRegistry: false,
    });
    assert.deepEqual(res.solidworks, { found: true, path: swCand, source: 'detected' });
    assert.deepEqual(res.bambustudio, { found: true, path: bsCand, source: 'detected' });

    // 4) extraCandidates 追加候选；全找不到 → found:false, path:'', source:'missing'
    res = detectApps({
      settings: {},
      env: {},
      platform: 'linux',
      candidates: { solidworks: [], bambustudio: [] },
      extraCandidates: { solidworks: [swCand], bambustudio: [] },
      scanRegistry: false,
    });
    assert.deepEqual(res.solidworks, { found: true, path: swCand, source: 'detected' });
    assert.deepEqual(res.bambustudio, { found: false, path: '', source: 'missing' });
    res = detectApps({ settings: {}, env: {}, platform: 'linux', candidates: { solidworks: [], bambustudio: [] }, scanRegistry: false });
    assert.deepEqual(res, {
      solidworks: { found: false, path: '', source: 'missing' },
      bambustudio: { found: false, path: '', source: 'missing' },
    });
  } finally {
    cleanDir(dir);
  }
});

test('detectApps：Windows 注册表/开始菜单探测（注入 execFileSync，失败静默）', { skip: process.platform !== 'win32' }, () => {
  const dir = makeTempDir('rmm-reg-');
  try {
    const sw = makeExe(dir, 'SLDWORKS.exe');
    const bs = makeExe(dir, 'bambu-studio.exe');
    const fakeExec = () => `"${sw}"\r\n${bs}\r\n${path.join(dir, 'not-exist.exe')}\r\n`;
    const res = detectApps({
      settings: {},
      env: {},
      platform: 'win32',
      candidates: { solidworks: [], bambustudio: [] },
      scanRegistry: true,
      execFileSyncImpl: fakeExec,
    });
    assert.deepEqual(res.solidworks, { found: true, path: sw, source: 'detected' });
    assert.deepEqual(res.bambustudio, { found: true, path: bs, source: 'detected' });
    // PowerShell 失败时静默忽略
    const failed = detectApps({
      settings: {},
      env: {},
      platform: 'win32',
      candidates: { solidworks: [], bambustudio: [] },
      scanRegistry: true,
      execFileSyncImpl: () => {
        throw new Error('powershell unavailable');
      },
    });
    assert.equal(failed.solidworks.found, false);
    assert.equal(failed.bambustudio.found, false);
  } finally {
    cleanDir(dir);
  }
});

test('detectApps：当前机器能找到 D:\\Software 下的 SolidWorks 与 Bambu Studio', (t) => {
  if (process.platform !== 'win32') return t.skip('仅 Windows');
  const sw = 'D:\\Software\\SW\\SOLIDWORKS\\SLDWORKS.exe';
  const bs = 'D:\\Software\\Bambu Studio\\bambu-studio.exe';
  if (!existsSync(sw) && !existsSync(bs)) return t.skip('当前机器没有 D:\\Software 下的示例安装');
  const res = detectApps({ settings: {}, env: process.env, platform: 'win32' });
  if (existsSync(sw)) {
    assert.equal(res.solidworks.found, true);
    assert.equal(res.solidworks.path, sw);
  }
  if (existsSync(bs)) {
    assert.equal(res.bambustudio.found, true);
    assert.equal(res.bambustudio.path, bs);
  }
});

test('commonCandidates：扫描 C–H 盘与 LOCALAPPDATA', () => {
  const sw = commonCandidates('solidworks', { platform: 'win32', env: { LOCALAPPDATA: 'C:\\Users\\u\\AppData\\Local' } });
  for (const drive of ['C', 'D', 'E', 'F', 'G', 'H']) {
    assert.ok(sw.includes(`${drive}:\\Program Files\\SOLIDWORKS Corp\\SOLIDWORKS\\SLDWORKS.exe`));
    assert.ok(sw.includes(`${drive}:\\Software\\SW\\SOLIDWORKS\\SLDWORKS.exe`));
  }
  const bs = commonCandidates('bambustudio', { platform: 'win32', env: { LOCALAPPDATA: 'C:\\Users\\u\\AppData\\Local' } });
  assert.ok(bs.includes('D:\\Program Files\\Bambu Studio\\bambu-studio.exe'));
  assert.ok(bs.includes('D:\\Software\\Bambu Studio\\bambu-studio.exe'));
  assert.ok(bs.some((p) => p.includes('AppData\\Local\\Programs\\Bambu Studio\\bambu-studio.exe')));
  assert.deepEqual(commonCandidates('unknown', { platform: 'win32' }), []);
});

test('launchTarget：通过设置路径启动 SolidWorks，spawn(exe,[],{detached,stdio:ignore}) + unref', () => {
  const dir = makeTempDir('rmm-launch2-');
  try {
    const exe = makeExe(dir, 'SLDWORKS.exe');
    const spawn = fakeSpawn();
    const result = launchTarget({
      target: 'solidworks',
      settings: { solidworksPath: exe },
      platform: 'win32',
      spawnImpl: spawn,
      detectAppsImpl: () => {
        throw new Error('不应调用自动探测');
      },
    });
    assert.equal(result.ok, true);
    assert.equal(result.target, 'solidworks');
    assert.equal(result.path, exe);
    assert.match(result.message, /SolidWorks/);
    assert.equal(spawn.calls.length, 1);
    assert.equal(spawn.calls[0].cmd, exe);
    assert.deepEqual(spawn.calls[0].args, []);
    assert.deepEqual(spawn.calls[0].opts, { detached: true, stdio: 'ignore' });
    assert.equal(spawn.calls.unrefCount, 1);
    // 子进程异步 error 只记录日志
    const logger = memoryLogger();
    const spawn2 = fakeSpawn();
    launchTarget({ target: 'bambustudio', settings: { bambuStudioPath: exe }, platform: 'win32', spawnImpl: spawn2, logger });
    spawn2.calls[0].child.handlers.error(new Error('spawn ENOENT'));
    assert.ok(logger.lines.some((l) => l.includes('[WARN]') && l.includes('Bambu Studio')));
  } finally {
    cleanDir(dir);
  }
});

test('launchTarget：设置路径无效时回退自动探测；找不到返回中文错误', () => {
  const dir = makeTempDir('rmm-launch3-');
  try {
    const exe = makeExe(dir, 'bambu-studio.exe');
    const spawn = fakeSpawn();
    let detectArgs = null;
    const result = launchTarget({
      target: 'bambustudio',
      settings: { bambuStudioPath: path.join(dir, 'missing.exe') },
      platform: 'win32',
      spawnImpl: spawn,
      detectAppsImpl: (args) => {
        detectArgs = args;
        return { solidworks: { found: false, path: '', source: 'missing' }, bambustudio: { found: true, path: exe, source: 'detected' } };
      },
    });
    assert.equal(result.ok, true);
    assert.equal(result.path, exe);
    assert.equal(spawn.calls[0].cmd, exe);
    assert.equal(detectArgs.settings.bambuStudioPath, path.join(dir, 'missing.exe'));

    assert.throws(
      () =>
        launchTarget({
          target: 'solidworks',
          settings: {},
          platform: 'win32',
          spawnImpl: fakeSpawn(),
          detectAppsImpl: () => ({ solidworks: { found: false, path: '', source: 'missing' }, bambustudio: { found: false, path: '', source: 'missing' } }),
        }),
      (err) => err instanceof Error && /未找到 SolidWorks/.test(err.message),
    );
    assert.throws(
      () => launchTarget({ target: 'unknown-app', spawnImpl: fakeSpawn() }),
      /不支持的启动目标/,
    );
    // 探测抛错也不应崩溃，转为未找到
    assert.throws(
      () =>
        launchTarget({
          target: 'bambustudio',
          settings: {},
          platform: 'win32',
          spawnImpl: fakeSpawn(),
          detectAppsImpl: () => {
            throw new Error('registry boom');
          },
        }),
      /未找到 Bambu Studio/,
    );
  } finally {
    cleanDir(dir);
  }
});

test('launchTarget("forum")：仅 http(s)，按平台选择 cmd start / open / xdg-open', () => {
  const url = 'https://bbs.robomaster.com/forum';
  // Windows
  const spawnWin = fakeSpawn();
  const winResult = launchTarget({ target: 'forum', settings: { forumUrl: url }, platform: 'win32', spawnImpl: spawnWin });
  assert.equal(winResult.ok, true);
  assert.equal(winResult.target, 'forum');
  assert.equal(spawnWin.calls[0].cmd, 'cmd');
  assert.deepEqual(spawnWin.calls[0].args, ['/c', 'start', '', url]);
  assert.equal(spawnWin.calls[0].opts.detached, true);
  assert.equal(spawnWin.calls[0].opts.stdio, 'ignore');
  assert.equal(spawnWin.calls.unrefCount, 1);

  // macOS
  const spawnMac = fakeSpawn();
  launchTarget({ target: 'forum', settings: { forumUrl: url }, platform: 'darwin', spawnImpl: spawnMac });
  assert.equal(spawnMac.calls[0].cmd, 'open');
  assert.deepEqual(spawnMac.calls[0].args, [url]);

  // Linux
  const spawnLinux = fakeSpawn();
  launchTarget({ target: 'forum', settings: { forumUrl: 'http://example.com' }, platform: 'linux', spawnImpl: spawnLinux });
  assert.equal(spawnLinux.calls[0].cmd, 'xdg-open');
  assert.deepEqual(spawnLinux.calls[0].args, ['http://example.com']);

  // 非法/缺失 URL
  for (const bad of ['', 'javascript:alert(1)', 'ftp://example.com', 'not a url']) {
    assert.throws(
      () => launchTarget({ target: 'forum', settings: { forumUrl: bad }, platform: 'win32', spawnImpl: fakeSpawn() }),
      /论坛地址|未配置论坛地址/,
      `应该拒绝：${bad}`,
    );
  }
  // spawn 抛同步异常时转为中文 Error
  assert.throws(
    () =>
      launchTarget({
        target: 'forum',
        settings: { forumUrl: url },
        platform: 'win32',
        spawnImpl: () => {
          throw new Error('spawn failed');
        },
      }),
    /无法打开浏览器/,
  );
  // 子进程无 unref/on 也不崩溃
  const result = launchTarget({ target: 'forum', settings: { forumUrl: url }, platform: 'win32', spawnImpl: () => ({}) });
  assert.equal(result.ok, true);
});

test('launchTarget：spawn 失败转为中文错误', () => {
  const dir = makeTempDir('rmm-launch4-');
  try {
    const exe = makeExe(dir, 'SLDWORKS.exe');
    assert.throws(
      () =>
        launchTarget({
          target: 'solidworks',
          settings: { solidworksPath: exe },
          platform: 'win32',
          spawnImpl: () => {
            throw new Error('EACCES');
          },
        }),
      /启动 SolidWorks 失败/,
    );
  } finally {
    cleanDir(dir);
  }
});
