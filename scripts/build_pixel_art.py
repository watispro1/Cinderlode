#!/usr/bin/env python3
"""Hand-crafted pixel art builder for Cinderlode.

Strictly adheres to the 20-color indie pixel palette (no gradients, no blur,
no anti-aliasing, dark plum-black #211e2b outlines, nearest-neighbor upscaling).
"""
from __future__ import annotations

import os
import shutil
from pathlib import Path
from typing import Dict, List, Tuple
from PIL import Image

REPO_ROOT = Path(__file__).resolve().parent.parent
ASSET_DIR = REPO_ROOT / "assets" / "pixel"
PACK_DIR = ASSET_DIR / "pack"
WEB_ASSET_DIR = REPO_ROOT / "website" / "assets" / "pixel"

# Shared 20-color palette from STYLE_GUIDE.md
PALETTE: Dict[str, Tuple[int, int, int, int]] = {
    ".": (0, 0, 0, 0),          # transparent
    "o": (33, 30, 43, 255),     # #211e2b outline (dark plum-black)
    "d": (48, 42, 58, 255),     # #302a3a deep
    "s": (81, 64, 82, 255),     # #514052 shadow
    "t": (120, 100, 119, 255),  # #786477 stone
    "m": (161, 125, 120, 255),  # #a17d78 mid / warm leather
    "k": (214, 161, 126, 255),  # #d6a17e skin
    "l": (237, 198, 154, 255),  # #edc69a skin highlight / warm light
    "c": (242, 223, 181, 255),  # #f2dfb5 cream
    "g": (214, 155, 69, 255),   # #d69b45 gold / brass / copper-gold
    "G": (242, 199, 104, 255),  # #f2c768 gold_hi / bright flame
    "e": (71, 126, 120, 255),   # #477e78 teal
    "E": (121, 183, 160, 255),  # #79b7a0 teal_hi
    "b": (83, 111, 145, 255),   # #536f91 blue / slate steel
    "B": (142, 171, 192, 255),  # #8eabc0 blue_hi / steel gleam
    "r": (169, 81, 75, 255),    # #a9514b red / oxblood / copper
    "R": (215, 123, 98, 255),   # #d77b62 red_hi / copper_hi
    "n": (102, 129, 90, 255),   # #66815a green / moss
    "N": (163, 180, 119, 255),  # #a3b477 green_hi / bright moss
    "x": (23, 25, 35, 255),     # #171923 black (eyes / ground shadow)
    "w": (245, 234, 210, 255),  # #f5ead2 white / specular
}


def render_grid(grid: List[str], scale: int) -> Image.Image:
    h = len(grid)
    w = len(grid[0])
    for idx, row in enumerate(grid):
        if len(row) != w:
            raise ValueError(f"Row {idx} has length {len(row)}, expected {w}: {row!r}")
    img = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    px = img.load()
    for y, row in enumerate(grid):
        for x, ch in enumerate(row):
            if ch not in PALETTE:
                raise ValueError(f"Unknown palette key {ch!r} at ({x}, {y})")
            px[x, y] = PALETTE[ch]
    if scale != 1:
        img = img.resize((w * scale, h * scale), Image.Resampling.NEAREST)
    return img


def save_gif(frames: List[Image.Image], path: Path, duration_ms: int = 240) -> None:
    """Save crisp RGBA frames as a transparent animated GIF without haloing."""
    palette_frames: List[Image.Image] = []
    # Build a deterministic 256-color palette where index 0 is transparent
    flat_palette: List[int] = [0, 0, 0]  # index 0 = transparent key
    color_to_idx: Dict[Tuple[int, int, int], int] = {}
    for ch, rgba in PALETTE.items():
        if rgba[3] == 0:
            continue
        rgb = rgba[:3]
        if rgb not in color_to_idx:
            color_to_idx[rgb] = len(color_to_idx) + 1
            flat_palette.extend(rgb)
    while len(flat_palette) < 256 * 3:
        flat_palette.extend([0, 0, 0])

    for frame in frames:
        w, h = frame.size
        p_img = Image.new("P", (w, h), 0)
        p_img.putpalette(flat_palette)
        src = frame.load()
        dst = p_img.load()
        for y in range(h):
            for x in range(w):
                r, g, b, a = src[x, y]
                if a < 128:
                    dst[x, y] = 0
                else:
                    dst[x, y] = color_to_idx[(r, g, b)]
        palette_frames.append(p_img)

    palette_frames[0].save(
        path,
        save_all=True,
        append_images=palette_frames[1:],
        duration=duration_ms,
        loop=0,
        transparency=0,
        disposal=2,
        optimize=False,
    )


def shift_upper_body(grid: List[str], dy: int, foot_row: int = 26) -> List[str]:
    """Shift rows 0..foot_row-1 down by dy (0 or 1) for crisp 1-px idle breath bob."""
    if dy == 0:
        return list(grid)
    w = len(grid[0])
    blank = "." * w
    out = [blank] * dy + grid[: foot_row - dy] + grid[foot_row:]
    return out


