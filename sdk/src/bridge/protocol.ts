// SPDX-License-Identifier: MIT

/**
 * The bridge protocol: an `Editor` driven from outside its page. An iframe's
 * host page speaks it over a `MessagePort`; a native shell (Flutter's
 * WebView) speaks the same JSON over a string channel. docs/BRIDGE.md is the
 * reference other implementations follow.
 *
 * Versioned on its own: `BRIDGE_VERSION` changes when a message's shape does,
 * not when the SDK's does.
 */

import type { PlatformSupport } from '@embeddablecut/engine/infrastructure/browser/platform-support'
import type { GpuEffectsPolicy } from '@embeddablecut/engine/headless/gpu-effects-policy'
import type { WorkspaceKind } from '../editor'

export const BRIDGE_PROTOCOL = 'embeddablecut.bridge'
export const BRIDGE_VERSION = 1

/** Every method a host can call, and what it takes and returns. */
export interface BridgeMethods {
  /** Versions and capabilities, so a host can check what it's talking to. */
  'editor.describe': {
    params: undefined
    result: {
      sdkVersion: string
      bridgeVersion: number
      schemaVersions: Record<string, unknown>
      operations: string[]
      /** What the editor's browser supports (`getPlatformSupport`). */
      platform: PlatformSupport
      workspace: WorkspaceKind
    }
  }
  /** `Editor.storagePersisted`. */
  'editor.storagePersisted': { params: undefined; result: boolean | null }
  /** `Editor.requestPersistentStorage`: Firefox asks the user, so call it from a gesture. */
  'editor.requestPersistentStorage': { params: undefined; result: boolean }
  'project.create': {
    params: {
      name: string
      width?: number
      height?: number
      fps?: number
      backgroundColor?: string
    }
    result: ProjectSummary
  }
  /** A project document, as JSON. */
  'project.load': {
    params: { document: unknown }
    result: { project: ProjectSummary; migrated: boolean; warnings: unknown[] }
  }
  'project.open': { params: { projectId: string; allowUpgrade?: boolean }; result: ProjectSummary }
  'project.toDocument': { params: undefined; result: unknown }
  /** `Editor.updateProject`: the project's name, canvas, frame rate and background. */
  'project.update': {
    params: {
      name?: string
      width?: number
      height?: number
      fps?: number
      backgroundColor?: string
      framing?: 'fit' | 'fill' | 'keep'
    }
    result: ProjectSummary
  }
  /** The project and its local media as one file (`Editor.toBundle`). */
  'project.toBundle': { params: undefined; result: BinaryResult }
  'project.isDirty': { params: undefined; result: boolean }
  'project.markSaved': { params: undefined; result: null }
  'timeline.zoomToFit': { params: undefined; result: null }
  'project.save': { params: undefined; result: null }
  'project.close': { params: undefined; result: null }
  'timeline.apply': {
    params: { operations: Array<Record<string, unknown> & { op: string }> }
    result: Array<{ op: string; callerId?: string; detail?: unknown }>
  }
  'timeline.undo': { params: undefined; result: null }
  'timeline.redo': { params: undefined; result: null }
  'timeline.get': { params: undefined; result: unknown }
  'playback.play': { params: undefined; result: null }
  'playback.pause': { params: undefined; result: null }
  'playback.seek': { params: { frame: number }; result: null }
  'playback.state': { params: undefined; result: { frame: number; playing: boolean } }
  'media.list': { params: undefined; result: unknown[] }
  'media.addUrl': {
    params: {
      url: string
      fileName?: string
      mimeType?: string
      key?: string
      expiresAt?: number
      fetchable?: boolean
    }
    result: unknown
  }
  'render.frame': {
    params: {
      frame?: number
      atSeconds?: number
      width?: number
      height?: number
      format?: string
      quality?: number
      gpuEffects?: GpuEffectsPolicy
    }
    result: BinaryResult
  }
  /** Cancellable: `request.cancel`, or a `signal` in `RemoteEditor.call`. */
  'render.export': {
    params: {
      settings?: Record<string, unknown>
      inFrame?: number
      outFrame?: number
      gpuEffects?: GpuEffectsPolicy
    }
    result: BinaryResult & { durationSeconds: number; settings: unknown; warnings: unknown[] }
  }
  /**
   * Asks the guest to stop the host's request `id`, which then fails with
   * `ABORTED`. Answered `null` whether or not that request could stop or was
   * still running: only those marked cancellable stop.
   */
  'request.cancel': { params: { id: number }; result: null }
  /** Replaces the editor's settings policy (`EditorOptions.settings`); `null` removes it. */
  'settings.setPolicy': {
    params: {
      policy: { values?: Record<string, unknown>; locked?: string[]; hidden?: string[] } | null
    }
    result: null
  }
  /** `editor.gpu.status()`: the GPU, its selection, losses, decoders and uploads. */
  'gpu.status': { params: undefined; result: unknown }
  /** `editor.gpu.options()`: the GPUs the browser offers for each power preference. */
  'gpu.options': { params: undefined; result: unknown[] }
  /**
   * `editor.gpu.select`. `host` has the guest ask the host instead of a
   * function: a `gpuSelect` event, answered with `gpu.answerSelect`.
   */
  'gpu.select': { params: { selection: BridgeGpuSelection }; result: null }
  /** The host's pick for a `gpuSelect` event: `default`, `low-power` or `high-performance`. */
  'gpu.answerSelect': { params: { id: number; preference: string }; result: null }
  /** `editor.gpu.choose`: the user's choice, under `ask`. */
  'gpu.choose': { params: { preference: string }; result: null }
  /** `editor.gpu.ask`: shows the editor's GPU dialog again; `false` where there's nothing to choose. */
  'gpu.ask': { params: undefined; result: boolean }
  /** `editor.gpu.reset`. */
  'gpu.reset': { params: undefined; result: null }
  /** Editor UI only: switch the theme by preset name, or override tokens. */
  'ui.setTheme': { params: { theme: string | Record<string, string> }; result: null }
  /** Editor UI only: hide (`false`) or lock (`'locked'`) built-in features by id; replaces the last set. */
  'ui.setFeatures': { params: { features: Record<string, boolean | 'locked'> }; result: null }
  /**
   * Editor UI only: the actions the host takes over, replacing the last set.
   * Each then reaches the host as an `action` event, and waits for its
   * `ui.completeAction`.
   */
  'ui.setActions': { params: { actions: BridgeActions }; result: null }
  /**
   * Editor UI only: opens the media sidebar on a tab, a built-in one's id or a
   * contributed panel's; `false` when no tab the user could open has that id.
   */
  'ui.openPanel': { params: { id: string }; result: boolean }
  /** Runs the editor's own behavior for a waiting action, as `runDefault()` does in the page. */
  'ui.runDefaultAction': { params: { id: number }; result: null }
  /** Ends a waiting action; an `error` is shown to the user as its failure. */
  'ui.completeAction': { params: { id: number; error?: string }; result: null }
}

