# 打开工作区。不要加调试口参数：Cursor 3.32 生产包见到该参数会立刻退出。
# 日常派发走扩展的 composer 命令，不依赖 9222。Cursor 已在跑时，再启动会在现有实例里打开文件夹。
#
# 用法:
#   powershell -NoProfile -ExecutionPolicy Bypass -File scripts\armada-cursor.ps1 C:\绝对路径\工作区

$ErrorActionPreference = 'Stop'

if ($args.Count -eq 0) {
  Write-Host @"
Armada Windows 启动器
用法:
  powershell -NoProfile -ExecutionPolicy Bypass -File scripts\armada-cursor.ps1 C:\绝对路径\工作区

工作区必须是 Windows 绝对路径，例如 C:\Users\me\proj。
不要给 Cursor 加调试口参数。
"@
  exit 1
}

$candidates = @(
  (Join-Path $env:LOCALAPPDATA 'Programs\cursor\Cursor.exe'),
  (Join-Path $env:ProgramFiles 'Cursor\Cursor.exe')
)
if (${env:ProgramFiles(x86)}) {
  $candidates += (Join-Path ${env:ProgramFiles(x86)} 'Cursor\Cursor.exe')
}

$exe = $candidates | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
if (-not $exe) {
  Write-Error '找不到 Cursor.exe。请确认已安装 Cursor（已试 %LOCALAPPDATA%\Programs\cursor 与 Program Files）。'
  exit 1
}

$ws = $args -join ' '
Write-Host "Armada 启动器"
Write-Host "  Cursor : $exe"
Write-Host "  工作区 : $ws"
Write-Host "启动后约 15 秒，中台控制台左侧应出现本机绿点 + 该工作区。"

& $exe @args
