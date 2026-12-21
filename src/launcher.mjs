/**
 * src/launcher.mjs — 本机应用自动探测与快捷启动（仅 local 模式使用）。
 *
 * 检测顺序（契约 §7）：
 *   1. 本地设置显式路径（文件存在才用）
 *   2. 环境变量（RM_SOLIDWORKS_PATH / RM_BAMBU_STUDIO_PATH）
 *   3. 常见安装位置（扫描 C–H: 盘与 %LOCALAPPDATA%）
 *   4. Windows 注册表卸载项 / 开始菜单 .lnk（尽力而为，失败静默忽略）
 */
import { existsSync, statSync } from 'node:fs';
import { execFileSync, spawn } from 'node:child_process';
import path from 'node:path';
import { isPlainObject } from './util.mjs';

export const APP_LABELS = Object.freeze({ solidworks: 'SolidWorks', bambustudio: 'Bambu Studio' });
export const LAUNCH_TARGETS = Object.freeze(['solidworks', 'bambustudio', 'forum']);

const APP_SPECS = {
  solidworks: {
    settingKey: 'solidworksPath',
    envKey: 'RM_SOLIDWORKS_PATH',
    exeName: 'SLDWORKS.exe',
    candidates: (root) => [
      `${root}Program Files\\SOLIDWORKS Corp\\SOLIDWORKS\\SLDWORKS.exe`,
      `${root}Software\\SW\\SOLIDWORKS\\SLDWORKS.exe`,
      `${root}Program Files (x86)\\SOLIDWORKS Corp\\SOLIDWORKS\\SLDWORKS.exe`,
      `${root}SOLIDWORKS Corp\\SOLIDWORKS\\SLDWORKS.exe`,
    ],
  },
  bambustudio: {
    settingKey: 'bambuStudioPath',
    envKey: 'RM_BAMBU_STUDIO_PATH',
    exeName: 'bambu-studio.exe',
    candidates: (root) => [
      `${root}Program Files\\Bambu Studio\\bambu-studio.exe`,
      `${root}Software\\Bambu Studio\\bambu-studio.exe`,
      `${root}Program Files (x86)\\Bambu Studio\\bambu-studio.exe`,
      `${root}Bambu Studio\\bambu-studio.exe`,
    ],
  },
};

const REGISTRY_SCRIPT = `
$ErrorActionPreference = 'SilentlyContinue'
$out = New-Object System.Collections.Generic.List[string]
$keys = @(
  'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*',
  'HKLM:\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*',
  'HKCU:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*'
)
foreach ($k in $keys) {
  Get-ItemProperty $k | Where-Object { $_.DisplayName -match 'SOLIDWORKS|Bambu Studio' } | ForEach-Object {
    if ($_.DisplayIcon) { $out.Add(($_.DisplayIcon -replace ',\\d+$','')) }
    if ($_.InstallLocation) { $out.Add($_.InstallLocation) }
  }
}
$dirs = @("$env:ProgramData\\Microsoft\\Windows\\Start Menu\\Programs", "$env:APPDATA\\Microsoft\\Windows\\Start Menu\\Programs")
$shell = New-Object -ComObject WScript.Shell
foreach ($d in $dirs) {
  Get-ChildItem -Path $d -Recurse -Filter *.lnk -ErrorAction SilentlyContinue | Where-Object { $_.Name -match 'SOLIDWORKS|Bambu Studio' } | ForEach-Object {
    $s = $shell.CreateShortcut($_.FullName)
    if ($s.TargetPath) { $out.Add($s.TargetPath) }
  }
}
$out | Select-Object -Unique
`.trim();

function isFile(filePath) {
  try {
    return Boolean(filePath) && existsSync(filePath) && statSync(filePath).isFile();
  } catch {
    return false;
  }
}

