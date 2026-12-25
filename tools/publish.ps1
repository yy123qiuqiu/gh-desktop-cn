<#
.SYNOPSIS
  一键把本目录整理成 Git 仓库并发布到 GitHub。
.DESCRIPTION
  需要一枚带 repo 权限的 Personal Access Token（classic 或 fine-grained）。
  脚本不会把 Token 写入 .git/config 或任何仓库文件，仅在 push 时通过临时 HTTP 头传递。
.EXAMPLE
  .\tools\publish.ps1 -Token ghp_xxxxxxxxxxxxxxxxxxxx
#>
param(
  [Parameter(Mandatory = $true)][string]$Token,
  [string]$Repo = 'gh-desktop-cn',
  [switch]$Private
)

$ErrorActionPreference = 'Stop'
$Root = Split-Path -Parent $PSScriptRoot
$headers = @{
  Authorization          = "Bearer $Token"
  Accept                 = 'application/vnd.github+json'
  'User-Agent'           = 'gh-desktop-cn-publish'
  'X-GitHub-Api-Version' = '2022-11-28'
}

Write-Host '检查 GitHub 凭据…'
try { $user = Invoke-RestMethod -Uri 'https://api.github.com/user' -Headers $headers -Method Get }
catch { throw "Token 认证失败：$($_.Exception.Message)" }
$login = $user.login
Write-Host ("已认证为: " + $login)

# 把词典地址里的 OWNER 占位符换成真实用户名，实现「词典热更新」闭环
foreach ($f in @('src\injector.mjs', 'tools\install.ps1', 'README.md')) {
  $p = Join-Path $Root $f
  if (Test-Path -LiteralPath $p) {
    $content = Get-Content -LiteralPath $p -Raw -Encoding UTF8
    if ($content -match 'OWNER') {
      Set-Content -LiteralPath $p -Value ($content -replace 'OWNER', $login) -Encoding UTF8 -NoNewline
    }
  }
}

$exists = $false
try { Invoke-RestMethod -Uri "https://api.github.com/repos/$login/$Repo" -Headers $headers -Method Get | Out-Null; $exists = $true }
catch { $exists = $false }
if (-not $exists) {
  Write-Host ("创建仓库 " + $login + '/' + $Repo + ' …')
  $body = @{
    name        = $Repo
    description = 'GitHub Desktop 中文补丁：CDP 注入 + 远程词典热更新，客户端升级不失效'
    private     = [bool]$Private
    has_issues  = $true
  } | ConvertTo-Json
  Invoke-RestMethod -Uri 'https://api.github.com/user/repos' -Headers $headers -Method Post -Body $body -ContentType 'application/json' | Out-Null
} else {
  Write-Host '远程仓库已存在，将直接推送。'
}

Push-Location $Root
try {
  if (-not (Test-Path -LiteralPath '.git')) { git init | Out-Null }
  if (-not (git config user.email)) { git config user.email "$login@users.noreply.github.com" }
  if (-not (git config user.name)) { git config user.name $login }
  git add -A
  $status = git status --porcelain
  if ($status) { git commit -m 'feat: GitHub Desktop 中文补丁（CDP 注入 + 远程词典热更新）' | Out-Null }
  $null = git remote remove origin 2>$null
  git remote add origin "https://github.com/$login/$Repo.git"
  $branch = (git rev-parse --abbrev-ref HEAD).Trim()
  if ($branch -eq 'HEAD') { git branch -M main; $branch = 'main' }
  $basic = [Convert]::ToBase64String([Text.Encoding]::ASCII.GetBytes("x-access-token:$Token"))
  git -c "http.extraHeader=Authorization: Basic $basic" push -u origin "$branch`:main"
  if ($LASTEXITCODE -ne 0) { throw "git push 失败，退出码 $LASTEXITCODE" }
} finally { Pop-Location }

Write-Host ''
Write-Host '发布完成。' -ForegroundColor Green
Write-Host ("  仓库   : https://github.com/$login/$Repo")
Write-Host ("  词典   : https://api.github.com/repos/$login/$Repo/contents/dict/zh-CN.json?ref=main")
Write-Host ''
Write-Host '以后只改 dict/zh-CN.json 并 push，客户端会在检查周期后自动拉到新词典，无需升级补丁或重装客户端。'
