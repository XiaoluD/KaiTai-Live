#!/usr/bin/env bash
# 构建「开台」.app（原生，无 Electron）
#
# 用法:
#   ./mac-app/build.sh                  # 内嵌版（默认）：内置 libmpv 播放内核，全格式直播
#
# 单一版本策略：内嵌 libmpv 的 Full 版是唯一分发版本（精简版已移除）。
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "$HERE/.." && pwd)"
VARIANT="${VARIANT:-embedded}"
ARCH="$(uname -m)"
APP_VERSION="${APP_VERSION:-}"
# 版本号默认取最近的 v* tag，保证本地构建与线上同一版本（自更新只比较大小，
# 版本对不上会导致检查更新误判、旧逻辑甚至会降级覆盖）。无 tag 时退回 1.0.0。
#
# ⚠️ 本地验证务必显式传 APP_VERSION=9.9.9。
# 原因（2026-12-07 排查了两小时）：网页端启动后会静默调 appupdate check，
# settings.autoInstall 默认开着，若本地版本（git describe 来的 1.6.9）低于线上
# 最新 release（1.9.0），App 会在启动 15–20 秒后自动下载并 install，
# 把整个 .app 换回 release 里的旧快照（解压保留原 mtime，看起来像"文件自己变回去了"）。
# 症状：构建成功、ls 也能看到新文件，启动一会儿后 Resources/web 悄悄回退，
# 前端改动"不生效"——12-04 那次误判成 cp -R 嵌套，其实是这个。
# 传一个比任何 release 都大的版本号，check 就不会命中。
VERSION_FROM_GIT=0
if [ -z "$APP_VERSION" ]; then
  APP_VERSION="$(git -C "$ROOT" describe --tags --abbrev=0 --match 'v*' 2>/dev/null | sed 's/^v//' || true)"
  APP_VERSION="${APP_VERSION:-1.0.0}"
  VERSION_FROM_GIT=1
fi

case "$VARIANT" in
  lite)
    APP_NAME="开台直播"
    BUNDLE_ID="io.github.xiaolud.kaitai"
    ;;
  embedded)
    APP_NAME="开台直播"
    BUNDLE_ID="io.github.xiaolud.kaitai.embedded"
    ;;
  *)
    echo "未知 VARIANT=${VARIANT}（可选 lite / embedded）" >&2
    exit 2
    ;;
esac

# 名字三分离（v1.0.9「开台」→「开台直播」，加品类词，一眼看出是直播类）：
#   APP_NAME         bundle 目录名 / zip 内文件名 / 构建产物名
#   APP_DISPLAY_NAME Dock / 启动台 / Finder 显示名
#   APP_MENU_NAME    菜单栏程序名（CFBundleName，太长会挤占菜单栏）
APP_DISPLAY_NAME="开台直播"
APP_MENU_NAME="开台"

APP="$HERE/build/$APP_NAME.app"
CONTENTS="$APP/Contents"
BIN_NAME="KaiTai"

echo "== 构建 ${APP_NAME} v${APP_VERSION}（VARIANT=$VARIANT, $ARCH, macOS 13+）"
if [ "$VERSION_FROM_GIT" = "1" ]; then
  echo "   ⚠️  版本号来自 git describe（v${APP_VERSION}）。本地验证请改用："
  echo "      APP_VERSION=9.9.9 ./mac-app/build.sh"
  echo "      否则 App 启动 15–20 秒后可能自更新到线上版本，把这里的产物整个换掉。"
fi
rm -rf "$APP"
mkdir -p "$CONTENTS/MacOS" "$CONTENTS/Resources"

echo "== 编译 Swift"
SRC=("$HERE/main.swift" "$HERE/Updater.swift"
     "$HERE/WatchFrameBus.swift" "$HERE/StaticServer.swift" "$HERE/PlayerBridge.swift"
     "$HERE/YspTicket.swift" "$HERE/YspRelay.swift" "$HERE/YspChannels.swift"
     "$HERE/RecordingManager.swift")
FLAGS=(-O -swift-version 5 -target "${ARCH}-apple-macosx13.0")
FLAGS+=(-framework AppKit -framework WebKit -framework Network)
FLAGS+=(-framework AVFoundation -framework UserNotifications)

