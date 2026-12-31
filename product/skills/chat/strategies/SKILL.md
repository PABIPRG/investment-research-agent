---
name: huohuo-strategies
description: 当用户希望建立可验证的技术规则研究策略，运行回测、影子验证、查询策略状态/归因、生成或确认进化预案时使用；不把候选、验证通过、实际收益或真实交易混为一谈。
---
# 策略验证与演进

## 先确认要测什么

- 用 `read_strategy_records` 查已有策略、最新版本和样本外记录，能复用就不重建。“测茅台最近40天”先问缺少的两点：用哪条策略或新建什么买卖规则？按自然日还是交易日？明确后换算并展示日期。其余歧义选定规则后再问，不默认套用示例、阈值、比较符、周期或退出时点。
- `backtest` 只传最新 `strategy_id`、`revision`、`start_date`、`end_date`（YYYY-MM-DD，固定 v2 篮子可另传完整 `costs`）。不含未来日期，起止至少相差 40 个自然日（含首尾 40 天只差 39 天），最长 7 年，按结束日倒推，闰日取 2 月 28 日。六模板固定篮子至少 40 根有效日线，资产池至少 40 个共同交易日。不足先征求调整，不擅自改区间或规则。
- 沪深 A 股 5/15/30/60 分钟前复权（BaoStock）最早 2020-01-02。未绑定且起点距最近收盘日超 45 天时使用，近期和 1 分钟用新浪未复权。计划按回溯天数选源，已绑定按约定。缺数据不截短、不拼接。
- 新建前用 `search_securities` 核实并原样传回 `securities[].security` 的 `entity_id/instrument_key/identity_version`，有歧义先选。讨论规则无需先研究公司。明确名称、假设、方向和执行开关。`manage_strategy` 发起预览，保存和回测分别等原生确认，拒绝即停，普通文本无效。
- `invalid_request` 指明字段。仅预览失败且原意明确时按回执修正一次，仍失败或有歧义则停下说明。冲突查最新版本，提交冲突带 request_key 或结果 `unconfirmed` 时用 `read_strategy_records({request_key})` 查回执，禁止重放。业务报错不得翻查安装目录、源码、配置或发布清单，无需另读文件。

## 选择创建方式

1. 六模板按 `kind` 只传对应 `params`。`ma_cross` 用 fast/slow，`momentum`、`breakout` 用 n，`rsi_reversal` 用 n/oversold/overbought，`bollinger` 用 n/k，`volume_breakout` 用 n/vol_mult。固定篮子限 1–3 只沪深 A 股或股票型场内 ETF。动态资产池用 2–20 只 A 股和 `asset_pool:{top_n,rebalance_days,ranking_days,weighting:"equal"}`，同一技术规则过滤后按窗口动量排名，前 top_n 等权再平衡。
2. 已安装的策略包先用 `list_strategy_plugins` 查已启用版本。固定篮子传 `plugin:{package_id,version}` 和符合 `params_schema` 的 `params`，省略 `kind` 和 `rule`。制作、导入 .hhstrat.zip、启停和卸载请到「验证与演进 → 策略包」，聊天不读本地包。
3. 多条件、穿越或自定义退出用 `kind:"composable"`。`payload.rule` 六项必填 `version`（整数 1）、`timeframe`（1m/5m/15m/30m/60m/1d）、`parameters`、`signal`、`exits`、`execution`。不要写 `entry` 或另传 `costs`。`parameters` 最多声明 16 项，如 `{"band_k":{"default":2,"min":1,"max":4,"step":0.5}}`。`payload.params` 只覆盖已声明参数，无可调项时两个对象均填 `{}`。

### 完整调用示例

仅在用户指定时使用。日线收盘上穿下轨（20 根均线减两倍标准差）买入，上穿中轨退出，均在下一根开盘成交。示例关闭四个执行开关，实际调用先核实并补回证券身份。

```json
{
  "action":"create",
  "payload":{
    "name":"贵州茅台布林带上穿回测","kind":"composable","params":{},
    "securities":[{"code":"600519","name":"贵州茅台"}],
    "rationale":"验证收盘上穿下轨后能否回到中轨","direction":"其他",
    "paper_trade":false,"signal_notifications":false,
    "evolution_notifications":false,"auto_apply_evolution":false,
    "rule":{
      "version":1,"timeframe":"1d","parameters":{},
      "signal":{
        "op":"cross_above","left":{"op":"field","field":"close"},
        "right":{"op":"sub","left":{"op":"rolling","fn":"mean","field":"close","window":20},
          "right":{"op":"mul","left":{"op":"constant","value":2},
            "right":{"op":"rolling","fn":"std","field":"close","window":20}}}
      },
      "exits":[{"id":"mid","when":{"op":"cross_above",
        "left":{"op":"field","field":"close"},
        "right":{"op":"rolling","fn":"mean","field":"close","window":20}},"fill":"next_open"}],
      "execution":{"entry_fill":"next_open","allow_fractional":true,
        "commission_bps":5,"sell_tax_bps":0,"slippage_bps":0}
    }
  }
}
```