def patch_pixels(grid: List[str], edits: List[Tuple[int, int, str]]) -> List[str]:
    rows = [list(r) for r in grid]
    for x, y, ch in edits:
        if 0 <= y < len(rows) and 0 <= x < len(rows[0]):
            rows[y][x] = ch
    return ["".join(r) for r in rows]


# =============================================================================
# 1. IMPROVED STARTER PACK CHARACTERS (32x32 logical -> 12x = 384x384)
#    Shared foot baseline at y=28, grounded shadow at y=29..30
# =============================================================================

# MIRA — Cartographer: moss hood, teal coat, brass compass (left), lantern (right)
MIRA_BASE = [
    "................................",  # 00
    "................................",  # 01
    "................................",  # 02
    "................................",  # 03
    "...........oooooooooo...........",  # 04
    ".........ooNNNNNNNNnnoo.........",  # 05
    "........oNNnnnnnnnnnnNno........",  # 06
    ".......oNnnNNNNNNNNNNnnno.......",  # 07
    ".......onnnooooooooooonno.......",  # 08
    "......onnnolkkkkkkkkkloono......",  # 09
    "......onnnokkkkkkkkkkkonno......",  # 10
    "......onnnokkxkkkkkxkkonno......",  # 11
    "......onnnokkkkkkkkkkkonno......",  # 12
    ".......onmokkkkmkkkkkmono.......",  # 13
    ".......oonookkkkkkkkooono.......",  # 14
    "........ooogGGGGGGGGgooo........",  # 15
    ".......ooogggooooooogggoo.......",  # 16
    "......oeeogEEEEEeEEeogdeeo......",  # 17
    ".....oeEEogEEEEEeEEeogdEEeo.....",  # 18
    "....ooeEEogEEeeEeEEeogdooo......",  # 19
    "...ogGoeeogEEeeEeEEeogmoGGo.....",  # 20
    "...oGGoeeogggGggggggogmoGco.....",  # 21
    "...ogGooooeEEeEeeEEeoomoGGo.....",  # 22
    "....ooo..oeEEeEeeEEeoomooo......",  # 23
    ".........oeeeeoeeeeeooo.........",  # 24
    "..........oooo.ooooo............",  # 25
    "..........oddo..oddo............",  # 26
    ".........ooddo..oddoo...........",  # 27
    ".........oxxxo..oxxxo...........",  # 28
    ".......xxxxxxxxxxxxxxxxxx.......",  # 29
    ".........xxxxxxxxxxxxxx.........",  # 30
    "................................",  # 31
]

# BRANN — Forge Worker: spiky red hair, soot apron with copper buckle, steel hammer
BRANN_BASE = [
    "................................",  # 00
    "................................",  # 01
    "................................",  # 02
    "...........oo..ooo..o...........",  # 03
    ".........ooRRooRRRooRo..........",  # 04
    "........oRRRRRRRRRRRRRo.........",  # 05
    ".......oRRrrRRRRRRRrrRRo........",  # 06
    ".......oRrrrRRRRRRRrrrRo........",  # 07
    ".......orrrrooooooorrrro........",  # 08
    ".......orroolkkkkkklooro........",  # 09
    ".......orrookkkkkkkkkoro........",  # 10
    ".......orrookxxkkkxxkoro........",  # 11
    ".......orrookkkkkkkkkoro........",  # 12
    "........orookkssssskkoro........",  # 13
    "........ooookkssssskkooo........",  # 14
    ".......ooorrrooooooorrooo.......",  # 15
    "......ormmoggoddddoggommro..oooo",  # 16
    ".....ormmmoggoddddoggommmrooBBBo",  # 17
    ".....ommmmoggodssdoggoommmobBBbo",  # 18
    ".....ommmmoggosssGoggoommmoobbbo",  # 19
    ".....ommmmoooosssssooommmmo.oooo",  # 20
    ".....okkkmooosssssssoomkkko..odo",  # 21
    "......oooomooddddddoomoooo...odo",  # 22
    ".........orooddddddooro......odo",  # 23
    ".........orooddddddooro......odo",  # 24
    "..........oooo.ooooo.........odo",  # 25
    "..........oddo..oddo.........odo",  # 26
    ".........ooddo..oddoo........ooo",  # 27
    ".........oxxxo..oxxxo...........",  # 28
    ".......xxxxxxxxxxxxxxxxxx.......",  # 29
    ".........xxxxxxxxxxxxxx.........",  # 30
    "................................",  # 31
]

