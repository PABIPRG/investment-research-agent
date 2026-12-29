"""Select from source files, so adding a test does not require editing the workflow."""
import argparse
from concurrent.futures import ProcessPoolExecutor
import io
import multiprocessing
from pathlib import Path
import subprocess
import sys
import unittest


def node_tests(group, workers=None, shard=1, shards=1):
    sources = sorted(Path("tests").rglob("*.test.ts"))
    compiled = [Path("lib") / path.with_suffix(".js") for path in sources]
    modules = sorted(Path("tests").rglob("*.test.mjs"))
    if not compiled or not modules:
        raise SystemExit("Missing Node test sources")
    missing = [str(path) for path in compiled if not path.is_file()]
    if missing:
        raise SystemExit("Missing compiled tests: " + ", ".join(missing))
    options = [f"--test-concurrency={workers}"] if workers else []
    if shards > 1:
        options.append(f"--test-shard={shard}/{shards}")
    for name, files in (("compiled", compiled), ("modules", modules)):
        if group is None or group == name:
            if shards > len(files):
                raise SystemExit(f"More shards than {name} test files")
            print(f"Node {name}: {len(files)} files, shard {shard}/{shards}", flush=True)
            subprocess.run(["node", "--test", *options, *files], check=True)


def cases(suite):
    for test in suite:
        if isinstance(test, unittest.TestSuite):
            yield from cases(test)
        else:
            yield test


def select_shard(suite, index, count):
    # Keep module/class fixtures together. Break ties in discovery order, never by hash.
    groups = [[] for _ in range(count)]
    sizes = [0] * count
    for module in sorted(suite, key=lambda group: group.countTestCases(), reverse=True):
        size = module.countTestCases()
        if size:
            target = sizes.index(min(sizes))
            groups[target].append(module)
            sizes[target] += size
    if not all(sizes):
        raise SystemExit("More shards than non-empty test modules")
    return groups[index - 1]


def run_module(suite):
    # Send failure details back as a unit so parallel workers cannot interleave tracebacks.
    log = io.StringIO()
    result = unittest.TextTestRunner(stream=log, verbosity=0).run(suite)
    return result.testsRun, len(result.skipped), "" if result.wasSuccessful() else log.getvalue()


def python_tests(shard, shards, workers):
    loader = unittest.TestLoader()
    suite = loader.discover("tests", pattern="test_*.py")
    if loader.errors:
        raise SystemExit("\n".join(loader.errors))
    # The two existing fixture modules provide data, not TestCase classes.
    fixtures = {"test_industry_chain_fixtures.py", "test_transfer_fixtures.py"}
    expected = {path.resolve() for path in Path("tests").rglob("test_*.py") if path.name not in fixtures}
    selected = {Path(sys.modules[type(t).__module__].__file__).resolve() for t in cases(suite)}
    if not selected or expected - selected:
        raise SystemExit("Python modules without discovered tests: " + ", ".join(map(str, sorted(expected - selected))))
    if shards == 1 and not workers:
        print(f"Running {suite.countTestCases()} Python tests from {len(selected)} modules", flush=True)
        if not unittest.TextTestRunner().run(suite).wasSuccessful():
            raise SystemExit(1)
        return

    groups = select_shard(suite, shard, shards)
    planned = sum(group.countTestCases() for group in groups)
    print(f"Shard {shard}/{shards}: {planned} of {suite.countTestCases()} tests, {len(groups)} suites", flush=True)
    ran = skipped = 0
    failed = False
    with ProcessPoolExecutor(max_workers=workers or 1, mp_context=multiprocessing.get_context("spawn")) as pool:
        for count, skips, error in pool.map(run_module, groups):
            ran += count
            skipped += skips
            if error:
                print(error, file=sys.stderr, flush=True)
                failed = True
    print(f"Ran {ran} tests (skipped={skipped})")
    if ran != planned:
        raise SystemExit(f"Expected {planned} tests, ran {ran}")
    if failed:
        raise SystemExit(1)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    suites = parser.add_subparsers(dest="suite", required=True)
    node = suites.add_parser("node")
    node.add_argument("--group", choices=("compiled", "modules"))
    python = suites.add_parser("python")
    for command in (node, python):
        command.add_argument("--workers", type=int)
        command.add_argument("--shard", type=int, default=1)
        command.add_argument("--shards", type=int, default=1)
    args = parser.parse_args()
    if args.workers is not None and args.workers < 1:
        parser.error("--workers must be positive")
    if not 1 <= args.shard <= args.shards:
        parser.error("--shard must be between 1 and --shards")
    if args.suite == "node":
        node_tests(args.group, args.workers, args.shard, args.shards)
    else:
        python_tests(args.shard, args.shards, args.workers)
