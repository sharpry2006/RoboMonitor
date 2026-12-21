#!/usr/bin/env node
/**
 * 端到端集成验证（零依赖、不碰真实数据/打印机）：
 *  - 启动临时 server 模式同步服务 + 临时 local 模式应用（独立数据目录与随机端口）
 *  - 本地种子数据推送到服务器；第二设备推送后本地拉取
 *  - 本地修改 / 删除（tombstone）再同步到服务器
 *  - 本地备份下载、远端备份、server 模式根路径 JSON 与 /api/bot/query 鉴权
 * 用法：node scripts/integration-sync.mjs
 */
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, existsSync, readdirSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const token = 'integration-test-token-0123456789abcdef';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const check = (name, pass, detail = '') => {
  results.push({ name, pass });
  console.log(`${pass ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
};

async function freePort() {
  return new Promise((resolvePort, reject) => {
    const srv = createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolvePort(port));
    });
  });
}

async function request(url, { method = 'GET', body, auth } = {}) {
  const headers = { Accept: 'application/json' };
  if (auth) headers.Authorization = `Bearer ${auth}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch (_) {}
  return { status: res.status, json, text, contentType: res.headers.get('content-type') || '' };
}

async function waitHealthy(base, timeoutMs = 15000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try {
      const res = await fetch(`${base}/api/health`);
      if (res.ok) return await res.json();
    } catch (_) {}
    await sleep(180);
  }
  throw new Error(`服务未在 ${timeoutMs}ms 内就绪：${base}`);
}

function cleanEnv() {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (/^RM_/.test(key) || ['PORT', 'HOST', 'NODE_ENV'].includes(key)) delete env[key];
  }
  return env;
}

async function stopChild(child) {
  if (!child || child.exitCode !== null) return;
  child.kill();
  for (let i = 0; i < 30 && child.exitCode === null; i += 1) await sleep(100);
  if (child.exitCode === null) {
    try { child.kill('SIGKILL'); } catch (_) {}
  }
}

const rootDir = mkdtempSync(join(tmpdir(), 'rm-integration-'));
const serverData = join(rootDir, 'server-data');
const localData = join(rootDir, 'local-data');
const localBambu = join(localData, 'bambu-empty');
mkdirSync(serverData, { recursive: true });
mkdirSync(localBambu, { recursive: true });
const serverPort = await freePort();
const localPort = await freePort();
const serverBase = `http://127.0.0.1:${serverPort}`;
const localBase = `http://127.0.0.1:${localPort}`;
let serverLog = '';
let localLog = '';
let serverProc;
let localProc;

