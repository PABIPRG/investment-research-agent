# -*- coding: utf-8 -*-
"""Tier 1 安全声明式 DSL：纯标准库递归下降解析 + 白名单算子 AST 解释执行。

安全底线：本模块严禁 eval/exec/importlib；所有表达式先经词法/语法解析，
再由 Tier1DslAuditor 做静态安全审计（未来函数、循环依赖、未知算子、
参数白名单、深度/节点上限），最后只以向量化 pandas 算子解释执行。
"""

from __future__ import annotations

import math
import re
from dataclasses import dataclass
from typing import TYPE_CHECKING, Any

# 打包工具也使用本模块的静态审计。仅计算信号时加载数值库。
if TYPE_CHECKING:
    import pandas as pd

from .contracts import (
    DslAuditError,
    RunnerOutput,
    TIER1_DECLARATIVE,
    TIER2_PYTHON_SANDBOX,
    TIER3_EXTERNAL,
    UnsupportedTierError,
)
from .manifest import TIMING_CLOSE_NEXT_OPEN, validate_params

# ── 词法 ──────────────────────────────────────────────────────────────

FIELD_NAMES = ('open', 'high', 'low', 'close', 'volume')
PATH_VARS = ('HIGH_SINCE_ENTRY', 'LOW_SINCE_ENTRY')
KEYWORDS = ('AND', 'OR', 'NOT')

_TOKEN_RE = re.compile(
    r'\s*(?:(?P<number>\d+\.\d+|\d+)'
    r'|(?P<param>\$[A-Za-z_][A-Za-z0-9_]*)'
    r'|(?P<name>[A-Za-z_][A-Za-z0-9_]*)'
    r'|(?P<op>>=|<=|==|!=|>|<|\+|-|\*|/|\(|\)|,))'
)


@dataclass(frozen=True)
class _Token:
    kind: str  # 'num' | 'param' | 'name' | 'op'
    value: Any
    pos: int


def _tokenize(text: str) -> list[_Token]:
    tokens: list[_Token] = []
    pos = 0
    while pos < len(text):
        if text[pos].isspace():
            pos += 1
            continue
        match = _TOKEN_RE.match(text, pos)
        if not match or match.end() == pos:
            raise DslAuditError(f'表达式语法错误：位置 {pos} 处的字符无法识别')
        pos = match.end()
        if match.group('number') is not None:
            raw = match.group('number')
            tokens.append(_Token('num', float(raw) if '.' in raw else int(raw), match.start()))
        elif match.group('param') is not None:
            tokens.append(_Token('param', match.group('param')[1:], match.start()))
        elif match.group('name') is not None:
            tokens.append(_Token('name', match.group('name'), match.start()))
        else:
            tokens.append(_Token('op', match.group('op'), match.start()))
    tokens.append(_Token('op', None, len(text)))  # EOF 哨兵
    return tokens


# ── 语法（递归下降）───────────────────────────────────────────────────
# 优先级（低→高）：OR < AND < NOT < 比较 < 加减 < 乘除 < 一元正负 < 括号/函数调用

_PARSE_DEPTH_LIMIT = 16
_MAX_TOKENS = 600


