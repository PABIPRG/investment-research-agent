# Windows x64 一键安装候选

目标：普通Windows x64用户只需Node24.x（24.8起）及自带npm，统一npx入口自动准备固定Python、wheel、DSH与浏览器。不预装Python、Visual Studio/编译器、Git Bash，不要求管理员权限或开发者模式。模型凭据仍由用户在安全表单填写。

当前主机macOS，Windows最终实机验收由用户在自己的电脑执行；不访问服务器、不自动发布。原preview.6工作区保持不动，新worktree从同一HEAD复制已验证的待提交源码作为基线。

## 能力核查与计划

| 用户动作 | 原接口与权威状态 | 缺口 | 决策 | 依据 |
| --- | --- | --- | --- | --- |
| 自动选平台 | catalog/assets/固定发行 | 无win32-x64条目及锁 | Extend | 既有OS/CPU路由可复用 |
| Python/依赖 | install/按SHA缓存/venv | 固定Windows资源缺失 | Extend | Scripts/python.exe分支已有；锁增加colorama条件依赖 |
| 安装锁及原子记录 | state/processIdentity/atomicJSON | 仅ps与POSIX目录fsync | Extend | 复用SID/CreationDate身份；Windows文件fsync+同卷rename |
| 后台准入 | resources/monitor/PressureGate | Windows恒unknown | Extend | 内置PowerShell/CIM一次快照；失败保持unknown |
| 浏览器入口 | control/openBrowser | 无Windows分支 | Extend | 固定rundll32，无shell拼接URL |
| 中止与退出 | run/serve/Python父管道 | Windows强杀/后代残留 | Extend | 复用Python父管道正常退出；安装中止清理当前子树 |
| 解包与升级 | artifact/maintenance | 链接权限、ADS/设备路径、分隔符 | Extend | 包内已核验普通文件复制；拒绝非法路径；平台sep |

全部准入、身份、路径、版本与授权由程序负责，不涉及模型推断；沿用原实例、控制协议、升级备份，无数据迁移。纯展示/安装行为不新增聊天Tool，账户读取沿用preview.6修复。

顺序：检查既有接口及失败证据→补Windows探针及回归→接入锁/资源/路径/生命周期→固定Python/wheel与候选→check/build/聚焦回归→交付Windows首装/浏览器/重启/中断/升级实机命令。Windows未实测前仅为候选，不把跨平台打包或模拟测试称为实机通过。

Windows压力为程序按可用物理内存比例形成的策略（<=2%严重、<=5%偏高），并继续受发行固定预留量和进程预算限制；不宣称是Windows原生压力级别。探针使用系统自带Windows PowerShell5.1/CIM固定编码脚本，失败不补成正常。