# SABLE — Cave Scout: tapered indigo hood, moss scarf with flowing tail, cave pick
SABLE_BASE = [
    "................................",  # 00
    "................................",  # 01
    "................................",  # 02
    ".............oooooo.............",  # 03
    "...........ooBBBBBBoo...........",  # 04
    ".........ooBBbbbbbbBBoo.........",  # 05
    "........oBBbbBBBBBBbbBBo........",  # 06
    ".......oBbbboooooooobbbBo.......",  # 07
    ".......obbboddddddddobbbo.......",  # 08
    "......obbbodkkkkkkkkdobbo.......",  # 09
    "......obbbookkkkkkkkkobbo.......",  # 10
    "......obbbookkxkkkxkkobbo.......",  # 11
    "......obbbookkkkkkkkkobbo.......",  # 12
    ".......obbbokkksskkkobbo........",  # 13
    ".......oonnnooooooooonno....oooo",  # 14
    "......onNNNNNNNNNNNNNNno..ooBBGo",  # 15
    "......onnnNNNNNNNNNNnnno.oBbbbbo",  # 16
    ".....oddoonnnnnnnnnnoooo.oBo.odo",  # 17
    "....odddoodddddddddooddnooo..odo",  # 18
    "....odddodddsssssdddoddnno...odo",  # 19
    "....odddodddsssssdddoodnno...odo",  # 20
    "....okddodddsssssdddoodno....odo",  # 21
    ".....oooodddddddddddoooo.....odo",  # 22
    "........oddddoooddddo........odo",  # 23
    "........oddddoooddddo........odo",  # 24
    ".........oooo...oooo.........odo",  # 25
    "..........oddo..oddo.........odo",  # 26
    ".........ooddo..oddoo........ooo",  # 27
    ".........oxxxo..oxxxo...........",  # 28
    ".......xxxxxxxxxxxxxxxxxx.......",  # 29
    ".........xxxxxxxxxxxxxx.........",  # 30
    "................................",  # 31
]

# =============================================================================
# 2. CINDERLODE CAST & AVATAR (32x32 logical -> 12x = 384x384)
#    Cohesive non-AI pixel art matching the exact same palette & proportions
# =============================================================================

# FOREMAN KAEL — Mining Chief: brass miner helmet w/ headlamp, copper vest, pickaxe
KAEL_BASE = [
    "................................",  # 00
    "................................",  # 01
    "................................",  # 02
    "...........oooooooooo...........",  # 03
    ".........ooGGGGGGGGggoo.........",  # 04
    "........oGGggggGGggggGgo........",  # 05
    ".......oGgggoGcwGoggggGgo.......",  # 06
    "......oogggggoGGoggggggoo.......",  # 07
    "......ooooooooooooooooooo.......",  # 08
    ".......ooodlkkkkkkkkldoo........",  # 09
    "........oodkkkkkkkkkkdo.........",  # 10
    "........oodkkxkkkkxkkdo.........",  # 11
    "........oodkkkkkkkkkkdo.........",  # 12
    "........oodksssssssskdo.........",  # 13
    ".........oossssmmsssso..........",  # 14
    "........ooossssssssssoo.....oooo",  # 15
    ".......oRRroooooooooRRro..ooBBGo",  # 16
    "......oRRRrodRRRRRdorRRrooBbbbbo",  # 17
    ".....oRRrRrodRRgRRdorRrRroBo.odo",  # 18
    ".....oRRrRrodRRgRRdorRrRroo..odo",  # 19
    ".....okkrRrooggggggoorrko....odo",  # 20
    "......oooododddGddddodooo....odo",  # 21
    ".........ododdddddddodo......odo",  # 22
    ".........oddddoooddddo.......odo",  # 23
    ".........oddddoooddddo.......odo",  # 24
    "..........oooo...oooo........odo",  # 25
    "..........oddo...oddo........odo",  # 26
    ".........ooddo...oddoo.......ooo",  # 27
    ".........oxxxo...oxxxo..........",  # 28
    ".......xxxxxxxxxxxxxxxxxx.......",  # 29
    ".........xxxxxxxxxxxxxx.........",  # 30
    "................................",  # 31
]

# ASSAYER VEX — Smelter & Metallurgist: slick plum hair, brass monocle, molten crucible
VEX_BASE = [
    "................................",  # 00
    "................................",  # 01
    "................................",  # 02
    "..........oooooooooooo..........",  # 03
    "........oosssssssssttsoo........",  # 04
    ".......ossssstttssssssso........",  # 05
    ".......ossssoooooooossso........",  # 06
    ".......ossolkkkkkkkklooo........",  # 07
    ".......osookkkkkkkkkkoso........",  # 08
    ".......osookkgggkxkkkoso........",  # 09
    ".......osookkgwGkskkkoso........",  # 10
    ".......osookkgggkkkkkoso........",  # 11
    "........oookkkkmmkkkkso.........",  # 12
    ".........oookkkkkkkkoo..........",  # 13
    "........ooogGggggggGgoo.........",  # 14
    ".......osssoggggggggosss........",  # 15
    "......osttsoddgGGgddostto.......",  # 16
    ".....ossstsoddgGGgddosssso......",  # 17
    ".....ossstsoddggggddosssso..oooo",  # 18
    ".....oksstsodddggdddosskko.oRGGc",  # 19
    "......ooooooddddddddooooo..oRRGo",  # 20
    "........osooddddddddooso...otbto",  # 21
    "........osoodddggdddooso....ooo.",  # 22
    "........osooddddddddooso........",  # 23
    ".........ooooddoooddooo.........",  # 24
    "..........oddo....oddo..........",  # 25
    "..........oddo....oddo..........",  # 26
    ".........ooddo....oddoo.........",  # 27
    ".........oxxxo....oxxxo.........",  # 28
    ".......xxxxxxxxxxxxxxxxxx.......",  # 29
    ".........xxxxxxxxxxxxxx.........",  # 30
    "................................",  # 31
]