class _Parser:
    def __init__(self, tokens: list[_Token]):
        self._tokens = tokens
        self._pos = 0
        self._paren_depth = 0

    def parse(self) -> tuple:
        if len(self._tokens) > _MAX_TOKENS:
            raise DslAuditError('表达式 token 数超出上限')
        node = self._parse_or()
        # 解析完成后只允许停在 EOF 哨兵（value 为 None）；其余均为多余尾随内容。
        token = self._peek()
        if token.value is not None:
            raise DslAuditError(f'表达式语法错误：位置 {token.pos} 处存在多余内容')
        return node

    def _peek(self) -> _Token:
        return self._tokens[self._pos]

    def _peek_kind(self) -> str:
        return self._tokens[self._pos].kind

    def _peek_value(self) -> Any:
        return self._tokens[self._pos].value

    def _advance(self) -> _Token:
        token = self._tokens[self._pos]
        self._pos += 1
        return token

    def _parse_or(self) -> tuple:
        node = self._parse_and()
        while self._peek_kind() == 'name' and self._peek_value() == 'OR':
            self._advance()
            node = ('bin', 'or', node, self._parse_and())
        return node

    def _parse_and(self) -> tuple:
        node = self._parse_not()
        while self._peek_kind() == 'name' and self._peek_value() == 'AND':
            self._advance()
            node = ('bin', 'and', node, self._parse_not())
        return node

    def _parse_not(self) -> tuple:
        if self._peek_kind() == 'name' and self._peek_value() == 'NOT':
            self._advance()
            return ('not', self._parse_not())
        return self._parse_comparison()

    def _parse_comparison(self) -> tuple:
        node = self._parse_additive()
        if self._peek_kind() == 'op' and self._peek_value() in ('>', '>=', '<', '<=', '==', '!='):
            op = self._advance().value
            return ('bin', op, node, self._parse_additive())
        return node

    def _parse_additive(self) -> tuple:
        node = self._parse_multiplicative()
        while self._peek_kind() == 'op' and self._peek_value() in ('+', '-'):
            op = self._advance().value
            node = ('bin', op, node, self._parse_multiplicative())
        return node

    def _parse_multiplicative(self) -> tuple:
        node = self._parse_unary()
        while self._peek_kind() == 'op' and self._peek_value() in ('*', '/'):
            op = self._advance().value
            node = ('bin', op, node, self._parse_unary())
        return node

    def _parse_unary(self) -> tuple:
        if self._peek_kind() == 'op' and self._peek_value() in ('+', '-'):
            op = self._advance().value
            return ('un', op, self._parse_unary())
        return self._parse_primary()

    def _parse_primary(self) -> tuple:
        token = self._peek()
        if token.kind == 'num':
            self._advance()
            return ('num', token.value)
        if token.kind == 'param':
            self._advance()
            return ('param', token.value)
        if token.kind == 'name':
            self._advance()
            if self._peek_kind() == 'op' and self._peek_value() == '(':
                return self._parse_call(token.value)
            if token.value in KEYWORDS:
                raise DslAuditError(f'表达式语法错误：位置 {token.pos} 处的关键字不能单独使用')
            return ('var', token.value)
        if token.kind == 'op' and token.value == '(':
            self._paren_depth += 1
            if self._paren_depth > _PARSE_DEPTH_LIMIT:
                raise DslAuditError(f'表达式嵌套深度超过 {_PARSE_DEPTH_LIMIT} 层')
            self._advance()
            node = self._parse_or()
            if not (self._peek_kind() == 'op' and self._peek_value() == ')'):
                raise DslAuditError(f'表达式语法错误：位置 {token.pos} 处的括号未闭合')
            self._advance()
            self._paren_depth -= 1
            return node
        raise DslAuditError(f'表达式语法错误：位置 {token.pos} 处缺少操作数')

    def _parse_call(self, name: str) -> tuple:
        self._advance()  # '('
        args: list[tuple] = []
        if not (self._peek_kind() == 'op' and self._peek_value() == ')'):
            args.append(self._parse_or())
            while self._peek_kind() == 'op' and self._peek_value() == ',':
                self._advance()
                args.append(self._parse_or())
        if not (self._peek_kind() == 'op' and self._peek_value() == ')'):
            raise DslAuditError(f'表达式语法错误：函数 {name} 的参数列表未正确闭合')
        self._advance()
        return ('call', name, tuple(args))


def parse_expression(text: str, *, label: str = '表达式') -> tuple:
    if not isinstance(text, str) or not text.strip():
        raise DslAuditError(f'{label}不能为空')
    try:
        return _Parser(_tokenize(text)).parse()
    except RecursionError:  # pragma: no cover - 深度限制兜底
        raise DslAuditError(f'{label}嵌套过深') from None


# ── AST 工具 ─────────────────────────────────────────────────────────

_MAX_AST_DEPTH = 16
_MAX_AST_NODES = 200


def _children(node: tuple) -> list[tuple]:
    tag = node[0]
    if tag in ('num', 'param', 'var'):
        return []
    if tag == 'call':
        return list(node[2])
    if tag == 'bin':
        return [node[2], node[3]]
    if tag == 'un':
        return [node[2]]
    return [node[1]]  # not


def _ast_stats(node: tuple) -> tuple[int, int]:
    depth, count = 0, 1
    for child in _children(node):
        child_depth, child_count = _ast_stats(child)
        depth = max(depth, child_depth + 1)
        count += child_count
    return depth, count


