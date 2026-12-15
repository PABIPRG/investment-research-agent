# Huohuo — Investment Research Companion

[中文](README.md) · [English](README.en.md)

Huohuo is a Chinese A-share investment research plugin for DeepSeek Harness (DSH). Use chat to explore financial reports, check market data and inspect sources. Save recurring questions as research mandates for Huohuo to follow up on your instructions. Your holdings and watchlist can provide context for that research.

[Quick start](#quick-start) · [What you can do](#what-you-can-do) · [For developers](#for-developers)

## Quick start

Use Node.js 24.x (at least 24.8.0) or 26.x. These commands install DSH and the current default preview of Huohuo. Skip the first line if the required DSH and pnpm versions are already installed. [Package on npm](https://www.npmjs.com/package/@pab-iprg/huohuo-dsh)

```sh
npm install -g @deepseek-ai/dsh@0.2.1-rc.2 pnpm@10.20.0
dsh plugin --profile web add @pab-iprg/huohuo-dsh
dsh web --host 127.0.0.1
```

1. Open the complete URL printed in your terminal, including `?token=…`. The browser removes the token from the address after authentication.
2. Wait for initial preparation. DSH Web will show the Huohuo workspace. If preparation fails or is cancelled, retry from the page.
3. Add your API key in Settings → Models (「设置 → 模型」), then select a model in Chat (「对话」). Try: “Find revenue and net profit attributable to shareholders in Kweichow Moutai's 2025 annual report, with sources.” Open the cited sources to check the answer.

Local startup has been verified on macOS with Apple silicon. The maintainer has also completed internal Linux operation checks and reports stable operation with modest resource use. This is an internal usage result, not yet a publicly reproducible quantitative benchmark. Native Windows installation, complete research with real models and sources, and external notification delivery are tracked separately; stable operation does not establish those outcomes. [Validation status (Chinese)](docs/运行验证状态.md)

On December 2, 2026, this source candidate upgraded `ws` to `8.23.0`. The local npm audit reported zero known vulnerabilities, and credential scans of the source and Git history passed. These results apply to source validation; release status must be checked separately. Published plugins and separately installed DSH hosts do not automatically inherit this repository’s dependency overrides. [Security maintenance (Chinese)](docs/安全维护.md)

## What you can do

| Your task | Where to start |
| --- | --- |
| Understand a company or industry | Describe the subject and question in Chat, including reporting periods and metrics. Ask for a table export when you need to organize the findings. |
| Follow a question over time | Describe the subject, schedule and contact conditions in Chat, then review and confirm the mandate. Use My Mandates (「我的委托」) to inspect evidence and execution records, edit or pause it. Check Activity (「动态」) for progress and Notification Preferences (「提醒方式」) for contact settings. |
| Add portfolio context to research | Add holdings, record trades or maintain a watchlist in Holdings & Watchlist (「持仓与自选」). You can also enter them in Chat, review the preview and confirm the changes. |
| Explore a strategy's historical behavior | Create a strategy, select securities and a backtest period in Validation & Evolution (「验证与演进」), then inspect backtest and shadow-validation records. In the current source candidate, Strategy Packages (「验证与演进 → 策略包」) offers three downloads (dual moving averages, channel breakout, and a moving-average crossover with an ATR trailing stop). Preview and confirm installation of a local Tier 1 declarative `.hhstrat.zip` package. The authoring kit includes editable JSON, a Skill for coding assistants, and an offline validator and packer (Python 3.11+). This feature is unreleased. Tiers 2 and 3 remain unavailable. |
| Manage A-share and ETF data sources | This source candidate adds tiered data-source management in Settings → Data Sources (「设置 → 资料源」): configure enablement, priority and manual connection tests for built-in L0/L1 sources (CNINFO, BaoStock, Sina/Tencent, AKShare) and L2 BYOK (Tushare Pro), register custom HTTP REST JSON sources (MCP slot reserved), and maintain a local SQLite incremental daily-bar cache (not yet released). |

Further reading in Chinese: [Strategy guide](docs/策略能力使用指南.md) · [Strategy package authoring guide](product/huohuo-strategy-author/references/guide.md) · [Stock and ETF workflow candidate and limitations](docs/设计基线/证券闭环/README.md) · [Research and data coverage](docs/研究与数据覆盖缺口.md)

## Updates

Stop the running DSH process, then update the plugin in the same Web Profile:

```sh
dsh plugin --profile web add @pab-iprg/huohuo-dsh@latest
dsh web --host 127.0.0.1
```

`npm update -g` does not update Huohuo in the Web Profile. Open the complete URL, including its token, printed by the new process.

This source candidate improves upgrade preparation: unchanged dependencies reuse the existing environment; changed dependencies use a separate new environment, copying verified, unchanged dependencies and installing the remainder. Full preparation remains the fallback when safe reuse is unavailable; the previous environment and business data are preserved. The preparation page distinguishes first installation, upgrade preparation and ordinary startup. This improvement is not released. Older environments without reuse records may still need one full preparation. [Updates and rollback (Chinese)](packages/dsh-plugin/README.md)

## Background operation and data

The current source candidate adds a Browser Push channel. In Notification Preferences, authorize each browser, manage devices, and test one selected device. Receiving notifications after closing the page requires Huohuo's backend to keep running and access to the browser's push network; iPhone/iPad users must enable it from a Home Screen web app. Push messages show a brief prompt; details remain behind the existing authentication flow. This change is not released. See [Web Push design and validation (Chinese)](docs/设计基线/WebPush/设计与验证.md) for delivery and platform validation limits.

Enabled background tasks can continue after you close the browser, provided the computer stays awake and DSH keeps running. Exiting DSH stops background execution. On the next start, run `dsh web --host 127.0.0.1` and open the complete URL printed by that process.

Business data stays on the device running DSH, in the Web Profile's `huohuo-data` directory. Keep the same `DSH_HOME` and Profile to continue using your records. Uninstalling the plugin preserves that data. Migration from the old standalone `~/.huohuo` installation is not yet supported. [Updates, rollback and data (Chinese)](packages/dsh-plugin/README.md)

Model providers, research sources, external notifications and DSH feedback each have their own network and data-processing behavior. See [Data and privacy (Chinese)](docs/数据与隐私.md) for transmitted content, feedback telemetry, log retention, backup, restoration and deletion.

## For developers

Use the Node.js versions above and npm 11.x. Build the plugin from the repository root:

```sh
npm ci --ignore-scripts
npm run build
npm run plugin:pack
```

The package path and SHA-256 are recorded in `artifacts/dsh-plugin/package-report.json`. To install this build, pass the `.tgz` path from the report to `dsh plugin --profile web add`, then start DSH Web.

The following technical documents are currently in Chinese:

- [Development guide](docs/开发指引.md): local checks, Python test environment and packaging.
- [Manual npm preview publishing with GitHub Actions](docs/单插件代码交付与生态发布准备.md#github-actions-手动发布-npm-预览版).
- [Current architecture](docs/当前架构与装配.md) and [Skill and Tool catalog](docs/Skill与Tool能力目录.md): ownership, chat entry points and capability registration.
- [Local combined validation](docs/单插件本地组合验证.md) and [step-by-step installation and acceptance](docs/单插件双入口亲自验收.md): reproducible checks with controlled models and synthetic data.
- [Documentation index](docs/阅读入口.md) and [preview release preparation](docs/单插件preview13发布准备.md): design, release preparation and historical acceptance records.
- [Security maintenance](docs/安全维护.md): credential and dependency scans, current findings and maintenance procedures.

Huohuo is source-available and free for personal investing. Commercial uses outside the free license scope require separate written authorization. The software license does not include model API, third-party data or cloud resource fees.

[Licensing (Chinese)](LICENSING.md) · [Contributing (Chinese)](CONTRIBUTING.md) · [Security policy (Chinese)](SECURITY.md) · [Bilingual introductions and submission checklist](docs/对外介绍与投稿清单.md)