# VAULTKEEPER ORIN — Ledger Warden: slate-blue mantle, brass pauldrons, golden vault key
ORIN_BASE = [
    "................................",  # 00
    "................................",  # 01
    "................................",  # 02
    "...........oooooooooo...........",  # 03
    ".........ooBBBBBBBBbboo.........",  # 04
    "........oBBbbbbbbbbbbBbo........",  # 05
    ".......oBbboooooooooobBbo.......",  # 06
    ".......obboddddddddddobbo.......",  # 07
    ".......obbodkkkkkkkkdobbo.......",  # 08
    ".......obbodkxkkkkxkdobbo.......",  # 09
    ".......obbodkkkkkkkkdobbo.......",  # 10
    ".......obbooccccccccoobbo.......",  # 11
    "........ooocccwwwwcccooo........",  # 12
    ".........ooccccwwccccoo.........",  # 13
    ".......oooogccccccccgoooo.......",  # 14
    "......ogGGgobbbccbbbogGGgo..ooo.",  # 15
    ".....ogGgggobbbccbbbogggGgo.oGGo",  # 16
    ".....obbbbboobbbbbboobbbbbo.oGoo",  # 17
    ".....obBBbbobbbGGbbbobBBbbo.oGo.",  # 18
    ".....obBBbbobbbGGbbbobBBbbo.oGo.",  # 19
    ".....okbbboobbbGGbbboobbko..oGGo",  # 20
    "......ooooobbbbbbbbbboooo...oGo.",  # 21
    "........obbbbbbbbbbbbbbo....oGGo",  # 22
    "........obbbboooooobbbbo.....oo.",  # 23
    "........obbbbo....obbbbo........",  # 24
    ".........oooo......oooo.........",  # 25
    "..........oddo....oddo..........",  # 26
    ".........ooddo....oddoo.........",  # 27
    ".........oxxxo....oxxxo.........",  # 28
    ".......xxxxxxxxxxxxxxxxxx.......",  # 29
    ".........xxxxxxxxxxxxxx.........",  # 30
    "................................",  # 31
]

# CINDERLODE AVATAR — Hand-crafted obsidian shield crest w/ glowing copper ingot & anvil
AVATAR_BASE = [
    "................................",  # 00
    "................................",  # 01
    "..........oooooooooooo..........",  # 02
    "........ooGGGGGGGGGGGGoo........",  # 03
    "......ooGGggggggggggggGGoo......",  # 04
    ".....oGggoooooooooooooooggGo....",  # 05
    "....oGgoddddddddddddddddogGo....",  # 06
    "....oGgoddddddGddddddddddogGo...",  # 07
    "...oGgodddddddddddddGddddogGo...",  # 08
    "...oGgodddddddRddddddddddogGo...",  # 09
    "...oGgoddddddRGRdddddddddogGo...",  # 10
    "...oGgodddddRGGGRddddddddogGo...",  # 11
    "...oGgoddddRGGcwGRdddddddogGo...",  # 12
    "...oGgodddoRGGGGGGRodddddogGo...",  # 13
    "...oGgodddoRRRRRRRRodddddogGo...",  # 14
    "...oGgodddoooooooooodddddogGo...",  # 15
    "...oGgodddbbbbbbbbbBdddddogGo...",  # 16
    "...oGgodooBBBBBBBBBBoooddogGo...",  # 17
    "...oGgodobbbbbbbbbbbbodddogGo...",  # 18
    "....oGgooddddbbbbddddoodogGo....",  # 19
    "....oGgodddddbbbbdddddddogGo....",  # 20
    ".....oGgodddbbbbbbdddddogGo.....",  # 21
    ".....oGgoddbBBBBBBbddddogGo.....",  # 22
    "......oGgodoooooooooodogGo......",  # 23
    ".......oGgoddddddddddogGo.......",  # 24
    "........oGgoddddddddogGo........",  # 25
    ".........ooGgoddddogGoo.........",  # 26
    "...........ooGgodogGoo..........",  # 27
    ".............ooGGgoo............",  # 28
    "...............oooo.............",  # 29
    "................................",  # 30
    "................................",  # 31
]

# =============================================================================
# 3. ENVIRONMENT TILES (16x16 logical -> 8x = 128x128)
# =============================================================================

