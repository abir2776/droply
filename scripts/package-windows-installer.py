#!/usr/bin/env python3
"""Build the small Windows installer and stage its versioned runtime package."""

import argparse
import hashlib
import json
from pathlib import Path
import re
import shutil
import subprocess
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parent.parent
DOWNLOADS = ROOT / "public" / "downloads"
SETUP = ROOT / "scripts" / "windows-installer"


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", type=Path, help="ZIP built by package-windows-printer.py")
    parser.add_argument("--downloads", type=Path, default=DOWNLOADS, help="Output directory")
    args = parser.parse_args()

    with ZipFile(args.archive) as package:
        manifest = json.loads(package.read("Scaprin Print/resources/app/package.json"))
        package.getinfo("Scaprin Print/Scaprin Print.exe")
    version = manifest["version"]
    if manifest["name"] != "scaprin-print" or not re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+", version):
        raise SystemExit("Expected a versioned Scaprin Print package.")

    with args.archive.open("rb") as binary:
        digest = hashlib.file_digest(binary, "sha256").hexdigest()
    downloads = args.downloads.resolve()
    downloads.mkdir(parents=True, exist_ok=True)
    payload = downloads / f"scaprin-print-{version}-windows-x64.zip"
    if payload.exists():
        with payload.open("rb") as binary:
            if hashlib.file_digest(binary, "sha256").hexdigest() != digest:
                raise SystemExit(f"{payload.name} already exists with different contents. Bump the app version to publish a new package.")
    else:
        shutil.copyfile(args.archive, payload)

    installer = downloads / "scaprin-print-setup-x64.exe"
    temporary = installer.with_suffix(".partial")
    try:
        subprocess.run([
            "makensis",
            f"-DOUTPUT={temporary}",
            f"-DVERSION={version}",
            f"-DPACKAGE_ID={version}-{digest[:16]}",
            f"-DARCHIVE_URL=https://scaprin.com/downloads/{payload.name}",
            f"-DARCHIVE_SHA256={digest}",
            "scaprin-print.nsi",
        ], cwd=SETUP, check=True)
        temporary.replace(installer)
    finally:
        temporary.unlink(missing_ok=True)
    print(f"{installer} ({installer.stat().st_size:,} bytes)")
    print(f"{payload} (SHA-256 {digest})")


if __name__ == "__main__":
    main()
