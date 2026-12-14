//! macOS 的 OpenGL 3.2 core **离屏**上下文（CGL）+ 只够 mpv 用的那几个 GL 入口。
//!
//! 为什么要有这个东西（2026-12-14，用户第三次提「切台慢」时定的）：
//!
//! 原来我们只支持 `MPV_RENDER_API_TYPE_SW`（软件渲染）。那条路上 mpv 的缩放、
//! 画质增强全在 **CPU** 上做，顺序还是「先按源分辨率处理、再缩放」——
//! 4K 源的 deband 因此要处理 2160p 的四个平面，实测 **约 48ms/帧**（首帧多 447ms），
//! 25fps 的单帧预算只有 40ms，等于边播边丢帧。切台时这段时间落在首帧上，观感就是慢。
//!
//! 原版（`mac-app/MpvPlayer.swift`）走的是 GPU：`hwdec=videotoolbox` 零拷贝进显存，
//! 缩放与 `deband/scale/sharpen` 都是 **GPU 着色器**，几乎免费，最后只做一次
//! `glReadPixels` 把 1080p 读回内存给 `layer.contents`。所以它 4K 台也能秒切。
//!
//! 这里就是那套东西的移植，**保持同样的形状**（离屏 FBO → 读回 → 上层照旧造 CGImage），
//! 因为上屏链路（`view.rs::set_pixels`）本来就和原版一样，没必要连显示方式一起改。
//!
//! 三条容易踩的坑，全部来自原版注释和它的实测：
//!   1. **创建线程必须就是渲染线程**：OpenGL render context 跨线程用会在 mpv 建内部纹理时
//!      报 `INVALID_FRAMEBUFFER_OPERATION`。所以我们不在 `Player::new`（主线程）建，而是
//!      在渲染线程里建（见 `mod.rs::render_loop`）。
//!   2. **3.2 core profile 强制要求 VAO**：没绑定 VAO 时任何 draw call 都 INVALID_OPERATION。
//!   3. **渲染完必须重新绑回自己的 FBO**：mpv 渲染过程中会绑它自己的中间 FBO，
//!      不重绑就去 `glReadPixels`，读到的是 mpv 的内部缓冲或默认帧缓冲 —— 现场是花屏/黑屏。

use std::ffi::{c_char, c_void};

// ---------------- CGL ----------------

/// `kCGLPFAOpenGLProfile`。属性数组是「键值成对、0 结尾」，漏了值会 PF 创建失败。
const K_CGL_PFA_OPENGL_PROFILE: u32 = 99;
/// `kCGLOpenGLProfile3_2Core`。mpv 的 GPU renderer 最低要求。
const K_CGL_OPENGL_PROFILE_3_2_CORE: u32 = 0x3200;

// GL 枚举（只列用到的）
const GL_TEXTURE_2D: u32 = 0x0DE1;
const GL_RGBA: u32 = 0x1908;
const GL_UNSIGNED_BYTE: u32 = 0x1401;
const GL_RGBA8: i32 = 0x8058;
const GL_FRAMEBUFFER: u32 = 0x8D40;
const GL_COLOR_ATTACHMENT0: u32 = 0x8CE0;
const GL_FRAMEBUFFER_COMPLETE: u32 = 0x8CD5;
const GL_TEXTURE_MIN_FILTER: u32 = 0x2801;
const GL_TEXTURE_MAG_FILTER: u32 = 0x2800;
const GL_LINEAR: i32 = 0x2601;
const GL_PACK_ALIGNMENT: u32 = 0x0D05;

type CGLPixelFormatObj = *mut c_void;
type CGLContextObj = *mut c_void;

