/** 测试共享辅助：临时目录、环境、HTTP 请求、静态站点夹具。 */
import http from 'node:http';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

export function makeTempDir(prefix = 'rmm-test-') {
  return mkdtempSync(path.join(tmpdir(), prefix));
}

export function cleanDir(dir) {
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch {
    /* ignore */
  }
}

export const quietLogger = {
  lines: [],
  debug() {},
  info() {},
  warn() {},
  error() {},
};

export function memoryLogger() {
  const lines = [];
  return {
    lines,
    debug: (m) => lines.push(`[DEBUG] ${m}`),
    info: (m) => lines.push(`[INFO] ${m}`),
    warn: (m) => lines.push(`[WARN] ${m}`),
    error: (m) => lines.push(`[ERROR] ${m}`),
  };
}

/** 干净的 RM_* 环境（不继承外部 RM_ 变量，避免测试读到真实配置/令牌）。 */
export function cleanEnv(overrides = {}) {
  const env = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (key.startsWith('RM_')) continue;
    env[key] = value;
  }
  return { ...env, RM_TZ: 'Asia/Shanghai', ...overrides };
}

/** 生成一个最小静态站点，返回 webDir。 */
export function createWebFixture(rootDir) {
  const webDir = path.join(rootDir, 'web');
  mkdirSync(path.join(webDir, 'css'), { recursive: true });
  mkdirSync(path.join(webDir, 'js'), { recursive: true });
  mkdirSync(path.join(webDir, 'assets'), { recursive: true });
  writeFileSync(
    path.join(webDir, 'index.html'),
    '<!doctype html><html lang="zh-CN"><head><link rel="icon" href="/assets/favicon.svg"><link rel="stylesheet" href="/css/app.css"><link rel="manifest" href="/manifest.webmanifest"></head><body><div id="app">RM Monitor</div><script src="/js/app.js"></script></body></html>',
  );
  writeFileSync(path.join(webDir, 'css', 'app.css'), `.app{color:#fff}\n${'.grid{display:grid}\n'.repeat(120)}`);
  writeFileSync(path.join(webDir, 'js', 'app.js'), `export const boot = true;\n${'// padding line for gzip threshold\n'.repeat(80)}`);
  writeFileSync(path.join(webDir, 'assets', 'favicon.svg'), '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><circle cx="5" cy="5" r="4"/></svg>');
  writeFileSync(path.join(webDir, 'assets', 'logo.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]));
  writeFileSync(path.join(webDir, 'manifest.webmanifest'), JSON.stringify({ name: 'RoboMonitor', short_name: 'RM', start_url: '/', display: 'standalone' }));
  return webDir;
}

export async function httpJson(baseUrl, method, pathname, { body, token, headers = {} } = {}) {
  const h = { ...headers };
  if (body !== undefined) h['Content-Type'] = 'application/json';
  if (token) h.Authorization = `Bearer ${token}`;
  const response = await fetch(`${baseUrl}${pathname}`, {
    method,
    headers: h,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  return { status: response.status, ok: response.ok, json, text, headers: response.headers };
}

/** 直接发送原始 HTTP 请求（避免 fetch 对 ../ 做 URL 规范化）。 */
export function rawRequest(port, { method = 'GET', path: requestPath = '/', headers = {}, body = null, host = '127.0.0.1' } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host, port, path: requestPath, method, headers }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => {
        const buf = Buffer.concat(chunks);
        resolve({ status: res.statusCode, headers: res.headers, body: buf, text: buf.toString('utf8') });
      });
    });
    req.on('error', reject);
    if (body !== null) req.write(body);
    req.end();
  });
}

/** 启动一个临时 HTTP 服务（测试用 fake server）；返回 {url, port, close, requests}。 */
export async function startFakeServer(handler, { host = '127.0.0.1' } = {}) {
  const requests = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      let json = null;
      try {
        json = raw ? JSON.parse(raw) : null;
      } catch {
        json = null;
      }
      const entry = { method: req.method, url: req.url, headers: req.headers, json, raw };
      requests.push(entry);
      Promise.resolve(handler(entry, res)).catch((err) => {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: String(err?.message || err) }));
      });
    });
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, host, resolve);
  });
  const port = server.address().port;
  return {
    url: `http://${host}:${port}`,
    port,
    requests,
    async close() {
      await new Promise((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections?.();
      });
    },
  };
}

export function sendFakeJson(res, status, payload, extraHeaders = {}) {
  const body = Buffer.from(JSON.stringify(payload), 'utf8');
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': body.length, ...extraHeaders });
  res.end(body);
}
