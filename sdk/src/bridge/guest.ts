// SPDX-License-Identifier: MIT

import { SCHEMA_VERSIONS } from '@embeddablecut/engine/schema/index'
import { getPlatformSupport } from '@embeddablecut/engine/infrastructure/browser/platform-support'
import type { Editor, ExportRequest, FrameRequest } from '../editor'
import { EditorError } from '../errors'
import type { GpuAdapterOption, GpuPreference } from '../gpu'
import { SDK_VERSION } from '../version'
import {
  BRIDGE_PROTOCOL,
  BRIDGE_VERSION,
  isBridgeMessage,
  portTransport,
  toBase64,
  type BinaryResult,
  type BridgeActionEvent,
  type BridgeActionName,
  type BridgeActions,
  type BridgeEvent,
  type BridgeGpuSelectEvent,
  type BridgeMethod,
  type BridgeMethods,
  type BridgeRequest,
  type BridgeTransport,
} from './protocol'

/** `signal` aborts when the host cancels the request (`request.cancel`) or disconnects. */
type Handlers = {
  [M in BridgeMethod]: (
    params: BridgeMethods[M]['params'],
    signal: AbortSignal,
  ) => Promise<BridgeMethods[M]['result']> | BridgeMethods[M]['result']
}

/**
 * Hands an action to the host and resolves when the host completes it;
 * `runDefault` is what `ui.runDefaultAction` runs meanwhile.
 */
export type ActionDispatch = (
  action: BridgeActionName,
  payload: { trigger?: string; file?: Blob; subtitles?: { fileName: string; content: string } },
  runDefault: () => Promise<void>,
) => Promise<void>

export interface ServeBridgeOptions {
  /** Applies `ui.setTheme`; without it the method fails with `UNSUPPORTED`. */
  setTheme?: (theme: string | Record<string, string>) => void
  /** Applies `ui.setFeatures`; without it the method fails. */
  setFeatures?: (features: Record<string, boolean | 'locked'>) => void
  /** Applies `ui.setActions`, routing each action the host took to `dispatch`; without it the method fails. */
  setActions?: (actions: BridgeActions, dispatch: ActionDispatch) => void
  /** Applies `ui.openPanel`, answering whether a tab opened; without it the method fails. */
  openPanel?: (id: string) => boolean
  /**
   * Methods a particular guest adds beside the editor's (a native shell's
   * page, say). They can't replace the editor's own, and they answer like any
   * other: an error with a `code` keeps it. One that can stop takes `signal`,
   * which aborts when the host cancels the request.
   */
  methods?: Record<string, (params: unknown, signal: AbortSignal) => unknown>
}

/**
 * Serves `editor` to a host over `transport`, until the returned function
 * stops it. Sends `ready` first, then the editor's events as they happen.
 */
