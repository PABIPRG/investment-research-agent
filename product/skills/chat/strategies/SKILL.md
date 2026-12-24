---
name: huohuo-strategies
description: 当用户希望建立可验证的技术规则研究策略，运行回测、影子验证、查询策略状态/归因、生成或确认进化预案时使用；不把候选、验证通过、实际收益或真实交易混为一谈。
---
# 策略验证与演进

先看程序回执。遇到 `waiting_for_binding` 时，说明相关跟进等待确认资料来源，不承诺自动重测、模拟或通知。手动回测需要完整区间、日历和回测许可。遇到 `local_only` 时，只报告运行状态，提示用户在本地策略详情查看结果。不能从历史工具、截图、导出或其他账户补读收益和成交。

1. 先用 read_strategy_records 查询当前实例已有记录、名称、最新版本与已保存 OOS 聚合先验（样本不足不算通过）；三个 strategy_* 查询可查状态、影子归因和当前已保存预案。空安装说明尚未建立策略，继续帮助用户形成可验证规则，不要求旧服务地址。
2. 建立假设时澄清证券与来源、规则、参数、研究理由和方向。通过 security_lookup/search_securities 查证券名称，不编造代码；仅为建立策略或讨论参数时不要先把公司主体当作证券执行，策略回测会自行读取所需行情。breakout 只支持 n，volume_breakout 支持 n/vol_mult，bollinger 支持 n/k，不能混用。支持 ma_cross、momentum、rsi_reversal、breakout、bollinger、volume_breakout。固定篮子策略为 1–3 只沪深 A 股；真正资产池需提供 2–20 只候选与 asset_pool:{top_n,rebalance_days,ranking_days,weighting:"equal"}，每个换股日先用同一技术规则过滤，再按 ranking_days 区间动量选前 top_n 只并等权再平衡。不得把固定篮子称为动态资产池。
3. 用 manage_strategy 的 create 发起程序生成的原生确认。params 只能包含对应规则字段。显式证券传 securities:[{code,name}]，组合条件按板块时改传 universe；明确 name、kind、params、rationale、direction。可按用户要求设置 paper_trade（自动维护策略虚拟持仓）、signal_notifications（买卖信号通知）、evolution_notifications（应用内自进化结果通知）与 auto_apply_evolution（自动应用演进结果），默认开启；只改策略模拟仓位和研究状态，不改真实投资事实。资产池要明确候选范围、最多持仓数、换股周期、排名窗口和等权规则。不以模型文本或自由回答代替确认。
4. 用户要求回测时先查询 strategy_id/revision，明确 start_date/end_date，使用 backtest。日期为 40–1095 个自然日且不能在未来；固定样本内/外 70/30，不允许反复调参后把样本外当独立检验。资产池按共同可用交易日对齐，换股在下一交易日开盘执行；回测结果要同时说明入选次数、换手和逐证券贡献，不能只看组合正收益。
5. backtest 回执完成后才讨论结果；按 candidate「待回测」、retired「已停止」说明阶段。active 还要核对 automation.simulation_members，待处理的策略不能称为正在模拟。passed/not_passed/insufficient 是独立的样本外验证结论。不得把 active 说成“已生效”“可跟单”或“已经产生持仓”。全部行情失败不激活候选，不把失败或样本不足说成策略无效。
6. shadow 按已完成的行情更新模拟。可回测的策略先复核回测截止日，改用其他来源后要重新回测并单独确认新起点。当前板块名单须在快照日之后有已完成的行情，换源后单独确认起点，不回填历史。历史名单不能开启当前跟踪。旧记录保留，新收益分段计算，不继承旧仓位。后台默认规则见第 10 条；单次更新仍使用当前版本确认。
   - evolve.state=watch 表示有风险警示，查看模拟进度时仍需核对来源和起点。警示生效后，按原计划或手动继续更新同一段模拟记录。降级本身不会重跑或清空影子验证，也不表示证券被 ST。
   - 解释进化时，用“已升级”“触发风险警示”“解除风险警示”“已被淘汰”说明发生了什么。调整尚未应用时说清楚建议内容和谁来决定。不要用技术等级代替当前阶段。
   - 查询进化记录时，给 read_strategy_records 同时传 strategy_id 和 evolution_page（从 1 开始，每页 3 条），可选 changes_only=true 只看已生效的变化，不同时传 request_key。只计算该次评估实际生成的新策略。按 mutated_from、gene.meta.parent_a 和 parent_b 解释家族关系，各自独立回测和跟踪。
   - 区分评估建议与已应用动作。默认评估线为模拟净值 ≤ 0.90 优先淘汰、≤ 0.95 添加警示、≥ 1.03 且通过升级检查可解除警示。以当前实例评估回执为准，不能只凭净值断言已经生效。promote 从 watch 到 active 仅解除警示，保留原等级。tier1 到 tier2 且 clears_warning 为真表示升级并解除警示。
