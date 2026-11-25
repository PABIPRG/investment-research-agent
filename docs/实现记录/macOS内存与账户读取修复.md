# macOS 内存与账户读取修复

## 范围与方案

延续 npm 双平台测试候选，在现有独立测试 worktree 串行修复。保留已整合的安装器改动；不操作用户默认实例、不访问 Linux 服务器、不自动发布 npm。

| 用户动作 | 已有入口 | 权威状态与副作用 | 缺口 | 决定 | 依据 |
| --- | --- | --- | --- | --- | --- |
| 启动及运行后台任务 | distribution/bootstrap/resources、resource-monitor | 本机探针；写入有时效的准入快照 | macOS 忽略文件缓存 | Extend | free + purgeable 低于门槛即可阻断，独立于正常压力 |
| 查看账户 | GET /investment/account → Investment.account → account_view | 同一投资事实版本；可发起行情子进程 | 整体占重任务槽，连成本与数量一起拒绝 | Extend | heavy_role 将整个 GET 归为 user 重任务 |
| 暂缓期间查看行情参考 | MarketData.query | 现有有时效的行情缓存 | 无只读缓存模式 | Extend | 复用现有 TTL、MAX_STALE、来源时间和未知语义 |
| 恢复后刷新账户 | useAccount | 页面投影，无业务写入 | 只识别 HTTP resource_deferred | Extend | 识别 quotes_deferred，保留本地事实并继续自动重读 |

全部判断由程序执行，不涉及模型推断。保持鉴权、原任务版本、取消、租约与授权不变，无数据库迁移。

macOS 正常压力下，余量估算计入文件缓存；不累加匿名内存、压缩内存或全部 inactive。free 中已包含 speculative；额外文件缓存先扣 speculative，purgeable 与文件缓存取较大值避免重叠。未知/异常探针不补为正常；存在进程内存限额时不以主机缓存扩大限额。高/严重压力仍阻止新重任务；保留三次连续健康采样恢复、单重任务并发和进程 RSS 预算。

内核字段依据：[XNU vm_statistics.h](https://github.com/apple-oss-distributions/xnu/blob/main/osfmk/mach/vm_statistics.h) 和 [host.c](https://github.com/apple-oss-distributions/xnu/blob/main/osfmk/kern/host.c)。估算代表正常压力下的可回收空间，不是保证可分配内存，也不宣称等同活动监视器的缓存数字。

账户 GET 保留原鉴权，读本地事实不占重任务槽。仅实际获取新报价时申请原 ResourceGate.slot；槽不可用时只查 MarketData 缓存，不启动 provider。没有报价的市值/盈亏仍为未知，成本和计数正常；旧报价沿用原时间与 stale 标记。前端显示“等待行情”，恢复后自动重读。已有聊天投资事实读取继续复用同一 Investment 服务；没有新增业务写入或独立 Tool。

## 验证计划

1. 先失败证据：账户 GET 在资源暂缓时返回 409；缓存只读参数尚不存在；macOS 测试 helper 尚不存在。
2. 聚焦回归：缓存充足/低余量/高压力/未知探针、受限进程；账户鉴权、暂停/恢复、并发占槽、缓存过期、不把缺报价置零。
3. check/build；构建两平台运行包与 preview.6 入口，检查 SHA 和包清单。
4. 实际候选本机安装、当前 token 首次进入、浏览器账户读取/刷新、受控压力暂停与恢复；不人为耗尽机器内存。
5. npm 发布由用户执行；Linux 本轮仅提供命令，实机结果待用户反馈。

## 本轮证据（2026-11-05）

候选 `1.0.0-preview.6`，未发布；本机测试目录 `artifacts/npm-preview-6/`。第一次打包清单复用旧 UI 摘要，被装配校验拒绝；已重新生成 profilesSha256，从另一个全新目录完整安装并通过。失败目录保留用于审计，未改写用户实例。

| 验收项 | 结果 | 证据与边界 |
| --- | --- | --- |
| 实际 tarball 安装、认证入口与刷新 | passed | `normal-report.json`；独立实例，复用本任务已校验 Python 下载缓存，重新安装依赖 |
| 真实 macOS 内存采样 | passed | `real-memory.json`；normal、约5476MiB可用估算、heavy pass |
| 暂停中账户可读、普通保存 | passed | `controlled-report.json`；真实界面录入合成持仓，成本1000/数量1，行情等待，provider调用0 |
| 恢复自动重读、再次暂停显示缓存 | passed | 同上；无需点击刷新，市值更新到1200；再次暂停无新provider请求；保留来源时间 |
| 完整重启后持久性 | passed | `controlled-restart-report.json`；合成实例重启后成本和数量仍可读 |
| 窄屏和页面错误 | passed | `narrow.png`、`blocked.png`；390px账户文字可读，页面错误为空 |
| 源码与最终运行包一致 | passed | `final-artifact-audit.json`；两平台各583个文件逐字节比对，3个npm包摘要核验 |
| Linux 实机、registry安装、真实模型和真实行情 | not-tested | Linux由用户执行；包待手动发布；本轮压力切换与报价为受控合成 |

支持检查：check/build通过；Python聚焦46项通过；Node聚焦27项通过、1项Linux实机探针按平台跳过。追加的fresh blocked、槽占用缓存与低可回收内存场景亦通过。

本轮没有更改 npm 标签，没有发布、提交或更新 PR；原用户默认实例未修改。发布与试用步骤位于 `artifacts/npm-preview-6/packages/发布与试用.md`；普通 start 保持已安装版本，已有实例需显式 upgrade。

最后后台冒烟 `npm run smoke`：12/12通过。覆盖实际CLI、DSH、工具、Python API、SQLite、鉴权、幂等、截断失败、显式重试、采集失败、取消与重启；使用合成模型和行情。报告：`artifacts/smoke/2026-11-05T09-55-52-829Z-52bf4825/report.json`。本轮验收状态：本机修复候选 Ready；Linux/registry/真实研究仍为 not-tested。
