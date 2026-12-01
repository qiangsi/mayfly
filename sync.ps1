param(
  [string]$Msg = "update"
)

$ErrorActionPreference = "Stop"
Set-Location -LiteralPath $PSScriptRoot

node tests/e2e.mjs
if ($LASTEXITCODE -ne 0) {
  Write-Host "测试未通过，已中止" -ForegroundColor Red
  exit 1
}

$changes = git status --porcelain
if (-not $changes) {
  Write-Host "没有变更" -ForegroundColor Yellow
  exit 0
}

git add -A
git commit -m $Msg
if ($LASTEXITCODE -ne 0) {
  Write-Host "提交失败" -ForegroundColor Red
  exit 1
}

# 国内直连 GitHub 常被重置，探测本地代理后带上推送
$proxy = $null
foreach ($port in 7890, 7897, 10809, 1080, 10808) {
  try {
    $c = New-Object Net.Sockets.TcpClient
    $c.Connect("127.0.0.1", $port)
    $c.Close()
    $proxy = "http://127.0.0.1:$port"
    break
  } catch {}
}

if ($proxy) {
  git -c "http.proxy=$proxy" push origin main
} else {
  git push origin main
}

if ($LASTEXITCODE -eq 0) {
  Write-Host "已推送: $Msg" -ForegroundColor Green
} else {
  Write-Host "推送失败，请检查网络" -ForegroundColor Red
  exit 1
}