export function serveBridge(
  editor: Editor,
  transport: BridgeTransport,
  options: ServeBridgeOptions = {},
): () => void {
  const binary = async (blob: Blob, fileName?: string): Promise<BinaryResult> => {
    if (transport.sendBinary) return transport.sendBinary(blob, fileName)
    const named = { mimeType: blob.type, ...(fileName ? { fileName } : {}) }
    return transport.textOnly
      ? { ...named, data: toBase64(await blob.arrayBuffer()), encoding: 'base64' }
      : { ...named, data: blob }
  }

  let tookActions = false
  let nextActionId = 1
  const waitingActions = new Map<
    number,
    { runDefault: () => Promise<void>; resolve: () => void; reject: (error: Error) => void }
  >()
  const dispatch: ActionDispatch = async (action, { file, subtitles, trigger }, runDefault) => {
    const id = nextActionId++
    const done = new Promise<void>((resolve, reject) => {
      waitingActions.set(id, { runDefault, resolve, reject })
    })
    const encoded = file ? await binary(file) : null
    const payload: BridgeActionEvent = {
      id,
      action,
      ...(trigger ? { trigger } : {}),
      ...(encoded ? { file: { ...encoded, ...(subtitles ? { subtitles } : {}) } } : {}),
    }
    transport.send({ protocol: BRIDGE_PROTOCOL, version: BRIDGE_VERSION, event: 'action', payload })
    return done
  }
  // The host's requests still running, by id, so `request.cancel` can stop them.
  const running = new Map<number, AbortController>()

  const waitingAction = (id: number) => {
    const waiting = waitingActions.get(id)
    if (!waiting) throw new EditorError('OPERATION_FAILED', `No action ${id} is waiting`)
    return waiting
  }

  // `gpu.select` with `host`: each question waits for the host's answer.
  let nextSelectId = 1
  const waitingSelects = new Map<number, (preference: GpuPreference) => void>()
  const askHost = (offered: readonly GpuAdapterOption[]) =>
    new Promise<GpuPreference>((resolve) => {
      const id = nextSelectId++
      waitingSelects.set(id, resolve)
      const payload: BridgeGpuSelectEvent = { id, options: [...offered] }
      emit('gpuSelect', payload)
    })

  const handlers: Handlers = {
    'editor.describe': () => ({
      sdkVersion: SDK_VERSION,
      bridgeVersion: BRIDGE_VERSION,
      schemaVersions: { ...SCHEMA_VERSIONS },
      operations: editor.operations,
      platform: getPlatformSupport(),
      workspace: editor.workspaceKind,
    }),
    'editor.storagePersisted': () => editor.storagePersisted(),
    'editor.requestPersistentStorage': () => editor.requestPersistentStorage(),
    'project.create': (params) => editor.createProject(params),
    'project.load': async ({ document }) => {
      const { project, migrated, warnings } = await editor.loadDocument(document)
      return { project, migrated, warnings }
    },
    'project.open': ({ projectId, allowUpgrade }) =>
      editor.openProject(projectId, { allowUpgrade }),
    'project.toDocument': () => editor.toDocument(),
    'project.update': (params) => editor.updateProject(params),
    'project.toBundle': async () => binary(await editor.toBundle()),
    'project.isDirty': () => editor.dirty,
    'project.markSaved': () => {
      editor.markSaved()
      return null
    },
    'timeline.zoomToFit': () => {
      editor.zoomToFit()
      return null
    },
    'project.save': async () => {
      await editor.save()
      return null
    },
    'project.close': () => {
      editor.closeProject()
      return null
    },
    'timeline.apply': ({ operations }) => editor.apply(operations),
    'timeline.undo': () => {
      editor.undo()
      return null
    },
    'timeline.redo': () => {
      editor.redo()
      return null
    },
    'timeline.get': () => editor.timeline,
    'playback.play': () => {
      editor.play()
      return null
    },
    'playback.pause': () => {
      editor.pause()
      return null
    },
    'playback.seek': ({ frame }) => {
      editor.seek(frame)
      return null
    },
    'playback.state': () => ({ frame: editor.frame, playing: editor.playing }),
    'media.list': () => editor.media.list(),
    'media.addUrl': (params) => editor.media.addUrl(params),
    'render.frame': async (params) => binary(await editor.renderFrame(params as FrameRequest)),
    'render.export': async ({ settings, inFrame, outFrame, gpuEffects }, signal) => {
      const result = await editor.export({
        settings: settings as ExportRequest['settings'],
        inFrame,
        outFrame,
        gpuEffects,
        signal,
      })
      return {
        ...(await binary(result.blob, result.fileName)),
        durationSeconds: result.durationSeconds,
        settings: result.settings,
        warnings: result.warnings,
      }
    },
    'request.cancel': ({ id }) => {
      running.get(id)?.abort()
      return null
    },
    'gpu.status': () => editor.gpu.status(),
    'gpu.options': () => editor.gpu.options(),
    'gpu.select': ({ selection }) => {
      editor.gpu.select(selection === 'host' ? askHost : selection)
      return null
    },
    'gpu.answerSelect': ({ id, preference }) => {
      const resolve = waitingSelects.get(id)
      if (!resolve) throw new EditorError('OPERATION_FAILED', `No GPU question ${id} is waiting`)
      waitingSelects.delete(id)
      resolve(preference as GpuPreference)
      return null
    },
    'gpu.choose': ({ preference }) => {
      editor.gpu.choose(preference as GpuPreference)
      return null
    },
    'gpu.ask': () => editor.gpu.ask(),
    'gpu.reset': () => {
      editor.gpu.reset()
      return null
    },
    'settings.setPolicy': ({ policy }) => {
      editor.setSettingsPolicy(policy as Parameters<Editor['setSettingsPolicy']>[0])
      return null
    },
    'ui.setFeatures': ({ features }) => {
      if (!options.setFeatures)
        throw new EditorError('OPERATION_FAILED', 'This editor has no UI to configure')
      options.setFeatures(features)
      return null
    },
    'ui.setTheme': ({ theme }) => {
      if (!options.setTheme)
        throw new EditorError('OPERATION_FAILED', 'This editor has no UI to theme')
      options.setTheme(theme)
      return null
    },
    'ui.setActions': ({ actions }) => {
      if (!options.setActions)
        throw new EditorError('OPERATION_FAILED', 'This editor has no UI to take actions from')
      options.setActions(actions, dispatch)
      tookActions = true
      return null
    },
    'ui.openPanel': ({ id }) => {
      if (!options.openPanel)
        throw new EditorError('OPERATION_FAILED', 'This editor has no UI to open a panel in')
      return options.openPanel(id)
    },
    'ui.runDefaultAction': async ({ id }) => {
      await waitingAction(id).runDefault()
      return null
    },
    'ui.completeAction': ({ id, error }) => {
      const waiting = waitingAction(id)
      waitingActions.delete(id)
      if (error === undefined) waiting.resolve()
      else waiting.reject(new Error(error))
      return null
    },
  }

  const emit = (event: BridgeEvent, payload?: unknown) =>
    transport.send({ protocol: BRIDGE_PROTOCOL, version: BRIDGE_VERSION, event, payload })

  const handle = async (request: BridgeRequest) => {
    const reply = { protocol: BRIDGE_PROTOCOL, version: BRIDGE_VERSION, id: request.id } as const
    if (request.version !== BRIDGE_VERSION) {
      transport.send({
        ...reply,
        ok: false,
        error: { code: 'BRIDGE_VERSION', message: `This editor speaks bridge v${BRIDGE_VERSION}` },
      })
      return
    }
    const handler = Object.hasOwn(handlers, request.method)
      ? (handlers[request.method] as (params: unknown, signal: AbortSignal) => unknown)
      : options.methods && Object.hasOwn(options.methods, request.method)
        ? options.methods[request.method]!
        : null
    if (!handler) {
      transport.send({
        ...reply,
        ok: false,
        error: { code: 'UNKNOWN_METHOD', message: `No method ${request.method}` },
      })
      return
    }
    const controller = new AbortController()
    running.set(request.id, controller)
    try {
      const result = await handler(request.params, controller.signal)
      transport.send({ ...reply, ok: true, result: result ?? null })
    } catch (error) {
      const code = (error as { code?: unknown }).code
      transport.send({
        ...reply,
        ok: false,
        error: {
          code:
            (error as { name?: unknown }).name === 'AbortError'
              ? 'ABORTED'
              : typeof code === 'string'
                ? code
                : 'ERROR',
          message: error instanceof Error ? error.message : String(error),
          ...((error as { details?: unknown }).details === undefined
            ? {}
            : { details: (error as { details?: unknown }).details }),
          ...((error as { issues?: unknown }).issues === undefined
            ? {}
            : { details: (error as { issues?: unknown }).issues }),
        },
      })
    } finally {
      if (running.get(request.id) === controller) running.delete(request.id)
    }
  }

  const stop = [
    transport.onMessage((message) => {
      if ('method' in message) void handle(message)
    }),
    editor.on('project', (payload) => emit('project', payload)),
    editor.on('projectChange', (payload) => emit('projectChange', payload)),
    editor.on('dirty', (payload) => emit('dirty', payload)),
    editor.on('change', () => emit('change')),
    editor.on('playback', (payload) => emit('playback', payload)),
    editor.on('notification', (payload) => emit('notification', payload)),
    editor.on('gpu', (payload) => emit('gpu', payload)),
    editor.on('gpuDevice', (payload) => emit('gpuDevice', payload)),
    editor.on('gpuChoice', (payload) => emit('gpuChoice', payload)),
  ]
  emit('ready')
  return () => {
    for (const step of stop) step()
    // Actions go back to the editor's own: no host is left to take them.
    if (tookActions) options.setActions?.({}, dispatch)
    for (const waiting of waitingActions.values())
      waiting.reject(new Error('The host disconnected'))
    waitingActions.clear()
    // Nobody is left to take what they'd answer.
    for (const controller of running.values()) controller.abort()
    running.clear()
    // No host is left to pick: the browser's default GPU.
    for (const resolve of waitingSelects.values()) resolve('default')
    waitingSelects.clear()
    transport.close?.()
  }
}

