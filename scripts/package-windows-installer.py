#!/usr/bin/env python3
"""Build a self-contained Windows installer from the packaged Scaprin runtime."""

import argparse
import hashlib
import json
from pathlib import Path
import re
import subprocess
import tempfile
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parent.parent
DOWNLOADS = ROOT / "public" / "downloads"
SETUP = ROOT / "scripts" / "windows-installer"


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", type=Path, help="ZIP built by package-windows-printer.py")
    parser.add_argument("--downloads", type=Path, default=DOWNLOADS, help="Output directory")
    args = parser.parse_args()
    with args.archive.open("rb") as binary:
        digest = hashlib.file_digest(binary, "sha256").hexdigest()

    downloads = args.downloads.resolve()
    downloads.mkdir(parents=True, exist_ok=True)
    installer = downloads / "scaprin-print-setup-x64.exe"
    partial = installer.with_suffix(".partial")
    try:
        with ZipFile(args.archive) as package, tempfile.TemporaryDirectory(prefix="scaprin-installer-") as work:
            manifest = json.loads(package.read("Scaprin Print/resources/app/package.json"))
            package.getinfo("Scaprin Print/Scaprin Print.exe")
            version = manifest["version"]
            if manifest["name"] != "scaprin-print" or not re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+", version):
                raise SystemExit("Expected a versioned Scaprin Print package.")
            package.extractall(work)
            subprocess.run([
                "makensis", f"-DOUTPUT={partial}", f"-DVERSION={version}",
                f"-DPACKAGE_ID={version}-{digest[:16]}", f"-DSOURCE={Path(work) / 'Scaprin Print'}",
                "scaprin-print.nsi",
            ], cwd=SETUP, check=True)
        partial.replace(installer)
    finally:
        partial.unlink(missing_ok=True)
    print(f"{installer} ({installer.stat().st_size:,} bytes)")


if __name__ == "__main__":
    main()
