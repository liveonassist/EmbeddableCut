// SPDX-License-Identifier: MIT

/**
 * The page a native shell (`package:embeddablecut` for Flutter) loads into
 * its web view: the engine and the editor's preview, with everything around
 * them drawn natively. The web view is the preview pane.
 *
 * It speaks the bridge (docs/BRIDGE.md) over the shell's JavaScript channel,
 * `EmbeddableCutHost`, plus the methods a native UI needs: the state mirror,
 * the engine's actions, filmstrips and waveforms. Bytes travel through the
 * shell's loopback server, which also serves this page (`loopback.ts`).
 */

import {
  BRIDGE_PROTOCOL,
  BRIDGE_VERSION,
  createEditor,
  serveBridge,
  stringTransport,
  type BridgeTransport,
  type Editor,
  type ExportRequest,
} from '@embeddablecut/sdk'
import { mount } from 'svelte'
import { ensureEditorFonts } from '../embed/fonts'
import { ThemeController } from '../theme/theme'
import NativePreview from './native-preview.svelte'
import { touchAsMouse } from './touch-as-mouse'
import { installIdleCallbackFallback } from '@/infrastructure/browser/idle-callback'
import { setProductName } from '@/i18n/product-name'
import { changeAppLanguage } from '@/i18n'
import { actionNames, invokeAction } from './actions'
import { followFilmstrip, readWaveform } from './media-reads'
import { DEVICE_KEY_PREFIX, deviceFileUrl, sendToShell } from './loopback'
import { watchState, type SliceName } from './mirror'
import type { NativeContext } from './context'
import { timelineMethods } from './timeline-methods'
import { inspectorMethods } from './inspector-methods'
import { libraryMethods } from './library-methods'
import '../styles/app.css'

interface NativeChannel {
  postMessage(message: string): void
}

declare global {
  interface Window {
    EmbeddableCutHost?: NativeChannel
    embeddableCutBridge?: { receive(json: string): void }
  }
}

/** A device file the shell serves, as `media.addDeviceFiles` takes it. */
interface DeviceFile {
  id: string
  fileName: string
  mimeType?: string
}

// WebKit (WKWebView) ships without requestIdleCallback, which the engine and UI use.
installIdleCallbackFallback()

const params = new URLSearchParams(location.search)
const productName = params.get('productName')
if (productName) setProductName(productName)
// The shell's language, else the device's, as the detector finds it.
const language = params.get('lang') ?? navigator.language

function channel(): NativeChannel {
  // The shell adds the channel before the page loads.
  const native = window.EmbeddableCutHost
  if (!native) throw new Error('No native shell: open this page from package:embeddablecut')
  return native
}

function transport(): BridgeTransport {
  const native = channel()
  const listeners = new Set<(json: string) => void>()
  window.embeddableCutBridge = {
    receive: (json) => listeners.forEach((listener) => listener(json)),
  }
  return {
    ...stringTransport(
      (json) => native.postMessage(json),
      (listener) => {
        listeners.add(listener)
        return () => listeners.delete(listener)
      },
    ),
    sendBinary: sendToShell,
  }
}

async function start(): Promise<void> {
  await changeAppLanguage(language).catch(() => {})
  const editor = await createEditor({
    workspace: 'opfs',
    media: {
      // Device files are served by the shell under an id it keeps; their URL
      // carries this run's token, so it's made fresh on every load.
      resolve: async (asset) => {
        const key = asset.source.type === 'url' ? asset.source.key : undefined
        if (!key?.startsWith(DEVICE_KEY_PREFIX)) return null
        return { url: deviceFileUrl(key.slice(DEVICE_KEY_PREFIX.length)) }
      },
    },
  })

  const root = document.getElementById('preview')!
  root.classList.add('ec-root')
  ensureEditorFonts()
  const theme = new ThemeController(root)
  theme.setTheme(params.get('theme') === 'light' ? 'light' : 'dark')
  mount(NativePreview, { target: root, props: { editor, theme, portalTarget: root } })
  touchAsMouse(root)

  const wire = transport()
  const emit = (event: string, payload: unknown) =>
    wire.send({
      protocol: BRIDGE_PROTOCOL,
      version: BRIDGE_VERSION,
      event: event as never,
      payload,
    })

  let stopWatching: (() => void) | null = null
  const filmstrips = new Map<number, () => void>()
  let nextFollow = 1

  const context: NativeContext = { editor, emit, upload: sendToShell }
  serveBridge(editor, wire, {
    setTheme: (value) => theme.setTheme(value as Parameters<ThemeController['setTheme']>[0]),
    methods: {
      ...timelineMethods(context),
      ...inspectorMethods(context),
      ...libraryMethods(context),
      /** Starts (or restarts) the mirror; the first `state` event holds every slice whole. */
      'state.watch': (params) => {
        const { slices } = params as { slices: SliceName[] }
        stopWatching?.()
        stopWatching = watchState(slices, (patch) => emit('state', patch))
        return null
      },
      'state.unwatch': () => {
        stopWatching?.()
        stopWatching = null
        return null
      },
      'actions.invoke': (params) => {
        const { name, args } = params as { name: string; args?: unknown[] }
        return invokeAction(name, args)
      },
      'actions.list': () => actionNames(),
      'media.addDeviceFiles': (params) =>
        addDeviceFiles(editor, (params as { files: DeviceFile[] }).files),
      'media.followFilmstrip': (params) => {
        const { mediaId } = params as { mediaId: string }
        const id = nextFollow++
        filmstrips.set(
          id,
          followFilmstrip(mediaId, sendToShell, (update) => emit('filmstrip', { id, ...update })),
        )
        return id
      },
      'media.unfollowFilmstrip': (params) => {
        const { id } = params as { id: number }
        filmstrips.get(id)?.()
        filmstrips.delete(id)
        return null
      },
      'media.waveform': (params) => {
        const { mediaId, pixelsPerSecond } = params as { mediaId: string; pixelsPerSecond: number }
        return readWaveform(mediaId, pixelsPerSecond, sendToShell)
      },
      'render.exportWithProgress': async (params, signal) => {
        const { settings, inFrame, outFrame } = (params ?? {}) as Omit<ExportRequest, 'onProgress'>
        const result = await editor.export({
          settings,
          inFrame,
          outFrame,
          signal,
          onProgress: (progress) => emit('exportProgress', progress),
        })
        return {
          ...(await sendToShell(result.blob, result.fileName)),
          durationSeconds: result.durationSeconds,
          settings: result.settings,
          warnings: result.warnings,
        }
      },
    },
  })
}

async function addDeviceFiles(editor: Editor, files: DeviceFile[]) {
  const results = await editor.media.addUrls(
    files.map((file) => ({
      url: deviceFileUrl(file.id),
      key: `${DEVICE_KEY_PREFIX}${file.id}`,
      fileName: file.fileName,
      ...(file.mimeType ? { mimeType: file.mimeType } : {}),
      fetchable: true,
    })),
  )
  return results.map((result, index) =>
    result.asset
      ? { id: files[index]!.id, asset: result.asset }
      : { id: files[index]!.id, error: result.error.message },
  )
}

start().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error)
  // The bridge isn't up, so say it on the channel the only way it can be read.
  window.EmbeddableCutHost?.postMessage(
    JSON.stringify({
      protocol: BRIDGE_PROTOCOL,
      version: BRIDGE_VERSION,
      event: 'fatal',
      payload: { message },
    }),
  )
})
