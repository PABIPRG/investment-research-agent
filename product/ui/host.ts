import { createEvidenceView } from './evidence-host.js'
import {
  evidenceSelectionScriptPath,
  evidenceSelectionScriptResponse,
} from './selection/evidence-script.js'
import { answerEvidencePath, evidencePath } from '../source-evidence.js'
import { createAnswerEvidence } from './answer-evidence-host.js'
import { createBrowserLoginBridge, browserLoginPath } from './notification-entry/login-host.js'
import { webEntryUrl } from './dsh/web-host.js'
import { installNotificationEntry } from './notification-entry/host.js'
import { installWebPushAssets } from './webpush/host.js'
import { createWebPushBridge, webPushPaths } from './webpush/bridge.js'
import { createTransferBridge, transferPath } from './transfer-bridge.js'
import { createPersonalizationBridge, personalizationPath } from './personalization/bridge.js'
import { createDataSourceBridge, dataSourcePaths } from './data-sources/bridge.js'
import { createStrategyBridge, strategyPaths } from './strategies/bridge.js'
import { installCapabilityCatalog } from './capabilities/host.js'
import { createDeliverableDownload, deliverableDownloadPath } from './deliverables/bridge.js'
import { downloadWorkspaceFile } from './deliverables/workspace-download.js'
import { isResearchPath } from '../chat/workspace-files.js'
import '@deepseek-ai/dsh-session-query'
import { SESSION_QUERY_READ_WINDOW_MAX } from '@deepseek-ai/dsh-session-query'
import { SessionId, SessionSeq } from '@deepseek-ai/dsh-session'
import type { Context } from '@deepseek-ai/cordis'
import '@deepseek-ai/dsh-client-connection'
import '@deepseek-ai/dsh-host-webserver'
import { bootInjections } from './boot.js'
import { readFile } from 'node:fs/promises'
import { createProductRequest, type ProductConnectionResolver } from './product-connection.js'
import { createQueryBridge, queryPaths } from './bridge.js'

import { createInvestmentBridge, investmentPaths } from './investment-bridge.js'
import { createMandateBridge, mandatePaths } from './mandate-bridge.js'
import { createNotificationBridge, notificationPaths } from './notification-bridge.js'
import { installAttentionHost } from './attention-host.js'

import { createSecurityBridge, securityPath } from './security-bridge.js'

export const inject = ['connection', 'sessionQuery', 'webServer', 'huohuoFiles']
/** Business routes stay owner-authenticated; the notification entry contains no business data. */
export function apply(ctx: Context): void {
  installProductHost(ctx, async () => ({
    api: process.env.HUOHUO_CHAT_API ?? '',
    token: process.env.HUOHUO_USER_TOKEN ?? '',
  }))
}

