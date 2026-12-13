#!/usr/bin/env python3
"""
Project_RisuPotify — Ultra-Sharp HiDPI Spotify Icon Sprite Sheet Builder
Authors pixel-accurate SVG vectors matching "Real Spotify UI" screenshots & official Spotify SVG logo,
rasterizes them via Chromium's Skia vector engine at 96x96px per tile (4x HiDPI full RGBA, zero lossy
color quantization), and writes:
  - packages/assets/png/risupotify_icons.png
  - packages/plugin/ui/sprite-icons.js (Data URI + percentage coordinates)
Zero external CDN dependencies.
"""

import base64
import io
import json
import sys
from pathlib import Path
from PIL import Image

ROOT_DIR = Path(__file__).resolve().parent.parent
OUT_PNG = ROOT_DIR / "packages" / "assets" / "png" / "risupotify_icons.png"
OUT_JS = ROOT_DIR / "packages" / "plugin" / "ui" / "sprite-icons.js"

CELL = 96  # 96x96px per tile (4x~4.8x HiDPI for crisp 20~24px display on Retina/iPhone/4K)

# Exact official Spotify circle mark vector path from "Real Spotify UI/Spotify Logo and Text Default Color.svg"
SPOTIFY_MARK_D = (
    "M117.34 0a117.34 117.34 0 1 0 0 234.68 117.34 117.34 0 0 0 0-234.68"
    "m53.82 169.239a7.307 7.307 0 0 1-10.064 2.432c-27.558-16.835-62.224-20.638-103.074-11.31"
    "a7.31 7.31 0 1 1-3.255-14.253c44.691-10.226 83.036-5.824 113.96 13.08a7.326 7.326 0 0 1 2.432 10.051"
    "m14.34-31.947a9.153 9.153 0 0 1-12.569 3.017c-31.536-19.39-79.62-25.002-116.929-13.679"
    "a9.165 9.165 0 0 1-5.312-17.508c42.622-12.93 95.593-6.658 131.805 15.588a9.153 9.153 0 0 1 3.018 12.594"
    "m1.247-33.282C148.926 81.564 86.527 79.494 50.428 90.468a10.973 10.973 0 1 1-6.372-21"
    "C85.492 56.875 154.4 59.319 197.932 85.157a10.975 10.975 0 0 1-11.198 18.879"
)

THEME_ROWS = [
    (
        "spotify",
        {"accent": "#1ED760", "muted": "#B3B3B3", "sparkle": "#FFFFFF", "cutout": "#121212", "dark": "#000000"},
    ),
    (
        "briar",
        {"accent": "#9E8B69", "muted": "#A99D8D", "sparkle": "#D9D3C8", "cutout": "#171E1B", "dark": "#121815"},
    ),
    (
        "lily",
        {"accent": "#7EA992", "muted": "#9CAD9F", "sparkle": "#D8DFD9", "cutout": "#18211E", "dark": "#111715"},
    ),
    (
        "bw",
        {"accent": "#E8E8E8", "muted": "#A8A8A8", "sparkle": "#FFFFFF", "cutout": "#121212", "dark": "#0A0A0A"},
    ),
]


