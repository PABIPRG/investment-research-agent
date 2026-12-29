"""可组合策略：同一套有界表达式同时驱动回测、影子验证和参数进化。

模型只提交这里声明的中间表示。取数、公式求值、成交、收益和验证结论均由程序完成。
第一版在同一根 K 线收盘计算信号，在下一根开盘或当前收盘按明确规则成交；不允许未来数据
回填指标。缺失行情、未知字段和越界参数都不会折叠成零或成功。
"""
from __future__ import annotations

from collections import OrderedDict
from datetime import date, datetime, timezone
from datetime import timedelta
import math
import re

from ..contracts import Invalid
from .validation import exact


KIND = "composable"
TIMEFRAMES = ("1m", "5m", "15m", "30m", "60m", "1d")
FIELDS = ("open", "high", "low", "close", "volume")
PARAMETER_NAME = re.compile(r"[a-z][a-z0-9_]{0,31}\Z")
EXIT_FILLS = ("next_open", "close")
ROLLING_FUNCTIONS = ("mean", "sum", "min", "max", "std")
NUMERIC_BINARY = ("add", "sub", "mul", "div", "max", "min")
NUMERIC_UNARY = ("abs", "neg")
COMPARISONS = ("gt", "gte", "lt", "lte", "eq", "neq")
CROSSES = ("cross_above", "cross_below")
MAX_EXIT_RULES = 8


def _number(value, path):
    try:
        if type(value) in (int, float) and math.isfinite(value):
            return float(value)
    except OverflowError:
        pass
    raise Invalid(f"{path} 必须是有限数值")


def _normalized_parameters(raw):
    if not isinstance(raw, dict) or len(raw) > 16:
        raise Invalid("rule.parameters 必须是对象，可声明 0–16 个可调数值参数")
    result = OrderedDict()
    for name, spec in raw.items():
        if not isinstance(name, str) or not PARAMETER_NAME.fullmatch(name):
            raise Invalid("rule.parameters 参数名须为小写字母开头的 1–32 位小写字母、数字或下划线")
        path = f"rule.parameters.{name}"
        exact(spec, ("default", "min", "max", "step"), path=path)
        default = _number(spec["default"], f"{path}.default")
        low = _number(spec["min"], f"{path}.min")
        high = _number(spec["max"], f"{path}.max")
        step = _number(spec["step"], f"{path}.step")
        if not low <= default <= high:
            raise Invalid(f"{path}.default 必须在 min 与 max 之间")
        if step <= 0:
            raise Invalid(f"{path}.step 必须大于 0")
        result[name] = {"default": default, "min": low, "max": high, "step": step}
    return result


def normalized_values(parameters, raw):
    exact(raw, (), parameters, path="payload.params")
    result = {}
    for name, spec in parameters.items():
        value = _number(raw.get(name, spec["default"]), f"payload.params.{name}")
        if not spec["min"] <= value <= spec["max"]:
            raise Invalid(f"payload.params.{name} 超出 rule.parameters.{name} 允许范围")
        result[name] = value
    return result