官方依据：[Win32_OperatingSystem](https://learn.microsoft.com/en-us/windows/win32/cimwin32prov/win32-operatingsystem)、[Win32_Process](https://learn.microsoft.com/en-us/windows/win32/cimwin32prov/win32-process)。


## 本轮验证与交付（2026-11-06）

结论：可交付Windows试装候选，Windows正式验收为Inconclusive，等待用户实机结果。没有发布npm、推进next、提交或推送PR，没有连接任何用户服务器。

| 验收项 | 结果 | 证据 |
| --- | --- | --- |
| check/build | passed | artifacts/windows-preview/check.log、build.log |
| Windows身份/资源解析、路径和合作退出 | passed | 纯解析及真实Node子进程测试；用受控platform参数，不是Windows控制台实测 |
| 安装/升级/锁/固定平台包 | passed | tests.log；39项通过，原生Windows/Linux探针2项按平台跳过；最终相关21项再次通过 |
| 官方Windows Python归档 | passed | python-audit.json；SHA256核验、python/python.exe、LICENSE、vcruntime140.dll/140_1.dll存在，无链接 |
| 固定Windows依赖闭包 | passed | sidecar/locks/windows-x64-artifacts.json；41项锁，40个官方wheel与1个发行侧jsonpath wheel，48条适用依赖完整 |
| 运行包与源码一致 | passed | final-artifact-audit.json，3个平台逐字节比对；Windows内嵌独立锁，4个npm包摘要核对 |
| 既有平台后台回归 | passed | macOS合成模型/行情受控smoke 12/12；其后仅Windows启动等待/退出及包说明调整，由最终聚焦检查覆盖 |
| Windows普通权限首装及DLL实际加载 | not-tested | 只能在目标Windows电脑验证；安装时内置import/JS eval检查 |
| Windows浏览器/账户保存/重启/中断续装/升级 | not-tested | 用户执行Windows发布与验收.md并反馈；不能以macOS截图代替 |

候选1.0.0-preview.7，统一入口携带macOS/Linux/Windows固定索引。Windows临时资源策略及Windows10 build19045起的范围只用于本轮试装，不代表已经测量的最低配置。npm平台字段在macOS拒绝Windows静态包（EBADPLATFORM）；npm平台过滤的Windows正向结果仍待实机确认。

主代理串行整合探针/锁/资源/退出/构建；独立代理只写探针模块及测试，已复制后归档其隔离工作区。Windows主分支codex/windows-npx-uat保留待审查改动，原preview.6工作区不动。手动发布先用preview标签；实机通过后再由用户决定next。


## CMD 与 PowerShell 入口

两种终端均为用户入口，调用相同Node安装器；CMD可直接用`npx`，PowerShell推荐`npx.cmd`避免`.ps1`策略拦截。默认目录不需参数。独立测试目录分别使用CMD的`%USERPROFILE%`和PowerShell的`$env:USERPROFILE`语法，带空格/中文路径均加双引号。内部PowerShell/CIM探针与用户选择的交互终端无关。

本次只补充文档和验收矩阵，未改动安装代码、未重打或发布同版本npm包。交付ZIP内的验收说明已更新，四个tgz保持原摘要；两种终端的实际Windows验证仍待用户执行。


## PR 集成快照（2026-11-06）

目标为叠加在PR #31之上的代码审查，不合并、不发布。#31尚未合并，其远端分支codex/linux-npx-uat的head为`6b0fb1a6bf81c7bc7ab940b692112a3c96e950aa`；main为`720e503d2b16c98192f0848a3812aa048f041bea`，文件树与本地基线b11cde5一致。

| 能力 | 分支/工作区 | PR/精确基线 | 状态与重叠 | 依赖 | 证据/欠项 | 就绪 |
| --- | --- | --- | --- | --- | --- | --- |
| 统一平台索引/Linux安装升级 | codex/linux-npx-uat，原Linux工作区 | #31，head 6b0fb1a；main 720e503 | 已提交，原工作区另有后续待提交改动；与本PR的bootstrap脚本重叠 | 本PR基线 | #31无测试工作流/检查；本地既有验证记录 | 可先审查#31 |
| npm资源包/安装体验整合 | codex/windows-npx-uat，当前Windows工作区 | 新PR base/merge-base为6b0fb1a | 原未提交整合纳入本PR，artifact/entry/install/release/resources及打包脚本重叠 | #31 | 固定资源身份/下载/pack与安装升级回归通过 | 代码审查ready |
| macOS内存/账户读取 | 同上 | 同上 | 当前改动集，UI、sidecar、资源采样 | 上述安装器 | 本机浏览器暂停/恢复/重启证据；真实研究未测 | 已验证范围ready |
| Windows x64与双终端 | 同上 | 同上 | 当前改动集，探针/锁/生命周期/路径/依赖锁 | 上述整合与资源包 | check/build、聚焦回归、Mac受控smoke通过；Windows实机未测 | 草稿，待实机验收 |

串行顺序：先合并#31，再将叠加PR面向main检查；只有Windows目标电脑完成普通权限首装、CMD/PowerShell停止重启、DLL加载、浏览器认证和持久性，才能关闭Windows验证欠项。默认分支未直推，旧工作区改动保留。

验证债务负责人为本任务开发者与Windows试用者，截止点为推进Windows公共next支持前；关闭条件为[Windows安装与验收](../Windows安装与验收.md)对应实机步骤有实际结果。缺少CI测试工作流不记作测试通过。代码后续仅增加CMD/PowerShell及交付说明，不重复运行已覆盖同一运行内容的整套UAT。


## 平台资源缺失自动恢复（后续修复）

Windows实机发现：入口可运行，但npm可选平台资源未被安装。官方发布包及其内部SHA已核对一致；具体Windows缓存/下载源原因仍未知。产品不得要求普通用户手动增加include/registry/cache参数。

修复复用原下载入口、解包器和固定发行状态：优先使用已安装且校验通过的静态资源，缺失/版本不匹配/损坏时，自动从固定官方HTTPS地址取精确版本静态包。恢复包只解压、不运行脚本；包身份和两个内部资源的发行SHA/大小全部通过才进入受管缓存。压缩及解压大小有界，路径验证沿用原解包器。缓存损坏保留隔离副本，失败不推进安装阶段，重跑同一命令可继续。不修改全局npm配置、不清空npm缓存或业务数据，不跟随next改变原固定版本。

此路径同样适用于新入口续装旧preview.7记录，无需改动旧发行格式。恢复网络请求受原下载取消信号约束。Windows完整实机安装仍需目标电脑反馈，本机验证只证明恢复下载/身份/内容/状态边界。


恢复验证：新入口中不安装任何平台可选依赖，实际从官方源补齐资源；保留原preview.7 releaseDigest，完整安装达到ready，并从当前认证入口进入Chrome、等待启动遮罩消失、刷新及账户导航通过（macOS测试主机，不是Windows实机）。已发布Windows7资源的两份内部SHA/大小经生产下载入口验证，严格解包只允许清单/README/两份指定普通文件，拒绝链接及额外内容。45秒逻辑时间回归确认连续恢复下载不被上层误取消。check/build与安装/升级/恢复聚焦测试32通过、1项Linux原生探针跳过。修复候选preview.8已本地构建；构建阶段未提交或发布，后续Git状态以PR为准。

本轮安装修复受控后台冒烟12/12通过，报告位于artifacts/smoke/2026-11-06T03-10-59-393Z-d9436a16/report.json；恢复阶段最终严格解包/超时边界由最新聚焦测试及真实Windows资源下载验证覆盖。测试服务已正常停止。
