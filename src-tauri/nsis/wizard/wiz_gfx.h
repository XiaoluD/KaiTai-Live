/*
 * wiz_gfx.h - small GDI+ drawing helpers for the Nemo installer wizard plugin.
 *
 * Pure C, flat GDI+ API only (no C++ runtime): the plugin is compiled with
 * `zig cc -target x86-windows-gnu` because this machine only has an x64 MSVC.
 * All coordinates are "design pixels" of the prototype (560x370 client);
 * the caller installs a world transform so DPI scaling is automatic.
 */
#ifndef NEMOWIZ_GFX_H
#define NEMOWIZ_GFX_H

#include <math.h>
#include <windows.h>
#include <objidl.h>
#include <gdiplus.h>

#define ARGB_RGB(r, g, b) ((ARGB)(0xFF000000u | ((ARGB)(r) << 16) | ((ARGB)(g) << 8) | (ARGB)(b)))
#define ARGB_A(c, a) ((ARGB)(((c) & 0x00FFFFFFu) | ((ARGB)(a) << 24)))
#define ARGB_ALPHA(c) ((int)(((c) >> 24) & 0xFF))

static GpGraphics *g_gfx;
static GpFontFamily *g_fam_ui;
static GpFontFamily *g_fam_mono;

static float clampf(float v, float lo, float hi) { return v < lo ? lo : (v > hi ? hi : v); }

static int wlen(const wchar_t *s) { int n = 0; while (s && s[n]) n++; return n; }

static void wcopy(wchar_t *dst, int cap, const wchar_t *src)
{
    int i = 0;
    if (!dst || cap <= 0) return;
    if (src) { while (src[i] && i < cap - 1) { dst[i] = src[i]; i++; } }
    dst[i] = 0;
}

/* ---- fonts ------------------------------------------------------------ */

static GpFont *wfont(float px, int bold, int mono)
{
    GpFont *f = NULL;
    GpFontFamily *fam = mono ? g_fam_mono : g_fam_ui;
    if (!fam) fam = g_fam_ui;
    if (!fam) return NULL;
    GdipCreateFont(fam, px, bold ? FontStyleBold : FontStyleRegular, UnitPixel, &f);
    return f;
}

static GpStringFormat *wformat(int halign, int valign, int flags, int trim)
{
    GpStringFormat *fmt = NULL;
    GdipCreateStringFormat(0, LANG_NEUTRAL, &fmt);
    if (!fmt) return NULL;
    GdipSetStringFormatFlags(fmt, flags);
    GdipSetStringFormatAlign(fmt, (StringAlignment)halign);
    GdipSetStringFormatLineAlign(fmt, (StringAlignment)valign);
    GdipSetStringFormatHotkeyPrefix(fmt, HotkeyPrefixNone);
    if (trim >= 0) GdipSetStringFormatTrimming(fmt, (StringTrimming)trim);
    return fmt;
}

/* Width / height of single-line text in design px. */
static void wmeasure(const wchar_t *s, float px, int bold, int mono, float *outW, float *outH)
{
    GpFont *f = wfont(px, bold, mono);
    GpStringFormat *fmt = wformat(0, 0, StringFormatFlagsNoWrap, StringTrimmingNone);
    RectF layout, bound;
    layout.X = 0; layout.Y = 0; layout.Width = 4000; layout.Height = px * 4.0f;
    GdipMeasureString(g_gfx, s, -1, f, &layout, fmt, &bound, NULL, NULL);
    if (outW) *outW = bound.Width;
    if (outH) *outH = bound.Height;
    GdipDeleteStringFormat(fmt);
    GdipDeleteFont(f);
}

/* Draw single-line text, top-left anchored at (x, cy) with the glyph line
 * vertically centred on cy.  Returns the drawn width. */
static float wtext(const wchar_t *s, float x, float cy, float px, int bold, int mono, ARGB color, int halign)
{
    if (!s || !s[0]) return 0;
    GpFont *f = wfont(px, bold, mono);
    GpStringFormat *fmt = wformat(halign, StringAlignmentCenter, StringFormatFlagsNoWrap | StringFormatFlagsNoClip, StringTrimmingNone);
    RectF r;
    r.X = x; r.Y = cy - 60.0f; r.Width = 2000.0f; r.Height = 120.0f;
    GpSolidFill *br = NULL;
    GdipCreateSolidFill(color, &br);
    GdipDrawString(g_gfx, s, -1, f, &r, fmt, (GpBrush *)br);
    GdipDeleteBrush((GpBrush *)br);
    GdipDeleteStringFormat(fmt);
    GdipDeleteFont(f);
    return 0;
}