class _ExpressionValidator:
    def __init__(self, parameters, *, allow_position):
        self.parameters = parameters
        self.allow_position = allow_position
        self.nodes = 0

    def _operator(self, node, path, depth):
        if depth > 12:
            raise Invalid(f"{path} 策略表达式嵌套过深")
        self.nodes += 1
        if self.nodes > 256:
            raise Invalid(f"{path} 策略表达式过于复杂")
        if not isinstance(node, dict):
            raise Invalid(f"{path} 必须是含 op 的对象")
        if "op" not in node:
            raise Invalid(f"缺少必填字段 {path}.op")
        return node["op"]

    def numeric(self, node, path, depth):
        op = self._operator(node, path, depth)
        if op in ("field", "change", "rolling"):
            if op == "field":
                exact(node, ("op", "field"), path=path)
            elif op == "change":
                exact(node, ("op", "field", "lookback"), ("timeframe",), path=path)
                if type(node["lookback"]) is not int or not 1 <= node["lookback"] <= 250:
                    raise Invalid(f"{path}.lookback 必须为 1–250 的整数")
                if "timeframe" in node and node["timeframe"] != "1d":
                    raise Invalid(f"{path}.timeframe 仅支持 1d（已完成日线）")
            else:
                exact(node, ("op", "fn", "field", "window"), path=path)
                if node["fn"] not in ROLLING_FUNCTIONS:
                    raise Invalid(f"{path}.fn 仅支持 {'/'.join(ROLLING_FUNCTIONS)}")
                if type(node["window"]) is not int or not 2 <= node["window"] <= 500:
                    raise Invalid(f"{path}.window 必须为 2–500 的整数")
            if node["field"] not in FIELDS:
                raise Invalid(f"{path}.field 仅支持 {'/'.join(FIELDS)}")
        elif op == "constant":
            exact(node, ("op", "value"), path=path)
            _number(node["value"], f"{path}.value")
        elif op == "param":
            exact(node, ("op", "name"), path=path)
            if not isinstance(node["name"], str) or node["name"] not in self.parameters:
                raise Invalid(f"{path}.name 必须引用 rule.parameters 中已声明的参数")
        elif op == "position":
            exact(node, ("op", "field"), path=path)
            if not self.allow_position:
                raise Invalid(f"{path}.op 仅退出条件可使用 position")
            if node["field"] not in ("return", "bars", "entry_price", "close"):
                raise Invalid(f"{path}.field 仅支持 return/bars/entry_price/close")
        elif op in NUMERIC_UNARY:
            exact(node, ("op", "arg"), path=path)
            self.numeric(node["arg"], f"{path}.arg", depth + 1)
        elif op in NUMERIC_BINARY:
            self.operands(node, path, depth)
        else:
            raise Invalid(f"{path}.op 需为 field/constant/param/change/rolling、算术运算或退出条件的 position")

    def operands(self, node, path, depth):
        exact(node, ("op", "left", "right"), path=path)
        self.numeric(node["left"], f"{path}.left", depth + 1)
        self.numeric(node["right"], f"{path}.right", depth + 1)

    def condition(self, node, path, depth=0):
        op = self._operator(node, path, depth)
        if op in ("all", "any"):
            exact(node, ("op", "args"), path=path)
            args = node["args"]
            if not isinstance(args, list) or not 2 <= len(args) <= 16:
                raise Invalid(f"{path}.args 需包含 2–16 个子条件")
            for index, arg in enumerate(args):
                self.condition(arg, f"{path}.args[{index}]", depth + 1)
        elif op == "not":
            exact(node, ("op", "arg"), path=path)
            self.condition(node["arg"], f"{path}.arg", depth + 1)
        elif op in COMPARISONS + CROSSES:
            self.operands(node, path, depth)
        else:
            raise Invalid(f"{path}.op 仅支持 all/any/not/{'/'.join(COMPARISONS + CROSSES)}")


def normalize_rule(rule, raw_params):
    """严格归一化并验证可组合规则；返回值可直接进入确认摘要和持久化记录。"""
    exact(rule, ("version", "timeframe", "parameters", "signal", "exits", "execution"), path="rule")
    if type(rule["version"]) is not int or rule["version"] != 1:
        raise Invalid("rule.version 必须为整数 1")
    if rule["timeframe"] not in TIMEFRAMES:
        raise Invalid(f"rule.timeframe 仅支持 {'/'.join(TIMEFRAMES)}")
    parameters = _normalized_parameters(rule["parameters"])
    values = normalized_values(parameters, raw_params)
    signal_validator = _ExpressionValidator(parameters, allow_position=False)
    signal_validator.condition(rule["signal"], "rule.signal")
    exits = rule["exits"]
    if not isinstance(exits, list) or not 1 <= len(exits) <= MAX_EXIT_RULES:
        raise Invalid("rule.exits 需配置 1–8 条退出规则")
    ids = set()
    normalized_exits = []
    for index, item in enumerate(exits):
        path = f"rule.exits[{index}]"
        exact(item, ("id", "when", "fill"), path=path)
        identifier = item["id"]
        if not isinstance(identifier, str) or not PARAMETER_NAME.fullmatch(identifier) or identifier in ids:
            raise Invalid(f"{path}.id 须唯一，为小写字母开头的 1–32 位小写字母、数字或下划线")
        if item["fill"] not in EXIT_FILLS:
            raise Invalid(f"{path}.fill 仅支持 next_open/close")
        ids.add(identifier)
        validator = _ExpressionValidator(parameters, allow_position=True)
        validator.condition(item["when"], f"{path}.when")
        normalized_exits.append({"id": identifier, "when": item["when"], "fill": item["fill"]})
    execution = rule["execution"]
    exact(execution, ("entry_fill", "allow_fractional", "commission_bps", "sell_tax_bps", "slippage_bps"),
          path="rule.execution")
    if execution["entry_fill"] != "next_open":
        raise Invalid("rule.execution.entry_fill 仅支持 next_open（下一根开盘）")
    if type(execution["allow_fractional"]) is not bool:
        raise Invalid("rule.execution.allow_fractional 必须为布尔值")
    for name in ("commission_bps", "sell_tax_bps", "slippage_bps"):
        value = _number(execution[name], f"rule.execution.{name}")
        if not 0 <= value <= 1000:
            raise Invalid(f"rule.execution.{name} 必须在 0–1000 基点之间")
    normalized = {
        "version": 1,
        "timeframe": rule["timeframe"],
        "parameters": parameters,
        "signal": rule["signal"],
        "exits": normalized_exits,
        "execution": {**execution},
    }
    return normalized, values


def is_composable(strategy):
    return strategy.get("kind") == KIND


def _fmt_number(value):
    if abs(value - round(value)) < 1e-12:
        return str(int(round(value)))
    return f"{value:.6f}".rstrip("0").rstrip(".")


