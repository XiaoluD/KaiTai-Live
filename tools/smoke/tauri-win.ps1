#Requires -Version 5.1
<#
  Windows 真机冒烟：启动真实 exe → 起播测试源 → 换台（可选）→ 截屏 → 读 tick.log 断言。

  用法：
    powershell -ExecutionPolicy Bypass -File tools/smoke/tauri-win.ps1
    powershell -ExecutionPolicy Bypass -File tools/smoke/tauri-win.ps1 -Url "av://lavfi:testsrc2=size=1280x720:rate=25" -OutDir dist\win-smoke

  参数：
    -Exe      要跑的 exe（默认自动找 src-tauri\target\release\小丑鱼.exe / nemo.exe，再找 debug）
    -Url      起播地址（默认 mpv 内置 lavfi testsrc2，不需要网络）
    -SwitchUrl 可选：换台目标（默认再用一次 lavfi，但换一个 pattern：smptebars）
    -OutDir   截图/日志输出目录（默认 dist\win-smoke）
    -WaitSec  起播后观察总秒数（默认 22；换台在 14s 左右）

  判定（全过才算 PASS）：
    1. tick.log 新增行包含：[mpv] 已加载、[mpv] 首帧、[boot] 内嵌播放内核已就绪
    2. 截图存在、平均亮度 > 6（不是全黑）、亮度标准差 > 2（不是纯色块）
    3. 进程能正常结束，结束后无同名残留进程

  说明：脚本把 NEMO_SMOKE_* 写进 %APPDATA%\top.wusi321.nemo\smoke.env（GUI 子系统进程
  从父 shell 继承不到环境变量，main.rs 的 smoke_param 会读这个文件）。
#>
param(
  [string]$Exe = '',
  [string]$Url = 'av://lavfi:testsrc2=size=1280x720:rate=25',
  [string]$SwitchUrl = 'av://lavfi:smptebars=size=1280x720:rate=25',
  [string]$OutDir = '',
  [int]$WaitSec = 22
)

$ErrorActionPreference = 'Stop'
$Root = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
if (-not $OutDir) { $OutDir = Join-Path $Root 'dist\win-smoke' }
New-Item -ItemType Directory -Force -Path $OutDir | Out-Null
Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName System.Windows.Forms

Add-Type @"
using System;
using System.Runtime.InteropServices;
public static class WinSmoke {
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);
  [DllImport("user32.dll")] public static extern bool GetClientRect(IntPtr hWnd, out RECT lpRect);
  [DllImport("user32.dll")] public static extern bool ClientToScreen(IntPtr hWnd, ref POINT lpPoint);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X, Y; }
}
"@

[void][WinSmoke]::SetProcessDPIAware()

function Find-Exe {
  $cands = @()
  foreach ($cfg in @('release','debug')) {
    foreach ($n in @([string]([char]0x5C0F) + [char]0x4E11 + [char]0x9C7C, 'nemo')) {
      $cands += (Join-Path $Root "src-tauri\target\$cfg\$n.exe")
    }
  }
  return ($cands | Where-Object { Test-Path $_ } | Select-Object -First 1)
}
if (-not $Exe) { $Exe = Find-Exe }
if (-not $Exe -or -not (Test-Path $Exe)) { Write-Error "exe not found (build first: cargo build / tauri build --no-bundle)" }
Write-Host "[smoke] exe: $Exe"

# ---- smoke.env ----
$appData = Join-Path $env:APPDATA 'top.wusi321.nemo'
New-Item -ItemType Directory -Force -Path $appData | Out-Null
$smokeEnv = Join-Path $appData 'smoke.env'
@(
  "NEMO_SMOKE_PLAY=$Url"
  'NEMO_SMOKE_PLAY_DELAY=6'
  "NEMO_SMOKE_SWITCH=$SwitchUrl"
  'NEMO_SMOKE_SWITCH_DELAY=14'
) | Set-Content -Path $smokeEnv -Encoding ASCII
Write-Host "[smoke] wrote $smokeEnv"

# ---- tick.log 偏移：只看本次启动新增的行 ----
$tick = Join-Path $appData 'tick.log'
$offset = 0
if (Test-Path $tick) { $offset = (Get-Item $tick).Length }

$proc = Start-Process -FilePath $Exe -PassThru
Write-Host "[smoke] started pid=$($proc.Id)"

function Save-WindowShot([string]$Path) {
  try {
    $proc.Refresh()
    $h = $proc.MainWindowHandle
    if ($h -eq [IntPtr]::Zero) { return $false }
    $rc = New-Object WinSmoke+RECT
    $pt = New-Object WinSmoke+POINT
    [void][WinSmoke]::GetClientRect($h, [ref]$rc)
    $pt.X = 0; $pt.Y = 0
    [void][WinSmoke]::ClientToScreen($h, [ref]$pt)
    $w = [Math]::Max(1, $rc.Right - $rc.Left)
    $hh = [Math]::Max(1, $rc.Bottom - $rc.Top)
    $bmp = New-Object System.Drawing.Bitmap $w, $hh
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.CopyFromScreen($pt.X, $pt.Y, 0, 0, (New-Object System.Drawing.Size $w, $hh))
    $g.Dispose()
    $bmp.Save($Path, [System.Drawing.Imaging.ImageFormat]::Png)
    $bmp.Dispose()
    return $true
  } catch {
    Write-Warning "[smoke] screenshot failed: $($_.Exception.Message)"
    return $false
  }
}