/** 生成某目标在常见安装位置的候选路径。 */
export function commonCandidates(target, { platform = process.platform, env = process.env } = {}) {
  const spec = APP_SPECS[target];
  if (!spec) return [];
  const out = [];
  if (platform === 'win32') {
    const drives = ['C', 'D', 'E', 'F', 'G', 'H'];
    for (const drive of drives) {
      out.push(...spec.candidates(`${drive}:\\`));
    }
    const localAppData = env.LOCALAPPDATA || env.LocalAppData || '';
    if (target === 'bambustudio' && localAppData) {
      out.push(path.join(localAppData, 'Programs', 'Bambu Studio', 'bambu-studio.exe'));
    }
    const programFiles = env.ProgramFiles || env.PROGRAMFILES || '';
    if (programFiles) {
      out.push(path.join(programFiles, 'SOLIDWORKS Corp', 'SOLIDWORKS', 'SLDWORKS.exe'));
      out.push(path.join(programFiles, 'Bambu Studio', 'bambu-studio.exe'));
    }
  } else if (platform === 'darwin') {
    const home = env.HOME || '';
    if (target === 'bambustudio') {
      out.push('/Applications/BambuStudio.app/Contents/MacOS/BambuStudio');
      if (home) out.push(path.join(home, 'Applications/BambuStudio.app/Contents/MacOS/BambuStudio'));
    }
  } else {
    if (target === 'bambustudio') {
      out.push('/usr/bin/bambu-studio', '/usr/local/bin/bambu-studio', '/opt/bambu-studio/bambu-studio');
    }
  }
  return out;
}

function normalizeCandidateLists(candidates) {
  if (Array.isArray(candidates)) return { solidworks: candidates, bambustudio: candidates };
  if (isPlainObject(candidates)) {
    return {
      solidworks: Array.isArray(candidates.solidworks) ? candidates.solidworks : [],
      bambustudio: Array.isArray(candidates.bambustudio) ? candidates.bambustudio : [],
    };
  }
  return null;
}

