#!/usr/bin/env node
/**
 * 3D 预览台交互冒烟（CDP，零依赖）：
 *  - 打开 /#/vehicles
 *  - 拖拽旋转并确认 transform / HUD 变化
 *  - 视图按钮（正视）切换
 *  - 通过文件输入导入一张图片，确认 Blob 临时预览与“还原”
 * 运行前需已启动 local 服务：node scripts/ui-smoke.mjs [--base http://127.0.0.1:8787]
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const argv = process.argv.slice(2);
const arg = (name, fallback) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback;
};
const base = arg('base', 'http://127.0.0.1:8787').replace(/\/$/, '');
const port = Number(arg('port', '9343'));
const chrome = arg('chrome', 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe');
const sampleImage = resolve('web/assets/logo.svg');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
if (!existsSync(chrome)) { console.error('找不到 Chrome'); process.exit(2); }
if (!existsSync(sampleImage)) { console.error('找不到测试图片 web/assets/logo.svg'); process.exit(2); }
const profile = mkdtempSync(join(tmpdir(), 'rm-smoke-'));
const proc = spawn(chrome, [
  '--headless=new', '--disable-gpu', '--hide-scrollbars', '--no-sandbox', '--force-prefers-reduced-motion',
  '--no-first-run', '--no-default-browser-check', `--remote-debugging-port=${port}`,
  `--user-data-dir=${profile}`, '--window-size=1480,1100', 'about:blank',
], { stdio: 'ignore' });

const checks = [];
const check = (name, pass, detail = '') => {
  checks.push({ name, pass });
  console.log(`${pass ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
};

try {
  let target = null;
  for (let i = 0; i < 80 && !target; i += 1) {
    try {
      const list = await fetch(`http://127.0.0.1:${port}/json/list`).then((r) => r.json());
      target = list.find((t) => t.type === 'page');
    } catch (_) {}
    if (!target) await sleep(150);
  }
  if (!target) throw new Error('DevTools 端口未就绪');
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((res, rej) => {
    ws.addEventListener('open', res, { once: true });
    ws.addEventListener('error', () => rej(new Error('WebSocket 失败')), { once: true });
  });
  let seq = 0;
  const pending = new Map();
  const errors = [];
  ws.addEventListener('message', (event) => {
    const msg = JSON.parse(event.data);
    if (msg.id) {
      const p = pending.get(msg.id);
      if (!p) return;
      pending.delete(msg.id);
      if (msg.error) p.reject(new Error(msg.error.message)); else p.resolve(msg.result);
    } else if (msg.method === 'Runtime.exceptionThrown') {
      errors.push(msg.params.exceptionDetails.exception?.description || msg.params.exceptionDetails.text);
    } else if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
      errors.push(msg.params.args.map((a) => a.value ?? a.description ?? '').join(' '));
    }
  });
  const send = (method, params = {}) => new Promise((resolveSend, rejectSend) => {
    const id = ++seq;
    pending.set(id, { resolve: resolveSend, reject: rejectSend });
    ws.send(JSON.stringify({ id, method, params }));
  });
  const evalValue = async (expression) => {
    const res = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (res.exceptionDetails) throw new Error(res.exceptionDetails.text);
    return res.result.value;
  };
  await send('Page.enable');
  await send('Runtime.enable');
  await send('DOM.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 1480, height: 1100, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url: `${base}/#/vehicles` });
  await sleep(2400);
  check('车辆页渲染', await evalValue(`!!document.querySelector('#veh-stage .veh-plane img')`));

  const rect = await evalValue(`(() => { const r = document.querySelector('#veh-stage').getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; })()`);
  const before = await evalValue(`document.querySelector('#veh-orbit').style.transform`);
  const startX = Math.round(rect.x + rect.w * 0.5);
  const startY = Math.round(rect.y + rect.h * 0.42);
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: startX, y: startY });
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: startX, y: startY, button: 'left', buttons: 1, clickCount: 1 });
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: startX + 140, y: startY + 45, button: 'left', buttons: 1 });
  await sleep(160);
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: startX + 140, y: startY + 45, button: 'left', buttons: 0, clickCount: 1 });
  await sleep(220);
  const after = await evalValue(`document.querySelector('#veh-orbit').style.transform`);
  const yaw = await evalValue(`document.querySelector('[data-hud-yaw]').textContent`);
  check('拖拽旋转更新 transform', before !== after, `${before} -> ${after}`);
  check('HUD 偏航角更新', yaw !== '-24°', `yaw=${yaw}`);

  await evalValue(`document.querySelector('[data-view="front"]').click()`);
  await sleep(180);
  const front = await evalValue(`document.querySelector('#veh-orbit').style.transform`);
  check('正视按钮复位视角', /rotateX\(0(?:\.0)?deg\) rotateY\(0(?:\.0)?deg\)/.test(front), front);

  const doc = await send('DOM.getDocument', { depth: -1 });
  const node = await send('DOM.querySelector', { nodeId: doc.root.nodeId, selector: '#veh-file' });
  await send('DOM.setFileInputFiles', { nodeId: node.nodeId, files: [sampleImage] });
  await sleep(900);
  const badge = await evalValue(`document.querySelector('[data-preview-badge]').textContent`);
  const src = await evalValue(`document.querySelector('#veh-image').src`);
  const name = await evalValue(`document.querySelector('[data-preview-name]').textContent`);
  check('导入图片切换为临时预览', badge.includes('临时导入') && src.startsWith('blob:'), `${badge} / ${name}`);
  const detail = await evalValue(`document.querySelector('[data-preview-detail]').textContent`);
  check('预览信息显示本地尺寸', /150 × 150 px/.test(detail) && /(KB|B)/.test(detail) && /仅本机内存/.test(detail), detail);
  await evalValue(`document.querySelector('[data-action="remove-preview"]').click()`);
  await sleep(250);
  const badgeAfter = await evalValue(`document.querySelector('[data-preview-badge]').textContent`);
  check('还原内置参考图', badgeAfter === '内置参考图', badgeAfter);
  check('无控制台错误', errors.length === 0, errors.join(' | '));
  ws.close();
} finally {
  try { proc.kill(); } catch (_) {}
  await sleep(300);
  try { rmSync(profile, { recursive: true, force: true }); } catch (_) {}
}
const failed = checks.filter((c) => !c.pass).length;
console.log(`\n${checks.length - failed}/${checks.length} 项通过`);
if (failed) process.exitCode = 1;