function Get-ShotStats([string]$Path) {
  $bmp = New-Object System.Drawing.Bitmap $Path
  $w = $bmp.Width; $h = $bmp.Height
  # 抽样：每隔 max(1, w/64) 像素取一个点，够快且稳
  $step = [Math]::Max(1, [int]($w / 64))
  $sum = 0.0; $sum2 = 0.0; $n = 0
  for ($y = 0; $y -lt $h; $y += $step) {
    for ($x = 0; $x -lt $w; $x += $step) {
      $c = $bmp.GetPixel($x, $y)
      $l = 0.299 * $c.R + 0.587 * $c.G + 0.114 * $c.B
      $sum += $l; $sum2 += $l * $l; $n++
    }
  }
  $bmp.Dispose()
  if ($n -eq 0) { return @{ mean = 0.0; std = 0.0; w = $w; h = $h } }
  $mean = $sum / $n
  $var = [Math]::Max(0.0, ($sum2 / $n) - ($mean * $mean))
  return @{ mean = $mean; std = [Math]::Sqrt($var); w = $w; h = $h }
}

$shot1 = Join-Path $OutDir 'play-1.png'
$shot2 = Join-Path $OutDir 'play-2.png'
Start-Sleep -Seconds ([Math]::Max(8, [int]($WaitSec * 0.45)))
$ok1 = Save-WindowShot $shot1
Write-Host "[smoke] shot1: $ok1 -> $shot1"
Start-Sleep -Seconds ([Math]::Max(0, $WaitSec - [int]($WaitSec * 0.45)))
$ok2 = Save-WindowShot $shot2
Write-Host "[smoke] shot2: $ok2 -> $shot2"

# ---- 收尾：关进程 ----
try {
  if (-not $proc.HasExited) { $proc.CloseMainWindow() | Out-Null; Start-Sleep -Milliseconds 1500 }
  if (-not $proc.HasExited) { Stop-Process -Id $proc.Id -Force -ErrorAction SilentlyContinue }
} catch { }
Start-Sleep -Milliseconds 500
$leftover = Get-Process | Where-Object { $_.Path -eq $Exe } | Select-Object -First 1
if ($leftover) {
  Write-Warning "[smoke] leftover process pid=$($leftover.Id), stopping"
  Stop-Process -Id $leftover.Id -Force -ErrorAction SilentlyContinue
}

# ---- 读新增日志 ----
$fail = @()
$newLog = ''
if (Test-Path $tick) {
  $fs = [System.IO.File]::Open($tick, 'Open', 'Read', 'ReadWrite')
  [void]$fs.Seek($offset, 'Begin')
  $sr = New-Object System.IO.StreamReader($fs, [System.Text.Encoding]::UTF8)
  $newLog = $sr.ReadToEnd()
  $sr.Close(); $fs.Close()
}
$logOut = Join-Path $OutDir 'tick-new.log'
Set-Content -Path $logOut -Value $newLog -Encoding UTF8
Write-Host "[smoke] tick.log delta -> $logOut ($($newLog.Length) chars)"

$need = @('[mpv] 已加载', '[mpv] 首帧', '[boot] 内嵌播放内核已就绪')
foreach ($k in $need) {
  if ($newLog -notmatch [regex]::Escape($k)) { $fail += "missing log: $k" }
}

foreach ($s in @(@{ p = $shot1; ok = $ok1 }, @{ p = $shot2; ok = $ok2 })) {
  if (-not $s.ok -or -not (Test-Path $s.p)) { $fail += "screenshot missing: $($s.p)"; continue }
  $st = Get-ShotStats $s.p
  Write-Host ("[smoke] {0}: {1}x{2} mean={3:N2} std={4:N2}" -f (Split-Path $s.p -Leaf), $st.w, $st.h, $st.mean, $st.std)
  if ($st.mean -le 6) { $fail += "screenshot too dark: $($s.p) mean=$([Math]::Round($st.mean,2))" }
  if ($st.std -le 2) { $fail += "screenshot looks uniform: $($s.p) std=$([Math]::Round($st.std,2))" }
}
if ($leftover) { $fail += "leftover process after exit" }

if ($fail.Count -gt 0) {
  Write-Host '[smoke] FAIL:'
  $fail | ForEach-Object { Write-Host "  - $_" }
  exit 1
}
Write-Host '[smoke] PASS'
exit 0