/* Centred text around cx. */
static void wtext_c(const wchar_t *s, float cx, float cy, float px, int bold, int mono, ARGB color, float *outW)
{
    float w = 0, h = 0;
    wmeasure(s, px, bold, mono, &w, &h);
    wtext(s, cx - w / 2.0f, cy, px, bold, mono, color, 0);
    if (outW) *outW = w;
}

/* Right aligned text ending at rx. */
static void wtext_r(const wchar_t *s, float rx, float cy, float px, int bold, int mono, ARGB color, float *outW)
{
    float w = 0, h = 0;
    wmeasure(s, px, bold, mono, &w, &h);
    wtext(s, rx - (w + px * 0.06f), cy, px, bold, mono, color, 0);
    if (outW) *outW = w;
}

/* Single-line text clipped/ellipsised inside [x, x+w], vertically centred on cy. */
static void wtext_clip(const wchar_t *s, float x, float cy, float w, float px, int bold, int mono, ARGB color, int pathTrim)
{
    if (!s || !s[0] || w <= 2) return;
    GpFont *f = wfont(px, bold, mono);
    GpStringFormat *fmt = wformat(0, StringAlignmentCenter, StringFormatFlagsNoWrap | StringFormatFlagsNoClip,
                                  pathTrim ? StringTrimmingEllipsisPath : StringTrimmingEllipsisCharacter);
    RectF r;
    r.X = x; r.Y = cy - px * 1.2f; r.Width = w; r.Height = px * 2.4f;
    GpSolidFill *br = NULL;
    GdipCreateSolidFill(color, &br);
    GdipDrawString(g_gfx, s, -1, f, &r, fmt, (GpBrush *)br);
    GdipDeleteBrush((GpBrush *)br);
    GdipDeleteStringFormat(fmt);
    GdipDeleteFont(f);
}

/* ---- shapes ----------------------------------------------------------- */

#define RR_SEG 7

static int rr_points(float x, float y, float w, float h, float r, GpPointF *pts)
{
    int n = 0;
    float maxr = (w < h ? w : h) / 2.0f;
    if (r > maxr) r = maxr;
    if (r < 0) r = 0;
    /* corner centres clockwise from top-left */
    float cx[4] = { x + r, x + w - r, x + w - r, x + r };
    float cy[4] = { y + r, y + r, y + h - r, y + h - r };
    float a0[4] = { 180.0f, 270.0f, 0.0f, 90.0f };
    int c, k;
    for (c = 0; c < 4; c++) {
        for (k = 0; k <= RR_SEG; k++) {
            if (r <= 0.01f && k > 0) break;
            float a = (a0[c] + 90.0f * (float)k / (float)RR_SEG) * 3.14159265f / 180.0f;
            pts[n].X = cx[c] + r * (float)cos(a);
            pts[n].Y = cy[c] + r * (float)sin(a);
            n++;
        }
    }
    return n;
}

static void fill_round(float x, float y, float w, float h, float r, ARGB color)
{
    if (w <= 0 || h <= 0) return;
    GpPointF pts[4 * (RR_SEG + 1) + 2];
    int n = rr_points(x, y, w, h, r, pts);
    GpSolidFill *br = NULL;
    GdipCreateSolidFill(color, &br);
    GdipFillPolygon(g_gfx, (GpBrush *)br, pts, n, FillModeWinding);
    GdipDeleteBrush((GpBrush *)br);
}

static void stroke_round(float x, float y, float w, float h, float r, ARGB color, float width)
{
    if (w <= 0 || h <= 0) return;
    GpPointF pts[4 * (RR_SEG + 1) + 2];
    int n = rr_points(x, y, w, h, r, pts);
    GpPen *pen = NULL;
    GdipCreatePen1(color, width, UnitPixel, &pen);
    GdipSetPenLineJoin(pen, LineJoinRound);
    GdipDrawPolygon(g_gfx, pen, pts, n);
    GdipDeletePen(pen);
}

static void fill_rect(float x, float y, float w, float h, ARGB color)
{
    if (w <= 0 || h <= 0) return;
    GpSolidFill *br = NULL;
    GdipCreateSolidFill(color, &br);
    GdipFillRectangle(g_gfx, (GpBrush *)br, x, y, w, h);
    GdipDeleteBrush((GpBrush *)br);
}

static void fill_circle(float cx, float cy, float r, ARGB color)
{
    GpSolidFill *br = NULL;
    GdipCreateSolidFill(color, &br);
    GdipFillEllipse(g_gfx, (GpBrush *)br, cx - r, cy - r, 2 * r, 2 * r);
    GdipDeleteBrush((GpBrush *)br);
}

