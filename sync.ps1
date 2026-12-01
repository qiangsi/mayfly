param(
  [string]$Msg = "update"
)

$ErrorActionPreference = "Stop"
Set-Location -LiteralPath $PSScriptRoot

node tests/e2e.mjs
if ($LASTEXITCODE -ne 0) { Write-Host "测试失败，已中止推送" -ForegroundColor Red; exit 1 }

$changes = git status --porcelain
if (-not $changes) { Write-Host "没有变更" -ForegroundColor Yellow; exit 0 }

git add -A
git commit -m $Msg
git push origin main

Write-Host "已推送: $Msg" -ForegroundColor Green