/** What the host calls an action where the editor offers it: a label, and a Lucide `icon` name. */
export interface BridgeActionLabel {
  label?: string
  icon?: string
}

/**
 * The editor actions a host takes over (`EditorActions` in the UI), by name:
 * `true`, or what to call it.
 */
export interface BridgeActions {
  save?: boolean | BridgeActionLabel
  /** Offered beside Save only when taken, so it needs a `label`. */
  saveAs?: BridgeActionLabel & { label: string }
  exportVideo?: boolean | BridgeActionLabel
  exportBundle?: boolean | BridgeActionLabel
  /** The export dialog's Download. */
  deliver?: boolean | BridgeActionLabel
  help?: boolean | BridgeActionLabel
}

export type BridgeActionName = keyof BridgeActions

/** The payload of an `action` event. */
export interface BridgeActionEvent {
  /** Names the action in `ui.runDefaultAction` and `ui.completeAction`. */
  id: number
  action: BridgeActionName
  /** `save`'s: `user`, `auto`, `leave` or `export`. */
  trigger?: string
  /** `deliver`'s: the rendered file. */
  file?: BinaryResult & { subtitles?: { fileName: string; content: string } }
}

export type BridgeMethod = keyof BridgeMethods

/** `GpuOptions.selection` over a bridge, where a function can't go: `host` asks the host. */
export type BridgeGpuSelection = 'ask' | 'default' | 'low-power' | 'high-performance' | 'host'

