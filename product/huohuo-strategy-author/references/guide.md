# 火火策略包开发指南

适用于火火 Tier 1 声明式策略。可以先下载一个示例在火火里试用，也可以在「策略包 → 开发指南」下载开发资料包，解压后手工或请编程 AI 改写。校验、打包仅需 Python 3.11+ 标准库，可离线运行。

## 先试一个示例

在「验证与演进 → 策略包 → 下载示例」选择一个文件。窄屏可在「更多页面操作」里找到「策略包」。下载本身不会安装策略。

| 文件 | 默认规则 | 练习 |
| --- | --- | --- |
| `ma-cross.hhstrat.zip` | 5 日均线高于 20 日均线时入场，低于或等于时退出 | 把快线改为 7 日，验证快线须短于慢线 |
| `breakout.hhstrat.zip` | 收盘价高于此前 20 根日线最高价时入场，低于含当天的 10 日均线时退出 | 改变突破和退出窗口 |
| `ma-atr.hhstrat.zip` | 快线刚上穿慢线时入场，收盘价低于持有期最高价减 2 倍 14 日 ATR 时退出 | 改变 ATR 周期和倍数 |

1. 选择「导入策略包」，打开单个 `.hhstrat.zip`，核对标识、参数、指纹后确认安装。开发资料包请先解压，其中 `examples/` 下的三个文件都可单独导入。
2. 关闭策略包窗口，在「新增策略」或「建立第一项策略」选择固定篮子，搜索并选定 1–3 只已核实的沪深 A 股或股票型场内 ETF。在验证规则中选「[策略包]」对应示例，调整参数并填写假设。
3. 预览时核对执行开关和保存后的后台计划。只想学习写法时可在预览处取消。确认保存后，在策略详情发起回测并核对数据来源、日期、费用和样本内外结果。历史模拟不代表未来收益，也不会下单。

## 从示例做一份自己的策略

以下命令在解压得到的 `huohuo-strategy-author` 目录内执行。Windows 可把 `python3` 换成 `py -3.11` 或本机的更新版本。资料包里的 `scripts/huohuo/` 是同版校验模块，请保留目录结构。

1. 复制 `assets/ma-cross.json` 为 `my-rule.json`，用 UTF-8 文本编辑器打开。将 `package_id` 改为 `local.study.ma`，更新 `display_name`、`author.name`、`summary`。把 `params_schema.properties.fast.default` 改为 7。保留适用的许可和来源说明。
2. 运行下面的命令。校验通过后，当前目录会得到独立的 `my-rule.hhstrat.zip`。

```sh
python3 scripts/strategy.py validate my-rule.json
python3 scripts/strategy.py pack my-rule.json -o my-rule.hhstrat.zip
python3 scripts/strategy.py validate my-rule.hhstrat.zip
```

`validate` 接受 JSON、包含 `huohuo-strategy.manifest.json` 的目录或 ZIP。用 `pack` 处理 JSON 或目录时，只收录清单，按规范计算 SHA-256，不上传文件。省略 `-o` 将生成 `包标识@版本.hhstrat.zip`。目标存在时请另取文件名。

想请 AI 协助时，可把解压目录交给编程助手，让它读取 `SKILL.md`。支持 Skill 的客户端也可按其说明加载整个目录。示例请求如下。

> 参考 assets/breakout.json，把退出均线改成 15 天，保留前 20 日的突破条件。另取包标识，保留原文件，校验后交付 JSON 和策略包。说明最早可能产生信号的是第几根日线。

## 清单与参数

以 `assets/` 下三个可编辑 JSON 为准。清单版本为 `1.0`，执行层为 `tier1_declarative`。根字段名称固定，未知字段会被拒绝。

