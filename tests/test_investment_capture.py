"""委托执行固定投资事实版本及集合成员的回归。"""
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from huohuo.contracts import canonical
from huohuo.execution import Repository
from huohuo.investment.service import EMPTY
from huohuo.mandates import Mandates
from huohuo.research_partner.errors import StorageUnavailable


class InvestmentCaptureTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        core = Mandates(Repository(Path(tmp.name) / 'business.sqlite'), 'test')
        self.store = core.store
        self.addCleanup(self.store.close)
        self.facts = self.store.repositories.investment
        self.capture = core.investment_binding.capture

    def test_unbound_captures_only_the_current_principals_version(self):
        with self.store.transaction():
            self.facts.save_facts('alice', 7, canonical(EMPTY), '2026-01-01T00:00:00Z')
            with patch.object(self.facts, 'facts', side_effect=AssertionError('读取了完整账本')):
                self.assertEqual(self.capture('alice', 'm', 'first'), '7')
                self.assertEqual(self.capture('bob', 'm', 'second'), '0')

        for owner, run, version in [('alice', 'first', 7), ('bob', 'second', 0)]:
            self.assertEqual(dict(self.facts.execution_facts(run)), {
                'principal': owner, 'execution_id': run, 'version': version,
                'collection': None, 'mode': None, 'members': '[]',
            })

    def test_capture_rolls_back_with_the_callers_transaction(self):
        with self.assertRaisesRegex(RuntimeError, 'abort'):
            with self.store.transaction():
                self.facts.save_facts('alice', 5, canonical(EMPTY), '2026-01-01T00:00:00Z')
                self.assertEqual(self.capture('alice', 'm', 'run'), '5')
                raise RuntimeError('abort')
        self.assertIsNone(self.facts.current_version('alice'))
        self.assertIsNone(self.facts.execution_facts('run'))

    def test_version_read_failure_is_not_an_absent_ledger(self):
        with patch.object(self.facts, 'current_version', side_effect=StorageUnavailable):
            with self.assertRaises(StorageUnavailable), self.store.transaction():
                self.capture('alice', 'm', 'run')
        self.assertIsNone(self.facts.execution_facts('run'))

    def test_broken_document_still_fails_when_collection_members_are_required(self):
        with self.store.transaction():
            self.facts.save_facts('alice', 5, '{', '2026-01-01T00:00:00Z')
            self.facts.save_version('alice', 5, '{', '2026-01-01T00:00:00Z')
            self.assertEqual(self.capture('alice', 'unbound', 'run'), '5')
            for mode in ('fixed', 'dynamic'):
                self.facts.bind_collection('alice', mode, 'holdings', mode, 5, '[]')
        for mode in ('fixed', 'dynamic'):
            with self.subTest(mode=mode):
                with self.assertRaises(json.JSONDecodeError), self.store.transaction():
                    self.capture('alice', mode, mode)
                self.assertIsNone(self.facts.execution_facts(mode))