def _collect(node: tuple, tag: str, out: set) -> None:
    if node[0] == tag:
        out.add(node[1])
    for child in _children(node):
        _collect(child, tag, out)


def _contains_var(node: tuple, name: str) -> bool:
    if node[0] == 'var' and node[1] == name:
        return True
    return any(_contains_var(child, name) for child in _children(node))


def _fold_constant(node: tuple) -> Any:
    """常量折叠：仅数值字面量与一元/二元算术；无法折叠返回 None。"""

    tag = node[0]
    if tag == 'num':
        return node[1]
    if tag == 'un':
        value = _fold_constant(node[2])
        if value is None:
            return None
        return -value if node[1] == '-' else +value
    if tag == 'bin' and node[1] in ('+', '-', '*', '/'):
        left = _fold_constant(node[2])
        right = _fold_constant(node[3])
        if left is None or right is None:
            return None
        try:
            if node[1] == '+':
                return left + right
            if node[1] == '-':
                return left - right
            if node[1] == '*':
                return left * right
            return left / right if right != 0 else None
        except (TypeError, ZeroDivisionError):
            return None
    return None


# ── 白名单函数库 ─────────────────────────────────────────────────────

@dataclass(frozen=True)
class _FunctionSpec:
    arity: int
    window_index: int | None  # 窗口/偏移参数下标；None 表示无窗口参数
    min_window: int
    constant_window: bool = False  # REF/DELTA 偏移必须为静态非负整数常量


FUNCTIONS: dict[str, _FunctionSpec] = {
    'SMA': _FunctionSpec(2, 1, 1),
    'EMA': _FunctionSpec(2, 1, 1),
    'STD': _FunctionSpec(2, 1, 1),
    'MAX': _FunctionSpec(2, 1, 1),
    'MIN': _FunctionSpec(2, 1, 1),
    'REF': _FunctionSpec(2, 1, 0, constant_window=True),
    'DELTA': _FunctionSpec(2, 1, 1, constant_window=True),
    'RSI': _FunctionSpec(2, 1, 2),
    'ATR': _FunctionSpec(4, 3, 1),
    'ABS': _FunctionSpec(1, None, 0),
    'CLIP': _FunctionSpec(3, None, 0),
}


def _rolling_op(name: str):
    if name == 'SMA':
        return lambda series, n: series.rolling(n, min_periods=n).mean()
    if name == 'EMA':
        return lambda series, n: series.ewm(span=n, adjust=False, min_periods=n).mean()
    if name == 'STD':
        return lambda series, n: series.rolling(n, min_periods=n).std(ddof=1)
    if name == 'MAX':
        return lambda series, n: series.rolling(n, min_periods=n).max()
    return lambda series, n: series.rolling(n, min_periods=n).min()


def _rsi(series: pd.Series, n: int) -> pd.Series:
    """标准 Wilder RSI：alpha=1/n 的 ewm；预热期 NaN；avg_loss==0 记 100。"""

    delta = series.diff()
    gain = delta.where(delta > 0, 0.0)
    loss = -delta.where(delta < 0, 0.0)
    avg_gain = gain.ewm(alpha=1.0 / n, adjust=False, min_periods=n).mean()
    avg_loss = loss.ewm(alpha=1.0 / n, adjust=False, min_periods=n).mean()
    rs = avg_gain / avg_loss.replace(0.0, float('nan'))
    rsi = 100.0 - 100.0 / (1.0 + rs)
    return rsi.mask(avg_loss.notna() & avg_loss.eq(0.0), 100.0)


def _atr(high: pd.Series, low: pd.Series, close: pd.Series, n: int) -> pd.Series:
    import pandas as pd

    prev_close = close.shift(1)
    true_range = pd.concat(
        [high - low, (high - prev_close).abs(), (low - prev_close).abs()], axis=1
    ).max(axis=1)
    return true_range.rolling(n, min_periods=n).mean()


