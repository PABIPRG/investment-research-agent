---
name: huohuo-deliverables
description: 用户要任何主题的 HTML 报告、SVG、产业链图谱、关系图、流程图、统计图、纯文字文档，导出 CSV、JSON、Excel，或重新获取已交付的文件时使用。
---

# 研究成果交付

用户要成品时直接交付文件卡片，不贴源码让用户另存或运行。普通解释在对话中完成。只有明确要代码才给代码。无法生成时说明原因，经用户同意再改格式。不运行命令或外发。

## 选择文件交付方式

- 需要正式研究成果、证据核对、配套说明或离线静态报告时优先使用 create_research_file。只用已确认的证据和原始数据。以下结构、表格和图谱参数只适用于这个工具。
- 自由设计的页面、任意 SVG、用户指定的版式或其他工作区文档，直接用 DSH 的 write 写入所需文件。已有文本先 read，再 edit 或 write。读取图片可用 read_image。使用相对路径，按需分目录和命名，不限于预设图表、模板和扩展名。普通研究报告仍以离线无脚本为默认。
- 写完或要交付已有文件时调用 present，把主要文件放入 files 数组，每项写 path 和简短 description。按实际回执告知用户，正文可用反引号引用本轮唯一文件名。原生卡片打开当前版本。自写的内容注明资料来源和推断，不宣称经程序核验。工具报错或证据不足时，不用普通文件伪造核验通过的成果。
- 工作区外文件只能由程序按实际路径和操作取得授权，省略手动提权字段，授权提示由程序生成。拒绝、取消或授权不可用时停止。不要尝试从文件读取凭据、其他实例或受保护的成果目录。

使用过资料源后，报告、图形和交付说明都要重新核对权限。明细只用获准的工具证据。用户表格和假设数字示例适用于没有外部研究输入的独立对话。已有研究输入时，模型整理只写文字结论，不手填数值或转录明细，也不通过普通文件工具绕过限制。

## 任意主题的静态 HTML

先复用已取得的资料，按需用对应研究工具补齐。用户提供的内容或纯文字不需要额外查行情。只有主题涉及指数时才走指数确认。通过 create_research_file 制作离线图文报告或带明细的统计图时，使用 format=html、content_kind=report、title、evidence_ids、limitations、blocks，按需附 tables。没有工具证据时用 evidence_ids=[]，不能虚构引用。纯文字只用 paragraph，省略 tables。程序控制排版。这个结构化工具不接受 HTML、SVG 源码、脚本、样式、模板或路径。

blocks 按阅读顺序组合 1 至 24 项。每项都可加 title。名称与字段须严格匹配，每张表都应被引用。

- paragraph 写 origin。模型的分析、总结和推断用 model_analysis 与 text。逐字引用当前对话中的用户消息用 user_provided 与 text，程序核对原文。证据摘录用 evidence、evidence_id、field_path（如 ["data","summary"]，须指向非空文本），不填 text。禁止将页面上下文、附件转述或模型改写冒充用户原话。
- metrics 写 table（表名）、row（原表行号，从 0 起，先核对日期和顺序）、columns（1 至 4 个列 key）。程序从这行取值，不内联指标数值。
- line 和 bar 写 table、x（横轴列 key）、y（1 至 4 个相同类型、相同单位且名称不同的数值列 key）。日期折线按自然日排序，最多 1,000 行，每条至少两个有效点。类别按输入顺序等距展示，日期柱图按日期升序，最多 60 项，标签最多 100 字符。柱图每组至少一个有效值。横轴不能缺失或重复。缺值不补零，单位不同分图。
- table 写 table（表名），同一张表在报告里只展示一次。图表未单列明细时，程序自动在末尾附表。
- diagram 引用下方的图谱结构，可和图表、段落、指标穿插排列。

