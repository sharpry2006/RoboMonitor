<#
  RoboMonitor · 本地模式启动器
  - 只监听 127.0.0.1；界面、SQLite、打印机采集、快捷启动全部在本机运行
  - 启动后自动打开默认浏览器（可用 -NoBrowser 关闭）
  - 示例：powershell -ExecutionPolicy Bypass -File scripts\start-local.ps1 -Port 8787
#>
[CmdletBinding()]
param(
  [int]$Port = 8787,
  [switch]$NoBrowser
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

$node = $null
$cmd = Get-Command node -ErrorAction SilentlyContinue
if ($cmd) { $node = $cmd.Source }
if (-not $node) {
  $bundled = Join-Path $env:USERPROFILE '.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\node\bin\node.exe'
  if (Test-Path $bundled) { $node = $bundled }
}
if (-not $node) {
  Write-Host ''
  Write-Host '  未找到 Node.js。请安装 Node.js 24 或更高版本后重试：' -ForegroundColor Red
  Write-Host '  https://nodejs.org/' -ForegroundColor DarkGray
  Write-Host ''
  exit 1
}

$version = (& $node -v).Trim()
$major = 0
if ($version -match '^v(\d+)') { $major = [int]$Matches[1] }
if ($major -lt 24) {
  Write-Host ''
  Write-Host "  当前 Node.js 版本为 $version，需要 24 或更高版本（内置 node:sqlite）。" -ForegroundColor Red
  Write-Host ''
  exit 1
}

$baseUrl = "http://127.0.0.1:$Port"
$pageUrl = "$baseUrl/#/dashboard"
$job = $null

if (-not $NoBrowser) {
  $job = Start-Job -ScriptBlock {
    param($Base, $Page)
    for ($i = 0; $i -lt 60; $i += 1) {
      try {
        $res = Invoke-WebRequest -Uri "$Base/api/health" -UseBasicParsing -TimeoutSec 1
        if ($res.StatusCode -eq 200) { break }
      } catch { }
      Start-Sleep -Milliseconds 500
    }
    Start-Process $Page
  } -ArgumentList $baseUrl, $pageUrl
}

Write-Host ''
Write-Host '  RoboMonitor · 本地模式' -ForegroundColor Cyan
Write-Host "  界面地址  $pageUrl" -ForegroundColor White
Write-Host "  数据目录  $(Join-Path $root 'data')" -ForegroundColor DarkGray
Write-Host "  Node.js   $version ($node)" -ForegroundColor DarkGray
Write-Host '  按 Ctrl+C 停止服务（会先关闭打印机连接与同步定时器）' -ForegroundColor DarkGray
Write-Host ''

try {
  & $node src/server.mjs --mode=local --port $Port
} finally {
  if ($job) {
    Stop-Job $job -ErrorAction SilentlyContinue
    Remove-Job $job -Force -ErrorAction SilentlyContinue
  }
}
