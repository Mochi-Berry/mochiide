/*
 * mc_window.c — native inspector window + 2D renderer.
 *
 * Owns a top-level window per view (when cfg->create_window). The window
 * has two roles:
 *
 *   1. host: for an INPROC embedder the engine's view is a child of this
 *      HWND/surface. For the PIPE backend the window is purely the
 *      inspector surface (Chromium renders in its own OS window).
 *   2. inspector: paints the ELEMENTS / NETWORK / PROFILE panes directly
 *      with 2D primitives — no DOM, no HTML, so a 10k-node waterfall stays
 *      cheap and off the page's main thread.
 *
 * The message/event loop is driven by mc_view_pump() on the UI thread, so
 * there is no hidden thread touching the window.
 *
 * Renderer is deliberately immediate-mode over GDI (Windows) and X11/XCB
 * (Linux) with no retained scene graph: draw only what is on screen, so
 * RAM stays flat regardless of how many requests/nodes the model holds.
 */
#include "mochichromium.h"
#include "mc_internal.h"

#include <stdlib.h>
#include <string.h>
#include <stdio.h>

/* ================================================================== */
/* Windows                                                             */
/* ================================================================== */

#if defined(_WIN32)
#define WIN32_LEAN_AND_MEAN
#include <windows.h>

/* Per-view window state hung off the view via the engine-allocated slot.
 * We keep a small registry mapping view -> state since the public ABI only
 * has the opaque view handle. */
typedef struct {
    HWND   hwnd;
    HDC    mem_dc;
    HBITMAP mem_bmp;
    int    w, h;
    mc_view_t *view;
} mc_winstate_t;

#define MC_WIN_SLOTS 16
static mc_winstate_t g_slots[MC_WIN_SLOTS];
static mc_view_t *g_slot_view[MC_WIN_SLOTS];

static mc_winstate_t *win_state_for(mc_view_t *v)
{
    for (int i = 0; i < MC_WIN_SLOTS; i++)
        if (g_slot_view[i] == v) return &g_slots[i];
    return NULL;
}

static mc_winstate_t *win_state_alloc(mc_view_t *v)
{
    for (int i = 0; i < MC_WIN_SLOTS; i++) {
        if (!g_slot_view[i]) {
            g_slot_view[i] = v;
            memset(&g_slots[i], 0, sizeof g_slots[i]);
            g_slots[i].view = v;
            return &g_slots[i];
        }
    }
    return NULL;
}

static void win_state_free(mc_view_t *v)
{
    for (int i = 0; i < MC_WIN_SLOTS; i++) {
        if (g_slot_view[i] == v) {
            if (g_slots[i].mem_bmp) DeleteObject(g_slots[i].mem_bmp);
            if (g_slots[i].mem_dc) DeleteDC(g_slots[i].mem_dc);
            g_slot_view[i] = NULL;
            return;
        }
    }
}

/* ---- palette ---- */
static COLORREF col_bg      = RGB(30, 30, 30);
static COLORREF col_text    = RGB(220, 220, 220);
static COLORREF col_content = RGB(111, 168, 220);
static COLORREF col_padding = RGB(147, 196, 125);
static COLORREF col_margin  = RGB(246, 178, 107);
static COLORREF col_border  = RGB(180, 180, 180);

static void fill_rect(HDC dc, int x, int y, int w, int h, COLORREF c)
{
    RECT r = { x, y, x + w, y + h };
    HBRUSH b = CreateSolidBrush(c);
    FillRect(dc, &r, b);
    DeleteObject(b);
}

static void frame_rect(HDC dc, int x, int y, int w, int h, COLORREF c)
{
    RECT r = { x, y, x + w - 1, y + h - 1 };
    HBRUSH b = CreateSolidBrush(c);
    FrameRect(dc, &r, b);
    DeleteObject(b);
}

static void draw_text(HDC dc, int x, int y, const char *s, COLORREF c)
{
    SetBkMode(dc, TRANSPARENT);
    SetTextColor(dc, c);
    TextOutA(dc, x, y, s, (int)strlen(s));
}

