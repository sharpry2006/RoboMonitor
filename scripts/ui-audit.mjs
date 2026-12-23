#!/usr/bin/env node
/**
 * 轻量 UI 审计（零依赖，通过 Chrome DevTools Protocol）：
 *  - 打开本地 RoboMonitor 的指定路由
 *  - 收集控制台错误、未捕获异常、CSP/资源加载错误
 *  - 可切换主题并截图
 *
 * 用法（需要本机已启动 local 服务）：
 *   node scripts/ui-audit.mjs --base http://127.0.0.1:8787 --routes dashboard,vehicles,finance --out docs/screenshots --theme dark
 * 可选：--chrome "C:\Program Files\Google\Chrome\Application\chrome.exe" --width 1480 --height 1100 --port 9333
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 1) {
    const key = argv[i];
    if (!key.startsWith('--')) continue;
    const name = key.slice(2);
    const next = argv[i + 1];
    if (next === undefined || next.startsWith('--')) out[name] = true;
    else { out[name] = next; i += 1; }
  }
  return out;
}

const args = parseArgs(process.argv.slice(2));
const base = String(args.base || 'http://127.0.0.1:8787').replace(/\/$/, '');
const routes = String(args.routes || 'dashboard').split(',').map((r) => r.trim()).filter(Boolean);
const width = Number(args.width || 1480);
const height = Number(args.height || 1100);
const theme = args.theme ? String(args.theme) : '';
const outDir = resolve(String(args.out || 'docs/screenshots'));
const prefix = args.prefix !== undefined ? String(args.prefix) : '';
const port = Number(args.port || 9333);
const chrome = String(args.chrome || (existsSync('C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe')
  ? 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'
  : 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

if (!existsSync(chrome)) {
  console.error(`找不到 Chrome/Edge：${chrome}`);
  process.exit(2);
}
mkdirSync(outDir, { recursive: true });
const profile = mkdtempSync(join(tmpdir(), 'rm-audit-'));
const proc = spawn(chrome, [
  '--headless=new', '--disable-gpu', '--hide-scrollbars', '--no-sandbox',
  '--force-prefers-reduced-motion', '--no-first-run', '--no-default-browser-check',
  `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`,
  `--window-size=${width},${height}`, 'about:blank',
], { stdio: 'ignore' });

async function waitForDevtools() {
  for (let i = 0; i < 80; i += 1) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/list`);
      if (res.ok) {
        const list = await res.json();
        const page = list.find((t) => t.type === 'page');
        if (page) return page;
      }
    } catch (_) {}
    await sleep(150);
  }
  throw new Error('Chrome DevTools 端口未就绪');
}

let ws;
let originalTheme = null;
try {
  const page = await waitForDevtools();
  ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolveOpen, rejectOpen) => {
    ws.addEventListener('open', resolveOpen, { once: true });
    ws.addEventListener('error', () => rejectOpen(new Error('WebSocket 连接失败')), { once: true });
  });
  let seq = 0;
  const pending = new Map();
  let problems = [];
  const send = (method, params = {}) => new Promise((resolveSend, rejectSend) => {
    const id = ++seq;
    pending.set(id, { resolve: resolveSend, reject: rejectSend });
    ws.send(JSON.stringify({ id, method, params }));
  });
  ws.addEventListener('message', (event) => {
    const msg = JSON.parse(event.data);
    if (msg.id) {
      const entry = pending.get(msg.id);
      if (!entry) return;
      pending.delete(msg.id);
      if (msg.error) entry.reject(new Error(`${msg.error.message}`));
      else entry.resolve(msg.result);
      return;
    }
    if (msg.method === 'Runtime.exceptionThrown') {
      const d = msg.params.exceptionDetails;
      problems.push(`异常: ${d.exception?.description || d.text}`);
    } else if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
      problems.push(`console.error: ${msg.params.args.map((a) => a.value ?? a.description ?? '').join(' ')}`);
    } else if (msg.method === 'Log.entryAdded' && msg.params.entry.level === 'error') {
      const e = msg.params.entry;
      if (!/favicon\.ico/.test(e.url || '') && !/favicon\.ico/.test(e.text || '')) problems.push(`日志: ${e.text}${e.url ? ` (${e.url})` : ''}`);
    }
  });

  await send('Page.enable');
  await send('Runtime.enable');
  await send('Log.enable');
  await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
  if (theme) {
    // 主题是 localSettings 的一部分；审计时临时写入，结束后恢复。
    const before = await fetch(`${base}/api/local-settings`).then((r) => r.json());
    originalTheme = before.settings?.theme || before.localSettings?.theme || 'system';
    await fetch(`${base}/api/local-settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ theme }),
    });
  }
  await send('Page.navigate', { url: `${base}/#/dashboard` });
  await sleep(2200);

  const evalJSON = async (expression) => {
    const res = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    try { return JSON.parse(res.result?.value || 'null'); } catch (_) { return null; }
  };

  let failed = false;
  for (const route of routes) {
    problems = [];
    const prev = (await evalJSON(`JSON.stringify({ title: document.title, hash: location.hash })`)) || {};
    await send('Page.navigate', { url: `${base}/#/${route}` });
    // 等待 SPA 完成路由切换与异步渲染（标题随当前路由更新），避免截到上一页
    for (let i = 0; i < 60; i += 1) {
      await sleep(120);
      const now = await evalJSON(`JSON.stringify({ hash: location.hash, title: document.title, page: !!document.querySelector('.page'), boot: !!document.querySelector('.boot-splash') })`);
      if (!now || now.boot || now.hash !== `#/${route}`) continue;
      if (now.title && now.title !== prev.title) break;
      if (i > 20) break;
    }
    await sleep(700);
    const info = await send('Runtime.evaluate', {
      expression: `JSON.stringify({title: document.title, theme: document.documentElement.dataset.theme, page: !!document.querySelector('.page'), error: document.querySelector('.error-banner')?.innerText || '', scroll: document.getElementById('content')?.scrollHeight || 0, overflow: Math.max(0, document.documentElement.scrollWidth - window.innerWidth)})`,
      returnByValue: true,
    });
    let meta = {};
    try { meta = JSON.parse(info.result.value); } catch (_) {}
    const shot = await send('Page.captureScreenshot', { format: 'png', fromSurface: true });
    const safeRoute = route.replace(/[^a-z0-9_-]+/gi, '-');
    const file = join(outDir, `${prefix ? `${prefix}-` : ''}${safeRoute}${theme ? `-${theme}` : ''}.png`);
    writeFileSync(file, Buffer.from(shot.data, 'base64'));
    const ok = meta.page && !meta.error && problems.length === 0 && !(meta.overflow > 1);
    if (!ok) failed = true;
    console.log(`${ok ? 'OK ' : 'ERR'} ${route.padEnd(14)} title=${meta.title || '?'} theme=${meta.theme || '?'} scroll=${meta.scroll || 0} overflow=${meta.overflow || 0} -> ${file}`);
    if (meta.error) console.log(`    页面错误：${meta.error}`);
    for (const p of problems) console.log(`    ${p}`);
  }
  ws.close();
  if (failed) process.exitCode = 1;
} finally {
  if (theme && originalTheme) {
    try {
      await fetch(`${base}/api/local-settings`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ theme: originalTheme }),
      });
    } catch (_) {}
  }
  try { proc.kill(); } catch (_) {}
  await sleep(300);
  try { rmSync(profile, { recursive: true, force: true }); } catch (_) {}
}
