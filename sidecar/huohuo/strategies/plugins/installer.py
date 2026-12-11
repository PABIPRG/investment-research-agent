# -*- coding: utf-8 -*-
""".hhstrat.zip 安装管线：安全解析、Manifest 校验、Tier 审计分流与安装预览。

安全边界：只读 zip 内容、绝不解压落盘；拒绝路径穿越/绝对路径/盘符/符号链接；
文件数与解压总字节硬限额；manifest 校验和不符即拒绝。
"""

from __future__ import annotations

import io
import json
import re
import zipfile
from dataclasses import dataclass
from typing import Any

from .contracts import (
    TIER1_DECLARATIVE,
    TIER2_PYTHON_SANDBOX,
    TIER3_EXTERNAL,
    TRUST_LABELS,
    TIER_LABELS,
    VALID_TRUST_LEVELS,
    PackageIntegrityError,
    ParamsInvalidError,
    PluginRef,
    UnsupportedTierError,
)
from .dsl import Tier1DslAuditor
from .manifest import MANIFEST_FILENAME, compute_manifest_checksum, validate_manifest

MAX_ZIP_ENTRIES = 32
MAX_ZIP_UNCOMPRESSED_BYTES = 2 * 1024 * 1024

_DRIVE_RE = re.compile(r'^[A-Za-z]:')


@dataclass(frozen=True)
class ParsedPackage:
    manifest: dict
    checksum_sha256: str
    files: tuple
    manifest_path: str

    def to_ref(self) -> PluginRef:
        manifest = self.manifest
        return PluginRef(
            package_id=manifest['package_id'],
            version=manifest['version'],
            tier=manifest['tier'],
            checksum_sha256=self.checksum_sha256,
        )


def _reject_unsafe_name(name: Any) -> None:
    if not isinstance(name, str) or not name.strip():
        raise PackageIntegrityError('zip 条目名无效')
    if name.startswith(('/', '\\')):
        raise PackageIntegrityError(f'zip 条目不允许绝对路径：{name}')
    if _DRIVE_RE.match(name):
        raise PackageIntegrityError(f'zip 条目不允许盘符路径：{name}')
    parts = name.replace('\\', '/').split('/')
    if any(part == '..' for part in parts):
        raise PackageIntegrityError(f'zip 条目存在路径穿越：{name}')


def _locate_manifest(names: list) -> str:
    if MANIFEST_FILENAME in names:
        return MANIFEST_FILENAME
    candidates = [name for name in names if name.endswith('/' + MANIFEST_FILENAME) and name.count('/') == 1]
    if len(candidates) == 1:
        return candidates[0]
    if len(candidates) > 1:
        raise PackageIntegrityError('包内存在多个 manifest，无法确定主 manifest')
    raise PackageIntegrityError(f'包内缺少 {MANIFEST_FILENAME}')


def parse_hhstrat_zip(zip_bytes: Any) -> ParsedPackage:
    """安全解析 .hhstrat.zip：限额、路径安全、manifest 校验与校验和核验。"""

    if isinstance(zip_bytes, (bytearray, memoryview)):
        zip_bytes = bytes(zip_bytes)
    if not isinstance(zip_bytes, bytes):
        raise PackageIntegrityError('包内容必须为 bytes')
    try:
        with zipfile.ZipFile(io.BytesIO(zip_bytes)) as zf:
            infos = zf.infolist()
            if len(infos) > MAX_ZIP_ENTRIES:
                raise PackageIntegrityError(f'包文件数超出上限（{len(infos)} > {MAX_ZIP_ENTRIES}）')
            if sum(info.file_size for info in infos) > MAX_ZIP_UNCOMPRESSED_BYTES:
                raise PackageIntegrityError('包解压后总大小超出 2 MB 上限')
            names: list[str] = []
            for info in infos:
                _reject_unsafe_name(info.filename)
                if (info.external_attr >> 16 & 0o170000) == 0o120000:
                    raise PackageIntegrityError(f'zip 条目不允许符号链接：{info.filename}')
                names.append(info.filename)
            manifest_path = _locate_manifest(names)
            raw = zf.read(manifest_path)
    except zipfile.BadZipFile as exc:
        raise PackageIntegrityError('不是合法的 .hhstrat 包：zip 归档损坏') from exc
    try:
        manifest_raw = json.loads(raw.decode('utf-8'))
    except (UnicodeDecodeError, json.JSONDecodeError):
        raise PackageIntegrityError('manifest 不是合法的 JSON') from None
    if not isinstance(manifest_raw, dict):
        raise PackageIntegrityError('manifest 必须为 JSON 对象')
    manifest = validate_manifest(manifest_raw)
    declared = manifest.get('checksum_sha256')
    computed = compute_manifest_checksum(manifest)
    if declared is not None:
        if declared != computed:
            raise PackageIntegrityError('manifest 校验和与包内容不一致')
        checksum = declared
    else:
        manifest['checksum_sha256'] = computed
        checksum = computed
    return ParsedPackage(manifest=manifest, checksum_sha256=checksum, files=tuple(names), manifest_path=manifest_path)


