#!/usr/bin/env python3
"""Rebuild public/fonts/desk2d-cjk-sans.otf from the pinned Noto Sans CJK SC source.

Development tool only (needs Python 3 + fontTools). The app never runs it and does not
depend on fontTools: at export time Desk2D reads the finished .otf with its own TypeScript code.

    python scripts/fonts/build-cjk-font.py [--source PATH] [--max-bytes 4000000]

Without --source the pinned file is downloaded once from SOURCE_URL and verified against
SOURCE_SHA256. The output is renamed "Desk2D CJK Sans" (OFL-1.1 section 3: a Modified Version
does not use the original names; "Noto" and "Source" are not used anywhere in the new name table).
The output is deterministic for a given source and fontTools version.
"""
from __future__ import annotations

import argparse
import hashlib
import io
import json
import sys
import urllib.request
from pathlib import Path

SOURCE_TAG = "Sans2.004"
SOURCE_COMMIT = "523d033d6cb47f4a80c58a35753646f5c3608a78"
SOURCE_URL = (
    "https://raw.githubusercontent.com/notofonts/noto-cjk/"
    f"{SOURCE_TAG}/Sans/OTF/SimplifiedChinese/NotoSansCJKsc-Regular.otf"
)
SOURCE_SHA256 = "2c76254f6fc379fddfce0a7e84fb5385bb135d3e399294f6eeb6680d0365b74b"
FAMILY = "Desk2D CJK Sans"
PS_NAME = "Desk2DCJKSans-Regular"

ROOT = Path(__file__).resolve().parents[2]
OUT_FONT = ROOT / "public" / "fonts" / "desk2d-cjk-sans.otf"
OUT_META = ROOT / "src" / "libs" / "export" / "cjkFontManifest.ts"


def double_byte_set(encoding: str, leads: range, trails: range = range(0xA1, 0xFF)) -> set[str]:
    chars: set[str] = set()
    for lead in leads:
        for trail in trails:
            try:
                ch = bytes([lead, trail]).decode(encoding)
            except UnicodeDecodeError:
                continue
            if len(ch) == 1:
                chars.add(ch)
    return chars


def big5_level1() -> set[str]:
    # Big5 frequently used characters (常用字): 0xA440-0xC67E.
    chars: set[str] = set()
    for lead in range(0xA4, 0xC7):
        for trail in list(range(0x40, 0x7F)) + list(range(0xA1, 0xFF)):
            if (lead << 8 | trail) > 0xC67E:
                break
            try:
                ch = bytes([lead, trail]).decode("big5")
            except UnicodeDecodeError:
                continue
            if len(ch) == 1:
                chars.add(ch)
    return chars


def char_groups() -> dict[str, set[str]]:
    blocks = set()
    for lo, hi in ((0x3000, 0x303F), (0x3040, 0x30FF), (0x31F0, 0x31FF), (0xFF00, 0xFFEF), (0x3130, 0x318F)):
        blocks |= {chr(c) for c in range(lo, hi + 1)}
    return {
        "gb2312": double_byte_set("gb2312", range(0xA1, 0xF8)),
        "jisx0208": double_byte_set("euc_jp", range(0xA1, 0xF5)),
        "ksx1001-hangul": double_byte_set("euc_kr", range(0xB0, 0xC9)),
        "kana-punct-fullwidth-jamo": blocks,
        "big5-level1": big5_level1(),
    }


def load_source(path: str | None) -> bytes:
    if path:
        data = Path(path).read_bytes()
    else:
        with urllib.request.urlopen(SOURCE_URL) as resp:  # noqa: S310 - pinned https URL, verified below
            data = resp.read()
    digest = hashlib.sha256(data).hexdigest()
    if digest != SOURCE_SHA256:
        sys.exit(f"source SHA-256 mismatch: {digest} != {SOURCE_SHA256}")
    return data