TILE_ROCK = [
    "ooddddddddddddoo",
    "odttttttttttttdo",
    "odtmmmmtttttssdo",
    "odtmtttttssstsdo",
    "odttttsssssddsdo",
    "odttsddddssddsdo",
    "odttsdtttsddssdo",
    "odttsdtttssdsddo",
    "odsssdttmttdsddo",
    "odddsdtttttssddo",
    "odttssstttsssddo",
    "odttttssssssdddo",
    "odtmttttssdddddo",
    "odttttsssddddsdo",
    "odssssddddddssdo",
    "ooddddddddddddoo",
]

TILE_ORE = [
    "ooddddddddddddoo",
    "odttttttttttttdo",
    "odtttoGGotttssdo",
    "odttoGcwGotstsdo",
    "odtttoRGGoosdsdo",
    "odttsdoooosddsdo",
    "odttsdtttsddssdo",
    "odttsdtttssdsddo",
    "odsssdtoRGodsddo",
    "odddsdtRGcwosddo",
    "odttssstoGGosddo",
    "odttttsssooodddo",
    "odtoGGttssdddddo",
    "odtoGcwssddddsdo",
    "odsssoooddddssdo",
    "ooddddddddddddoo",
]

TILE_MOSS = [
    "ooNNNNnnnnNNnnoo",
    "oNNnNNnnnnnNNnNo",
    "onnnnnNNnnnNNNno",
    "oNnnnonnnnnonnNo",
    "onnooodnnooodnno",
    "odtttodtttodttdo",
    "odttttttttttssdo",
    "odtttsssddttssdo",
    "odttssddddssdddo",
    "odttsdttttdsdddo",
    "odsssdttttdsdddo",
    "odddssttttssdddo",
    "odttsssssssddddo",
    "odttttsssddddsdo",
    "odssssddddddssdo",
    "ooddddddddddddoo",
]

TILE_CAVE_FLOOR = [
    "dddddddddddddddd",
    "dssssssddssssssd",
    "dsttttsddsttttsd",
    "dsttttsddsttmtsd",
    "dssssssddssssssd",
    "dddddddddddddddd",
    "dsssddsssssssddd",
    "dstsddsttttttsdd",
    "dstsddsttttttsdd",
    "dsssddsssssssddd",
    "dddddddddddddddd",
    "dssssssddssssssd",
    "dsttmtsddsttttsd",
    "dsttttsddsttttsd",
    "dssssssddssssssd",
    "dddddddddddddddd",
]

# =============================================================================
# 4. ANIMATIONS (32x32 logical -> 8x = 256x256, 4 frames each)
# =============================================================================

CAMPFIRE_BASE = [
    "................................",  # 00
    "................................",  # 01
    "................................",  # 02
    "................................",  # 03
    "................................",  # 04
    "................................",  # 05
    "................................",  # 06
    "...............o................",  # 07
    "..............oRo...............",  # 08
    ".............oRGRo..............",  # 09
    "............oRGGRo..............",  # 10
    "...........oRGGcGRo.............",  # 11
    "..........oRGGcwGGRo............",  # 12
    "..........oRGGccGGRo............",  # 13
    ".........oRGGGGGGGGRo...........",  # 14
    ".........oRRGGGGGGGRo...........",  # 15
    "........oRRRGGGGGGGRRo..........",  # 16
    "........oRRRRGGGGGRRRo..........",  # 17
    "........ooRRRRRRRRRRo...........",  # 18
    ".......ommooooooooooommo........",  # 19
    "......ommmoRGGGGGGGRommmo.......",  # 20
    ".....ommmmoRRRRRRRRRommmmo......",  # 21
    ".....oooooottooooottoooooo......",  # 22
    "....ottttoottttttttootttto......",  # 23
    "....otsssootsssstssootssso......",  # 24
    ".....oooo..oooooooo..oooo.......",  # 25
    "......xxxxxxxxxxxxxxxxxx........",  # 26
    "........xxxxxxxxxxxxxx..........",  # 27
    "................................",  # 28
    "................................",  # 29
    "................................",  # 30
    "................................",  # 31
]

MINING_VEIN_BASE = [
    "................................",  # 00
    "................................",  # 01
    "................................",  # 02
    "................................",  # 03
    "...........oooooooooo...........",  # 04
    ".........oottttttttttoo.........",  # 05
    ".......oottttttttttttttoo.......",  # 06
    "......ottttoGGottttttsssto......",  # 07
    ".....ottttoGcwGotttttssddto.....",  # 08
    "....otttttoRGGooottttssdddso....",  # 09
    "....otttssdoooosstttsssddddo....",  # 10
    "...otttssddttttssttoGGosdddoo...",  # 11
    "...otttsdttttttsssoGcwGosdddo...",  # 12
    "..ottttsdtttoRGotsoRGGosdddddo..",  # 13
    "..otttssdttRGcwGosoooddsdddddo..",  # 14
    "..otttssdttoRGGosssssddsdddddo..",  # 15
    "..ottttssddooooddssssddddddddo..",  # 16
    "..ossssssdddddddddsssddddddddo..",  # 17
    "...odddddddddddddddddddddddddo..",  # 18
    "....oooooooooooooooooooooooooo..",  # 19
    ".....xxxxxxxxxxxxxxxxxxxxxxxx...",  # 20
    ".......xxxxxxxxxxxxxxxxxxxx.....",  # 21
    "................................",  # 22
    "................................",  # 23
    "................................",  # 24
    "................................",  # 25
    "................................",  # 26
    "................................",  # 27
    "................................",  # 28
    "................................",  # 29
    "................................",  # 30
    "................................",  # 31
]