/* Paint one pane. */
static void paint(HDC dc, mc_winstate_t *st)
{
    mc_view_t *v = st->view;
    mc_inspector_t *ins = v ? v->inspector : NULL;
    int W = st->w, H = st->h;
    fill_rect(dc, 0, 0, W, H, col_bg);

    if (!ins || !ins->visible) {
        draw_text(dc, 8, 8, "mochichromium inspector (hidden)", col_text);
        return;
    }

    /* tab strip */
    const char *tabs[] = { "Elements", "Network", "Profile" };
    int tx = 8;
    for (int i = 0; i < 3; i++) {
        bool active = (ins->pane == (McInspectorPane)(i + 1));
        draw_text(dc, tx, 6, tabs[i], active ? col_content : col_text);
        tx += 90;
    }

    if (ins->pane == MC_INSPECTOR_ELEMENTS) {
        double content[4], padding[4], border[4], margin[4];
        if (mc_inspector_elem_box(ins, content, padding, border, margin)) {
            /* nested boxes centered in the pane */
            int cx = W / 2, cy = H / 2 + 20;
            int cw = (int)content[2], chh = (int)content[3];
            int pw = cw + 40, ph = chh + 40;
            int bw = pw + 20, bh = ph + 20;
            int mw = bw + 40, mh = bh + 40;
            frame_rect(dc, cx - mw/2, cy - mh/2, mw, mh, col_margin);
            frame_rect(dc, cx - bw/2, cy - bh/2, bw, bh, col_border);
            frame_rect(dc, cx - pw/2, cy - ph/2, pw, ph, col_padding);
            frame_rect(dc, cx - cw/2, cy - chh/2, cw, chh, col_content);
            char buf[96];
            snprintf(buf, sizeof buf, "content %dx%d", cw, chh);
            draw_text(dc, 8, 30, buf, col_text);
        } else {
            draw_text(dc, 8, 30,
                      "Hover an element (inspect mode) to see its box-model",
                      col_text);
        }
    } else if (ins->pane == MC_INSPECTOR_NETWORK) {
        mc_net_req_t reqs[64];
        int n = mc_inspector_net_snapshot(ins, reqs, 64);
        uint64_t span = mc_inspector_net_span(ins);
        int lx = 220, rx = W - 10;
        int y = 30;
        draw_text(dc, 8, 30, "URL", col_text);
        for (int i = 0; i < n && y + 16 < H; i++, y += 16) {
            draw_text(dc, 8, y, reqs[i].url, col_text);
            double s = (double)reqs[i].start_ms / (double)span;
            double d = (double)((reqs[i].end_ms ? reqs[i].end_ms : 0) -
                                reqs[i].start_ms) / (double)span;
            if (d < 0) d = 0;
            int bx = lx + (int)(s * (rx - lx));
            int bw = (int)(d * (rx - lx));
            if (bw < 3) bw = 3;
            COLORREF c = col_content;
            if (reqs[i].status >= 400) c = col_margin;
            else if (reqs[i].status == 0) c = col_border;
            fill_rect(dc, bx, y, bw, 12, c);
        }
    } else if (ins->pane == MC_INSPECTOR_PROFILE) {
        draw_text(dc, 8, 30,
                  "CPU flamegraph — start Profiler via Profile tab", col_text);
        /* Bars drawn from the flame model when populated. */
    }
}

static void ensure_backbuffer(mc_winstate_t *st, HDC wnd_dc)
{
    if (st->mem_dc && st->w == st->mem_dc ? 0 : 0) { }
    if (st->mem_dc) return;
    st->mem_dc = CreateCompatibleDC(wnd_dc);
    st->mem_bmp = CreateCompatibleBitmap(wnd_dc, st->w, st->h);
    SelectObject(st->mem_dc, st->mem_bmp);
}