def _call_function(name: str, args: list) -> Any:
    import pandas as pd

    spec = FUNCTIONS[name]
    if len(args) != spec.arity:
        raise DslAuditError(f'函数 {name} 需要 {spec.arity} 个参数')
    window = None
    if spec.window_index is not None:
        window = _resolve_window(args[spec.window_index], name, spec)
        args = [value for index, value in enumerate(args) if index != spec.window_index]
    if name == 'REF':
        return args[0].shift(int(window))
    if name == 'DELTA':
        return args[0] - args[0].shift(int(window))
    if name == 'RSI':
        return _rsi(args[0], int(window))
    if name == 'ATR':
        return _atr(args[0], args[1], args[2], int(window))
    if name == 'ABS':
        return args[0].abs() if isinstance(args[0], pd.Series) else abs(args[0])
    if name == 'CLIP':
        return args[0].clip(lower=args[1], upper=args[2]) if isinstance(args[0], pd.Series) else min(max(args[0], args[1]), args[2])
    return _rolling_op(name)(args[0], int(window))


def _resolve_window(value: Any, name: str, spec: _FunctionSpec) -> int:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise DslAuditError(f'函数 {name} 的窗口必须为整数')
    if isinstance(value, float):
        if not math.isfinite(value) or not float(value).is_integer():
            raise DslAuditError(f'函数 {name} 的窗口必须为整数')
        value = int(value)
    if value < spec.min_window:
        raise DslAuditError(f'函数 {name} 的窗口不能小于 {spec.min_window}')
    return int(value)


# ── 求值 ─────────────────────────────────────────────────────────────

def _scalar_condition(value: Any) -> bool:
    if value is None:
        return False
    if isinstance(value, bool):
        return value
    if isinstance(value, (int, float)):
        if isinstance(value, float) and math.isnan(value):
            return False
        return value != 0
    return bool(value)


def _as_condition(value: Any) -> Any:
    """转布尔条件：NaN 一律 False，绝不把预热期 NaN 折叠为持仓。"""

    import pandas as pd

    if isinstance(value, pd.Series):
        if pd.api.types.is_bool_dtype(value.dtype):
            return value
        if pd.api.types.is_numeric_dtype(value.dtype):
            return value.notna() & value.ne(0)
        return value.map(_scalar_condition).astype(bool)
    return _scalar_condition(value)


def _negate_condition(value: Any) -> Any:
    import pandas as pd

    condition = _as_condition(value)
    if isinstance(condition, pd.Series):
        return ~condition
    return not condition


def _binop(op: str, left: Any, right: Any) -> Any:
    import pandas as pd

    if op == 'and' or op == 'or':
        left_cond = _as_condition(left)
        right_cond = _as_condition(right)
        if isinstance(left_cond, pd.Series) or isinstance(right_cond, pd.Series):
            return (left_cond & right_cond) if op == 'and' else (left_cond | right_cond)
        return (left_cond and right_cond) if op == 'and' else (left_cond or right_cond)
    if op in ('+', '-', '*', '/'):
        if op == '/' and not isinstance(left, pd.Series) and not isinstance(right, pd.Series):
            if right == 0:
                return float('nan')  # 标量除零 → NaN（条件语境按 False 处理）
        try:
            if op == '+':
                return left + right
            if op == '-':
                return left - right
            if op == '*':
                return left * right
            return left / right
        except ZeroDivisionError:  # pragma: no cover - Series 分支由 pandas 产生 inf
            return float('nan')
    if op in ('>', '>=', '<', '<=', '==', '!='):
        return {'>': lambda a, b: a > b, '>=': lambda a, b: a >= b,
                '<': lambda a, b: a < b, '<=': lambda a, b: a <= b,
                '==': lambda a, b: a == b, '!=': lambda a, b: a != b}[op](left, right)
    raise DslAuditError(f'内部错误：不支持的运算符 {op}')  # pragma: no cover


def _evaluate(node: tuple, env: dict) -> Any:
    tag = node[0]
    if tag == 'num':
        return node[1]
    if tag == 'param':
        key = '$' + node[1]
        if key not in env:
            raise DslAuditError(f'内部错误：缺少参数 {node[1]}')  # pragma: no cover
        return env[key]
    if tag == 'var':
        if node[1] not in env:
            raise DslAuditError(f'内部错误：缺少标识符 {node[1]}')  # pragma: no cover
        return env[node[1]]
    if tag == 'call':
        return _call_function(node[1], [_evaluate(child, env) for child in node[2]])
    if tag == 'bin':
        return _binop(node[1], _evaluate(node[2], env), _evaluate(node[3], env))
    if tag == 'un':
        value = _evaluate(node[2], env)
        return -value if node[1] == '-' else +value
    if tag == 'not':
        return _negate_condition(_evaluate(node[1], env))
    raise DslAuditError('内部错误：未知 AST 节点')  # pragma: no cover