#[link(name = "OpenGL", kind = "framework")]
extern "C" {
    fn CGLChoosePixelFormat(
        attribs: *const u32,
        pix: *mut CGLPixelFormatObj,
        npix: *mut i32,
    ) -> i32;
    fn CGLCreateContext(
        pix: CGLPixelFormatObj,
        share: CGLContextObj,
        ctx: *mut CGLContextObj,
    ) -> i32;
    fn CGLSetCurrentContext(ctx: CGLContextObj) -> i32;
    fn CGLDestroyPixelFormat(pix: CGLPixelFormatObj) -> i32;
    fn CGLDestroyContext(ctx: CGLContextObj) -> i32;

    fn glGenVertexArrays(n: i32, out: *mut u32);
    fn glBindVertexArray(id: u32);
    fn glGenFramebuffers(n: i32, out: *mut u32);
    fn glBindFramebuffer(target: u32, id: u32);
    fn glDeleteFramebuffers(n: i32, ids: *const u32);
    fn glGenTextures(n: i32, out: *mut u32);
    fn glBindTexture(target: u32, id: u32);
    fn glDeleteTextures(n: i32, ids: *const u32);
    fn glTexImage2D(
        target: u32,
        level: i32,
        internal: i32,
        w: i32,
        h: i32,
        border: i32,
        format: u32,
        ty: u32,
        data: *const c_void,
    );
    fn glTexParameteri(target: u32, pname: u32, v: i32);
    fn glFramebufferTexture2D(target: u32, attachment: u32, textarget: u32, tex: u32, level: i32);
    fn glCheckFramebufferStatus(target: u32) -> u32;
    fn glPixelStorei(pname: u32, v: i32);
    fn glReadPixels(x: i32, y: i32, w: i32, h: i32, format: u32, ty: u32, data: *mut c_void);
    fn glFinish();
}

extern "C" {
    fn dlsym(handle: *mut c_void, symbol: *const c_char) -> *mut c_void;
}
/// `RTLD_DEFAULT`：在进程全局符号表里找。macOS 上是 `(void*)-2`。
const RTLD_DEFAULT: *mut c_void = -2isize as *mut c_void;

/// mpv 问我们要 GL 函数地址时走的这个口子。
///
/// 必须能返回**所有** GL 入口（mpv 内部会去拿我们没直接调用的那些），所以只能 dlsym，
/// 不能手写一张表。OpenGL.framework 已经链接进来，符号在全局表里可见。
pub extern "C" fn get_proc_address(_ctx: *mut c_void, name: *const c_char) -> *mut c_void {
    if name.is_null() {
        return std::ptr::null_mut();
    }
    unsafe { dlsym(RTLD_DEFAULT, name) }
}

/// 离屏 GL 上下文 + 一块可复用的 FBO/纹理。
pub struct GlCtx {
    ctx: CGLContextObj,
    pf: CGLPixelFormatObj,
    vao: u32,
    fbo: u32,
    tex: u32,
    w: i32,
    h: i32,
    /// 一次性读回用的暂存区（stride 与 w*4 不等时才会用到）。
    scratch: Vec<u8>,
}

// CGL 上下文本身不是线程安全的，但我们的约束更强：只在渲染线程里创建、只用在这条线程上。
unsafe impl Send for GlCtx {}

impl GlCtx {
    /// 建 3.2 core 离屏上下文并置为 current。失败返回 None（调用方据此回退软件渲染）。
    pub fn new() -> Option<GlCtx> {
        let attrs: [u32; 3] = [K_CGL_PFA_OPENGL_PROFILE, K_CGL_OPENGL_PROFILE_3_2_CORE, 0];
        let mut pf: CGLPixelFormatObj = std::ptr::null_mut();
        let mut npix: i32 = 0;
        let rc = unsafe { CGLChoosePixelFormat(attrs.as_ptr(), &mut pf, &mut npix) };
        if rc != 0 || pf.is_null() {
            eprintln!("[mpv] GPU: CGLChoosePixelFormat 失败 rc={rc}");
            return None;
        }
        let mut ctx: CGLContextObj = std::ptr::null_mut();
        let rc = unsafe { CGLCreateContext(pf, std::ptr::null_mut(), &mut ctx) };
        if rc != 0 || ctx.is_null() {
            eprintln!("[mpv] GPU: CGLCreateContext 失败 rc={rc}");
            unsafe { CGLDestroyPixelFormat(pf) };
            return None;
        }
        unsafe { CGLSetCurrentContext(ctx) };

        // 3.2 core 下没有 VAO 就什么都不能画（mpv 建内部纹理时会踩 INVALID_FRAMEBUFFER_OPERATION）
        let mut vao: u32 = 0;
        unsafe {
            glGenVertexArrays(1, &mut vao);
            glBindVertexArray(vao);
            // 我们只读像素、不画图，但 pack 对齐设成 1 才能让 4 字节像素的行距完全由我们决定
            glPixelStorei(GL_PACK_ALIGNMENT, 1);
        }
        Some(GlCtx {
            ctx,
            pf,
            vao,
            fbo: 0,
            tex: 0,
            w: 0,
            h: 0,
            scratch: Vec::new(),
        })
    }