def build_icon_svgs(palette: dict):
    accent = palette["accent"]
    muted = palette["muted"]
    sparkle = palette["sparkle"]
    cutout = palette["cutout"]
    dark = palette["dark"]

    def wrap(body: str, vb: str = "0 0 24 24") -> str:
        return f'<svg xmlns="http://www.w3.org/2000/svg" width="{CELL}" height="{CELL}" viewBox="{vb}">{body}</svg>'

    def queue_svg(color: str, active_dot: bool = False) -> str:
        dot = f'<circle cx="12" cy="22.3" r="1.35" fill="{accent}"/>' if active_dot else ""
        # Exact Spotify Queue / 재생목록 icon (Real Spotify UI 3, 4, 6)
        return wrap(
            f'<rect x="3.5" y="4" width="17" height="4.8" rx="2.4" fill="none" stroke="{color}" stroke-width="1.85"/>'
            f'<line x1="3.5" y1="13" x2="20.5" y2="13" stroke="{color}" stroke-width="1.95" stroke-linecap="round"/>'
            f'<line x1="3.5" y1="17.6" x2="20.5" y2="17.6" stroke="{color}" stroke-width="1.95" stroke-linecap="round"/>'
            f'{dot}'
        )

    def connect_svg(color: str, active_dot: bool = False) -> str:
        dot = f'<circle cx="12" cy="22.4" r="1.35" fill="{accent}"/>' if active_dot else ""
        # Exact Spotify Connect icon (Real Spotify UI 3, 6, 7): left phone edge + right speaker cabinet
        return wrap(
            f'<path d="M7.5 18.5H5.2A1.7 1.7 0 0 1 3.5 16.8V7.2A1.7 1.7 0 0 1 5.2 5.5H7.5" fill="none" stroke="{color}" stroke-width="1.8" stroke-linecap="round"/>'
            f'<circle cx="6.1" cy="15.8" r="0.9" fill="{color}"/>'
            f'<rect x="9.6" y="3.6" width="10.8" height="16.2" rx="2.2" fill="none" stroke="{color}" stroke-width="1.8"/>'
            f'<circle cx="15" cy="7.9" r="1.45" fill="{color}"/>'
            f'<circle cx="15" cy="14.2" r="2.75" fill="none" stroke="{color}" stroke-width="1.7"/>'
            f'<circle cx="15" cy="14.2" r="0.95" fill="{color}"/>'
            f'{dot}'
        )

    return [
        # 1) Official Spotify Circle Mark (themed accent)
        (
            "spotify",
            wrap(f'<path fill="{accent}" d="{SPOTIFY_MARK_D}"/>', vb="-14 -14 262.68 262.68"),
        ),
        # 2) Official Spotify Logo with Smooth Curved AI Sparkles Overlaid on Top-Right
        (
            "spotify_ai",
            wrap(
                f'<g transform="translate(1.2, 4.4) scale(0.077)"><path fill="{accent}" d="{SPOTIFY_MARK_D}"/></g>'
                f'<path d="M17.5 1.4 C17.9 5.3 18.7 6.1 22.6 6.5 C18.7 6.9 17.9 7.7 17.5 11.6 '
                f'C17.1 7.7 16.3 6.9 12.4 6.5 C16.3 6.1 17.1 5.3 17.5 1.4 Z" '
                f'fill="{sparkle}" stroke="{cutout}" stroke-width="1.6" stroke-linejoin="round" paint-order="stroke"/>'
                f'<path d="M12.0 0.8 C12.2 2.4 12.5 2.7 14.1 2.9 C12.5 3.1 12.2 3.4 12.0 5.0 '
                f'C11.8 3.4 11.5 3.1 9.9 2.9 C11.5 2.7 11.8 2.4 12.0 0.8 Z" '
                f'fill="{sparkle}" stroke="{cutout}" stroke-width="1.2" stroke-linejoin="round" paint-order="stroke"/>'
            ),
        ),
        # 3) Exact Spotify Play Triangle
        (
            "play_dark",
            wrap(
                f'<path fill="{dark}" d="M7.6 4.45 L19.6 11.38 A0.72 0.72 0 0 1 19.6 12.62 '
                f'L7.6 19.55 A0.72 0.72 0 0 1 6.52 18.93 V5.07 A0.72 0.72 0 0 1 7.6 4.45 Z"/>'
            ),
        ),
        # 4) Exact Spotify Pause Bars
        (
            "pause_dark",
            wrap(
                f'<rect x="6.3" y="4.5" width="4.1" height="15" rx="1.1" fill="{dark}"/>'
                f'<rect x="13.6" y="4.5" width="4.1" height="15" rx="1.1" fill="{dark}"/>'
            ),
        ),
        # 5) Queue (inactive)
        ("queue", queue_svg(muted, False)),
        # 6) Queue (active — themed accent + bottom active dot)
        ("queue_active", queue_svg(accent, True)),
        # 7) Lock (locked — themed accent)
        (
            "lock",
            wrap(
                f'<path d="M7.5 10.5V7.8a4.5 4.5 0 0 1 9 0v2.7" fill="none" stroke="{accent}" stroke-width="2" stroke-linecap="round"/>'
                f'<rect x="5" y="10.2" width="14" height="10.5" rx="2.6" fill="{accent}"/>'
                f'<circle cx="12" cy="15.3" r="1.5" fill="{dark}"/>'
            ),
        ),
        # 8) Unlock (unlocked — muted)
        (
            "unlock",
            wrap(
                f'<path d="M7.5 10.5V7.8a4.5 4.5 0 0 1 8.4-2.2" fill="none" stroke="{muted}" stroke-width="1.9" stroke-linecap="round"/>'
                f'<rect x="5.2" y="10.4" width="13.6" height="10.1" rx="2.5" fill="none" stroke="{muted}" stroke-width="1.9"/>'
                f'<circle cx="12" cy="15.4" r="1.35" fill="{muted}"/>'
            ),
        ),
        # 9) Creator Studio (Your Library 3 books + themed '+' create badge)
        (
            "studio",
            wrap(
                f'<line x1="4.5" y1="4.5" x2="4.5" y2="19.5" stroke="{muted}" stroke-width="2.0" stroke-linecap="round"/>'
                f'<line x1="9.0" y1="4.5" x2="9.0" y2="19.5" stroke="{muted}" stroke-width="2.0" stroke-linecap="round"/>'
                f'<line x1="13.3" y1="5.3" x2="16.4" y2="18.8" stroke="{muted}" stroke-width="2.0" stroke-linecap="round"/>'
                f'<circle cx="17.8" cy="17.5" r="5.0" fill="{cutout}" stroke="{accent}" stroke-width="1.65"/>'
                f'<line x1="17.8" y1="15.0" x2="17.8" y2="20.0" stroke="{accent}" stroke-width="1.8" stroke-linecap="round"/>'
                f'<line x1="15.3" y1="17.5" x2="20.3" y2="17.5" stroke="{accent}" stroke-width="1.8" stroke-linecap="round"/>'
            ),
        ),
        # 10) Settings Gear
        (
            "settings",
            wrap(
                f'<path fill="none" stroke="{muted}" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" '
                f'd="M12 15.2a3.2 3.2 0 1 0 0-6.4 3.2 3.2 0 0 0 0 6.4z"/>'
                f'<path fill="none" stroke="{muted}" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" '
                f'd="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 '
                f'1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06 '
                f'a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09 '
                f'A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06 '
                f'a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 '
                f'1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9 '
                f'a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/>'
            ),
        ),
        # 11) Connect (inactive)
        ("connect", connect_svg(muted, False)),
        # 12) Connect (active — themed accent + bottom dot)
        ("connect_active", connect_svg(accent, True)),
        # 13) Exact Spotify Repeat Rounded Loop
        (
            "repeat_active",
            wrap(
                f'<path d="M17.2 6.2H7.6A3.4 3.4 0 0 0 4.2 9.6v4.8a3.4 3.4 0 0 0 3.4 3.4h2.2" '
                f'fill="none" stroke="{accent}" stroke-width="1.95" stroke-linecap="round"/>'
                f'<path d="M16.4 17.8h.8a3.4 3.4 0 0 0 3.4-3.4V9.6a3.4 3.4 0 0 0-3.4-3.4" '
                f'fill="none" stroke="{accent}" stroke-width="1.95" stroke-linecap="round"/>'
                f'<path fill="{accent}" d="M13.5 14.5 L18.2 17.8 L13.5 21.1 Z"/>'
            ),
        ),
        # 14) Collapse Chevron Down
        (
            "chevron_down",
            wrap(
                f'<path d="M6 9.5 L12 15.5 L18 9.5" fill="none" stroke="{muted}" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"/>'
            ),
        ),
    ]


