# 火火策略包开发指南

在「验证与演进 → 策略包 → 开发指南」可以下载两份材料。单独的 Markdown 指南包含一份可直接复制的完整 JSON 清单。开发资料包另含可编辑模板、可导入示例、给编程 AI 的 `SKILL.md` 和离线脚本。准备打包时请下载并解压开发资料包，使用 Python 3.11 或更高版本即可，无需安装第三方库。

当前支持 Tier 1 声明式策略。每只证券独立计算日线买卖信号，收盘判断、下一根开盘模拟成交。动态排名换仓、跨证券计算、做空和自带程序均超出这一范围。证券、费用、通知和日程在火火里设置。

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

## 自定义包需要哪些字段

当前可导入的自定义包需要下表 10 个通用字段和 `ir_spec`，共 11 个必填字段。只使用本节列出的键，未知字段会被拒绝。注意 JSON 类型，例如 `manifest_version` 要写成字符串 `"1.0"`，布尔值不能替代数值。

### 通用必填字段

| 字段 | 填写要求 |
| --- | --- |
| `manifest_version` | 清单格式版本，固定为 `"1.0"` |
| `package_id` | 例如 `local.example.dual_ma`。总长不超过 80，分成 2–6 段，用点分隔。每段以小写字母开头，只含小写字母、数字和下划线。`builtin.` 由官方保留 |
| `version` | 包版本，例如 `"1.0.0"` 或 `"1.0.0-rc.1"`。改动已安装版本的内容后请更新版本号 |
| `display_name` | 页面展示的名称，1–80 个字符 |
| `summary` | 1–400 个字符，说明实际入场与退出条件 |
| `author` | 含有非空 `name` 的对象，例如 `{"name":"本地策略作者"}` |
| `license` | 非空字符串，按包的实际授权填写。沿用示例时保留其许可和来源说明 |
| `tier` | 填 `"tier1_declarative"`。当前不支持 Tier 2 Python 沙箱或 Tier 3 外部引擎 |
| `disclaimer` | 非空字符串，写明研究用途、历史模拟和风险限制，安装预览会展示 |
| `params_schema` | 声明可调参数、默认值、范围与跨参数约束。无参数也要提供该对象 |

### 交易规则 `ir_spec`

每个自定义包都要有此对象。只允许以下四项。

| 字段 | 填写要求 |
| --- | --- |
| `indicators` | 必填对象，可写 `{}`。最多 32 个具名表达式，不能循环引用。名称符合 `[A-Za-z_][A-Za-z0-9_]*`，不能占用行情列、持有期变量、逻辑关键字或函数名 |
| `entry` | 必填非空表达式字符串，空仓时判断是否入场 |
| `exit` | 可选表达式字符串，持有时判断是否退出。省略时按 `NOT (entry)` 退出 |
| `timing` | 必填，固定为 `"evaluate_at_close_execute_next_open"` |

### 参数 `params_schema`

- `type` 填 `"object"`，`properties` 必填，`additionalProperties` 建议显式填 `false`。无可调参数可直接用 `{"type":"object","properties":{},"additionalProperties":false}`。
- 参数名符合 `[A-Za-z_][A-Za-z0-9_]*`。在表达式中用 `$fast` 引用 `properties.fast`。每项写明 `type`（`integer`、`number`、`boolean` 或 `string`）和匹配的 `default`。可另填 `title`（1–80 字符）、数值的 `minimum` 和 `maximum`、非空同类型的 `enum` 列表。
- 可选的 `required` 只列已定义参数名。离线脚本会用空参数检查整组默认值，缺少默认值、超出范围、枚举不匹配都会失败。用作周期的参数须为正整数，具体下限见表达式速查。
- 可选的 `cross_constraints` 是约束列表。每项须有 `left`、`right`（已定义的两个参数名）、`op`（`lt`、`le`、`gt`、`ge`、`eq`、`ne`）和非空的 `message`。下面的示例要求快线周期小于慢线周期。

### 可选字段和行情要求

| 根字段 | 使用条件 |
| --- | --- |
| `supported_asset_classes` | 列表，可选 `cn_a_share`（沪深 A 股）与 `cn_equity_etf`（股票型场内 ETF）。只声明前者时不能选 ETF |
| `universe_mode` | 自定义包使用 `fixed_basket`。每个固定篮子选 1–3 只已核实证券。离线脚本拒绝 `asset_pool` |
| `data_requirements` | 行情要求。规则用到 `volume` 时必须声明，并将 `requires_volume_verified` 设为 `true`。成交量单位未核实的来源无法运行这种规则 |
| `risk_tags` | 风险标签字符串列表，例如 `["long_only"]`，在安装预览中展示 |
| `checksum_sha256`、`signature` | 手写时省略。改写导出清单时先删除旧指纹与签名。打包脚本计算并写入 64 位小写十六进制 SHA-256 指纹，不生成签名。指纹用于核对内容，无法证明作者身份 |
| `legacy_kind` | 仅供官方内置规则使用，自定义包禁止填写 |
| `entrypoint`、`runtime_spec`、`execution_model`、`evolution_spec` | 预留字段，自定义包请省略。填写也不会开启其他引擎 |

填写 `data_requirements` 时，下列五项须同时提供。

