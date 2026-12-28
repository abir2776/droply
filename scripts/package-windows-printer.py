#!/usr/bin/env python3
"""Package the local printer companion with a pinned, verified Electron runtime."""

import argparse
import hashlib
from pathlib import Path
import shutil
import tempfile
from zipfile import ZIP_DEFLATED, ZipFile

RUNTIME = "electron-v45.8.2-win32-x64.zip"
SHA256 = "995589212d0daceb6e37e828dcc565765c343aba9bf2b7acbc4f912c8b1be3b3"
ROOT = Path(__file__).resolve().parent.parent


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("runtime", type=Path, help=f"The official Electron archive {RUNTIME}")
    parser.add_argument("--output", type=Path, default=ROOT / "public/downloads/scaprin-print-windows-x64.zip")
    args = parser.parse_args()
    with args.runtime.open("rb") as binary:
        if hashlib.file_digest(binary, "sha256").hexdigest() != SHA256:
            raise SystemExit(f"Expected the official {RUNTIME} archive and its pinned SHA-256.")

    args.output.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="scaprin-package-") as work:
        package = Path(work) / "Scaprin Print"
        with ZipFile(args.runtime) as runtime:
            runtime.extractall(package)
        for locale in (package / "locales").glob("*.pak"):
            if locale.stem not in ("en-US", "bn"):
                locale.unlink()
        (package / "electron.exe").rename(package / "Scaprin Print.exe")
        shutil.copytree(ROOT / "printer-companion", package / "resources" / "app")
        shutil.copyfile(ROOT / "public" / "scaprin.png", package / "resources" / "app" / "scaprin.png")
        archive = args.output.with_suffix(".partial")
        try:
            with ZipFile(archive, "w", ZIP_DEFLATED, compresslevel=4) as output:
                for item in sorted(package.rglob("*")):
                    if item.is_file():
                        output.write(item, item.relative_to(work))
            archive.replace(args.output)
        finally:
            archive.unlink(missing_ok=True)
    print(args.output)


if __name__ == "__main__":
    main()