# ── 静态审计 ─────────────────────────────────────────────────────────

@dataclass(frozen=True)
class AuditedProgram:
    package_id: str
    entry: tuple
    exit: tuple | None  # None → 运行期按 NOT(entry) 处理
    indicators: dict
    order: list
    uses_path_vars: bool
    fields_used: frozenset
    param_names: frozenset
    entry_source: str
    exit_source: str | None

    def validate_window_params(self, params: dict) -> None:
        """用求值器的窗口约束检查一组已规范化参数，无需行情。"""
        pending = [self.entry, *self.indicators.values()]
        if self.exit is not None:
            pending.append(self.exit)
        while pending:
            node = pending.pop()
            pending.extend(_children(node))
            if node[0] != 'call':
                continue
            name = node[1]
            spec = FUNCTIONS[name]
            if spec.window_index is not None:
                window = node[2][spec.window_index]
                if window[0] == 'param':
                    key = window[1]
                    _resolve_window(params[key], f'{name}(${key})', spec)


class Tier1DslAuditor:
    """ir_spec 静态安全审计：结构、白名单算子、未来函数、循环依赖与资源上限。"""

    def audit(self, manifest: dict) -> AuditedProgram | None:
        if not isinstance(manifest, dict):
            raise DslAuditError('manifest 必须为对象')
        if manifest.get('tier') != TIER1_DECLARATIVE:
            raise UnsupportedTierError(f'当前版本仅审计 tier1_declarative，收到 {manifest.get("tier")!r}')
        ir_spec = manifest.get('ir_spec')
        if ir_spec is None:
            if manifest.get('legacy_kind'):
                return None  # 内置 legacy 包为受信内置代码，无 IR 可审计
            raise DslAuditError('tier1_declarative 缺少 ir_spec')
        if not isinstance(ir_spec, dict):
            raise DslAuditError('ir_spec 必须为对象')
        indicators = ir_spec.get('indicators')
        entry_source = ir_spec.get('entry')
        exit_source = ir_spec.get('exit')
        if not isinstance(indicators, dict) or len(indicators) > 32:
            raise DslAuditError('ir_spec.indicators 必须为最多 32 项的对象')
        if not isinstance(entry_source, str) or not entry_source.strip():
            raise DslAuditError('ir_spec.entry 必须为非空表达式')
        if exit_source is not None and not isinstance(exit_source, str):
            raise DslAuditError('ir_spec.exit 必须为字符串或省略')
        if ir_spec.get('timing') != TIMING_CLOSE_NEXT_OPEN:
            raise DslAuditError(f'ir_spec.timing 必须为 {TIMING_CLOSE_NEXT_OPEN}')
        params_schema = manifest.get('params_schema') or {}
        properties = params_schema.get('properties') if isinstance(params_schema, dict) else None
        if not isinstance(properties, dict):
            raise DslAuditError('params_schema.properties 无效')

        indicator_names = set(indicators)
        reserved = set(FIELD_NAMES) | set(PATH_VARS) | set(KEYWORDS) | set(FUNCTIONS)
        for name in indicator_names:
            if not isinstance(name, str) or not re.match(r'^[A-Za-z_][A-Za-z0-9_]*$', name):
                raise DslAuditError(f'指标名无效：{name!r}')
            if name in reserved:
                raise DslAuditError(f'指标名 {name} 与保留标识符冲突')
            if not isinstance(indicators[name], str) or not indicators[name].strip():
                raise DslAuditError(f'指标 {name} 的表达式不能为空')

        indicator_asts = {}
        for name, expr in indicators.items():
            ast = parse_expression(expr, label=f'指标 {name}')
            self._check_limits(ast, f'指标 {name}')
            self._check_expression(ast, indicator_names, properties, context='indicator')
            indicator_asts[name] = ast
        entry_ast = parse_expression(entry_source, label='entry')
        self._check_limits(entry_ast, 'entry')
        self._check_expression(entry_ast, indicator_names, properties, context='entry')
        exit_ast = None
        if isinstance(exit_source, str) and exit_source.strip():
            exit_ast = parse_expression(exit_source, label='exit')
            self._check_limits(exit_ast, 'exit')
            self._check_expression(exit_ast, indicator_names, properties, context='exit')

        order = self._topological_order(indicator_names, indicator_asts)
        all_asts = [*indicator_asts.values(), entry_ast] + ([exit_ast] if exit_ast else [])
        fields_used: set = set()
        param_names: set = set()
        for ast in all_asts:
            vars_used: set = set()
            _collect(ast, 'var', vars_used)
            fields_used |= vars_used & set(FIELD_NAMES)
            params_used: set = set()
            _collect(ast, 'param', params_used)
            param_names |= params_used
        uses_path_vars = bool(exit_ast) and any(_contains_var(exit_ast, name) for name in PATH_VARS)
        return AuditedProgram(
            package_id=manifest.get('package_id', ''),
            entry=entry_ast, exit=exit_ast, indicators=indicator_asts, order=order,
            uses_path_vars=uses_path_vars, fields_used=frozenset(fields_used),
            param_names=frozenset(param_names),
            entry_source=entry_source,
            exit_source=exit_source if isinstance(exit_source, str) and exit_source.strip() else None,
        )

    def _check_limits(self, ast: tuple, label: str) -> None:
        depth, count = _ast_stats(ast)
        if depth > _MAX_AST_DEPTH:
            raise DslAuditError(f'{label} 的 AST 深度超过 {_MAX_AST_DEPTH}')
        if count > _MAX_AST_NODES:
            raise DslAuditError(f'{label} 的 AST 节点数超过 {_MAX_AST_NODES}')

    def _check_expression(self, ast: tuple, indicator_names: set, properties: dict, *, context: str) -> None:
        allowed = set(FIELD_NAMES) | set(indicator_names)
        if context == 'exit':
            allowed |= set(PATH_VARS)
        self._walk(ast, allowed, properties, context, indicator_names)

    def _walk(self, node: tuple, allowed: set, properties: dict, context: str, indicator_names: set) -> None:
        tag = node[0]
        if tag == 'var':
            if node[1] not in allowed:
                if node[1] in PATH_VARS:
                    raise DslAuditError('HIGH_SINCE_ENTRY/LOW_SINCE_ENTRY 仅允许在 exit 表达式中使用')
                raise DslAuditError(f'未知标识符 {node[1]}')
        elif tag == 'param':
            if node[1] not in properties:
                raise DslAuditError(f'参数 ${node[1]} 未在 params_schema 中定义')
        elif tag == 'call':
            name = node[1]
            if name not in FUNCTIONS:
                raise DslAuditError(f'未知函数 {name}')
            spec = FUNCTIONS[name]
            if len(node[2]) != spec.arity:
                raise DslAuditError(f'函数 {name} 需要 {spec.arity} 个参数，收到 {len(node[2])}')
            if spec.window_index is not None:
                self._check_window(node[2][spec.window_index], name, spec)
            if context == 'exit':
                for arg in node[2]:
                    if any(_contains_var(arg, path_var) for path_var in PATH_VARS):
                        raise DslAuditError('路径变量不能作为函数参数使用')
        for child in _children(node):
            self._walk(child, allowed, properties, context, indicator_names)

    def _check_window(self, window_node: tuple, name: str, spec: _FunctionSpec) -> None:
        if window_node[0] == 'param':
            if spec.constant_window:
                raise DslAuditError(f'{name} 的偏移必须为静态非负整数常量')
            return
        folded = _fold_constant(window_node)
        if folded is None:
            raise DslAuditError(f'{name} 的窗口必须为整数常量或参数引用')
        if isinstance(folded, bool) or not isinstance(folded, int):
            raise DslAuditError(f'{name} 的窗口必须为整数常量')
        if folded < 0:
            if spec.constant_window:
                raise DslAuditError(f'{name} 不允许负偏移（未来函数）', code='LOOKAHEAD_FORBIDDEN')
            raise DslAuditError(f'{name} 的窗口不能为负数')
        if folded < spec.min_window:
            raise DslAuditError(f'{name} 的窗口不能小于 {spec.min_window}')

    def _topological_order(self, indicator_names: set, indicator_asts: dict) -> list:
        deps = {name: set() for name in indicator_names}
        for name, ast in indicator_asts.items():
            vars_used: set = set()
            _collect(ast, 'var', vars_used)
            deps[name] = vars_used & indicator_names
        indegree = {name: len(deps[name]) for name in indicator_names}
        dependents: dict[str, list] = {name: [] for name in indicator_names}
        for name, needed in deps.items():
            for dependency in needed:
                dependents[dependency].append(name)
        ready = sorted(name for name in indicator_names if indegree[name] == 0)
        order: list[str] = []
        while ready:
            name = ready.pop(0)
            order.append(name)
            for dependent in dependents[name]:
                indegree[dependent] -= 1
                if indegree[dependent] == 0:
                    ready.append(dependent)
            ready.sort()
        if len(order) != len(indicator_names):
            cyclic = sorted(name for name in indicator_names if indegree[name] > 0)
            raise DslAuditError(f'指标依赖存在循环：{"、".join(cyclic)}', code='INDICATOR_CYCLE')
        return order


