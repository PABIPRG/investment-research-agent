/** Read-only projection of the same definitions installed by the product preset. */
import { readFile, readdir } from 'node:fs/promises'
import { allowedChatToolNames, createChatTools, nativeChatToolNames } from '../../chat/tools.js'
import { createEntityConfirmationTool } from '../../chat/entity-tools.js'
import { chatSkillNames } from '../../chat/policy.js'
import { researchToolCatalog } from '../../tools/research-tools.generated.js'
import type { Capability, CapabilityCatalog } from './model.js'

const toolTitles: Record<string, string> = {
  create_research_file: '生成可下载研究成果',
  read_research_file: '核对并取回研究成果',
  record_personalized_interaction: '记录聊天阅读与带入分析',
  review_research_decision: '校准并保存结构化研究建议',
  read_research_reviews: '回查研究建议与画像校准',
  refresh_personalized_sources: '获取当前持仓与自选资讯',
  read_personalized_research: '读取个性化研究与偏好复盘',
  preview_personalization_change: '预览本机学习与反馈变更',
  commit_personalization_change: '确认本机学习与反馈变更',
  read_investment_risk: '读取组合风险与聚合预警',
  preview_position_risk_change: '预览持仓止盈止损与重新布防',
  assess_risk_preference: '填写风险偏好问卷',
  parse_risk_preferences: '从描述解析风险偏好答案',
  preview_risk_adjustment: '预览风险偏好手动调整',
  read_legacy_imports: '查看旧数据与导入回执',
  import_legacy_data: '导入已上传的旧数据',
  manage_industry_chain: '管理产业链资料与研报增量',
  read_data_sources: '查看资料源、任务约定与移除影响',
  manage_data_sources: '管理数据服务、批量屏蔽来源与处理任务依赖',
  query_market: '查询行情、新闻与市场扫描',
  read_strategy_records: '读取策略与验证记录',
  list_strategy_plugins: '查询策略包目录',
  manage_strategy: '建立与验证策略',
  submit_quote_research: '提交单次报价研究',
  list_research: '查询单次研究记录',
  get_research: '查看单次研究详情',
  research_events: '查看研究进展',
  research_evidence: '查看研究证据',
  cancel_research: '取消单次研究',
  retry_research: '重试单次研究',
  resolve_research_scope: '识别研究对象',
  search_securities: '搜索证券',
  create_mandate: '创建持续委托',
  list_mandates: '查询我的委托',
  get_mandate: '查看委托详情',
  manage_mandate: '调整与管理委托',
  create_t_trade_reminder: '建立低吸与做T提醒',
  manage_t_trade_reminder: '管理低吸与做T提醒',
  read_investment_facts: '读取投资记录',
  preview_investment_change: '预览投资记录变更',
  commit_investment_change: '确认保存投资记录',
  read_investment_collection: '读取持仓与自选集合',
  bind_mandate_investment_collection: '关联委托与投资记录',
  read_notification_settings: '读取提醒配置',
  list_browser_push_devices: '查询浏览器推送设备',
  remove_browser_push_device: '移除浏览器推送设备',
  read_pending_reminders: '查看待处理事项',
  respond_pending_reminder: '处理提醒安排',
  list_notification_deliveries: '查询联系记录',
  update_notification_preferences: '修改提醒偏好',
  clear_notification_channel: '清除提醒渠道',
  prepare_notification_test: '核对测试提醒渠道与目标',
  send_notification_test: '确认发送一条测试提醒',
  read_notification_tests: '读取测试提醒回执',
  open_product_view: '打开产品页面',
  confirm_research_entities: '确认研究对象',
}
const nativeTools = [
  { name: 'read', title: '读取文件', description: '读取工作区文本，支持按行查看。' },
  { name: 'read_image', title: '查看图片', description: '使用支持图片的模型查看本地图片。' },
  {
    name: 'write',
    title: '写入文件',
    description: '在工作区生成或更新文本文件，可自定义 HTML、SVG 等格式。',
  },
  { name: 'edit', title: '编辑文件', description: '在已读取的文本中精确替换指定内容。' },
  {
    name: 'present',
    title: '交付文件',
    description: '把已有文件显示为可下载的文件卡片，支持 DSH 原生预览。',
  },
  {
    name: 'skill',
    title: '加载 Skill',
    description: '加载产品自带的研究与记录方法。',
  },
  {
    name: 'ask_user_question',
    title: '向用户提问',
    description: '澄清信息或提供选项。',
  },
]
const registeredNote = '当前版本已内置，实际是否可用取决于对应数据源与配置。'

