# Huohuo — Investment Research Companion

[中文](README.md) · [English](README.en.md)

Huohuo is a Chinese A-share investment research plugin for DeepSeek Harness (DSH). Use chat to explore financial reports, check market data and inspect sources. Save recurring questions as research mandates for Huohuo to follow up on your instructions. Your holdings and watchlist can provide context for that research.

[Quick start](#quick-start) · [Daily use](#daily-use) · [Guide for existing users](docs/老用户切换指南.en.md) · [Updates](#updates) · [What you can do](#what-you-can-do) · [FAQ](#faq) · [For developers](#for-developers)

## What’s new

<!-- huohuo:recent:start -->
- [**2026-12-28**](https://github.com/PABIPRG/investment-research-agent/releases/tag/huohuo-dsh-v0.1.0-preview.60) — Search My Mandates by stock code, name or keyword. Try `600519 止损` to find stop-loss mandates for that stock.
- [**2026-12-26**](https://github.com/PABIPRG/investment-research-agent/releases/tag/huohuo-dsh-v0.1.0-preview.58) — Added 10 notification channels, including Bark, Feishu, DingTalk and Telegram Bot.
- [**2026-12-24**](https://github.com/PABIPRG/investment-research-agent/releases/tag/huohuo-dsh-v0.1.0-preview.52) — Download HTML reports for offline reading or save a chart separately as SVG.
- [**2026-12-16**](https://github.com/PABIPRG/investment-research-agent/releases/tag/huohuo-dsh-v0.1.0-preview.45) — Launch Huohuo with `dsh huohuo`. If you previously used `dsh web`, read the [migration guide](docs/老用户切换指南.en.md) before upgrading.
<!-- huohuo:recent:end -->

[All releases](https://github.com/PABIPRG/investment-research-agent/releases)

## Quick start

> **Did you use `dsh web` to open Huohuo?** Read the [guide for existing users](docs/老用户切换指南.en.md) first. To keep your records, skip first installation and go straight to `migrate`.

### First installation

**1. Check your Node.js version**

```sh
node --version
```

For a new installation, we recommend [Node.js](https://nodejs.org/) 24.x (24.22.3 or later) or 26.x (26.13.1 or later). If DSH is not installed yet, also run `npm view @deepseek-ai/dsh engines --json` to check the target DSH release's Node.js requirement in addition to the plugin's own `engines`.

**2. Install DSH and pnpm**

If you already have both, skip to step 3. If you only need one, [install it separately](#faq).

```sh
npm install -g @deepseek-ai/dsh pnpm@10.20.0
```

**3. Install Huohuo (one-time setup)**

```sh
npx @pab-iprg/huohuo-dsh@latest setup
```

Once setup succeeds, run this command to [open Huohuo](#first-visit). It’s the only command you’ll need for future launches.

```sh
dsh huohuo
```

### Migrate from Web

Keep the same OS account and `DSH_HOME`. Stop all DSH processes using that directory and leave the old plugin installed. Review the [guide for existing users](docs/老用户切换指南.en.md), then run this command once.

```sh
npx @pab-iprg/huohuo-dsh@latest migrate
```

If the command detects Huohuo enabled in `web`, enter `y` to confirm. It backs up the entire DSH data directory, migrates and verifies the business records, then removes Huohuo from `web`. The original data stays in place. The command exits if there is no old installation. It stops if the destination already contains business records. Wait for the success message before starting Huohuo.

### Daily use

| What to open | Terminal command |
| --- | --- |
| Huohuo research workspace | `dsh huohuo` |
| Native DSH Web | `dsh web` |

**In the unreleased source build**, start Huohuo and native DSH Web in separate terminals in either order. Huohuo lets the OS choose a free port. Native Web still defaults to 3080. If you close the page, run `dsh huohuo` again to reopen the running instance without interrupting its background tasks. Add `--no-open` to check an existing instance without opening a browser.

To use a fixed port, start Huohuo with a command such as `dsh huohuo --port 3180`. To change ports, press Ctrl+C in the original terminal first. If the browser does not open, use the complete authentication URL printed by the running process. If an older version conflicts with native Web, make sure Huohuo has stopped before starting it with `dsh huohuo --port 0`.

### First visit

1. Open the complete URL printed in your terminal, including `?token=…`. The browser removes the token from the address after authentication.
2. Wait for initial preparation. DSH Web will show the Huohuo workspace. If preparation fails or is cancelled, retry from the page.
3. Add your API key in Settings → Models (「设置 → 模型」), then select a model in Chat (「对话」). Try: “Find revenue and net profit attributable to shareholders in Kweichow Moutai's 2025 annual report, with sources.” Open the cited sources to check the answer.

## What you can do

| Your task | Where to start |
| --- | --- |
| Understand a company or industry | Describe the subject and question in Chat, including reporting periods and metrics. Ask for a table export when you need to organize the findings. |
| Preview and download research reports and diagrams | Ask Chat to “turn this research into an HTML report with key metrics and sales trends” or “draw a supply chain map as an SVG.” Reports on any topic can use text alone or combine paragraphs, metrics, line and bar charts, supply chain maps, relationship diagrams, flowcharts and tables. Charts and diagrams can also be saved as standalone SVGs. Reports distinguish source data, user material and model analysis. Preview HTML and SVG from the Chat card or download them for offline viewing. Neither format runs scripts. |
| Create, edit and share custom files | In the unreleased source candidate, ask Chat to “edit this HTML to match my layout, then give me the original and the diagram.” Huohuo uses the native DSH workspace file tools without filtering extensions. Writing and editing use UTF-8 text. Image input depends on the model and preview formats depend on DSH. Click the file card or a matched filename in the same turn to preview a file, or download it directly. |
| Rename a chat | In the unreleased source candidate, use the rename button beside a conversation in Recent Chats or Chat History. DSH keeps the title you save. |
| Follow a question over time | Describe the subject, schedule and contact conditions in Chat, then review and confirm the mandate. The unreleased source candidate checks support before asking you to save and reuses the receipt if the same request is retried within one instruction. Use My Mandates (「我的委托」) to inspect evidence and execution records, edit or pause it. Check Activity (「动态」) for progress and Notification Preferences (「提醒方式」) for contact settings. |
| Find a saved mandate | Search My Mandates → Ongoing (「我的委托 → 持续跟进」) by security code, name or mandate keywords. Separate terms with spaces, as in `600519 止损` (stop loss). Search uses the current mandate. Past alerts and records remain in its details. |
| Add portfolio context to research | Add holdings, record trades or maintain a watchlist in Holdings & Watchlist (「持仓与自选」). You can also enter them in Chat, review the preview and confirm the changes. |
| Explore a strategy's historical behavior | Create a strategy, select securities and a backtest period in Validation & Evolution (「验证与演进」), then inspect backtest and shadow-validation records. In the current source candidate, Strategy Packages (「验证与演进 → 策略包」) offers three downloads (dual moving averages, channel breakout, and a moving-average crossover with an ATR trailing stop). Preview and confirm installation of a local Tier 1 declarative `.hhstrat.zip` package. The standalone guide lists the required fields and includes a complete dual moving average JSON manifest. The authoring kit includes editable JSON, a Skill for coding assistants, and an offline validator and packer (Python 3.11+). This feature is unreleased. Tiers 2 and 3 remain unavailable. |
| Manage research and portfolio data | In Settings → Data Sources → My Data Sources, manage public providers, Tushare Pro and custom HTTP JSON endpoints. In chat, check market coverage and confirm a test or a pause. Enter credentials and usage permissions in Settings. |

The unreleased source version lets you save an intraday quote mandate while the market is closed. Confirm both the quote feed and trading calendar for each alert. Existing alerts missing a calendar need a new source confirmation. Checks pause during the midday break, overnight, and on non-trading days, then resume when the market opens. The UI distinguishes an unavailable trading calendar from a missing or stale quote. For ordinary intraday mandates, a successful initial check also covers the first review if both use the same verified quote. A changed quote still triggers a review. In My Mandates, open an ongoing mandate to see all its runs. One-time Research shows only independent queries.

In the unreleased source build, try “Alert me when the SSE Composite is at or below 3,500 points.” Huohuo supports the SSE Composite, Shenzhen Component, ChiNext Index and CSI 300. After saving the alert, open My mandates → Details → Select data sources to confirm the index quote and trading calendar sources. Huohuo then checks the index level once per minute during trading hours. A match on the first valid check can alert immediately. A sustained match does not repeat. After the level leaves and re-enters the range, the default minimum interval between alerts is 60 minutes. Checks wait for valid quotes and can miss brief crossings between samples. Your notification channels and quiet hours apply. See [index level alerts (Chinese)](docs/实现记录/指数点位提醒.md).

**Data sources and account valuation (unreleased source candidate)** In personal mode, enabled, configured built-in public sources can query basic Shanghai, Shenzhen, Beijing and Hong Kong quotes and support local viewing and calculation. Disabled, blocked, explicitly denied and still-unconfirmed permissions stay in force. Model processing, backtesting, retention, scheduled collection and export still need separate confirmation. To use local quotes in chat, select the market, data type and actual source in Market Coverage. Approval applies only to that selection. Market Coverage shows permissions for each data type across Shanghai and Shenzhen, Beijing, and Hong Kong. Select a cell to see its sources and sample test results below the row. In My Data Sources, each switch controls one service. Under Block Sources, you can select several sources and see which services use each one. The total counts each affected service once. Your selections stay checked across searches and apply together when you confirm. You can unblock individual sources under Blocked Sources. You can add multiple accounts per provider and choose preferred or exclusive connections where several are available. Usage Scope shows the current permissions next to your settings. Edit several scopes together, then adjust one individually. Only the permissions you change are applied across the selection. Browsing the list makes no provider requests. A confirmed test checks only the displayed sample. New research never fills gaps from old daily bars. Viewing a portfolio valuation does not save it. You can save it after checking the quote times and sources.

**Choosing an account for a task (unreleased source candidate)** When the home page flags a missing or unavailable source, choose a source or its replacement for that mandate and review it before saving. For a new strategy that joins the background schedule automatically, you can confirm the recommended quote and calendar sources when saving. With sufficient permissions, you can skip Settings. If additional permissions are needed, you can choose to save only the strategy. The list and strategy details show what needs attention and offer a corresponding action, including enabling background verification or joining the schedule. You can review pending recommendations for visible strategies together, including those affected by schedule changes. If an agreed connection becomes unavailable, you can switch sources or open source settings. In My Mandates, the strategy page or Settings → Data Sources, confirm each task’s primary source, optional backup and allowed reasons to switch. Changing the default leaves existing agreements in place. Trading-day reminders also need a verified calendar. Scheduled backtests run per strategy. Before removing a connection, review its dependencies and resolve them in settings or chat. Ending a mandate, stopping tracking and deleting a strategy each require separate confirmation. After a buy-the-dip alert, select a follow-up quote source in the mandate details. A rebound watch requires permission for both the original and subsequent quotes. Removing the original source requires explicit confirmation to end the affected watch. [Validation record (Chinese)](docs/实现记录/V1.5-第三批来源约定与连接移除.md)

**Usage scope.** A successful test confirms access to that sample. Model processing, backtesting, retention and export are checked separately. Disabling a source stops new requests and discards late responses. Local-only records remain available in mandate details and history. Risk and preference queries in chat withhold restricted prices, simulated NAV and drawdowns. Mandates that need data and background strategies pause while their sources await confirmation. Date-only reminders continue. [See validation scope (Chinese)](docs/运行验证状态.md#连接管理与统一取数).

**Multi-stock research (unreleased source candidate)** Mix names and codes in one question. Huohuo matches names, codes and model-generated search terms from chat locally against enabled directories, loading each market separately. Verified mainland holdings can be rechecked by security code with the exchange. With retention rights, mainland stock directories are cached locally across restarts. Daily background refresh also requires scheduling and batch permissions. ETF exchange prices are labeled separately from fund NAV. Only the security search fields in Holdings and Watchlist can send a name or code to the external suggestion service. If a directory is disabled, open its settings (去配置), return and retry (重新匹配), or continue with the other securities. Huohuo checks each entry and keeps valid selections in that conversation. Confirming research subjects leaves holdings and watchlists unchanged. You can set a date range for disclosures and see which reporting periods are available or missing. [Multi-stock validation notes (Chinese)](docs/运行验证状态.md#多股确认与资料查询)

**Beijing, Hong Kong and dual listings (unreleased source candidate)** Research Beijing Stock Exchange shares, add them to a watchlist and record trades in CNY. Trades keep the code used on the transaction date. Holdings use the current code. If the directory is unavailable, you can still correct a verified Beijing holding to zero in Holdings and Watchlist or chat. Confirming keeps your watchlist and history intact and records no sale, cash proceeds or realized gain or loss. Hong Kong research and watchlists distinguish HKD and RMB counters. If a company name matches both mainland and Hong Kong listings, choose one security by code and market. For a company update, choose to check both markets’ disclosures (核对两地披露) or just the selected market (只看所选市场). Huohuo verifies the issuer relationship and source permissions before reading the other market’s filings. Quotes always refer to the selected security. You can restrict research to mainland A shares (“只看 A 股”), Beijing alone (“只看北交所”) or Shanghai and Shenzhen (“只看沪深，不看北交所”). If you change the selection while a quote is in flight, the old quote cannot enter the research record. Hong Kong bookkeeping, valuations of Beijing holdings and price alerts for those holdings remain unavailable. [Sources, validation and limits (Chinese)](docs/实现记录/V1.5-第四批分市场研究与记账.md)

**Combining strategy rules (source build, see the release notes for your installed version)** In Validation & Evolution → New strategy → Combined conditions, select Shanghai or Shenzhen A shares or a sector, set entry and exit rules, choose a bar interval and specify trading costs. In Chat, specify the entry and exit rules and whether to count calendar or trading days. Creating a strategy and running a backtest require separate confirmations. Intraday rules can reference completed daily bars. Backtest dates must be at least 40 calendar days apart and at most seven years apart. For Shanghai and Shenzhen A shares, BaoStock can supply forward-adjusted 5-, 15-, 30- and 60-minute bars from January 2, 2020. Coverage depends on the security, source permissions and data completeness. A historical membership list can be backtested only during its validity period. A current list supports forward simulation from a confirmed starting point.

**Switching sources, monitoring announcements and exporting research (unreleased source candidate)** When removing a source, you can choose a replacement for a running simulation. Huohuo keeps the previous run and repeats eligible backtests under the new agreement. Current sector lists support forward simulation only. Returns start separately once you confirm the new starting point. Shanghai and Shenzhen announcement mandates check titles, publication times and links from the last 30 days. Older mandates with unverifiable sources keep their delivery status and hide quoted prices. Reports can include written conclusions and program-verified coverage counts. Huohuo builds detail tables, headers and delivery notes from approved evidence. Downloads of either file recheck screening inputs, original research read across conversations and current permissions. Older files without these checks need to be regenerated. [Validation scope (Chinese)](docs/实现记录/V1.5-第五批策略证据与成果.md)

In the unreleased source version, strategies can be awaiting a backtest, awaiting action, being tracked or stopped. A risk warning flags simulated performance. Simulation history is preserved. Continued tracking depends on confirmed sources and usage permissions. The list and strategy details offer actions to confirm sources, grant permissions, switch sources, enable background verification or join the schedule. You can review pending recommendations for visible strategies together, including those affected by schedule changes. If an agreed connection becomes unavailable, you can switch sources or open source settings. When a new strategy joins the schedule automatically, you can confirm sources while saving. If additional permissions are needed, you can choose to save only the strategy. My Strategies shows the strategy type (fixed basket or dynamic asset pool) and securities (names and codes) in separate columns. Enter any member's full strategy ID to find the entire family, then filter by status. The overview shows the latest evaluation. You can page through evolution records, filter for changes, and see where new strategies came from and how their rules differ in the strategy family tree.

Further reading in Chinese: [Strategy guide](docs/策略能力使用指南.md) · [Strategy quotes and sector coverage](docs/策略数据源与覆盖.md) · [Strategy package authoring guide](product/huohuo-strategy-author/references/guide.md) · [Stock and ETF workflow candidate and limitations](docs/设计基线/证券闭环/README.md) · [Research and data coverage](docs/研究与数据覆盖缺口.md)

## Updates

Check [version compatibility](#version-compatibility) before updating. Press Ctrl+C to stop Huohuo. Update the plugin in the `huohuo` profile and restart it after the update succeeds.

```sh
dsh plugin --profile huohuo add @pab-iprg/huohuo-dsh@latest
dsh huohuo
```

If your old plugin no longer loads after a DSH upgrade, update the plugin directly. Neither `npm update -g` nor `setup` updates the plugin in an existing profile. Open the complete URL, including its token, printed by the new process.

This source candidate improves upgrade preparation: unchanged dependencies reuse the existing environment; changed dependencies use a separate new environment, copying verified, unchanged dependencies and installing the remainder. Full preparation remains the fallback when safe reuse is unavailable; the previous environment and business data are preserved. The preparation page distinguishes first installation, upgrade preparation and ordinary startup. This improvement is not released. Older environments without reuse records may still need one full preparation. [Updates and rollback (Chinese)](packages/dsh-plugin/README.md)

## Background operation and data

**Chat reminders (unreleased source candidate)** Questions and confirmation requests appear immediately in chat. With email enabled, Huohuo waits until the oldest unanswered request is five minutes old, then sends one email for the outstanding items in that conversation. Answer them all before then and no email goes out. Each conversation has its own digest. Mandate reminders keep their original schedules. The master notification switch and quiet hours still apply.

**Nine notification channels** Notification Preferences now includes WxPusher, Feishu, Telegram Bot, generic Webhook, PushPlus, ntfy, Pushover, Gotify and DingTalk. The new channels are off by default. Filter by category and enter credentials only in the form. Recipients can see the title, body and any return link. Custom services require public HTTPS. Even a Webhook test may trigger downstream actions. See [Set up notifications](docs/提醒渠道.en.md).

**Bark notifications** In Notification Preferences → Bark → Configure, choose `api.day.app` or a self-hosted public HTTPS server, then enter the Device Key for one iPhone. Self-hosted servers can use HTTP Basic authentication. Optionally enter a group name to keep pushes together. When Huohuo has a public HTTPS address, tapping a regular notification opens the relevant item and tapping a test opens Notification Preferences. To protect message content, enable push encryption and match the algorithm, mode and key in the Bark app. With encryption off, the server can read titles, bodies, groups and available return links. Enter credentials only in the form. Enable the channel and master switch, confirm one test and check delivery and decryption on your iPhone. See the [Bark setup guide](docs/提醒渠道.en.md#bark).

The current source candidate adds a Browser Push channel. In Notification Preferences, authorize each browser, manage devices, and test one selected device. Receiving notifications after closing the page requires Huohuo's backend to keep running and access to the browser's push network; iPhone/iPad users must enable it from a Home Screen web app. Push messages show a brief prompt; details remain behind the existing authentication flow. This change is not released. See [Web Push design and validation (Chinese)](docs/设计基线/WebPush/设计与验证.md) for delivery and platform validation limits.

Enabled background tasks can continue after you close the browser while your computer stays awake and `dsh huohuo` keeps running. After a fresh installation or a completed migration, stop Huohuo with Ctrl+C. Running `dsh web` alone will leave Huohuo’s background tasks stopped.

Huohuo stores business records in `~/.dsh/profiles/huohuo/huohuo-data` by default. If you set `DSH_HOME`, that directory replaces `~/.dsh`. Each profile has separate plugin settings and business data. Host resources such as the workspace list are shared under the same `DSH_HOME`. Uninstalling the plugin preserves business data. [Updates, rollback and data (Chinese)](packages/dsh-plugin/README.md)

In the current source candidate, choose a workspace containing only material you want Huohuo to use. File contents may be sent to your selected model as part of the conversation. Chat file tools block access to Huohuo installation files and source code. For each operation on an ordinary file outside the workspace, Huohuo shows the action and resolved paths and asks for approval. Approving delivery lets that workspace preview and download that file version during this run. Changes to the file or a restart require fresh approval. Conversation content and change records already saved are retained.

Model providers, research sources, external notifications and DSH feedback each have their own network and data-processing behavior. See [Data and privacy (Chinese)](docs/数据与隐私.md) for transmitted content, feedback telemetry, log retention, backup, restoration and deletion.

## FAQ

### How do I install just DSH or pnpm?

- Run `dsh --version`. If the command is missing, run `npm install -g @deepseek-ai/dsh`.
- Run `pnpm --version`. If the command is missing, run `npm install -g pnpm@10.20.0`.

### Will installing Huohuo change my existing DSH Web setup?

No. The `setup` command creates a dedicated `huohuo` profile. Your Web configuration stays intact. To transfer existing records, follow the [guide for existing users](docs/老用户切换指南.en.md).

### What if my computer still has legacy `~/.huohuo` or `profiles/investment-research`?

Current Huohuo runs only via `@pab-iprg/huohuo-dsh` inside the dedicated `$DSH_HOME/profiles/huohuo` profile (default `~/.dsh/profiles/huohuo`), launched with `dsh huohuo`, with business data stored in `~/.dsh/profiles/huohuo/huohuo-data`. The retired standalone program `~/.huohuo` (`@pab-iprg/huohuo`, `1.0.0-preview.*` / `1.0.0`) and the older `$DSH_HOME/profiles/investment-research` profile are discontinued legacy layouts, **not** the current dedicated `huohuo` profile. Do not reuse them as a current Huohuo installation; they are also outside the scope of `migrate`. Following [First installation](#first-installation) installs into a separate path and does not overwrite `~/.huohuo`.

### Version compatibility

**The current source build (unreleased) sets no minimum or maximum DSH version.** Installation accepts stable releases and prereleases. Huohuo warns and continues if it cannot read a version, encounters an untested DSH release or detects a Node.js version outside the declared range. It reports failures to load Web components and missing required interfaces. Some older DSH versions display references to mandates and excerpts in sent messages as plain text without clickable links. See [validation status (Chinese)](docs/运行验证状态.md) for tested versions.

**Published versions `0.1.0-preview.50` and `0.1.0-preview.51` still require one of the combinations below.** Check your local versions with `dsh --version` and `node --version`. Run `npm view @pab-iprg/huohuo-dsh@latest version engines` to check the [default npm package](https://www.npmjs.com/package/@pab-iprg/huohuo-dsh), and also run `npm view @deepseek-ai/dsh engines --json` to check the target DSH release's Node.js requirement.

| DSH | Supported Node.js |
| --- | --- |
| `0.2.1-rc.2` through `0.2.1-rc.5` | 24.x ≥ 24.8.0 or 26.x |
| `0.2.2-rc.1` through `0.2.2-rc.5` | 24.x ≥ 24.9.0 or 26.x |
| `0.3.0-rc.1` through `0.3.0-rc.4` | 24.x ≥ 24.22.3 or 26.x ≥ 26.13.1 |

If an older plugin cannot load because of its DSH version limit, keep your DSH installation and [update Huohuo](#updates) with a compatible package. Running `setup` again keeps the existing plugin.

### What if a reminder link returns HTTP 403?

DSH 0.3 can return HTTP 403 when you follow a reminder link from another website. Copy the original reminder link and paste it directly into the address bar of a browser signed in to Huohuo.

## Validation and security

The dedicated profile passed [controlled installation, switching and restart checks on Linux x64 (Chinese)](docs/实现记录/火火独立Profile安装.md). DSH compatibility was tested on macOS with Apple silicon using real DSH and Chrome, a controlled model and synthetic data. The maintainer previously reported stable internal Linux operation with modest resource use. See [validation status (Chinese)](docs/运行验证状态.md) for platform coverage, real models, external reminders and benchmarks.

On December 23, 2026, the source build upgraded the research report parser `pypdf` to `7.2.0` to fix excessive memory use when processing certain PDFs. All five Python dependency locks passed the local audit. The fix is unreleased. Existing installations will need a Huohuo update once a plugin version containing the fix is available. See [security maintenance (Chinese)](docs/安全维护.md).

## For developers

Build from the repository root using Node.js 24.x (≥ 24.8.0) or 26.x and npm 11.x. At runtime, we recommend a Node.js version supported by your installed DSH. The source pins DSH `0.2.1-rc.2` for reproducible builds. Run the installation outside the repository so npx can find your own DSH first.

```sh
npm ci --ignore-scripts
npm run build
npm run plugin:pack -- "$HOME/huohuo-packages"
```

This writes the package and its SHA-256 in `package-report.json` under your home directory, avoiding pnpm failures caused by long source paths. Keep the package so DSH can manage the local dependency later. The following commands are for a new installation on macOS or Linux. For an existing Web installation, follow the [local migration steps](docs/老用户切换指南.en.md#using-a-local-package).

```sh
cd "$HOME"
pkg=$(node -p 'require("./huohuo-packages/package-report.json").tarball')
dsh --version
npx "file:$pkg" setup --tarball "$pkg"
dsh huohuo
```

To test an upgrade of an existing dedicated Huohuo profile, append a test version higher than the installed version to the pack command. The default build number comes from the source template. Stop Huohuo, replace the `npx` step above with `dsh plugin --profile huohuo add "$pkg" --save-exact --ignore-scripts`, and restart after the update succeeds.

The following technical documents are currently in Chinese:

- Run `npm run test:dsh-matrix` to check fresh and repeat installations across DSH versions. Add `-- --full` for browser, controlled research and restart checks. See the [development guide](docs/开发指引.md#dsh-版本兼容验证) for setup and version selection.
- [Publishing Huohuo with GitHub Actions (Chinese)](docs/单插件代码交付与生态发布准备.md#手动发布火火) covers dry runs, preview and stable versions, GitHub Releases and both READMEs.
- [Current architecture](docs/当前架构与装配.md) and [Skill and Tool catalog](docs/Skill与Tool能力目录.md): ownership, chat entry points and capability registration.
- [Dedicated profile installation](docs/实现记录/火火独立Profile安装.md) and [migration and recovery](docs/实现记录/火火独立Profile迁移.md) cover safeguards, retries and restarts.
- The unreleased V1.5 candidate can [revisit saved announcements and trace market data corrections (Chinese)](docs/实现记录/V1.5-第七批公告回看与行情修订追查.md). For a saved correction, Huohuo checks your mandate history first. To find mandates and reports that used a particular day's trading volume, ask in chat or open Settings → Data sources → My data sources, expand the service, and choose Usage → Check the impact of a correction. It checks local records and flags uncertain matches.
- [Nine fixes from the V1.5 review (Chinese)](docs/实现记录/V1.5-七批联合复审九项修复与复验.md) have been verified locally and are unreleased. You can trace batch research and historical Hong Kong quotes by security, day and field. Saying “港股除外” excludes Hong Kong from the current query. If you get no response when adding a connection, retry the unchanged form in the same window. Analysis exports check for manually entered numbers, including amounts written in Chinese.
- The unreleased V1.5 source candidate has [local storage and migration checks (Chinese)](docs/实现记录/V1.5-第六批持久化边界与设计核对.md) covering the transfer of reports and delivery notes with their records, plus permission checks on subsequent downloads.
- [Documentation index](docs/阅读入口.md) and [preview release preparation](docs/单插件preview13发布准备.md): design, release preparation and historical acceptance records.
- [Security maintenance](docs/安全维护.md): credential and dependency scans, current findings and maintenance procedures.

Huohuo is source-available and free for personal investing. Commercial uses outside the free license scope require separate written authorization. The software license does not include model API, third-party data or cloud resource fees.

[Licensing (Chinese)](LICENSING.md) · [Contributing (Chinese)](CONTRIBUTING.md) · [Security policy (Chinese)](SECURITY.md) · [Bilingual introductions and submission checklist](docs/对外介绍与投稿清单.md)
