"""Distribution archives preserve Linux wheel filenames and deterministic bytes."""
import importlib.util
import json
import hashlib
import tempfile
import tarfile
import unittest
import zipfile
from pathlib import Path

spec = importlib.util.spec_from_file_location(
    'package_python_wheels', Path(__file__).parents[1] / 'scripts/package-python-wheels.py')
packager = importlib.util.module_from_spec(spec)
spec.loader.exec_module(packager)


class PythonWheelArchiveTests(unittest.TestCase):
    def test_long_linux_filename_round_trips_and_pack_is_deterministic(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            wheels = root / 'wheels'
            wheels.mkdir()
            name = ('fixture_package-1.0.0-cp313-cp313-manylinux2014_x86_64.'
                    'manylinux_2_17_x86_64.manylinux_2_28_x86_64.whl')
            self.assertGreater(len(name.encode()), 100)
            with zipfile.ZipFile(wheels / name, 'w') as wheel:
                wheel.writestr('fixture_package-1.0.0.dist-info/METADATA',
                               'Metadata-Version: 2.1\nName: fixture-package\nVersion: 1.0.0\n')
            lock = root / 'requirements.lock'
            lock.write_text('fixture-package==1.0.0\n')
            first, second = root / 'first.tgz', root / 'second.tgz'
            packager.package(lock, wheels, first)
            packager.package(lock, wheels, second)
            self.assertEqual(first.read_bytes(), second.read_bytes())
            with tarfile.open(first) as archive:
                self.assertEqual(archive.extractfile(name).read(), (wheels / name).read_bytes())
                self.assertIn(b'fixture-package==1.0.0 --hash=sha256:',
                              archive.extractfile('requirements.txt').read())

    def test_download_index_is_bound_to_lock_and_official_wheel_hashes(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory); lock = root / 'requirements.lock'
            lock.write_text('fixture==1.0.0\n')
            metadata = {'format': 1, 'target': {'os': 'win32'},
                'requirementsSha256': hashlib.sha256(lock.read_bytes()).hexdigest(),
                'wheels': [{'name': 'fixture', 'version': '1.0.0', 'filename': 'fixture-1.0.0-py3-none-any.whl',
                    'kind': 'upstream-wheel', 'url': 'https://files.pythonhosted.org/packages/fixture-1.0.0-py3-none-any.whl',
                    'sha256': 'a' * 64, 'size': 10}]}
            info = root / 'metadata.json'; info.write_text(json.dumps(metadata))
            output = root / 'index.tgz'
            packager.package_index(lock, root, output, info)
            with tarfile.open(output) as archive:
                text = archive.extractfile('requirements.txt').read().decode()
                self.assertIn('fixture @ https://files.pythonhosted.org/', text)
                self.assertIn('--hash=sha256:' + 'a' * 64, text)
                self.assertEqual(len(archive.getnames()), 2)
            first = output.read_bytes(); packager.package_index(lock, root, output, info)
            self.assertEqual(first, output.read_bytes())
            for url in ['https://evil.invalid/fixture-1.0.0-py3-none-any.whl',
                        'https://files.pythonhosted.org@evil.invalid/fixture-1.0.0-py3-none-any.whl']:
                metadata['wheels'][0]['url'] = url; info.write_text(json.dumps(metadata))
                with self.assertRaises(ValueError): packager.package_index(lock, root, output, info)
            metadata['requirementsSha256'] = '0' * 64; info.write_text(json.dumps(metadata))
            with self.assertRaises(ValueError): packager.package_index(lock, root, output, info)


if __name__ == '__main__':
    unittest.main()