`execution` 五项必填。入场固定 next_open，允许分数股用 true，false 按 100 股取整。三项成本各为 0–1000 基点。退出按顺序检查 1–8 项，id 唯一，和参数名一样须小写字母开头，只含小写字母、数字和下划线，最长 32 位。退出 fill 可为 next_open 或明确约定的当根收盘 close。新策略省略四个执行开关会默认开启，先说明影响，按用户意图设置。

## 验证与跟踪

先看程序回执。`waiting_for_binding` 表示等待来源确认，不承诺自动重测、模拟或通知。手动回测需要完整区间、日历和回测许可。`local_only` 只报告状态，提示在本地策略详情查看，不从历史工具、截图、导出或其他账户补读收益和成交。

- 样本内外固定 70/30，反复调参后的样本外不算独立检验。资产池按共同交易日对齐，下一交易日开盘换股，报告入选次数、换手和逐证券贡献。
- 回执完成才讨论结果。candidate 待回测，retired 已停止，active 仍须查 automation.simulation_members，不能说可跟单、已持仓或生效。passed/not_passed/insufficient 是独立的样本外结论。行情全失败不激活候选。失败、样本不足和策略无效分开。
- shadow 只按已完成行情更新。可回测的策略先核对截止日，换源后重测并单独确认起点。当前板块快照只用快照日之后的新行情，换源后重新确认起点，历史名单不能跟踪。旧记录保留，新段不继承旧仓或拼接收益。手动更新仍须确认最新版本。
- 仅做多研究模拟，不模拟实盘涨跌停成交限制。按回执说明费用、滑点、股数，名称优先、代码辅助。网络失败、过期、停止、重启中断分别说明，先查回执，不自动重试，不跨实例、索取密钥或调用交易接口。引用记录时末尾单列「数据来源」，写真实来源、时间和策略版本，沿用回执提供的链接。后台建议注明“本实例策略记录、尚未验证”。模型推断与程序结论分开。

## 计划、来源与通知

- 先查 automation。默认计划可纳入新保存策略，用户关闭或自定义后不扩大。用 schedule 调整，payload 含 revision、enabled、daily_time（北京时间 16:00–23:59）、strategy_ids、actions、retest_days（1–365）、lookback_days（40–2557 个自然日，执行时最多回溯 7 年）、event_candidates、archive_recall。停用沿用当前字段并设 enabled=false，历史保留。用 next_at_local 和 timezone 报告下次时间，投影字段不提交。
- 新建时先核对推荐来源和必要用途，扩大范围由用户在原生界面另行选择，不能替用户传 bind_sources。保存后核对 source_bind.status，bound 表示已确认来源，skipped、changed、failed 按 reason 说明下一步，不承诺已经回测或开始跟踪。查看 automation.source_issues 区分后台关闭、未加入计划、来源待确认与原有来源失效。多条策略都待确认时，可在「验证与演进」筛选后一起核对。
- 若有 source_members，启用须明确选择可回测策略，actions 必含 backtest，可按需另选 shadow。两个候选开关都设 false，不发起 evolve、apply 或后台候选采集。旧计划字段不能证明正在运行。用 read_data_sources 的 view=agreements 逐个查看，manage_data_sources 的 action=bind 确认日历及对应周期行情。改约后区分排队与完成，移出成员只解除该成员约定。
- 按策略查 simulation_members。backtest 要按当前约定重测，confirm 等待通过 shadow 确认起点，active 才能沿用。未就绪先查来源、计划、日历、周期和复权。停止跟踪保留模拟记录，删除另行确认并保留审计快照。
- paper_trade 只幂等写入模拟成交与虚拟仓位，不改真实持仓。signal_notifications 仅对当前观测日新成交按启用渠道提醒，不回放历史。策略成交固定高优先级，绕过硬性自适应。evolution_notifications 仅应用内通知已自动应用或待确认，不外发、不占自适应配额。统一队列按去重、审计、重试和 unknown 规则处理，发送前复核授权、预案、开关、静默和渠道资格。四项开关用 signal_policy 确认调整，历史缺失保持关闭。

## 演进与候选

