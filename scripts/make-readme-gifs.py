#!/usr/bin/env python
"""Generate two looping GIFs for the README.

Output (repo-relative, referenced from README.md as public/media/...):
  public/media/dashboard.gif  — dark dashboard with a live-drawing spend chart
                                and ticking KPI tiles.
  public/media/capi-loop.gif  — the Meta Conversions API loop: a glowing
                                pulse travels Lead -> Attribute -> CAPI ->
                                Meta -> more leads, highlighting each node.

Run:  python scripts/make-readme-gifs.py
"""
import math
import os
from PIL import Image, ImageDraw, ImageFont

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
MEDIA = os.path.join(ROOT, "public", "media")
os.makedirs(MEDIA, exist_ok=True)

# ---- theme (from src/app/globals.css) ------------------------------------
BG      = (11, 15, 23)
PANEL   = (18, 24, 38)
LINE    = (35, 44, 64)
TEXT    = (230, 235, 245)
MUTED   = (138, 148, 168)
ACCENT  = (79, 140, 255)   # --accent
GOOD    = (62, 207, 142)   # --good
WARN    = (245, 184, 61)   # --warn
BAD     = (255, 107, 107)  # --bad

FONT = r"C:\Windows\Fonts\segoeui.ttf"

def font(sz):
    try:
        return ImageFont.truetype(FONT, sz)
    except Exception:
        return ImageFont.load_default()

def ease(t):
    """smooth ease-in-out"""
    return t * t * (3 - 2 * t)

# ============================================================================
# 1. DASHBOARD GIF
# ============================================================================

