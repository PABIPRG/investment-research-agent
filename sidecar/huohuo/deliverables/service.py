"""侧车拥有成果状态。整目录原子发布，manifest 绑定调用/主体/会话。"""
import hashlib
import json
import os
import re
import shutil
import tempfile
from contextlib import nullcontext

from datetime import datetime, timezone
from pathlib import Path

from ..contracts import Invalid, canonical, text
from .analysis import Analysis, calculations
from .formats import MEDIA, cell, evidence_column, json_bytes, render_file
from .fields import MAX_FILE, exact, field_path, report_field
from .index_report import index_tables
from .report_permissions import check_blocks, projection

ID = re.compile(r'^[0-9a-f]{64}$')


def digest(value):
    return hashlib.sha256(value).hexdigest()


def _artifact_id(principal, session, call_id):
    for name, value in [('用户', principal), ('会话', session), ('调用', call_id)]:
        text(value, name, 200)
    try:
        return digest(canonical([principal, session, call_id]).encode())
    except UnicodeEncodeError:
        raise Invalid('用户、会话或调用编号含无效文本') from None


def source_note(eid, result, upstreams):
    # Never copy arbitrary fields, even a short supplier "source" label.
    note = {"status":result["status"], "content_upstreams":upstreams}
    if (result.get("evidence_id") == eid and result.get("attempt_status") == "succeeded"
            and all(isinstance(result.get(k),str) and re.fullmatch(r"[a-f0-9-]{36}",result[k])
                    for k in ("execution_id","attempt_id"))):
        note.update({k:result[k] for k in ("execution_id","attempt_id","attempt_status")})
    return note


