#!/usr/bin/env python3
"""Makes the iPhone launch screens in public/splash, light and dark, and prints their <link> tags for
index.html. Needs Pillow. Run it again only when the icon, the background or the list of phones changes."""
from pathlib import Path

from PIL import Image

PUBLIC = Path(__file__).resolve().parent.parent / "public"
THEMES = {"light": "#fafaf9", "dark": "#161817"}  # --bg in styles.css
PHONES = [  # points wide, points high, pixels per point
    (375, 667, 2), (414, 896, 2), (375, 812, 3), (390, 844, 3), (393, 852, 3), (402, 874, 3),
    (420, 912, 3), (428, 926, 3), (430, 932, 3), (440, 956, 3),
]

out = PUBLIC / "splash"
out.mkdir(exist_ok=True)
icon = Image.open(PUBLIC / "icon-512.png").convert("RGBA")
for w, h, dpr in PHONES:
    for theme, background in THEMES.items():
        size = (w * dpr, h * dpr)
        page = Image.new("RGB", size, background)
        logo = icon.resize((96 * dpr, 96 * dpr), Image.LANCZOS)
        page.paste(logo, ((size[0] - logo.width) // 2, (size[1] - logo.height) // 2), logo)
        name = f"{size[0]}x{size[1]}-{theme}.png"
        page.quantize(64).save(out / name, optimize=True)
        print(f'    <link rel="apple-touch-startup-image" href="/splash/{name}" media="(device-width: {w}px) and '
              f'(device-height: {h}px) and (-webkit-device-pixel-ratio: {dpr}) and (prefers-color-scheme: {theme})" />')
