<#
.SYNOPSIS
  安装 gh-desktop-cn 汉化补丁（不改动 GitHub Desktop 安装目录）。
.DESCRIPTION
  1. 定位 GitHub Desktop 主程序（优先 Squirrel app-<版本> 目录内，升级后自动认新版本）
  2. 把 src/ 与 dict/ 复制到 %LOCALAPPDATA%\gh-desktop-cn\patch
  3. 写 config.json、client-version.txt 与静默启动器 launch.vbs / launch.cmd
  4. 可选：把桌面快捷方式指向启动器，并备份原始快捷方式
  启动器做三件事：清除会干扰 Electron 的环境变量、带 --remote-debugging-port 启动客户端、
  延迟拉起 src/injector.mjs 守护注入器。
.PARAMETER DesktopExe
  GitHub Desktop 主程序绝对路径；不填则自动查找。
.PARAMETER DictUrl
  远程词典地址。默认走 api.github.com（国内网络更稳定）；若填 api.github.com 的
  contents 地址，安装器会自动生成 raw / jsDelivr 两个备用源。
.PARAMETER NoShortcut
  不修改桌面快捷方式，只生成启动器。
#>
param(
  [string]$DesktopExe = '',
  [string]$NodeExe = '',
  [string]$DictUrl = 'https://api.github.com/repos/yy123qiuqiu/gh-desktop-cn/contents/dict/zh-CN.json?ref=main',
  [int]$DebugPort = 9222,
  [switch]$NoShortcut
)

$ErrorActionPreference = 'Stop'
$Root  = Split-Path -Parent $PSScriptRoot
$Data  = Join-Path $env:LOCALAPPDATA 'gh-desktop-cn'
$Patch = Join-Path $Data 'patch'

function Find-Desktop {
  # 真正的主程序在 app-<版本> 子目录；外层同名文件是 Squirrel 更新启动器。
  $base = Join-Path $env:LOCALAPPDATA 'GitHubDesktop'
  if (Test-Path -LiteralPath $base) {
    $apps = Get-ChildItem -LiteralPath $base -Directory -Filter 'app-*' -ErrorAction SilentlyContinue |
            Where-Object { Test-Path -LiteralPath (Join-Path $_.FullName 'GitHubDesktop.exe') } |
            Sort-Object { [version]($_.Name -replace '^app-', '') } -Descending
    if ($apps) { return (Join-Path $apps[0].FullName 'GitHubDesktop.exe') }
  }
  $c = @(
    (Join-Path $env:LOCALAPPDATA 'GitHubDesktop\GitHubDesktop.exe'),
    'C:\Program Files\GitHub Desktop\GitHubDesktop.exe',
    'C:\Program Files (x86)\GitHub Desktop\GitHubDesktop.exe'
  )
  foreach ($p in $c) { if (Test-Path -LiteralPath $p -PathType Leaf) { return $p } }
  return $null
}

function Find-Node {
  $cmd = Get-Command node -ErrorAction SilentlyContinue
  if ($cmd) { return $cmd.Source }
  $c = @('C:\Program Files\nodejs\node.exe', (Join-Path $env:LOCALAPPDATA 'Programs\nodejs\node.exe'))
  foreach ($p in $c) { if (Test-Path -LiteralPath $p -PathType Leaf) { return $p } }
  return $null
}

if (-not $DesktopExe) { $DesktopExe = Find-Desktop }
if (-not $DesktopExe -or -not (Test-Path -LiteralPath $DesktopExe -PathType Leaf)) {
  Write-Host '未找到 GitHub Desktop。请先用 -DesktopExe 指定主程序路径，或安装 GitHub Desktop 后重试。' -ForegroundColor Yellow
  Write-Host '注意：补丁不会替你安装客户端，也不会修改 app.asar。'
  exit 2
}
if (-not $NodeExe) { $NodeExe = Find-Node }
if (-not $NodeExe -or -not (Test-Path -LiteralPath $NodeExe -PathType Leaf)) {
  Write-Host '未找到 Node.js 20+。请安装 Node.js 或用 -NodeExe 指定 node.exe 路径。' -ForegroundColor Yellow
  Write-Host '注入器是独立守护进程，需要 Node 20+（内置 WebSocket），运行客户端本身不需要 Node。'
  exit 3
}

New-Item -ItemType Directory -Force -Path $Patch | Out-Null
foreach ($d in @('src', 'dict')) {
  $dest = Join-Path $Patch $d
  if (Test-Path -LiteralPath $dest) { Remove-Item -LiteralPath $dest -Recurse -Force }
  Copy-Item -LiteralPath (Join-Path $Root $d) -Destination $dest -Recurse -Force
}
Copy-Item -LiteralPath (Join-Path $Root 'LICENSE') -Destination (Join-Path $Patch 'LICENSE') -Force -ErrorAction SilentlyContinue