def build_dashboard():
    W, H = 480, 320
    N = 36  # frames per loop
    frames = []
    chart = []
    base_w = 30

    # a plausible "cost" curve — dips and rises, normalized to [0,1]
    for i in range(60):
        x = i / 59.0
        v = (0.5
             + 0.35 * math.sin(x * math.pi * 2.2)
             + 0.12 * math.sin(x * math.pi * 6.0)
             - 0.15 * x)
        v = max(0.0, min(1.0, v))
        chart.append(v)

    # chart lives INSIDE the panel (panel: y 116..250, title at 126)
    chart_x0, chart_x1 = 44, 444
    chart_ytop, chart_ybot = 152, 232

    def px(i):
        return int(chart_x0 + (i / (len(chart) - 1)) * (chart_x1 - chart_x0))

    def py(val):
        # val is normalized 0..1 -> chart_ybot (0) .. chart_ytop (1)
        return int(chart_ybot - val * (chart_ybot - chart_ytop))

    for f in range(N):
        img = Image.new("RGB", (W, H), BG)
        d = ImageDraw.Draw(img)

        # header bar
        d.rectangle([0, 0, W, 34], fill=PANEL)
        d.line([0, 34, W, 34], fill=LINE)
        d.text((16, 9), "Xacqora · Dashboard", fill=TEXT, font=font(15))
        # live pill
        pulse = (f % 8) / 8.0
        dot_alpha = int(60 + 195 * abs(math.sin(pulse * math.pi)))
        dot_col = (GOOD[0], GOOD[1], GOOD[2])
        d.ellipse([W - 64, 11, W - 52, 23], fill=dot_col)
        d.text((W - 48, 9), "live", fill=MUTED, font=font(13))

        # KPI tiles (top row) — numbers tick up with the frame
        tiles = [
            ("Leads", "1,284", TEXT),
            ("Cost", f"${(2840 + int(f * 3.4)):,}", ACCENT),
            ("Spend / lead", f"${(19.2 + f * 0.03):.1f}", MUTED),
            ("Conv. ROI", f"{(1.4 + f * 0.012):.2f}x", GOOD),
        ]
        tw = (W - 32) // 4
        for i, (label, val, col) in enumerate(tiles):
            x0 = 16 + i * tw
            d.rounded_rectangle([x0, 48, x0 + tw - 10, 100], 8, fill=PANEL, outline=LINE)
            d.text((x0 + 8, 54), label, fill=MUTED, font=font(10))
            d.text((x0 + 8, 72), val, fill=col, font=font(18))

        # chart panel
        d.rounded_rectangle([16, 116, W - 16, 250], 8, fill=PANEL, outline=LINE)
        d.text((32, 126), "Cost vs. spend — last 30 days", fill=TEXT, font=font(12))
        # gridlines
        for gy in range(chart_ytop - 6, chart_ybot + 4, 18):
            d.line([chart_x0 - 8, gy, chart_x1, gy], fill=LINE, width=1)

        # animate: reveal the chart left->right across the loop, then hold
        reveal_frac = min(1.0, f / (N - 1))
        npts = int(max(2, reveal_frac * len(chart)))
        pts = [(px(i), py(chart[i])) for i in range(npts)]

        # area fill under the curve (faint accent)
        if len(pts) > 1:
            poly = [(pts[0][0], chart_ybot)] + pts + [(pts[-1][0], chart_ybot)]
            for j in range(len(poly) - 1):
                d.line([poly[j], poly[j + 1]], fill=(40, 60, 100), width=1)
            # soft fill (approx) — fill the region between curve and baseline
            d.polygon(poly, fill=(30, 46, 84))

        # the line
        if len(pts) > 1:
            d.line(pts, fill=ACCENT, width=3, joint="curve")
            # glowing head dot at the last revealed point
            hx, hy = pts[-1]
            glow = 4 + int(3 * abs(math.sin((f / N) * math.pi * 2)))
            for r in range(glow, 0, -2):
                a = int(120 * (r / glow))
                d.ellipse([hx - r, hy - r, hx + r, hy + r],
                          fill=(ACCENT[0] + a // 2, ACCENT[1] + a // 2, min(255, ACCENT[2] + a)))
            d.ellipse([hx - 3, hy - 3, hx + 3, hy + 3], fill=TEXT)

        # bottom stat strip
        y0 = 264
        stats = [
            ("Registered", "342", GOOD),
            ("Attended", "128", ACCENT),
            ("Purchased", "47", WARN),
            ("Lost", "21", BAD),
        ]
        sw = (W - 48) // 4
        d.rounded_rectangle([16, y0 - 8, W - 16, y0 + 44], 8, fill=PANEL, outline=LINE)
        for i, (label, val, col) in enumerate(stats):
            x0 = 16 + i * sw + 12
            d.text((x0, y0 + 2), val, fill=col, font=font(16))
            d.text((x0, y0 + 24), label, fill=MUTED, font=font(9))

        frames.append(img)

    frames[0].save(
        os.path.join(MEDIA, "dashboard.gif"),
        save_all=True,
        append_images=frames[1:],
        duration=70,
        loop=0,
        optimize=True,
    )
    print("wrote", os.path.join(MEDIA, "dashboard.gif"))


# ============================================================================
# 2. CAPI LOOP GIF
# ============================================================================

def build_capi_loop():
    W, H = 520, 380
    cx, cy = W // 2, 220
    R = 108
    N = 44

    def ang(idx):
        return -math.pi / 2 + idx * (2 * math.pi / 5)

    pos = [(cx + R * math.cos(a), cy + R * math.sin(a)) for a in [ang(i) for i in range(5)]]
    labels = ["Lead", "Attribute", "CAPI send", "Meta learns", "More buyers"]
    sub = [
        "form fill / fbclid",
        "phone-first + last-click",
        "Registered · Attended · Purchase",
        "finds more lookalikes",
        "they come back to buy",
    ]
    cols = [TEXT, ACCENT, GOOD, WARN, BAD]
    # short letter glyphs inside each node (no emoji — crisp + renders everywhere,
    # no tofu boxes)
    glyphs = ["L", "A", "C", "M", "B"]
    fnode = font(20)

    frames = []

    for f in range(N):
        img = Image.new("RGB", (W, H), BG)
        d = ImageDraw.Draw(img)

        # title
        d.text((20, 16), "The Meta CAPI loop", fill=TEXT, font=font(16))
        d.text((20, 38), "send real outcomes back so Meta finds buyers, not just clicks",
               fill=MUTED, font=font(10))

        # ring connecting nodes
        d.ellipse([cx - R, cy - R, cx + R, cy + R], outline=LINE, width=2)

        active = int((f / N) * 5) % 5

        # draw nodes
        for i in range(5):
            x, y = pos[i]
            active_i = (i == active)
            r = 27 if active_i else 22
            ring = cols[i]
            d.ellipse([x - r, y - r, x + r, y + r],
                      fill=PANEL,
                      outline=ring,
                      width=3 if active_i else 2)
            # subtle glow for the active node (3 soft rings, low alpha)
            if active_i:
                for k, rr in enumerate((r + 3, r + 6, r + 9)):
                    a = (60, 34, 16)[k]
                    d.ellipse([x - rr, y - rr, x + rr, y + rr],
                              outline=(min(255, ring[0] + a), min(255, ring[1] + a), min(255, ring[2] + a)))
            g = glyphs[i]
            gw = d.textlength(g, font=fnode)
            d.text((x - gw / 2, y - 11), g, fill=ring if active_i else TEXT, font=fnode)

        # labels placed outside the circle, clamped to the canvas
        for i in range(5):
            x, y = pos[i]
            dx = math.cos(ang(i))
            dy = math.sin(ang(i))
            side = dx >= 0  # right vs left of the circle
            # anchor labels to the outer side so they don't sit over the ring
            lx = int(x + dx * 44)
            ly = int(y + dy * 44)
            tw = d.textlength(labels[i], font=font(13))
            if side:
                tx = lx - 12
            else:
                tx = lx - tw + 12
            ty = max(52, ly - 20)
            tx = max(8, min(W - tw - 8, tx))
            d.text((tx, ty), labels[i], fill=cols[i] if i == active else TEXT, font=font(13))
            stw = d.textlength(sub[i], font=font(8))
            stx = max(8, min(W - stw - 8, tx))
            d.text((stx, ty + 16), sub[i], fill=MUTED, font=font(8))

        # travelling pulse on the arc
        t = (f / N) * 5
        i0 = int(t) % 5
        i1 = (i0 + 1) % 5
        frac = t - int(t)
        p0, p1 = pos[i0], pos[i1]
        px = int(p0[0] + (p1[0] - p0[0]) * frac)
        py = int(p0[1] + (p1[1] - p0[1]) * frac)
        for rr in range(8, 0, -1):
            a = int(150 * (rr / 8))
            d.ellipse([px - rr, py - rr, px + rr, py + rr],
                      fill=(GOOD[0] + a // 2, min(255, GOOD[1] + a // 2), GOOD[2] + a // 3))
        d.ellipse([px - 4, py - 4, px + 4, py + 4], fill=GOOD)

        frames.append(img)

    frames[0].save(
        os.path.join(MEDIA, "capi-loop.gif"),
        save_all=True,
        append_images=frames[1:],
        duration=65,
        loop=0,
        optimize=True,
    )
    print("wrote", os.path.join(MEDIA, "capi-loop.gif"))


if __name__ == "__main__":
    build_dashboard()
    build_capi_loop()
    print("done")