def _describe_numeric(node, params):
    op = node["op"]
    if op == "field":
        return {"open": "开盘价", "high": "最高价", "low": "最低价", "close": "收盘价", "volume": "成交量"}[node["field"]]
    if op == "constant":
        return _fmt_number(node["value"])
    if op == "param":
        return f"参数 {node['name']}={_fmt_number(params[node['name']])}"
    if op == "position":
        return {"return": "持仓收益率", "bars": "已持有 K 线数", "entry_price": "入场价", "close": "当前收盘价"}[node["field"]]
    if op == "change":
        name = {"open": "开盘价", "high": "最高价", "low": "最低价", "close": "收盘价", "volume": "成交量"}[node["field"]]
        if node.get("timeframe") == "1d":
            return f"{name}按已完成日线较 {node['lookback']} 日前变化率"
        return f"{name}较 {node['lookback']} 根前变化率"
    if op == "rolling":
        fn = {"mean": "均值", "sum": "合计", "min": "最小值", "max": "最大值", "std": "标准差"}[node["fn"]]
        return f"{node['window']} 根{node['field']}的{fn}"
    if op == "abs":
        return f"绝对值({_describe_numeric(node['arg'], params)})"
    if op == "neg":
        return f"-({_describe_numeric(node['arg'], params)})"
    symbols = {"add": "+", "sub": "-", "mul": "×", "div": "÷", "max": "最大值", "min": "最小值"}
    return f"({_describe_numeric(node['left'], params)} {symbols[op]} {_describe_numeric(node['right'], params)})"


def _describe_condition(node, params):
    op = node["op"]
    if op in ("all", "any"):
        joiner = " 且 " if op == "all" else " 或 "
        return "（" + joiner.join(_describe_condition(x, params) for x in node["args"]) + "）"
    if op == "not":
        return "非（" + _describe_condition(node["arg"], params) + "）"
    left, right = _describe_numeric(node["left"], params), _describe_numeric(node["right"], params)
    lhs, rhs = node["left"], node["right"]
    if rhs["op"] == "param":
        value = params[rhs["name"]]
        if lhs["op"] == "change" or (lhs["op"] == "position" and lhs["field"] == "return"):
            right = _fmt_number(value * 100) + "%"
        elif lhs["op"] == "position" and lhs["field"] == "bars":
            right = _fmt_number(value)
    relation = {"gt": ">", "gte": "≥", "lt": "<", "lte": "≤", "eq": "=", "neq": "≠",
                "cross_above": "由不高于上穿", "cross_below": "由不低于下穿"}[op]
    return f"{left} {relation} {right}"


def rule_parts(strategy):
    rule, params = strategy["rule"], strategy["params"]
    execution = rule["execution"]
    period = rule["timeframe"]
    period = "日线" if period == "1d" else period[:-1] + " 分钟"
    entry = _describe_condition(rule["signal"], params) + "，下一根开盘买入"
    exits = "；".join(
        _describe_condition(item["when"], params)
        + ("，下一根开盘成交" if item["fill"] == "next_open" else "，当根收盘成交")
        for item in rule["exits"]
    )
    costs = (f"佣金 {execution['commission_bps']:g} 基点（买卖各收），"
             f"卖出税 {execution['sell_tax_bps']:g} 基点（仅卖出），"
             f"滑点 {execution['slippage_bps']:g} 基点（买卖各计）")
    shares = "允许分数股" if execution["allow_fractional"] else "按100股整数手取整"
    return [["周期",period],["买入条件",entry],["卖出顺序",exits],
            ["交易费用",costs],["股数口径",shares]]


def describe(strategy):
    return "；".join(f"{label}：{value}" for label,value in rule_parts(strategy))


def _at(rows, field, index, offset=0):
    position = index - offset
    if position < 0 or position >= len(rows):
        return None
    value = rows[position][field]
    return float(value) if math.isfinite(float(value)) else None


def _rolling(rows, field, window, index, fn, offset=0):
    end = index - offset
    start = end - window + 1
    if start < 0 or end >= len(rows):
        return None
    values = []
    for i in range(start, end + 1):
        value = _at(rows, field, i)
        if value is None:
            return None
        values.append(value)
    if fn == "sum":
        return sum(values)
    if fn == "mean":
        return sum(values) / window
    if fn == "min":
        return min(values)
    if fn == "max":
        return max(values)
    mean = sum(values) / window
    return math.sqrt(sum((value - mean) ** 2 for value in values) / window)


def _daily_change_lookbacks(node, found=None):
    """收集规则里声明的高周期日线回看，避免为未使用窗口做无关聚合。"""
    if found is None:
        found = set()
    if isinstance(node, dict):
        if node.get("op") == "change" and node.get("timeframe") == "1d":
            found.add(node["lookback"])
        for value in node.values():
            _daily_change_lookbacks(value, found)
    elif isinstance(node, list):
        for value in node:
            _daily_change_lookbacks(value, found)
    return found