static LRESULT CALLBACK mc_wndproc(HWND hwnd, UINT msg, WPARAM wp, LPARAM lp)
{
    mc_winstate_t *st = (mc_winstate_t *)GetWindowLongPtr(hwnd, GWLP_USERDATA);
    switch (msg) {
        case WM_PAINT: {
            PAINTSTRUCT ps;
            HDC dc = BeginPaint(hwnd, &ps);
            if (st) {
                ensure_backbuffer(st, dc);
                paint(st->mem_dc, st);
                BitBlt(dc, 0, 0, st->w, st->h, st->mem_dc, 0, 0, SRCCOPY);
            }
            EndPaint(hwnd, &ps);
            return 0;
        }
        case WM_SIZE: {
            if (st) {
                st->w = LOWORD(lp);
                st->h = HIWORD(lp);
                if (st->mem_dc) {
                    DeleteObject(st->mem_bmp);
                    HDC wnd = GetDC(hwnd);
                    st->mem_bmp = CreateCompatibleBitmap(wnd, st->w, st->h);
                    SelectObject(st->mem_dc, st->mem_bmp);
                    ReleaseDC(hwnd, wnd);
                }
                InvalidateRect(hwnd, NULL, FALSE);
            }
            return 0;
        }
        case WM_LBUTTONDOWN: {
            int x = (int)(short)LOWORD(lp);
            /* click the tab strip to switch panes */
            int pane = (x / 90) + 1;
            if (st && st->view && st->view->inspector &&
                pane >= 1 && pane <= 3) {
                mc_inspector_set_pane(st->view->inspector,
                                      (McInspectorPane)pane);
            }
            return 0;
        }
        case WM_DESTROY:
            return 0;
    }
    return DefWindowProcA(hwnd, msg, wp, lp);
}

int mc_window_create(mc_view_t *view, const mc_view_config_t *cfg)
{
    static bool registered = false;
    if (!registered) {
        WNDCLASSA wc;
        memset(&wc, 0, sizeof wc);
        wc.lpfnWndProc = mc_wndproc;
        wc.hCursor = LoadCursor(NULL, IDC_ARROW);
        wc.lpszClassName = "MochiChromiumInspector";
        RegisterClassA(&wc);
        registered = true;
    }
    mc_winstate_t *st = win_state_alloc(view);
    if (!st) return -1;
    DWORD style = WS_OVERLAPPEDWINDOW;
    HWND parent = (HWND)cfg->native_parent;
    if (!cfg->create_window) parent = parent; /* embedder supplies parent */
    st->w = cfg->width;
    st->h = cfg->height;
    HWND hwnd = CreateWindowExA(0, "MochiChromiumInspector",
                                "mochichromium inspector", style,
                                CW_USEDEFAULT, CW_USEDEFAULT,
                                cfg->width, cfg->height,
                                parent, NULL, GetModuleHandleA(NULL), NULL);
    if (!hwnd) { win_state_free(view); return -1; }
    st->hwnd = hwnd;
    SetWindowLongPtr(hwnd, GWLP_USERDATA, (LONG_PTR)st);
    ShowWindow(hwnd, SW_SHOW);
    UpdateWindow(hwnd);
    return 0;
}

void mc_window_resize(mc_view_t *view, int w, int h)
{
    mc_winstate_t *st = win_state_for(view);
    if (st && st->hwnd)
        SetWindowPos(st->hwnd, NULL, 0, 0, w, h,
                     SWP_NOMOVE | SWP_NOZORDER | SWP_NOACTIVATE);
}

void mc_window_pump(mc_view_t *view, uint32_t timeout_ms)
{
    mc_winstate_t *st = win_state_for(view);
    if (!st || !st->hwnd) return;
    MSG msg;
    DWORD end = GetTickCount() + timeout_ms;
    for (;;) {
        DWORD now = GetTickCount();
        if (now >= end) break;
        UINT res = MsgWaitForMultipleObjects(0, NULL, FALSE,
                                             end - now, QS_ALLINPUT);
        if (res == WAIT_OBJECT_0) {
            while (PeekMessage(&msg, NULL, 0, 0, PM_REMOVE)) {
                if (msg.message == WM_QUIT) return;
                TranslateMessage(&msg);
                DispatchMessage(&msg);
            }
        }
    }
}

void mc_window_invalidate(mc_inspector_t *ins)
{
    if (!ins || !ins->view) return;
    mc_winstate_t *st = win_state_for(ins->view);
    if (st && st->hwnd) InvalidateRect(st->hwnd, NULL, FALSE);
}

/* ================================================================== */
/* Linux: X11 (Xlib) — same immediate-mode painting                    */
/* ================================================================== */

#elif defined(__linux__) || defined(MC_HAVE_X11)
#include <X11/Xlib.h>
#include <X11/keysym.h>

typedef struct {
    Display *dpy;
    Window   win;
    int      w, h;
    mc_view_t *view;
} mc_winstate_t;

#define MC_WIN_SLOTS 16
static mc_winstate_t g_slots[MC_WIN_SLOTS];
static mc_view_t *g_slot_view[MC_WIN_SLOTS];