- `frequency` 填 `"1d"`。`fields` 是非空行情列名列表，须覆盖表达式引用的列。使用持有期最高、最低价时同时声明 `high` 和 `low`。
- `requires_volume_verified` 为布尔值。`min_warmup_bars` 为非负整数，修改窗口后要同步核对预热长度。
- `adjustment` 为非空字符串，例如 `"qfq"`。可另填预留的 `fundamental_fields` 字符串列表。数据声明不会更改已选择的行情来源，实际复权口径以回测依据为准。

## 完整可复制 JSON 清单

下面的 JSON 不含占位符，可直接保存为 `my-rule.json`（或目录内的 `huohuo-strategy.manifest.json`），使用开发资料包中的 `scripts/strategy.py` 离线校验并打包。手写阶段省略 `checksum_sha256`，由 `pack` 自动计算写入。用于自己的规则时，可按需修改 `package_id`、`version`、`display_name`、`author.name`、`license`、参数与表达式。

```json
{
  "manifest_version": "1.0",
  "package_id": "local.example.dual_ma",
  "version": "1.0.0",
  "display_name": "双均线自定义模板",
  "summary": "快均线高于慢均线时入场，低于或等于慢均线时退出。",
  "author": {
    "name": "本地策略作者"
  },
  "license": "PolyForm-Noncommercial-1.0.0 + Huohuo-Personal-Investment-1.0.0",
  "tier": "tier1_declarative",
  "disclaimer": "仅用于学习规则写法和历史研究模拟，不构成投资建议或收益承诺。",
  "supported_asset_classes": [
    "cn_a_share",
    "cn_equity_etf"
  ],
  "universe_mode": "fixed_basket",
  "data_requirements": {
    "frequency": "1d",
    "fields": [
      "open",
      "high",
      "low",
      "close"
    ],
    "requires_volume_verified": false,
    "min_warmup_bars": 20,
    "adjustment": "qfq"
  },
  "params_schema": {
    "type": "object",
    "additionalProperties": false,
    "properties": {
      "fast": {
        "type": "integer",
        "title": "快均线天数",
        "default": 7,
        "minimum": 2,
        "maximum": 30
      },
      "slow": {
        "type": "integer",
        "title": "慢均线天数",
        "default": 20,
        "minimum": 5,
        "maximum": 120
      }
    },
    "cross_constraints": [
      {
        "op": "lt",
        "left": "fast",
        "right": "slow",
        "message": "快均线天数必须小于慢均线天数"
      }
    ]
  },
  "ir_spec": {
    "indicators": {
      "fast_ma": "SMA(close, $fast)",
      "slow_ma": "SMA(close, $slow)"
    },
    "entry": "fast_ma > slow_ma",
    "exit": "fast_ma <= slow_ma",
    "timing": "evaluate_at_close_execute_next_open"
  }
}
```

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

## 验证、安装与聊天使用

离线脚本会检查 ZIP 结构、清单、指纹、表达式、默认参数、窗口和行情列要求。归档与解压内容均不得超过 2 MB，最多 32 个条目，主清单位于根目录，文件名为 `huohuo-strategy.manifest.json`。不要使用绝对路径、盘符、上级目录或符号链接。

在「验证与演进 → 策略包」导入单个 `.hhstrat.zip`。核对预览中的作者、许可、标识、版本、参数、指纹和风险提示后再确认安装。安装本身不会新建策略或启动回测。同一标识和版本不能重复安装或覆盖。已建策略继续引用原版本与指纹，更换版本后需要重新建立并验证。官方内置包只读。

想在火火对话中使用已安装的包，可以说“列出可用策略包，用双均线自定义模板为贵州茅台起草一条策略”。火火先用 `list_strategy_plugins` 查已启用版本，再用 `manage_strategy` 的 `create` 操作传 `plugin.package_id`、`plugin.version` 和符合该包定义的 `params`，省略 `kind`。保存仍需你确认。导入、启停、卸载和导出在页面完成。开发资料包中的 `huohuo-strategy-author` 供外部编程助手使用，不提供实例访问或代为确认的权限。

## 验算和排错

可以先用纸笔核对通道示例。设前 20 根收盘均为 100，每根最高价为收盘价加 1。随后四根依次收于 103、104、98、100。按默认参数，第 21 根应触发入场，第 23 根应触发退出。把第 21 根改成 101 时，当根应保持空仓。

| 提示 | 检查方向 |
| --- | --- |
| `MANIFEST_INVALID` 或 `PARAMS_INVALID` | 对照字段契约与完整模板检查必填字段、允许的字段名、类型、默认值、上下界和跨字段约束 |
| `UNSUPPORTED_TIER_IN_CURRENT_VERSION` | 当前版本仅支持 `tier1_declarative`，请勿填写 Tier 2/3 执行层级 |
| `DSL_AUDIT_FAILED` 或 `INDICATOR_CYCLE` | 检查函数名、参数数量、窗口默认值、变量拼写和指标依赖 |
| `LOOKAHEAD_FORBIDDEN` | 移除对未来日线的引用 |
| `PACKAGE_INTEGRITY_ERROR` | 核对原始文件来源与指纹，区分损坏下载和自己编辑过的清单 |
| 安装时提示版本已存在 | 直接使用已装包，或为修改版更新标识或版本后打包 |

静态校验不读取账户、行情和安装记录，无法保证规则一定触发、所有参数组合可运行或该版本尚未安装。最终由火火在导入、建立策略与回测时分别检查。示例与资料包的许可见完整开发资料包中的 LICENSE 和 LICENSES 目录。
