# 火火 DSH 插件预览版

[中文产品介绍](https://github.com/PABIPRG/investment-research-agent/blob/main/README.md) · [English introduction](https://github.com/PABIPRG/investment-research-agent/blob/main/README.en.md) · [老用户切换指南](https://github.com/PABIPRG/investment-research-agent/blob/main/docs/老用户切换指南.md) · [Guide for existing users](https://github.com/PABIPRG/investment-research-agent/blob/main/docs/老用户切换指南.en.md)

在 DSH 中使用火火投研工作空间。插件准备私有 Python 业务环境并保存研究、持仓、自选与委托数据。本包为单插件预览实现；研究、来源发现、策略计划和通知循环已通过受控联通验证，真实模型及完整产品验收仍待后续完成。是否已发布以 npm 注册表为准。

## 首次安装

> 如果原来通过 `dsh web` 使用火火，请先看[老用户切换指南](https://github.com/PABIPRG/investment-research-agent/blob/main/docs/老用户切换指南.md)。保留记录请直接使用下方的 `migrate`，跳过 `setup`。
>
> 当前火火仅通过本插件 `@pab-iprg/huohuo-dsh` 安装在独立 Profile `$DSH_HOME/profiles/huohuo`（默认 `~/.dsh/profiles/huohuo`）中，并通过 `dsh huohuo` 启动。更早的独立程序 `~/.huohuo`（`@pab-iprg/huohuo`，`1.0.0-preview.*` / `1.0.0`）以及更早的 `$DSH_HOME/profiles/investment-research` 均已停更，不属于当前 `huohuo` 独立 Profile，不能当作现有新版火火复用，也不在 `migrate` 范围内。

**1. 检查 Node.js 版本**

```sh
node --version
```

新装推荐使用 [Node.js](https://nodejs.org/) 24.x（24.22.3 及以上）或 26.x（26.13.1 及以上）。尚未安装 DSH 时，除查看 `@pab-iprg/huohuo-dsh@latest` 的 `engines` 外，还必须用 `npm view @deepseek-ai/dsh engines --json` 核对目标 DSH 对 Node.js 的要求；若本机 Node.js 不满足要求，应先升级 Node.js（或经确认选择兼容的 DSH 版本），不要退回复用已停更的 `~/.huohuo`。

**2. 安装 DSH 和 pnpm**

两者都已安装就跳到第 3 步。只缺一个时，可以[单独安装](https://github.com/PABIPRG/investment-research-agent/blob/main/README.md#常见问题)。

```sh
npm install -g @deepseek-ai/dsh pnpm@10.20.0
```

**3. 安装火火（只需一次）**

```sh
npx @pab-iprg/huohuo-dsh@latest setup
```

`setup` 会准备并检查 Python 和业务依赖。看到运行环境已就绪后，运行下面的命令打开火火。以后启动也只需这一条。

```sh
dsh huohuo
```

`setup` 只需运行一次。它根据 DSH 自带的 Web 模板创建 `huohuo`，通过 DSH 安装同一版本的火火。已有完整安装会保留。同版本首次准备中断时，可以重跑 `setup`。旧插件不兼容当前 DSH 时会提示检查升级，遇到同名但无法识别的目录会停止。`setup` 不会改动 `web` 或启动后台。

使用已核验的本地包时，选择路径较短的固定目录，避免 pnpm 的缓存文件名过长。将 `pkg` 换成实际路径，离开源码目录再安装，保留文件以供 pnpm 后续使用。

```sh
pkg=/absolute/path/to/huohuo-dsh-candidate.tgz
cd "$HOME"
npx "file:$pkg" setup --tarball "$pkg"
dsh huohuo
```

## 迁移旧 Web 安装

保持原账号和 `DSH_HOME`，停止相关 DSH 进程，保留旧插件。执行一次以下命令，检测到旧安装后输入 `y` 确认。已有本地包时，使用 `npx "file:$pkg" migrate --tarball "$pkg"`。

```sh
npx @pab-iprg/huohuo-dsh@latest migrate
```

程序会备份整个 DSH 目录，迁入业务库和成果，保留实例身份与旧数据，验证后从 `web` 移除火火插件。没有旧安装会直接退出。独立环境已有业务记录时停止。请保留私有备份和原有工作区，首次启动后核对记录和提醒。

## 日常启动

| 要打开的环境 | 在终端运行 |
| --- | --- |
| 火火投研工作空间 | `dsh huohuo` |
| 原生 DSH Web | `dsh web` |

火火独立 Profile（`$DSH_HOME/profiles/huohuo`，通过 `dsh huohuo` 启动）和原生 DSH Web 可以在两个终端同时运行，顺序不限。火火默认使用系统分配的空闲端口，原生 Web 仍默认使用 3080。两个 Profile 的业务目录各自独立，同一个 `DSH_HOME` 下仍共享工作区列表等宿主资源。

关闭网页后，在本机再次运行 `dsh huohuo` 会打开已有火火的首页，后台任务继续运行。再次运行时带上 `--no-open` 只检查状态。通过 SSH 启动时不会自动打开浏览器。若浏览器没有打开，请使用原终端打印的完整认证网址。

需要固定端口时，首次启动可用 `dsh huohuo --port 3180`。如需改用其他端口，先在原终端按 Ctrl+C 停止火火。旧版本启动的进程需要先退出，再用新版启动一次。

首次进入必须打开当前进程打印的完整带 token 地址。一般启动只检查本地环境。安装和更新会按需下载并核对 Python（系统没有兼容解释器时）和业务依赖。直接通过 DSH 安装、迁移后首次进入或环境损坏时，页面可能显示补装进度。失败后可重试，取消后保留数据。无需另装外部独立程序（更早的 `@pab-iprg/huohuo` / `~/.huohuo` 已停更，不应作为当前火火启动或复用）。本轮实机验收平台以仓库阶段验证记录为准。

在 DSH 0.3 上，从其他网站点击提醒链接可能遇到 403。请复制原提醒链接，直接粘贴到已登录火火的浏览器地址栏中打开。

业务依赖默认从 PyPI 获取。连接失败、读取超时、响应在声明长度之前中断或找不到当前平台需要的锁定包时，火火依次尝试清华和中科大的 PyPI 镜像，并校验依赖的版本和 SHA-256。持续传输的业务依赖下载可超过 10 分钟。托管 Python 归档也可通过 GitHub Release API 下载同一份文件，仍校验文件大小和 SHA-256。

下载不完整时会绕过本轮后续尝试的 pip 缓存，保留已有缓存文件和业务数据；显式指定单一索引时最多原源重试一次。收到完整文件但摘要不匹配时仍停止安装，不绕过摘要检查、不自动接受其他文件。

管理员如需限定为自己的镜像，可在启动 DSH Web 的环境中设置 `HUOHUO_PLUGIN_PIP_INDEX`，值为不含凭据、查询参数或片段的 HTTPS 索引地址（含 `/simple` 路径）。显式指定后，业务依赖仅使用该索引；该设置只作用于插件的 pip 子进程。

本机与服务器都运行同一套 DSH + 本插件。服务器场景通过浏览器访问服务器 DSH，由部署方配置网络访问；不在本机插件中配对另一火火服务。关闭浏览器后任务继续，停止 DSH 则收束业务组件。

## 版本兼容性

本包的 `engines.dsh` 为 `*`。DSH 正式版和预发布版均可尝试。版本读取失败、未验证的宿主或 Node.js 超出声明范围时，火火只提示并继续。安装和启动会检查 Web 组件、工作区、连接和模型接口。缺少必需接口时，请按提示检查宿主安装。部分旧版 DSH 将已发送的委托和摘录引用显示为普通文本，无法点击跳转。

用 `dsh --version` 和 `node --version` 查看本机版本。火火插件自身声明的 Node.js 范围为 24.x（≥ 24.8.0）或 26.x，但安装与运行时必须同时满足目标 DSH 的要求（安装前可用 `npm view @deepseek-ai/dsh engines --json` 核对）。例如 DSH `0.3.0-rc.1` 至 `0.3.0-rc.5` 均需要 24.x ≥ 24.22.3 或 26.x ≥ 26.13.1。旧插件仍使用各自声明的范围，见[版本兼容性](https://github.com/PABIPRG/investment-research-agent/blob/main/README.md#版本兼容性)。

## 数据、更新与回退

业务数据默认位于 `~/.dsh/profiles/huohuo/huohuo-data`，设置过 `DSH_HOME` 时用该目录替代 `~/.dsh`，与已停更旧独立程序 `~/.huohuo` 路径独立、互不覆盖。DSH 卸载插件会保留业务目录，在同一 Profile 重装后可以复用。不要直接编辑运行锁、环境完成标记或业务数据库。

首次启动会通过 DSH 原生工作区登记表自动准备 `huohuo-data/conversation-workspace`，无需服务器提供桌面“文稿”目录。已有工作区、会话历史或主动删除的默认工作区不会被自动替换；对话文件随 Profile 保留。目录准备失败会明确显示错误，修复写入权限或磁盘空间后可点击“重试准备”。

确认目标版本兼容后，在终端按 Ctrl+C 停止火火，运行下面的更新命令。看到更新成功后再启动火火。升级 DSH 后旧插件即使无法加载，也可直接更新。

```sh
npx @pab-iprg/huohuo-dsh@latest update
dsh huohuo
```

指定版本时把 `latest` 换成支持 `update` 的精确版本号。使用已校验的本地包时，更新命令为 `npx "file:$pkg" update --tarball "$pkg"`。重复 `setup` 或 `npm update -g` 不会更新已有插件。无需重装 DSH。

`update` 先检查目标版本，依赖未变时复用已有环境。依赖变化时在独立目录中复用可校验的文件，其余从缓存安装或下载。部分带启动脚本的包即使版本未变，也可能需要在新目录重新安装。较早的环境缺少校验记录时，可能完整准备一次。环境通过检查后，才由 DSH 切换到指定版本。

- 准备期间失败或取消，插件尚未切换。可以继续用 `dsh huohuo` 打开原版，停止后重跑 `update`。
- 如果 DSH 切换失败，请先核对实际安装的版本。直接用 `dsh plugin --profile huohuo add @pab-iprg/huohuo-dsh@latest` 更新时，启动会按需补齐依赖。
- 需要降级时，用 DSH 原生命令安装兼容的指定版本。保留旧包和数据备份。目标包不认识已有数据库迁移或摘要不一致时会停止启动，不会以旧数据库覆盖新数据。

模型凭据在 DSH「设置 → 模型」中管理。插件后台模型桥仅受控验证，真实模型及完整后台产品验收尚未完成。

模型服务、资料查询、通知与宿主反馈会按各自配置联网。数据接收方、DSH 反馈遥测以及完整备份、恢复和清理步骤见[数据与隐私说明](https://github.com/PABIPRG/investment-research-agent/blob/main/docs/数据与隐私.md)。安全报告及维护范围见[安全策略](https://github.com/PABIPRG/investment-research-agent/blob/main/SECURITY.md)。

插件包不包含受控模型与合成资料。仓库的双入口验收脚本另行加载这些测试组件，只用于安装与运行回归，不能替代正常模型使用。维护者已完成 Linux 内部运行验证，确认运行稳定、资源占用不大；内部实例不对外开放。Windows 原生运行、真实通知与定量稳定性基准分别记录，跨平台 CI 契约测试不替代这些验收。见[当前运行验证状态](https://github.com/PABIPRG/investment-research-agent/blob/main/docs/运行验证状态.md)。

四类运行诊断日志各保留当前文件及三份轮转，每份最多 2 MiB，合计最多 32 MiB；过大的诊断条目或写入过载会记录省略计数。成功启动后，仅回收超过 30 天且能够确认归属的旧 Python 环境，保留当前和上一可回退环境。无法确认、损坏或未完成的环境会保留。业务数据库、研究证据、运行回执、SDK 会话、成果及备份长期保留，不自动删除；下载缓存也暂不自动清理，因此整个实例仍会随业务量增长。

本项目维持现有非商业许可及个人投资补充许可，以“源码可用插件”参与生态；不宣称采用 OSI 开源许可证。具体使用权限以许可文件为准。

本包将研报 PDF 解析库 `pypdf` 固定为 `7.2.0`，修复处理特定 PDF 时可能占用过多内存的问题。使用旧包时，需要更新火火并完成启动时的依赖准备。更新火火不会更改独立安装的 DSH 宿主。详见[安全维护记录](https://github.com/PABIPRG/investment-research-agent/blob/main/docs/安全维护.md)。

[架构与阶段验收](https://github.com/PABIPRG/investment-research-agent/blob/main/docs/单插件架构与阶段验收.md) · [使用许可](https://github.com/PABIPRG/investment-research-agent/blob/main/LICENSING.md)
