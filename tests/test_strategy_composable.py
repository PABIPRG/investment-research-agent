"""可组合策略的严格边界、逐 bar 成交、回测和进化闭环。"""
from __future__ import annotations

from datetime import date, datetime, timedelta, timezone
import json
import math
from pathlib import Path
import re
import tempfile
from types import SimpleNamespace
import unittest

from huohuo.contracts import Invalid
from huohuo.execution import Repository
from huohuo.mandates import Mandates
from huohuo.strategies.composable import (
    _calculate, attach_daily_context, backtest as composed_backtest, normalize_rule, shadow_result, simulate,
)
from huohuo.strategies.service import Strategies
from huohuo.strategies.validation import definition


def parameter(default, low, high, step):
    return {"default": default, "min": low, "max": high, "step": step}


def example_rule():
    return {
        "version": 1,
        "timeframe": "1d",
        "parameters": {
            "volume_growth": parameter(1.0, 0, 10, 0.1),
            "price_growth": parameter(0.03, 0, 0.2, 0.01),
            "target_return": parameter(0.10, 0, 1, 0.01),
            "exit_floor": parameter(0.05, 0, 1, 0.01),
            "max_bars": parameter(30, 1, 250, 1),
        },
        "signal": {
            "op": "all",
            "args": [
                {"op": "gt", "left": {"op": "change", "field": "volume", "lookback": 1},
                 "right": {"op": "param", "name": "volume_growth"}},
                {"op": "gte", "left": {"op": "change", "field": "close", "lookback": 1},
                 "right": {"op": "param", "name": "price_growth"}},
            ],
        },
        "exits": [
            {"id": "target", "when": {"op": "gt", "left": {"op": "position", "field": "return"},
                                       "right": {"op": "param", "name": "target_return"}}, "fill": "next_open"},
            {"id": "floor", "when": {"op": "lt", "left": {"op": "position", "field": "return"},
                                      "right": {"op": "param", "name": "exit_floor"}}, "fill": "next_open"},
            {"id": "time", "when": {"op": "gte", "left": {"op": "position", "field": "bars"},
                                     "right": {"op": "param", "name": "max_bars"}}, "fill": "close"},
        ],
        "execution": {
            "entry_fill": "next_open", "allow_fractional": True,
            "commission_bps": 0, "sell_tax_bps": 0, "slippage_bps": 0,
        },
    }


def strategy_payload():
    return {
        "name": "放量上涨组合策略",
        "kind": "composable",
        "params": {},
        "rule": example_rule(),
        "securities": [{"code": "600519", "name": "贵州茅台"}],
        "direction": "利好",
        "rationale": "验证严格按收益率低于5%退出的组合规则",
    }


def bar(day, opening, closing, volume=100):
    return {
        "timestamp": day, "open": opening, "high": max(opening, closing) + 0.1,
        "low": min(opening, closing) - 0.1, "close": closing, "volume": volume,
    }


def example_bars():
    # 第 2 根触发信号；第 3 根开盘入场，当日收盘收益率不足 5%，
    # 因而必须在第 4 根开盘退出。这正是字面阈值，不是 -5%。
    return [
        bar("2025-01-01", 9.9, 10.0),
        bar("2025-01-02", 10.0, 10.3, 201),
        bar("2025-01-03", 10.4, 10.8),
        bar("2025-01-04", 10.2, 10.9),
    ]


def chat_examples():
    skill = Path(__file__).resolve().parents[1] / "product/skills/chat/strategies/SKILL.md"
    return [json.loads(raw) for raw in re.findall(r"```json\n(.*?)\n```", skill.read_text("utf-8"), re.S)]


