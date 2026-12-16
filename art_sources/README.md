# art_sources

Raw third-party art kept as source material. Nothing here ships: only `game/` is the web build. Browse it with `python3 tools/atlas_sheet.py [keyword ...]`, copy what you use into `game/assets/sprites` with `tools/import_art.py`, and credit it in `CREDITS.md`.

| Folder | Source | URL | License |
|---|---|---|---|
| `atlas/` | Pixel Art Atlas · 1.4M Synthetic Sprites (Angais), 16×16 RGBA, AI-generated | https://huggingface.co/datasets/Angais/pixel-art-atlas-1.4m | CC0 1.0 (see `atlas/LICENSE.md`, including the Krea note) |
| `kenney/tiny_dungeon/` | Kenney — Tiny Dungeon | https://kenney.nl/assets/tiny-dungeon | CC0 1.0 (`License.txt` in folder) — not added yet |
| `kenney/tiny_town/` | Kenney — Tiny Town | https://kenney.nl/assets/tiny-town | CC0 1.0 (`License.txt` in folder) — not added yet |
| `kenney/pixel_ui_pack/` | Kenney — Pixel UI Pack | https://kenney.nl/assets/pixel-ui-pack | CC0 1.0 (`License.txt` in folder) — not added yet |
| `kenney/kenney_fonts/` | Kenney — Kenney Fonts | https://kenney.nl/assets/kenney-fonts | CC0 1.0 (`License.txt` in folder) — not added yet |

## Atlas

Sprites were pulled per keyword through the Hugging Face datasets-server search API (no full download). `atlas/<keyword>/<id>.png`, where `<id>` is the dataset's `row_id`. `atlas/index.csv` lists id, keyword, caption, source row (the train-split row index) and license. Captions are approximate labels, per the dataset card; check the images before use.

Keywords with no matching captions in the dataset ("undead knight", "dark king", "dungeon floor", "stone floor", "forest floor", "stone tile", "warden") have no folder. In their place: `floor_tile/` (the dataset captions floor tiles as "floor tile"), `dark_knight/` and `undead/`. Off-target captions were filtered out (bow tie, bow saw, bow brooch, baseball bat, skeleton key, chest key, chest guard, boar spear, roast boar, heart key/padlock/earring and similar).
