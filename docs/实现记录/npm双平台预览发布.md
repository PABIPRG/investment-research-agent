# npm 双平台预览发布

目标：以 `1.0.0-preview.5` 测试候选整合 PR #31 的平台选择和已发布 preview.4 的安装能力。候选只使用 `preview` 标签，不替换现有 `next` / `latest`。Linux 验证由用户自行执行，代理本轮不访问服务器。

## 整合核查（2026-11-05）

| 能力 | 分支 | 工作区 | PR | HEAD / 基线 | 工作区状态 | 重叠文件 | 依赖 | 验证证据 | 验证欠项 | 就绪判断 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Linux 修复与平台索引 | codex/linux-npx-uat | 当前独立工作区 | #31，未合并 | 6b0fb1a / b11cde5；main 720e503 的文件树与 b11cde5 一致 | 整合前 clean | entry/install/release/resources/tests | 固定 Python 与各平台锁 | 31 项聚焦通过；12 项后台冒烟；此前 Linux 私有候选验收 | 新公开入口未在 Linux 运行 | 源码 ready，公开候选待验收 |
| 已发布 npm 安装能力 | codex/huohuo-npm-only | huohuo-npx-installer | 无 | 2b878d9；改动未提交 | dirty，未修改原工作区 | artifact/entry/install/release/resources/tests；新增 install-ui/status-ui | bundled 资源、固定上游 wheel URL | 实际 preview.4 CLI 与当前源构建逐项对照；差异主要为后续安装计划排版 | 原分支缺提交来源记录 | 用户明确授权整合后发布；按源文件 SHA 留存来源 |

串行整合保留下载重试、进度、确认计划与状态查看，再合入 Linux 内核/cgroup 修复和平台选择。持久安装优先级沿用 PR #31：普通启动、修复和续装不因新索引自动换目标；缺少旧资源时给出使用旧版本继续的提示。新版本升级仍走既有事务、备份与兼容检查。

原工作区未提交文件的来源摘要保存在本任务 `artifacts/npm-preview-5/integration-source.json`，与已发布 CLI 的差异保存在同目录 `published-source-diff.patch`。未导入另一个工作区的 GitHub workflow 或实例/凭据。

## 分发结构

| 包 | 环境 | 内容与限制 |
| --- | --- | --- |
| @pab-iprg/huohuo | Node 24.8+、Node 主版本 24 | 同一入口与平台索引；四个文件，通过固定版本 optionalDependencies 自动选择资源 |
| @pab-iprg/huohuo-assets-darwin-arm64 | macOS Apple Silicon；Darwin 25.6 起的当前验证范围 | 仅运行包与 Python 依赖下载清单；不含安装脚本 |
| @pab-iprg/huohuo-assets-linux-x64 | Ubuntu 24.04 x86_64 / glibc；内核 6.8 起的当前实验范围 | 同上；Linux ARM、musl、其他发行版未验收 |

三个包版本一致，资源包由 npm 的 `os` / `cpu` 字段过滤；安装器再核对平台、glibc 与资源包身份/版本，并对资源内容执行 SHA 校验。入口不下载另一平台的资源包。Python 从固定官方地址获取，其余 wheel 按固定官方文件 URL 和 SHA 下载；jsonpath 使用发行侧已构建的纯 Python wheel。完整离线包与旧版随入口 assets 仍可读取。

`scripts/pack-npm-preview.mjs <索引> <SHA资源目录> <输出目录> <版本>` 只打包，不自动发布。新入口使用同版本静态资源包；Linux 声明为受控实验，不因 npm 可下载而升级为正式支持资格。资源预算沿用已记录的试验策略，不是最低配置或容量承诺。

## 验收与发布顺序

1. check/build、安装/升级/下载回归、资源包身份及打包文件清单检查。
2. 从新目录安装实际 macOS 候选，使用当前进程完整认证地址进入浏览器；验证刷新、保存测试自选、停止与重启后数据保留。
3. 先发布两个固定平台资源包，再发布同版本入口到 `preview`。核对 registry 返回的包摘要和依赖元数据，再从 registry 实际运行入口。
4. 向用户提供精确版本 Linux 命令，独立 home、前台生命周期和停止方法；Linux 的此次安装/浏览器/重启/升级为 `not-tested`，由用户执行后依据输出补记，不自行连接验证。

验证责任：本机与 registry 由当前任务完成；Linux 实机由用户执行。公开正式支持、`next` 推进、无人值守服务与 Tailscale 入口不在本次发布中自动处理。测试目录与备份保留；通过受管 stop 正常退出，不恢复旧数据库覆盖新数据。