export async function readCapabilityCatalog(
  address: string,
  token: string,
  root = new URL('../../../../product/skills/chat/', import.meta.url),
): Promise<CapabilityCatalog> {
  const tools = [
    ...createChatTools(address, token),
    createEntityConfirmationTool(address, token, async () => {
      throw Error('能力目录不能执行确认')
    }),
  ]
  const research = new Map<string, (typeof researchToolCatalog)[number]>(
    researchToolCatalog.map((x) => [x.name, x]),
  )
  const items: Capability[] = tools
    .filter((x) => allowedChatToolNames.includes(x.name))
    .map((tool) => {
      const spec = research.get(tool.name)
      const status = spec?.requires_authorization
        ? 'restricted'
        : spec && spec.availability !== 'configured'
          ? 'unconnected'
          : 'registered'
      return {
        id: tool.name,
        title: spec?.title ?? toolTitles[tool.name] ?? tool.name,
        kind: 'tool',
        description: tool.description,
        category: spec?.category ?? '产品业务',
        source: spec ? '火火研究工具' : '火火业务工具',
        status,
        note:
          status === 'restricted'
            ? '当前实例尚未接通此项授权流程。'
            : status === 'unconnected'
              ? '当前实例尚未接入所需服务或可靠来源。'
              : registeredNote,
        ...([
          'read_strategy_records',
          'list_strategy_plugins',
          'manage_strategy',
          'strategy_pool_lookup',
          'strategy_evolution_preview',
          'strategy_attribution_lookup',
        ].includes(tool.name)
          ? { action: 'strategy' as const }
          : {}),
        ...(tool.name.includes('investment') ? { action: 'investment' as const } : {}),
      }
    })
  for (const tool of nativeTools.filter((x) => nativeChatToolNames.includes(x.name))) {
    items.push({
      id: tool.name,
      title: tool.title,
      kind: 'tool',
      description: tool.description,
      category: '交互基础',
      source: '系统基础能力',
      status: 'registered',
      note: '火火内置的基础交互能力，仅在安全范围内运行。',
    })
  }
  if (allowedChatToolNames.some((name) => !items.some((x) => x.id === name)))
    throw Error('工具目录与装配不一致')
  for (const directory of await readdir(root, { withFileTypes: true })) {
    if (!directory.isDirectory()) continue
    const text = await readFile(new URL(`${directory.name}/SKILL.md`, root), 'utf8')
    const front = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)?.[1] ?? ''
    const id = /^name:\s*(.+)$/m.exec(front)?.[1]?.trim()
    if (!id || !chatSkillNames.includes(id)) continue
    const description = /^description:\s*(.+)$/m.exec(front)?.[1]?.trim()
    const title = /^#\s+(.+)$/m.exec(text)?.[1]?.trim()
    if (!description || !title) throw Error('自带 Skill 目录无效')
    items.push({
      id,
      title,
      description,
      kind: 'skill',
      category: '任务方法',
      source: '火火自带 Skill',
      status: 'registered',
      note: '火火内置的任务方法说明，用来指导研究步骤，不会额外扩大操作权限。',
      ...(id === 'huohuo-strategies' ? { action: 'strategy' as const } : {}),
      ...(id === 'huohuo-investment-facts' ? { action: 'investment' as const } : {}),
    })
  }
  if (chatSkillNames.some((id) => !items.some((x) => x.kind === 'skill' && x.id === id)))
    throw Error('Skill 目录与允许名单不一致')
  items.sort((a, b) => a.kind.localeCompare(b.kind) || a.title.localeCompare(b.title, 'zh-CN'))
  return { items, read_at: new Date().toISOString(), scope: 'product-preset' }
}
