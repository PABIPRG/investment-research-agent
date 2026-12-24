RULE_NAMES={'ma_cross':'均线交叉','momentum':'动量','rsi_reversal':'RSI 反转','breakout':'通道突破','bollinger':'布林带','volume_breakout':'放量突破'}
PARAM_NAMES={'fast':'快均线天数','slow':'慢均线天数','n':'观察天数','oversold':'超卖线','overbought':'超买线','k':'标准差倍数','vol_mult':'成交量倍数'}
def rule_text(kind,params,plugin_manifest=None,description=None):
    if kind=='composable':return description or '可组合规则'
    if plugin_manifest is None:
        return RULE_NAMES.get(kind,kind)+'；'+'，'.join(f"{PARAM_NAMES.get(k,k)} {v}" for k,v in params.items())
    title=plugin_manifest.get('display_name') or kind
    properties=(plugin_manifest.get('params_schema') or {}).get('properties') or {}
    return title+'；'+'，'.join(f"{(properties.get(k) or {}).get('title') or PARAM_NAMES.get(k,k)} {v}" for k,v in params.items())

def evolution_reason(reason):
    """只翻译历史展示文案，保留已签名的预案和原始评估记录。"""
    return (str(reason).replace('影子净值', '模拟净值').replace('观察线', '警示线')
            .replace('降级为观察（停止推荐、继续跑影子）', '添加风险警示，继续模拟跟踪')
            .replace('已在 watch 观察', '风险警示仍在，继续模拟跟踪')
            .replace('降级为观察', '添加风险警示').replace('继续跑影子', '继续模拟跟踪')
            .replace('暂停推荐，', '').replace('，暂停推荐', '').replace('并暂停推荐', '')
            .replace('已升级至 tier2', '已升级').replace('保留原等级并继续模拟跟踪', '解除风险警示，继续模拟跟踪'))


def evolution_action_label(action):
    if action.get('type') == 'promote':
        if action.get('from') == 'watch' and action.get('to') == 'active':
            return '解除风险警示'
        return '升级并解除风险警示' if action.get('clears_warning') is True else '升级'
    return {'demote': '添加风险警示', 'retire': '停止跟踪', 'mutate': '生成新策略'}.get(
        action.get('type'), '候选调整')


def action_summary(docs,actions):
    """将程序绑定的精确动作翻译成人可核对的确认内容。"""
    records=docs.all('strategies')
    names={s['code']:s['name'] for rec in records.values() for s in rec.get('securities',[])}
    lines=[]
    for i,a in enumerate(actions,1):
        subject=records.get(a.get('sid') or a.get('parent'),{}).get('name') or a.get('name') or '新策略候选'
        text=f"{i}. {subject}：{evolution_action_label(a)}。{evolution_reason(a.get('reason') or a.get('name') or '')}"
        if a['type']=='mutate':
            securities='、'.join(names.get(code,'证券 '+code) for code in a.get('symbols',[]))
            text+=f" 新规则 {a.get('rule_description') or rule_text(a.get('kind'),a.get('params') or {})}；证券 {securities}；需要重新回测。"
        lines.append(text)
    return '\n'.join(lines)
