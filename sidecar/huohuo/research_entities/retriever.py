# -*- coding: utf-8 -*-
"""候选实体检索。

只做"找到可能对应的标准实体"，不做最终判定；判定交给 disambiguator。
"""

from __future__ import annotations

from typing import Sequence

from .models import EntityCandidate, EntityMention
from ..index_quotes import BY_ENTITY
from .normalizer import is_six_digit_code, normalize_name, qualified_security_code, infer_exchange


class CandidateRetriever:
    def __init__(self, repository) -> None:
        self.repository = repository

    def retrieve(self, mention: EntityMention) -> list[EntityCandidate]:
        candidates: dict[str, EntityCandidate] = {}
        text = mention.normalized_text or mention.raw_text
        qualified = qualified_security_code(text)
        if qualified:
            text = qualified[0]
        allowed = list(mention.entity_type_candidates) or None

        # 1) 抽取阶段已经命中的索引项。
        for entity_id in mention.candidate_entity_ids:
            entity = self.repository.get(entity_id)
            if entity is None:
                continue
            reasons = ["index_match"]
            confidence = 0.85
            if normalize_name(entity.canonical_name) == normalize_name(text):
                reasons = ["exact_name_match"]
                confidence = 0.95
            elif any(normalize_name(alias) == normalize_name(text) for alias in entity.aliases):
                reasons = ["alias_match"]
                confidence = 0.90
            if allowed and entity.entity_type_code not in allowed:
                continue
            self._merge(candidates, entity.entity_id, entity.entity_type_code,
                        entity.canonical_name, reasons, confidence, entity.source)

        # 2) 六位代码：按标识符精确查询。
        if is_six_digit_code(text) or (len(text) == 5 and text.isascii() and text.isdigit()):
            keys = ("security_code",) if len(text) == 5 else ("security_code", "index_code", "fund_code", "bond_code", "company_code")
            for key in keys:
                for entity in self.repository.find_by_identifier(key, text):
                    if allowed and entity.entity_type_code not in allowed:
                        continue
                    self._merge(
                        candidates,
                        entity.entity_id,
                        entity.entity_type_code,
                        entity.canonical_name,
                        ["identifier_match"],
                        1.0,
                        entity.source,
                    )

        # 3) 名称/别名精确检索。
        for candidate in self.repository.find_by_name(text, type_codes=allowed, limit=30):
            self._merge(
                candidates,
                candidate.entity_id,
                candidate.entity_type_code,
                candidate.canonical_name,
                list(candidate.match_reason) or ["name_match"],
                candidate.confidence,
                candidate.source,
            )

        if qualified:
            def matches_exchange(candidate):
                entity = self.repository.get(candidate.entity_id)
                if entity is None:return False
                exchange=entity.identifiers.get('exchange') or entity.attributes.get('exchange')
                index = BY_ENTITY.get(candidate.entity_id)
                if index and entity.identifiers.get('index_code') == index.code:
                    exchange = index.exchange
                if not exchange and candidate.entity_type_code in {'ENTITY_01_01','ENTITY_02_01'}:
                    exchange=infer_exchange(entity.identifiers.get('security_code',''))
                return {'SSE':'SH','SZSE':'SZ','BSE':'BJ','HKEX':'HK'}.get(exchange,exchange)==qualified[1]
            candidates={eid:c for eid,c in candidates.items() if matches_exchange(c)}
        return sorted(candidates.values(), key=lambda item: (-item.confidence, item.entity_id))

    @staticmethod
    def _merge(
        bucket: dict[str, EntityCandidate],
        entity_id: str,
        type_code: str,
        canonical_name: str,
        reasons: Sequence[str],
        confidence: float,
        source: str | None,
    ) -> None:
        existing = bucket.get(entity_id)
        if existing is None:
            bucket[entity_id] = EntityCandidate(
                entity_id=entity_id,
                entity_type_code=type_code,
                canonical_name=canonical_name,
                match_reason=list(dict.fromkeys(reasons)),
                confidence=confidence,
                source=source,
            )
            return
        for reason in reasons:
            if reason not in existing.match_reason:
                existing.match_reason.append(reason)
        if confidence > existing.confidence:
            existing.confidence = confidence