if [ "$VARIANT" = "embedded" ]; then
  # libmpv 从哪来找：显式指定 > 本仓库自带的独立前缀 > Homebrew 默认位置
  if [ -n "${MPV_PREFIX:-}" ]; then
    PREFIX="$MPV_PREFIX"
  elif [ -f "$HOME/.kaitai/mpv/opt/mpv/include/mpv/client.h" ]; then
    PREFIX="$HOME/.kaitai/mpv/opt/mpv"
  else
    PREFIX="/opt/homebrew"
  fi

  if [ ! -f "$PREFIX/include/mpv/client.h" ]; then
    echo "   找不到 $PREFIX/include/mpv/client.h" >&2
    echo "   内嵌版需要一个可链接的 libmpv，先跑：" >&2
    echo "     python3 mac-app/setup-mpv-local.py" >&2
    exit 3
  fi
  echo "   libmpv: $PREFIX"
  FLAGS+=(-D EMBEDDED)
  FLAGS+=(-import-objc-header "$HERE/mpv-bridge.h")
  FLAGS+=(-Xcc -I"$PREFIX/include")
  FLAGS+=(-L"$PREFIX/lib" -lmpv)
  # 运行时按绝对路径找 libmpv 及其依赖，本机直跑即可；打包时再由 dylibbundler 收进 app
  FLAGS+=(-Xlinker -rpath -Xlinker "$PREFIX/lib")
  # mpv 的 pkgconfig 里列了这些系统框架
  for fw in Cocoa IOKit QuartzCore CoreMedia AVFoundation CoreFoundation \
            CoreAudio AudioUnit AudioToolbox OpenGL CoreVideo VideoToolbox; do
    FLAGS+=(-framework "$fw")
  done
  SRC+=("$HERE/MpvPlayer.swift")
fi

swiftc "${FLAGS[@]}" -o "$CONTENTS/MacOS/$BIN_NAME" "${SRC[@]}"

