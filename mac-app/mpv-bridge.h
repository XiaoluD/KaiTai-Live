// libmpv 的 C 头文件桥接。
//
// 不写 `import Libmpv`，是因为 libmpv 的来源不止一种（MPVKit 的 xcframework、
// Homebrew 的 /opt/homebrew/include、自己编的 /usr/local/include），
// 每种的头文件位置和模块名都不一样。用桥接头 + -Xcc -I<头文件目录> 就统一了：
// 换库只要改一个 -I 路径，源码不用动。
#ifndef KAITAI_MPV_BRIDGE_H
#define KAITAI_MPV_BRIDGE_H

#include <mpv/client.h>
#include <mpv/render.h>
// GPU 渲染路径需要 render_gl.h 里的 mpv_opengl_init_params / mpv_opengl_fbo。
#include <mpv/render_gl.h>
// Swift 的 `import OpenGL` 不暴露 gl* 函数符号，直接用 C 头文件桥接。
// gl3.h = OpenGL 3.2 core，和 mpv GPU renderer 的最低要求对齐。
#include <OpenGL/gl3.h>

#endif