def attach_daily_context(rows, timeframe, rule):
    """为分钟 K 线附加当时已经完成的日线量和更早 N 日量。

    不重采样未来：盘中只见到前一完整交易日；时间标签达到 15:00 的最后一根
    完成后，才把当日 OHLCV 聚合纳入。返回副本，原始行情证据不被改写。
    """
    lookbacks = _daily_change_lookbacks(rule)
    if not lookbacks:
        return rows
    result = [dict(row) for row in rows]
    if timeframe == "1d":
        for index, row in enumerate(result):
            for field in FIELDS:
                row["__hf_1d_" + field] = row[field]
                for count in lookbacks:
                    row["__hf_1d_back_%s_%s" % (field, count)] = (
                        result[index - count][field] if index - count >= 0 else None
                    )
        return result
    from zoneinfo import ZoneInfo

    cn = ZoneInfo("Asia/Shanghai")
    groups = OrderedDict()
    for row in result:
        stamp = datetime.fromisoformat(row["timestamp"]).astimezone(cn)
        day = stamp.date().isoformat()
        bar = groups.setdefault(day, {"open": row["open"], "high": row["high"], "low": row["low"],
                                      "close": row["close"], "volume": 0.0})
        bar["high"], bar["low"], bar["close"] = max(bar["high"], row["high"]), min(bar["low"], row["low"]), row["close"]
        bar["volume"] += row["volume"]
    dates, completed = list(groups), [groups[day] for day in groups]
    positions = {day: index for index, day in enumerate(dates)}
    for row in result:
        stamp = datetime.fromisoformat(row["timestamp"]).astimezone(cn)
        latest = positions[stamp.date().isoformat()] - (0 if (stamp.hour, stamp.minute) >= (15, 0) else 1)
        for field in FIELDS:
            row["__hf_1d_" + field] = completed[latest][field] if latest >= 0 else None
            for count in lookbacks:
                previous = latest - count
                row["__hf_1d_back_%s_%s" % (field, count)] = (
                    completed[previous][field] if previous >= 0 else None
                )
    return result


def _calculate(node, rows, index, params, position=None, offset=0):
    op = node["op"]
    if op == "field":
        return _at(rows, node["field"], index, offset)
    if op == "constant":
        return float(node["value"])
    if op == "param":
        return float(params[node["name"]])
    if op == "position":
        if position is None:
            return None
        if node["field"] == "entry_price":
            return position["entry_price"]
        if node["field"] == "bars":
            return float(position["bars"])
        close = position["close"]
        return close / position["entry_price"] - 1.0 if node["field"] == "return" else close
    if op == "change":
        if node.get("timeframe") == "1d":
            position = index - offset
            if not 0 <= position < len(rows):
                return None
            current = rows[position].get("__hf_1d_" + node["field"])
            previous = rows[position].get("__hf_1d_back_%s_%s" % (node["field"], node["lookback"]))
        else:
            current, previous = _at(rows, node["field"], index, offset), _at(rows, node["field"], index, offset + node["lookback"])
        if current is None or previous in (None, 0):
            return None
        return current / previous - 1.0
    if op == "rolling":
        return _rolling(rows, node["field"], node["window"], index, node["fn"], offset)
    if op in NUMERIC_UNARY:
        value = _calculate(node["arg"], rows, index, params, position, offset)
        if value is None:
            return None
        return abs(value) if op == "abs" else -value
    left = _calculate(node["left"], rows, index, params, position, offset)
    right = _calculate(node["right"], rows, index, params, position, offset)
    if left is None or right is None:
        return None
    if op == "add":
        return left + right
    if op == "sub":
        return left - right
    if op == "mul":
        return left * right
    if op == "div":
        return None if right == 0 else left / right
    if op == "max":
        return max(left, right)
    return min(left, right)


def _truth(node, rows, index, params, position=None):
    op = node["op"]
    if op == "all":
        return all(_truth(x, rows, index, params, position) for x in node["args"])
    if op == "any":
        return any(_truth(x, rows, index, params, position) for x in node["args"])
    if op == "not":
        return not _truth(node["arg"], rows, index, params, position)
    left = _calculate(node["left"], rows, index, params, position)
    right = _calculate(node["right"], rows, index, params, position)
    if left is None or right is None:
        return False
    if op == "gt":
        return left > right
    if op == "gte":
        return left >= right
    if op == "lt":
        return left < right
    if op == "lte":
        return left <= right
    if op == "eq":
        return left == right
    if op == "neq":
        return left != right
    previous_left = _calculate(node["left"], rows, index, params, position, offset=1)
    previous_right = _calculate(node["right"], rows, index, params, position, offset=1)
    if previous_left is None or previous_right is None:
        return False
    return ((op == "cross_above" and previous_left <= previous_right and left > right)
            or (op == "cross_below" and previous_left >= previous_right and left < right))


