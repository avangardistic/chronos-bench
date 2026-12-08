"""Static Pages rendering tests; no browser or network access required."""
from __future__ import annotations

import pathlib
import shutil
import subprocess
import sys
import tempfile
import unittest

ROOT = pathlib.Path(__file__).resolve().parent.parent


class TestStaticFallback(unittest.TestCase):
    def test_renderer_inserts_latest_fixture_as_noscript_table(self):
        with tempfile.TemporaryDirectory() as directory:
            index = pathlib.Path(directory) / "index.html"
            shutil.copyfile(ROOT / "docs/index.html", index)
            subprocess.run(
                [
                    sys.executable,
                    str(ROOT / "tools/render_pages.py"),
                    str(ROOT / "tests/fixtures/sample_results.json"),
                    str(index),
                ],
                check=True,
                capture_output=True,
                text=True,
            )
            html = index.read_text(encoding="utf-8")
        self.assertIn("Snapshot from 2026-12-07T18:15:00+00:00 (UTC), runner commit sample123", html)
        self.assertIn("time.beta.example.net", html)
        self.assertIn("<noscript>", html)
        self.assertIn("data-label=\"Offset jitter (ms)\"", html)
        self.assertIn("0%", html)


if __name__ == "__main__":
    unittest.main()
