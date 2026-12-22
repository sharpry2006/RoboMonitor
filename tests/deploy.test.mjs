import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const read = (rel) => readFileSync(path.join(ROOT, rel), 'utf8');

test('package.json：ESM、Node 24+、零 npm 依赖、node --test', () => {
  const pkg = JSON.parse(read('package.json'));
  assert.equal(pkg.type, 'module');
  assert.equal(pkg.private, true);
  assert.equal(pkg.name, 'robomonitor');
  assert.match(pkg.description, /^RoboMonitor · /);
  assert.match(pkg.version, /^\d+\.\d+\.\d+$/);
  assert.ok(pkg.engines && /24/.test(String(pkg.engines.node)), 'engines.node 应要求 Node 24+');
  assert.equal(pkg.dependencies, undefined);
  assert.equal(pkg.devDependencies, undefined);
  assert.equal(pkg.optionalDependencies, undefined);
  assert.equal(pkg.scripts.test, 'node --test');
  assert.ok(pkg.scripts.start.includes('src/server.mjs'));
});

test('源码零第三方依赖：仅 node:* 内置模块与相对路径导入', () => {
  const srcDir = path.join(ROOT, 'src');
  const files = readdirSync(srcDir).filter((f) => f.endsWith('.mjs')).sort();
  assert.ok(files.length >= 10);
  const allowed = new Set([
    'src/util.mjs', 'src/config.mjs', 'src/db.mjs', 'src/domain.mjs', 'src/seed.mjs',
    'src/sync.mjs', 'src/bot.mjs', 'src/launcher.mjs', 'src/bambu-mqtt.mjs',
    'src/printers.mjs', 'src/server.mjs', 'src/auth.mjs',
  ]);
  for (const file of files) assert.ok(allowed.has(`src/${file}`), `未预期模块 src/${file}`);
  for (const file of files) {
    const text = read(`src/${file}`);
    const imports = [...text.matchAll(/from\s+['"]([^'"]+)['"]/g)].map((m) => m[1]);
    const dynamic = [...text.matchAll(/import\(\s*['"]([^'"]+)['"]\s*\)/g)].map((m) => m[1]);
    for (const spec of [...imports, ...dynamic]) {
      const ok = spec.startsWith('node:') || spec.startsWith('./') || spec.startsWith('../');
      assert.ok(ok, `src/${file} 导入了非内置依赖：${spec}`);
    }
  }
  // 不使用外部 CDN/在线资源
  for (const file of files) {
    const text = read(`src/${file}`);
    assert.equal(/cdn\.|unpkg\.com|jsdelivr|googleapis/i.test(text), false, `src/${file} 引用了外部 CDN`);
  }
});

