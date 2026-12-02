"""Build the portable release zip: dist/cs2-demo-analyzer-v<version>.zip

Contents (no .venv, no parsed runs, no dev scripts):
  start.bat  README.md  VERSION
  server/    frontend/   assets/    data/pro_players.json  data/pro_teams.json
"""
import argparse
import hashlib
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DIST = ROOT / "dist"

INCLUDE_FILES = ["start.bat", "README.md", "VERSION"]
INCLUDE_DIRS = ["server", "frontend", "assets"]
INCLUDE_DATA_FILES = ["pro_players.json", "pro_teams.json"]

SKIP_DIRS = {"__pycache__", ".venv", "dist", ".git"}
SKIP_SUFFIX = {".pyc", ".pyo", ".log", ".dem", ".work"}


def version():
    p = ROOT / "VERSION"
    return p.read_text(encoding="utf-8").strip() if p.exists() else "0.0.0"


def iter_payload():
    for name in INCLUDE_FILES:
        p = ROOT / name
        if p.exists():
            yield p, name
    for d in INCLUDE_DIRS:
        base = ROOT / d
        if not base.exists():
            continue
        for p in sorted(base.rglob("*")):
            if not p.is_file():
                continue
            rel = p.relative_to(ROOT)
            if any(part in SKIP_DIRS for part in rel.parts):
                continue
            if p.suffix.lower() in SKIP_SUFFIX:
                continue
            yield p, str(rel)
    for name in INCLUDE_DATA_FILES:
        p = ROOT / "data" / name
        if p.exists():
            yield p, f"data/{name}"


def build(out: Path):
    entries = list(iter_payload())
    out.parent.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(out, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=9) as zf:
        for src, arc in entries:
            zf.write(src, arcname=f"cs2-demo-analyzer/{arc}")
    size = out.stat().st_size
    digest = hashlib.sha256(out.read_bytes()).hexdigest()
    return len(entries), size, digest


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default=None, help="output zip path")
    ap.add_argument("--print-version", action="store_true")
    args = ap.parse_args()

    ver = version()
    if args.print_version:
        print(ver)
        return
    out = Path(args.out) if args.out else DIST / f"cs2-demo-analyzer-v{ver}.zip"
    count, size, digest = build(out)
    print(f"version : {ver}")
    print(f"files   : {count}")
    print(f"size    : {size / 1048576:.2f} MB")
    print(f"sha256  : {digest}")
    print(f"output  : {out}")


if __name__ == "__main__":
    main()