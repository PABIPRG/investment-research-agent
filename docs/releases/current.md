# 本版需要保留的说法（可选）

平时不用维护这个文件。需要在 Release 正文中保留确切的中英文表述时，每行写一项，栏目可选「新增」「改进」「修复」。只有本版实际包含的 PR 才会采用。其他改动仍会单独列出。

手写文案不发给模型。生成首页短句时，模型可以根据同一 PR 经过核对的公开资料，连同其他主要变化一起概括。没有可用的模型摘要时，程序从正文选取短句。

长期维护的内容分别写在[产品背景](context.md)、[术语表](glossary.md)和[写作范例](style.md)里。

- #97 | 改进 | 沪深 A 股最长可回测 7 年，实际区间要看上市时间和行情是否齐全。选回测日期时，可以一键填入页面提示的最早起始日。BaoStock 新增 5、15 和 60 分钟前复权行情。 | Backtest up to 7 years of Shanghai and Shenzhen A-share data, depending on listing dates and data coverage. Select the earliest start date shown in the backtest form with one click. BaoStock now offers forward-adjusted bars at 5, 15 and 60 minutes.