export function installProductHost(
  ctx: Context,
  resolve: ProductConnectionResolver,
  options: { assets?: URL; notificationAssets?: URL; skills?: URL; sharedInstance?: boolean } = {},
): void {
  const connected = (
    factory: (api: string, token: string) => (request: Request) => Promise<Response>,
  ) => createProductRequest(resolve, (value) => factory(value.api, value.token))
  installNotificationEntry(ctx, options.notificationAssets)
  installWebPushAssets(ctx, options.notificationAssets, options.assets)
  for (const path of webPushPaths)
    ctx.connection.fetch.register({
      path,
      methods: [path.endsWith('-command') ? 'POST' : 'GET'],
      requestBody: 'buffered',
      fetch: connected((api, token) => createWebPushBridge(api, token)),
    })
  ctx.connection.fetch.register({
    path: evidencePath,
    methods: ['GET'],
    requestBody: 'buffered',
    fetch: createProductRequest(resolve, (value) =>
      createEvidenceView(
        value.api,
        value.token,
        value.scope ? { huohuoInstance: value.scope } : {},
      ),
    ),
  })
  ctx.connection.fetch.register({
    path: evidenceSelectionScriptPath,
    methods: ['GET'],
    requestBody: 'buffered',
    fetch: async () => evidenceSelectionScriptResponse(),
  })
  ctx.connection.fetch.register({
    path: answerEvidencePath,
    methods: ['GET'],
    requestBody: 'buffered',
    fetch: createProductRequest(resolve, (value) =>
      createAnswerEvidence(
        value.api,
        value.token,
        (sessionId, seq, signal) =>
          ctx.sessionQuery.readEvent(
            {
              sessionId: SessionId(sessionId),
              seq: SessionSeq(seq),
              before: SESSION_QUERY_READ_WINDOW_MAX,
              after: 0,
            },
            signal,
          ),
        value.scope,
      ),
    ),
  })
  ctx.connection.fetch.register({
    path: browserLoginPath,
    methods: ['POST'],
    requestBody: 'buffered',
    fetch: createBrowserLoginBridge((base) => webEntryUrl(ctx, base)),
  })
  installAttentionHost(ctx, resolve, options.sharedInstance)
  ctx.connection.fetch.register({
    path: deliverableDownloadPath,
    methods: ['GET'],
    requestBody: 'buffered',
    fetch: createProductRequest(resolve, (value) =>
      createDeliverableDownload(
        value.api,
        value.token,
        async (sessionId, seq, index, signal) => {
          const { target, session } = await ctx.sessionQuery.readEvent(
            { sessionId: SessionId(sessionId), seq: SessionSeq(seq), before: 0, after: 0 },
            signal,
          )
          if (target.type !== 'deliverables/presented') return undefined
          const data = target.data as { files?: { path?: unknown }[] }
          const path = data.files?.[index]?.path
          if (typeof path !== 'string' || !path) return undefined
          if (isResearchPath(path)) return path
          if (!session.cwd) return undefined
          return downloadWorkspaceFile(ctx.huohuoFiles, session.cwd, path, signal)
        },
        value.scope,
      ),
    ),
  })
  ctx.connection.fetch.register({
    path: personalizationPath,
    methods: ['POST'],
    requestBody: 'buffered',
    fetch: connected((api, token) => createPersonalizationBridge(api, token)),
  })
  ctx.on('webserver/index-inject', (rows) => rows.push(...bootInjections()))
  installCapabilityCatalog(ctx, resolve, options.skills)
  ctx.connection.fetch.register({
    path: transferPath,
    methods: ['POST'],
    requestBody: 'buffered',
    fetch: connected((api, token) => createTransferBridge(api, token)),
  })
  const dataSources = connected((api, token) => createDataSourceBridge(api, token))
  for (const path of dataSourcePaths)
    ctx.connection.fetch.register({
      path,
      methods: [path.endsWith('command') ? 'POST' : 'GET'],
      requestBody: 'buffered',
      fetch: dataSources,
    })
  const strategy = connected((api, token) => createStrategyBridge(api, token))
  for (const path of strategyPaths)
    ctx.connection.fetch.register({
      path,
      methods:
        path === strategyPaths[0] ? ['GET', 'POST'] : [path.endsWith('command') ? 'POST' : 'GET'],
      requestBody: 'buffered',
      fetch: strategy,
    })
  ctx.connection.fetch.register({
    path: securityPath,
    methods: ['POST'],
    requestBody: 'buffered',
    fetch: connected((api, token) => createSecurityBridge(api, token)),
  })
  ctx.connection.fetch.register({
    path: '/api/huohuo/environment',
    methods: ['GET'],
    requestBody: 'buffered',
    fetch: async () =>
      Response.json(
        { controlled: Boolean(process.env.HUOHUO_SKILLS_PROOF) },
        { headers: { 'Cache-Control': 'no-store' } },
      ),
  })
  const bridge = connected((api, token) => createQueryBridge(api, token))
  const notifications = connected((api, token) => createNotificationBridge(api, token))
  for (const path of notificationPaths)
    ctx.connection.fetch.register({
      path,
      methods: path.endsWith('-config')
        ? ['GET', 'POST']
        : path.endsWith('-command')
          ? ['POST']
          : ['GET'],
      requestBody: 'buffered',
      fetch: notifications,
    })
  const mandates = connected((api, token) => createMandateBridge(api, token))
  const investment = connected((api, token) => createInvestmentBridge(api, token))
  for (const path of investmentPaths)
    ctx.connection.fetch.register({
      path,
      methods: [path.endsWith('-command') ? 'POST' : 'GET'],
      requestBody: 'buffered',
      fetch: investment,
    })
  for (const path of mandatePaths)
    ctx.connection.fetch.register({
      path,
      methods: [path.endsWith('-command') ? 'POST' : 'GET'],
      requestBody: 'buffered',
      fetch: mandates,
    })
  for (const path of queryPaths)
    ctx.connection.fetch.register({
      path,
      methods: ['GET'],
      requestBody: 'buffered',
      fetch: bridge,
    })
  for (const [name, mime] of [
    ['brand.png', 'image/png'],
    ['favicon.ico', 'image/x-icon'],
    ['companion/fallback.png', 'image/png'],
    ['companion/idle-poster.png', 'image/png'],
    ['companion/header-peek.png', 'image/png'],
    ['companion/huohuo-animated.glb', 'model/gltf-binary'],
    ...[
      'player.js',
      'scene-worker.js',
      'renderer.js',
      'knock-motion.js',
      'study-motion.js',
      'motion-sampling.js',
      'motion-rig.js',
      'motion-pose.js',
      'conversation-tracks.js',
      'research-tracks.js',
      'reminder-tracks.js',
      'interaction-motion.js',
      'vendor/three.module.js',
      'vendor/three.core.js',
      'vendor/GLTFLoader.js',
      'vendor/BufferGeometryUtils.js',
      'vendor/RoomEnvironment.js',
    ].map((name) => [`companion/${name}`, 'text/javascript']),
  ]) {
    const asset = new URL(
      name,
      options.assets ?? new URL('../../../product/ui/assets/', import.meta.url),
    )
    ctx.connection.fetch.register({
      path: `/api/huohuo/${name}`,
      methods: ['GET'],
      requestBody: 'buffered',
      fetch: async () =>
        new Response(new Uint8Array(await readFile(asset)), {
          headers: {
            'Content-Type': mime,
            'Cache-Control': 'no-store',
            'X-Content-Type-Options': 'nosniff',
          },
        }),
    })
  }
}
