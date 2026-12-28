import os
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import shutil
import signal
import subprocess
import tempfile
from threading import BoundedSemaphore

MAX_INPUT = 20 * 1024 * 1024
MAX_OUTPUT = 32 * 1024 * 1024
WORKERS = BoundedSemaphore(2)
PDF_FILTERS = {"/ppt": "impress_pdf_Export", "/pptx": "impress_pdf_Export", "/docx": "writer_pdf_Export"}
MACRO_POLICY = """<?xml version="1.0" encoding="UTF-8"?>
<oor:items xmlns:oor="http://openoffice.org/2001/registry">
<item oor:path="/org.openoffice.Office.Common/Security/Scripting">
<prop oor:name="MacroSecurityLevel" oor:op="fuse"><value>3</value></prop>
</item></oor:items>"""


class Converter(BaseHTTPRequestHandler):
    def setup(self):
        super().setup()
        self.connection.settimeout(45)

    def do_POST(self):
        if self.path not in PDF_FILTERS:
            self.send_error(404)
            return
        length = self.headers.get("Content-Length", "")
        if not length.isascii() or not length.isdigit() or len(length) > 8 or not 1 <= int(length) <= MAX_INPUT:
            self.send_error(413)
            return
        if not WORKERS.acquire(blocking=False):
            self.send_error(503)
            return
        try:
            with tempfile.TemporaryDirectory(prefix="scaprin-document-") as temporary:
                self.convert(Path(temporary), int(length))
        finally:
            WORKERS.release()

    def convert(self, directory, length):
        profile = directory / "profile"
        (profile / "user").mkdir(parents=True)
        (profile / "user/registrymodifications.xcu").write_text(MACRO_POLICY)
        source = directory / ("document." + self.path[1:])
        with source.open("wb") as output:
            remaining = length
            while remaining:
                block = self.rfile.read(min(remaining, 65536))
                if not block:
                    self.send_error(400)
                    return
                output.write(block)
                remaining -= len(block)
        process = subprocess.Popen(
            ["soffice", f"-env:UserInstallation={profile.as_uri()}", "--headless", "--nologo",
             "--nodefault", "--norestore", "--convert-to", f"pdf:{PDF_FILTERS[self.path]}",
             "--outdir", str(directory), str(source)],
            cwd=directory, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL, start_new_session=True,
        )
        try:
            code = process.wait(timeout=30)
        except subprocess.TimeoutExpired:
            try:
                os.killpg(process.pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
            process.wait()
            self.send_error(422)
            return
        pdf = directory / "document.pdf"
        if code or not pdf.is_file() or not 1 <= pdf.stat().st_size <= MAX_OUTPUT:
            self.send_error(422)
            return
        self.send_response(200)
        self.send_header("Content-Type", "application/pdf")
        self.send_header("Content-Length", str(pdf.stat().st_size))
        self.end_headers()
        with pdf.open("rb") as content:
            shutil.copyfileobj(content, self.wfile)


if __name__ == "__main__":
    ThreadingHTTPServer(("", int(os.environ.get("CONVERTER_PORT", "8080"))), Converter).serve_forever()