/** 通过一次 PowerShell 查询注册表卸载项与开始菜单快捷方式；失败静默返回空。 */
export function detectWindowsRegistryCandidates({ env = process.env, timeoutMs = 3000, execFileSyncImpl = execFileSync } = {}) {
  const empty = { solidworks: [], bambustudio: [] };
  if (process.platform !== 'win32') return empty;
  let stdout = '';
  try {
    stdout = execFileSyncImpl(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', REGISTRY_SCRIPT],
      { encoding: 'utf8', timeout: timeoutMs, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'], env },
    );
  } catch {
    return empty;
  }
  const out = { solidworks: [], bambustudio: [] };
  const lines = String(stdout || '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  for (const raw of lines) {
    let target = null;
    if (/bambu[- ]?studio/i.test(raw)) target = 'bambustudio';
    else if (/sldworks|solidworks/i.test(raw)) target = 'solidworks';
    if (!target) continue;
    let candidate = raw.replace(/^"|"$/g, '');
    const exeName = APP_SPECS[target].exeName;
    if (!/\.exe$/i.test(candidate)) candidate = path.join(candidate, exeName);
    if (isFile(candidate)) out[target].push(candidate);
  }
  out.solidworks = [...new Set(out.solidworks)];
  out.bambustudio = [...new Set(out.bambustudio)];
  return out;
}

/**
 * 自动探测 SolidWorks / Bambu Studio。
 * @param {object} opts
 * @param {object} [opts.settings] 本地设置（含 solidworksPath / bambuStudioPath）
 * @param {object} [opts.env]
 * @param {string} [opts.platform]
 * @param {string[]|{solidworks?:string[],bambustudio?:string[]}} [opts.candidates] 覆盖常见安装位置（测试用）
 * @param {string[]|{solidworks?:string[],bambustudio?:string[]}} [opts.extraCandidates] 追加候选路径
 * @param {boolean} [opts.scanRegistry=true] 是否允许 PowerShell 注册表探测
 * @returns {{solidworks:{found:boolean,path:string,source:string}, bambustudio:{found:boolean,path:string,source:string}}}
 */
export function detectApps({
  settings = {},
  env = process.env,
  platform = process.platform,
  candidates = null,
  extraCandidates = null,
  scanRegistry = true,
  execFileSyncImpl = execFileSync,
} = {}) {
  const override = normalizeCandidateLists(candidates);
  const extra = normalizeCandidateLists(extraCandidates) || { solidworks: [], bambustudio: [] };
  const result = {};
  let registry = null;
  const missing = [];

  for (const target of ['solidworks', 'bambustudio']) {
    const spec = APP_SPECS[target];
    const settingPath = typeof settings?.[spec.settingKey] === 'string' ? settings[spec.settingKey].trim() : '';
    if (settingPath && isFile(settingPath)) {
      result[target] = { found: true, path: settingPath, source: 'settings' };
      continue;
    }
    const envPath = typeof env?.[spec.envKey] === 'string' ? env[spec.envKey].trim() : '';
    if (envPath && isFile(envPath)) {
      result[target] = { found: true, path: envPath, source: 'env' };
      continue;
    }
    const base = override ? override[target] : commonCandidates(target, { platform, env });
    const list = [...(base || []), ...extra[target]];
    const foundPath = list.find((candidate) => isFile(candidate));
    if (foundPath) {
      result[target] = { found: true, path: foundPath, source: 'detected' };
      continue;
    }
    missing.push(target);
  }

  if (missing.length > 0 && scanRegistry && platform === 'win32') {
    registry = detectWindowsRegistryCandidates({ env, execFileSyncImpl });
    for (const target of missing) {
      const foundPath = (registry[target] || []).find((candidate) => isFile(candidate));
      if (foundPath) result[target] = { found: true, path: foundPath, source: 'detected' };
    }
  }

  for (const target of ['solidworks', 'bambustudio']) {
    if (!result[target]) result[target] = { found: false, path: '', source: 'missing' };
  }
  return {
    solidworks: result.solidworks,
    bambustudio: result.bambustudio,
  };
}

/**
 * 启动目标：solidworks / bambustudio / forum。
 * 成功返回 {ok:true, target, message[, path]}；失败抛 Error（中文可读信息，server 层转 400）。
 */
export function launchTarget({
  target,
  settings = {},
  platform = process.platform,
  env = process.env,
  spawnImpl = spawn,
  detectAppsImpl = detectApps,
  logger = null,
} = {}) {
  const t = String(target ?? '').trim().toLowerCase();
  if (!LAUNCH_TARGETS.includes(t)) {
    throw new Error('不支持的启动目标，仅支持 solidworks、bambustudio、forum');
  }

  if (t === 'forum') {
    const rawUrl = typeof settings.forumUrl === 'string' ? settings.forumUrl.trim() : '';
    if (!rawUrl) throw new Error('未配置论坛地址，请先在本地设置中填写 http(s) 链接');
    let parsed;
    try {
      parsed = new URL(rawUrl);
    } catch {
      throw new Error('论坛地址必须是 http 或 https 链接');
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new Error('论坛地址必须是 http 或 https 链接');
    }
    let command;
    let args;
    if (platform === 'win32') {
      command = 'cmd';
      args = ['/c', 'start', '', rawUrl];
    } else if (platform === 'darwin') {
      command = 'open';
      args = [rawUrl];
    } else {
      command = 'xdg-open';
      args = [rawUrl];
    }
    try {
      const child = spawnImpl(command, args, { detached: true, stdio: 'ignore', windowsHide: true });
      if (child && typeof child.on === 'function') {
        child.on('error', (err) => logger?.warn(`打开论坛失败：${err?.message || err}`));
      }
      if (child && typeof child.unref === 'function') child.unref();
    } catch (err) {
      throw new Error(`无法打开浏览器：${err?.message || '启动进程失败'}`);
    }
    return { ok: true, target: 'forum', message: '已打开 RoboMaster 论坛' };
  }

  const spec = APP_SPECS[t];
  const label = APP_LABELS[t];
  let exe = '';
  const settingPath = typeof settings?.[spec.settingKey] === 'string' ? settings[spec.settingKey].trim() : '';
  if (settingPath && isFile(settingPath)) {
    exe = settingPath;
  } else {
    let apps = null;
    try {
      apps = detectAppsImpl({ settings, env, platform });
    } catch {
      apps = null;
    }
    const detected = apps && apps[t];
    if (detected && detected.found && detected.path && isFile(detected.path)) exe = detected.path;
  }
  if (!exe) {
    throw new Error(`未找到 ${label} 的安装路径，请在本地设置中手动指定，或先执行自动检测`);
  }
  try {
    const child = spawnImpl(exe, [], { detached: true, stdio: 'ignore' });
    if (child && typeof child.on === 'function') {
      child.on('error', (err) => logger?.warn(`启动 ${label} 失败：${err?.message || err}`));
    }
    if (child && typeof child.unref === 'function') child.unref();
  } catch (err) {
    throw new Error(`启动 ${label} 失败：${err?.message || '进程创建失败'}`);
  }
  return { ok: true, target: t, path: exe, message: `已启动 ${label}` };
}