$fallbacks = @()
$m = [regex]::Match($DictUrl, 'api\.github\.com/repos/([^/]+)/([^/]+)/contents/')
if ($m.Success) {
  $o = $m.Groups[1].Value
  $r = $m.Groups[2].Value
  $fallbacks = @(
    "https://raw.githubusercontent.com/$o/$r/main/dict/zh-CN.json",
    "https://cdn.jsdelivr.net/gh/$o/$r@main/dict/zh-CN.json"
  )
}

$version = '0'
$vm = [regex]::Match($DesktopExe, 'app-(\d+\.\d+\.\d+)')
if ($vm.Success) { $version = $vm.Groups[1].Value }

$config = [ordered]@{
  enabled            = $true
  debugPort          = $DebugPort
  dictUrl            = $DictUrl
  dictFallbackUrls   = $fallbacks
  checkIntervalHours = 6
  logLevel           = 'info'
  desktopExe         = $DesktopExe
  nodeExe            = $NodeExe
  installedAt        = (Get-Date).ToString('o')
  patchVersion       = '0.2.0'
}
[System.IO.File]::WriteAllText((Join-Path $Data 'config.json'),
  ($config | ConvertTo-Json -Depth 4), (New-Object System.Text.UTF8Encoding($false)))
Set-Content -LiteralPath (Join-Path $Data 'client-version.txt') -Value $version -Encoding ASCII

$injector = Join-Path $Patch 'src\injector.mjs'
$vbsPath = Join-Path $Data 'launch.vbs'
# VBS 用 ASCII 编码与 ASCII 友好路径，避免非 ASCII 路径的编码问题
$nonAscii = @($DesktopExe, $NodeExe, $injector, $Data) | Where-Object { $_ -match '[^\x00-\x7F]' }
if ($nonAscii) { Write-Host '警告：路径含非 ASCII 字符，launch.vbs 可能无法正确读取，建议改用 -DesktopExe 指定 ASCII 路径。' -ForegroundColor Yellow }

$vbs = @"
Option Explicit
On Error Resume Next
Dim sh, env, nodeExe, injector, clientExe
Set sh = CreateObject("WScript.Shell")
Set env = sh.Environment("Process")
env.Remove("ELECTRON_RUN_AS_NODE")
env.Remove("NODE_OPTIONS")
env("GH_DESKTOP_CN_DATA") = "$Data"
clientExe = "$DesktopExe"
nodeExe = "$NodeExe"
injector = "$injector"
sh.Run """" & clientExe & """ --remote-debugging-port=$DebugPort", 1, False
WScript.Sleep 3000
sh.Run """" & nodeExe & """ """ & injector & """", 0, False
"@
Set-Content -LiteralPath $vbsPath -Value $vbs -Encoding ASCII

$cmd = @"
@echo off
set "ELECTRON_RUN_AS_NODE="
set "NODE_OPTIONS="
set "GH_DESKTOP_CN_DATA=$Data"
start "" "$DesktopExe" --remote-debugging-port=$DebugPort
timeout /t 3 /nobreak >nul
start "" /B "$NodeExe" "$injector"
"@
Set-Content -LiteralPath (Join-Path $Data 'launch.cmd') -Value $cmd -Encoding ASCII

if (-not $NoShortcut) {
  $shortcut = Join-Path ([Environment]::GetFolderPath('Desktop')) 'GitHub Desktop.lnk'
  if (Test-Path -LiteralPath $shortcut) {
    Copy-Item -LiteralPath $shortcut -Destination (Join-Path $Data 'GitHub Desktop.lnk.bak') -Force
  }
  try {
    $shell = New-Object -ComObject WScript.Shell
    $lnk = $shell.CreateShortcut($shortcut)
    $lnk.TargetPath = Join-Path $env:WINDIR 'System32\wscript.exe'
    $lnk.Arguments = '"' + $vbsPath + '"'
    $lnk.WorkingDirectory = $Data
    $lnk.Description = 'GitHub Desktop 中文补丁启动器'
    $lnk.IconLocation = "$DesktopExe,0"
    $lnk.Save()
    Write-Host ("快捷方式已更新: " + $shortcut)
  } catch {
    Write-Host ("快捷方式修改失败，可手动运行 launch.vbs: " + $_.Exception.Message) -ForegroundColor Yellow
  }
}

Write-Host ''
Write-Host '安装完成。' -ForegroundColor Green
Write-Host ("  补丁目录 : " + $Patch)
Write-Host ("  启动器   : " + $vbsPath)
Write-Host ("  配置     : " + (Join-Path $Data 'config.json'))
Write-Host ("  词典     : " + $DictUrl)
Write-Host ("  客户端   : " + $DesktopExe + " (版本 " + $version + ")")
Write-Host ("  注入器   : " + $injector)
Write-Host ''
Write-Host '请先完全退出 GitHub Desktop，再从桌面快捷方式或 launch.vbs 启动。'
Write-Host '日志在 %LOCALAPPDATA%\gh-desktop-cn\injector.log，词典缓存 dict-cache.json。'