/** The payload of a `gpuSelect` event: the GPUs offered, to answer with `gpu.answerSelect`. */
export interface BridgeGpuSelectEvent {
  id: number
  options: unknown[]
}

export interface ProjectSummary {
  id: string
  name: string
  width: number
  height: number
  fps: number
  backgroundColor: string
}

/**
 * Bytes a method returns. Over a `MessagePort` `data` is the `Blob` itself,
 * which a port carries by reference, so an export or bundle is never read
 * into memory on the way; over a string channel it's base64 and `encoding`
 * says so.
 */
export interface BinaryResult {
  mimeType: string
  fileName?: string
  /** Absent when the bytes went another way (`ref`). */
  data?: Blob | string
  encoding?: 'base64'
  /** Names bytes the transport delivered itself (`BridgeTransport.sendBinary`). */
  ref?: string
  /** Their size in bytes, given with `ref`. */
  size?: number
}

/**
 * Events the guest sends unasked: the editor's own, `ready` once it can take
 * calls, and `action` for an action the host took over.
 */
export type BridgeEvent =
  | 'ready'
  | 'project'
  | 'projectChange'
  | 'change'
  | 'dirty'
  | 'playback'
  | 'notification'
  | 'action'
  | 'gpu'
  | 'gpuDevice'
  | 'gpuChoice'
  | 'gpuSelect'

interface Envelope {
  protocol: typeof BRIDGE_PROTOCOL
  version: number
}

export interface BridgeRequest extends Envelope {
  id: number
  method: BridgeMethod
  params?: unknown
}

export type BridgeResponse = Envelope & { id: number } & (
    | { ok: true; result: unknown }
    | { ok: false; error: { code: string; message: string; details?: unknown } }
  )

export interface BridgeEventMessage extends Envelope {
  event: BridgeEvent
  payload?: unknown
}

export type BridgeMessage = BridgeRequest | BridgeResponse | BridgeEventMessage

/** Sends and receives bridge messages; a port carries objects, a string channel JSON. */
export interface BridgeTransport {
  /** Whether `data` in binary results must be base64 (true for string channels). */
  readonly textOnly: boolean
  /**
   * Hands bytes to the host some other way than in the message, and returns
   * what the result carries instead of `data`. A native shell's string channel
   * can't take a video as base64: its page sends the bytes to the shell's
   * loopback server, and the result names the upload (`ref`).
   */
  sendBinary?(blob: Blob, fileName?: string): Promise<BinaryResult>
  send(message: BridgeMessage, transfer?: Transferable[]): void
  onMessage(listener: (message: BridgeMessage) => void): () => void
  close?(): void
}

export function isBridgeMessage(value: unknown): value is BridgeMessage {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as Envelope).protocol === BRIDGE_PROTOCOL &&
    typeof (value as Envelope).version === 'number'
  )
}

/** A transport over a `MessagePort`: structured clone, transferable buffers. */
export function portTransport(port: MessagePort): BridgeTransport {
  port.start()
  return {
    textOnly: false,
    send: (message, transfer = []) => port.postMessage(message, transfer),
    onMessage(listener) {
      const handle = (event: MessageEvent) => {
        if (isBridgeMessage(event.data)) listener(event.data)
      }
      port.addEventListener('message', handle)
      return () => port.removeEventListener('message', handle)
    },
    close: () => port.close(),
  }
}

/**
 * A transport over strings: what a WebView offers. `post` hands a JSON
 * string to the host (a Flutter `JavaScriptChannel`'s `postMessage`);
 * `subscribe` registers for the strings the host injects.
 */
export function stringTransport(
  post: (json: string) => void,
  subscribe: (listener: (json: string) => void) => () => void,
): BridgeTransport {
  return {
    textOnly: true,
    send: (message) => post(JSON.stringify(message)),
    onMessage(listener) {
      return subscribe((json) => {
        try {
          const message: unknown = JSON.parse(json)
          if (isBridgeMessage(message)) listener(message)
        } catch {
          // Not ours.
        }
      })
    },
  }
}

export function toBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer)
  let binary = ''
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  }
  return btoa(binary)
}

export function fromBase64(text: string): ArrayBuffer {
  const binary = atob(text)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  return bytes.buffer
}