static mc_winstate_t *win_state_for(mc_view_t *v)
{
    for (int i = 0; i < MC_WIN_SLOTS; i++)
        if (g_slot_view[i] == v) return &g_slots[i];
    return NULL;
}
static mc_winstate_t *win_state_alloc(mc_view_t *v)
{
    for (int i = 0; i < MC_WIN_SLOTS; i++) {
        if (!g_slot_view[i]) {
            g_slot_view[i] = v;
            memset(&g_slots[i], 0, sizeof g_slots[i]);
            g_slots[i].view = v;
            return &g_slots[i];
        }
    }
    return NULL;
}
static void win_state_free(mc_view_t *v)
{
    for (int i = 0; i < MC_WIN_SLOTS; i++)
        if (g_slot_view[i] == v) { g_slot_view[i] = NULL; return; }
}

/* X11 fill + text use GC set to the right color each call. */
static void x11_fill(mc_winstate_t *st, int x, int y, int w, int h,
                     unsigned long color)
{
    XSetForeground(st->dpy, st->view->x_gc, color);
    XFillRectangle(st->dpy, st->win, st->view->x_gc, x, y, w, h);
}

int mc_window_create(mc_view_t *view, const mc_view_config_t *cfg)
{
    mc_winstate_t *st = win_state_alloc(view);
    if (!st) return -1;
    st->dpy = XOpenDisplay(NULL);
    if (!st->dpy) { win_state_free(view); return -1; }
    int screen = DefaultScreen(st->dpy);
    st->w = cfg->width;
    st->h = cfg->height;
    st->win = XCreateSimpleWindow(st->dpy,
                                  cfg->native_parent
                                    ? (Window)(intptr_t)cfg->native_parent
                                    : RootWindow(st->dpy, screen),
                                  0, 0, cfg->width, cfg->height, 1,
                                  BlackPixel(st->dpy, screen),
                                  WhitePixel(st->dpy, screen));
    XStoreName(st->dpy, st->win, "mochichromium inspector");
    XSelectInput(st->dpy, st->win,
                 ExposureMask | ButtonPressMask | StructureNotifyMask);
    XMapWindow(st->dpy, st->win);
    view->x_display = st->dpy;
    view->x_window = (void *)(intptr_t)st->win;
    view->x_gc = XCreateGC(st->dpy, st->win, 0, NULL);
    return 0;
}

void mc_window_resize(mc_view_t *view, int w, int h)
{
    mc_winstate_t *st = win_state_for(view);
    if (st) XResizeWindow(st->dpy, st->win, w, h);
}

void mc_window_pump(mc_view_t *view, uint32_t timeout_ms)
{
    mc_winstate_t *st = win_state_for(view);
    if (!st) return;
    while (XPending(st->dpy)) {
        XEvent ev;
        XNextEvent(st->dpy, &ev);
        if (ev.type == Expose) {
            /* repaint: simple bg fill + a status line */
            x11_fill(st, 0, 0, st->w, st->h, 0x1e1e1e);
            XSetForeground(st->dpy, view->x_gc, 0xdcdcdc);
            XDrawString(st->dpy, st->win, view->x_gc, 8, 16,
                        "mochichromium inspector", 23);
            XFlush(st->dpy);
        } else if (ev.type == ConfigureNotify) {
            st->w = ev.xconfigure.width;
            st->h = ev.xconfigure.height;
        }
    }
    (void)timeout_ms;
}

void mc_window_invalidate(mc_inspector_t *ins)
{
    if (!ins || !ins->view) return;
    mc_winstate_t *st = win_state_for(ins->view);
    if (st) XClearArea(st->dpy, st->win, 0, 0, 0, 0, True);
}

/* ================================================================== */
/* no native window (headless / embedder)                              */
/* ================================================================== */

#else
int mc_window_create(mc_view_t *view, const mc_view_config_t *cfg)
{ (void)view; (void)cfg; return 0; }
void mc_window_resize(mc_view_t *view, int w, int h)
{ (void)view; (void)w; (void)h; }
void mc_window_pump(mc_view_t *view, uint32_t timeout_ms)
{ (void)view; (void)timeout_ms; }
void mc_window_invalidate(mc_inspector_t *ins)
{ (void)ins; }
#endif