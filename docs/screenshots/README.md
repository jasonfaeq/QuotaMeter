# Terminal screenshots

These images use the actual watch renderer with example accounts, fixed quota
values, and a fixed clock. They do not read credentials or call provider APIs.

Run `node scripts/screenshot-preview.js` from the repository root, then capture
the printed localhost address at `/overview` and `/detail` in a browser at
1280 × 720. Save them as `terminal-overview.png` and `terminal-detail.png`.

The preview translates terminal colours and cell widths into HTML. Box-drawing
glyphs use inline paths so their strokes connect as they do in a terminal.
