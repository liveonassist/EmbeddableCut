// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from 'vite-plus/test'
import { resetGpuSelectionForTests } from '@embeddablecut/engine/infrastructure/gpu-shared/gpu-adapter-choice'
import { createEditor, type Editor } from '../editor'
import { serveBridge, type ActionDispatch } from './guest'
import { BridgeError, RemoteEditor, type CallOptions } from './host'
import { fromBase64, portTransport, stringTransport, toBase64 } from './protocol'

let editor: Editor | null = null
let stop: (() => void) | null = null

afterEach(() => {
  stop?.()
  editor?.dispose()
  editor = null
})

async function connectOverPorts(): Promise<RemoteEditor> {
  editor = await createEditor()
  const channel = new MessageChannel()
  const remote = new RemoteEditor(portTransport(channel.port2))
  stop = serveBridge(editor, portTransport(channel.port1))
  await remote.whenReady()
  return remote
}

describe('bridge', () => {
  it('drives an editor through a port', async () => {
    const remote = await connectOverPorts()
    const changes: unknown[] = []
    remote.on('change', () => changes.push(true))

    expect(await remote.call('project.create', { name: 'Remote', fps: 25 })).toMatchObject({
      name: 'Remote',
      fps: 25,
    })
    const [, text] = await remote.call('timeline.apply', {
      operations: [
        { op: 'addTrack', kind: 'video' },
        { op: 'addText', text: 'Over the bridge' },
      ],
    })
    const document = (await remote.call('project.toDocument')) as {
      project: { timeline: { items: unknown[] } }
    }

    expect(document.project.timeline.items).toEqual([
      expect.objectContaining({ id: (text!.detail as { id: string }).id, text: 'Over the bridge' }),
    ])
    expect(changes.length).toBeGreaterThan(0)
    remote.close()
  })

  it('passes the editor error codes back to the host', async () => {
    const remote = await connectOverPorts()

    const error = await remote
      .call('timeline.apply', { operations: [{ op: 'addText' }] })
      .catch((e) => e)

    expect(error).toBeInstanceOf(BridgeError)
    expect((error as BridgeError).code).toBe('NO_PROJECT')
    remote.close()
  })

  it('speaks the same protocol over a string channel, as a WebView does', async () => {
    editor = await createEditor()
    const toHost = new Set<(json: string) => void>()
    const toGuest = new Set<(json: string) => void>()
    const subscribe = (set: Set<(json: string) => void>) => (listener: (json: string) => void) => {
      set.add(listener)
      return () => set.delete(listener)
    }
    const remote = new RemoteEditor(
      stringTransport((json) => toGuest.forEach((l) => l(json)), subscribe(toHost)),
    )
    stop = serveBridge(
      editor,
      stringTransport((json) => toHost.forEach((l) => l(json)), subscribe(toGuest)),
    )

    const description = await remote.call('editor.describe')

    expect(description.bridgeVersion).toBe(1)
    expect(description.operations).toContain('addClip')
  })

  it("serves a guest's own methods beside the editor's, which they can't replace", async () => {
    editor = await createEditor()
    const channel = new MessageChannel()
    const remote = new RemoteEditor(portTransport(channel.port2))
    stop = serveBridge(editor, portTransport(channel.port1), {
      methods: {
        'shell.echo': (params) => params,
        'editor.describe': () => 'replaced',
        'shell.refuse': () => {
          throw Object.assign(new Error('nope'), { code: 'SHELL_REFUSED' })
        },
      },
    })
    await remote.whenReady()
    const call = remote.call.bind(remote) as (method: string, params?: unknown) => Promise<unknown>

    expect(await call('shell.echo', { a: 1 })).toEqual({ a: 1 })
    expect(await call('editor.describe')).toMatchObject({ bridgeVersion: 1 })
    expect(await call('shell.refuse').catch((e: BridgeError) => e.code)).toBe('SHELL_REFUSED')
    remote.close()
  })

  it('cancels a running request when the host aborts its call', async () => {
    editor = await createEditor()
    const channel = new MessageChannel()
    const remote = new RemoteEditor(portTransport(channel.port2))
    let started: () => void = () => {}
    const running = new Promise<void>((resolve) => (started = resolve))
    const guestAborted = new Promise<string>((resolve) => {
      stop = serveBridge(editor!, portTransport(channel.port1), {
        methods: {
          'shell.wait': (_params, signal) =>
            new Promise((_, reject) => {
              started()
              signal.addEventListener('abort', () => {
                resolve('aborted')
                reject(new DOMException('Stopped', 'AbortError'))
              })
            }),
        },
      })
    })
    await remote.whenReady()
    const call = remote.call.bind(remote) as (
      method: string,
      params?: unknown,
      options?: CallOptions,
    ) => Promise<unknown>
    const controller = new AbortController()

    const result = call('shell.wait', {}, { signal: controller.signal }).catch((e: Error) => e)
    await running
    controller.abort()

    expect(((await result) as Error).name).toBe('AbortError')
    expect(await guestAborted).toBe('aborted')
    // The bridge still answers, and a signal aborted first sends nothing.
    expect(await call('editor.describe')).toMatchObject({ bridgeVersion: 1 })
    const early = await call('shell.wait', {}, { signal: AbortSignal.abort() }).catch(
      (e: Error) => e,
    )
    expect((early as Error).name).toBe('AbortError')
    remote.close()
  })

  it("reports a guest's own AbortError as ABORTED", async () => {
    editor = await createEditor()
    const channel = new MessageChannel()
    const remote = new RemoteEditor(portTransport(channel.port2))
    stop = serveBridge(editor, portTransport(channel.port1), {
      methods: {
        'shell.stopped': () => {
          throw new DOMException('Render cancelled', 'AbortError')
        },
      },
    })
    await remote.whenReady()
    const call = remote.call.bind(remote) as (method: string) => Promise<unknown>

    expect(await call('shell.stopped').catch((e: BridgeError) => e.code)).toBe('ABORTED')
    remote.close()
  })

  it("hands bytes to the transport's own channel when it has one", async () => {
    editor = await createEditor()
    const channel = new MessageChannel()
    const sent: Blob[] = []
    let dispatch: ActionDispatch | null = null
    const remote = new RemoteEditor(portTransport(channel.port2))
    stop = serveBridge(
      editor,
      {
        ...portTransport(channel.port1),
        sendBinary: async (blob) => {
          sent.push(blob)
          return { mimeType: blob.type, ref: 'upload-1', size: blob.size }
        },
      },
      { setActions: (_actions, given) => (dispatch = given) },
    )
    await remote.whenReady()
    await remote.call('ui.setActions', { actions: { deliver: true } })
    const delivered = new Promise((resolve) => remote.on('action', resolve))

    // Never completed: the host disconnecting at the end fails it.
    dispatch!(
      'deliver',
      { file: new Blob(['video'], { type: 'video/mp4' }) },
      async () => {},
    ).catch(() => {})

    expect(await delivered).toMatchObject({
      action: 'deliver',
      file: { mimeType: 'video/mp4', ref: 'upload-1', size: 5 },
    })
    expect(sent).toHaveLength(1)
    expect(() => RemoteEditor.toBlob({ mimeType: 'video/mp4', ref: 'upload-1' })).toThrow(
      /upload-1/,
    )
    remote.close()
  })

  it('lets the host page pick the GPU, as a function would in its own page', async () => {
    resetGpuSelectionForTests()
    const infos: Record<GPUPowerPreference, Partial<GPUAdapterInfo>> = {
      'low-power': { vendor: 'intel', architecture: 'xe-lpg', device: '', description: '' },
      'high-performance': { vendor: 'nvidia', architecture: 'ada', device: '', description: '' },
    }
    Object.defineProperty(navigator, 'gpu', {
      configurable: true,
      value: {
        requestAdapter: vi.fn(async (options?: GPURequestAdapterOptions) =>
          options?.powerPreference
            ? ({ info: infos[options.powerPreference] } as GPUAdapter)
            : null,
        ),
      },
    })
    try {
      const remote = await connectOverPorts()
      const asked: unknown[] = []
      remote.on('gpuSelect', (payload) => {
        const { id, options } = payload as { id: number; options: unknown[] }
        asked.push(options)
        void remote.call('gpu.answerSelect', { id, preference: 'high-performance' })
      })
      const picked = new Promise<void>((resolve) =>
        remote.on('gpu', (status) => {
          const { selection } = status as { selection: { preference: string } }
          if (selection.preference === 'high-performance') resolve()
        }),
      )

      await remote.call('gpu.select', { selection: 'host' })
      await picked

      expect(asked).toEqual([
        [
          expect.objectContaining({ preference: 'low-power' }),
          expect.objectContaining({ preference: 'high-performance' }),
        ],
      ])
      expect(await remote.call('gpu.status')).toMatchObject({
        selection: { mode: 'host', preference: 'high-performance', pending: null },
      })
      // The user can't override a host that picks.
      expect(
        await remote
          .call('gpu.choose', { preference: 'low-power' })
          .catch((e: BridgeError) => e.code),
      ).toBe('GPU_SELECTION_INVALID')
      remote.close()
    } finally {
      Reflect.deleteProperty(navigator, 'gpu')
      resetGpuSelectionForTests()
    }
  })

  it('round-trips binary results as base64', () => {
    const bytes = new Uint8Array(70_000).map((_, i) => i % 256)

    expect(new Uint8Array(fromBase64(toBase64(bytes.buffer)))).toEqual(bytes)
    expect(
      RemoteEditor.toBlob({
        mimeType: 'image/png',
        data: toBase64(bytes.buffer),
        encoding: 'base64',
      }).size,
    ).toBe(70_000)
  })
})