# 内嵌版：把 libmpv 及其整条动态库依赖链收进 app 包。
# 不打包的话，分发给别人会因为他们机器上没有 /opt/homebrew 而直接起不来。
if [ "$VARIANT" = "embedded" ]; then
  BUNDLER=""
  for cand in "$HOME/.kaitai/bin/dylibbundler" "$(command -v dylibbundler 2>/dev/null || true)"; do
    [ -n "$cand" ] && [ -x "$cand" ] && BUNDLER="$cand" && break
  done
  if [ -n "$BUNDLER" ]; then
    echo "== 收拢 libmpv 依赖（dylibbundler）"
    mkdir -p "$CONTENTS/Frameworks"
    "$BUNDLER" -of -cd -b \
      -x "$CONTENTS/MacOS/$BIN_NAME" \
      -d "$CONTENTS/Frameworks" \
      -p "@executable_path/../Frameworks" >/dev/null
    echo "   已收拢 $(ls -1 "$CONTENTS/Frameworks" | wc -l | tr -d ' ') 个动态库"

    # dylibbundler 有时会给同一个库塞两条一模一样的 LC_RPATH，
    # 新版 dyld 遇到重复 rpath 会直接拒绝加载（duplicate LC_RPATH），必须去重
    dedup=0
    for f in "$CONTENTS/Frameworks"/*.dylib; do
      dups=$(otool -l "$f" 2>/dev/null | grep -A2 LC_RPATH | grep "path " | awk '{print $2}' | sort | uniq -d || true)
      [ -z "$dups" ] && continue
      for r in $dups; do
        cnt=$(otool -l "$f" | grep -A2 LC_RPATH | grep -c -- "path $r " || true)
        while [ "$cnt" -gt 1 ]; do
          install_name_tool -delete_rpath "$r" "$f" 2>/dev/null || break
          cnt=$((cnt - 1))
        done
      done
      codesign --force --sign - "$f" >/dev/null 2>&1 || true
      dedup=$((dedup + 1))
    done
    if [ "$dedup" -gt 0 ]; then echo "   已清理 $dedup 个库的重复 rpath"; fi
    codesign --force --sign - "$CONTENTS/MacOS/$BIN_NAME" >/dev/null 2>&1 || true
  else
    echo "   ⚠️  没找到 dylibbundler，本机可以跑，但发给别人会缺库"
    echo "      见 README「内嵌版怎么构建」"
  fi
fi

echo "== 复制前端资源"
# 必须先删再拷：`cp -R src dst` 在 dst 已存在时会把 src 复制成 dst/src 基线名，
# 结果是 Resources/web/web/... —— App 仍加载旧的 Resources/web，前端改动全部不生效。
# 这个坑直到 2026-12-07 才被发现（本地构建多次"成功"但界面无变化）。
# 另外 App 在运行时 rm 会失败，所以先确保进程已退出。
if pgrep -x KaiTai >/dev/null 2>&1; then
  echo "   检测到 App 正在运行，先退出（否则资源文件被占用，覆盖会失败）"
  osascript -e 'tell application "开台直播" to quit' >/dev/null 2>&1 || true
  sleep 2
  pgrep -x KaiTai >/dev/null 2>&1 && pkill -x KaiTai 2>/dev/null
  sleep 1
fi
rm -rf "$CONTENTS/Resources/web"
cp -R "$ROOT/web" "$CONTENTS/Resources/web"
rm -rf "$CONTENTS/Resources/web/.DS_Store"
# 自检：确认新资源真的落到位（新增前端文件后最容易在这里静默失败）
if [ ! -f "$CONTENTS/Resources/web/js/00-store.js" ]; then
  echo "   错误：前端资源复制不完整（缺 js/00-store.js）" >&2
  exit 4
fi
# 逐个比对源目录与产物目录的 js 文件清单：不写死文件名，增删前端文件都不会漏
WANT_JS=$(ls "$ROOT/web/js" | sort | tr '\n' ' ')
GOT_JS=$(ls "$CONTENTS/Resources/web/js" 2>/dev/null | sort | tr '\n' ' ')
if [ "$WANT_JS" != "$GOT_JS" ]; then
  echo "   错误：前端 js 清单不一致" >&2
  echo "     源目录：${WANT_JS}" >&2
  echo "     产物：  ${GOT_JS}" >&2
  exit 4
fi
if ! grep -q 'js/30-sources-domain.js' web/index.html; then
  echo "   错误：index.html 未引入 30-sources-domain.js（分层拆分后漏改）" >&2
  exit 4
fi
# vendor 清单同样逐个比对（P5 起 vendor 里多了构建产物 b-theme.css）。
# 漏打包的症状：<link href="./vendor/b-theme.css"> 404 不报错，页面只是**完全没有样式**
# ——P7 之后 reset / 布局 / 响应式也并进了这份产物，所以症状从「颜色字号退回默认」变成
# 「整个页面像 1999 年的 HTML」，反而好认了。
WANT_VENDOR=$(ls "$ROOT/web/vendor" 2>/dev/null | sort | tr '\n' ' ')
GOT_VENDOR=$(ls "$CONTENTS/Resources/web/vendor" 2>/dev/null | sort | tr '\n' ' ')
if [ "$WANT_VENDOR" != "$GOT_VENDOR" ]; then
  echo "   错误：前端 vendor 清单不一致" >&2
  echo "     源目录：${WANT_VENDOR}" >&2
  echo "     产物：  ${GOT_VENDOR}" >&2
  exit 4
fi

echo "== 复制图标"
# 图标带 LIVE 徽章（v1.0.9 起；旧版是区分变体的 Full 徽章）
ICON_SRC="$HERE/icon/icon.icns"
if [ "$VARIANT" = "embedded" ] && [ -f "$HERE/icon/icon-live.icns" ]; then
  ICON_SRC="$HERE/icon/icon-live.icns"
fi
if [ -f "$ICON_SRC" ]; then
  cp "$ICON_SRC" "$CONTENTS/Resources/icon.icns"
else
  echo "   跳过（没找到 $ICON_SRC）"
fi

# 内嵌版链的是 GPL 构建的 libmpv + ffmpeg，分发时必须带上许可证原文
if [ "$VARIANT" = "embedded" ]; then
  cp "$ROOT/LICENSE-GPL-2.0.txt" "$CONTENTS/Resources/" 2>/dev/null || true
  cat > "$CONTENTS/Resources/THIRD-PARTY.txt" <<'NOTICE'
本程序（内嵌版）通过 libmpv 链接了以下第三方组件：

  mpv        https://mpv.io                      GPL-2.0-or-later / LGPL-2.1-or-later
  FFmpeg     https://ffmpeg.org                  GPL-2.0-or-later（Homebrew 构建启用了 GPL 部分）
  libass     https://github.com/libass/libass    ISC
  libplacebo https://github.com/haasn/libplacebo LGPL-2.1-or-later
  MoltenVK   https://github.com/KhronosGroup/MoltenVK  Apache-2.0
  LuaJIT     https://luajit.org                  MIT
  其他依赖见 /opt/homebrew/Cellar/mpv 下的各 formula

因此本程序整体按 GNU General Public License v2.0 或更新版本分发，
许可证原文见同目录 LICENSE-GPL-2.0.txt，源码见项目仓库。

精简版不含上述任何组件，不适用 GPL。
NOTICE
  echo "   已写入 GPL 许可证与第三方声明"
fi

echo "== 写入 Info.plist"
cat > "$CONTENTS/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>CFBundleName</key>
	<string>$APP_MENU_NAME</string>
	<key>CFBundleDisplayName</key>
	<string>$APP_DISPLAY_NAME</string>
	<key>CFBundleExecutable</key>
	<string>$BIN_NAME</string>
	<key>CFBundleIdentifier</key>
	<string>$BUNDLE_ID</string>
	<key>CFBundleIconFile</key>
	<string>icon</string>
	<key>CFBundleInfoDictionaryVersion</key>
	<string>6.0</string>
	<key>CFBundlePackageType</key>
	<string>APPL</string>
	<key>CFBundleShortVersionString</key>
	<string>$APP_VERSION</string>
	<key>CFBundleVersion</key>
	<string>1</string>
	<key>NSApplicationDescription</key>
	<string>网络电视直播客户端：libmpv 全格式播放（硬解）、AI 节目管家（对话式推荐与一键任务）、按节目单定时录制（字节级拷贝零转码）、预约播放（到点自动切台）、节目搜索。</string>
	<key>GitHubRepo</key>
	<string>XiaoluD/KaiTai-Live</string>
	<key>LSMinimumSystemVersion</key>
	<string>13.0</string>
	<key>NSHighResolutionCapable</key>
	<true/>
	<key>NSPrincipalClass</key>
	<string>NSApplication</string>
	<key>NSSupportsAutomaticGraphicsSwitching</key>
	<true/>
	<key>NSMicrophoneUsageDescription</key>
	<string>「一起看」语音连麦需要使用麦克风。</string>
	<key>NSCameraUsageDescription</key>
	<string>「一起看」视频通话需要使用摄像头。</string>
	<key>NSAppTransportSecurity</key>
	<dict>
		<key>NSAllowsArbitraryLoads</key>
		<true/>
	</dict>
</dict>
</plist>
PLIST

echo "== 签名"
# 两条路径，默认那条与历史行为完全一致（本地构建不受任何影响）：
#
#   SIGN_IDENTITY 未设置 → adhoc（`--sign -`）。能跑、能自更新，但 spctl 拒绝，
#       新机首次打开要右键→打开，且客户端拿不到任何"来源可信"的证据。
#   SIGN_IDENTITY 已设置 → Developer ID + 硬化运行时 + entitlements，可送公证。
#       CI 里由「导入证书」那一步注入，见 .github/workflows/release.yml。
#
# ⚠️ 顺序有讲究：先清 xattr 再签名。签名后再改任何文件属性都会让 CodeResources 失效，
#    而 xattr -cr 在签名之后跑之所以"看起来没问题"，是因为 xattr 不进签名清单 ——
#    但 Developer ID 路径下没必要赌这个。
SIGN_IDENTITY="${SIGN_IDENTITY:-}"
if [ -n "$SIGN_IDENTITY" ]; then
  ENT="$HERE/entitlements.plist"
  if [ ! -f "$ENT" ]; then
    echo "   错误：找不到 $ENT（Developer ID 签名需要它声明 JIT / 连麦权限）" >&2
    exit 5
  fi
  echo "   Developer ID：$SIGN_IDENTITY"
  xattr -cr "$APP" 2>/dev/null || true
  # 逐个重签收进来的动态库：公证要求包内每个 Mach-O 都可独立验证，而 --deep 是
  # Apple 明确不建议的偷懒做法（它会在嵌套项上产生难以解释的签名状态）。
  if [ -d "$CONTENTS/Frameworks" ]; then
    n=0
    for f in "$CONTENTS/Frameworks"/*.dylib; do
      [ -e "$f" ] || continue
      codesign --force --options runtime --timestamp --sign "$SIGN_IDENTITY" "$f" >/dev/null
      n=$((n + 1))
    done
    echo "   已重签 $n 个动态库"
  fi
  codesign --force --options runtime --timestamp \
    --entitlements "$ENT" --sign "$SIGN_IDENTITY" "$APP"
  # 本机先验一遍：这一步失败，公证一定失败，但公证要等几分钟才知道，先在这里拦住
  codesign --verify --deep --strict --verbose=2 "$APP" 2>&1 | tail -3
  echo "   签名完成，等待公证（release.yml 负责 notarytool）"
else
  echo "   Ad-hoc 签名（未设置 SIGN_IDENTITY）"
  codesign --force --deep --sign - "$APP" >/dev/null 2>&1 || echo "   (签名跳过，不影响本机运行)"
fi
xattr -cr "$APP" 2>/dev/null || true

echo "== 完成"
du -sh "$APP"
echo "   双击运行: $APP"