def launch_chromium(playwright):
    last_err = None
    for kwargs in (
        {"headless": True},
        {"headless": True, "channel": "chrome"},
        {"headless": True, "channel": "msedge"},
    ):
        try:
            return playwright.chromium.launch(**kwargs)
        except Exception as err:
            last_err = err
    raise last_err


def recolor_spotify_row_to_bw(spotify_row: Image.Image) -> Image.Image:
    """Pure-PIL lossless monochrome conversion from Row 0 (spotify) to Row 3 (bw)."""
    src = spotify_row.convert("RGBA")
    w, h = src.size
    dst = Image.new("RGBA", (w, h))
    src_px = src.load()
    dst_px = dst.load()
    for y in range(h):
        for x in range(w):
            r, g, b, a = src_px[x, y]
            if a == 0:
                dst_px[x, y] = (0, 0, 0, 0)
                continue
            if g > r and g > b:
                # Linearly remap Spotify green (#1ED760: 30,215,96) -> crisp soft white (#E8E8E8: 232)
                weight = min(1.0, max(0.0, (g - r) / 185.0))
                base = max(0.0, min(255.0, r - 12.0 * weight))
                val = int(round(base * (1.0 - weight) + 232.0 * weight))
                val = max(0, min(255, val))
                dst_px[x, y] = (val, val, val, a)
            else:
                # Neutral grays/whites/blacks: preserve exact anti-aliasing, slightly refine muted #B3B3B3 -> #A8A8A8
                lum = int(round(0.299 * r + 0.587 * g + 0.114 * b))
                if 165 <= lum <= 190:
                    lum = max(0, lum - 11)
                dst_px[x, y] = (lum, lum, lum, a)
    return dst