class ComposableValidationTests(unittest.TestCase):
    def test_chat_example_is_a_complete_request_and_needs_no_extra_files(self):
        examples = chat_examples()
        self.assertTrue(examples, "聊天方法正文须携带完整的组合规则请求")
        for request in examples:
            self.assertEqual(set(request), {"action", "payload"})
            self.assertEqual(request["action"], "create")
            result = definition(request["payload"])
            self.assertEqual(result["kind"], "composable")
            self.assertEqual(result["symbols"], ["600519"])
            self.assertIn("下一根开盘", result["rule_description"])

    def test_invalid_rule_reports_the_exact_field_and_never_echoes_values(self):
        for key in example_rule():
            payload = strategy_payload()
            del payload["rule"][key]
            with self.subTest(key=key), self.assertRaisesRegex(Invalid, rf"rule\.{key}\b"):
                definition(payload)
        for path, mutate in (
            ("signal.args[1].left.lookback", lambda r: r["signal"]["args"][1]["left"].pop("lookback")),
            ("signal.args[0].right.name", lambda r: r["signal"]["args"][0]["right"].update(name=[])),
            ("parameters.max_bars.step", lambda r: r["parameters"]["max_bars"].pop("step")),
            ("exits[0].when.left.field", lambda r: r["exits"][0]["when"]["left"].update(field="invalid")),
            ("exits[1].when", lambda r: r["exits"][1].pop("when")),
            ("exits[2].fill", lambda r: r["exits"][2].update(fill="same_open")),
            ("execution.entry_fill", lambda r: r["execution"].pop("entry_fill")),
            ("execution.commission_bps", lambda r: r["execution"].update(commission_bps=1001)),
            ("version", lambda r: r.update(version=True)),
        ):
            rule = example_rule()
            mutate(rule)
            with self.subTest(path=path), self.assertRaisesRegex(Invalid, re.escape("rule." + path)):
                normalize_rule(rule, {})
        rule = example_rule()
        rule["entry"] = rule.pop("signal")
        rule["bad\n" + "sensitive" * 500] = "private-value"
        with self.assertRaises(Invalid) as result:
            normalize_rule(rule, {})
        message = str(result.exception)
        self.assertIn("rule.signal", message)
        self.assertIn("rule.entry", message)
        self.assertNotIn("private-value", message)
        self.assertNotIn("sensitive", message)
        self.assertLess(len(message), 300)

    def test_definition_builds_auditable_description_and_rejects_unsafe_shapes(self):
        strategy = definition(strategy_payload())
        self.assertEqual(strategy["kind"], "composable")
        self.assertEqual(strategy["params"]["exit_floor"], 0.05)
        self.assertIn("持仓收益率 <", strategy["rule_description"])
        self.assertIn("下一根开盘成交", strategy["rule_description"])
        self.assertIn("佣金 0 基点（买卖各收）", strategy["rule_description"])
        self.assertIn("卖出税 0 基点（仅卖出）", strategy["rule_description"])
        self.assertIn("滑点 0 基点（买卖各计）", strategy["rule_description"])
        for mutate in (
            lambda value: value["signal"]["args"][0].update(op="exec"),
            lambda value: value["signal"]["args"][0]["left"].update(field="future_close"),
            lambda value: value["exits"][0].update(fill="same_open"),
            lambda value: value["exits"][0].update(id="../bad"),
            lambda value: value["signal"]["args"][0]["right"].update(name="undeclared"),
        ):
            payload = strategy_payload()
            mutate(payload["rule"])
            with self.assertRaises(Invalid):
                definition(payload)

    def test_signal_cannot_reference_position_return(self):
        payload = strategy_payload()
        payload["rule"]["signal"]["args"][0] = {
            "op": "gt",
            "left": {"op": "position", "field": "return"},
            "right": {"op": "constant", "value": 0.05},
        }
        with self.assertRaises(Invalid):
            definition(payload)

    def test_missing_and_out_of_range_parameters_are_rejected(self):
        payload = strategy_payload()
        payload["params"] = {"forged": 1}
        with self.assertRaises(Invalid):
            definition(payload)
        payload = strategy_payload()
        payload["params"] = {"exit_floor": 2}
        with self.assertRaises(Invalid):
            definition(payload)

    def test_threshold_units_are_ratios_not_percent_points(self):
        payload = strategy_payload()
        payload["params"] = {"volume_growth": 100, "price_growth": 3}
        with self.assertRaises(Invalid):
            definition(payload)

    def test_daily_overlay_is_declared_and_rejects_unknown_higher_timeframe(self):
        payload = strategy_payload()
        payload["rule"]["signal"]["args"][0]["left"] = {
            "op": "change", "field": "volume", "lookback": 1, "timeframe": "1d",
        }
        strategy = definition(payload)
        self.assertIn("成交量按已完成日线较 1 日前变化率", strategy["rule_description"])
        payload["rule"]["signal"]["args"][0]["left"]["timeframe"] = "1w"
        with self.assertRaises(Invalid):
            definition(payload)

    def test_fixed_rule_can_have_zero_tunable_parameters(self):
        payload = strategy_payload()
        payload["rule"]["parameters"] = {}
        fast = {"op": "rolling", "fn": "mean", "field": "close", "window": 9}
        slow = {"op": "rolling", "fn": "mean", "field": "close", "window": 21}
        payload["rule"]["signal"] = {"op": "cross_above", "left": fast, "right": slow}
        payload["rule"]["exits"] = [
            {"id": "slow_cross", "when": {"op": "cross_below", "left": fast, "right": slow}, "fill": "next_open"}
        ]
        payload["params"] = {}
        strategy = definition(payload)
        self.assertEqual(strategy["params"], {})
        self.assertIn("9 根close的均值", strategy["rule_description"])


