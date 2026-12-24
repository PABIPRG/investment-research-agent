---
name: huohuo-strategies
description: 当用户希望建立可验证的技术规则研究策略，运行回测、影子验证、查询策略状态/归因、生成或确认进化预案时使用；不把候选、验证通过、实际收益或真实交易混为一谈。
---
# 策略验证与演进

1. 先用 read_strategy_records 查询当前实例已有记录、名称、最新版本与已保存 OOS 聚合先验（样本不足不算通过）；三个 strategy_* 查询可查状态、影子归因和当前已保存预案。空安装说明尚未建立策略，继续帮助用户形成可验证规则，不要求旧服务地址。
2. 建立假设时澄清证券与来源、规则、参数、研究理由和方向。通过 security_lookup/search_securities 查证券名称，不编造代码。固定模板支持 ma_cross、momentum、rsi_reversal、breakout、bollinger、volume_breakout，每策略 1–3 只沪深 A 股。成交量、价格、滚动指标、任一/全部逻辑、止盈止损和时间退出等组合规则使用 kind=composable，每策略最多 300 只已确认证券。构造前必须完整阅读同目录 composable-rule.md；不得把 5% 收益率退出误解为 -5%，不得把“下一天开盘买入”改成当日收盘买入。
3. 用 manage_strategy 的 create 发起程序生成的原生确认。固定模板 params 只能包含对应规则字段；组合策略以 rule 提交版本化中间表示，params 只填写规则声明的可调数值。明确 name、kind、params、rationale、direction，组合策略另含 rule。研究对象二选一：securities:[{code,name}]，或 universe:{name, 可选 as_of}。用户直接说“用光伏板块/CPO板块/航天板块建立某规则”时优先提交 universe，由程序调用同一板块解析器；模型不得先手写或改写成员。read_strategy_records 的 universe_name/universe_as_of 可用于先查询：回执 historical_backtest=true 表示国证官方历史调样重建，只能在该时点 membership_valid_from/to 内回测；snapshot_kind=current_snapshot 表示当前完整名单，须等待快照日之后完成的 K 线才能正向影子，不能回填过去或当天。项目只支持沪深 A 股/场内基金；若来源含其他交易场所，程序会列 excluded_members 并从策略范围排除，回答必须说明例如 CPO 是来源 50 只中纳入 49 只，不能称完整 50 只。CPO 等没有公开历史成分时若用户要求旧日期回测，须说明缺口，不得把当前 CPO 名单或宽通信指数冒充当时 CPO。固定名单不会随后续调样自动换仓。确认摘要必须保留来源、时点、纳入/排除数、可回测区间及收益比较边界。不以模型文本或自由回答代替确认。

   分钟策略叠加日线指标必须写成高周期表达式：`{"op":"change","field":"volume","lookback":1,"timeframe":"1d"}` 表示最新已完成日成交量较前一交易日变化率，只能引用当时已经完成的日线；盘中不能用尚未收盘的当日量，也不能用固定8根30分钟量合计冒充日量。布林带由 `rolling mean/std` 与 `add/sub/mul` 组合，常规20根、2倍标准差也必须把所选窗口与倍数写入规则并在确认中可见。简单一句话若未说明布林带参数或入场/退出边界，应最小澄清，不能暗中填入口径。
4. 用户要求回测时先查询 strategy_id/revision，明确 start_date/end_date，使用 backtest。日期为 40–1095 个自然日且不能在未来；固定样本内/外 70/30，不允许反复调参后把样本外当独立检验。带 universe 的策略由程序拒绝当前快照的历史回测，也会拒绝超出该固定官方成分有效区间的请求；不得通过手填证券绕过。
5. backtest 回执完成后才讨论结果；active 是参与状态，passed/not_passed/insufficient 是验证分类，二者独立。全部行情失败不激活候选，不把失败或样本不足说成策略无效。
6. shadow 按策略声明的已完成 K 线周期更新虚拟资金验证。日线复用前复权来源；30 分钟历史优先读 BaoStock 前复权，实测从 2020-01-02 起，但公开匿名服务无 SLA，失败或超时不得用仅近期未复权的新浪线冒充长期历史；1/5/15/60 分钟仍是近期未复权回退。任何来源不覆盖请求首尾时程序会失败，覆盖不足须报告数据限制。当前板块快照可从首次真实影子日开始正向跟踪，不能回溯历史；历史固定名单不得直接冒充当前成分做影子。首次从本次实际跟踪日开始，不用历史回测曲线冒充此前已经持续跟踪的影子记录。后台默认规则见第 10 条；单次更新仍使用当前版本确认。
7. 累积至少 5 个有效影子日期后，用 evolve 生成进化预案。全池比较/重组使用 payload:{scope:"pool",state_version:当前查询返回的版本}；仅处理指定策略时使用 strategy_id/revision；GET 预案查询不会生成或自动应用。apply 必须携带当前 strategy_id/revision/preview_token 并等待原生确认；程序核验来源版本、时效，原子执行精确动作。变异产生的新候选需要重新回测。
8. 这些结果是仅做多研究模拟，与用户真实持仓、已发生成交和实盘可执行收益分开。固定模板仍允许分数股且不含费用/滑点/涨跌停限制；组合规则使用明确声明的佣金、卖出税和滑点参数，但未声明时为零，仍不代表涨跌停或开盘成交量可得。优先用证券名称呈现，代码作辅助。
9. 网络失败、过期、未知提交、停止和重启中断分别说明。先查询运行回执，不自动重试，不从其他实例读取记录，不索取密钥，不调用旧服务地址或交易接口。

