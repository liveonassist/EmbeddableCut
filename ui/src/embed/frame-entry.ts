// SPDX-License-Identifier: MIT

/**
 * The editor page (`embed.html`): an editor filling the page, driven over the
 * bridge by whoever embeds it.
 *
 * - In an iframe, `mountEditorFrame` connects with a `MessagePort`;
 *   `?parent=<origin>` names who may (repeatable; this page's own origin when
 *   absent).
 * - In a WebView (Flutter's `webview_flutter`, say), the native shell adds a
 *   JavaScript channel named `EmbeddableCutHost`; messages to the page go to
 *   `window.embeddableCutBridge.receive(json)`. docs/BRIDGE.md has the protocol.
 *
 * `?workspace=opfs` keeps local media in the page origin's private storage;
 * `?productName=` is what the editor's copy calls itself; `?panel=` is the
 * media sidebar's tab to open with (`MountEditorOptions.initialPanel`);
 * `?gpu=` is `EditorOptions.gpu.selection` (`host`: the browser's default
 * until the host's `gpu.select` arrives) and `?gpuAdvice=off` turns the
 * integrated-GPU advice off.
 */

import {
  acceptFrameConnection,
  serveBridge,
  stringTransport,
  type ServeBridgeOptions,
} from '@embeddablecut/sdk'
import { mountEditor, type MountedEditor } from './mount'
import { bridgedActions } from './frame-actions'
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

const params = new URLSearchParams(location.search)
const parents = params.getAll('parent')
const GPU_SELECTIONS = ['ask', 'default', 'low-power', 'high-performance'] as const
const gpuParam = params.get('gpu')
const gpuSelection =
  gpuParam === 'host'
    ? 'default'
    : GPU_SELECTIONS.find((selection) => selection === gpuParam)
let mounted: MountedEditor | null = null
const setTheme = (theme: string | Record<string, string>) =>
  mounted?.setTheme(theme as Parameters<MountedEditor['setTheme']>[0])
const setFeatures = (features: Record<string, boolean | 'locked'>) =>
  mounted?.setFeatures(features as Parameters<MountedEditor['setFeatures']>[0])
const setActions: ServeBridgeOptions['setActions'] = (actions, dispatch) =>
  mounted?.setActions(bridgedActions(actions, dispatch))
const openPanel = (id: string) => mounted?.openPanel(id) ?? false

const ready = mountEditor(document.body, {
  isolation: 'none',
  workspace: params.get('workspace') === 'opfs' ? 'opfs' : undefined,
  productName: params.get('productName') ?? undefined,
  initialPanel: params.get('panel') ?? undefined,
  gpu: {
    ...(gpuSelection ? { selection: gpuSelection } : {}),
    advice: params.get('gpuAdvice') !== 'off',
  },
}).then((editor) => {
  mounted = editor
  return editor.editor
})

const native = window.EmbeddableCutHost
if (native) {
  const listeners = new Set<(json: string) => void>()
  window.embeddableCutBridge = {
    receive: (json) => listeners.forEach((listener) => listener(json)),
  }
  void ready.then((editor) =>
    serveBridge(
      editor,
      stringTransport(
        (json) => native.postMessage(json),
        (listener) => {
          listeners.add(listener)
          return () => listeners.delete(listener)
        },
      ),
      { setTheme, setFeatures, setActions, openPanel },
    ),
  )
} else {
  acceptFrameConnection(ready, parents.length > 0 ? parents : [location.origin], {
    setTheme,
    setFeatures,
    setActions,
    openPanel,
  })
}
