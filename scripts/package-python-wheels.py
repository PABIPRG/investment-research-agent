"""将发行构建侧已准备的 wheel 冻结为可校验产物；不联网，不在用户安装时构建。"""
import argparse
import email
import gzip
import hashlib
import io
import json
from pathlib import Path
import re
import tarfile
import zipfile


def normalize(name):
    return re.sub(r'[-_.]+', '-', name).lower()


def package(lock_path, wheel_dir, output):
    wanted = {}
    for line in lock_path.read_text().splitlines():
        name, version = line.split('==')
        wanted[normalize(name)] = version
    selected = {}
    metadata = []
    for wheel in sorted(wheel_dir.glob('*.whl')):
        with zipfile.ZipFile(wheel) as archive:
            names = [n for n in archive.namelist() if n.endswith('.dist-info/METADATA')]
            if len(names) != 1:
                raise ValueError('wheel 元数据无效：' + wheel.name)
            meta = email.message_from_bytes(archive.read(names[0]))
        name, version = normalize(meta['Name']), meta['Version']
        if wanted.get(name) != version or name in selected:
            raise ValueError('wheel 不属于锁定装配或有多个候选：' + wheel.name)
        raw = wheel.read_bytes()
        sha = hashlib.sha256(raw).hexdigest()
        selected[name] = (wheel.name, raw)
        metadata.append(dict(name=name, version=version, filename=wheel.name, sha256=sha,
                             license=meta.get('License-Expression') or meta.get('License'),
                             license_files=meta.get_all('License-File', [])))
    if set(wanted) != set(selected):
        raise ValueError('缺少锁定 wheel：' + ', '.join(sorted(set(wanted) - set(selected))))
    requirements = '\n'.join(f"{m['name']}=={m['version']} --hash=sha256:{m['sha256']}" for m in metadata) + '\n'
    files = [*selected.values(), ('requirements.txt', requirements.encode()),
             ('wheel-metadata.json', (json.dumps(metadata, ensure_ascii=False, indent=2) + '\n').encode())]
    output.parent.mkdir(parents=True, exist_ok=True)
    # Stable headers; PAX preserves Linux wheel names beyond USTAR's 100-byte
    # basename limit. The bootstrap extractor already validates local PAX paths.
    uncompressed = io.BytesIO()
    with tarfile.open(fileobj=uncompressed, mode='w', format=tarfile.PAX_FORMAT) as archive:
        for name, raw in sorted(files):
            info = tarfile.TarInfo(name)
            info.size, info.mode, info.mtime = len(raw), 0o600, 0
            archive.addfile(info, io.BytesIO(raw))
    raw = uncompressed.getvalue()
    packed = gzip.compress(raw, mtime=0)
    output.write_bytes(packed)
    report = dict(file=str(output), sha256=hashlib.sha256(packed).hexdigest(), downloadBytes=len(packed),
                  expandedBytes=len(raw), requirementsLockSha256=hashlib.sha256(lock_path.read_bytes()).hexdigest(), wheels=metadata)
    output.with_suffix(output.suffix + '.json').write_text(json.dumps(report, ensure_ascii=False, indent=2) + '\n')
    print(json.dumps({k: v for k, v in report.items() if k != 'wheels'}, ensure_ascii=False))


def package_index(lock_path, wheel_dir, output, metadata_path):
    """Freeze official URLs/hashes; bundle only wheels built on the release side."""
    from urllib.parse import urlsplit
    metadata = json.loads(metadata_path.read_text())
    if metadata.get('format') != 1 or metadata.get('requirementsSha256') != hashlib.sha256(lock_path.read_bytes()).hexdigest():
        raise ValueError('下载清单与固定依赖锁不一致')
    wanted = dict((normalize(name), version) for name, version in
                  (line.split('==') for line in lock_path.read_text().splitlines()))
    selected = set(); requirements = []; files = []; upstream = 0
    for wheel in metadata['wheels']:
        name, version = normalize(wheel['name']), wheel['version']
        filename, sha = wheel['filename'], wheel['sha256']
        if name in selected or wanted.get(name) != version or not re.fullmatch(r'[a-f0-9]{64}', sha):
            raise ValueError('下载清单含未锁定或重复依赖')
        if not re.fullmatch(r'[A-Za-z0-9_.+-]+\.whl', filename) or type(wheel['size']) is not int or wheel['size'] <= 0:
            raise ValueError('wheel 文件名或大小无效')
        if metadata.get('target', {}).get('os') == 'win32' and (not filename.endswith(('-any.whl', '-win_amd64.whl')) or '-cp313t-' in filename):
            raise ValueError('wheel 不是固定 Windows x64 CPython ABI')
        if wheel['kind'] == 'upstream-wheel':
            url = urlsplit(wheel['url'])
            if url.scheme != 'https' or url.netloc != 'files.pythonhosted.org' or url.query or url.fragment or not url.path.endswith('/' + filename):
                raise ValueError('wheel 不是固定官方 HTTPS 下载地址')
            requirements.append(f"{name} @ {wheel['url']} --hash=sha256:{sha}")
            upstream += 1
        elif wheel['kind'] == 'local-wheel':
            raw = (wheel_dir / filename).read_bytes()
            if len(raw) != wheel['size'] or hashlib.sha256(raw).hexdigest() != sha:
                raise ValueError('构建端 wheel 摘要不符')
            files.append((filename, raw))
            requirements.append(f"{name}=={version} --hash=sha256:{sha}")
        else:
            raise ValueError('未知 wheel 来源')
        selected.add(name)
    if set(wanted) != selected:
        raise ValueError('下载清单缺少锁定依赖')
    files.append(('requirements.txt', ('\n'.join(requirements) + '\n').encode()))
    # Publish no builder-local paths or executable installer hooks.
    files.append(('wheel-metadata.json', (json.dumps(metadata['wheels'], ensure_ascii=False, sort_keys=True) + '\n').encode()))
    uncompressed = io.BytesIO()
    with tarfile.open(fileobj=uncompressed, mode='w', format=tarfile.PAX_FORMAT) as archive:
        for name, raw in sorted(files):
            info = tarfile.TarInfo(name); info.size, info.mode, info.mtime = len(raw), 0o600, 0
            archive.addfile(info, io.BytesIO(raw))
    raw = uncompressed.getvalue(); packed = gzip.compress(raw, mtime=0)
    output.parent.mkdir(parents=True, exist_ok=True); output.write_bytes(packed)
    report = dict(file=str(output), sha256=hashlib.sha256(packed).hexdigest(), downloadBytes=len(packed),
                  expandedBytes=len(raw), requirementsLockSha256=hashlib.sha256(lock_path.read_bytes()).hexdigest(),
                  upstreamWheelCount=upstream, wheels=metadata['wheels'])
    output.with_suffix(output.suffix + '.json').write_text(json.dumps(report, ensure_ascii=False, indent=2) + '\n')
    print(json.dumps({k: v for k, v in report.items() if k != 'wheels'}, ensure_ascii=False))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('lock', type=Path)
    parser.add_argument('wheels', type=Path)
    parser.add_argument('output', type=Path)
    parser.add_argument('--download-index', type=Path, help='固定官方下载清单元数据；不在用户端构建')
    args = parser.parse_args()
    if args.download_index:
        package_index(args.lock, args.wheels, args.output, args.download_index)
    else:
        package(args.lock, args.wheels, args.output)
