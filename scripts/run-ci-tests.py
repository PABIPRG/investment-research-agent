"""Select from source files, so adding a test does not require editing the workflow."""
from pathlib import Path
import subprocess
import sys
import unittest


def node_tests():
    sources = sorted(Path("tests").rglob("*.test.ts"))
    compiled = [Path("lib") / path.with_suffix(".js") for path in sources]
    modules = sorted(Path("tests").rglob("*.test.mjs"))
    if not compiled or not modules:
        raise SystemExit("Missing Node test sources")
    missing = [str(path) for path in compiled if not path.is_file()]
    if missing:
        raise SystemExit("Missing compiled tests: " + ", ".join(missing))
    for files in (compiled, modules):
        print(f"Running {len(files)} Node test files", flush=True)
        subprocess.run(["node", "--test", *files], check=True)


def cases(suite):
    for test in suite:
        if isinstance(test, unittest.TestSuite):
            yield from cases(test)
        else:
            yield test


def python_tests():
    loader = unittest.TestLoader()
    suite = loader.discover("tests", pattern="test_*.py")
    if loader.errors:
        raise SystemExit("\n".join(loader.errors))
    # The two existing fixture modules provide data, not TestCase classes.
    fixtures = {"test_industry_chain_fixtures.py", "test_transfer_fixtures.py"}
    expected = {path.resolve() for path in Path("tests").rglob("test_*.py") if path.name not in fixtures}
    selected = {Path(sys.modules[type(t).__module__].__file__).resolve() for t in cases(suite)}
    if not selected or expected - selected:
        raise SystemExit("Python modules without discovered tests: " + ", ".join(map(str,sorted(expected-selected))))
    print(f"Running {suite.countTestCases()} Python tests from {len(selected)} modules", flush=True)
    if not unittest.TextTestRunner().run(suite).wasSuccessful():
        raise SystemExit(1)


if __name__ == "__main__":
    if sys.argv[1:] == ["node"]:
        node_tests()
    elif sys.argv[1:] == ["python"]:
        python_tests()
    else:
        raise SystemExit("Choose node or python")
