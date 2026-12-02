from __future__ import annotations

import os
import pathlib
from fontTools import subset

EXT_ROOT = pathlib.Path(__file__).resolve().parents[1]
FONT_SRC_DIR = pathlib.Path(os.environ.get("POND_FONT_SRC_DIR", str(EXT_ROOT / "fonts-src")))
FONT_OUT_DIR = EXT_ROOT / "public" / "fonts"

SCAN_PATHS = [
    EXT_ROOT / "popup.html",
    EXT_ROOT / "options.html",
    *(EXT_ROOT / "src" / "ui").rglob("*.ts"),
    *(EXT_ROOT / "src" / "shared").rglob("*.ts"),
    EXT_ROOT / "src" / "background" / "actions.ts",
]

EXTRA_PUNCTUATION = "—，。！？：；（）【】《》“”‘’、…·0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz "

WEIGHT_FILES = {
    400: FONT_SRC_DIR / "HarmonyOS_Sans_SC_Regular.ttf",
    500: FONT_SRC_DIR / "HarmonyOS_Sans_SC_Medium.ttf",
    700: FONT_SRC_DIR / "HarmonyOS_Sans_SC_Bold.ttf",
}


def collect_needed_chars() -> str:
    chars: set[str] = set(EXTRA_PUNCTUATION)
    for path in SCAN_PATHS:
        if not path.is_file():
            continue
        text = path.read_text(encoding="utf-8", errors="ignore")
        for ch in text:
            code = ord(ch)
            if code >= 0x2000:
                chars.add(ch)
    return "".join(sorted(chars))


def main() -> None:
    FONT_OUT_DIR.mkdir(parents=True, exist_ok=True)
    text = collect_needed_chars()
    cjk_count = sum(1 for ch in text if ord(ch) >= 0x4E00)
    print(f"Collected {len(text)} unique glyphs ({cjk_count} CJK characters).")

    for weight, src_ttf in WEIGHT_FILES.items():
        if not src_ttf.is_file():
            raise FileNotFoundError(f"Missing HarmonyOS source font: {src_ttf}")
        out_woff2 = FONT_OUT_DIR / f"HarmonyOS_Sans_SC_{weight}.subset.woff2"
        args = [
            str(src_ttf),
            f"--text={text}",
            "--flavor=woff2",
            "--layout-features=*",
            f"--output-file={out_woff2}",
        ]
        subset.main(args)
        kb = out_woff2.stat().st_size / 1024
        print(f"  -> {out_woff2.name}: {kb:.1f} KB")


if __name__ == "__main__":
    main()