def _normalize_bar(row, timeframe):
    stamp = row.get("timestamp", row.get("ts", row.get("day", row.get("date"))))
    if stamp is None:
        raise ValueError("missing timestamp")
    stamp = str(stamp)
    if timeframe == "1d":
        day = stamp[:10]
        date.fromisoformat(day)
        stamp = day
    else:
        normalized = stamp.replace("Z", "+00:00")
        parsed = datetime.fromisoformat(normalized)
        if parsed.tzinfo is None:
            from zoneinfo import ZoneInfo
            parsed = parsed.replace(tzinfo=ZoneInfo("Asia/Shanghai"))
        stamp = parsed.isoformat()
    bar = {"timestamp": stamp}
    for field in FIELDS:
        raw = row.get(field, row.get({"open": "开盘", "high": "最高", "low": "最低", "close": "收盘", "volume": "成交量"}[field]))
        if type(raw) is bool:
            raise ValueError("boolean price")
        value = float(raw)
        if not math.isfinite(value) or value < (0 if field == "volume" else 1e-12):
            raise ValueError("invalid price or volume")
        bar[field] = value
    if (bar["high"] < max(bar["open"], bar["close"], bar["low"])
            or bar["low"] > min(bar["open"], bar["close"])):
        raise ValueError("inconsistent OHLC")
    return bar


def normalize_bars(records, timeframe, start=None, end=None):
    if not isinstance(records, list):
        raise ValueError("records are not a list")
    by_stamp = {}
    for raw in records:
        bar = _normalize_bar(raw, timeframe)
        stamp = bar["timestamp"]
        day = stamp[:10]
        if start and day < start:
            continue
        if end and day > end:
            continue
        if stamp in by_stamp and by_stamp[stamp] != bar:
            raise ValueError("conflicting duplicate bar")
        by_stamp[stamp] = bar
    rows = [by_stamp[key] for key in sorted(by_stamp)]
    if not rows:
        raise ValueError("no bars")
    return rows


def _trade_summary(trades, curve):
    returns = [float(trade["net_return_pct"]) for trade in trades]
    wins = sum(value > 0 for value in returns)
    losses = sum(value < 0 for value in returns)
    neutral = len(returns) - wins - losses
    navs = list(curve.get("nav") or []) if isinstance(curve, dict) else [point["nav"] for point in curve]
    peak, drawdown = 0.0, 0.0
    for nav in navs:
        peak = max(peak, nav)
        if peak:
            drawdown = min(drawdown, nav / peak - 1.0)
    return {
        "n_evaluated": len(trades),
        "win_count": wins,
        "loss_count": losses,
        "neutral_count": neutral,
        "win_rate_pct": round(wins / (wins + losses) * 100.0, 2) if wins + losses else None,
        "avg_simulated_return_pct": round(sum(returns) / len(returns), 4) if returns else None,
        "max_drawdown_pct": round(drawdown * 100.0, 2) if navs else None,
        "cumulative_return_pct": round((navs[-1] / navs[0] - 1.0) * 100.0, 4) if len(navs) >= 2 and navs[0] else None,
    }


def _curve(rows, equities, initial_capital, timestamps):
    if not timestamps:
        return {"date": [], "nav": [], "daily_return": []}
    points, previous = [], initial_capital
    for stamp, equity in zip(timestamps, equities):
        nav = equity / initial_capital
        points.append({"date": stamp, "nav": round(nav, 8),
                       "daily_return": round(nav / previous - 1.0, 8) if previous else 0.0})
        previous = nav
    return {key: [point[key] for point in points] for key in ("date", "nav", "daily_return")}