class ComposableExecutionTests(unittest.TestCase):
    def setUp(self):
        self.rule, self.params = normalize_rule(example_rule(), {})

    def test_daily_volume_overlay_on_30m_never_peeks_at_incomplete_current_day(self):
        rows = [
            bar("2025-01-02T10:00:00+08:00", 10, 10, 50),
            bar("2025-01-02T15:00:00+08:00", 10, 10, 50),
            bar("2025-01-03T10:00:00+08:00", 10, 10, 70),
            bar("2025-01-03T15:00:00+08:00", 10, 10, 110),
            bar("2025-01-06T15:00:00+08:00", 10, 10, 250),
        ]
        rule = {"signal": {"left": {
            "op": "change", "field": "volume", "lookback": 1, "timeframe": "1d",
        }}}
        enriched = attach_daily_context(rows, "30m", rule)
        node = rule["signal"]["left"]
        self.assertIsNone(_calculate(node, enriched, 0, {}))
        self.assertIsNone(_calculate(node, enriched, 1, {}))
        self.assertIsNone(_calculate(node, enriched, 2, {}))
        self.assertAlmostEqual(_calculate(node, enriched, 3, {}), 0.8)
        self.assertAlmostEqual(_calculate(node, enriched, 4, {}), 250 / 180 - 1)
        self.assertNotIn("__hf_1d_volume", rows[0])

    def test_buy_next_open_and_exit_literally_below_five_percent(self):
        rows, signals = example_bars(), [False, True, False, False]
        trades, _, state = simulate(rows, signals, self.rule, self.params, 0, 3, 100000)
        self.assertEqual(len(trades), 1)
        trade = trades[0]
        self.assertEqual(trade["entry_timestamp"], "2025-01-03")
        self.assertEqual(trade["entry_price"], 10.4)
        self.assertEqual(trade["exit_timestamp"], "2025-01-04")
        self.assertEqual(trade["exit_price"], 10.2)
        self.assertEqual(trade["exit_reason"], "floor")
        self.assertIsNone(state["position"])

    def test_exactly_five_percent_does_not_trigger_strict_floor(self):
        rows = [bar("2025-01-01", 10, 10), bar("2025-01-02", 10, 10.3, 201),
                bar("2025-01-03", 10, 10.5)]
        trades, _, state = simulate(rows, [False, True, False], self.rule, self.params, 0, 2, 100000,
                                    force_close=False)
        self.assertEqual(trades, [])
        self.assertIsNotNone(state["position"])
        self.assertEqual(state["position"]["entry_price"], 10)

    def test_target_is_strict_and_executes_next_open(self):
        rows = [bar("2025-01-01", 10, 10), bar("2025-01-02", 10, 10.3, 201),
                bar("2025-01-03", 10, 11.11), bar("2025-01-04", 11.2, 11.3)]
        trades, _, _ = simulate(rows, [False, True, False, False], self.rule, self.params, 0, 3, 100000)
        self.assertEqual(trades[0]["entry_timestamp"], "2025-01-03")
        self.assertEqual(trades[0]["exit_timestamp"], "2025-01-04")
        self.assertEqual(trades[0]["exit_price"], 11.2)
        self.assertEqual(trades[0]["exit_reason"], "target")

    def test_time_exit_uses_declared_same_close_fill(self):
        rule, params = normalize_rule(example_rule(), {"max_bars": 3})
        rows = [bar("2025-01-01", 10, 10), bar("2025-01-02", 10, 10.3, 201),
                bar("2025-01-03", 10, 10.8), bar("2025-01-04", 10.8, 10.9),
                bar("2025-01-05", 10.9, 11.0)]
        # 原始规则同时含 floor<5%，所以只保留 time 退出以隔离持有期语义。
        rule["exits"] = [next(item for item in rule["exits"] if item["id"] == "time")]
        trades, _, _ = simulate(rows, [False, True, False, False, False], rule, params, 0, 4, 100000)
        self.assertEqual(trades[0]["exit_reason"], "time")
        self.assertEqual(trades[0]["exit_timestamp"], "2025-01-05")
        self.assertEqual(trades[0]["exit_price"], 11.0)
        self.assertEqual(trades[0]["bars_held"], 3)

    def test_no_entry_on_last_bar_and_forced_end_never_uses_future(self):
        rows, signals = example_bars(), [False, False, False, True]
        trades, _, state = simulate(rows, signals, self.rule, self.params, 0, 3, 100000)
        self.assertEqual(trades, [])
        self.assertIsNone(state["position"])

    def test_thirty_minute_strategy_requests_intraday_source_not_daily(self):
        payload = strategy_payload()
        payload["rule"]["timeframe"] = "30m"
        strategy = definition(payload)
        calls = []
        stamps = [
            "2025-01-02 09:30:00", "2025-01-02 10:00:00", "2025-01-02 10:30:00",
            "2025-01-02 11:00:00", "2025-01-02 11:30:00", "2025-01-02 13:30:00",
            "2025-01-02 14:00:00", "2025-01-02 14:30:00", "2025-01-02 15:00:00",
        ]
        closes = [10.0, 10.3, 11.6, 11.65, 11.65, 11.65, 11.65, 11.65, 11.65]
        rows = [bar(stamp, 10.0 if i == 0 else (10.4 if i == 2 else close), close, 201 if i == 1 else 100)
                for i, (stamp, close) in enumerate(zip(stamps, closes))]

        class Provider:
            def __call__(self, *_args):
                raise AssertionError("30 分钟策略不能回退读取日线")

            def intraday(self, code, start, end, timeframe):
                calls.append((code, start, end, timeframe))
                return {"records": rows, "source": "synthetic:30m", "adjustment": "none"}

        report, evidence = composed_backtest(
            strategy, {"start_date": "2025-01-02", "end_date": "2025-01-02"}, Provider(), lambda: 1.0
        )
        self.assertEqual(calls, [("600519", "2025-01-02", "2025-01-02", "30m")])
        self.assertEqual(evidence[0]["timeframe"], "30m")
        self.assertEqual(evidence[0]["adjustment"], "none")
        self.assertEqual(report["extended_backtest"]["timeframe"], "30m")