def main():
    first_pairs = build_icon_svgs(THEME_ROWS[0][1])
    names = [name for name, _ in first_pairs]
    count = len(names)
    row_count = len(THEME_ROWS)
    total_w = CELL * count
    total_h = CELL * row_count

    use_pil_only = "--pil" in sys.argv
    if use_pil_only:
        if not OUT_PNG.exists():
            raise FileNotFoundError(f"기존 스프라이트 PNG가 없습니다: {OUT_PNG}")
        existing = Image.open(OUT_PNG).convert("RGBA")
        if existing.width != total_w or existing.height < CELL * 3:
            raise ValueError(f"예상과 다른 기존 스프라이트 크기: {existing.size}")
        img = Image.new("RGBA", (total_w, total_h), (0, 0, 0, 0))
        # Preserve existing 3 HiDPI rows (spotify, briar, lily) losslessly
        img.paste(existing.crop((0, 0, total_w, CELL * 3)), (0, 0))
        bw_row = recolor_spotify_row_to_bw(existing.crop((0, 0, total_w, CELL)))
        img.paste(bw_row, (0, CELL * 3))
    else:
        from playwright.sync_api import sync_playwright

        rows_html = []
        for _, pal in THEME_ROWS:
            pairs = build_icon_svgs(pal)
            cells = "".join(f'<div class="tile">{svg}</div>' for _, svg in pairs)
            rows_html.append(f'<div class="row">{cells}</div>')

        html = f"""<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8">
<style>
  html, body {{ margin: 0; padding: 0; background: transparent; overflow: hidden; }}
  .sheet {{ display: flex; flex-direction: column; width: {total_w}px; height: {total_h}px; background: transparent; }}
  .row {{ display: flex; flex-direction: row; width: {total_w}px; height: {CELL}px; flex-shrink: 0; }}
  .tile {{ width: {CELL}px; height: {CELL}px; display: flex; align-items: center; justify-content: center; flex-shrink: 0; }}
  svg {{ display: block; width: {CELL}px; height: {CELL}px; shape-rendering: geometricPrecision; }}
</style>
</head>
<body><div class="sheet">{"".join(rows_html)}</div></body>
</html>"""

        with sync_playwright() as p:
            browser = launch_chromium(p)
            try:
                page = browser.new_page(viewport={"width": total_w, "height": total_h}, device_scale_factor=1)
                page.set_content(html)
                raw_png = page.locator(".sheet").screenshot(omit_background=True)
            finally:
                browser.close()

        img = Image.open(io.BytesIO(raw_png)).convert("RGBA")

    # Optimize lossless full-RGBA PNG (preserves crystal-clear alpha anti-aliasing, zero color banding!)
    OUT_PNG.parent.mkdir(parents=True, exist_ok=True)
    buf = io.BytesIO()
    img.save(buf, format="PNG", optimize=True, compress_level=9)
    png_bytes = buf.getvalue()
    OUT_PNG.write_bytes(png_bytes)

    data_uri = "data:image/png;base64," + base64.b64encode(png_bytes).decode("ascii")
    x_coords = {
        name: f"{0.0 if count <= 1 else (idx * 100.0) / (count - 1):.4f}%"
        for idx, name in enumerate(names)
    }
    y_coords = {
        theme_id: f"{0.0 if row_count <= 1 else (r_idx * 100.0) / (row_count - 1):.4f}%"
        for r_idx, (theme_id, _) in enumerate(THEME_ROWS)
    }

    js_source = (
        "'use strict';\n\n"
        f"// Auto-generated by scripts/build_sprites.py (4x HiDPI {row_count}-Theme Lossless RGBA PNG)\n"
        f"const SPRITE_DATA_URI = {json.dumps(data_uri)};\n"
        f"const SPRITE_COUNT = {count};\n"
        f"const SPRITE_ROWS = {row_count};\n"
        f"const SPRITE_X_POSITIONS = Object.freeze({json.dumps(x_coords, indent=2)});\n"
        f"const SPRITE_Y_POSITIONS = Object.freeze({json.dumps(y_coords, indent=2)});\n\n"
        "function getSpriteIconStyle(name, sizePx = 20, themeId = 'spotify') {\n"
        "  const x = SPRITE_X_POSITIONS[name] || SPRITE_X_POSITIONS.spotify;\n"
        "  const y = SPRITE_Y_POSITIONS[themeId] || SPRITE_Y_POSITIONS.spotify;\n"
        "  return [\n"
        "    'display:inline-block',\n"
        "    `width:${sizePx}px`,\n"
        "    `height:${sizePx}px`,\n"
        "    'flex-shrink:0',\n"
        "    'vertical-align:middle',\n"
        "    `background-image:url(\"${SPRITE_DATA_URI}\")`,\n"
        "    'background-repeat:no-repeat',\n"
        "    `background-size:${SPRITE_COUNT * 100}% ${SPRITE_ROWS * 100}%`,\n"
        "    `background-position:${x} ${y}`,\n"
        "    'pointer-events:none'\n"
        "  ].join(';');\n"
        "}\n\n"
        "module.exports = {\n"
        "  SPRITE_DATA_URI,\n"
        "  SPRITE_COUNT,\n"
        "  SPRITE_ROWS,\n"
        "  SPRITE_X_POSITIONS,\n"
        "  SPRITE_Y_POSITIONS,\n"
        "  getSpriteIconStyle\n"
        "};\n"
    )
    OUT_JS.write_text(js_source, encoding="utf-8")
    print(f"[build_sprites] 4x HiDPI {row_count}-Theme RGBA PNG 생성 완료: {OUT_PNG.name} ({len(png_bytes)} bytes, {CELL}x{CELL} x {count}x{row_count} icons)")
    print(f"[build_sprites] JS 모듈 갱신: {OUT_JS.relative_to(ROOT_DIR)}")


if __name__ == "__main__":
    main()
