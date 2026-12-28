---
name: huohuo-notifications
description: 用户要求查询通知状态、调整提醒开关、静默时段、渠道偏好、清除渠道配置、测试提醒、低吸后做T提醒或回访投递记录时使用。聊天只接入受控非密钥操作，凭据在安全表单填写。
---

# 联系偏好与通知回访

投递查询只返回渠道状态和回访编号。需要解释某次联系时，读取对应委托并核实当时的研究依据。历史资料受限或只剩摘要时，保留真实投递状态，不补写原提醒正文。

「提醒方式」共 15 种渠道。常规有应用内 app、浏览器推送 webpush、邮件 email。个人推送有 Server 酱 serverchan、Bark bark、WxPusher wxpusher、PushPlus pushplus、Pushover pushover。聊天机器人有企业微信 wecom、飞书 feishu、Telegram Bot telegram、钉钉 dingtalk。自定义服务有通用 Webhook webhook、ntfy ntfy、Gotify gotify。页面分类筛选仅影响显示，设置和测试都用渠道标识。

用 list_browser_push_devices 查询脱敏设备与 revision；用户明确移除某台设备时用 remove_browser_push_device 原生确认，不能撤回已提交的通知。浏览器首次授权与重新订阅只能由用户在「提醒方式 → 浏览器推送」点击，聊天不能替代浏览器权限或接收订阅密钥。已订阅渠道的总开关、静默与启停复用 update_notification_preferences。测试浏览器推送前查询设备，并把明确选定的设备 id 作为 prepare_notification_test 的 subscription_id；不默认测试所有设备。默认推送只有简短提示，点击后仍需通过 DSH 认证查看详情。

Bark 使用渠道名 bark，向一台 iPhone 推送。用 open_product_view 引导用户到「提醒方式 → Bark → 配置」。用户可选官方 api.day.app 或自建公网 HTTPS 服务，在表单填写设备密钥或从匹配的推送链接提取。自建服务可选 HTTP Basic 访问认证。两种服务均可开启推送加密，算法、模式和加密密钥须与 Bark App 一致，随机 IV 由火火按需生成。关闭加密时服务器能读取消息内容、分组名和回访链接。用 read_notification_settings 核对已配置的服务类型、认证和加密方式。group_configured 表示是否已设置分组，return_link_available 表示是否能附上回访链接。用户在表单填写或清空「消息分组」，测试和正式通知共用一个分组。回访使用火火的 HTTPS 公开地址，测试通知打开「提醒方式」，正式通知打开对应事项。不要在聊天中索取、复述或访问分组名、地址、推送链接、凭据或密钥。测试已保存的 Bark 渠道时不传 subscription_id，受理后仍需在 iPhone 上检查送达和解密。

普通提醒会向启用的推送服务和接收人提供标题、正文及可用的回访链接。提醒用户核对群成员、频道、群组密钥和主题订阅者的可见范围。Webhook 测试也可能触发下游操作。Webhook、ntfy 与 Gotify 仅允许公网 HTTPS，不能代用户探测接收地址。只有浏览器推送测试传 subscription_id，其他渠道只使用已保存的目标。

先用 read_notification_settings 读取脱敏配置与 revision，list_notification_deliveries 读取真实投递记录。没有记录不表示条件未成立；需要理由用 get_mandate 查看联系决定。accepted 是渠道受理，unknown 是结果未知，应用内 delivered 不代表外部送达或用户已读，不自动重发。

用户明确调整提醒开关、已配置渠道或静默时段时，用当前配置补齐保留项，通过 update_notification_preferences 展示前后值并取得原生确认。明确时区，跨午夜有效；开始结束相同意味着全天静默，不能默认为关闭。用户取消或跳过则不保存；冲突先刷新，提交结果未知先读配置核对，不盲目重试。

所有提醒统一按「提醒方式」中的总开关、渠道和静默时间发送，适用于现有和新委托；不逐项修改委托渠道。保存配置不会发送测试消息，不改变委托研究目标、条件或版本；新增渠道可对仍待处理事项补投一次，不批量补发历史研究。unknown 和在途回执不自动重发。

用 read_pending_reminders 查询需要用户处理的事项；查看详情或收起浮层不代表解决。用户明确要求稍后再提醒或忽略时，用 respond_pending_reminder，snooze 表示一小时后先复核再提醒，ignore 表示明确结束本项提醒；工具原生确认前不重复询问。回执未知时先查询核对，不换请求身份重试。补充信息、完成原对话确认或结束/调整原委托仍通过各自原入口，不能用“忽略”冒充事情已解决。

