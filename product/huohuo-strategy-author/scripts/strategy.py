#!/usr/bin/env python3
"""用火火安装器的同版静态检查校验、打包本地 Tier 1 策略。仅依赖 Python 3.11+。"""
import argparse
import io
import json
from pathlib import Path
import sys
import zipfile

# 下载包携带同版校验模块，源码树直接复用 sidecar。
HERE = Path(__file__).resolve().parent
if not (HERE / 'huohuo').is_dir() and HERE.parent.parent.name == 'product':
    sys.path.insert(0, str(HERE.parents[2] / 'sidecar'))

from huohuo.strategies.plugins.contracts import StrategyPluginError
from huohuo.strategies.plugins.installer import (
    MAX_ZIP_UNCOMPRESSED_BYTES, TierAuditPipeline, parse_hhstrat_zip,
)
from huohuo.strategies.plugins.manifest import MANIFEST_FILENAME, validate_params


def archive(files: dict[str, bytes]) -> bytes:
    """只写入指定的文件，保留固定时间戳，避免带入工作目录中的其他内容。"""
    stream = io.BytesIO()
    with zipfile.ZipFile(stream, 'w') as z:
        for name, content in sorted(files.items()):
            info = zipfile.ZipInfo(name)
            info.create_system = 3
            info.external_attr = 0o100644 << 16
            z.writestr(info, content, compress_type=zipfile.ZIP_DEFLATED)
    return stream.getvalue()


def checked_manifest(path: Path) -> dict:
    if path.is_dir():
        path = path / MANIFEST_FILENAME
    with path.open('rb') as source:
        raw = source.read(MAX_ZIP_UNCOMPRESSED_BYTES + 1)
    if len(raw) > MAX_ZIP_UNCOMPRESSED_BYTES:
        raise ValueError('输入文件超过 2 MB，请精简后重试。')
    if path.suffix.lower() != '.zip':
        raw = archive({MANIFEST_FILENAME: raw})
    manifest = parse_hhstrat_zip(raw).manifest
    if manifest['package_id'].startswith('builtin.'):
        raise ValueError('builtin. 为内置包保留，请从 assets 中的可编辑示例开始。')
    program = TierAuditPipeline().audit(manifest)
    defaults = validate_params(manifest['params_schema'], {})
    program.validate_window_params(defaults)
    if manifest.get('universe_mode') == 'asset_pool':
        raise ValueError('自定义策略当前仅支持固定篮子，请调整规则和 universe_mode。')
    requirements = manifest.get('data_requirements') or {}
    if requirements and requirements['frequency'] not in ('1d', 'daily'):
        raise ValueError('当前只支持日线，data_requirements.frequency 请填写 1d。')
    if 'volume' in program.fields_used and not requirements.get('requires_volume_verified'):
        raise ValueError('使用成交量时须声明 requires_volume_verified 为 true。')
    fields = program.fields_used | ({'high', 'low'} if program.uses_path_vars else set())
    if requirements:
        missing = fields.difference(requirements['fields'])
        if missing:
            raise ValueError('data_requirements.fields 缺少行情字段 ' + '、'.join(sorted(missing)))
    return manifest


def package(manifest: dict) -> bytes:
    raw = json.dumps(manifest, ensure_ascii=False, indent=2, allow_nan=False).encode('utf-8')
    data = archive({MANIFEST_FILENAME: raw})
    if len(data) > MAX_ZIP_UNCOMPRESSED_BYTES:
        raise ValueError('打包结果超过 2 MB，请精简后重试。')
    parse_hhstrat_zip(data)
    return data


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('action', choices=['validate', 'pack'], help='静态校验或生成新策略包')
    parser.add_argument('source', type=Path, help='JSON 文件、含清单的目录或待校验的 ZIP')
    parser.add_argument('-o', '--output', type=Path, help='另存为指定的 .hhstrat.zip 文件')
    args = parser.parse_args()
    if args.action == 'validate' and args.output:
        parser.error('validate 不写文件，请去掉 --output。')
    if args.action == 'pack' and args.source.suffix.lower() == '.zip':
        parser.error('请解压后修改清单 JSON，再用 pack 打包。')
    try:
        manifest = checked_manifest(args.source)
        label = f"{manifest['package_id']}@{manifest['version']}"
        print(f"静态校验通过  {label}  SHA-256 {manifest['checksum_sha256']}")
        if args.action == 'pack':
            output = args.output or Path(label + '.hhstrat.zip')
            if not output.name.endswith('.hhstrat.zip'):
                raise ValueError('输出文件名须以 .hhstrat.zip 结尾。')
            data = package(manifest)
            with output.open('xb') as dest:
                dest.write(data)
            print(f'已生成 {output}')
        return 0
    except StrategyPluginError as exc:
        print(f'[{exc.code}] {exc.message}', file=sys.stderr)
    except FileExistsError:
        print('目标文件已存在。请更换版本或用 -o 指定新文件名。', file=sys.stderr)
    except (OSError, ValueError, TypeError, OverflowError, RecursionError, RuntimeError) as exc:
        print(f'检查或打包失败，{exc}', file=sys.stderr)
    return 1


if __name__ == '__main__':
    raise SystemExit(main())