test('Dockerfile：node:24-alpine、server 模式环境变量、非 root、健康检查、仅复制 src', () => {
  const text = read('Dockerfile');
  const code = text.split(/\r?\n/).filter((line) => !line.trim().startsWith('#')).join('\n');
  assert.match(text, /^FROM node:24-alpine/m);
  for (const line of [
    /RM_MODE=server/,
    /RM_DATA_DIR=\/data/,
    /PORT=8787/,
    /HOST=0\.0\.0\.0/,
    /NODE_ENV=production/,
    /TZ=Asia\/Shanghai/,
  ]) {
    assert.match(text, line);
  }
  assert.match(text, /COPY package\.json/);
  assert.match(text, /COPY src/);
  assert.equal(/COPY\s+web|COPY\s+\.\s/.test(text), false, '不应复制 web/ 或整个上下文');
  assert.match(text, /USER node/);
  assert.match(text, /VOLUME\s+\[?"?\/data/);
  assert.match(text, /EXPOSE 8787/);
  assert.match(text, /HEALTHCHECK/);
  assert.match(text, /\/api\/health/);
  assert.match(text, /CMD\s+\["node",\s*"src\/server\.mjs"\]/);
  // 零依赖：指令中不需要 npm install（注释可说明“无需 npm install”）
  assert.equal(/npm\s+(install|ci)/.test(code), false);
  // 不含真实密钥
  assert.equal(/RM_SYNC_TOKEN\s*=\s*[A-Za-z0-9_-]{8,}/.test(code), false);
});

test('docker-compose.yml：rm-sync 服务、必填令牌、端口映射、命名卷、内存限制、健康检查', () => {
  const text = read('docker-compose.yml');
  assert.match(text, /^\s{2}rm-sync:\s*$/m);
  assert.match(text, /image:\s*robomonitor-sync:1\.0\.0/);
  assert.match(text, /build:\s*\./);
  assert.match(text, /restart:\s*unless-stopped/);
  assert.match(text, /\$\{RM_PORT:-8787\}:8787/);
  assert.match(text, /RM_SYNC_TOKEN:\s*"\$\{RM_SYNC_TOKEN:\?/);
  for (const key of ['RM_SYNC_TOKEN', 'RM_BOT_TOKEN', 'RM_AI_TOKEN', 'RM_ONEBOT_API_URL', 'RM_ONEBOT_TOKEN', 'RM_ONEBOT_WEBHOOK_TOKEN', 'RM_BACKUP_INTERVAL_MIN', 'RM_BACKUP_KEEP', 'RM_DATA_DIR', 'RM_MODE', 'TZ']) {
    assert.ok(text.includes(key), `compose 缺少 ${key}`);
  }
  assert.match(text, /rm_data:\/data/);
  assert.match(text, /^\s{2}rm_data:\s*$/m);
  assert.match(text, /mem_limit:\s*256m/);
  assert.match(text, /healthcheck:/);
  assert.match(text, /\/api\/health/);
  assert.match(text, /^\s{2}rm-sync:/m);
});

test('.env.example：列出全部部署与本地变量、无真实密钥', () => {
  const text = read('.env.example');
  for (const key of [
    'RM_MODE', 'RM_PORT', 'PORT', 'HOST', 'TZ', 'RM_TZ', 'RM_LOG_LEVEL',
    'RM_DATA_DIR', 'RM_BACKUP_INTERVAL_MIN', 'RM_BACKUP_KEEP',
    'RM_SYNC_TOKEN', 'RM_BOT_TOKEN', 'RM_ONEBOT_API_URL', 'RM_ONEBOT_TOKEN', 'RM_ONEBOT_WEBHOOK_TOKEN',
    'RM_SYNC_SERVER_URL', 'RM_BAMBU_DATA_DIR', 'RM_BAMBU_AUTO_IMPORT', 'RM_BAMBU_MQTT',
    'RM_SOLIDWORKS_PATH', 'RM_BAMBU_STUDIO_PATH', 'RM_FORUM_URL', 'RM_THEME',
  ]) {
    assert.ok(new RegExp(`^#?\\s*${key}=`, 'm').test(text), `.env.example 缺少 ${key}`);
  }
  assert.ok(text.includes('RM_DB_PATH') && text.includes('RM_BACKUP_DIR'), '应说明可选的 DB/备份路径变量');
  assert.match(text, /RM_SYNC_TOKEN=请替换|RM_SYNC_TOKEN=\s*$/m);
  assert.match(text, /access_code/);
  assert.match(text, /app_secret/);
  // 不应出现形似真实令牌的长随机串
  assert.equal(/RM_SYNC_TOKEN=[A-Za-z0-9]{16,}/.test(text), false);
  assert.equal(/RM_ONEBOT_TOKEN=[A-Za-z0-9]{16,}/.test(text), false);
});

test('.dockerignore / .gitignore：排除项符合契约', () => {
  const docker = read('.dockerignore').split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
  for (const expected of ['.git', 'node_modules', 'web', 'data', 'backups', 'tests', 'docs', '*.md', '*.png', '.env']) {
    assert.ok(docker.includes(expected), `.dockerignore 应包含 ${expected}`);
  }
  assert.equal(docker.includes('src'), false, 'src/ 不应被 dockerignore');
  assert.equal(docker.includes('package.json'), false, 'package.json 不应被 dockerignore');
  assert.equal(docker.includes('Dockerfile'), false, 'Dockerfile 不应被 dockerignore');

  const git = read('.gitignore').split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
  for (const expected of ['data/', 'backups/', 'node_modules/', '.env', '*.log', '/screenshots/', '!docs/screenshots/']) {
    assert.ok(git.includes(expected), `.gitignore 应包含 ${expected}`);
  }
  assert.equal(git.includes('web/'), false, 'web/ 是前端源码，不应被忽略');
  assert.equal(git.includes('docs/'), false, 'docs/ 不应整体忽略');
  // 根目录 /screenshots/ 锚定忽略；docs/screenshots 通过否定规则保留
  assert.equal(git.some((l) => l === '/screenshots/'), true);
  assert.equal(git.some((l) => l === '!docs/screenshots/'), true);
});

test('docs/API.md：覆盖全部接口、鉴权与实现说明，且无真实密钥', () => {
  const text = read('docs/API.md');
  const endpoints = [
    '/api/health', '/api/bootstrap', '/api/records/:collection/:id', '/api/local-settings',
    '/api/launch', '/api/local/detect', '/api/printers/refresh', '/api/printers/import-csv',
    '/api/printers/ingest', '/api/export', '/api/backups', '/api/backup', '/api/backups/:file',
    '/api/sync/status', '/api/sync/now', '/api/sync/backup', '/api/sync/push', '/api/sync/pull',
    '/api/bot/query', '/api/bot/onebot',
  ];
  for (const endpoint of endpoints) assert.ok(text.includes(endpoint), `API.md 缺少接口 ${endpoint}`);
  assert.match(text, /RM_SYNC_TOKEN/);
  assert.match(text, /RM_BOT_TOKEN/);
  assert.match(text, /RM_ONEBOT_WEBHOOK_TOKEN/);
  assert.match(text, /604|4 MB|4MB/);
  assert.match(text, /1800/);
  assert.match(text, /access_code/);
  assert.match(text, /loca|local/);
  // 无真实密钥样式的长随机令牌（只允许示例占位）
  assert.equal(/Bearer\s+[A-Za-z0-9_-]{20,}/.test(text), false);
});

test('契约文件与参考项目未被修改/写入：仅检查交付文件存在且测试不读取真实 Bambu 配置', () => {
  // 注意：不读取、不检查参考项目中的任何真实 config.json 内容（只验证测试源码不引用真实密钥文件）
  for (const rel of ['docs/CONTRACT.md', 'docs/API.md', 'Dockerfile', 'docker-compose.yml', '.env.example', '.dockerignore', '.gitignore', 'package.json']) {
    assert.ok(existsSync(path.join(ROOT, rel)), `缺少交付文件 ${rel}`);
  }
  const testDir = path.join(ROOT, 'tests');
  for (const file of readdirSync(testDir).filter((f) => f.endsWith('.mjs'))) {
    if (file === 'deploy.test.mjs') continue; // 本文件自身包含检测用关键字
    const text = readFileSync(path.join(testDir, file), 'utf8');
    const refMarker = `D:${String.fromCharCode(92)}Fishdsh`;
    assert.equal(text.includes(refMarker), false, `${file} 不应引用真实 Bambu 数据目录`);
    assert.equal(/bambu-auto-notify\\\\bambu-auto-notify\\\\data\\\\config\.json/.test(text), false, `${file} 不应读取真实 config.json`);
    assert.equal(text.includes('bambu-auto-notify\\data\\config.json'), false, `${file} 不应读取真实 config.json`);
  }
  // 测试中不存在跳过/占位：测试文件数量充足
  const tests = readdirSync(testDir).filter((f) => f.endsWith('.test.mjs'));
  assert.ok(tests.length >= 10, `测试文件数量不足：${tests.length}`);
});