def build(source: bytes, groups: dict[str, set[str]]) -> tuple[bytes, list[int]]:
    from fontTools import subset
    from fontTools.ttLib import TTFont

    font = TTFont(io.BytesIO(source), recalcTimestamp=False)
    cmap = font.getBestCmap()
    wanted = sorted({ord(c) for g in groups.values() for c in g if ord(c) in cmap and ord(c) >= 0x80})
    opts = subset.Options()
    opts.hinting = False
    opts.desubroutinize = True  # each glyph stands alone, so a PDF copies only the glyphs it uses
    opts.layout_features = []
    opts.notdef_outline = True
    opts.name_IDs = [0, 1, 2, 3, 4, 5, 6, 13, 14]
    opts.name_languages = [0x409]
    opts.drop_tables += ["GSUB", "GPOS", "GDEF", "BASE", "VORG", "vhea", "vmtx", "DSIG", "meta"]
    sub = subset.Subsetter(opts)
    sub.populate(unicodes=wanted)
    sub.subset(font)

    name = font["name"]
    for rec in list(name.names):
        if rec.nameID in (1, 4, 16, 21):
            rec.string = FAMILY
        elif rec.nameID == 2:
            rec.string = "Regular"
        elif rec.nameID == 3:
            rec.string = f"{PS_NAME};{SOURCE_TAG};{SOURCE_COMMIT[:12]}"
        elif rec.nameID == 6:
            rec.string = PS_NAME
        elif rec.nameID == 5:
            rec.string = f"Version 2.004; Desk2D subset ({SOURCE_TAG} {SOURCE_COMMIT[:12]})"
    name.names = [r for r in name.names if r.nameID not in (16, 17, 21, 22)]
    cff = font["CFF "].cff
    cff.fontNames = [PS_NAME]
    top = cff.topDictIndex[0]
    for key in ("FullName", "FamilyName"):
        if hasattr(top, key):
            setattr(top, key, FAMILY)
    if hasattr(top, "FDArray"):
        for fd in top.FDArray:
            if hasattr(fd, "FontName"):
                fd.FontName = PS_NAME + "-" + fd.FontName.split("-")[-1]
    blob = " ".join(str(r.toUnicode()) for r in name.names if r.nameID in (1, 3, 4, 6))
    assert "Noto" not in blob and "Source" not in blob, blob
    out = io.BytesIO()
    font.save(out)
    return out.getvalue(), wanted


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--source")
    ap.add_argument("--max-bytes", type=int, default=4_000_000)
    ap.add_argument("--without", action="append", default=[], help="drop a character group")
    args = ap.parse_args()
    groups = {k: v for k, v in char_groups().items() if k not in args.without}
    data, cps = build(load_source(args.source), groups)
    print(f"{len(cps)} code points, {len(data)} bytes")
    if len(data) > args.max_bytes:
        sys.exit(f"too large: {len(data)} > {args.max_bytes} (try --without big5-level1)")
    OUT_FONT.parent.mkdir(parents=True, exist_ok=True)
    OUT_FONT.write_bytes(data)
    OUT_META.write_text(
        "// Generated by scripts/fonts/build-cjk-font.py. Do not edit by hand.\n"
        "export const CJK_FONT_MANIFEST = "
        + json.dumps(
            {
                "file": "fonts/desk2d-cjk-sans.otf",
                "family": FAMILY,
                "postScriptName": PS_NAME,
                "sha256": hashlib.sha256(data).hexdigest(),
                "bytes": len(data),
                "codePoints": len(cps),
                "groups": sorted(groups),
                "source": {"url": SOURCE_URL, "tag": SOURCE_TAG, "commit": SOURCE_COMMIT, "sha256": SOURCE_SHA256, "license": "OFL-1.1"},
            },
            indent=2,
        )
        + " as const;\n",
        encoding="utf-8",
    )
    print("wrote", OUT_FONT.relative_to(ROOT), "and", OUT_META.relative_to(ROOT))


if __name__ == "__main__":
    main()
