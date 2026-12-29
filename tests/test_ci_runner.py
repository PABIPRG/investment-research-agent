"""Exercise CI selection with tiny suites, independent of the product fixtures."""
from contextlib import chdir
import os
from pathlib import Path
import runpy
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

RUNNER = Path(__file__).resolve().parents[1] / "scripts/run-ci-tests.py"


class CiRunnerTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.tests = self.root / "tests"
        self.tests.mkdir()
        for name, count in (("one", 1), ("two", 2), ("three", 3), ("four", 4)):
            source = "from pathlib import Path\nimport unittest\nclass Cases(unittest.TestCase):\n"
            for i in range(count):
                source += f"    def test_{i}(self): Path('{name}-{i}').touch(exist_ok=False)\n"
            (self.tests / f"test_{name}.py").write_text(source, encoding="utf-8")

    def run_shard(self, index):
        result = subprocess.run(
            [sys.executable, str(RUNNER), "python", "--shard", str(index), "--shards", "2", "--workers", "2"],
            cwd=self.root, capture_output=True, text=True, timeout=30,
            env={**os.environ, "PYTHONPATH": str(self.tests)},
        )
        return result.returncode, result.stdout + result.stderr

    def test_node_groups_include_nested_sources_and_reject_missing_output(self):
        node = runpy.run_path(str(RUNNER))["node_tests"]
        (self.tests / "nested").mkdir()
        (self.tests / "nested/demo.test.ts").touch()
        (self.tests / "demo.test.mjs").touch()
        with chdir(self.root), patch("subprocess.run") as run:
            with self.assertRaisesRegex(SystemExit, "Missing compiled tests"):
                node("compiled")
            run.assert_not_called()
            compiled = Path("lib/tests/nested/demo.test.js")
            compiled.parent.mkdir(parents=True)
            compiled.touch()
            for group in ("compiled", "modules"):
                node(group)
            commands = [call.args[0] for call in run.call_args_list]
            self.assertEqual(commands, [
                ["node", "--test", compiled],
                ["node", "--test", Path("tests/demo.test.mjs")],
            ])
            run.reset_mock()
            node(None)
            self.assertEqual(commands, [call.args[0] for call in run.call_args_list])
            run.reset_mock()
            node("compiled", workers=4)
            run.assert_called_once_with(["node", "--test", "--test-concurrency=4", compiled], check=True)
            run.reset_mock()
            with self.assertRaisesRegex(SystemExit, "More shards"):
                node("compiled", shard=1, shards=2)
            run.assert_not_called()
            (self.tests / "second.test.ts").touch()
            second = Path("lib/tests/second.test.js")
            second.touch()
            for index in (1, 2):
                node("compiled", workers=4, shard=index, shards=2)
                run.assert_called_once_with(
                    ["node", "--test", "--test-concurrency=4", f"--test-shard={index}/2", compiled, second],
                    check=True,
                )
                run.reset_mock()

    def test_shards_partition_whole_modules_exactly_once(self):
        seen = set()
        for shard in (1, 2):
            code, output = self.run_shard(shard)
            self.assertEqual(code, 0, output)
            new = {p.name for p in self.root.glob("*-*")} - seen
            self.assertEqual(len(new), 5)
            self.assertFalse({n.split("-")[0] for n in new} & {n.split("-")[0] for n in seen})
            seen.update(new)
        self.assertEqual(len(seen), 10)

    def test_bad_shard_and_undiscovered_module_fail_before_execution(self):
        self.assertNotEqual(self.run_shard(3)[0], 0)
        (self.tests / "test_empty.py").touch()
        code, output = self.run_shard(1)
        self.assertNotEqual(code, 0)
        self.assertIn("test_empty.py", output)
        self.assertFalse(list(self.root.glob("*-*")))

    def test_worker_failure_fails_the_shard_with_the_original_assertion(self):
        with (self.tests / "test_four.py").open("a", encoding="utf-8") as file:
            file.write("    def test_failure(self): self.fail('intentional assertion')\n")
        code, output = self.run_shard(1)
        self.assertNotEqual(code, 0)
        self.assertIn("intentional assertion", output)
