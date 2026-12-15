"""在仓外、无 site-packages 的解释器里，用页面实际下载的资料重新制作策略包。"""
import base64
import io
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
import zipfile

ROOT = Path(__file__).resolve().parents[1]
BUILD = ROOT / 'scripts' / 'build-strategy-kit.py'


def offline(*args, cwd):
    env = os.environ.copy()
    env.pop('PYTHONPATH', None)
    return subprocess.run([sys.executable, '-B', '-S', '-X', 'utf8', *args],
                          cwd=cwd, capture_output=True, encoding='utf-8', env=env)


class StrategyAuthorKitTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        result = offline(BUILD, cwd=ROOT)
        if result.returncode:
            raise AssertionError(result.stderr)
        cls.downloads = json.loads(result.stdout)
        cls.demos = cls.downloads['demos']

    def unpack(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        archive = zipfile.ZipFile(io.BytesIO(base64.b64decode(self.downloads['kit'])))
        with archive:
            archive.extractall(folder.name)
        return Path(folder.name) / 'huohuo-strategy-author'

    def test_standalone_kit_roundtrips_all_downloads(self):
        kit = self.unpack()
        self.assertEqual((kit / 'references/guide.md').read_text('utf8'), self.downloads['guide'])
        self.assertTrue((kit / 'SKILL.md').is_file())
        self.assertEqual(len(self.demos), 3)
        for demo in self.demos:
            with self.subTest(name=demo['name']):
                original = base64.b64decode(demo['base64'])
                self.assertEqual((kit / 'examples' / demo['file']).read_bytes(), original)
                source = kit / 'assets' / (demo['file'].removesuffix('.hhstrat.zip') + '.json')
                for action in ('validate', 'pack'):
                    result = offline('scripts/strategy.py', action, source, cwd=kit)
                    self.assertEqual(result.returncode, 0, result.stderr)
                saved, = kit.glob('*.hhstrat.zip')
                self.assertEqual(saved.read_bytes(), original)
                self.assertEqual(offline('scripts/strategy.py', 'validate', saved, cwd=kit).returncode, 0)
                saved.rename(kit / ('checked-' + source.stem + '.zip'))

    def test_edit_and_reject_bad_packages_without_output(self):
        kit = self.unpack()
        source = kit / '我的规则.json'
        draft = json.loads((kit / 'assets/ma-cross.json').read_text('utf8'))
        draft.update(package_id='local.study', version='2.0.0')
        draft['params_schema']['properties']['fast']['default'] = 7
        def run():
            source.write_text(json.dumps(draft), encoding='utf8')
            return offline('scripts/strategy.py', 'pack', source, cwd=kit)
        result = run()
        self.assertEqual(result.returncode, 0, result.stderr)
        saved, = kit.glob('*.hhstrat.zip')
        with zipfile.ZipFile(saved) as z:
            self.assertEqual(z.namelist(), ['huohuo-strategy.manifest.json'])
            data = json.loads(z.read(z.namelist()[0]))
        self.assertEqual(data['package_id'], 'local.study')
        self.assertEqual(data['params_schema']['properties']['fast']['default'], 7)
        self.assertIn('checksum_sha256', data)
        protected = saved.read_bytes()
        draft['summary'] = '同名文件不应被覆盖'
        self.assertNotEqual(run().returncode, 0)
        self.assertEqual(saved.read_bytes(), protected)
        draft['version'] = '2.0.1'
        valid = json.dumps(draft)
        for field, value, expected in (
            ('entry', 'REF(close, -1) > close', 'LOOKAHEAD_FORBIDDEN'),
            ('package_id', 'builtin.my_copy', 'builtin'),
            ('fast', 30, 'PARAMS_INVALID'),
            ('tier', 'tier2_python_sandbox', 'UNSUPPORTED_TIER'),
            ('checksum_sha256', 'f'*64, 'PACKAGE_INTEGRITY_ERROR'),
        ):
            draft = json.loads(valid)
            if field == 'entry':
                draft['ir_spec']['entry'] = value
            elif field == 'fast':
                draft['params_schema']['properties']['fast']['default'] = value
            else:
                draft[field] = value
                if field == 'tier':
                    draft.pop('ir_spec')
            with self.subTest(field=field):
                failure = run()
                self.assertNotEqual(failure.returncode, 0)
                self.assertIn(expected, failure.stderr)
                self.assertNotIn('Traceback', failure.stderr)
                self.assertEqual(list(kit.glob('*.hhstrat.zip')), [saved])

    def test_static_checks_on_edited_directory_and_default_windows(self):
        kit = self.unpack()
        folder = kit / '我的规则'
        folder.mkdir()
        source = folder / 'huohuo-strategy.manifest.json'
        (folder / 'notes.txt').write_text('仅保存在本地的笔记', encoding='utf8')
        original = (kit / 'assets/ma-cross.json').read_text('utf8')
        source.write_text(original, encoding='utf8')
        result = offline('scripts/strategy.py', 'pack', folder, '-o', 'rule.hhstrat.zip', cwd=kit)
        self.assertEqual(result.returncode, 0, result.stderr)
        with zipfile.ZipFile(kit / 'rule.hhstrat.zip') as z:
            self.assertEqual(z.namelist(), [source.name])
        for part, changes, message in (
            ('data_requirements', {'frequency': '5m'}, 'frequency'),
            ('data_requirements', {'fields': ['high']}, 'fields'),
            ('ir_spec', {'entry': 'volume > 1000'}, 'requires_volume_verified'),
            ('path', {'exit': 'close < HIGH_SINCE_ENTRY - 2'}, 'high、low'),
            ('fast', {'default': 0, 'minimum': 0}, 'SMA'),
            ('fast', {'default': 2.5, 'type': 'number'}, 'SMA'),
        ):
            with self.subTest(changes=changes):
                draft = json.loads(original)
                if part == 'fast':
                    draft['params_schema']['properties']['fast'].update(changes)
                elif part == 'path':
                    draft['ir_spec'].update(changes)
                    draft['data_requirements']['fields'] = ['close']
                else:
                    draft[part].update(changes)
                source.write_text(json.dumps(draft), encoding='utf8')
                result = offline('scripts/strategy.py', 'validate', folder, cwd=kit)
                self.assertNotEqual(result.returncode, 0)
                self.assertIn(message, result.stderr)
                self.assertNotIn('Traceback', result.stderr)

    def test_downloads_are_installable_and_signals_are_causal(self):
        import pandas as pd
        from huohuo.strategies.plugins import parse_hhstrat_zip, TierAuditPipeline, RunnerRegistry
        # 第 21 根突破前 20 根的 101，第 23 根收盘跌破均线和 ATR 退出线。
        frame = pd.DataFrame([dict(open=p, high=p+1, low=p-1, close=p)
                              for p in [100]*20 + [103, 104, 98, 100]])
        ids = set()
        for demo in self.demos:
            manifest = parse_hhstrat_zip(base64.b64decode(demo['base64'])).manifest
            self.assertEqual(manifest['display_name'], demo['name'])
            ids.add(manifest['package_id'])
            self.assertFalse(manifest['package_id'].startswith('builtin.'))
            self.assertTrue(TierAuditPipeline().audit(manifest))
            runner = RunnerRegistry().get_runner(manifest)
            signals = runner.run(frame, {}, manifest).signals.tolist()
            self.assertEqual(signals[:22], [0]*20 + [1, 1])
            self.assertEqual(signals[22:], [1, 1] if demo['file'] == 'ma-cross.hhstrat.zip' else [0, 0])
            if demo['file'] == 'breakout.hhstrat.zip':
                equal = frame.iloc[:21].copy()
                equal.loc[20, ['open', 'high', 'low', 'close']] = [101, 102, 100, 101]
                self.assertEqual(runner.run(equal, {}, manifest).signals.tolist(), [0] * 21)
            for cutoff in (19, 21, 23):
                self.assertEqual(runner.run(frame[:cutoff], {}, manifest).signals.tolist(),
                                 signals[:cutoff])
        self.assertEqual(len(ids), 3)