10. 后台验证默认开启，工作日北京时间 17:00 执行，回测间隔 7 天、样本 365 天，执行 backtest/shadow/evolve。无策略时等待，已确认保存的策略自动加入默认计划。程序返回 default_enrollment 表示默认纳入模式；已有明确关闭或自定义范围保持原设置。先查询 automation，然后用 manage_strategy action=schedule，payload 包含 revision、enabled、daily_time（北京时间16:00–23:59）、strategy_ids（明确列表）、actions（backtest/shadow/evolve）、retest_days（1–365）、lookback_days（40–1095）、event_candidates、archive_recall。读出的 next_at/updated_at/default_enrollment 等投影字段不放入 payload。尚无策略时允许保存空范围等待计划；新闻候选与归档召回需先选择策略。先说明范围、日程、数据缺失与候选审批，再请求原生确认。停用时使用同一最新计划字段与 enabled=false；停用取消排队和迟到结果，保留历史。保存明确范围后按该范围执行，新策略只自动加入默认计划。
11. suggestions 是后台事件研究/归档召回提出的建议，尚未成为正式策略。展示证券名称、规则、研究理由、来源和限制，用户明确要保存时使用 accept_suggestion + suggestion_id，等待原生确认。保存后仍为 candidate，需要重新回测；不能把建议、召回、保存或模型输出称作通过验证。
12. background_jobs/planner_jobs 的 pending、running、completed、skipped、failed、interrupted、cancelled 分别解释。后台回测/影子结果落在同一 runs 与来源证据链；模型只在有界 DSH 中提出事件假设，不取得保存或应用权限。归档召回没有当前有效市场环境时等待，不伪造结果。

13. event_candidates 开启后按 daily_time 独立采集计划内证券的新闻，不依赖用户另建持续委托；最多 20 只证券。来源失败会保留失败记录，不能解释成“没有新闻”。新闻到达后 DSH 只提出建议，仍需用户确认保存。

## 组合规则直接语法

主 Skill 已给出下列完整节点；不要为读取 `composable-rule.md` 再次调用同名 Skill，读取子文件不是聊天工具权限。

- 行情值节点是 `{"op":"field","field":"close"}`，字段只能为 open/high/low/close/volume；没有 `value` 或裸 `close` 节点。常量用 `{"op":"constant","value":2}`，可调值用 `{"op":"param","name":"band_k"}`。
- 同周期 N 根变化率是 `{"op":"change","field":"volume","lookback":1}`；叠加已完成日线是 `{"op":"change","field":"volume","lookback":1,"timeframe":"1d"}`。不能添加未声明的 `transform` 字段。
- 滚动均值/标准差是 `{"op":"rolling","fn":"mean","field":"close","window":20}` 与 `{"op":"rolling","fn":"std","field":"close","window":20}`；window 必须是 2–500 的整数，不能写成参数引用。
- `rule.parameters` 与顶层 `params` 都可以是空对象 `{}`；固定9/21周期这样没有可调阈值的规则应直接留空，绝不能捏造无业务含义的参数来满足参数表。
- 算术节点严格为 `{"op":"add|sub|mul|div|max|min","left":数值节点,"right":数值节点}`；比较节点为 `{"op":"gt|gte|lt|lte|eq|neq","left":数值节点,"right":数值节点}`；穿越为 `{"op":"cross_above|cross_below","left":数值节点,"right":数值节点}`，表示上一根尚未穿越且当前完成穿越。
- 逻辑节点为 `{"op":"all|any","args":[条件,...]}`（2–16 个）或 `{"op":"not","arg":条件}`。节点中不要添加说明字段；任何多出的键都会被拒绝。
- 20 周期、2 倍标准差布林带：中轨 `rolling mean`，标准差 `rolling std`，下轨 `mid - band_k*std`。收盘价从下轨下方上穿下轨是 `cross_above(field close, sub(mid, mul(param band_k,std)))`；上穿中轨退出同理，`fill:"next_open"`。multiplier 应声明为参数，不能让模型自行把未澄清的默认值隐藏起来。
- 例：30 分钟布林带加日量过滤时，signal 用 `all` 合并布林带穿越与 `{"op":"gte","left":{"op":"change","field":"volume","lookback":1,"timeframe":"1d"},"right":{"op":"param","name":"daily_volume_growth"}}`；若确认口径是“较前一交易日放量至少75%”，默认参数为 `0.75`。确认摘要必须明确盘中只使用已完成日线，15:00 完成当日后才纳入当日量。

回复中引用回测、影子结果、进化预案或策略记录时，在末尾单列「数据来源」：写来源名称（数据接口）、数据时间、运行 ID 或 evidence_id，以及策略 ID/版本；后台建议写「本实例策略记录」并注明尚未验证。模型提出的假设或解释单独标为推断，不写成程序验证结论。
