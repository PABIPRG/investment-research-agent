import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import { useState } from 'react'
import { pendingDirectory, directoryNames } from '../../entities/directory-issues.js'
import { DirectorySettings } from '../data-sources/DirectorySettings.js'
import css from './Conversation.module.css'

/** DSH owns the pending question and answers. This local action never
 * answers a question, changes a setting or opens a URL on its own. */
export function DirectoryNotice({ pending }: { pending: unknown }) {
  const request = pendingDirectory(pending)
  const [opened, open] = useState<string>()
  if (!request) return null
  return (
    <>
      <div className={css.directoryNotice}>
        <span>核对{request.sources.map((s) => directoryNames[s]).join('、')}</span>
        <Button variant="primary" size="sm" onClick={() => open(request.key)}>
          去配置
        </Button>
      </div>
      {opened === request.key && (
        <DirectorySettings chat sources={request.sources} close={() => open(undefined)} />
      )}
    </>
  )
}