def simulate(rows, signal, rule, params, start_index, end_index, initial_capital, *, force_close=True, symbol=""):
    """单个资金袖套的逐 bar 状态机；调用方只传入已完成且有历史预热的 K 线。"""
    if not 0 <= start_index <= end_index < len(rows):
        raise ValueError("invalid simulation window")
    execution = rule["execution"]
    commission = execution["commission_bps"] / 10000.0
    sell_tax = execution["sell_tax_bps"] / 10000.0
    slippage = execution["slippage_bps"] / 10000.0
    cash, quantity, position, pending = float(initial_capital), 0.0, None, None
    trades, equities, timestamps = [], [], []

    def enter(price):
        nonlocal cash, quantity, position
        fill = price * (1.0 + slippage)
        budget = cash / (1.0 + commission)
        qty = budget / fill
        if not execution["allow_fractional"]:
            qty = math.floor(qty / 100.0) * 100.0
        if qty <= 0:
            return False
        fee = qty * fill * commission
        outlay = qty * fill + fee
        if outlay > cash + 1e-8:
            return False
        cash -= outlay
        quantity = qty
        position = {"quantity": qty, "entry_price": fill, "outlay": outlay, "entry_index": current,
                    "entry_timestamp": rows[current]["timestamp"], "symbol": symbol}
        return True

    def exit_position(price, reason, fill_timestamp):
        nonlocal cash, quantity, position
        fill = price * (1.0 - slippage)
        gross = quantity * fill
        fees = gross * (commission + sell_tax)
        proceeds = gross - fees
        cash += proceeds
        retained = float(initial_capital)
        trade = {
            "symbol": position["symbol"],
            "entry_timestamp": position["entry_timestamp"],
            "entry_price": round(position["entry_price"], 8),
            "exit_timestamp": fill_timestamp,
            "exit_price": round(fill, 8),
            "bars_held": current - position["entry_index"] + 1,
            "exit_reason": reason,
            "fees": round(fees + position["outlay"] - quantity * position["entry_price"], 8),
            "net_return_pct": round((proceeds / position["outlay"] - 1.0) * 100.0, 6),
        }
        trades.append(trade)
        quantity, position = 0.0, None
        return retained

    for current in range(start_index, end_index + 1):
        row = rows[current]
        if pending == "entry" and position is None:
            enter(row["open"])
        elif pending == "exit" and position is not None:
            exit_position(row["open"], pending_reason, row["timestamp"])
        pending, pending_reason = None, None
        close = row["close"]
        if position is not None:
            position["bars"] = current - position["entry_index"] + 1
            position["close"] = close
            for exit_rule in rule["exits"]:
                if _truth(exit_rule["when"], rows, current, params, position):
                    if exit_rule["fill"] == "close":
                        exit_position(close, exit_rule["id"], row["timestamp"])
                    elif current < end_index:
                        pending, pending_reason = "exit", exit_rule["id"]
                    break
        elif signal[current] and current < end_index:
            pending = "entry"
        timestamps.append(row["timestamp"])
        equities.append(cash + quantity * close)
    if position is not None and force_close:
        row = rows[end_index]
        exit_position(row["close"], "series_end", row["timestamp"])
        equities[-1] = cash
    curve = _curve(rows, equities, initial_capital, timestamps)
    state = {
        "cash": round(cash, 8), "quantity": round(quantity, 8),
        "equity": round(cash + quantity * rows[end_index]["close"], 8),
        "position": None if position is None else {
            "quantity": round(position["quantity"], 8), "entry_price": round(position["entry_price"], 8),
            "entry_timestamp": position["entry_timestamp"], "bars": position["bars"],
            "close": position["close"],
        },
        "pending": pending_reason if pending == "exit" else pending,
    }
    return trades, curve, state


def _signal_series(rows, node, params):
    return [_truth(node, rows, index, params) for index in range(len(rows))]