/**
 * Inside an iframe: waits for the host page's `connect`, from one of
 * `allowedOrigins` (`'*'` allows any), and serves `editor` on the port it
 * brings. Call it as the page starts, before the editor exists if need be:
 * a connection that arrives early waits for `editor` to resolve. Returns a
 * function that stops listening and serving.
 */
export function acceptFrameConnection(
  editor: Editor | Promise<Editor>,
  allowedOrigins: readonly string[],
  options: ServeBridgeOptions = {},
): () => void {
  let stopServing: (() => void) | null = null
  let stopped = false
  const onMessage = (event: MessageEvent) => {
    const message = event.data as { type?: string } | undefined
    if (!isBridgeMessage(message) || message.type !== 'connect') return
    if (!allowedOrigins.includes('*') && !allowedOrigins.includes(event.origin)) return
    const port = event.ports[0]
    if (!port) return
    stopServing?.()
    void Promise.resolve(editor).then((ready) => {
      if (!stopped) stopServing = serveBridge(ready, portTransport(port), options)
    })
  }
  window.addEventListener('message', onMessage)
  // Tell a host that's already listening; one that isn't connects on `load`.
  window.parent?.postMessage(
    { protocol: BRIDGE_PROTOCOL, version: BRIDGE_VERSION, type: 'hello' },
    '*',
  )
  return () => {
    stopped = true
    window.removeEventListener('message', onMessage)
    stopServing?.()
  }
}
