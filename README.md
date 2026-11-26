# 火火投研伙伴

火火围绕研究、持续委托、持仓与自选提供投研工作空间。新的交付目标是：**安装 DSH，再安装 `huohuo-dsh`，由插件准备业务组件并进入同一 DSH 中的火火界面。** 本机与服务器采用同一套架构；服务器上的 DSH 通过浏览器访问。

当前分支正在进行单插件改造，候选尚未发布，后台循环已完成受控联通，真实模型和完整产品能力尚未完成验收。安装与运行证据见[第一、二阶段验证](docs/单插件阶段一二验证.md)，宿主模型快照、错误和取消的受控验收见[第三阶段验证](docs/单插件阶段三验证.md)，后台统一装配见[第四阶段验证](docs/单插件阶段四验证.md)，业务双入口与缺陷修复见[第五阶段验证](docs/单插件阶段五验证.md)，交付裁剪与输入区精简见[第六阶段验证](docs/单插件阶段六验证.md)，模型失败诊断与本地稳定性见[第七阶段验证](docs/单插件阶段七验证.md)，小时级稳定性与连续升级进展见[第八阶段验证](docs/单插件阶段八验证.md)，一次性研究全历史分页见[历史分页验证](docs/单次研究历史分页验证.md)，模型等待与准备取消加固见[边界验证](docs/单插件模型等待边界验证.md)，完整检查见[候选检查记录](docs/单插件完整检查.md)，正式边界及后续门槛见[单插件架构与阶段验收](docs/单插件架构与阶段验收.md)。旧独立产品和服务器配对文档属于历史交付路径。

本地先验组合可直接按[DSH + huohuo-dsh 受控验证步骤](docs/单插件本地组合验证.md)操作；该流程使用独立配置与合成资料。

想亲自从安装开始验证，可使用[逐条原生命令与一键安装两种本地入口](docs/单插件双入口亲自验收.md)。这两条入口使用独立受控模型配置，正式插件仍由 DSH 原生包管理安装。

## 本地候选安装

准备 Node.js 24.x（至少 24.8.0）或 26.x，安装固定 DSH `0.2.1-rc.2`。原生插件包管理需要可用的 pnpm；本轮隔离验收使用 pnpm 10.20.0。

```sh
npm install -g @deepseek-ai/dsh@0.2.1-rc.2
dsh plugin --profile web add /absolute/path/to/verified-huohuo-dsh-candidate.tgz
dsh web
```

候选包从源码构建的 `artifacts/dsh-plugin/package-report.json` 取得，不把现有公开 npm 标签视作本次改造成果。打开当前 DSH 进程打印的完整带 token 地址。首次准备会显示进度，失败或取消后可重试；Python 与依赖保存在插件私有目录。

业务数据保存在当前 DSH Profile 的 `huohuo-data`；本版本不会接管旧独立产品的 `~/.huohuo`，也未提供已有用户库迁移。上述原生入口使用 DSH 模型设置；双入口验收脚本使用受控模型，两者的验收范围不同。

关闭浏览器后，只要 DSH 仍运行，后台任务可以继续。停止 DSH 或卸载插件会停止业务组件并保留数据。更新、回退及数据兼容规则见[插件说明](packages/dsh-plugin/README.md)。

## 从源码在本地运行（开发者 / 贡献者）

需要 Node.js 24.x（至少 24.8.0）或 26.x、npm 11.x 以及 Python 3.11+：

```sh
npm ci --ignore-scripts
python3 -m venv .venv
.venv/bin/python -m pip install -r sidecar/requirements.lock
export HUOHUO_PYTHON="$PWD/.venv/bin/python"
npm run check
npm run build
npm run plugin:pack
```

构建后用上述 DSH 原生安装命令安装报告中的候选包；隔离验收复现见[阶段验证记录](docs/单插件阶段一二验证.md)。Python venv 仅用于源码业务测试，消费者环境由插件准备。目录结构和聚焦回归见[开发指引](docs/开发指引.md)，安全上报见[安全策略](SECURITY.md)。

[插件说明与版本兼容](packages/dsh-plugin/README.md) · [使用与开发文档](docs/阅读入口.md) · [Skill 与 Tool 能力目录](docs/Skill与Tool能力目录.md) · [使用许可](LICENSING.md) · [贡献说明](CONTRIBUTING.md)

[磁盘保留规则与验证](docs/单插件磁盘保留规则与验证.md) · [代码交付、npm 与生态发布准备](docs/单插件代码交付与生态发布准备.md)