# ── 含路径变量的 exit 求值器（逐日状态机专用，路径无关子树只算一次）──

class _ExitEvaluator:
    def __init__(self, node: tuple, base_env: dict):
        self._root = node
        self._base_env = base_env
        self._cache: dict[int, Any] = {}
        self._path_ids: set[int] = set()
        self._mark(node)

    def _mark(self, node: tuple) -> bool:
        if node[0] == 'var':
            hit = node[1] in PATH_VARS
            if hit:
                self._path_ids.add(id(node))
            return hit
        if node[0] in ('num', 'param'):
            return False
        has = False
        for child in _children(node):
            if self._mark(child):
                has = True
        if has:
            self._path_ids.add(id(node))
        return has

    def evaluate_at(self, t: int, path_env: dict) -> bool:
        import pandas as pd

        value = self._evaluate(self._root, path_env)
        condition = _as_condition(value)
        if isinstance(condition, pd.Series):
            return bool(condition.iloc[t])
        return bool(condition)

    def _evaluate(self, node: tuple, path_env: dict) -> Any:
        key = id(node)
        if key in self._cache:
            return self._cache[key]
        env = dict(self._base_env)
        env.update(path_env)
        tag = node[0]
        if tag == 'num':
            value = node[1]
        elif tag == 'param':
            value = env['$' + node[1]]
        elif tag == 'var':
            value = env[node[1]]
        elif tag == 'call':
            value = _call_function(node[1], [self._evaluate(child, path_env) for child in node[2]])
        elif tag == 'bin':
            value = _binop(node[1], self._evaluate(node[2], path_env), self._evaluate(node[3], path_env))
        elif tag == 'un':
            value = self._evaluate(node[2], path_env)
            value = -value if node[1] == '-' else +value
        elif tag == 'not':
            value = _negate_condition(self._evaluate(node[1], path_env))
        else:
            raise DslAuditError('内部错误：未知 AST 节点')  # pragma: no cover
        if key not in self._path_ids:
            self._cache[key] = value
        return value


