# 可组合策略结构化规则

用户用自然语言描述策略时，先保留原意，再把规则转换成 `kind: "composable"`。`rule` 是交给侧车执行的有界中间表示，不是由模型计算收益。无法确定的比较符、成交价、周期、证券范围或时间单位必须先澄清；确认页会显示程序生成的精确中文摘要。

所有比例都写小数：3%=`0.03`，10%=`0.10`，5%=`0.05`。“收益率低于5%退出”就是持仓收益率 `< 0.05`，不能擅自改成 `-0.05`。

`parameters` 可声明 0–16 个参数。完全固定且没有任何可调阈值的规则使用 `{}` 是合法的；窗口数直接写在 `rolling.window` 时不要为了让参数表非空而捏造无业务含义的可调参数。

## 固定外壳

```json
{
  "version": 1,
  "timeframe": "1d",
  "parameters": {
    "volume_growth": {"default": 1.0, "min": 0, "max": 10, "step": 0.1},
    "price_growth": {"default": 0.03, "min": 0, "max": 0.2, "step": 0.01},
    "target_return": {"default": 0.10, "min": 0, "max": 1, "step": 0.01},
    "exit_floor": {"default": 0.05, "min": 0, "max": 1, "step": 0.01},
    "max_bars": {"default": 30, "min": 1, "max": 250, "step": 1}
  },
  "signal": {},
  "exits": [],
  "execution": {
    "entry_fill": "next_open",
    "allow_fractional": true,
    "commission_bps": 0,
    "sell_tax_bps": 0,
    "slippage_bps": 0
  }
}
```

`timeframe` 可选 `1m/5m/15m/30m/60m/1d`。入场固定为信号 K 线完成后的下一根开盘。退出项 `fill` 可选 `next_open`（条件 K 线完成后的下一根开盘）或 `close`（条件成立当根收盘）；后者是明确的市场收盘成交假设，必须在确认前提及。退出项从上到下按优先级检查。

## 示例：放量上涨、次日开盘买入、持仓阈值退出

用户原句：“光伏板块中，成交量今日比昨日高100%，且今天收盘价较昨天上涨3%时，第二天开盘买入；持仓收益率超过10%卖出，低于5%卖出，最多持有30根日线。”

假设证券范围已由用户确认，则 `signal` 和 `exits` 可写为：

```json
{
  "signal": {
    "op": "all",
    "args": [
      {
        "op": "gt",
        "left": {"op": "change", "field": "volume", "lookback": 1},
        "right": {"op": "param", "name": "volume_growth"}
      },
      {
        "op": "gte",
        "left": {"op": "change", "field": "close", "lookback": 1},
        "right": {"op": "param", "name": "price_growth"}
      }
    ]
  },
  "exits": [
    {
      "id": "target",
      "when": {
        "op": "gt",
        "left": {"op": "position", "field": "return"},
        "right": {"op": "param", "name": "target_return"}
      },
      "fill": "next_open"
    },
    {
      "id": "floor",
      "when": {
        "op": "lt",
        "left": {"op": "position", "field": "return"},
        "right": {"op": "param", "name": "exit_floor"}
      },
      "fill": "next_open"
    },
    {
      "id": "time",
      "when": {
        "op": "gte",
        "left": {"op": "position", "field": "bars"},
        "right": {"op": "param", "name": "max_bars"}
      },
      "fill": "close"
    }
  ]
}
```

“高100%”若表示严格超过昨日成交量的一倍，使用 `gt` 和 `1.0`；若表示恰好为两倍则用 `eq`。上涨3%通常用“至少”`gte`，但精确措辞仍需在确认摘要中核对。“30天”必须说明自然日还是交易日；当前规则以 ETF/股票 K 线根数计，`1d` 的一根即一个交易日。

## 数值表达式

- `{"op":"field","field":"close"}`：当前 K 线的 `open/high/low/close/volume`。
- `{"op":"constant","value":0.03}`：常量。
- `{"op":"param","name":"price_growth"}`：必须在上方参数表中声明。
- `{"op":"change","field":"volume","lookback":1}`：当前值相对前 N 根值的变化率，不是百分点。
- `{"op":"change","field":"volume","lookback":1,"timeframe":"1d"}`：仅用于分钟 K 线叠加更高周期的已完成日线。盘中只使用前一完整交易日；15:00 最后一根完成后才纳入当日，绝不使用尚未完成的当日全天量。`lookback:1` 即“最新已完成日量较前一交易日变化率”；“高于前日75%”写 `gt 0.75`。不要用固定 8 根 30 分钟成交量滚动和冒充日量。
- `{"op":"rolling","fn":"mean","field":"close","window":20}`：完整窗口的 `mean/sum/min/max/std`；窗口不足时条件不成立。
- 布林带可由上述表达式组合：中轨是 `window:20` 的 `close mean`，标准差是 `window:20` 的 `close std`，上下轨分别为中轨加/减 `multiplier × std`；使用 `add/sub/mul`，不能另造未声明的指标名称。
- `{"op":"add","left":...,"right":...}`：二元 `add/sub/mul/div/max/min`。
- `{"op":"abs","arg":...}` 或 `{"op":"neg","arg":...}`：一元运算。
- `{"op":"position","field":"return"}`：仅在 `exits[].when` 可用，表示当前收盘价相对实际入场成交价的收益率；另有 `bars/entry_price/close`。

## 逻辑表达式

- `{"op":"all","args":[条件,...]}` 表示全部成立；`any` 表示任一成立；`not` 表示取反。
- 比较 `gt/gte/lt/lte/eq/neq` 各带 `left/right` 两个数值表达式。
- `cross_above/cross_below` 表示上一根不满足穿越方向、当前根满足；缺少两根完整数据时不触发。

规则最多 256 个表达式节点、嵌套 12 层；任何缺值条件均为不成立。程序不会把缺行情解释为价格不变。