def backtest(strategy, payload, provider, clock):
    from .data import load_strategy_bars
    rule, params = normalize_rule(strategy["rule"], strategy["params"])
    rows, evidence = OrderedDict(), []
    for security in strategy["securities"]:
        code = security["code"]
        loaded, proof = load_strategy_bars(provider, code, payload["start_date"], payload["end_date"],
                                           rule["timeframe"], clock)
        if len(loaded) < 2:
            raise ValueError(f"{code} 的有效 K 线不足两根")
        rows[code] = attach_daily_context(loaded, rule["timeframe"], rule)
        evidence.append(proof)
    report = _evaluate(rows, rule, params, rolling=True)
    # Reuse the exact bars and split. Never select a winner on these repeated OOS observations.
    signal = rule["signal"]
    if signal["op"] in ("all", "any") and len(signal["args"]) >= 2:
        args = signal["args"]
        budget = min(4, 100000 // sum(map(len, rows.values())))
        checks = []
        for index, removed in enumerate(args[:budget]):
            rest = args[:index] + args[index+1:]
            reduced = rest[0] if len(rest) == 1 else {**signal, "args":rest}
            trial = _evaluate(rows, {**rule, "signal":reduced}, params)
            checks.append({"removed":_describe_condition(removed, params),
                           "out_of_sample":trial["out_of_sample"]})
        report["condition_analysis"] = {"total":len(args), "checks":checks}
    return report, evidence


def _evaluate(rows, rule, params, *, rolling=False):
    common_count = min(len(item) for item in rows.values())
    signal = {code: _signal_series(item, rule["signal"], params) for code, item in rows.items()}
    split = max(1, min(common_count - 1, int(common_count * 0.7)))
    boundary = next(iter(rows.values()))[split]["timestamp"]
    capital = 100000.0
    in_trades, out_trades = [], []
    in_curves, out_curves = {}, {}
    per_symbol = {}
    for code, item in rows.items():
        item_split = next((index for index, row in enumerate(item) if row["timestamp"] >= boundary), None)
        if item_split is None or item_split == 0:
            raise ValueError(f"{code} 未覆盖样本内外的共同截止时点")
        sleeve = capital / len(rows)
        trades_in, curve_in, _ = simulate(item, signal[code], rule, params, 0, item_split - 1, sleeve, symbol=code)
        trades_out, curve_out, _ = simulate(item, signal[code], rule, params, item_split, len(item) - 1, sleeve, symbol=code)
        trades_in = [{**trade, "symbol": code} for trade in trades_in]
        trades_out = [{**trade, "symbol": code} for trade in trades_out]
        in_trades += trades_in
        out_trades += trades_out
        in_curves[code] = curve_in
        out_curves[code] = curve_out
        per_symbol[code] = {
            "in_trades": len(trades_in), "out_trades": len(trades_out),
            "in_winrate_pct": _trade_summary(trades_in, curve_in)["win_rate_pct"],
            "out_winrate_pct": _trade_summary(trades_out, curve_out)["win_rate_pct"],
        }
    in_trades.sort(key=lambda x: (x["entry_timestamp"], x["symbol"]))
    out_trades.sort(key=lambda x: (x["entry_timestamp"], x["symbol"]))
    # Aggregate sleeves on the shortest common sequence; each entry is a real per-symbol nav,
    # never a fabricated zero return for a missing or failed security.
    def aggregate(curves):
        timeline = sorted({timestamp for curve in curves.values() for timestamp in curve["date"]})
        by_symbol = {code: dict(zip(curve["date"], curve["nav"])) for code, curve in curves.items()}
        last = {code: 1.0 for code in curves}
        averaged = []
        for timestamp in timeline:
            for code, values in by_symbol.items():
                if timestamp in values:
                    last[code] = values[timestamp]
            averaged.append(sum(last.values()) / len(last))
        changes, previous = [], 1.0
        for value in averaged:
            changes.append(round(value / previous - 1.0, 8) if previous else 0.0)
            previous = value
        return {"date": timeline, "nav": [round(value, 8) for value in averaged], "daily_return": changes}
    in_curve = aggregate(in_curves)
    out_curve = aggregate(out_curves)
    in_summary = _trade_summary(in_trades, in_curve)
    out_summary = _trade_summary(out_trades, out_curve)
    for summary in (in_summary, out_summary):
        summary["portfolio"] = {
            "portfolio_return_pct": summary["cumulative_return_pct"],
            "portfolio_max_drawdown_pct": summary["max_drawdown_pct"],
        }
    if out_summary["n_evaluated"] >= 4 and (out_summary["win_rate_pct"] or 0) >= 50 and (out_summary["avg_simulated_return_pct"] or 0) > 0:
        verification, passed, reason = "passed", True, "样本外胜率/均收益达标"
    elif out_summary["n_evaluated"] < 4:
        verification, passed, reason = "insufficient", False, f"样本外成交不足({out_summary['n_evaluated']}<4)"
    else:
        verification, passed, reason = ("not_passed", False,
            f"样本外未达标(wr={out_summary['win_rate_pct']}, avg={out_summary['avg_simulated_return_pct']})")
    report = {
        "in_sample": in_summary, "out_of_sample": out_summary,
        "thresholds_pass": passed, "verification_status": verification, "reason": reason,
        "model_note": ("研究模拟：同一可组合规则，按已完成 K 线计算信号；入场沿下一根开盘，"
                       "退出按规则指定下一根开盘或当根收盘。结果不含未建模的冲击成本，也不代表实际可成交收益。"),
        "completed_trades": out_trades,
        "extended_backtest": {
            "engine_version": "composable-v1", "timeframe": rule["timeframe"],
            "description": describe({"rule":rule, "params":params}), "per_symbol": per_symbol,
            "equity_curve": {"in": in_curve, "out": out_curve},
            "execution": rule["execution"],
        },
    }
    if rolling:
        # Three forward windows. Keep prior bars for indicator warmup, restart each sleeve flat.
        days = sorted({r["timestamp"][:10] for values in rows.values() for r in values
                       if r["timestamp"][:10] > boundary[:10]})
        folds = []
        if len(days) >= 6:
            for k in range(3):
                window = days[k*len(days)//3:(k+1)*len(days)//3]
                curves, trades = {}, []
                for code, values in rows.items():
                    indices = [i for i,r in enumerate(values)
                               if window[0] <= r["timestamp"][:10] <= window[-1]]
                    if len(indices) < 2:
                        break
                    closed, curve, _ = simulate(values, signal[code], rule, params,
                                               indices[0], indices[-1], capital/len(rows), symbol=code)
                    curves[code] = curve
                    trades.extend(closed)
                if len(curves) == len(rows):
                    folds.append({"start":window[0], "end":window[-1],
                                  **_trade_summary(trades, aggregate(curves))})
        sufficient = len(folds) == 3 and all(x["n_evaluated"] >= 2 for x in folds)
        positive = sum(x["cumulative_return_pct"] > 0 for x in folds)
        report["rolling_oos"] = {"windows":folds, "positive":positive,
                                 "status":("passed" if positive >= 2 else "not_passed")
                                          if sufficient else "insufficient"}
    return report


def shadow_result(strategy, docs, provider, today, clock):
    """只重放已经保存的跟踪起点；首次运行不补造重新跟踪以前的影子收益。"""
    from .data import load_strategy_bars
    from .legacy import shadow
    from .legacy.runtime import settings
    rule, params = normalize_rule(strategy["rule"], strategy["params"])
    managed = getattr(getattr(docs,"store",None),"source_gateway",None) is not None
    meta_key = ("meta:" if managed else "composable_meta:") + strategy["id"]
    previous = docs.get("shadows", meta_key) if managed else None
    if managed:
        origin = (strategy.get("backtest") or {}).get("source_validation") or {}
        start = (previous or {}).get("history_from") or origin.get("from")
        if not start:
            # Current membership can start forward only. Earlier bars warm up
            # indicators, never positions or returns.
            target = provider.gateway.current.approved.target
            from ..market.history_window import planned_start
            start = planned_start(today, target.detail["lookback_days"]).isoformat()
    else:
        start = (today - timedelta(days=1095)).isoformat()
    end = today.isoformat()
    rows, evidence = OrderedDict(), []
    for security in strategy["securities"]:
        code = security["code"]
        # 持续影子以真实跟踪起点为准；更早的三年只用于指标预热，新上市证券不必
        # 覆盖完整三年。回测明确请求的起止范围仍在 load_strategy_bars 中严格检查。
        loaded, proof = load_strategy_bars(
            provider, code, start, end, rule["timeframe"], clock, require_boundaries=False
        )
        if len(loaded) < 2:
            raise ValueError(f"{code} 的有效 K 线不足两根")
        rows[code] = attach_daily_context(loaded, rule["timeframe"], rule)
        evidence.append(proof)
    latest = {item[-1]["timestamp"] for item in rows.values()}
    if len(latest) != 1:
        raise ValueError("各证券最新已完成 K 线不一致，未写入混合时间的影子净值")
    day = latest.pop()
    band = strategy.get("universe")
    if band and not band.get("historical_backtest"):
        # 当前名单是抓取时点才知道的信息；不能拿它解释更早完成的 K 线。
        if str(day)[:10] <= band["as_of"]:
            raise (Invalid if managed else ValueError)(
                f"当前板块快照形成于 {band['as_of']}；最新已完成 K 线 {str(day)[:10]} "
                "不晚于快照日，须等待之后完成的 K 线再更新影子"
            )
    meta = docs.get("shadows", meta_key) or {
        "track_from": day, "initial_capital": float(settings.shadow_initial_capital),
    }
    if meta["track_from"] < start:
        raise ValueError("影子跟踪起点超过本版有界重放窗口")
    if day < meta["track_from"]:
        raise ValueError("最新行情早于影子跟踪起点")
    updates, closed, symbols = [], [], {}
    capital = meta["initial_capital"] / len(rows)
    for code, item in rows.items():
        start_index = next((index for index, row in enumerate(item) if row["timestamp"] >= meta["track_from"]), None)
        if start_index is None:
            raise ValueError(f"{code} 没有覆盖影子跟踪起点的 K 线")
        signal = _signal_series(item, rule["signal"], params)
        trades, _, state = simulate(item, signal, rule, params, start_index, len(item) - 1,
                                    capital, force_close=False, symbol=code)
        closed += [{
            "symbol": code, "entry_date": trade["entry_timestamp"], "exit_date": trade["exit_timestamp"],
            "entry_price": trade["entry_price"], "exit_price": trade["exit_price"], "ret_pct": trade["net_return_pct"],
        } for trade in trades]
        position = state["position"]
        legacy_state = {
            "qty": state["quantity"],
            "entry_price": None if position is None else position["entry_price"],
            "entry_date": None if position is None else position["entry_timestamp"],
            "avg_cost": None if position is None else position["entry_price"],
            "cash": state["cash"], "last_close": item[-1]["close"], "equity": state["equity"],
            "signal_intent": int(position is not None or state["pending"] == "entry"),
            "engine": KIND, "pending": state["pending"], "position": position,
        }
        symbols[code] = legacy_state
        updates.append(("shadows", f"pos:{strategy['id']}:{code}", legacy_state))
    equity = sum(item["equity"] for item in symbols.values())
    nav = equity / meta["initial_capital"]
    result = {
        "engine": KIND, "name": strategy["name"], "kind": strategy["kind"],
        "symbols": strategy["symbols"], "timeframe": rule["timeframe"],
        "initial_capital": meta["initial_capital"], "equity": round(equity, 8), "nav": round(nav, 8),
        "per_symbol": symbols, "symbol_errors": {}, "closed_count": len(closed),
        "track_from": meta["track_from"],
    }
    updates += [
        ("shadows", meta_key, meta),
        ("shadows", "trades:" + strategy["id"],
         shadow._merge_closed_trades(closed, docs.get("shadows", "trades:" + strategy["id"]))),
    ]
    return day[:10] if managed else day, result, updates, evidence