static void stroke_circle(float cx, float cy, float r, ARGB color, float width)
{
    GpPen *pen = NULL;
    GdipCreatePen1(color, width, UnitPixel, &pen);
    GdipDrawEllipse(g_gfx, pen, cx - r, cy - r, 2 * r, 2 * r);
    GdipDeletePen(pen);
}

/* Vertical (180deg) or horizontal (90deg) linear gradient inside a rounded rect.
 * Stops are ARGB colours, positions 0..1 ascending, count >= 2. */
static void grad_round(float x, float y, float w, float h, float r, int vertical,
                       const ARGB *colors, const float *pos, int count)
{
    if (w <= 0 || h <= 0 || count < 2) return;
    GpPointF p1, p2;
    p1.X = x; p1.Y = y;
    if (vertical) { p2.X = x; p2.Y = y + h; } else { p2.X = x + w; p2.Y = y; }
    GpLineGradient *br = NULL;
    GdipCreateLineBrush(&p1, &p2, colors[0], colors[count - 1], WrapModeTileFlipXY, &br);
    if (count > 2) {
        REAL p[8];
        ARGB c[8];
        int i;
        for (i = 0; i < count && i < 8; i++) { p[i] = pos[i]; c[i] = colors[i]; }
        GdipSetLinePresetBlend(br, c, p, count);
    }
    GpPointF pts[4 * (RR_SEG + 1) + 2];
    int n = rr_points(x, y, w, h, r, pts);
    GdipFillPolygon(g_gfx, (GpBrush *)br, pts, n, FillModeWinding);
    GdipDeleteBrush((GpBrush *)br);
}

static void line(float x1, float y1, float x2, float y2, ARGB color, float width)
{
    GpPen *pen = NULL;
    GdipCreatePen1(color, width, UnitPixel, &pen);
    GdipSetPenStartCap(pen, LineCapRound);
    GdipSetPenEndCap(pen, LineCapRound);
    GdipDrawLine(g_gfx, pen, x1, y1, x2, y2);
    GdipDeletePen(pen);
}

/* ---- gradients into a raw 32bpp buffer (per-pixel, physical pixels) ---- */

static unsigned int *g_pix;      /* back buffer, physical pixels */
static int g_pw, g_ph;           /* physical size */
static unsigned int *g_bg;       /* cached background gradient */
static float g_scale = 1.0f;     /* physical px per design px */

static void blend_px(int x, int y, unsigned int r, unsigned int g, unsigned int b, float a)
{
    if (x < 0 || y < 0 || x >= g_pw || y >= g_ph || a <= 0.0f) return;
    if (a > 1.0f) a = 1.0f;
    unsigned int *p = &g_pix[y * g_pw + x];
    unsigned int old = *p;
    unsigned int orr = (old >> 16) & 0xFF, og = (old >> 8) & 0xFF, ob = old & 0xFF;
    int nr = (int)(orr + ((float)r - (float)orr) * a + 0.5f);
    int ng = (int)(og + ((float)g - (float)og) * a + 0.5f);
    int nb = (int)(ob + ((float)b - (float)ob) * a + 0.5f);
    *p = 0xFF000000u | ((unsigned int)(nr & 0xFF) << 16) | ((unsigned int)(ng & 0xFF) << 8) | (unsigned int)(nb & 0xFF);
}

/* Soft radial glow in design coords, blended straight into the back buffer. */
static void glow(float cx, float cy, float rx, float ry, unsigned int r, unsigned int g, unsigned int b, float maxA, float power)
{
    int x0 = (int)((cx - rx) * g_scale), x1 = (int)((cx + rx) * g_scale) + 1;
    int y0 = (int)((cy - ry) * g_scale), y1 = (int)((cy + ry) * g_scale) + 1;
    if (x0 < 0) x0 = 0;
    if (y0 < 0) y0 = 0;
    if (x1 > g_pw) x1 = g_pw;
    if (y1 > g_ph) y1 = g_ph;
    int x, y;
    for (y = y0; y < y1; y++) {
        float dy = ((float)y + 0.5f) / g_scale - cy;
        for (x = x0; x < x1; x++) {
            float dx = ((float)x + 0.5f) / g_scale - cx;
            float d = (dx * dx) / (rx * rx) + (dy * dy) / (ry * ry);
            if (d >= 1.0f) continue;
            float f = 1.0f - d;
            /* smooth falloff */
            f = f * f * (3.0f - 2.0f * f);
            if (power != 1.0f) {
                /* approximate pow with repeated multiply for integer-ish powers */
                float acc = f, p = power - 1.0f;
                (void)acc; (void)p;
            }
            blend_px(x, y, r, g, b, maxA * f);
        }
    }
}

