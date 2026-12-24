import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import type { WorkspaceRegistry } from '@deepseek-ai/dsh-workspace'

/** DSH owns eligibility, identity and persistence; Huohuo only supplies its private directory. */
export async function initializeConversationWorkspace(registry: WorkspaceRegistry, root: string) {
  try {
    return await registry.initializeDefault(async () => {
      // Resolve lazily so existing history or a deliberately removed default never creates directories.
      const directory = join(root, 'conversation-workspace')
      await mkdir(directory, { recursive: true, mode: 0o700 })
      return directory
    })
  } catch (cause) {
    throw Error('对话工作区准备失败，请检查实例目录的写入权限和可用空间后重试。', { cause })
  }
}
