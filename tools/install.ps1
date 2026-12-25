<#
.SYNOPSIS
  安装 gh-desktop-cn 汉化补丁（不改动 GitHub Desktop 安装目录）。
.DESCRIPTION
  1. 定位 GitHub Desktop 的 Squirrel 启动器（升级后路径不变）
  2. 把补丁复制到 %LOCALAPPDATA%\gh-desktop-cn\patch
  3. 写入 config.json 与静默启动器 launch.vbs / launch.cmd
  4. 可选：把桌面快捷方式指向启动器，并备份原始快捷方式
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
  [string]$DictUrl = 'https://api.github.com/repos/yy123qiuqiu/gh-desktop-cn/contents/dict/zh-CN.json?ref=main',
  [switch]$NoShortcut
)

$ErrorActionPreference = 'Stop'
$Root  = Split-Path -Parent $PSScriptRoot
$Data  = Join-Path $env:LOCALAPPDATA 'gh-desktop-cn'
$Patch = Join-Path $Data 'patch'

function Find-Desktop {
  $c = @(
    (Join-Path $env:LOCALAPPDATA 'GitHubDesktop\GitHubDesktop.exe'),
    'C:\Program Files\GitHub Desktop\GitHubDesktop.exe',
    'C:\Program Files (x86)\GitHub Desktop\GitHubDesktop.exe'
  )
  foreach ($p in $c) { if (Test-Path -LiteralPath $p -PathType Leaf) { return $p } }
  return $null
}

if (-not $DesktopExe) { $DesktopExe = Find-Desktop }
if (-not $DesktopExe -or -not (Test-Path -LiteralPath $DesktopExe -PathType Leaf)) {
  Write-Host '未找到 GitHub Desktop。请先用 -DesktopExe 指定主程序路径，或安装 GitHub Desktop 后重试。' -ForegroundColor Yellow
  Write-Host '注意：补丁不会替你安装客户端，也不会修改 app.asar。'
  exit 2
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

$config = [ordered]@{
  enabled            = $true
  dictUrl            = $DictUrl
  dictFallbackUrls   = $fallbacks
  checkIntervalHours = 6
  logLevel           = 'warn'
  desktopExe         = $DesktopExe
  installedAt        = (Get-Date).ToString('o')
  patchVersion       = '0.1.0'
}
$config | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath (Join-Path $Data 'config.json') -Encoding UTF8

$hook = Join-Path $Patch 'src\main-hook.js'
$vbsPath = Join-Path $Data 'launch.vbs'
# VBS 用 ASCII 环境与 ASCII 友好路径，避免非 ASCII 路径编码问题
$vbs = @"
Option Explicit
Dim sh, env, hook, exe
Set sh = CreateObject("WScript.Shell")
Set env = sh.Environment("Process")
hook = sh.ExpandEnvironmentStrings("%LOCALAPPDATA%\gh-desktop-cn\patch\src\main-hook.js")
env("NODE_OPTIONS") = "--require=" & hook
exe = sh.ExpandEnvironmentStrings("%LOCALAPPDATA%\gh-desktop-cn\desktop-exe.txt")
Dim f, txt
Set f = CreateObject("Scripting.FileSystemObject")
txt = f.OpenTextFile(exe, 1, False, -1).ReadAll
sh.Run """" & Trim(txt) & """", 1, False
"@
Set-Content -LiteralPath $vbsPath -Value $vbs -Encoding ASCII
Set-Content -LiteralPath (Join-Path $Data 'desktop-exe.txt') -Value $DesktopExe -Encoding Unicode

$cmd = @"
@echo off
set "NODE_OPTIONS=--require=%LOCALAPPDATA%\gh-desktop-cn\patch\src\main-hook.js"
start "" "%DesktopExe%"
"@ -replace '%DesktopExe%', $DesktopExe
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
Write-Host ("  客户端   : " + $DesktopExe)
Write-Host ''
Write-Host '请先完全退出 GitHub Desktop，再从桌面快捷方式或 launch.vbs 启动。'
Write-Host '日志在 %LOCALAPPDATA%\gh-desktop-cn\hook.log，词典缓存 dict-cache.json。'