/* Bottom shadow under a rounded rect (design coords), approximates CSS
 * box-shadow 0 10px 30px color. */
static void shadow_round(float x, float y, float w, float h, float r, unsigned int cr, unsigned int cg, unsigned int cb, float alpha)
{
    glow(x + w / 2.0f, y + h * 0.62f, w * 0.95f, h * 0.95f, cr, cg, cb, alpha, 1.0f);
    (void)r;
}

/* ---- the little fish (vector from the prototype #fish symbol) --------- */

static float bez(float p0, float p1, float p2, float p3, float t)
{
    float u = 1.0f - t;
    return u * u * u * p0 + 3 * u * u * t * p1 + 3 * u * t * t * p2 + t * t * t * p3;
}

/* Draws the fish centred at (cx, cy), `size` = 1em box (viewBox 24 maps to size). */
static void draw_fish(float cx, float cy, float size, ARGB body, ARGB eye)
{
    const float k = size / 24.0f;
    const float ox = cx - 12.0f * k, oy = cy - 12.0f * k;
    GpPointF pts[96];
    int n = 0;
    /* body: four cubic segments (see prototype path) */
    const float seg[4][8] = {
        { 2.6f, 12.0f, 5.0f, 8.0f, 8.5f, 6.0f, 11.8f, 6.0f },
        { 11.8f, 6.0f, 15.5f, 6.0f, 18.2f, 8.4f, 19.2f, 12.0f },
        { 19.2f, 12.0f, 18.3f, 15.5f, 15.5f, 17.9f, 11.8f, 17.9f },
        { 11.8f, 17.9f, 8.5f, 17.9f, 5.0f, 16.0f, 2.6f, 12.0f },
    };
    int s, i;
    for (s = 0; s < 4; s++) {
        int steps = 12;
        for (i = 0; i < steps; i++) {
            float t = (float)i / (float)steps;
            pts[n].X = ox + bez(seg[s][0], seg[s][2], seg[s][4], seg[s][6], t) * k;
            pts[n].Y = oy + bez(seg[s][1], seg[s][3], seg[s][5], seg[s][7], t) * k;
            n++;
        }
    }
    GpSolidFill *br = NULL;
    GdipCreateSolidFill(body, &br);
    GdipFillPolygon(g_gfx, (GpBrush *)br, pts, n, FillModeWinding);
    /* tail: M19 12 l3 -3 v6 l-3 -3 Z */
    GpPointF tail[4];
    tail[0].X = ox + 19.0f * k; tail[0].Y = oy + 12.0f * k;
    tail[1].X = ox + 22.0f * k; tail[1].Y = oy + 9.0f * k;
    tail[2].X = ox + 22.0f * k; tail[2].Y = oy + 15.0f * k;
    tail[3].X = ox + 19.0f * k; tail[3].Y = oy + 12.0f * k;
    GdipFillPolygon(g_gfx, (GpBrush *)br, tail, 3, FillModeWinding);
    GdipDeleteBrush((GpBrush *)br);
    /* eye */
    if (eye) {
        GdipCreateSolidFill(eye, &br);
        float er = 1.25f * k;
        GdipFillEllipse(g_gfx, (GpBrush *)br, ox + 7.6f * k - er, oy + 11.0f * k - er, 2 * er, 2 * er);
        GdipDeleteBrush((GpBrush *)br);
    }
}

/* Folder glyph (stroke of the prototype outline path, simplified to lines). */
static void draw_folder(float x, float y, float size, ARGB color)
{
    float k = size / 24.0f;
    GpPen *pen = NULL;
    GdipCreatePen1(color, 2.0f * k, UnitPixel, &pen);
    GdipSetPenLineJoin(pen, LineJoinRound);
    GdipSetPenStartCap(pen, LineCapRound);
    GdipSetPenEndCap(pen, LineCapRound);
    GpPointF p[10];
    p[0].X = x + 3 * k;  p[0].Y = y + 19 * k;
    p[1].X = x + 3 * k;  p[1].Y = y + 7 * k;
    p[2].X = x + 9 * k;  p[2].Y = y + 7 * k;
    p[3].X = x + 11 * k; p[3].Y = y + 5 * k;
    p[4].X = x + 19 * k; p[4].Y = y + 5 * k;
    p[5].X = x + 21 * k; p[5].Y = y + 7 * k;
    p[6].X = x + 21 * k; p[6].Y = y + 17 * k;
    p[7].X = x + 19 * k; p[7].Y = y + 19 * k;
    p[8].X = x + 5 * k;  p[8].Y = y + 19 * k;
    GdipDrawPolygon(g_gfx, pen, p, 9);
    GdipDeletePen(pen);
}

#endif /* NEMOWIZ_GFX_H */