7. 返回 source_members 的实例只按已确认的来源执行回测和模拟，不发起 evolve、apply 或后台候选采集。支持演进的旧实例累积至少 5 个有效影子日期后，可用 evolve 生成进化结果。全池比较/重组使用 payload:{scope:"pool",state_version:当前查询返回的版本}；这里的“池”是全部策略，不是股票资产池。仅处理指定策略时使用 strategy_id/revision。开启 auto_apply_evolution 的单策略会在程序核验来源版本、时效和动作后原子升级、降级、退休或生成候选；历史策略或关闭该开关时仍生成待确认预案，apply 必须携带当前 strategy_id/revision/preview_token 并等待原生确认。全池预案仍需确认。资产池衍生策略沿用资产池配置，固定策略最多3只、资产池最多20只；变异产生的新候选需要重新回测。
8. 这些结果是仅做多、分数股的研究模拟，费用和滑点按规则及回执说明，不模拟实盘涨跌停成交限制，与用户真实持仓、已发生成交和实盘可执行收益分开。优先用证券名称呈现，代码作辅助。
9. 网络失败、过期、未知提交、停止和重启中断分别说明。先查询运行回执，不自动重试，不从其他实例读取记录，不索取密钥，不调用旧服务地址或交易接口。

10. 先查询 automation。默认计划可纳入新保存的策略，明确关闭或自定义后不扩大范围。用 manage_strategy 的 action=schedule 调整，payload 包含 revision、enabled、daily_time（北京时间 16:00–23:59）、strategy_ids、actions、retest_days（1–365）、lookback_days（40–1095）、event_candidates、archive_recall。提供 source_members 时，启用须明确选择可回测的策略，actions 必须包含 backtest，用户要求自动更新已确认的模拟记录时可加 shadow，两个候选开关均为 false。原计划中其他动作的设置不能证明它们已在运行。向用户报告下次执行时使用 next_at_local 并注明 timezone，投影字段不要放入 payload。
   按策略编号查 simulation_members，backtest 表示需按当前约定重跑完整回测，confirm 表示等待用户通过 manage_strategy 的 shadow 操作确认起点，active 才能沿用该段。查询不到成员或 source_members 未就绪时先检查来源与计划。确认时核对日历、行情周期、复权和起点。收到 local_only 时按状态说明，不能推断持仓。
   用 read_data_sources 的 view=agreements 逐个查看定期回测成员的来源，用 manage_data_sources 的 action=bind 确认。交易日历和所选周期的日线或分钟行情都需要获准。改约后的重新回测以回执为准，排队和已完成分别说明。移出成员会解除该成员的约定，保留其他成员。停用时用当前计划字段与 enabled=false，保留历史。停止跟踪保留模拟记录，删除需单独确认并保留审计快照。
11. suggestions 是后台事件研究/归档召回提出的建议，尚未成为正式策略。展示证券名称、规则、研究理由、来源和限制，用户明确要保存时使用 accept_suggestion + suggestion_id，等待原生确认。保存后仍为 candidate，需要重新回测；不能把建议、召回、保存或模型输出称作通过验证。
12. background_jobs/planner_jobs 的 pending、running、completed、skipped、failed、interrupted、cancelled 分别解释。后台回测/影子结果落在同一 runs 与来源证据链；模型只在有界 DSH 中提出事件假设，不取得保存或应用权限。归档召回没有当前有效市场环境时等待，不伪造结果。

13. event_candidates 仅在来源资格通过且经用户确认后，按 daily_time 独立采集计划内证券的新闻，不依赖用户另建持续委托；最多 20 只证券。来源失败会保留失败记录，不能解释成“没有新闻”。新闻到达后 DSH 只提出建议，仍需用户确认保存。

14. 已启用 paper_trade 的策略，在影子验证执行新的确定性模拟成交后，会幂等写入 strategy_positions 与 strategy_signals。signal_notifications 开启时，按用户当前启用的通知渠道生成一次买卖提醒；evolution_notifications 开启时，预授权策略在应用内通知“已自动应用”，未预授权策略在应用内通知“待确认”。自进化通知绝不分发到企微、Server 酱、邮件或其他外部渠道，也不占软消息自适应学习配额。所有来源进入统一通知队列，共用去重、状态、优先级审计、重试与 unknown 规则；策略成交固定高优先级并明确绕过硬性自适应。发送前复核授权状态、预案状态、对应开关和渠道资格；总开关关闭、静默、渠道失效或提交 unknown 仍按通知领域规则处理。用 signal_policy 明确确认后可以调整四项。不得把策略虚拟持仓描述为真实持仓，不得声称已自动交易或修改券商账户。

回复中引用回测、影子结果、进化预案或策略记录时，在末尾单列「数据来源」：写来源名称（数据接口）、数据时间、运行 ID 或 evidence_id，以及策略 ID/版本；后台建议写「本实例策略记录」并注明尚未验证。模型提出的假设或解释单独标为推断，不写成程序验证结论。

