# Windows x64 候选：发布与实机验收

候选 1.0.0-preview.7 已加入 Windows x64。当前只完成源码适配、本机跨平台回归与打包，Windows 实机尚未通过。发布由用户手动执行；本文记录的准备阶段未执行发布或修改next标签。本次候选先使用preview标签，Windows实机通过后再决定是否推进next。

## 在 Mac 本机发布候选

先把下面第一行替换为四个tgz所在的实际目录，再发布三个平台资源包；若使用交付ZIP，进入解压目录执行：

```sh
cd "/path/to/preview-packages"
npm publish ./pab-iprg-huohuo-assets-darwin-arm64-1.0.0-preview.7.tgz --access public --tag preview
npm publish ./pab-iprg-huohuo-assets-linux-x64-1.0.0-preview.7.tgz --access public --tag preview
npm publish ./pab-iprg-huohuo-assets-win32-x64-1.0.0-preview.7.tgz --access public --tag preview
```

等以下命令均返回1.0.0-preview.7后，再发布入口：

```sh
npm view @pab-iprg/huohuo-assets-darwin-arm64@1.0.0-preview.7 version
npm view @pab-iprg/huohuo-assets-linux-x64@1.0.0-preview.7 version
npm view @pab-iprg/huohuo-assets-win32-x64@1.0.0-preview.7 version
npm publish ./pab-iprg-huohuo-1.0.0-preview.7.tgz --access public --tag preview
```

本次入口先用preview标签，待Windows实机通过后再由用户决定推进next。不要因npm返回processing而盲目重发同版本；先等registry可读取。需要npm身份验证时，在自己的浏览器完成，不传密码或token。

## 在 Windows 电脑第一次启动

Node 26 的本次实机证据来自 macOS ARM64，Windows 仍需按本文在目标机验收。

目标为Windows10（19045起）/Windows11 x64、Node24.x（至少24.8）或26.x及随附npm11.x、普通用户权限、可联网。资源预算暂为实机测试策略，不是最低配置承诺。无需预先安装Python、编译器、Git Bash或开启开发者模式。

可以使用CMD或PowerShell，无需为了安装切换终端。两者启动的是同一个安装器。

CMD（命令提示符）：

```bat
node -p "process.platform + '/' + process.arch + ' Node ' + process.versions.node"
npx --yes --prefer-online @pab-iprg/huohuo@preview
```

PowerShell（npx.cmd是Node自带npx，可避免.ps1执行策略拦截）：

```powershell
node -p "process.platform + '/' + process.arch + ' Node ' + process.versions.node"
npx.cmd --yes --prefer-online @pab-iprg/huohuo@preview
```

普通用户默认目录是用户个人目录下的`.huohuo`，不依赖当前终端目录。安装器展示计划后输入y，再自动下载Windows Python和固定Windows依赖。Python包哈希已核验，内含vcruntime140.dll和vcruntime140_1.dll；安装阶段还会实际检查numpy/pandas/lxml/pydantic_core/AKShare及JS执行器能否加载。失败会保留原阶段，不要求你手动重建环境。

安装完成应自动打开本次认证浏览器入口。若没打开，使用当前终端打印的完整token地址，勿公开转发。模型凭据只在设置→模型填写。关闭浏览器不停止后台，Ctrl+C停止当前终端实例。

若测试机曾在默认目录安装过旧版本，普通启动仍保持旧版本；不要删除旧数据。可用独立目录进行本次首次安装测试。CMD使用百分号形式的环境变量：

```bat
npx --yes --prefer-online @pab-iprg/huohuo@preview start --home "%USERPROFILE%\.huohuo-windows-trial-01"
```

PowerShell使用`$env:`形式：

```powershell
npx.cmd --yes --prefer-online @pab-iprg/huohuo@preview start --home "$env:USERPROFILE\.huohuo-windows-trial-01"
```

## 实机验收顺序

1. 终端覆盖：CMD和PowerShell分别验证首次安装、Ctrl+C正常停止、再次启动及数据保留。可分别使用独立目录`.huohuo-cmd-trial-01`和`.huohuo-powershell-trial-01`，两种终端均按各自的环境变量语法填写路径。
2. 首装：记录Windows版本、Node版本和内存；确认不用系统Python/编译器即可安装完成。检查记录中的解释器路径在火火用户目录内。
3. 浏览器：确认进入首页，刷新仍登录；进入持仓与自选，手动添加一条明确标注测试的数据，确认保存后刷新仍在。设置中填写模型凭据后，可额外试一次真实对话；本候选没有替你验证模型。
4. 停止与重开：按Ctrl+C，终端应结束且不误报安装失败；再运行同一条npx命令，数据保留。可在第二个终端用`npx.cmd --yes @pab-iprg/huohuo@preview stop`测试正常停止。
5. 中断续装：如需模拟，在另一个全新`--home`目录安装，下载或安装过程中Ctrl+C，再运行同一版本/同一目录继续；不得清空目录作为恢复手段。
6. 资源/账户：普通环境下后台不应持续unknown；账户成本、数量和自选不应因后台暂停不可读。可用`npx.cmd --yes @pab-iprg/huohuo@preview status`查看状态，或doctor检查；输出中不要分享token/API key/完整实例配置。
7. 路径：可选在带空格/中文的独立`--home`目录重复关键步骤。不要求更改Windows系统设置。

遇到失败，返回错误正文和当前步骤（隐去凭据），先保留目录；据实修复后继续同一实例。Windows实际首装、Ctrl+C、DLL加载、浏览器、持久性和升级尚需以上实际结果，不能以本机模拟测试替代。


本机构建与聚焦回归通过；macOS受控后台冒烟12/12通过。Windows Python归档包含exe和VC DLL且哈希已核验；41项固定依赖的Windows适配标签和48条条件依赖已核对。Windows实机安装/浏览器/重启/原生探针仍为not-tested，以上本机证据不能替代实机结果。