SMELTER_BASE = [
    "................................",  # 00
    "................................",  # 01
    "............oooooooo............",  # 02
    "...........otttttttto...........",  # 03
    "...........otsssstsso...........",  # 04
    "...........oddddddddo...........",  # 05
    "..........oottttttttoo..........",  # 06
    "........oottttttttttttoo........",  # 07
    ".......otttttttttttttttto.......",  # 08
    "......otttssssssssssssttto......",  # 09
    "......otttsdttttttttdsstto......",  # 10
    ".....otttssdooooooooodsstto.....",  # 11
    ".....otttssdoRRRRRRRodsstto.....",  # 12
    ".....otttssdoRGGGGGRodsstto.....",  # 13
    ".....otttssdoRGcccGRodsstto.....",  # 14
    ".....otttssdoRGcwcGRodsstto.....",  # 15
    ".....otttssdoRGGGGGRodsstto.....",  # 16
    ".....otttssdoRRRRRRRodsstto.....",  # 17
    ".....otttssdooooooooodsstto.....",  # 18
    ".....otttssdddddddddddsstto.....",  # 19
    ".....otttsssddddddddsssstto.....",  # 20
    "....ootttttsssssssssstttttoo....",  # 21
    "....oddddddddddddddddddddddo....",  # 22
    "....oooooooooooooooooooooooo....",  # 23
    ".....xxxxxxxxxxxxxxxxxxxxxx.....",  # 24
    ".......xxxxxxxxxxxxxxxxxx.......",  # 25
    "................................",  # 26
    "................................",  # 27
    "................................",  # 28
    "................................",  # 29
    "................................",  # 30
    "................................",  # 31
]


def build_mira_frames(scale: int) -> List[Image.Image]:
    f0 = MIRA_BASE
    # Frame 1: lantern brightens + tiny compass glint
    f1 = patch_pixels(f0, [(26, 20, "c"), (26, 21, "w"), (25, 21, "G"), (5, 20, "w")])
    # Frame 2: 1-px breath bob + warm lantern pulse
    f2 = shift_upper_body(f0, 1)
    f2 = patch_pixels(f2, [(26, 21, "c"), (26, 22, "G"), (25, 22, "R")])
    # Frame 3: lantern flicker + blink-free calm settle
    f3 = patch_pixels(f0, [(26, 20, "G"), (26, 21, "c"), (25, 21, "R"), (4, 21, "c")])
    return [render_grid(f, scale) for f in (f0, f1, f2, f3)]


def build_brann_frames(scale: int) -> List[Image.Image]:
    f0 = BRANN_BASE
    # Frame 1: hammer steel glint
    f1 = patch_pixels(f0, [(29, 17, "w"), (30, 17, "w"), (17, 19, "c")])
    # Frame 2: 1-px breath bob
    f2 = shift_upper_body(f0, 1)
    # Frame 3: subtle ember reflection on hammer & buckle
    f3 = patch_pixels(f0, [(28, 18, "w"), (17, 19, "w")])
    return [render_grid(f, scale) for f in (f0, f1, f2, f3)]


def build_sable_frames(scale: int) -> List[Image.Image]:
    f0 = SABLE_BASE
    # Frame 1: scarf tail shifts 1px right + pickaxe glint
    f1 = patch_pixels(
        f0,
        [(23, 19, "."), (25, 19, "N"), (24, 20, "N"), (28, 15, "w"), (29, 15, "c")],
    )
    # Frame 2: 1-px breath bob
    f2 = shift_upper_body(f0, 1)
    # Frame 3: scarf settles + gold trim gleam
    f3 = patch_pixels(f0, [(24, 19, "N"), (29, 15, "w")])
    return [render_grid(f, scale) for f in (f0, f1, f2, f3)]


def build_kael_frames(scale: int) -> List[Image.Image]:
    f0 = KAEL_BASE
    # Frame 1: headlamp brightens
    f1 = patch_pixels(f0, [(14, 6, "w"), (15, 6, "w"), (14, 7, "c"), (15, 7, "c"), (29, 16, "w")])
    # Frame 2: 1-px breath bob
    f2 = shift_upper_body(f0, 1)
    f2 = patch_pixels(f2, [(14, 7, "c"), (15, 7, "w")])
    # Frame 3: headlamp warm glow
    f3 = patch_pixels(f0, [(14, 6, "G"), (15, 6, "c"), (14, 7, "G"), (15, 7, "G")])
    return [render_grid(f, scale) for f in (f0, f1, f2, f3)]