try {
  serverProc = spawn(process.execPath, ['src/server.mjs', '--mode=server', '--port', String(serverPort), '--host', '127.0.0.1'], {
    cwd: repoRoot,
    env: {
      ...cleanEnv(),
      RM_SYNC_TOKEN: token,
      RM_DATA_DIR: serverData,
      RM_BACKUP_INTERVAL_MIN: '0',
      RM_BACKUP_KEEP: '5',
      RM_TZ: 'Asia/Shanghai',
      TZ: 'Asia/Shanghai',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  serverProc.stdout.on('data', (d) => { serverLog += d.toString(); });
  serverProc.stderr.on('data', (d) => { serverLog += d.toString(); });
  localProc = spawn(process.execPath, ['src/server.mjs', '--mode=local', '--port', String(localPort), '--host', '127.0.0.1'], {
    cwd: repoRoot,
    env: {
      ...cleanEnv(),
      RM_DATA_DIR: localData,
      RM_BAMBU_DATA_DIR: localBambu,
      RM_BAMBU_MQTT: '0',
      RM_BAMBU_AUTO_IMPORT: '0',
      RM_BACKUP_INTERVAL_MIN: '0',
      RM_TZ: 'Asia/Shanghai',
      TZ: 'Asia/Shanghai',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  localProc.stdout.on('data', (d) => { localLog += d.toString(); });
  localProc.stderr.on('data', (d) => { localLog += d.toString(); });

  const serverHealth = await waitHealthy(serverBase);
  const localHealth = await waitHealthy(localBase);
  check('server 模式启动且为无界面服务', serverHealth.mode === 'server', `mode=${serverHealth.mode}`);
  check('local 模式启动', localHealth.mode === 'local', `mode=${localHealth.mode}`);

  const root = await request(`${serverBase}/`);
  check('server 根路径只返回 JSON（不托管前端）', root.status === 200 && root.contentType.includes('application/json') && root.json?.mode === 'server' && !/<html/i.test(root.text));

  const noAuth = await request(`${serverBase}/api/sync/pull?since=0`);
  check('server 同步接口未带令牌返回 401', noAuth.status === 401, `status=${noAuth.status}`);

  const localBoot = await request(`${localBase}/api/bootstrap`);
  const seedCount = Object.values(localBoot.json.collections).reduce((n, list) => n + list.length, 0);
  check('local 首启生成示例数据', localBoot.status === 200 && seedCount >= 70, `records=${seedCount}`);

  const cfg = await request(`${localBase}/api/local-settings`, {
    method: 'PUT',
    body: { syncServerUrl: serverBase, syncToken: token, autoSync: false, syncIntervalSec: 60 },
  });
  check('保存同步配置（localSettings）', cfg.status === 200 && cfg.json?.settings?.syncServerUrl === serverBase);

  const firstSync = await request(`${localBase}/api/sync/now`, { method: 'POST', body: {} });
  const r1 = firstSync.json?.result || {};
  check('首次手动同步：本地种子推送到服务器', firstSync.status === 200 && r1.ok === true && r1.pushed === seedCount, `pushed=${r1.pushed}/${seedCount} pulled=${r1.pulled}`);

  const serverPull = await request(`${serverBase}/api/sync/pull?since=0&limit=500`, { auth: token });
  const serverRecords = serverPull.json?.records || [];
  check('服务器可按游标拉取全部记录', serverPull.status === 200 && serverRecords.length === seedCount, `records=${serverRecords.length}`);

  const localStatus = await request(`${localBase}/api/sync/status`);
  check('同步后本地待推送归零且记录成功', localStatus.json?.status?.lastOk === true && localStatus.json?.status?.pending === 0, `pending=${localStatus.json?.status?.pending}`);

  // 第二台设备向服务器写入一条新记录；本地再同步应拉取到。
  const remoteId = 'prj-integration-second-device';
  const remoteNow = new Date().toISOString();
  const remotePush = await request(`${serverBase}/api/sync/push`, {
    method: 'POST',
    auth: token,
    body: {
      clientId: 'dev-integration-second-device',
      records: [{
        collection: 'projects', id: remoteId,
        data: { id: remoteId, name: '集成测试项目（第二设备）', ownerId: 'mem-zhou', status: '进行中', progress: 12, budget: 1000, spent: 100, dueDate: '2027-03-01', description: '' },
        updatedAt: remoteNow, deleted: false,
      }],
    },
  });
  check('第二设备推送新项目被服务器接受', remotePush.json?.results?.[0]?.accepted === true, `accepted=${remotePush.json?.results?.[0]?.accepted}`);

  const secondSync = await request(`${localBase}/api/sync/now`, { method: 'POST', body: {} });
  const r2 = secondSync.json?.result || {};
  const localAfterPull = await request(`${localBase}/api/bootstrap`);
  const pulledProject = localAfterPull.json?.collections?.projects?.find((p) => p.id === remoteId);
  check('本地同步拉取到第二设备的项目', r2.ok === true && pulledProject?.name === '集成测试项目（第二设备）', `pulled=${r2.pulled}`);

  // 本地修改后推送
  const edited = { ...pulledProject, name: '集成测试项目（本地修改）', progress: 55 };
  const localEdit = await request(`${localBase}/api/records/projects/${encodeURIComponent(remoteId)}`, { method: 'PUT', body: edited });
  const thirdSync = await request(`${localBase}/api/sync/now`, { method: 'POST', body: {} });
  const serverPull2 = await request(`${serverBase}/api/sync/pull?since=0&limit=2000`, { auth: token });
  const remoteAfterEdit = serverPull2.json?.records?.find((r) => r.collection === 'projects' && r.id === remoteId);
  check('本地修改同步回服务器', localEdit.status === 200 && thirdSync.json?.result?.ok === true && remoteAfterEdit?.data?.name === '集成测试项目（本地修改）' && remoteAfterEdit?.data?.progress === 55);

  // 本地删除（tombstone）后同步
  const localDelete = await request(`${localBase}/api/records/projects/${encodeURIComponent(remoteId)}`, { method: 'DELETE' });
  const fourthSync = await request(`${localBase}/api/sync/now`, { method: 'POST', body: {} });
  const serverPull3 = await request(`${serverBase}/api/sync/pull?since=0&limit=2000`, { auth: token });
  const remoteDeleted = serverPull3.json?.records?.find((r) => r.collection === 'projects' && r.id === remoteId);
  check('本地删除以 tombstone 传播到服务器', localDelete.status === 200 && fourthSync.json?.result?.ok === true && remoteDeleted?.deleted === true);

  // 备份
  const localBackup = await request(`${localBase}/api/backup`, { method: 'POST', body: {} });
  const backupFile = localBackup.json?.backup?.file;
  const localBackups = await request(`${localBase}/api/backups`);
  let backupDownloadStatus = 0;
  if (backupFile) {
    const dl = await fetch(`${localBase}/api/backups/${encodeURIComponent(backupFile)}`);
    backupDownloadStatus = dl.status;
    const buf = Buffer.from(await dl.arrayBuffer());
    check('本地 VACUUM INTO 备份可下载', localBackup.status === 200 && backupDownloadStatus === 200 && buf.length > 4096 && buf.subarray(0, 15).toString() === 'SQLite format 3', `bytes=${buf.length}`);
  } else {
    check('本地 VACUUM INTO 备份可下载', false, '没有返回备份文件');
  }
  check('本地备份列表包含新备份', Array.isArray(localBackups.json?.backups) && localBackups.json.backups.some((b) => b.file === backupFile));

  const remoteBackup = await request(`${localBase}/api/sync/backup`, { method: 'POST', body: {} });
  const serverBackups = await request(`${serverBase}/api/backups`, { auth: token });
  check('通过本地设置触发远端服务器备份', remoteBackup.status === 200 && remoteBackup.json?.ok === true && Array.isArray(serverBackups.json?.backups) && serverBackups.json.backups.length >= 1, `remote=${remoteBackup.json?.backup?.file || remoteBackup.json?.error || ''}`);

  // 机器人查询与鉴权
  const bot = await request(`${serverBase}/api/bot/query`, { method: 'POST', auth: token, body: { text: '/rm 进度', user: 'integration', channel: 'group' } });
  check('server 模式 QQ 查询返回总览', bot.status === 200 && bot.json?.ok === true && bot.json?.intent === 'progress' && typeof bot.json?.reply === 'string' && bot.json.reply.includes('总进度：'), `intent=${bot.json?.intent}`);
  const botNoAuth = await request(`${serverBase}/api/bot/query`, { method: 'POST', body: { text: '/rm 打印' } });
  check('server 模式 QQ 查询未带令牌返回 401', botNoAuth.status === 401, `status=${botNoAuth.status}`);

  const serverAfter = await request(`${serverBase}/api/health`);
  check('集成测试结束时两个服务仍健康', serverAfter.json?.ok === true && (await request(`${localBase}/api/health`)).json?.ok === true);
} catch (error) {
  console.error('集成测试异常：', error?.stack || error);
  if (serverLog) console.error('--- server log ---\n' + serverLog.split('\n').slice(-20).join('\n'));
  if (localLog) console.error('--- local log ---\n' + localLog.split('\n').slice(-20).join('\n'));
  process.exitCode = 1;
} finally {
  await stopChild(localProc);
  await stopChild(serverProc);
  await sleep(250);
  try { rmSync(rootDir, { recursive: true, force: true }); } catch (_) {}
}

const failed = results.filter((r) => !r.pass).length;
console.log(`\n${results.length - failed}/${results.length} 项通过`);
if (failed) process.exitCode = 1;