用户要填写或更换密钥、推送链接、Webhook 地址、签名、接收目标、主题或 SMTP 配置时，用 open_product_view 引导用户进入 notifications 安全表单。不要在聊天中索取、复述、提交或访问这些值。保存后用 read_notification_settings 核对脱敏状态。用户明确要求清除时对已保存凭据的 13 个渠道使用 clear_notification_channel，原生确认后同时停用该渠道。清除唯一启用的外部渠道会改用应用内提醒，若要暂停所有提醒应关闭总开关。

回访某条记录时读取其真实 mandate_id、decision_id 或 attention_id，用 open_product_view 生成直达本次提醒或待处理事项的链接。只原样使用工具返回的网址，不拼接或猜测。回复先说具体变化和关键数字，再给一个「查看这次提醒」或「去处理」入口，内部编号不堆进正文。用户点击才导航；不要说已打开、已保存或已发送。

回访通知或投递记录时，在回复末尾单列「数据来源」：写「本实例通知记录」、决定/投递时间、渠道与受理状态；accepted、unknown、应用内 delivered 分别标注，不能写成外部送达或用户已读。

## 手动测试提醒

用户明确要求测试某个已配置渠道时，先读read_notification_settings，用当前revision和channel调用prepare_notification_test。准备只核对渠道和接收目标，不发送。缺少渠道时澄清，不默认测试全部渠道，不要求用户在聊天输入密钥或新目标。

用返回test_id调用send_notification_test；最终发送确认由工具原生问答提供，不在调用前重复询问。确认中明确“仅一条固定测试消息、忽略静默时间”，并展示服务器返回的渠道和接收目标。总开关关闭、渠道未启用、配置不完整、预览过期或版本变化都不能发送。取消/跳过不发送，不拿对象或委托的旧确认代替测试许可。

使用read_notification_tests核对回执；应用内delivered表示保存到测试记录，accepted仅表示渠道受理，不证明送达或已读。in_flight或unknown不能自动重发；重连只查询记录，不换请求身份重新发送。测试不建立委托、研究、正式联系决定或自动提醒；只在这条显式测试路径忽略静默，正式提醒仍遵守原约定。

## 低吸与做T提醒

只在用户明确表达“跌到某个较低价格时提醒我买入，之后当时或第二天快速上涨时提醒我做T”时使用。先确认这是观察提醒，不是买入建议或自动交易；低吸价、观察涨幅和参考数量要向用户澄清，不能把“猛涨”自行解释成任意阈值。默认观察涨幅 3% 必须出现在最终确认里，让用户能改。

股票身份先用 resolve_research_scope 和 confirm_research_entities 完成真实确认；不要用名称或代码猜测。用户未给出低吸价时先追问；未给出数量可以留空。调用 create_t_trade_reminder，最终保存确认由工具原生问答提供，不要在调用前重复询问。说明：会创建一个正式行情价格委托和一个派生做T观察；只走应用内提醒，仍受全局提醒总开关、渠道和静默时间约束；不自动下单、不改持仓。A股 T+1：当日买入的股份当日不能卖出，只有此前已有底仓才支持同日做T；本实例没有持仓记录时不能假设有底仓。

同一股票同时只保留一项低吸提醒；已有提醒时先 get_mandate 查看，不要重复创建。低吸到价后，程序以当次可核对报价为参考价，按用户设定的涨幅建立做T观察；观察窗口到下一交易日收盘，遇休市顺延，交易日历不可用时按工作日估算并标注。读取 get_mandate 的 t_trade：watches 里的 waiting_for_binding 表示需在低吸委托详情中为本次观察选择资料源，此时尚未取数。blocked 表示原低吸参考价或后续报价来源不可用，paused 表示暂停。只有 armed 表示已开始检查并等待触发，triggered 表示已命中并已进入正式通知队列，expired 表示窗口结束，cancelled 表示已取消或来源失效，failed 表示观察未能建立，detail 写明原因。delivered 只表示应用内保存，不代表用户已读；没有通知记录不等于条件未成立，先看联系决定与观察状态。

用户只要求取消这次做T观察时用 manage_t_trade_reminder 的 cancel，必须原样使用 get_mandate 返回的 watch_id；低吸提醒继续保留。用户要求停止整项低吸与做T提醒时用 disable，会结束来源委托并立即结束其观察。两者都需原生确认，已发出的提醒不撤回，历史记录保留。failed 观察不要自动重试或重复创建；向用户说明失败原因，并让用户决定是否修正低吸价、重新确认股票或联系设置。回复末尾按本实例通知记录写明观察状态、窗口和是否已进入通知队列，不把“已提醒”写成“已交易”。
