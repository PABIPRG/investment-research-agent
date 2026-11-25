export type ReadFailure = {
  kind: 'access' | 'network' | 'response' | 'service' | 'missing' | 'oversized' | 'unknown'
  title: string
  steps: string
  status?: number
}
const guidance: Record<ReadFailure['kind'], Pick<ReadFailure, 'title' | 'steps'>> = {
  access: {
    title: '暂时无法打开这部分内容',
    steps: '请从你平时进入火火的入口重新登录。如果还是打不开，可以向帮你开通火火的人寻求帮助。',
  },
  network: {
    title: '暂时连不上火火',
    steps: '看看其他网页能否正常打开。如果网络没问题，可以稍后再试。',
  },
  response: {
    title: '这次没能加载成功',
    steps: '可以先保存正在编辑的内容，再刷新页面试试。如果仍有问题，可以复制问题信息用于反馈。',
  },
  service: {
    title: '火火暂时没有响应',
    steps: '请过一会儿再试。如果一直没有恢复，可以复制问题信息，向帮你开通火火的人反馈。',
  },
  missing: {
    title: '暂时找不到这条记录',
    steps: '回到列表重新选择一下。如果列表里也找不到，可以确认是否打开了平时使用的火火。',
  },
  oversized: {
    title: '这份内容太长，暂时无法完整展示',
    steps: '你可以先查看其他记录。反馈时附上问题信息，方便说明是哪份内容无法打开。',
  },
  unknown: {
    title: '这次没能加载成功',
    steps: '如果再试一次仍然打不开，可以复制问题信息，向帮你开通火火的人反馈。',
  },
}
/** Derive recovery from observed errors; never include raw responses or URLs in reports. */
export function readFailure(error: unknown): ReadFailure {
  const value = error as {
    status?: number
    http_status?: number
    kind?: ReadFailure['kind']
    name?: string
    message?: string
  }
  const status = value?.status ?? value?.http_status
  const message = typeof error === 'string' ? error : value?.message || ''
  const kind: ReadFailure['kind'] =
    status === 401 || status === 403 || /无权|登录已失效|访问未通过/.test(message)
      ? 'access'
      : value?.kind ||
        (status === 404
          ? 'missing'
          : /^记录内容超过页面读取上限/.test(message)
            ? 'oversized'
            : status && (status >= 500 || status === 429)
              ? 'service'
              : value?.name === 'SyntaxError' ||
                  /expected pattern|JSON|格式暂不可用|无法显示/.test(message)
                ? 'response'
                : /Failed to fetch|Load failed|NetworkError|fetch failed|连接没有完成/.test(message)
                  ? 'network'
                  : /后台暂时不可用|服务暂时/.test(message)
                    ? 'service'
                    : 'unknown')
  return { kind, ...guidance[kind], ...(status ? { status } : {}) }
}
export function readReport(failure: ReadFailure, subject: string, at?: number) {
  return [
    `页面内容：${subject}`,
    `读取错误类别：${failure.kind}`,
    `HTTP 状态：${failure.status ?? '未取得'}`,
    `上次成功读取：${at ? new Date(at * 1000).toISOString() : '未记录'}`,
    `信息生成时间：${new Date().toISOString()}`,
  ].join('\n')
}