class TierAuditPipeline:
    """按 tier 分流的安装审计：Tier 1 走静态 DSL 审计；Tier 2/3 当前版本拒绝。"""

    def audit(self, manifest: dict):
        tier = manifest.get('tier')
        if tier == TIER1_DECLARATIVE:
            return Tier1DslAuditor().audit(manifest)
        if tier in (TIER2_PYTHON_SANDBOX, TIER3_EXTERNAL):
            raise UnsupportedTierError(f'当前版本暂不支持 {tier} 策略包')
        raise UnsupportedTierError(f'未知的策略层级：{tier!r}')


def _params_summary(manifest: dict) -> list:
    properties = (manifest.get('params_schema') or {}).get('properties') or {}
    summary = []
    for name in sorted(properties):
        prop = properties[name]
        item: dict[str, Any] = {'key': name, 'title': prop.get('title', name), 'type': prop.get('type')}
        for key in ('default', 'minimum', 'maximum', 'enum'):
            if key in prop:
                item[key] = prop[key]
        summary.append(item)
    return summary


def build_install_preview(manifest: dict, trust_level: str = 'local_manual') -> dict:
    """生成 V1.4 原生确认卡可展示的结构化预览与中文摘要。"""

    if trust_level not in VALID_TRUST_LEVELS:
        raise ParamsInvalidError(f'未知信任级别：{trust_level}')
    checksum = manifest.get('checksum_sha256') or compute_manifest_checksum(manifest)
    author = manifest.get('author') or {}
    lines = [
        f"策略包「{manifest['display_name']}」（{manifest['package_id']} v{manifest['version']}）",
        f"提供者：{author.get('name', '未知')}",
        f"执行层级：{TIER_LABELS.get(manifest['tier'], manifest['tier'])}",
        f"信任级别：{TRUST_LABELS.get(trust_level, trust_level)}",
        f"许可证：{manifest['license']}",
    ]
    risk_tags = manifest.get('risk_tags') or []
    if risk_tags:
        lines.append('风险标签：' + '、'.join(risk_tags))
    lines.append(f"可调参数：{len(_params_summary(manifest))} 个")
    lines.append(f'内容指纹（SHA-256）：{checksum}')
    lines.append(f"免责声明：{manifest['disclaimer']}")
    return {
        'package_id': manifest['package_id'],
        'version': manifest['version'],
        'display_name': manifest['display_name'],
        'author': dict(author),
        'license': manifest['license'],
        'tier': manifest['tier'],
        'trust_level': trust_level,
        'checksum_sha256': checksum,
        'risk_tags': list(risk_tags),
        'data_requirements': json.loads(json.dumps(manifest.get('data_requirements') or {})),
        'params_summary': _params_summary(manifest),
        'disclaimer': manifest['disclaimer'],
        'summary': manifest['summary'],
        'summary_text': '\n'.join(lines),
    }