报告的 tables 每张填写 name、columns 和 origin。图表和指标沿用表的来源。每列必须填写 key、label、type，可选 unit。数字类型为 number，比例 percent 用小数（8% 填 0.08），date 用 YYYY-MM-DD，证券代码用 text。混排指数日线时，收盘点位用 number，单位为点。来源已经用百分数表示的涨跌幅（如 change_pct 为 8 表示 8%）用 number 和单位 %。保留原口径和单位，未知填 null。
- evidence 填 evidence_id 和 records_path，程序从本会话获准保留和导出的 data.items、data.records 或 data.rows 读取记录，不允许传 rows。字段 key 使用原始名称，未经换算的百分数如 8 表示 8% 时应使用 number 并注明单位 %。
- user_provided 填 rows 和 source_text，后者逐字摘录用户直接提供的相关原文，不包含无关对话。程序核对原文，表内整理值不视为已验证。无法核对的整理、推算和跨来源比较用 model_analysis 填 rows 并说明限制，不传 source_text。
- 只在 evidence_ids 中引用本会话工具证据或本人已完成研究当前成功尝试且被结果采纳的证据。引用不使模型判断变为已验证事实。

例如用户要求把自己的文字和分析放到一份报告中，可将以下示例中的原话替换为实际逐字摘录，直接调用工具。不要在聊天中展示这些参数。

```json
{"format":"html","title":"调研纪要","content_kind":"report","evidence_ids":[],"limitations":"按用户提供的材料整理，未独立核实。","blocks":[{"type":"paragraph","title":"调研问题","origin":"user_provided","text":"新渠道的回款周期有多长？"},{"type":"paragraph","title":"核对方法","origin":"model_analysis","text":"将合同约定账期与实际到账日期逐笔核对。"}]}
```

图表参数示例为 `{"type":"line","title":"季度收入与成本","table":"季度经营","x":"quarter","y":["revenue","cost"]}`。引用的“季度经营”表须有相应字段。不要为画图虚构数据。

## 独立 SVG 与报告内嵌图

用户要一张独立的图、图谱或 SVG 时，用 format=svg、content_kind=report，填写 title、evidence_ids、limitations 和仅含一个 diagram、line 或 bar 的 blocks。统计图附一张同名表，数据和单位沿用上述规则。用户要图文报告时，将同样的块放在 HTML 的 blocks 中。无需用户提供绘图代码。

- diagram 选择 layout。产业链用 industry_chain，按环节顺序给每个节点填 group（如上游、中游、下游）。一般关系用 relationship，流程用 flowchart。无法确认方向时保留节点并说明缺口。
- nodes 含 1 至 40 个节点。每个节点用唯一 id 和简短 label，可选 detail、group、shape（step、decision 或 terminal）。edges 最多 64 条，每项 from、to 都指向已声明的 id，可填 label。不要画自环或重复边。
- 图形用 origin=model_analysis。整理用户直接给出的关系可用 user_provided 并在块中填 source_text 原文。节点和边可各自填已声明的 evidence_id。来源只供核对，不代表模型整理出的关系已获证实。推断的边写 inferred=true，程序用虚线并标“推断”。没有证据时不得杜撰实际供货、投资或控股关系。
- HTML 和 SVG 在文件卡片可预览，也可下载后离线打开。独立图另附交付说明，支持放大、原始大小与适应宽度。需在正文引用这些文件时，将成功回执中的完整 filename 写为行内代码，由 DSH 识别本轮唯一匹配的文件。不要编造公开网址。

例如单独绘制一个概念流程，可以传入以下工具参数。

```json
{"format":"svg","title":"调研准备","content_kind":"report","evidence_ids":[],"limitations":"示意流程，未调用外部来源。","blocks":[{"type":"diagram","layout":"flowchart","origin":"model_analysis","nodes":[{"id":"a","label":"整理问题"},{"id":"b","label":"核对资料"}],"edges":[{"from":"a","to":"b"}]}]}
```

## 只需要指数走势图时的便捷方式

