#Requires -Version 5.1
<#
  打 Windows 发行包（Tauri 2 外壳 + libmpv + web + GPL 许可证）→ NSIS 每用户安装包 → dist/

  产物：
    dist\nemo-full-x64-setup.exe          安装包（当前用户安装，无需管理员）
    dist\nemo-full-x64-setup.exe.sha256   校验值（一行：<sha256>  <文件名>）

  前置：
    * scripts\setup-mpv-win.ps1 已把 mpv-2.dll 放到 third_party\mpv-win64\（本脚本默认会先跑它）
    * 已装 Rust stable (x86_64-pc-windows-msvc) + VS Build Tools；Node >= 22；tauri CLI 2.13.1
      （没有全局 tauri 时脚本回退 npx @tauri-apps/cli@2.13.1）

  配置来源：src-tauri\tauri.windows.conf.json（仅 Windows 生效，mac 的 tauri.conf.json 不动）
    bundle.resources 把 mpv-2.dll / web\ / LICENSE-GPL-2.0.txt 放进安装目录；
    NSIS installMode=currentUser；webviewInstallMode=downloadBootstrapper；
    bundleVCRuntime=true（MSVC 运行时随包，不要求用户装 VC Redist）。

  断言（防止「装完打不开」）：
    * 版本号三处一致：-Version（若给） = tauri.conf.json = Cargo.toml；
    * 安装包存在且非空；
    * 用 7z 列出安装包内容，必须含 mpv-2.dll、LICENSE-GPL-2.0.txt、web\index.html
      （没有 7z 时只打印警告跳过内容断言；CI 的 windows-latest 自带 7z，断言生效）。
#>
param(
  [string]$Version = '',
  [switch]$SkipBuild,
  [switch]$SkipMpvSetup
)

$ErrorActionPreference = 'Stop'
$Root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
Set-Location $Root

# ---- 0. 版本号一致 ----
$confPath = Join-Path $Root 'src-tauri\tauri.conf.json'
$conf = Get-Content -Raw -Encoding UTF8 $confPath | ConvertFrom-Json
$confVer = [string]$conf.version
$cargoToml = Get-Content -Raw -Encoding UTF8 (Join-Path $Root 'src-tauri\Cargo.toml')
if ($cargoToml -notmatch '(?ms)^\[package\][^\[]*?^version\s*=\s*"([^"]+)"') {
  Write-Error 'cannot read version from src-tauri/Cargo.toml'
}
$pkgVer = $Matches[1]
$ver = if ($Version) { $Version.TrimStart('v') } else { $confVer }
if ($confVer -ne $ver -or $pkgVer -ne $ver) {
  Write-Error "version mismatch: arg=$ver tauri.conf.json=$confVer Cargo.toml=$pkgVer"
}
Write-Host "[pkg] version ok: $ver"

# ---- 1. libmpv ----
$dll = Join-Path $Root 'third_party\mpv-win64\mpv-2.dll'
if (-not $SkipMpvSetup) {
  & powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $PSScriptRoot 'setup-mpv-win.ps1')
  if ($LASTEXITCODE -ne 0) { Write-Error "setup-mpv-win.ps1 failed ($LASTEXITCODE)" }
}
if (-not (Test-Path $dll)) { Write-Error "missing $dll (run scripts/setup-mpv-win.ps1)" }
Write-Host "[pkg] mpv-2.dll: $((Get-Item $dll).Length) bytes"

# ---- 2. 构建 + 打包 NSIS ----
if (-not $SkipBuild) {
  $tauriCmd = Get-Command tauri -ErrorAction SilentlyContinue
  if ($tauriCmd) {
    Write-Host "[pkg] build: tauri build --bundles nsis"
    & $tauriCmd.Source build --bundles nsis
  } else {
    Write-Host "[pkg] build: npx @tauri-apps/cli@2.13.1 build --bundles nsis"
    & npx --yes '@tauri-apps/cli@2.13.1' build --bundles nsis
  }
  if ($LASTEXITCODE -ne 0) { Write-Error "tauri build failed ($LASTEXITCODE)" }
}

# ---- 3. 找安装包 ----
$nsisDir = Join-Path $Root 'src-tauri\target\release\bundle\nsis'
if (-not (Test-Path $nsisDir)) { Write-Error "no NSIS output dir: $nsisDir" }
$installer = Get-ChildItem -Path $nsisDir -Filter '*.exe' |
  Where-Object { $_.Name -notmatch 'uninstall' } |
  Sort-Object LastWriteTime -Descending | Select-Object -First 1
if (-not $installer) { Write-Error "no installer found in $nsisDir" }
if ($installer.Length -lt 1MB) { Write-Error "installer suspiciously small: $($installer.Length) bytes" }
Write-Host "[pkg] installer: $($installer.FullName) ($($installer.Length) bytes)"

# ---- 4. 内容断言（7z 列安装包）----
$sevenZip = $null
$cmd7z = Get-Command 7z.exe -ErrorAction SilentlyContinue
if ($cmd7z) { $sevenZip = $cmd7z.Source }
elseif (Test-Path 'C:\Program Files\7-Zip\7z.exe') { $sevenZip = 'C:\Program Files\7-Zip\7z.exe' }
if ($sevenZip) {
  $listing = ((& $sevenZip l -slt $installer.FullName 2>$null | Out-String) -replace "`r", '')
  $need = @('mpv-2.dll', 'LICENSE-GPL-2.0.txt', 'web\index.html')
  $missing = @()
  foreach ($n in $need) {
    # NSIS 里路径分隔符可能是 \ 或 /，统一看结尾；先去掉 CR 再匹配行尾锚点
    $lines = $listing -split "`n" | Where-Object { $_ -match '^(Path|FileName)\s*=\s*.*' }
    $hit = $false
    foreach ($l in $lines) {
      $v = ($l -replace '^(Path|FileName)\s*=\s*', '').Trim()
      if ($v.EndsWith($n) -or $v.EndsWith(($n -replace '\\', '/'))) { $hit = $true; break }
    }
    if (-not $hit) { $missing += $n }
  }
  if ($missing.Count -gt 0) {
    Write-Error "installer content check failed, missing: $($missing -join ', ')"
  }
  Write-Host "[pkg] installer content ok: $($need -join ', ')"
} else {
  Write-Warning '[pkg] 7z.exe not found - skipping installer content assertion'
}

# ---- 5. 产出 dist/ + sha256 ----
$dist = Join-Path $Root 'dist'
New-Item -ItemType Directory -Force -Path $dist | Out-Null
$outExe = Join-Path $dist 'nemo-full-x64-setup.exe'
Copy-Item -Force $installer.FullName $outExe
$hash = (Get-FileHash -Path $outExe -Algorithm SHA256).Hash.ToLowerInvariant()
$shaFile = "$outExe.sha256"
Set-Content -Path $shaFile -Value "$hash  nemo-full-x64-setup.exe" -Encoding ASCII
Write-Host "[pkg] dist: $outExe ($((Get-Item $outExe).Length) bytes)"
Write-Host "[pkg] sha256: $hash"
Write-Host "[pkg] done."
