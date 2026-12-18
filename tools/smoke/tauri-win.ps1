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
    -Pip      附带画中画回归：起播后自动进画中画再退出，断言 [pip] 进出日志
              （走原生 NEMO_SMOKE_PIP 探针；建议 -WaitSec 28 让截图落在画中画期间）

  判定（全过才算 PASS）：
    1. tick.log 新增行包含：[mpv] 已加载、[mpv] 首帧、[mpv] 首帧已上屏（且视图
       visible=true）、[boot] 内嵌播放内核已就绪
       —— 「首帧已上屏 + visible=true」是「有声音没画面」回归的唯一日志判据
    2. 截图存在、平均亮度 > 6（不是全黑）、亮度标准差 > 2（不是纯色块）
    3. 进程能正常结束，结束后无同名残留进程；tick.log 新增行包含 [close] 关闭按钮 → 退出应用
       —— 收尾的 WM_CLOSE 会弹「隐藏到托盘 / 退出小丑鱼」确认框，脚本点「退出小丑鱼」走正常退出
    4. 图标与托盘菜单：tick.log 新增行包含 [icon] … 来源=启动默认（窗口=已设置 · 托盘尚未创建）、
       [tray] 托盘图标已创建（右键菜单待 menu::install 挂载）、[tray] 托盘右键菜单已挂载（完整应用菜单）、
       [icon] … 来源=主题下发 … 窗口=已设置 · 托盘已更新
       —— 证明「Windows 栅格初始图标 → 完整菜单挂上托盘 → 网页 theme 下发后窗口+托盘同步换图」走通

  说明：
    · 脚本把 NEMO_SMOKE_* 写进 %APPDATA%\top.wusi321.nemo\smoke.env（GUI 子系统进程
      从父 shell 继承不到环境变量，main.rs 的 smoke_param 会读这个文件）。
    · 跑之前先关掉已运行的小丑鱼（安装版 / 调试版都算）：单实例锁下第二次启动只会把旧窗口
      提前然后退出，脚本既抓不到新进程，tick.log 增量里也没有 [boot]/[icon]/[close] 行。
    · 脚本结束（含中途报错）会删掉 smoke.env：留着它，下次正常启动会被探针拉去播测试源。
    · 进程必须由 explorer.exe 拉起（`Start-Process explorer.exe '<exe>'`）：从控制台
      作业/服务会话直接 Start-Process 时 WebView2 控制器创建会挂住（窗口永不出现）。
      拉起后按 exe 路径找 pid。
    · 本地静态服务在本机 AdGuard 等 WFP 过滤驱动下可能劫持 127.0.0.1，原生会自检
      并退到 127.0.0.2（日志 `静态服务 127.0.0.2:<port>`），脚本不依赖具体 host。
#>
param(
  [string]$Exe = '',
  [string]$Url = 'av://lavfi:testsrc2=size=1280x720:rate=25',
  [string]$SwitchUrl = 'av://lavfi:smptebars=size=1280x720:rate=25',
  [string]$OutDir = '',
  [int]$WaitSec = 22,
  [switch]$Pip
)

$ErrorActionPreference = 'Stop'
$Root = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
if (-not $OutDir) { $OutDir = Join-Path $Root 'dist\win-smoke' }
New-Item -ItemType Directory -Force -Path $OutDir | Out-Null
Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName System.Windows.Forms