def build_vex_frames(scale: int) -> List[Image.Image]:
    f0 = VEX_BASE
    # Frame 1: monocle glint + molten crucible bubble
    f1 = patch_pixels(f0, [(14, 10, "w"), (15, 10, "c"), (29, 18, "G"), (30, 19, "w")])
    # Frame 2: 1-px breath bob + rising crucible spark
    f2 = shift_upper_body(f0, 1)
    f2 = patch_pixels(f2, [(29, 17, "G"), (30, 20, "c")])
    # Frame 3: warm molten pulse
    f3 = patch_pixels(f0, [(28, 19, "G"), (29, 19, "c"), (30, 19, "G"), (14, 10, "c")])
    return [render_grid(f, scale) for f in (f0, f1, f2, f3)]


def build_orin_frames(scale: int) -> List[Image.Image]:
    f0 = ORIN_BASE
    # Frame 1: golden vault key sparkles
    f1 = patch_pixels(f0, [(29, 16, "w"), (30, 16, "c"), (30, 20, "w")])
    # Frame 2: 1-px breath bob
    f2 = shift_upper_body(f0, 1)
    f2 = patch_pixels(f2, [(29, 17, "c"), (15, 19, "c")])
    # Frame 3: key & clasp gleam
    f3 = patch_pixels(f0, [(29, 16, "c"), (30, 22, "w"), (15, 18, "w")])
    return [render_grid(f, scale) for f in (f0, f1, f2, f3)]


def build_avatar_frames(scale: int) -> List[Image.Image]:
    f0 = AVATAR_BASE
    f1 = patch_pixels(f0, [(13, 6, "G"), (19, 7, "c"), (15, 12, "w"), (16, 12, "w"), (15, 11, "c")])
    f2 = patch_pixels(f0, [(14, 5, "c"), (18, 6, "G"), (15, 12, "c"), (16, 12, "G"), (14, 12, "w")])
    f3 = patch_pixels(f0, [(13, 7, "R"), (19, 8, "G"), (16, 11, "w"), (15, 12, "w")])
    return [render_grid(f, scale) for f in (f0, f1, f2, f3)]


def build_campfire_frames(scale: int) -> List[Image.Image]:
    f0 = CAMPFIRE_BASE
    f1 = patch_pixels(
        f0,
        [(15, 6, "G"), (16, 8, "G"), (14, 12, "w"), (15, 12, "c"), (18, 9, "R"), (12, 7, "G")],
    )
    f2 = patch_pixels(
        f0,
        [(14, 7, "R"), (16, 6, "c"), (15, 11, "w"), (16, 12, "w"), (19, 7, "G"), (11, 10, "R")],
    )
    f3 = patch_pixels(
        f0,
        [(15, 7, "G"), (13, 8, "R"), (15, 12, "w"), (14, 13, "c"), (17, 5, "G")],
    )
    return [render_grid(f, scale) for f in (f0, f1, f2, f3)]


def build_mining_vein_frames(scale: int) -> List[Image.Image]:
    # 4 frames: ore glint + crisp pixel pickaxe strike + copper/gold spark burst
    f0 = patch_pixels(
        MINING_VEIN_BASE,
        [
            (22, 4, "o"), (23, 4, "B"), (24, 4, "B"), (25, 4, "o"),
            (21, 5, "o"), (22, 5, "b"), (23, 5, "G"), (24, 5, "o"),
            (22, 6, "o"), (23, 6, "m"), (24, 6, "o"),
            (24, 7, "o"), (25, 7, "m"), (26, 7, "o"),
            (25, 8, "o"), (26, 8, "m"), (27, 8, "o"),
        ],
    )
    f1 = patch_pixels(
        MINING_VEIN_BASE,
        [
            (18, 7, "o"), (19, 7, "B"), (20, 7, "B"), (21, 7, "o"),
            (17, 8, "o"), (18, 8, "b"), (19, 8, "G"), (20, 8, "o"),
            (19, 9, "m"), (20, 9, "m"),
            (21, 10, "m"), (22, 11, "m"), (23, 12, "m"),
            (13, 8, "w"), (14, 8, "c"),
        ],
    )
    # Impact + spark burst
    f2 = patch_pixels(
        MINING_VEIN_BASE,
        [
            (15, 9, "w"), (16, 9, "G"), (14, 8, "w"), (17, 8, "c"),
            (13, 6, "G"), (18, 6, "R"), (12, 10, "G"), (19, 10, "w"),
            (16, 10, "o"), (17, 10, "B"), (18, 10, "G"), (19, 10, "o"),
            (19, 11, "m"), (20, 12, "m"), (21, 13, "m"),
            (20, 12, "w"), (21, 12, "c"),
        ],
    )
    # Sparks fading & ore shimmering
    f3 = patch_pixels(
        MINING_VEIN_BASE,
        [
            (12, 5, "G"), (18, 5, "c"), (15, 6, "R"),
            (13, 8, "w"), (20, 12, "w"), (15, 14, "w"),
        ],
    )
    return [render_grid(f, scale) for f in (f0, f1, f2, f3)]