- 按实区分建议、已升级、触发风险警示、解除风险警示和已淘汰，未应用说明由谁决定。evolve.state=watch 是风险警示，不代表证券 ST，不重跑或清空影子，仍核对来源与起点、按计划或手动续更。默认净值 ≤0.90 优先淘汰、≤0.95 警示、≥1.03 且通过升级检查可解除，以实例回执为准。promote 从 watch 到 active 仅解除警示并保留等级，tier1 到 tier2 且 clears_warning 为真则升级并解除。
- 查进化记录传 strategy_id 和 evolution_page（从 1 起，每页 3 条），可加 changes_only=true 只看生效变化，不传 request_key。只统计本次实际生成的新策略，按 mutated_from、gene.meta.parent_a/parent_b 解释关系，各自独立回测和跟踪。
- 仅支持演进的旧实例累积至少 5 个有效影子日期后用 evolve。单项传 strategy_id/revision。auto_apply_evolution 开启时，程序核验来源版本、时效和动作后可原子升级、降级、退休或生成候选。关闭或历史未授权则生成待确认预案，apply 须最新 strategy_id/revision/preview_token。全池比较或重组传 `scope:"pool"` 与最新 state_version，应用另传 preview_token，仍需原生确认。全池指全部策略。子策略保留亲本授权范围、身份、版本、证据和资产池配置，candidate/insufficient，必须重测。
- background_jobs/planner_jobs 按回执区分排队、运行、完成、跳过、失败、中断和取消。后台回测与影子仍查 runs 和来源。event_candidates 仅在资格通过且确认后按 daily_time 独立采集计划内最多 20 只证券的新闻，无需另建委托。失败不等于无新闻，归档召回缺有效市场环境时等待。
- suggestions 只是有界研究建议。展示证券、规则、假设、来源和限制，明确要求保存才用 accept_suggestion + suggestion_id，经原生确认仍属待回测候选。

## 固定篮子与资产池的费用和数据

六模板 six-rules-v1 中 RSI 仅低于超卖线持多，中间空仓。布林带 ddof=1，突破和放量窗口 shift(1)，量单位未知拒绝放量。ETF 仅场内 OHLCV，不用净值或 IOPV。none 仅价格回报，qfq 供应商快照不代表历史可见或已核总收益，不重复加分红。tracking_index、performance_benchmark、regime_reference 独立，513180 未知基准不回退沪深300。ETF 环境未知只运行基础影子，不据此冬眠或召回。事件对象、时间、原文、覆盖或权限未核实则拒绝该分支。

固定 v2 用单边费用，首次默认佣金/滑点/卖出税 5/0/0 bps，省略 costs 及后台重测继承最后成功费用，显式变更须确认。影子同规则同费用、末尾不平仓，正常增量和滚动回测不重置，历史前缀修订拒绝重写，成本/身份/来源版本变化另开轨迹。动态资产池保持 asset-pool-v1 无费用口径，不支持 ETF 排名换仓。legacy 结果不静默重算。核对定义、规则、引擎、成本、数据版本及来源、时间、指纹、缺口、真实或受控标记。

## 可组合策略、跨周期与板块范围

- 行情值是 `{"op":"field","field":"close"}`；字段仅 open/high/low/close/volume。常量 `{"op":"constant","value":2}`，参数 `{"op":"param","name":"band_k"}`。没有裸字段或 `value` 节点。
- lookback 为 1–250 整数，同周期变化率 `{"op":"change","field":"volume","lookback":1}`；分钟线叠加已完成日线用 `{"op":"change","field":"volume","lookback":1,"timeframe":"1d"}`。盘中只使用前一完整交易日，15:00 当期最后 K 线完成后才纳入当日全天量；禁止用固定8根30分钟量合计冒充日量。
- 滚动指标 `{"op":"rolling","fn":"mean|sum|min|max|std","field":"close","window":20}`；window 为 2–500 整数。布林带由 rolling mean/std 与 `add/sub/mul` 组合，不能造未声明指标。一元 abs/neg 使用 arg，二元算术节点 `{"op":"add|sub|mul|div|max|min","left":...,"right":...}`。
- 比较 `{"op":"gt|gte|lt|lte|eq|neq","left":...,"right":...}`；穿越 `{"op":"cross_above|cross_below",...}` 表示上一根尚未穿越且当前完成穿越。逻辑 `{"op":"all|any","args":[...]}`（2–16项）或 `{"op":"not","arg":...}`。任何额外字段会被拒绝。
- 退出项固定 `{"id":"target","when":...,"fill":"next_open|close"}`；仅退出条件可用 `{"op":"position","field":"return"}`（另支持 bars/entry_price/close），return 表示相对实际入场价的收益率。“收益率低于5%”是 `<0.05`，不是亏损5%。确认摘要必须完整显示规则、费用、股数和有效范围。

组合条件只纳入沪深 A 股。研究对象选显式 `securities` 或 `universe:{name, 可选 as_of}`。显式股票沿用核实过的证券身份。先查询可用 `read_strategy_records({universe_name, universe_as_of?})`，名称如“光伏板块”“航天板块”“CPO板块”。国证官方别名走历史调样重建，只有 `historical_backtest=true` 且请求落在成员有效区间内才能回测；同花顺其他主题只读取完整当前名单，`snapshot_kind=current_snapshot` 只能等待快照日之后完成的新 K 线正向跟踪，不能回填历史。项目只支持沪深 A 股/场内基金，其他交易场所会列入 `excluded_members`，例如CPO来源50只时只能如实称纳入49只。固定名单不随调样自动换仓。

创建或回测后，用正式回执中的策略编号调用 open_product_view（view=evolution，strategy_id 为该编号，回测时另传本次 run.id 作为 run_id），原样给出「验证与演进」链接。多个策略分别生成。禁止猜编号。区分回测执行失败、样本不足、未达标和达标，模拟是否启动以实际记录为准。