Add-Type @"
using System;
using System.Text;
using System.Runtime.InteropServices;
public static class WinSmoke {
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);
  [DllImport("user32.dll")] public static extern bool GetClientRect(IntPtr hWnd, out RECT lpRect);
  [DllImport("user32.dll")] public static extern bool ClientToScreen(IntPtr hWnd, ref POINT lpPoint);
  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr hWnd, uint msg, IntPtr wp, IntPtr lp);
  [DllImport("user32.dll")] public static extern IntPtr SendMessage(IntPtr hWnd, uint msg, IntPtr wp, IntPtr lp);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetClassName(IntPtr h, StringBuilder sb, int max);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr l);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  // visible top-level TaskDialog (#32770) owned by pid: the close confirmation (win_close.rs)
  public static IntPtr FindTaskDialog(int pid) {
    IntPtr found = IntPtr.Zero;
    EnumWindows(delegate(IntPtr h, IntPtr l) {
      uint wp; GetWindowThreadProcessId(h, out wp);
      if (wp != (uint)pid || !IsWindowVisible(h)) return true;
      var sb = new StringBuilder(64); GetClassName(h, sb, 64);
      if (sb.ToString() == "#32770") { found = h; return false; }
      return true;
    }, IntPtr.Zero);
    return found;
  }
  // TDM_CLICK_BUTTON = WM_USER + 102; wParam = button id (TaskDialog buttons live in DirectUIHWND, GetDlgCtrlID == 0)
  public static void TdmClick(IntPtr dlg, int id) { SendMessage(dlg, 0x0400 + 102, (IntPtr)id, IntPtr.Zero); }
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X, Y; }
  // 取该进程可见顶层窗口里客户区最大的那个。
  // 为什么不用 Process.MainWindowHandle：画中画窗口一显示，MainWindowHandle 可能指向它
  // （480×270），截出来的就是一块小画中画，主窗口没被验到。主窗口 1440×900 永远是最大的。
  public static IntPtr BiggestWindow(int pid) {
    IntPtr best = IntPtr.Zero; long bestArea = 0;
    EnumWindows(delegate(IntPtr h, IntPtr l) {
      uint wp; GetWindowThreadProcessId(h, out wp);
      if (wp != (uint)pid || !IsWindowVisible(h)) return true;
      RECT rc;
      if (!GetClientRect(h, out rc)) return true;
      long a = (long)(rc.Right - rc.Left) * (rc.Bottom - rc.Top);
      if (a > bestArea) { bestArea = a; best = h; }
      return true;
    }, IntPtr.Zero);
    return best;
  }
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
$envLines = @(
  "NEMO_SMOKE_PLAY=$Url"
  'NEMO_SMOKE_PLAY_DELAY=6'
  "NEMO_SMOKE_SWITCH=$SwitchUrl"
  'NEMO_SMOKE_SWITCH_DELAY=14'
)
if ($Pip) {
  $envLines += @('NEMO_SMOKE_PIP=1', 'NEMO_SMOKE_PIP_DELAY=4', 'NEMO_SMOKE_PIP_EXIT_DELAY=9')
}
$envLines | Set-Content -Path $smokeEnv -Encoding ASCII
Write-Host "[smoke] wrote $smokeEnv"

# 收尾（含中途报错退出）都删掉 smoke.env：留着它，下一次正常启动会被探针拉去播 lavfi 测试源。
trap {
  Remove-Item $smokeEnv -Force -ErrorAction SilentlyContinue
  Write-Host "[smoke] aborted: $($_.Exception.Message)"
  exit 1
}

# ---- tick.log 偏移：只看本次启动新增的行 ----
$tick = Join-Path $appData 'tick.log'
$offset = 0
if (Test-Path $tick) { $offset = (Get-Item $tick).Length }

# 单实例锁：已有小丑鱼在跑时，explorer 拉起的第二个进程只会把旧窗口提前然后自己退出
# （single-instance 插件 mutex），脚本抓到的会是旧进程、tick.log 增量也对不上 —— 先挡住。
$running = @(Get-Process -Name 'nemo', ([string]([char]0x5C0F) + [char]0x4E11 + [char]0x9C7C) -ErrorAction SilentlyContinue)
if ($running.Count -gt 0) {
  Write-Error ("another 小丑鱼 is already running (pid " + (($running | ForEach-Object { $_.Id }) -join ', ') + "); close it first, then re-run the smoke")
}

# 由 explorer 拉起（见文件头说明）；再用 exe 路径把进程找回来。
Start-Process explorer.exe -ArgumentList ('"' + $Exe + '"') | Out-Null
$proc = $null
for ($i = 0; $i -lt 60 -and -not $proc; $i++) {
  Start-Sleep -Milliseconds 500
  $proc = Get-Process | Where-Object { $_.Path -eq $Exe } | Select-Object -First 1
}
if (-not $proc) { Write-Error "process did not start: $Exe" }
Write-Host "[smoke] started pid=$($proc.Id)"