class Deliverables:
    def __init__(self, workspace, evidence, *, ledger=None):
        self.ledger = ledger
        self.root = Path(workspace).absolute() / '.huohuo-deliverables'
        self.evidence = evidence

    def _root(self):
        if self.root.is_symlink():
            raise Invalid('成果目录不可为符号链接')
        self.root.mkdir(mode=0o700, parents=True, exist_ok=True)

    def _read(self, directory, filename, limit=MAX_FILE):
        path = directory / filename
        try:
            if directory.is_symlink() or not directory.is_dir() or path.is_symlink():
                raise Invalid('成果路径无效')
            with os.fdopen(os.open(path, os.O_RDONLY | getattr(os, 'O_NOFOLLOW', 0)), 'rb') as file:
                raw = file.read(limit + 1)
            if len(raw) > limit:
                raise Invalid('成果文件超过大小限制')
            return raw
        except (OSError, ValueError):
            raise Invalid('成果文件不存在或不可读取') from None

    def _manifest(self, principal, artifact_id, session=None):
        if not isinstance(artifact_id, str) or not ID.fullmatch(artifact_id):
            raise Invalid('成果编号无效')
        self._root()
        directory = self.root / artifact_id
        try:
            manifest = json.loads(self._read(directory, 'manifest.json', 100_000))
        except (ValueError, KeyError):
            raise Invalid('成果不存在或记录损坏') from None
        if manifest['principal'] != principal or (session is not None and manifest['session'] != session):
            raise Invalid('成果不属于当前用户或对话')
        return directory, manifest

    def dependency_plan(self, principal, artifact_id, expected_digest):
        """Read only the original, attested plan. A history query cannot create a folder or download data."""
        from ..execution import digest as result_digest
        from ..data_plane.report_inputs import DELIVERY_VERSION
        if not ID.fullmatch(artifact_id) or self.root.is_symlink():
            raise Invalid("成果索引无效")
        try:
            manifest = json.loads(self._read(self.root / artifact_id, "manifest.json", 100_000))
            if (result_digest(manifest) != expected_digest or manifest["principal"] != principal
                    or manifest["public"]["id"] != artifact_id
                    or manifest["delivery"]["version"] != DELIVERY_VERSION):
                raise Invalid("交付依据已变化")
            title = manifest["public"]["title"]
            if self._legacy_analysis(manifest["delivery"]):
                try:
                    Analysis({}).narrative(title)
                except Invalid:
                    title = "旧版分析报告"
            return manifest["session"], manifest["delivery"], title
        except (TypeError, KeyError, ValueError):
            raise Invalid("无法核实成果的历史依据") from None

    def inspect(self, principal, session, artifact_id):
        _, manifest = self._manifest(principal, artifact_id, session)
        self.download(principal, artifact_id, session=session)
        self.download(principal, artifact_id, 'metadata', session=session)
        return manifest['public']

    def by_call(self, principal, session, call_id):
        return self.inspect(principal, session, _artifact_id(principal, session, call_id))

    def _inputs(self, principal, session, delivery):
        keys = [*delivery["ids"],*delivery.get("filters",[])]
        try:
            return {key:self.evidence(principal,session,key) for key in keys}
        except (KeyError,TypeError):
            raise Invalid("这份成果所需的来源记录已不完整") from None

    @staticmethod
    def _legacy_analysis(plan):
        return plan["kind"]=="model_analysis" and plan.get("analysis_text_version")!=1

    def _checked_file(self,directory,entry):
        raw = self._read(directory,entry["filename"])
        if digest(raw) != entry["sha256"]:
            raise Invalid("成果文件已改变，不能当作原交付下载")
        return raw

    def download(self, principal, artifact_id, part='file', session=None):
        directory, manifest = self._manifest(principal, artifact_id, session)
        if part not in ('file', 'metadata'):
            raise Invalid('成果文件类型无效')
        if self.ledger:
            self.ledger.download(principal, artifact_id, manifest)
        entry = manifest[part]
        raw = self._checked_file(directory,entry)
        if self.ledger:
            plan = manifest["delivery"]
            refs = self._inputs(principal,manifest["session"],plan)
            if self._legacy_analysis(plan):
                from .legacy_analysis import verify_text
                content = raw if part=="file" else self._checked_file(directory,manifest["file"])
                note = raw if part=="metadata" else self._checked_file(directory,manifest["metadata"])
                verify_text(refs,content,note)
            self.ledger.download(principal, artifact_id, manifest)
            self.ledger.delivery(principal,manifest["session"],plan,refs)
        return entry, raw

    def create(self, principal, session, call_id, spec):
        artifact_id = _artifact_id(principal, session, call_id)
        exact(spec, ('format', 'title', 'content_kind', 'evidence_ids', 'limitations', 'tables', 'blocks'),
              ('format', 'title', 'content_kind', 'evidence_ids', 'limitations'))
        try:
            encoded = canonical(spec).encode()
        except (ValueError, TypeError):
            raise Invalid('成果请求含无效文本或非有限数值') from None
        if len(encoded) > 1_000_000:
            raise Invalid('成果请求过大，请缩小表格')
        fmt = spec['format']
        report = spec['content_kind'] == 'report'
        if not isinstance(fmt, str) or fmt not in MEDIA or spec['content_kind'] not in ('evidence', 'model_analysis', 'report'):
            raise Invalid('成果格式或内容性质无效')
        if report:
            blocks = spec.get('blocks')
            if fmt == 'svg':
                if (not isinstance(blocks, list) or len(blocks) != 1 or not isinstance(blocks[0], dict)
                        or blocks[0].get('type') not in ('diagram', 'line', 'bar')):
                    raise Invalid('独立 SVG 只接受一张图谱、流程图、折线图或柱状图')
            elif fmt != 'html' or not isinstance(blocks, list) or not 1 <= len(blocks) <= 24:
                raise Invalid('通用 HTML 报告需要一至二十四个内容块')
        elif fmt == 'svg':
            raise Invalid('独立 SVG 需要 content_kind=report 和一个绘图块')
        elif 'blocks' in spec:
            raise Invalid('只有通用 HTML 报告和独立 SVG 接受 blocks')
        title = text(spec['title'], '标题', 60)
        if re.search(r'[\\/\x00-\x1f<>:"|?*]', title) or title in ('.', '..'):
            raise Invalid('成果标题不能包含路径或特殊字符')
        if not isinstance(spec['limitations'], str) or len(spec['limitations']) > 4000:
            raise Invalid('必须提供数据限制说明（可为空）')
        ids = spec['evidence_ids']
        if not isinstance(ids, list) or len(ids) > 8 or any(not isinstance(i, str) or not 1 <= len(i) <= 200 for i in ids) or len(set(ids)) != len(ids):
            raise Invalid('证据编号列表无效，最多八条')
        if spec['content_kind'] == 'evidence' and not ids:
            raise Invalid('原始资料导出需要真实证据')
        if fmt == 'html' and not report and (spec['content_kind'] != 'evidence' or len(ids) > 6 or spec.get('tables', []) != []):
            raise Invalid('HTML 走势报告只接受一至六份指数日线证据，请省略 tables，不传模型整理行')
        fingerprint = digest(encoded)
        self._root()
        directory = self.root / artifact_id
        if directory.exists() or directory.is_symlink():
            _, manifest = self._manifest(principal, artifact_id, session)
            if manifest['fingerprint'] != fingerprint:
                raise Invalid('同一调用的成果参数发生冲突')
            return self.inspect(principal, session, artifact_id)
        kind = spec['content_kind']
        if kind == 'model_analysis':
            selected = calculations(spec) if self.ledger else {}
        else:
            selected = projection(spec, managed=bool(self.ledger))
        delivery = {'kind':kind,'ids':ids,'columns':selected}
        if self.ledger:
            delivery = self.ledger.plan(principal,session,kind,ids,selected)
            ids = delivery["ids"]
            self.ledger.delivery(principal,session,delivery)
        sources = self._inputs(principal,session,delivery)
        upstreams, by_id, inputs = [], {}, []
        if self.ledger:
            upstreams, by_id, inputs = self.ledger.delivery(principal,session,delivery,sources,notes=True)
        for eid,result in sources.items():
            if not isinstance(result, dict) or result.get('status') not in ('ok', 'empty', 'partial'):
                raise Invalid('来源没有可导出的成功或部分成功结果')
            if report and eid in spec['evidence_ids'] and result['status'] == 'empty':
                raise Invalid('来源没有数据，不能用作报告证据')
            if (kind == 'evidence' or report and eid in selected) and eid in ids and result.get('receipt_version'):
                data = result.get('data') or {}
                if result.get('detail_retained') is not True or data.get('covered_count') != data.get('retained_count'):
                    raise Invalid('只保留了部分必要事实，无法导出完整明细')
        analysis = None
        if self.ledger and (kind == 'model_analysis' or report and (ids or delivery['contexts'])):
            analysis = Analysis(sources)
        if analysis:
            analysis.narrative(title)
            analysis.narrative(spec["limitations"])
            if report:
                check_blocks(analysis, blocks)
        elif self.ledger and kind == 'evidence':
            # The model may have seen a different, non-exportable table. Only
            # the requested field keys and validated values belong to this file.
            title = "指数走势" if fmt == "html" else "研究数据明细"
            spec = {**spec,"title":title,"limitations":
                    "仅列出本次获准导出的证据字段。数据时点、口径及覆盖范围以原始回执为准。"
                    + ("部分资料覆盖不完整。" if any(s.get("status")=="partial" for s in sources.values()) else "")}
        visible = {eid:sources[eid] for eid in spec['evidence_ids']}
        tables = index_tables(visible) if fmt == 'html' and not report else self._tables(spec, visible, analysis)
        created = datetime.now(timezone.utc).isoformat()
        metadata = {'schema_version': 2, 'title': title, 'format': fmt, 'content_kind': spec['content_kind'],
                    'created_at': created, 'evidence_ids': ids,
                    'content_upstreams': upstreams,
                    'inputs': inputs,
                    'sources': {key:source_note(key,sources[key],by_id.get(key,[])) for key in ids},
                    'limitations': spec['limitations'], 'columns': [{'name': t['name'], 'columns': t['columns']} for t in tables],
                    'null_semantics': 'null/空单元格表示未知或未提供，不是零；CSV 将空字符串与未知均表示为空。',
                    'csv_text_semantics': 'CSV 对前导零和公式起始文本增加单引号；机器无损消费请选择 JSON/XLSX。'}
        if kind == 'model_analysis' and selected:
            metadata["calculations"] = selected
        if report:
            metadata.update(blocks=blocks, tables=tables)
            if self.ledger:
                for block in blocks:
                    if block.get('type') == 'paragraph' and block.get('origin') == 'evidence':
                        key, path = block['evidence_id'], block['field_path']
                        value = report_field(visible, key, path)
                        metadata['sources'][key].setdefault('data', {})[path[-1]] = text(value, '摘录', 16000)
        if not self.ledger and fmt in ('html', 'svg'):
            metadata['sources'] = visible
        raw_metadata = json_bytes(metadata)
        if len(raw_metadata) > MAX_FILE:
            raise Invalid('交付说明超过 10 MiB，请缩小范围')
        raw = render_file(fmt, tables, metadata)
        if len(raw) > MAX_FILE:
            raise Invalid('成果超过 10 MiB，请缩小范围')
        filename = f'{title}-{artifact_id[:8]}.{fmt}'
        file = {'filename': filename, 'sha256': digest(raw), 'bytes': len(raw), 'media_type': MEDIA[fmt]}
        notes = {'filename': '交付说明.json', 'sha256': digest(raw_metadata), 'bytes': len(raw_metadata), 'media_type': MEDIA['json']}
        # The host needs a presentation coordinate, never the location of governed files.
        card = Path('/.huohuo-deliverables') / artifact_id if self.ledger else directory
        public = {'id': artifact_id, **file, 'title': title, 'format': fmt, 'created_at': created,
                  'content_kind': spec['content_kind'], 'evidence_ids': ids, 'limitations': spec['limitations'],
                  'file_path': str(card / filename), 'metadata_path': str(card / notes['filename']),
                  'download_url': f'/api/huohuo/deliverables/download?id={artifact_id}&part=file',
                  'metadata_url': f'/api/huohuo/deliverables/download?id={artifact_id}&part=metadata'}
        manifest = {'principal': principal, 'session': session, 'fingerprint': fingerprint,
                    'file': file, 'metadata': notes, 'public': public, 'delivery':delivery}
        staging = Path(tempfile.mkdtemp(prefix='.staging-', dir=self.root))
        try:
            for name, content in [(filename, raw), (notes['filename'], raw_metadata), ('manifest.json', json_bytes(manifest))]:
                with (staging / name).open('xb') as file_out:
                    os.chmod(staging / name, 0o600)
                    file_out.write(content)
                    file_out.flush()
                    os.fsync(file_out.fileno())
            published = False
            sync_failure = None
            try:
                with self.ledger.store.transaction() if self.ledger else nullcontext():
                    if self.ledger:
                        if self.ledger.plan(principal,session,kind,spec["evidence_ids"],selected)!=delivery:
                            raise Invalid("生成期间研究依据已变化，请核对最新资料后再生成")
                        self.ledger.delivery(principal,session,delivery,self._inputs(principal,session,delivery))
                    try:
                        os.rename(staging, directory)
                        published = True
                    except OSError:
                        if not directory.exists():
                            raise
                        _, prior = self._manifest(principal, artifact_id, session)
                        if prior['fingerprint'] != fingerprint:
                            raise Invalid('同一调用的成果参数发生冲突')
                        return self.inspect(principal, session, artifact_id)
                    if os.name == 'posix':
                        descriptor = os.open(self.root, os.O_RDONLY)
                        try:
                            os.fsync(descriptor)
                        except OSError as exc:
                            # Rename already succeeded. Keep its proof reconcilable by call id.
                            sync_failure = exc
                        finally:
                            os.close(descriptor)
                    if self.ledger:
                        self.ledger.published(principal,artifact_id,manifest)
            except Exception:
                if published:
                    shutil.rmtree(directory)
                raise
            if sync_failure is not None:
                raise sync_failure
        finally:
            if staging.exists():
                shutil.rmtree(staging)
        return public

    def _tables(self, spec, sources, analysis=None):
        raw = spec.get('tables', [])
        report = spec['content_kind'] == 'report'
        if not isinstance(raw, list) or len(raw) > 6 or (not raw and spec['format'] != 'json' and not report):
            raise Invalid('需要一至六个表；原始 JSON 可以不指定表')
        tables, names, cells = [], {'交付说明'}, 0
        for table in raw:
            fields = ('name', 'columns', 'rows', 'evidence_id', 'records_path')
            exact(table, fields + (('origin', 'source_text') if report else ()), ('name', 'columns'))
            origin = table.get('origin') if report else spec['content_kind']
            info = {'origin': origin} if report else {}
            if report and origin not in ('evidence', 'model_analysis', 'user_provided'):
                raise Invalid('报告中的每个表格都须注明来源')
            if origin == 'user_provided':
                info['source_text'] = text(table.get('source_text'), '用户提供的原文', 16000)
                if analysis:
                    analysis.narrative(info['source_text'])
            elif 'source_text' in table:
                raise Invalid('只有按用户资料整理的表格可附用户原文')
            name = text(table['name'], '表名', 31)
            if re.search(r'[\\/\[\]:*?\x00-\x1f]', name) or name.casefold() in names:
                raise Invalid('表名无效或重复')
            names.add(name.casefold())
            if analysis:
                analysis.narrative(name)
            columns = table['columns']
            if not isinstance(columns, list) or not 1 <= len(columns) <= 40:
                raise Invalid('表格须有一至四十列')
            keys = set()
            for column in columns:
                exact(column, ('key', 'label', 'type', 'unit'), ('key', 'label', 'type'))
                key = text(column['key'], '字段', 100)
                text(column['label'], '列名', 100)
                if column['type'] not in ('text', 'number', 'percent', 'date') or key in keys:
                    raise Invalid('字段类型无效或重复')
                keys.add(key)
                if 'unit' in column:
                    text(column['unit'], '单位', 50)
                    if report and column['type'] == 'percent' and column['unit'] != '%':
                        raise Invalid('比例类型只允许 % 单位，其他单位请用 number')
                if analysis:
                    for field in ("key","label","unit"):
                        # 万、亿 are numeric characters in prose. Only the complete
                        # unit of a verified numeric column has this meaning.
                        if (field == "unit" and origin == "evidence" and column["type"] == "number"
                                and column.get(field) in ("万元", "亿元", "万股", "亿股", "万手", "亿手")):
                            continue
                        analysis.narrative(column.get(field,""))
            if origin == 'evidence':
                eid = table.get('evidence_id')
                path = table.get('records_path', [])
                if 'rows' in table or not isinstance(eid, str) or eid not in sources:
                    raise Invalid('原始资料表必须引用证据，不接受模型提供行')
                if report:
                    info.update(evidence_id=eid, records_path=path)
                    rows = report_field(sources, eid, path, columns)
                    if isinstance(rows, dict):
                        rows = [rows]
                else:
                    rows = field_path(sources[eid], path)
                if self.ledger and not report:
                    name = "研究明细" if len(raw)==1 else f"研究明细 {len(tables)+1}"
                    columns = [evidence_column(c) for c in columns]
            else:
                if 'evidence_id' in table or 'records_path' in table:
                    raise Invalid('模型整理表不能冒充原始证据表')
                rows = table.get('rows')
            if not isinstance(rows, list) or len(rows) > 5000 or any(not isinstance(row, dict) for row in rows):
                raise Invalid('来源字段必须是记录数组，每表最多五千行')
            if report and not rows:
                raise Invalid('报告表格没有记录，请说明数据缺口或省略此表')
            if rows and origin == 'evidence' and any(not any(key in row for row in rows) for key in keys):
                raise Invalid('列字段不存在于来源记录，不能用全空列伪装未知')
            cells += len(rows) * len(columns)
            if cells > 50000:
                raise Invalid('总单元格数超过五万')
            selected = []
            for row in rows:
                if origin != 'evidence' and set(row) - keys:
                    raise Invalid('行包含未声明列')
                values = {}
                for column in columns:
                    key = column["key"]
                    value = row.get(key)
                    if analysis and origin != 'evidence':
                        if report and isinstance(value, dict):
                            raise Invalid('报告数值请直接引用获准的证据列')
                        value = analysis.value(value, column)
                    values[key] = cell(value, column, strict_date=report)
                selected.append(values)
            tables.append({'name': name, 'columns': columns, 'rows': selected, **info})
        return tables