    /// 上下文置为 current（mpv 渲染前后都要，切线程或别的 GL 上下文介入后尤其必要）。
    pub fn make_current(&self) {
        unsafe { CGLSetCurrentContext(self.ctx) };
    }

    /// 按目标尺寸准备 FBO + RGBA8 纹理，尺寸变了才重建。
    fn ensure_fbo(&mut self, w: i32, h: i32) {
        if self.fbo != 0 && self.w == w && self.h == h {
            return;
        }
        self.make_current();
        unsafe {
            if self.fbo != 0 {
                let f = self.fbo;
                glDeleteFramebuffers(1, &f);
            }
            if self.tex != 0 {
                let t = self.tex;
                glDeleteTextures(1, &t);
            }
            glGenFramebuffers(1, &mut self.fbo);
            glGenTextures(1, &mut self.tex);
            glBindTexture(GL_TEXTURE_2D, self.tex);
            glTexImage2D(
                GL_TEXTURE_2D,
                0,
                GL_RGBA8,
                w,
                h,
                0,
                GL_RGBA,
                GL_UNSIGNED_BYTE,
                std::ptr::null(),
            );
            glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_LINEAR);
            glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, GL_LINEAR);
            glBindFramebuffer(GL_FRAMEBUFFER, self.fbo);
            glFramebufferTexture2D(
                GL_FRAMEBUFFER,
                GL_COLOR_ATTACHMENT0,
                GL_TEXTURE_2D,
                self.tex,
                0,
            );
            let status = glCheckFramebufferStatus(GL_FRAMEBUFFER);
            if status != GL_FRAMEBUFFER_COMPLETE {
                eprintln!("[mpv] GPU: FBO 不完整 status=0x{status:X}");
            }
        }
        self.w = w;
        self.h = h;
    }

    /// 给 mpv 用的 FBO 句柄与尺寸（`mpv_render_param` 里 OPENGL_FBO 要的那份）。
    pub fn fbo_for(&mut self, w: i32, h: i32) -> (i32, i32, i32) {
        self.ensure_fbo(w, h);
        (self.fbo as i32, w, h)
    }

    /// 渲染完把像素读回 `dst`（R,G,B,A 字节序，行距 `stride`）。
    ///
    /// **不翻转**：mpv 渲到 FBO 时已经按图像正常方向写入，`glReadPixels` 读回即
    /// CGImage 期望的顶行优先序（原版实测：再翻一次画面会倒）。
    ///
    /// `stride == w*4` 时直接读进调用方缓冲；否则读进暂存区再逐行拷（OpenGL 的
    /// `glReadPixels` 不接受行距，硬读会按 w*4 紧密排列）。
    pub fn read_pixels(&mut self, w: i32, h: i32, stride: usize, dst: &mut [u8]) {
        self.make_current();
        unsafe {
            // mpv 渲染时会绑它自己的中间 FBO —— 读回前必须绑回我们这块
            glBindFramebuffer(GL_FRAMEBUFFER, self.fbo);
            glBindVertexArray(self.vao);
            glFinish();
            let row_bytes = (w as usize) * 4;
            if stride == row_bytes {
                glReadPixels(
                    0,
                    0,
                    w,
                    h,
                    GL_RGBA,
                    GL_UNSIGNED_BYTE,
                    dst.as_mut_ptr() as *mut c_void,
                );
            } else {
                let need = row_bytes * (h as usize);
                if self.scratch.len() < need {
                    self.scratch.resize(need, 0);
                }
                glReadPixels(
                    0,
                    0,
                    w,
                    h,
                    GL_RGBA,
                    GL_UNSIGNED_BYTE,
                    self.scratch.as_mut_ptr() as *mut c_void,
                );
                for row in 0..(h as usize) {
                    let src = row * row_bytes;
                    let to = row * stride;
                    dst[to..to + row_bytes].copy_from_slice(&self.scratch[src..src + row_bytes]);
                }
            }
        }
    }

}

impl Drop for GlCtx {
    fn drop(&mut self) {
        self.make_current();
        unsafe {
            if self.fbo != 0 {
                let f = self.fbo;
                glDeleteFramebuffers(1, &f);
            }
            if self.tex != 0 {
                let t = self.tex;
                glDeleteTextures(1, &t);
            }
            CGLSetCurrentContext(std::ptr::null_mut());
            if !self.ctx.is_null() {
                CGLDestroyContext(self.ctx);
            }
            if !self.pf.is_null() {
                CGLDestroyPixelFormat(self.pf);
            }
        }
    }
}
