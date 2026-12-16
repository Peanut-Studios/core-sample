#!/usr/bin/env python3
"""Contact sheet of the art library, to choose sprites for tools/import_art.py.

Usage: python3 tools/atlas_sheet.py [keyword ...]   (needs Pillow)
Writes build/atlas_sheet.png: one row per keyword folder, each sprite at 3x with its index.
"""
import sys
from pathlib import Path

from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parent.parent
ATLAS = ROOT / "art_sources" / "atlas"
S = 48
folders = sys.argv[1:] or sorted(p.name for p in ATLAS.iterdir() if p.is_dir())
rows = [(f, sorted((ATLAS / f).glob("*.png"))) for f in folders if (ATLAS / f).is_dir()]
cols = max((len(files) for _, files in rows), default=1)
sheet = Image.new("RGBA", (120 + cols * (S + 4), len(rows) * (S + 14) + 4), (18, 14, 26, 255))
d = ImageDraw.Draw(sheet)
for r, (name, files) in enumerate(rows):
    y = 4 + r * (S + 14)
    d.text((4, y + S // 2 - 5), name, fill=(236, 228, 244, 255))
    for i, f in enumerate(files):
        x = 120 + i * (S + 4)
        sheet.alpha_composite(Image.open(f).convert("RGBA").resize((S, S), Image.NEAREST), (x, y))
        d.text((x + 2, y + S), str(i), fill=(154, 143, 176, 255))
out = ROOT / "build" / "atlas_sheet.png"
out.parent.mkdir(exist_ok=True)
sheet.save(out)
print(f"wrote {out} ({len(rows)} folders)")