def build_smelter_frames(scale: int) -> List[Image.Image]:
    f0 = SMELTER_BASE
    f1 = patch_pixels(
        f0,
        [
            (14, 1, "s"), (15, 1, "t"), (16, 0, "s"),
            (14, 14, "w"), (15, 15, "w"), (16, 15, "c"),
            (13, 13, "G"), (17, 13, "G"),
        ],
    )
    f2 = patch_pixels(
        f0,
        [
            (15, 1, "t"), (16, 1, "s"), (17, 0, "s"), (13, 0, "G"),
            (14, 15, "w"), (15, 14, "w"), (16, 14, "w"),
            (13, 16, "R"), (17, 16, "R"),
        ],
    )
    f3 = patch_pixels(
        f0,
        [
            (14, 0, "s"), (15, 0, "t"), (16, 1, "G"),
            (15, 15, "c"), (14, 14, "c"), (16, 15, "w"),
        ],
    )
    return [render_grid(f, scale) for f in (f0, f1, f2, f3)]


def build_sprite_sheet(rows: List[List[Image.Image]], path: Path) -> None:
    cell_w, cell_h = rows[0][0].size
    cols = len(rows[0])
    sheet = Image.new("RGBA", (cell_w * cols, cell_h * len(rows)), (0, 0, 0, 0))
    for r_idx, frames in enumerate(rows):
        for c_idx, frame in enumerate(frames):
            sheet.paste(frame, (c_idx * cell_w, r_idx * cell_h))
    sheet.save(path)


def main() -> None:
    ASSET_DIR.mkdir(parents=True, exist_ok=True)
    PACK_DIR.mkdir(parents=True, exist_ok=True)
    WEB_ASSET_DIR.mkdir(parents=True, exist_ok=True)

    # 1. Improved Starter Pack (assets/pixel/pack/)
    mira_frames = build_mira_frames(scale=12)
    brann_frames = build_brann_frames(scale=12)
    sable_frames = build_sable_frames(scale=12)

    mira_frames[0].save(PACK_DIR / "npc_mira.png")
    save_gif(mira_frames, PACK_DIR / "npc_mira_idle.gif", duration_ms=240)

    brann_frames[0].save(PACK_DIR / "npc_brann.png")
    save_gif(brann_frames, PACK_DIR / "npc_brann_idle.gif", duration_ms=240)

    sable_frames[0].save(PACK_DIR / "npc_sable.png")
    save_gif(sable_frames, PACK_DIR / "npc_sable_idle.gif", duration_ms=240)

    build_sprite_sheet(
        [mira_frames, brann_frames, sable_frames],
        PACK_DIR / "character_animation_sheet.png",
    )

    render_grid(TILE_ROCK, scale=8).save(PACK_DIR / "tile_rock.png")
    render_grid(TILE_ORE, scale=8).save(PACK_DIR / "tile_ore.png")
    render_grid(TILE_MOSS, scale=8).save(PACK_DIR / "tile_moss.png")
    render_grid(TILE_CAVE_FLOOR, scale=8).save(PACK_DIR / "tile_cave_floor.png")
    save_gif(build_campfire_frames(scale=8), PACK_DIR / "campfire_loop.gif", duration_ms=190)

    # 2. Cinderlode Bot & Website Pixel Assets (assets/pixel/ + website/assets/pixel/)
    bot_assets: Dict[str, List[Image.Image]] = {
        "cinderlode_avatar": build_avatar_frames(scale=12),
        "npc_foreman_kael": build_kael_frames(scale=12),
        "npc_assayer_vex": build_vex_frames(scale=12),
        "npc_vaultkeeper_orin": build_orin_frames(scale=12),
    }

    for name, frames in bot_assets.items():
        png_path = ASSET_DIR / f"{name}.png"
        gif_path = ASSET_DIR / f"{name}.gif"
        frames[0].save(png_path)
        save_gif(frames, gif_path, duration_ms=240)
        shutil.copy2(png_path, WEB_ASSET_DIR / png_path.name)
        shutil.copy2(gif_path, WEB_ASSET_DIR / gif_path.name)

    mining_gif = ASSET_DIR / "anim_mining_vein.gif"
    smelter_gif = ASSET_DIR / "anim_smelter_furnace.gif"
    save_gif(build_mining_vein_frames(scale=8), mining_gif, duration_ms=220)
    save_gif(build_smelter_frames(scale=8), smelter_gif, duration_ms=210)
    shutil.copy2(mining_gif, WEB_ASSET_DIR / mining_gif.name)
    shutil.copy2(smelter_gif, WEB_ASSET_DIR / smelter_gif.name)

    # Also build a full cast sheet in assets/pixel/pack/cinderlode_cast_sheet.png
    build_sprite_sheet(
        [
            bot_assets["npc_foreman_kael"],
            bot_assets["npc_assayer_vex"],
            bot_assets["npc_vaultkeeper_orin"],
        ],
        PACK_DIR / "cinderlode_cast_sheet.png",
    )

    print("Successfully built all handcrafted pixel art assets.")


if __name__ == "__main__":
    main()