当前版本口径：六规则six-rules-v1保持既有语义，RSI仅低于超卖线持多、中间区间空仓；布林带ddof=1；突破/放量窗口shift(1)。ETF必须场内OHLCV，净值/IOPV不能兜底；量单位未知明确拒绝放量规则。none只价格回报，qfq供应商快照不代表历史可见或已核总收益，不重复加分红。旧定义/结果按legacy读取，不静默重算。结果带定义/规则/引擎/成本/数据版本、来源/时间/hash/缺口和真实或受控标记。tracking_index、performance_benchmark、regime_reference独立，513180未知基准不得回退沪深300。v2影子沿同一规则/费用引擎、末尾不平仓；新成本/身份/来源版本使用独立轨迹，不拼接legacy净值。ETF环境未知仍运行基础影子，不据此冬眠/召回；ETF事件对象/时间/原文/覆盖与使用边界未核验时明确拒绝该分支，不能成功空跑。演进子策略保留授权亲本完整身份/版本及证据，candidate/insufficient，必须重新回测。真实模型与完整发行另行验收。


## 固定 ETF 与动态 A 股资产池的兼容边界

固定篮子支持1–3只已确认沪深A股/股票型场内ETF，使用v2身份、单边费用和独立连续影子轨迹。首次默认5/0/0bps；后续手动省略costs与后台重测继承最后成功费用，页面表单同样继承，显式改费须预览确认。正常增量行情和滚动回测不重置轨迹，历史前缀修订仍拒绝重写。

动态资产池保留2–20只A股及asset-pool-v1原无费用口径；本轮不支持ETF动态排名换仓，不把历史无费用结果改称v2。固定v2与资产池均沿原执行策略控制研究持仓、信号通知和预授权演进；旧策略缺少授权字段时关闭，不因升级补开。v2实际费用成交通过适配写入原strategy_positions/strategy_signals，不修改真实投资事实；只有当前实际观测日的新成交才具备通知资格，不回放历史成交提醒。新段与旧段净值不拼接，来源/身份门禁保留。真实外发与长期前瞻另行验收。

证券身份、ETF事件、量单位、跨境环境限制及完整证据见[证券闭环记录](../../../../docs/设计基线/证券闭环/README.md)。

## 可组合策略、跨周期与板块范围

除六种内置模板外，`kind:"composable"` 使用有界表达式同时支持多条件、滚动统计、布林带和穿越。固定规则没有可调阈值时 `parameters` 与顶层 `params` 都可为 `{}`，不得捏造无意义参数。主要节点：

- 行情值是 `{"op":"field","field":"close"}`；字段仅 open/high/low/close/volume。常量 `{"op":"constant","value":2}`，参数 `{"op":"param","name":"band_k"}`。没有裸字段或 `value` 节点。
- 同周期变化率 `{"op":"change","field":"volume","lookback":1}`；分钟线叠加已完成日线用 `{"op":"change","field":"volume","lookback":1,"timeframe":"1d"}`。盘中只使用前一完整交易日，15:00 当期最后 K 线完成后才纳入当日全天量；禁止用固定8根30分钟量合计冒充日量。
- 滚动指标 `{"op":"rolling","fn":"mean|sum|min|max|std","field":"close","window":20}`；window 必须是2–500整数。布林带由 rolling mean/std 与 `add/sub/mul` 组合，不能造未声明指标。算术节点 `{"op":"add|sub|mul|div|max|min","left":...,"right":...}`。
- 比较 `{"op":"gt|gte|lt|lte|eq|neq","left":...,"right":...}`；穿越 `{"op":"cross_above|cross_below",...}` 表示上一根尚未穿越且当前完成穿越。逻辑 `{"op":"all|any","args":[...]}`（2–16项）或 `{"op":"not","arg":...}`。任何额外字段会被拒绝。
- 退出项固定 `{"id":"target","when":...,"fill":"next_open|close"}`；`position.return` 表示相对实际入场价的收益率。“收益率低于5%”是 `<0.05`，不是亏损5%。确认摘要必须完整显示规则、费用、股数和有效范围。

组合条件只纳入沪深 A 股。研究对象选显式 `securities` 或 `universe:{name, 可选 as_of}`。显式股票沿用核实过的证券身份。先查询可用 `read_strategy_records({universe_name, universe_as_of?})`，名称如“光伏板块”“航天板块”“CPO板块”。国证官方别名走历史调样重建，只有 `historical_backtest=true` 且请求落在成员有效区间内才能回测；同花顺其他主题只读取完整当前名单，`snapshot_kind=current_snapshot` 只能等待快照日之后完成的新 K 线正向跟踪，不能回填历史。项目只支持沪深 A 股/场内基金，其他交易场所会列入 `excluded_members`，例如CPO来源50只时只能如实称纳入49只。固定名单不随调样自动换仓。
