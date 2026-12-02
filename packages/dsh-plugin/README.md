# 火火 DSH 插件预览版

[中文产品介绍](https://github.com/PABIPRG/investment-research-agent/blob/main/README.md) · [English introduction](https://github.com/PABIPRG/investment-research-agent/blob/main/README.en.md)

在 DSH 中使用火火投研工作空间。插件准备私有 Python 业务环境并保存研究、持仓、自选与委托数据。本包为单插件预览实现；研究、来源发现、策略计划和通知循环已通过受控联通验证，真实模型及完整产品验收仍待后续完成。是否已发布以 npm 注册表为准。

## 安装候选

宿主锁定 `@deepseek-ai/dsh@0.2.1-rc.2`，Node 24.8+（24.x 或 26.x）。先安装 DSH，再用原生包管理安装经核验的候选 tarball：

```sh
dsh plugin --profile web add /absolute/path/to/huohuo-dsh-candidate.tgz
dsh web
```

首次进入必须打开当前进程打印的完整带 token 地址。准备期间页面显示阶段及下载进度；失败后可重试，取消后保留数据。安装会下载已固定并校验摘要的 Python（当系统无兼容解释器）与业务依赖；无需另装独立火火产品。本轮实机验收平台以仓库阶段验证记录为准。

业务依赖默认从 PyPI 获取。连接失败、读取超时、响应在声明长度之前中断或找不到当前平台需要的锁定包时，火火依次尝试清华和中科大的 PyPI 镜像，并校验依赖的版本和 SHA-256。持续传输的业务依赖下载可超过 10 分钟。托管 Python 归档也可通过 GitHub Release API 下载同一份文件，仍校验文件大小和 SHA-256。

下载不完整时会绕过本轮后续尝试的 pip 缓存，保留已有缓存文件和业务数据；显式指定单一索引时最多原源重试一次。收到完整文件但摘要不匹配时仍停止安装，不绕过摘要检查、不自动接受其他文件。

管理员如需限定为自己的镜像，可在启动 DSH Web 的环境中设置 `HUOHUO_PLUGIN_PIP_INDEX`，值为不含凭据、查询参数或片段的 HTTPS 索引地址（含 `/simple` 路径）。显式指定后，业务依赖仅使用该索引；该设置只作用于插件的 pip 子进程。

本机与服务器都运行同一套 DSH + 本插件。服务器场景通过浏览器访问服务器 DSH，由部署方配置网络访问；不在本机插件中配对另一火火服务。关闭浏览器后任务继续，停止 DSH 则收束业务组件。

## 数据、更新与回退

业务数据位于对应 DSH Profile 的 `huohuo-data`，与插件安装目录分开。DSH 原生卸载插件保留该目录；同一 Profile 重装后复用。不要直接编辑运行锁、环境完成标记或业务数据库。

首次启动会通过 DSH 原生工作区登记表自动准备 `huohuo-data/conversation-workspace`，无需服务器提供桌面“文稿”目录。已有工作区、会话历史或主动删除的默认工作区不会被自动替换；对话文件随 Profile 保留。目录准备失败会明确显示错误，修复写入权限或磁盘空间后可点击“重试准备”。

本版本不会自动发现、接管或迁移旧独立产品的 `~/.huohuo`。旧用户直接安装本插件会进入该 Profile 的新业务目录；不要通过替换数据库、复制旧 `instance.json` 或符号链接自行接管。已有用户数据迁移尚未提供。

更新或回退均由 DSH 原生插件管理重新安装明确的包。普通升级只更新该插件；DSH 重启后，由插件复用通过检查的 Python 环境。只有依赖锁或 Python 解释器身份变化、或环境检查失败时才重新准备依赖，无需全量重装 DSH。npm 包安装完成与业务环境就绪是两个状态。新环境准备失败时保留旧环境和数据库；重新安装兼容旧包可恢复。数据库含目标包不认识或摘要变更的迁移时会拒绝启动，不自动恢复旧数据库覆盖新数据。保留上一份安装包以便回退。

模型凭据在 DSH「设置 → 模型」中管理。插件后台模型桥仅受控验证，真实模型及完整后台产品验收尚未完成。

模型服务、资料查询、通知与宿主反馈会按各自配置联网。数据接收方、DSH 反馈遥测以及完整备份、恢复和清理步骤见[数据与隐私说明](https://github.com/PABIPRG/investment-research-agent/blob/main/docs/数据与隐私.md)。安全报告及维护范围见[安全策略](https://github.com/PABIPRG/investment-research-agent/blob/main/SECURITY.md)。

插件包不包含受控模型与合成资料。仓库的双入口验收脚本另行加载这些测试组件，只用于安装与运行回归，不能替代正常模型使用。维护者已完成 Linux 内部运行验证，确认运行稳定、资源占用不大；内部实例不对外开放。Windows 原生运行、真实通知与定量稳定性基准分别记录，跨平台 CI 契约测试不替代这些验收。见[当前运行验证状态](https://github.com/PABIPRG/investment-research-agent/blob/main/docs/运行验证状态.md)。

四类运行诊断日志各保留当前文件及三份轮转，每份最多 2 MiB，合计最多 32 MiB；过大的诊断条目或写入过载会记录省略计数。成功启动后，仅回收超过 30 天且能够确认归属的旧 Python 环境，保留当前和上一可回退环境。无法确认、损坏或未完成的环境会保留。业务数据库、研究证据、运行回执、SDK 会话、成果及备份长期保留，不自动删除；下载缓存也暂不自动清理，因此整个实例仍会随业务量增长。

本项目维持现有非商业许可及个人投资补充许可，以“源码可用插件”参与生态；不宣称采用 OSI 开源许可证。具体使用权限以许可文件为准。

2026-12-02 本次源码已将 `ws` 升至 `8.23.0`，本地 npm 审计与凭据扫描通过；上述结果对应源码验证，发行状态需单独核对。插件发行包与用户独立安装的 DSH 宿主须分别核对，本仓库的依赖覆盖不会随插件自动修改用户宿主。详见[安全维护记录](https://github.com/PABIPRG/investment-research-agent/blob/main/docs/安全维护.md)。

[架构与阶段验收](https://github.com/PABIPRG/investment-research-agent/blob/main/docs/单插件架构与阶段验收.md) · [使用许可](https://github.com/PABIPRG/investment-research-agent/blob/main/LICENSING.md)
