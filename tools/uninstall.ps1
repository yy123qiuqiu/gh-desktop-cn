<#
.SYNOPSIS
  卸载 gh-desktop-cn 补丁，恢复原始快捷方式。
  不会卸载 GitHub Desktop，也不会删除词典缓存（便于以后重装）。
#>
$ErrorActionPreference = 'Continue'
$Data = Join-Path $env:LOCALAPPDATA 'gh-desktop-cn'
$shortcut = Join-Path ([Environment]::GetFolderPath('Desktop')) 'GitHub Desktop.lnk'
$backup = Join-Path $Data 'GitHub Desktop.lnk.bak'

if (Test-Path -LiteralPath $backup) {
  Copy-Item -LiteralPath $backup -Destination $shortcut -Force
  Write-Host '已恢复原始桌面快捷方式。'
} elseif (Test-Path -LiteralPath $shortcut) {
  # 无备份时不猜测原目标，仅提示用户
  Write-Host '未找到快捷方式备份，未改动现有快捷方式。' -ForegroundColor Yellow
}

foreach ($f in @('launch.vbs', 'launch.cmd', 'desktop-exe.txt', 'config.json')) {
  $p = Join-Path $Data $f
  if (Test-Path -LiteralPath $p) { Remove-Item -LiteralPath $p -Force }
}
$patch = Join-Path $Data 'patch'
if (Test-Path -LiteralPath $patch) { Remove-Item -LiteralPath $patch -Recurse -Force }

Write-Host '补丁已移除。请完全退出并重新打开 GitHub Desktop，界面将恢复英文。'
Write-Host ("词典缓存与日志保留在: " + $Data)