- `package_id` 为 2–6 段以点分隔的小写标识，每段用字母开头，可含数字和下划线，合计不超过 80 字符。内置包保留 `builtin.` 和 `legacy_kind`。要改写规则，请从可编辑示例开始。
- `version` 例如 `1.0.0`。同一包的新内容改用新版本，例如 `1.0.1`。解压并修改已有包时，删除旧 `checksum_sha256` 和 `signature` 后重新打包。已建策略固定引用原版本，升级后需重新建立并验证。指纹可核对内容，不能证明作者身份。
- `params_schema.properties` 中每项写 `type`、`title` 和可用的 `default`，可选 `minimum`、`maximum` 和 `enum`。类型为 `integer`、`number`、`boolean` 或 `string`。用 `cross_constraints` 校验两个参数，支持 `lt le gt ge eq ne`，参考双均线示例。打包工具会用默认值检查整组参数和表达式中的窗口。
- 自定义策略用 `universe_mode: fixed_basket`。每只证券独立计算信号。动态选股、跨证券排名、做空、任意 Python 和外部引擎均不在本资料包范围。证券、费用、通知和日程在产品中配置。
- 用 `data_requirements` 写明日线字段、复权口径和预热根数。频率 `frequency` 填 `1d`。声明不会改变行情来源，股票默认取前复权日线，股票型 ETF 默认取不复权日线，实际口径以回测依据为准。修改窗口后同步核对 `min_warmup_bars` 并预留足够历史数据。使用 `volume` 要将 `requires_volume_verified` 设为 `true`，量单位未经核实时不能用于该规则。数据声明不保证实际来源可用。

## 表达式速查

`ir_spec.indicators` 最多 32 个具名表达式，可按名称引用，不能循环依赖。行情列为 `open high low close volume`，参数写成 `$fast`。用括号控制优先级。支持 `+ - * /`、`> >= < <= == !=` 和 `AND OR NOT`。

| 函数 | 含义 |
| --- | --- |
| `SMA(x, n)`、`EMA(x, n)` | 简单均线、指数均线 |
| `STD(x, n)` | 样本标准差，实际使用至少两根 |
| `MAX(x, n)`、`MIN(x, n)` | 含当前日的滚动最高值、最低值 |
| `REF(x, k)`、`DELTA(x, k)` | 前 k 根的值、当前值减去前 k 根的值，偏移量须为整数常量，分别至少为 0、1 |
| `RSI(close, n)` | Wilder RSI，周期至少为 2 |
| `ATR(high, low, close, n)` | 真实波幅的 n 日简单均值 |
| `ABS(x)`、`CLIP(x, lo, hi)` | 绝对值、限制在上下界内 |

周期 n 使用正整数或整数参数。空仓看 `entry`，持有时看 `exit`。省略 `exit` 时按 `NOT (entry)` 退出。只在退出条件中直接使用 `HIGH_SINCE_ENTRY`、`LOW_SINCE_ENTRY`，它们从入场信号当根开始记录最高、最低价，不能放进函数参数。使用时须同时声明 `high` 和 `low`。高级示例还要求上一根快线低于或等于慢线。退出后须再次上穿才会入场。该示例按收盘判断，ATR 和退出线随行情变化，并非盘中止损单。

`timing` 固定为 `evaluate_at_close_execute_next_open`。在第 t 根收盘后判断，在下一根日线开盘模拟成交。通道示例的 `REF(MAX(high, $lookback), 1)` 排除今天，20 日窗口最早在第 21 根触发。若把今天算在内，正常行情的收盘价不可能严格高于该窗口最高价。

## 验算和排错

可以先用纸笔核对通道示例。设前 20 根收盘均为 100，每根最高价为收盘价加 1。随后四根依次收于 103、104、98、100。按默认参数，第 21 根应触发入场，第 23 根应触发退出。把第 21 根改成 101 时，当根应保持空仓。

| 提示 | 检查方向 |
| --- | --- |
| `MANIFEST_INVALID` 或 `PARAMS_INVALID` | 对照模板检查字段、类型、默认值、上下界和跨字段约束 |
| `DSL_AUDIT_FAILED` 或 `INDICATOR_CYCLE` | 检查函数名、参数数量、窗口默认值、变量拼写和指标依赖 |
| `LOOKAHEAD_FORBIDDEN` | 移除对未来日线的引用 |
| `PACKAGE_INTEGRITY_ERROR` | 核对原始文件来源与指纹，区分损坏下载和自己编辑过的清单 |
| 安装时提示版本已存在 | 直接使用已装包，或为修改版更新标识或版本后打包 |

静态校验不读取账户、行情和安装记录，无法保证规则一定触发、所有参数组合可运行或该版本尚未安装。最终由火火在导入、建立策略与回测时分别检查。示例与资料包的许可见完整开发资料包中的 LICENSE 和 LICENSES 目录。
