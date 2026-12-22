#!/usr/bin/env node
/**
 * 前端静态检查（零依赖）：
 *  1. 所有 web/js/**\/*.js 通过 `node --check` 语法检查
 *  2. 所有相对 import 指向存在的文件
 *  3. index.html 引用的本地 css / js / assets 均存在
 * 用法：node scripts/check-web.mjs
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const webDir = join(root, 'web');
const jsDir = join(webDir, 'js');
const errors = [];
let jsCount = 0;
let importCount = 0;

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else out.push(full);
  }
  return out;
}

function lineOf(text, index) {
  return text.slice(0, index).split('\n').length;
}

const jsFiles = walk(jsDir).filter((file) => file.endsWith('.js'));
for (const file of jsFiles) {
  jsCount += 1;
  const rel = relative(root, file);
  const check = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' });
  if (check.status !== 0) {
    errors.push(`${rel}: 语法错误\n${(check.stderr || '').trim()}`);
    continue;
  }
  const text = readFileSync(file, 'utf8');
  const re = /(?:from\s+|import\s*\(\s*|import\s+)['"](\.{1,2}\/[^'"]+)['"]/g;
  let match;
  while ((match = re.exec(text))) {
    importCount += 1;
    const target = resolve(dirname(file), match[1]);
    if (!existsSync(target)) {
      errors.push(`${rel}:${lineOf(text, match.index)} 引用的模块不存在：${match[1]}`);
    }
  }
}

const indexText = readFileSync(join(webDir, 'index.html'), 'utf8');
const refRe = /(?:href|src)="(\/[^"#?]+)"/g;
let refMatch;
let refCount = 0;
while ((refMatch = refRe.exec(indexText))) {
  refCount += 1;
  const target = join(webDir, refMatch[1].replace(/^\//, ''));
  if (!existsSync(target)) errors.push(`web/index.html 引用的资源不存在：${refMatch[1]}`);
}

if (errors.length) {
  console.error(`前端检查失败（${errors.length} 项）：`);
  for (const error of errors) console.error(`  - ${error}`);
  process.exit(1);
}
console.log(`前端检查通过：${jsCount} 个 JS 模块语法正常，${importCount} 个相对导入可解析，${refCount} 个 index.html 资源存在。`);