# ── Runner ───────────────────────────────────────────────────────────

class DeclarativeIRRunner:
    """Tier 1 声明式 IR Runner：审计 → 参数规范化 → 向量化指标 → 因果状态机。"""

    def run(self, df: Any, params: dict, manifest: dict) -> RunnerOutput:
        import numpy as np
        import pandas as pd

        program = Tier1DslAuditor().audit(manifest)
        if program is None:  # pragma: no cover - RunnerRegistry 已分流
            raise DslAuditError('该 manifest 无 ir_spec，不能由 DeclarativeIRRunner 执行')
        normalized = validate_params(manifest.get('params_schema') or {}, params)
        if not isinstance(df, pd.DataFrame):
            raise DslAuditError('df 必须为 pandas DataFrame')
        for column in sorted(program.fields_used):
            if column not in df.columns:
                raise DslAuditError(f'缺少数据列：{column}')
        if program.uses_path_vars and ('high' not in df.columns or 'low' not in df.columns):
            raise DslAuditError('使用 HIGH_SINCE_ENTRY/LOW_SINCE_ENTRY 需要 high/low 数据列')
        env: dict[str, Any] = {}
        for column in sorted(program.fields_used):
            env[column] = pd.to_numeric(df[column], errors='coerce')
        for name, value in normalized.items():
            env['$' + name] = value
        for name in program.order:
            env[name] = _evaluate(program.indicators[name], env)
        n = len(df)
        entry_condition = _as_condition(_evaluate(program.entry, env))
        entry_values = entry_condition.to_numpy() if isinstance(entry_condition, pd.Series) else np.full(n, bool(entry_condition))
        signals = [0] * n
        if not program.uses_path_vars:
            exit_ast = program.exit if program.exit is not None else ('not', program.entry)
            exit_condition = _as_condition(_evaluate(exit_ast, env))
            exit_values = exit_condition.to_numpy() if isinstance(exit_condition, pd.Series) else np.full(n, bool(exit_condition))
            position = 0
            for t in range(n):
                if position == 0:
                    position = 1 if entry_values[t] else 0
                else:
                    position = 0 if exit_values[t] else 1
                signals[t] = position
        else:
            evaluator = _ExitEvaluator(program.exit, env)
            highs = pd.to_numeric(df['high'], errors='coerce').to_numpy()
            lows = pd.to_numeric(df['low'], errors='coerce').to_numpy()
            position = 0
            high_since = float('nan')
            low_since = float('nan')
            for t in range(n):
                if position == 0:
                    if entry_values[t]:
                        position = 1
                        high_since = float(highs[t])
                        low_since = float(lows[t])
                else:
                    high_value = float(highs[t])
                    low_value = float(lows[t])
                    if high_value == high_value and (high_since != high_since or high_value > high_since):
                        high_since = high_value
                    if low_value == low_value and (low_since != low_since or low_value < low_since):
                        low_since = low_value
                    exit_true = evaluator.evaluate_at(t, {'HIGH_SINCE_ENTRY': high_since, 'LOW_SINCE_ENTRY': low_since})
                    if exit_true:
                        position = 0
                signals[t] = position
        diagnostics = {
            'runner': 'tier1_declarative',
            'package_id': manifest.get('package_id'),
            'version': manifest.get('version'),
            'bars': n,
            'params': dict(normalized),
            'indicators': list(program.order),
            'entry': program.entry_source,
            'exit': program.exit_source or 'NOT (entry)',
            'exit_mode': 'path_state' if program.uses_path_vars else 'stateless',
        }
        return RunnerOutput(signals=pd.Series(signals, index=df.index, dtype='int64'), target_weights=None, diagnostics=diagnostics)