def market_rows(until):
    start, end = date(2025, 1, 1), date.fromisoformat(until)
    total = (end - start).days + 1
    result = []
    for index in range(total):
        day = (start + timedelta(days=index)).isoformat()
        phase = index % 6
        # 相位 1 是放量上涨信号，相位 2 下一根开盘成交并达到止盈，相位 3 卖开。
        anchor = 10.0 + (index // 6) * 1.0
        if phase == 0:
            opening = closing = anchor
            volume = 100
        elif phase == 1:
            opening, closing, volume = anchor * 1.01, anchor * 1.03, 201
        elif phase == 2:
            opening = anchor * 1.0506
            closing = opening * 1.115
            volume = 100
        elif phase == 3:
            opening = closing = anchor * 1.0506 * 1.115 * 1.005
            volume = 100
        else:
            opening = closing = anchor * 1.0506 * 1.115 * 1.005
            volume = 100
        result.append({"date": day, "open": opening, "high": max(opening, closing) + 0.1,
                       "low": min(opening, closing) - 0.1, "close": closing, "volume": volume})
    return result


class ComposableDomainTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.time = datetime(2025, 10, 1, tzinfo=timezone.utc).timestamp()
        self.repo = Repository(Path(self.tmp.name) / "composable.sqlite", clock=lambda: self.time)
        self.core = Mandates(self.repo, "composable-tests")
        self.calls = []

        def history(code, start, end):
            self.calls.append((code, start, end))
            from zoneinfo import ZoneInfo
            local = datetime.fromtimestamp(self.time, ZoneInfo("Asia/Shanghai")).date()
            rows = market_rows(local.isoformat())
            return {"records": [item for item in rows if start <= item["date"] <= end],
                    "source": "synthetic:composable-tests", "adjustment": "qfq"}

        self.service = Strategies(self.core.store, history=history, clock=lambda: self.time)
        self.sequence = 0

    def tearDown(self):
        self.core.store.close()
        self.tmp.cleanup()

    def command(self, action, payload):
        self.sequence += 1
        preview = self.service.prepare(
            "alice", "chat", {"request_key": f"k{self.sequence}", "action": action, "payload": payload}
        )
        return self.service.commit("alice", "chat", {
            "preview_id": preview["preview_id"], "request_key": preview["request_key"],
        })

    def test_chat_example_confirms_and_backtests_exactly_forty_calendar_days_apart(self):
        example = chat_examples()[0]
        preview = self.service.prepare("alice", "chat", {"request_key": "chat", **example}, chat=True)
        for word in ("贵州茅台", "下一根开盘", "标准差", "佣金 5 基点"):
            self.assertIn(word, preview["summary"])
        saved = self.service.commit("alice", "chat", {
            "preview_id": preview["preview_id"], "request_key": "chat",
        })["strategy"]
        self.assertFalse(any(saved["execution_policy"].values()))
        args = {"strategy_id": saved["id"], "revision": saved["revision"], "start_date": "2025-08-01"}
        with self.assertRaisesRegex(Invalid, "payload.end_date"):
            self.command("backtest", args)
        with self.assertRaisesRegex(Invalid, "40"):
            self.command("backtest", {**args, "end_date": "2025-09-09"})
        self.assertEqual(self.calls, [])
        result = self.command("backtest", {**args, "end_date": "2025-09-10"})
        self.assertEqual(result["run"]["status"], "completed", result["run"].get("error"))
        self.assertEqual(result["strategy"]["verification_status"], "insufficient")
        self.assertEqual(self.calls, [("600519", "2025-08-01", "2025-09-10")])
        self.assertEqual(result["backtest"]["rolling_oos"]["status"], "insufficient")

    def test_nested_edits_are_valid_and_do_not_change_exits(self):
        from huohuo.strategies.composable_evolution import structure_trials, fingerprint
        item = self.command('create', strategy_payload())['strategy']
        signal = item['rule']['signal']
        item['rule']['signal'] = {'op':'any','args':[signal, {'op':'not','arg':signal['args'][0]}]}
        edits = list(structure_trials(item, {}, set()))
        self.assertTrue(any('组内' in note for _,note in edits))
        for action in ('增加','删除','替换','切换'):
            self.assertTrue(any(action in note for _,note in edits))
        keys = {fingerprint({**item,'rule':rule}) for rule,_ in edits}
        self.assertNotIn(fingerprint(item), keys)
        self.assertEqual(len(keys), len(edits))
        for rule,_ in edits:
            self.assertEqual(rule['exits'], item['rule']['exits'])
            self.assertEqual(rule['execution'], item['rule']['execution'])

    def test_single_factor_dedup_and_comparison(self):
        from huohuo.strategies.composable_evolution import trials, compare
        item = self.command('create', strategy_payload())['strategy']
        from huohuo.strategies.composable_evolution import family_slots, fingerprint
        fixed = {**item, 'rule':{**item['rule'], 'signal':{'op':'constant','value':1},
                                 'exits':[], 'parameters':{}}, 'params':{}}
        self.assertEqual(list(trials(fixed, {}, set())), [])
        self.assertEqual(list(trials({**fixed,'params':item['params'],
                                     'rule':{**fixed['rule'],'parameters':item['rule']['parameters']}}, {}, set())), [])
        reordered = {**item,'rule':{**item['rule'],'signal':{'op':'all','args':list(reversed(item['rule']['signal']['args']))}}}
        self.assertEqual(fingerprint(reordered), fingerprint(item))
        family = {item['id']:item, **{str(i):{'mutated_from':item['id']} for i in range(10)}}
        self.assertEqual(family_slots(item, family, [{'type':'mutate','parent':'0'}]), 0)
        variants = list(trials(item, {}, set()))
        self.assertGreater(len(variants), 2)
        self.assertEqual(len(variants), len({tuple(sorted(p.items())) for p,_ in variants}))
        for params,_ in variants:
            self.assertEqual(sum(params[k] != item['params'][k] for k in params), 1)
        existing = {str(i):{**item,'params':p} for i,(p,_) in enumerate(variants)}
        self.assertEqual(list(trials(item, existing, set())), [])
        series = {'a':{'0':1,'1':2,'2':2.1,'3':2.2}, 'b':{'1':1,'2':1.1,'3':1.2}}
        self.assertTrue(compare(series,'a','b',3)['better'])
        self.assertIsNone(compare(series,'a','b',4)['better'])
        series['b']['2'] = 0.9
        self.assertFalse(compare(series,'a','b',3)['better'])

    def test_establish_backtest_shadow_and_generate_child_candidate(self):
        created = self.command("create", {**strategy_payload(), "auto_apply_evolution": False})
        strategy = created["strategy"]
        self.assertEqual(strategy["status"], "candidate")
        backtest = self.command("backtest", {
            "strategy_id": strategy["id"], "revision": strategy["revision"],
            "start_date": "2025-01-01", "end_date": "2025-09-20",
        })
        self.assertEqual(backtest["run"]["status"], "completed", backtest["run"].get("error"))
        strategy = backtest["strategy"]
        self.assertEqual(strategy["verification_status"], "passed")
        self.assertEqual(backtest["backtest"]["extended_backtest"]["engine_version"], "composable-v1")
        self.assertGreaterEqual(backtest["backtest"]["out_of_sample"]["n_evaluated"], 4)
        self.assertTrue(backtest["run"]["evidence"])
        rolling = backtest['backtest']['rolling_oos']
        self.assertEqual(rolling['status'], 'passed')
        self.assertEqual(len(rolling['windows']), 3)
        for a,b in zip(rolling['windows'], rolling['windows'][1:]):
            self.assertLess(a['end'], b['start'])
        analysis = backtest['backtest']['condition_analysis']
        self.assertEqual(len(analysis['checks']), 2)
        self.assertEqual(len(self.calls), 1)
        self.assertEqual(strategy['rule']['signal'], example_rule()['signal'])
        for _ in range(14):
            result = self.command("shadow", {"strategy_id": strategy["id"], "revision": strategy["revision"]})
            self.assertEqual(result["run"]["status"], "completed", result["run"].get("error"))
            self.time += 86400
        view = self.service.read("alice", strategy["id"])
        strategy = view["strategies"][0]
        self.assertGreaterEqual(view["attribution"]["days_of_data"], 5)
        generated = self.command("evolve", {"strategy_id": strategy["id"], "revision": strategy["revision"]})
        self.assertEqual(generated["run"]["status"], "completed", generated["run"].get("error"))
        actions = generated["evolution"]["actions"]
        mutations = [item for item in actions if item["type"] == "mutate"]
        self.assertTrue(mutations)
        preview = self.service.prepare("alice", "chat", {
            "request_key": "apply-composable", "action": "apply",
            "payload": {"strategy_id": strategy["id"], "revision": strategy["revision"],
                        "preview_token": generated["evolution"]["preview_token"]},
        })
        applied = self.service.commit("alice", "chat", {
            "preview_id": preview["preview_id"], "request_key": preview["request_key"],
        })
        self.assertEqual(applied["run"]["status"], "completed", applied["run"].get("error"))
        children = [item for item in self.service.read("alice")["strategies"] if item.get("mutated_from") == strategy["id"]]
        edited = next(c for c in children if c["rule"] != strategy["rule"])
        self.assertEqual(edited["rule"]["exits"], strategy["rule"]["exits"])
        self.assertEqual(edited["params"], strategy["params"])
        self.assertEqual(edited["status"], "candidate")
        self.assertIn(edited["rule_description"], preview["summary"])
        child = next(c for c in children if c["rule"] == strategy["rule"])
        self.assertEqual(child["status"], "candidate")
        self.assertEqual(child["rule"], strategy["rule"])
        self.assertNotEqual(child["params"], strategy["params"])
        self.assertTrue(child["rule_description"])
        child_backtest = self.command("backtest", {
            "strategy_id": child["id"], "revision": child["revision"],
            "start_date": "2025-01-01", "end_date": "2025-09-20",
        })
        self.assertEqual(child_backtest["run"]["status"], "completed", child_backtest["run"].get("error"))

    def test_read_returns_requested_sector_snapshot_without_replacing_its_provenance(self):
        original = self.service.history
        called = []

        def constituents(code, day):
            called.append((code, day))
            return {
                "index_code": code, "as_of": day, "members": [{"code": "300274", "name": "阳光电源"}],
                "warnings": ["官方工作簿重建数量与样本数不同"], "source": "cni:historical-sample-adjustment",
            }

        universes = []

        def universe(name, day=None):
            universes.append((name, day))
            return {"query": name, "canonical_name": "国证航天", "members": [], "snapshot_kind": "current_snapshot"}

        self.service.history = SimpleNamespace(
            constituents=constituents, universe=universe, data_sources=lambda: {"sector_history": []}
        )
        try:
            view = self.service.read("alice", sector={"index_code": "970035", "as_of": "2024-05-20"})
            self.assertEqual(called, [("970035", "2024-05-20")])
            self.assertEqual(view["sector_constituents"]["source"], "cni:historical-sample-adjustment")
            self.assertEqual(view["sector_constituents"]["warnings"], ["官方工作簿重建数量与样本数不同"])
            generic = self.service.read("alice", universe={"name": "航天板块"})
            self.assertEqual(generic["universe"]["canonical_name"], "国证航天")
            self.assertEqual(universes, [("航天板块", None)])
            generic_dated = self.service.read("alice", universe={"name": "CPO板块", "as_of": "2024-05-20"})
            self.assertEqual(generic_dated["universe"]["query"], "CPO板块")
            self.assertEqual(universes[-1], ("CPO板块", "2024-05-20"))
            with self.assertRaises(Invalid):
                self.service.read("alice", sector={"index_code": "931151", "as_of": "2024-05-20"})
        finally:
            self.service.history = original

    def test_create_resolves_theme_by_name_and_blocks_historical_backtest_of_current_snapshot(self):
        original = self.service.history
        snapshot = {
            "query": "CPO板块", "canonical_name": "共封装光学(CPO)", "concept_code": "309049",
            "as_of": "2025-10-01", "snapshot_kind": "current_snapshot", "historical_backtest": False,
            "future_shadow": True, "source": "ths:concept-current-page",
            "source_url": "https://q.10jqka.com.cn/gn/detail/code/309049/", "fetched_at": "2025-10-01T00:00:00+00:00",
            "notice": "当前概念完整快照，不是历史时点成分。",
            "members": [{"code": "300308", "name": "中际旭创"}, {"code": "300502", "name": "新易盛"}],
            "member_count": 2,
        }
        self.service.history = SimpleNamespace(
            universe=lambda name, day=None: snapshot, data_sources=lambda: {"sector_history": []}
        )
        try:
            payload = strategy_payload()
            payload.pop("securities")
            payload["universe"] = {"name": "CPO板块"}
            created = self.command("create", payload)
            strategy = created["strategy"]
            self.assertEqual(strategy["universe"]["universe_id"], "ths:309049")
            self.assertEqual([item["code"] for item in strategy["securities"]], ["300308", "300502"])
            self.assertFalse(strategy["universe"]["historical_backtest"])
            shadow_preview = self.service.prepare("alice", "chat", {
                "request_key": "forward-shadow", "action": "shadow",
                "payload": {"strategy_id": strategy["id"], "revision": strategy["revision"]},
            })
            self.assertIn("影子", shadow_preview["summary"])
            class Provider:
                def __call__(self, *_args):
                    return {"records": [
                        {"date": "2025-09-30", "open": 10.0, "high": 10.2, "low": 9.9, "close": 10.1, "volume": 100},
                        {"date": "2025-10-01", "open": 10.1, "high": 10.3, "low": 10.0, "close": 10.2, "volume": 100},
                    ], "source": "synthetic:snapshot-gate", "adjustment": "qfq"}
            with self.assertRaisesRegex(ValueError, "不晚于快照日"):
                shadow_result(strategy, {}, Provider(), date(2025, 10, 2), lambda: self.time)
            denied = self.command("backtest", {
                "strategy_id": strategy["id"], "revision": strategy["revision"],
                "start_date": "2025-01-01", "end_date": "2025-09-20",
            })
            self.assertEqual(denied["run"]["status"], "failed")
            self.assertIn("没有历史时点成分", denied["run"]["error"])
        finally:
            self.service.history = original


if __name__ == "__main__":
    unittest.main()