function Save-WindowShot([string]$Path) {
  try {
    $h = [IntPtr]::Zero
    for ($i = 0; $i -lt 20 -and $h -eq [IntPtr]::Zero; $i++) {
      $proc.Refresh()
      if ($proc.HasExited) { return $false }
      $h = [WinSmoke]::BiggestWindow($proc.Id)
      if ($h -eq [IntPtr]::Zero) { Start-Sleep -Milliseconds 500 }
    }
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
$t1 = if ($Pip) { [int]($WaitSec * 0.55) } else { [int]($WaitSec * 0.45) }
Start-Sleep -Seconds ([Math]::Max(8, $t1))
$ok1 = Save-WindowShot $shot1
Write-Host "[smoke] shot1: $ok1 -> $shot1"
Start-Sleep -Seconds ([Math]::Max(0, $WaitSec - $t1))
$ok2 = Save-WindowShot $shot2
Write-Host "[smoke] shot2: $ok2 -> $shot2"

# ---- 收尾：关进程（WM_CLOSE 让程序走正常退出：落盘 prefs / 清理宿主窗口）----
# 关闭按钮现在先弹「隐藏到托盘 / 退出小丑鱼」确认框（win_close.rs）：等 #32770 出现后
# 用 TDM_CLICK_BUTTON(101) 点「退出小丑鱼」→ 不写 closeAction 记忆，正常退出。
try {
  if (-not $proc.HasExited) {
    $proc.Refresh()
    if ($proc.MainWindowHandle -ne [IntPtr]::Zero) {
      [void][WinSmoke]::PostMessage($proc.MainWindowHandle, 0x0010, [IntPtr]::Zero, [IntPtr]::Zero)
      for ($i = 0; $i -lt 12 -and -not $proc.HasExited; $i++) {
        Start-Sleep -Milliseconds 150
        $dlg = [WinSmoke]::FindTaskDialog($proc.Id)
        if ($dlg -ne [IntPtr]::Zero) { [WinSmoke]::TdmClick($dlg, 101); break }
      }
    }
    for ($i = 0; $i -lt 24 -and -not $proc.HasExited; $i++) { Start-Sleep -Milliseconds 250 }
  }
  if (-not $proc.HasExited) { Stop-Process -Id $proc.Id -Force -ErrorAction SilentlyContinue }
} catch { }
Start-Sleep -Milliseconds 500
$leftover = Get-Process | Where-Object { $_.Path -eq $Exe } | Select-Object -First 1
if ($leftover) {
  Write-Warning "[smoke] leftover process pid=$($leftover.Id), stopping"
  Stop-Process -Id $leftover.Id -Force -ErrorAction SilentlyContinue
}
Remove-Item $smokeEnv -Force -ErrorAction SilentlyContinue
Write-Host "[smoke] removed $smokeEnv"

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

$need = @('[mpv] 已加载', '[mpv] 首帧', '[mpv] 首帧已上屏', '[boot] 内嵌播放内核已就绪')
foreach ($k in $need) {
  if ($newLog -notmatch [regex]::Escape($k)) { $fail += "missing log: $k" }
}
# 关闭确认（win_close.rs）：收尾 WM_CLOSE → 弹确认框 → 脚本点「退出小丑鱼」→ [close] 关闭按钮 → 退出应用
if ($newLog -notmatch [regex]::Escape('[close] 关闭按钮 → 退出应用')) {
  $fail += "missing log: [close] 关闭按钮 → 退出应用 (close confirmation not handled)"
}
# Windows 图标 / 托盘菜单（win_icon.rs · win_shell.rs · menu.rs）：
#  · 启动先按 Windows 图标栅格装默认图稿（g1 浅色，与打包 ico 同源）；
#  · 托盘先建好图标，随后 menu::install 把「完整应用菜单」挂上右键菜单；
#  · 网页 pushDockTheme() 冷启动必发一次 theme → 原生按用户设置重装窗口/托盘图标（托盘已更新）。
#    （来源=主题下发 带 窗口=已设置 + 托盘已更新，说明第 3 条需求「切换后任务栏+托盘都更新」真机走通）
$iconChecks = @(
  @{ p = '\[icon\] 应用图标 → 组 \d（[^）]+）· (深|浅)色 · 来源=启动默认 · 大\d+/小\d+/托盘\d+/对话\d+px · 窗口=已设置 · 托盘尚未创建'; m = '[icon] 应用图标 → … 来源=启动默认（窗口=已设置 · 托盘尚未创建）' },
  @{ p = '\[tray\] 托盘图标已创建（右键菜单待 menu::install 挂载）'; m = '[tray] 托盘图标已创建（右键菜单待 menu::install 挂载）' },
  @{ p = '\[tray\] 托盘右键菜单已挂载（完整应用菜单）'; m = '[tray] 托盘右键菜单已挂载（完整应用菜单）' },
  @{ p = '\[icon\] 应用图标 → 组 \d（[^）]+）· (深|浅)色 · 来源=主题下发 · 大\d+/小\d+/托盘\d+/对话\d+px · 窗口=已设置 · 托盘已更新'; m = '[icon] 应用图标 → … 来源=主题下发（窗口=已设置 · 托盘已更新）' }
)
foreach ($c in $iconChecks) {
  if ($newLog -notmatch $c.p) { $fail += "missing log: $($c.m)" }
}
if ($newLog -notmatch [regex]::Escape('visible=true')) {
  $fail += "view not visible at first frame (look for 'visible=false' in [mpv] 首帧已上屏)"
}
if ($Pip) {
  $pipIn = '\[pip\] 已进入，播放宿主窗口搬到画中画（.*retarget=true'
  $pipOut = '\[pip\] 已退出，播放宿主窗口挂回主窗口（retarget=true）'
  if ($newLog -notmatch $pipIn) { $fail += 'missing log: [pip] 已进入 … retarget=true' }
  if ($newLog -notmatch $pipOut) { $fail += 'missing log: [pip] 已退出 … retarget=true' }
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
