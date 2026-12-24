"""Boot the same isolated sidecar entry used by the installed-plugin launcher."""
import json
import os
from contextlib import closing
from pathlib import Path
import sqlite3
import subprocess
import sys
import tempfile
import threading
import unittest


class PluginSourceTests(unittest.TestCase):
    def launch(self, root, phase, *, ready=True):
        script = Path(__file__).with_name(f"phase{phase}-sidecar.py").resolve()
        config = root / "fixture.json"
        config.write_text(json.dumps(dict(host="127.0.0.1", port=0, principal="fixture",
            provider="huohuo-host", database=str(root / "business.sqlite3"))))
        with subprocess.Popen([sys.executable, str(script), str(config)], cwd=root,
                              env={**os.environ, "PYTHONPATH":str(script.parents[1] / "sidecar")},
                              stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE) as child:
            timeout = threading.Timer(20, child.kill)
            timeout.start()
            try:
                response = child.stdout.readline().strip()
                _, error = child.communicate(timeout=10)
            finally:
                timeout.cancel()
            if ready:
                self.assertEqual(response, b"ready", error.decode(errors="replace"))
                self.assertEqual(child.returncode, 0)
            else:
                self.assertFalse(response)
                self.assertIn(b"CalendarUnavailable", error)

    def test_gateway_calendar_and_delivery_grants_survive_restart_without_reseeding(self):
        with tempfile.TemporaryDirectory(prefix="huohuo-plugin-phase5-") as tmp:
            root = Path(tmp)
            self.launch(root, 5)
            def revisions():
                with closing(sqlite3.connect(root / "business.sqlite3")) as db:
                    return dict(db.execute("SELECT connection_id,revision FROM data_source_connections "
                                           "WHERE principal='fixture'"))
            first = revisions()
            for name in ("sina_tencent", "akshare"):
                self.assertGreater(first[name], 1)
            self.launch(root, 5)
            self.assertEqual(revisions(), first)
            (root / "test-control.json").write_text('{"calendar_fail":true}')
            self.launch(root, 5, ready=False)
            self.assertEqual(revisions(), first)

    def test_blocked_calendar_source_does_not_prevent_reopening_settings(self):
        from huohuo.server import Service

        with tempfile.TemporaryDirectory(prefix="huohuo-plugin-block-") as tmp:
            root = Path(tmp)
            self.launch(root, 5)
            config = json.loads((root / "fixture.json").read_text())
            with Service(config) as service:
                catalog = service.data_plane_registry.connections
                _, revision = catalog.upstream_state("fixture", "personal", "sina")
                catalog.command("fixture", dict(action="upstream", upstream="sina", enabled=False,
                                                expected_revision=revision, request_id="block-sina"))
            self.launch(root, 5)
            with Service(config) as service:
                catalog = service.data_plane_registry.connections
                self.assertEqual(catalog.upstream_state("fixture", "personal", "sina"), (False, revision + 1))
                self.assertTrue(catalog.get("fixture", "sina_tencent").enabled)

    def test_phase_four_uses_the_same_calendar_entry(self):
        with tempfile.TemporaryDirectory(prefix="huohuo-plugin-phase4-") as tmp:
            self.launch(Path(tmp), 4)
