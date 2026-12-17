//! Windows 主窗口几何记忆（替代 macOS 的 `setFrameAutosaveName("NemoMainWindow")`）。
//!
//! macOS 的 autosave 由 AppKit 按窗口名把 frame 记进 defaults；Windows 没有等价物，
//! 这里自己存进 `prefs`（`<data_root>/native-prefs.json` 的 `winRect` 键）：
//! `{ x, y, w, h, maximized }` —— x/y/w/h 全部**物理像素**（`outer_position` 给物理、
//! `set_position(PhysicalPosition)` 也收物理；混用逻辑点是 Retina 时代的坑，Windows
//! 在 125%/150% 缩放下会踩到同一个）。
//!
//! 两条策略：
//!   * **只记「非最大化/非全屏/非最小化」时的几何**（`note_geometry` 在 Moved/Resized
//!     里持续更新内存里的 LAST）；最大化状态下 `outer_position` 给的是铺满屏的矩形，
//!     拿它当「还原后的尺寸」下次启动就再也回不到小窗。`maximized` 单独记布尔。
//!   * **恢复前校验落在某块屏内**（`rect_visible`）：显示器拔了/分辨率变了，存过的
//!     坐标可能完全在可见区外（Tauri 不校验）。不可见就居中，并把判定落日志。
//!     校验用 Tauri 的 `available_monitors()`（物理坐标），纯函数 `rect_visible` 有单测。

use serde_json::json;
use tauri::{AppHandle, PhysicalPosition, PhysicalSize, WebviewWindow};

use crate::prefs;

const KEY: &str = "winRect";
/// 判定「看得见」的最小可见宽高（物理像素）：至少露出一块能抓住的窗口条。
const MIN_VISIBLE_W: i32 = 120;
const MIN_VISIBLE_H: i32 = 60;

static LAST: std::sync::Mutex<Option<(i32, i32, u32, u32)>> = std::sync::Mutex::new(None);

/// 矩形 `(x, y, w, h)` 与某块显示器 `(mx, my, mw, mh)` 的交集是否够大。
fn overlap_enough(r: (i32, i32, u32, u32), m: (i32, i32, u32, u32)) -> bool {
    let x1 = r.0.max(m.0) as i64;
    let y1 = r.1.max(m.1) as i64;
    let x2 = (r.0 as i64 + r.2 as i64).min(m.0 as i64 + m.2 as i64);
    let y2 = (r.1 as i64 + r.3 as i64).min(m.1 as i64 + m.3 as i64);
    (x2 - x1) >= MIN_VISIBLE_W as i64 && (y2 - y1) >= MIN_VISIBLE_H as i64
}

fn rect_visible(r: (i32, i32, u32, u32), monitors: &[(i32, i32, u32, u32)]) -> bool {
    monitors.iter().any(|m| overlap_enough(r, *m))
}

/// Moved / Resized 时调用：窗口处于正常态才把当前几何记进内存。
/// 不顺带写盘（拖动时每秒几十次事件，写 JSON 没意义）；落盘在 `save`（关窗那一下）。
pub fn note_geometry(win: &WebviewWindow) {
    if win.is_fullscreen().unwrap_or(false)
        || win.is_minimized().unwrap_or(false)
        || win.is_maximized().unwrap_or(false)
    {
        return;
    }
    if let (Ok(p), Ok(sz)) = (win.outer_position(), win.inner_size()) {
        if sz.width > 0 && sz.height > 0 {
            *LAST.lock().unwrap_or_else(|e| e.into_inner()) = Some((p.x, p.y, sz.width, sz.height));
        }
    }
}

/// CloseRequested 时调用（窗口还活着，坐标读得到）。`Destroyed` 之后再读必然 Err。
pub fn save(app: &AppHandle, win: &WebviewWindow) {
    let maximized = win.is_maximized().unwrap_or(false);
    let last = *LAST.lock().unwrap_or_else(|e| e.into_inner());
    // 没收到过正常态事件（极端：一启动就最大化）就退回当前几何（仅当未最大化）
    let rect = last.or_else(|| {
        if maximized {
            None
        } else {
            win.outer_position()
                .ok()
                .zip(win.inner_size().ok())
                .map(|(p, s)| (p.x, p.y, s.width, s.height))
        }
    });
    if let Some((x, y, w, h)) = rect {
        prefs::set(
            app,
            KEY,
            json!({ "x": x, "y": y, "w": w, "h": h, "maximized": maximized }),
        );
        crate::bridge::append_line(
            app,
            &format!("[win] 窗口几何已保存 rect=({x},{y},{w},{h}) maximized={maximized}"),
        );
    }
}

/// 启动时调用（`wb.build()` 之后立刻）：按 prefs 恢复位置/大小/最大化，并校验可见性。
pub fn restore(app: &AppHandle, win: &WebviewWindow) {
    let Some(v) = prefs::get(app, KEY) else { return };
    let (Some(x), Some(y), Some(w), Some(h)) = (
        v.get("x").and_then(|v| v.as_i64()),
        v.get("y").and_then(|v| v.as_i64()),
        v.get("w").and_then(|v| v.as_u64()),
        v.get("h").and_then(|v| v.as_u64()),
    ) else {
        return;
    };
    let (x, y, w, h) = (x as i32, y as i32, w.clamp(320, 16384) as u32, h.clamp(240, 16384) as u32);
    let maximized = v.get("maximized").and_then(|v| v.as_bool()).unwrap_or(false);
    let monitors: Vec<(i32, i32, u32, u32)> = win
        .available_monitors()
        .unwrap_or_default()
        .iter()
        .map(|m| (m.position().x, m.position().y, m.size().width, m.size().height))
        .collect();
    if rect_visible((x, y, w, h), &monitors) {
        let _ = win.set_position(PhysicalPosition::new(x, y));
        let _ = win.set_size(PhysicalSize::new(w, h));
        *LAST.lock().unwrap_or_else(|e| e.into_inner()) = Some((x, y, w, h));
        crate::bridge::append_line(
            app,
            &format!(
                "[win] 已恢复窗口几何 rect=({x},{y},{w},{h}) maximized={maximized}（可见显示器 {} 块）",
                monitors.len()
            ),
        );
    } else {
        // 存的坐标不在任何屏内（拔显示器/改分辨率）→ 回默认位置居中
        let _ = win.center();
        crate::bridge::append_line(
            app,
            &format!(
                "[win] 保存的窗口几何 ({x},{y},{w},{h}) 不在可见显示器内（{} 块），已居中",
                monitors.len()
            ),
        );
    }
    if maximized {
        let _ = win.maximize();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rect_visible_requires_enough_overlap() {
        let m = vec![(0, 0, 1920, 1080)];
        assert!(rect_visible((100, 100, 1440, 900), &m));
        // 只露出一条 80px 宽的缝：抓不住，不算可见
        assert!(!rect_visible((1840, 100, 1440, 900), &m));
        // 整块在屏外
        assert!(!rect_visible((3000, 0, 1440, 900), &m));
        // 双屏：在第二块屏上
        let two = vec![(0, 0, 1920, 1080), (1920, 0, 2560, 1440)];
        assert!(rect_visible((2000, 50, 1440, 900), &two));
        // 负坐标（左侧副屏）
        let left = vec![(0, 0, 1920, 1080), (-1920, 0, 1920, 1080)];
        assert!(rect_visible((-1500, 200, 1200, 800), &left));
    }
}