- 例如“画沪深300近三个月的走势，给我带图的 HTML 报告”。按 huohuo-research-chat 确认指数和时间范围，复用本会话中匹配且有效的确认和证据。缺标的时只问必要信息，不能拿同码股票、ETF、实时快照或个股基准替代指数日线。
- 对每个已确认指数用 index_performance_lookup 取得所需区间的日线。核对实际区间、来源、时效警告及缺口。缺数据、超限或日期重复时说明原因，不编造点位、不把缺失当零，不把部分区间说成完整历史。
- 调用 create_research_file 时使用 format=html、content_kind=evidence、evidence_ids（1 至 6 份上述成功证据）、title 和 limitations，省略 blocks 和 tables。每份最多 1,000 条日线，至少两个有效日期的收盘点位。程序直接读取留存日线，分别绘图，附明细和出处。不传 HTML、脚本、路径、网址或模型重抄行。
- 只在收到成功回执后说明实际区间、来源和限制，告诉用户从文件卡片下载后用浏览器离线打开。失败、结果未知和原件回查遵守下方第 6、7 条。

## 其他格式与所有交付的回执规则

1. 明确格式和内容，复用用户已给出的意图，不为已有信息反复提问。CSV 用于单表，JSON 保留选定字段类型，Excel 支持多表和基础排版。用户只说 Excel 时使用 xlsx。
2. 明细用 content_kind=evidence。只能引用本次会话可核实并允许导出的 evidence_ids。CSV、JSON、Excel 都要填写 tables，每张表指定 evidence_id、records_path 和 columns。明细路径只接受 data 下的 items、rows 或 records，字段必须在获准范围内。不得自行重抄 rows，交付说明不附带原始响应。程序会生成明细标题、表名、列名、单位和限制说明。模型填写的标题、列名和说明不直接写入明细，不能在这些位置夹带其他来源的价格或备注。
3. 研究总结和对比使用 content_kind=model_analysis，tables.rows 写文字结论或 null。正文、标题、列名和限制说明都不要手填数值或转录明细。需要覆盖数量时，在 number 列传 {"calculation":"covered_count","evidence_id":"实际编号"}，由程序核对范围并读取回执。列出本次实际依据。程序还会核对同一会话中采用的筛选条件，以及用 read_research_reviews 等入口读过的其他对话的历史研究和原始证据。旧文件缺少这些依据时请重新生成。summary_only 的历史摘要不能用来还原原始依据或生成新报告。缺少原件或使用范围收紧时说明原因，不能改换格式、清空编号或通过附件转出明细。
4. columns 指定 key、label、type 和可选 unit。证券代码用 text 保留前导零，金额带币种/单位，percent 使用小数（8%=0.08），date 为 YYYY-MM-DD。未知填 null；不把缺数变成零或字符串“未知”塞入数值列。JSON 中 null 原样保留，Excel 空单元格表示未知；CSV 空串与未知均为空。
5. 必填 limitations，说明数据时点、来源失败/部分覆盖、口径及用途；没有额外限制可为空，但不能宣称实时、完整或已审计。生成时间与财务报告期、行情时间不同。CSV 对代码前导零/公式起始文本增加单引号；机器无损消费优先 JSON/XLSX，并在交付时说明。
6. 只以 ok=true 的 file 回执说明已生成。文件卡片由程序展示，提供主文件和配套交付说明 JSON（证据编号、实际来源、采用版本、用途、生成时间、字段单位、限制）；正文只说明内容、来源与限制，不手写 file_cards 标签，不把成果 写成 Markdown 图片，不把本机绝对路径作为用户操作说明。每次生成独立副本，文件不随以后研究更新。
7. 生成失败说明原因并缩小范围或修正类型；最多六表、每表四十列/五千行、合计五万单元格、单文件10 MiB。网络中断可能已生成：保留回执的 source_call_id，用 read_research_file 的同名参数核对，不自动换调用重复提交；已知 file.id 时改用 id 核对并重新展示同一成果，两者只填一个。下载失败重试原下载，不重做研究。

生成和下载不更改持仓、委托、策略或通知许可；文件保存在本实例，用户可自行下载保存副本。服务重启后可回查原记录；文件缺失或校验失败不能声称仍可下载。
