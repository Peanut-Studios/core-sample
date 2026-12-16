#!/usr/bin/env python3
"""Copies the chosen sprites from art_sources/ into game/assets/sprites/ under game names.

Usage: python3 tools/import_art.py   (needs Pillow)
Change a pick by editing PICKS: (folder under art_sources/atlas, index in sorted file list).
Enemies and bosses are mirrored so they face left. Writes a credits block to stdout.
"""
import os
from pathlib import Path

from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
ATLAS = ROOT / "art_sources" / "atlas"
OUT = ROOT / "game" / "assets" / "sprites"

PICKS = {
    # game name: (folder under art_sources/atlas, index in the sorted file list)
    "slime": ("slime", 0),
    "heart": ("heart", 0),
    "coin": ("coin", 0),
    "tree": ("tree", 0),
    "grass": ("grass", 2),
}

FLIP = {"slime"}  # sprites mirrored to face left


def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    for old in OUT.glob("*.png"):
        if old.stem not in PICKS:
            old.unlink()
    rows = []
    for name, (folder, idx) in PICKS.items():
        files = sorted(os.listdir(ATLAS / folder))
        src = ATLAS / folder / files[idx]
        img = Image.open(src).convert("RGBA")
        assert img.size == (16, 16), f"{src} is {img.size}"
        if name in FLIP:
            img = img.transpose(Image.Transpose.FLIP_LEFT_RIGHT)
        img.save(OUT / f"{name}.png")
        rows.append(f"{name}: atlas row {Path(files[idx]).stem}")
    print(f"wrote {len(PICKS)} sprites")
    print("\n".join(rows))


if __name__ == "__main__":
    main()
