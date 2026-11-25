# 火火投研伙伴

火火是面向 A 股个人投资者的投研助手。

**DSH 是你和火火对话的入口，火火实例负责保存持仓、执行研究委托。** 你可以直接打开火火自带的网页，也可以用自己的 DSH。使用自己的 DSH 时，它会通过火火插件访问实例，把你的委托交给火火，再把结果展示给你。

![DSH 通过火火插件访问实例，实例执行委托并把结果返回给 DSH](docs/architecture/dsh-instance.svg)

## 火火应该装在哪台设备上？

- **本机常驻**适合平时就开着的电脑。DSH 和火火实例都在这台电脑上。关掉 DSH，火火仍能工作。电脑休眠或关机期间，委托无法按时执行。
- **服务器常驻**适合经常合盖或带走笔记本的人。把火火实例装在局域网里一台常开的小主机上。即使笔记本关机，小主机仍会处理委托。回到局域网后，打开 DSH 就能看结果。

## 本机常驻怎么启动

安装 Node.js 24.x（至少 24.8.0）或 26.x，在终端运行：

```sh
npx --yes --prefer-online @pab-iprg/huohuo@next local
```

首次按提示安装并授权开机启动。Windows 由系统计划任务提示输入当前账户密码。火火会打开网页，也会在终端显示本机登录地址。在「设置 → 模型」填写 API Key 即可开始对话。电脑重启后，火火会自动恢复。

## 服务器常驻怎么启动

在负责执行委托的那台设备上安装同样版本的 Node.js，以自己的普通用户运行：

```sh
npx --yes --prefer-online @pab-iprg/huohuo@next server
```

服务就绪后，复制终端显示的 **DSH 配对链接**。接下来回到自己的电脑，安装 DSH 和火火插件。已有 DSH 可跳过第一行。[DSH 官方 npm 说明](https://www.npmjs.com/package/@deepseek-ai/dsh)

```sh
npm install -g @deepseek-ai/dsh
dsh plugin --profile web add @pab-iprg/huohuo-dsh
dsh web
```

打开 DSH 终端显示的完整网址，进入 **设置 → 火火连接**，选择「服务器」，粘贴配对链接，点击「连接火火」。连接成功后会重新加载完整火火界面，可直接使用对话、委托、持仓与自选和提醒设置。配对只需一次。

配对链接 10 分钟内有效，只能使用一次。需要新链接时，在服务器上再运行同一条 `server` 命令。如果服务器有多个局域网地址，在命令末尾加 `--address 服务器的局域网IPv4地址`。请给服务器保留固定的局域网地址，并确保电脑能访问它的 TCP 18443 端口。

想让自己的 DSH 连接**本机**火火，也可以安装同一个插件，在「设置 → 火火连接」填写 `local` 启动时显示的实例目录。

要停止火火并关闭开机自启，运行 `npx --yes @pab-iprg/huohuo@next stop`。数据会保留。再次运行 `local` 或 `server` 即可恢复。

## 从源码在本地运行（开发者 / 贡献者）

需要 Node.js 24.x（至少 24.8.0）或 26.x、npm 11.x 以及 Python 3.11+：

```sh
npm ci --ignore-scripts
python3 -m venv .venv
.venv/bin/python -m pip install -r sidecar/requirements.lock
export HUOHUO_PYTHON="$PWD/.venv/bin/python"
npm run check
npm run build
```

构建完成后，按 [启动指引](docs/启动指引.md) 初始化独立本地实例并从进程输出的完整认证地址进入网页；目录结构、聚焦回归与打包说明见 [开发指引](docs/开发指引.md)，安全上报方式见 [安全策略](SECURITY.md)。

[插件说明与版本兼容](packages/dsh-plugin/README.md) · [使用与开发文档](docs/阅读入口.md) · [Skill 与 Tool 能力目录](docs/Skill与Tool能力目录.md) · [使用许可](LICENSING.md) · [贡献说明](CONTRIBUTING.md)
