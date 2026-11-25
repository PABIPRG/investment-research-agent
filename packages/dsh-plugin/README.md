# 火火 DSH 插件

用自己的 DSH 查看 A 股持仓、自选股和研究委托。

**DSH 是你和火火对话的入口，火火实例负责保存持仓、执行研究委托。** 你可以直接打开火火自带的网页，也可以用自己的 DSH。使用自己的 DSH 时，它会通过火火插件访问实例，把你的委托交给火火，再把结果展示给你。

![DSH 通过火火插件访问实例，实例执行委托并把结果返回给 DSH](https://raw.githubusercontent.com/PABIPRG/investment-research-agent/main/docs/architecture/dsh-instance.svg)

## 火火应该装在哪台设备上？

- **本机常驻**适合平时就开着的电脑。DSH 和火火实例都在这台电脑上。关掉 DSH，火火仍能工作。电脑休眠或关机期间，委托无法按时执行。
- **服务器常驻**适合经常合盖或带走笔记本的人。把火火实例装在局域网里一台常开的小主机上。即使笔记本关机，小主机仍会处理委托。回到局域网后，打开 DSH 就能看结果。

## 安装

准备 Node.js 24.x（至少 24.8.0）或 26.x。先安装 DSH，再安装火火插件。已有 DSH 可跳过第一行。[DSH 官方 npm 说明](https://www.npmjs.com/package/@deepseek-ai/dsh)

```sh
npm install -g @deepseek-ai/dsh
dsh plugin --profile web add @pab-iprg/huohuo-dsh
dsh web
```

## 连接火火

打开 DSH 终端给出的完整网址，进入 **设置 → 火火连接**。

- **火火在本机**：在本机运行 `npx --yes --prefer-online @pab-iprg/huohuo@next local`，填写它显示的本机实例目录。
- **火火在服务器**：在局域网服务器运行 `npx --yes --prefer-online @pab-iprg/huohuo@next server`，在设置页选择「服务器」，粘贴配对链接，点击「连接火火」。链接限用一次，10 分钟有效；过期后重新运行服务器启动命令即可获取。

连接成功后会重新加载完整火火界面，可直接使用对话、委托、持仓与自选、提醒设置和成果下载。以后按需打开 DSH 即可。运行火火的设备重启后，服务会自动恢复。

## 安装遇到问题？

当前验证的 DSH 版本是 `0.2.1-rc.2`。若新版 DSH 出现兼容问题，可运行 `npm install -g @deepseek-ai/dsh@0.2.1-rc.2` 后重试。如果安装插件时提示找不到 `pnpm`，请先运行 `npm install -g pnpm`。

[火火本体](https://www.npmjs.com/package/@pab-iprg/huohuo) · [使用许可](https://github.com/PABIPRG/investment-research-agent/blob/main/LICENSING.md)
