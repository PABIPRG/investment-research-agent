# 火火独立 Profile 安装

## 目标与边界

新装用户执行一次 `npx @pab-iprg/huohuo-dsh@latest setup`，以后用 `dsh huohuo` 启动。只有发布了带 setup 的包，这条 npm 命令才可用。安装仍需要兼容的 Node、DSH 和 pnpm。火火不后台启动服务，也不注册 npm 生命周期脚本。

### 如何选择入口

| 当前情况 | 操作 | 记录在哪里 |
| --- | --- | --- |
| 第一次安装，希望保留原有 Web | 先按 [README](../../README.md#开发者指导) 安装本地候选，再运行 `dsh huohuo` | 首次启动后位于 `$DSH_HOME/profiles/huohuo/huohuo-data` |
| 平时只用 DSH | 在火火终端按 Ctrl+C 正常退出，再运行 `dsh web` | 仍使用原来的 Web 配置 |
| 以前在 web 中装过火火 | 参照[迁移说明](火火独立Profile迁移.md)执行 `migrate`。若只用 setup，新火火会从空的业务库开始 | 旧记录保留在 `$DSH_HOME/profiles/web/huohuo-data` |
| 更新或重装已有插件 | 停止对应的 DSH，用 `dsh plugin --profile huohuo add` 加上兼容版本的包名或本地包绝对路径。旧安装将 Profile 名换成 `web` | 复用同一 Profile 下的记录 |
| 已有同名目录或卸载后留下原目录 | setup 不接管该目录。先确认归属并备份，再用 DSH 原生管理器恢复原插件 | 不删除目录，也不要用模板替换已有 Profile |

未设置 `DSH_HOME` 时使用 `~/.dsh`。安装和启动应使用同一用户和同一 `DSH_HOME`。每次启动都要从终端显示的完整认证地址进入，认证后浏览器会去掉 token。退出浏览器不会停止后台任务。原生 Web 若已有旧火火插件，迁移、冲突处理和恢复方法见[老用户切换指南](../老用户切换指南.md)。

### 安装时各组件的职责

| 能力 | 负责方 | 安装时的使用方式 |
| --- | --- | --- |
| Profile 名称与路径 | DSH | 沿用 DSH_HOME、内置 web 模板和自定义 Profile 命令 |
| 依赖安装与插件登记 | DSH 与 pnpm | 用 dsh plugin 安装与 setup 同一版本的插件 |
| 安装顺序与冲突保护 | distribution | 在私有临时目录完成安装，核验后移入 profiles/huohuo |
| 启动、认证、设置 | DSH | 沿用当前进程的认证地址和模型设置 |
| 业务准备与业务数据 | 现有插件和 sidecar | 首次启动才准备，存入对应 Profile 的 huohuo-data |

## 实施顺序与失败处理

1. 先测试首次安装、重复执行、重名、宿主不兼容、安装失败、装配不全和并发创建。安装器只处理固定的 huohuo，不接收自选 Profile 名称。
2. 仅在全新的临时 DSH_HOME 中执行 DSH 的模板替换。直接向空自定义 Profile 添加插件只会得到 Base。模板替换会移除原目录，绝不对用户的现有 Profile 执行。
3. 使用官方插件管理器安装，复用 `componentRelease` 校验清单和每份文件的 SHA-256，再验证 Base、Web、火火三层装配。通过后在同一文件系统内移入目标目录。失败时只清理本次临时目录，保留已有目标。
4. 已安装时不重复初始化、不升级、不降级。用户显式选择旧 Profile 升级或启用新的独立 Profile。`setup` 不读取旧业务库、不迁移、不卸载 web 上的插件。独立的 `migrate` 子命令另有用户确认与备份流程。
5. 只在现有插件包增加显式 setup 入口。打包时将宿主 peer 设为 npm 可选依赖，防止 npx 临时安装另一套 DSH。保留原有宿主版本声明，setup 还会核对实际 DSH 版本。
6. npm 安装使用当前包的精确版本。用本地 `.tgz` 时向 setup 传递同一文件的路径，保存绝对文件依赖。仅此模式关闭临时 pnpm 锁文件，避免移动后其中的相对路径失效。

## 验收范围

按深度验收覆盖持久化与原配置保护风险。使用全新隔离目录、真实 DSH 与插件包，验证首次安装、失败重试、重复安装、原 Web 保持、两种启动命令、完整认证入口、刷新以及重启后业务记录。模型与行情使用受控样例，不触发真实通知或接入已有实例。不同 Profile 仍可能共享同一 DSH_HOME 的全局设置、凭据或会话资源，不能当作账号隔离。

## 2026-12-15 本地受控验收

Linux x64，Node 24.23.0，npm 11.21.3，DSH 0.2.1-rc.2，pnpm 10.20.0，Python 3.13.13，Chromium 140。宿主和 pnpm 安装在独立目录。使用全新 HOME、缓存、端口与业务库，安装和重启沿用同一 DSH_HOME。

测试的是本地打包产物，沿用源码模板版本号 `0.1.0-preview.23`，共 382 个文件，SHA-256 为 `857b618a80825eba96ac08416c2e3fc622a778e55295d71becb3394d77ffae50`。此版本号仅用于构建，不能从 npm 按该版本号取得本次改动。实际发布需使用新版本号。

| 检查 | 结果 | 证据与边界 |
| --- | --- | --- |
| 自动创建与包管理 | 通过 | 在回环测试注册表用真实 npx 按包名安装。仅请求火火元数据和 tarball，DSH 注册了 Base、Web 和火火，保存精确版本。本地 `file:` 安装也通过 |
| 已有用户 | 通过 | 在默认路径的全新 HOME 内用公开的 preview.42 模拟旧安装，增加合成记录和自定义补丁。安装包不匹配时停止，换正确包后重试成功。旧 Web 下 391 个文件内容与修改时间一致 |
| 冲突及恢复 | 通过 | 同名陌生目录和自选 Profile 参数被拒绝。不可用的注册表未留下半成品，改用本地包成功。显式移除原插件保留旧记录，在独立 Profile 卸载重装仍保留该 Profile 的记录 |
| 重复安装 | 通过 | 使用同一包再次运行 setup，目标 Profile 内容与修改时间未变。受控测试还覆盖安装中出现同名目录、符号链接、宿主版本不符和组件内容损坏 |
| 源码检查 | 通过 | `npm run check`、`npm run build`、`npm run plugin:pack` 通过。114 项聚焦测试通过，含真实 tarball 离线入口测试。系统 Python 缺少 pip，已使用新建的 Python 3.13 虚拟环境复验 |
| 首次启动和切换 | 通过 | 独立安装的 DSH 分别执行 `dsh huohuo` 和 `dsh web`，只额外指定私有测试补丁、本机监听地址、独立端口和禁用自动打开。首次准备从备用源成功下载并校验依赖。Chromium 用每个进程打印的完整认证入口进入并刷新，分别看到火火首页、原生 DSH 首页。窄屏亦可加载火火导航 |
| 宿主共享范围 | 已核实 | 在空的 DSH_HOME 中首次启动火火，原生 Web 工作区列表也可见自动登记的 `conversation-workspace`。切换 Profile 不会隐藏同一用户的所有宿主资源 |
| 业务与重启 | 通过 | `npm run smoke` 使用受控模型、合成行情、实际 SDK 和 SQLite。正常退出，重复 setup，切换至 web 后再回到 huohuo。`npm run smoke -- --restart` 确认身份、研究结果、证据和事件序列一致，未重复执行。测试进程均已正常退出 |
| 对外发布与其他平台 | 未验证 | 未上传本包，没有从公开 npm 安装新版本，未运行远程 CI 或部署。尚未在 macOS 与 Windows 原生环境验收本次改动，未接入真实模型、真实行情或外部提醒 |

**验收结论**　本地 Linux 受控安装、切换和数据保留通过。此结论仅适用于上述候选。发布后需要对实际 npm 包名与版本重新验证。

### 老用户操作指南复验

同步[中文指南](../老用户切换指南.md)、[英文指南](../老用户切换指南.en.md)和插件 README 后，重新打包的 SHA-256 为 `49e400fbd83635bd39d814185ab84b310e30c2805fb821e6811411ddd0465561`。与上述候选逐文件比对，只有包内 README 和记录其摘要的组件清单发生变化。

用这份包重新验证了本地测试注册表按包名安装和本地 tarball 安装。在专用临时目录中，先保留原来安装在 Web 的 preview.42，再创建独立火火。使用 DSH 从 Web 移除火火后，检查两个 Profile 的装配和合成记录。将原版 tarball 装回 Web，旧记录仍在，独立火火目录内容与修改时间未变。再次移除 Web 中的火火后，两个 Profile 的插件装配符合预期。此前的浏览器验收对应上表候选。

### 复现检查

要复现安装保护测试，可从源码根目录运行以下命令。Python 测试环境应包含 pip。真实启动须另用全新 HOME、DSH_HOME 和独立端口，不能借用日常实例或旧业务库。

```sh
npm run check
npm run build
npm run plugin:pack
node --test tests/profile-setup.test.mjs tests/plugin-package-boundary.test.mjs tests/github-release.test.mjs lib/tests/bootstrap-catalog.test.js
```