class BuiltinLegacyRunner:
    """内置包 Runner：委托 legacy/strategies_01.py:signal_series，保持 100% 数值一致。"""

    def run(self, df: Any, params: dict, manifest: dict) -> RunnerOutput:
        from .builtins import PACKAGE_ID_TO_LEGACY_KIND

        package_id = manifest.get('package_id')
        kind = PACKAGE_ID_TO_LEGACY_KIND.get(package_id)
        if kind is None:
            raise DslAuditError(f'内置包 {package_id} 无对应 legacy 规则')
        from ..legacy.strategies import signal_series

        normalized = validate_params(manifest.get('params_schema') or {}, params)
        signals = signal_series(df, kind, normalized)
        diagnostics = {
            'runner': 'builtin_legacy',
            'package_id': package_id,
            'version': manifest.get('version'),
            'legacy_kind': kind,
            'bars': len(df),
            'params': dict(normalized),
        }
        return RunnerOutput(signals=signals, target_weights=None, diagnostics=diagnostics)


class RunnerRegistry:
    """按 manifest 分流 Runner；Tier 2/3 当前版本一律拒绝执行。"""

    def get_runner(self, manifest: dict):
        tier = manifest.get('tier') if isinstance(manifest, dict) else None
        if tier == TIER1_DECLARATIVE:
            if manifest.get('legacy_kind'):
                return BuiltinLegacyRunner()
            return DeclarativeIRRunner()
        if tier in (TIER2_PYTHON_SANDBOX, TIER3_EXTERNAL):
            raise UnsupportedTierError(f'当前版本暂不支持 {tier} 策略包')
        raise UnsupportedTierError(f'未知的策略层级：{tier!r}')