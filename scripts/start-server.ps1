<#
  RoboMonitor · 同步服务模式（无界面，不托管前端）
  生产环境推荐使用 Docker Compose；此脚本适合在 Windows 上快速试跑。
  示例：
    $env:RM_SYNC_TOKEN = '请替换为长随机令牌'
    powershell -ExecutionPolicy Bypass -File scripts\start-server.ps1 -Port 8787
#>
[CmdletBinding()]
param(
  [int]$Port = 8787,
  [string]$BindHost = '0.0.0.0',
  [string]$Token = $env:RM_SYNC_TOKEN
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

if (-not $Token) {
  Write-Host ''
  Write-Host '  需要同步令牌。请先设置环境变量 RM_SYNC_TOKEN，或传入 -Token 参数：' -ForegroundColor Yellow
  Write-Host "    `$env:RM_SYNC_TOKEN = '足够长的随机令牌'" -ForegroundColor DarkGray
  Write-Host '    powershell -ExecutionPolicy Bypass -File scripts\start-server.ps1' -ForegroundColor DarkGray
  Write-Host ''
  exit 1
}

$env:RM_SYNC_TOKEN = $Token
$cmd = Get-Command node -ErrorAction SilentlyContinue
if (-not $cmd) {
  Write-Host '  未找到 Node.js 24+，请先安装。' -ForegroundColor Red
  exit 1
}

Write-Host ''
Write-Host '  RoboMonitor · 同步服务（无界面）' -ForegroundColor Cyan
Write-Host "  监听地址  http://${BindHost}:$Port" -ForegroundColor White
Write-Host '  本服务只提供同步、数据更新与备份；前端与 3D 渲染仍在本地运行。' -ForegroundColor DarkGray
Write-Host ''
& $cmd.Source src/server.mjs --mode=server --port $Port --host $BindHost
