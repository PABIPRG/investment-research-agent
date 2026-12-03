# 火火 DSH 插件首版设计与验收

> 历史记录：本文描述独立产品加连接插件的首版方案，已被 [单插件架构](单插件架构与阶段验收.md)替代。旧“火火连接”验收启动器已停用；当前安装与受控验证见 [开发指引](开发指引.md#当前单插件消费者验收)及 [本地组合验证](单插件本地组合验证.md)。下文保留原验收时点的事实，不作为当前操作指令。

## 目标与边界

经用户确认，首版把已安装的本机火火接入独立 DSH Web：在设置中连接实例、选择火火 Agent，复用研究、投资事实和委托工具。安装、业务 SQLite、调度、worker、通知仍归现有产品；插件不另建业务状态、不自动安装或启动火火、不扩大通知资格。固定验收 DSH 0.2.1-rc.2。本轮开发、合成本地实例、真实浏览器及 PR 已授权；不发布 npm、不公开私有仓库、不合并、不访问用户服务器。

## 现有能力核查

| 用户动作 | 现有入口/接口 | 权威状态与副作用 | 缺口 | 决策 | 证据 |
|---|---|---|---|---|---|
| 在 DSH 安装插件 | 原生 plugin add / dsh.bundle | DSH Profile 与插件生命周期 | 现根包是后台 worker | Extend | package.json、product/bundle/cordis.patch.yml |
| 连接已安装实例 | instance.json、用户级 API、DSH credentials records | 现有实例身份；凭据由 DSH 保管 | 外部 DSH 没有环境注入 | Compose | distribution/chat.ts、dsh-credentials README |
| 在设置查看/切换连接 | 原生 settings.section 与 owner-authenticated connection.fetch | 仅当前 Profile 连接记录 | 需连接表单与状态投影 | Extend | DSH settings/connection 文档 |
| 在火火 Agent 查询与写入 | createChatTools、确认工具、完整产品六个自带 Skill（插件选其中五个） | 同一领域 API、版本、幂等、原生确认 | 需要按调用读取连接、限定 preset 作用域 | Extend | product/chat/tools.ts、guard.ts、mandate-reference.ts |
| 打开完整产品 | 现有本机 control(open) | 原运行进程打开当前认证入口 | 插件需适配已绑定受管实例 | Compose | distribution/bootstrap/control.ts |
| 安装/升级/卸载与数据保留 | DSH 插件管理 + 火火原安装器 | 两者各自拥有生命周期 | 增加真实消费者验收 | Reuse | distribution/bootstrap、DSH plugin add/remove |

## 具体设计

- 新增 `@pab-iprg/huohuo-dsh` 预构建 Bundle，host、Agent 与 client 三个入口；保留普通 DSH preset、默认选择和宿主设置。火火 tools、guard、Skill/policy 只在火火 preset 内挂载。
- 设置输入用户明确选择的火火安装/实例目录，仅读取固定 `instance.json`、校验文件归属与结构并从中提取 localhost API、用户令牌和主体；不把 worker/attempt 令牌复制到连接记录。先鉴权检查成功再保存，失败保留原连接。
- 连接记录使用 DSH 原生 credential record，以当前 Profile patch 路径哈希隔离。配置页面只收到脱敏投影。连接/断开按 revision 比较，冲突保留输入；断开清除令牌。每次工具调用重新读取记录，单次调用捕获同一连接，避免确认期间切换到另一主体。同一 Agent 内按连接身份复用真实 Tool 实例，保留委托确认、并发及 submission_unknown 的防重放状态；切回原连接不清空原调用回执。
- 插件仅装配五个 Skill/114个允许工具名，排除成果 Skill 与两个文件成果 Tool；完整产品六个 Skill/116个允许工具名保持。证据页复用现有留存记录读取，嵌套引用与索引下钻保留公开实例身份围栏，旧连接链接在读取前拒绝。
- 连接设置是凭据与宿主操作，不向模型提供目录读取、凭据管理或任意 URL 工具。业务读写全部复用既有 Tool/Skill 和领域服务；委托引用读取复用同一连接，不使用全局环境切换。
- 打开完整产品仅请求原受管进程的 open 动作；不返回认证 URL、执行任意命令或接管进程。非受管实例提示使用原启动入口。
- 确定性程序负责连接身份、localhost 限制、凭据、状态、revision、权限和业务回执；模型仅负责现有研究规划与解释。连接失败/结果未知不冒充零记录或自动重提。

## 实施顺序与恢复

1. 先为连接校验、脱敏、原连接保留和调用时解析增加失败测试。
2. 实现安全连接管理、原生设置 UI 和 preset 作用域装配；提取共享聊天装配，保持完整火火入口兼容。
3. 生成独立 tgz，核对外部 peer、Skill、许可及不含测试/实例；在干净 Web Profile 使用原生 plugin add 安装。
4. 新建合成 SQLite/API 与受控模型，真实浏览器验证设置、原生 preset 共存、持仓、原生确认创建委托、失败恢复和重启；核对权威 API/SQLite，再卸载并验证数据保留。
5. 聚焦回归、check/build、capabilities:check、smoke:skills；受影响安装链按需 smoke；独立复核后提 PR 并跟进最新 head CI。

插件卸载不删除火火实例。连接记录可先显式断开清除；业务库与 schema 不变。回退只移除新增 Bundle，不覆盖原 Profile 或恢复旧业务库。

## 验收记录

2026-11-13，结论：**Ready（本地桌面候选，可提 PR）**。使用 macOS arm64、Node 24.8.0、DSH 0.2.1-rc.2 和原生 web Profile。插件未发布 npm，未合并、部署或提交 awesome 条目。

浏览器验收使用实际预构建 `@pab-iprg/huohuo-dsh@0.1.0-preview.1` tgz，SHA-256 为 `20f079ee00edb8e2687242a937b0c2ed452df9aa0d09174f8f22757dba76f1b1`，112347字节。最终源码恢复未改业务工厂的原格式后，候选包为 `ec19db68633c2a3371245d04995d6617544961d7e562d069e3f2db7c2e2336dc`（112280字节）；仅agent.js格式不同，esbuild规范化后的JavaScript完全相同，所有其他文件逐字节相同。最终包已再通过原生安装并核对已安装host/agent/client/patch与tgz相同，记录在本地final-artifact.json；未重复不受影响的浏览器交互。原生 plugin add 安装到隔离 Profile，启动器逐字节核对 host/agent/patch 与 tgz；插件不通过源码 node_modules 符号链接装配。包内五个 Skill、组合许可与第三方声明齐全，不含 sidecar、测试、实例、凭据或数据库。

本地证据在 Git 忽略的 `artifacts/dsh-plugin-uat`，源码只提交脱敏结论与可复验启动器。模型为确定性回放，证券目录/行情为明确合成处理器；DSH、确认 UI、工具、HTTP API、Service、SQLite 和证据持久化是真实执行。未启动 worker，不把排队委托说成研究完成。

| 关注点 | 风险/原因 | 状态 | 可观察证据 | 剩余边界 |
|---|---|---|---|---|
| 实际 tgz 安装及真实入口 | 避免把源码装配当消费者安装 | passed | 原生 plugin add；当前进程完整认证地址进入实际应用浏览器；账号菜单→设置→火火连接 | 固定 DSH rc.2 |
| 未配置及错误恢复 | 不能误用旧实例或失效凭据 | passed | 空输入禁用；不存在目录、错误用户令牌、离线端口均显示具体反馈；原连接目录保持 | 仅明确选择的本机目录 |
| 连接与凭据 | 用户能力不进入模型 | passed | 连接成功后输入清空、仅显示目录；断开后原生凭据文件不含本次 user/worker token | 已开始调用使用开始时捕获的连接 |
| 普通 Agent 共存 | 插件不能接管原 DSH | passed | 浏览器新会话仍默认标准模式；菜单保留标准/PTC/极简/创造及火火 | 宿主原生能力由 DSH 维护 |
| 工具/guard/Skill 作用域 | 防止火火能力泄漏到标准模式 | passed | 已安装包的真实 DSH Agent 审计：standard无业务工具、sentinel正常执行；火火sentinel执行前被拒；五个Skill与invariants仅在火火 | 不新增shell/subagent权限 |
| 持仓查询与权威状态 | 真实业务链 | passed | 浏览器R02→原生Skill→read_investment_facts；回执600519、100股、单位成本1000，与真实API一致 | 全为合成投资记录 |
| 委托确认、取消 | 防止误写与重复提交 | passed | 原生对象确认与独立保存确认；取消时正式委托数0，确认后1；最新包重验取消文案与正式数量仍为1 | 本次不执行研究或外发通知 |
| 留存证据页与实例围栏 | 旧链接不能静默读新主体 | passed | 真实Agent执行market_overview_lookup，Service留存证据；浏览器打开工具返回链接→索引→上证指数条目→记录详情显示3200及明确合成来源；错误围栏显示拒绝页 | 不验证真实市场来源质量 |
| 刷新和进程重启 | 原生凭据/会话及业务状态持久性 | passed | 同一fixture和DSH_HOME重启，从新进程认证地址进入并刷新；连接、原会话、100股持仓及1条委托保留 | 未借用既有用户实例 |
| 断开、卸载及重新安装 | 不删除业务数据 | passed | 浏览器断开显示尚未连接；凭据无令牌；原生remove后web bundle仍在，再add成功；SQLite前后SHA完全相同 | 先断开再卸载可清除持久连接；未断开的orphan记录由原生管理 |
| 768px桌面、主题及键盘 | 可见、可操作与错误反馈 | passed | 768×900视口按钮/输入完整；深浅主题可读；目录输入回车提交错误反馈，原连接保留 | 第一版验收范围为桌面Web |
| 420px手机视口 | 宿主设置侧栏挤压内容 | failed | 原生设置双栏使连接内容过窄 | 明确不宣称手机适配；后续随DSH宿主布局推进，不阻挡桌面候选PR |
| 受管完整火火打开 | 依赖原已运行进程及其控制记录 | not-tested | 非受管实例按钮禁用并提示原启动命令；复用既有control(open)，无任意命令/URL输入 | 本轮未启动正常完整产品实例做该端到端验收 |
| 真实模型/行情、通知及跨平台 | 不扩大本轮授权或冒充验证 | not-tested | 本轮无真实provider/行情/外发；Windows/Linux原生插件安装未在目标设备验证 | 后续发布前另做对应验收 |

支撑检查：本地CI对应Node回归89项中88项passed、1项Linux实采样在macOS按平台skip；插件/证据/聊天/引用/委托确认聚焦回归23项全部passed。`npm run check`（含 capabilities:check）、`npm run build`、`npm run plugin:pack`，插件连接/围栏/共享装配防重放、完整产品聊天与引用、原有证据及委托重放聚焦回归。CI增加同类回归和插件打包，没有部署步骤。`npm run smoke:skills` 的12项回放全部passed，用另一组独立端口/新合成实例验证完整产品的六个Skill链；其R11以确定性保存回答验证后端拒绝伪造对象回执，U01浏览器验收仍使用原生人工确认。

补充发现：可选的旧 `chat-business.test` 通知回归有三项失败，已用当前main原始工厂重现相同失败，记录在本地 `baseline-tests.txt`；未把无关通知更改混入本PR，也不把该文件称为通过。本次必要新增回归与实际插件业务链单独核验。
