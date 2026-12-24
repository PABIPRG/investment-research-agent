/** 仅装配到隔离委托验收实例。父进程关闭输入后，请 DSH 正常退出。 */
import type {} from '@deepseek-ai/dsh-cmdline'
import type { Context } from '@deepseek-ai/cordis'

export const inject = ['appExit']
export function apply(ctx: Context) {
  const exit = ctx.get('appExit')!
  process.stdin.once('end', () => exit(0))
  process.stdin.resume()
}
