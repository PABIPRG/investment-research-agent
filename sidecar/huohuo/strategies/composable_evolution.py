"""Bounded single-factor trials for confirmed composable rules."""
from decimal import Decimal
from math import isfinite

from ..execution import digest


def variants(params, constraints):
    for sign in (1, -1):
        for name in sorted(params):
            spec = constraints.get(name)
            if not spec:
                continue
            start = Decimal(str(params[name]))
            value = float(start + sign * Decimal(str(spec["step"])))
            if spec["min"] <= value <= spec["max"] and value != params[name]:
                yield {**params, name: value}


def _effective(node, params):
    if isinstance(node, list):
        return [_effective(item, params) for item in node]
    if not isinstance(node, dict):
        return node
    if node.get("op") in ("param", "constant"):
        value = params[node["name"]] if node["op"] == "param" else node["value"]
        return {"op":"constant", "value":float(value)}
    result = {k:_effective(v, params) for k,v in node.items()}
    if node.get("op") in ("all", "any"):
        result["args"].sort(key=digest)
    return result


def fingerprint(item):
    rule = {k:v for k,v in item["rule"].items() if k != "parameters"}
    return digest([_effective(rule, item["params"]), sorted(item["symbols"]),
                   item["direction"], item.get("universe")])


def family_slots(item, records, actions):
    # Bound automatic expansion across generations, including a pool preview in progress.
    def root(sid):
        seen = set()
        while sid in records and sid not in seen:
            seen.add(sid)
            parent = records[sid].get("mutated_from")
            if not parent:
                break
            sid = parent
        return sid

    family = root(item["id"])
    parents = [a["parent"] for a in actions if a["type"] == "mutate"]
    size = sum(root(sid) == family for sid in [*records, *parents])
    return max(0, min(12 - size, 100 - len(records) - len(parents)))


def trials(item, records, reserved):
    reserved.add(fingerprint(item))
    for record in records.values():
        if record.get("kind") == "composable" and record.get("rule"):
            reserved.add(fingerprint(record))
    for params in variants(item["params"], item["rule"]["parameters"]):
        key = fingerprint({**item, "params":params})
        if key in reserved:
            continue
        reserved.add(key)
        name = next(k for k in params if params[k] != item["params"][k])
        yield params, f"仅调整 {name}，从 {item['params'][name]} 到 {params[name]}"


def compare(series, parent, child, minimum):
    a, b = series.get(parent, {}), series.get(child, {})
    days = sorted(set(a) & set(b))
    result = {"common_days":len(days), "better":None}
    if len(days) < max(2, minimum) or days[-1] != max(b):
        return result
    for label, values in (("parent", a), ("child", b)):
        points = [values[d] for d in days]
        if not all(type(x) in (int,float) and isfinite(x) and x > 0 for x in points):
            return result
        peak, drawdown = points[0], 0
        for x in points:
            peak = max(peak, x)
            drawdown = max(drawdown, 1 - x / peak)
        result[label] = {"return":points[-1] / points[0] - 1, "drawdown":drawdown}
    p, c = result["parent"], result["child"]
    result.update(start=days[0], end=days[-1],
                  better=c["return"] > p["return"] and c["drawdown"] <= p["drawdown"])
    return result


def _edits(node):
    # One edit per tree. Preserve exit rules, fill timing and costs.
    trend = {"op":"gt", "left":{"op":"field","field":"close"},
             "right":{"op":"rolling","fn":"mean","field":"close","window":20}}
    op = node["op"]
    if op in ("all", "any"):
        args = node["args"]
        for i, arg in enumerate(args):
            if arg["op"] in ("all", "any"):
                for label, edited in _edits(arg):
                    yield f"第{i+1}组内{label}", {**node, "args":args[:i]+[edited]+args[i+1:]}
        for i in range(len(args)):
            rest = args[:i] + args[i+1:]
            yield f"删除第{i+1}项", rest[0] if len(rest)==1 else {**node,"args":rest}
        yield "切换全部满足与任一满足", {**node, "op":"any" if op=="all" else "all"}
        if trend not in args:
            yield "替换首项为趋势过滤", {**node,"args":[trend,*args[1:]]}
    elif node != trend:
        yield "替换为趋势过滤", trend
    if node != trend and not (op == "all" and trend in node["args"]):
        yield "增加收盘价高于20周期均线", {"op":"all","args":[node, trend]}


def structure_trials(item, records, reserved):
    from .composable import normalize_rule
    from ..contracts import Invalid
    reserved.add(fingerprint(item))
    reserved.update(fingerprint(r) for r in records.values()
                    if r.get("kind") == "composable" and r.get("rule"))
    # Avoid always deleting the first condition when only one branch is available.
    # Stable ordering does not use holdout performance to choose the next trial.
    edits = sorted(_edits(item["rule"]["signal"]), key=lambda pair: digest([item["id"], pair[0]]))
    for label, signal in edits:
        try:
            rule, _ = normalize_rule({**item["rule"], "signal":signal}, item["params"])
        except Invalid:
            continue
        key = fingerprint({**item, "rule":rule})
        if key not in reserved:
            reserved.add(key)
            yield rule, "入场条件调整：" + label
