// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from 'vite-plus/test'
import type { ProjectDocument } from '@embeddablecut/engine/schema/index'
import {
  asHandle,
  createRoot,
} from '@embeddablecut/engine/infrastructure/storage/workspace-fs/__tests__/in-memory-handle'
import { createEditor, type Editor } from './editor'
import { EditorError } from './errors'
import type { Extension } from './extensions'
import { useSettingsStore } from '@embeddablecut/engine/features/settings/stores/settings-store'
import { mediaLibraryService } from '@embeddablecut/engine/features/media-library/services/media-library-service'
import { mediaTranscriptionService } from '@embeddablecut/engine/features/media-library/services/media-transcription-service'
import { TranscribeStream } from '@embeddablecut/engine/features/media-library/transcription/browser-transcriber'
import { useSelectionStore } from '@embeddablecut/engine/shared/state/selection/index'
import { useCompositionsStore } from '@embeddablecut/engine/features/timeline/stores/compositions-store'
import { createPreComp } from '@embeddablecut/engine/features/timeline/stores/actions/composition-actions'
import {
  resetGpuRuntimeStatus,
  setGpuSafeMode,
} from '@embeddablecut/engine/infrastructure/gpu-shared/gpu-status'

let editor: Editor | null = null

afterEach(() => {
  editor?.dispose()
  editor = null
  resetGpuRuntimeStatus()
})

async function newEditor(...args: Parameters<typeof createEditor>): Promise<Editor> {
  editor = await createEditor(...args)
  return editor
}

function codeOf(error: unknown): string | undefined {
  return error instanceof EditorError ? error.code : undefined
}

const urlAsset = {
  id: 'media-url',
  fileName: 'clip.mp4',
  mimeType: 'video/mp4',
  fileSize: 4096,
  duration: 4,
  width: 1280,
  height: 720,
  fps: 30,
  codec: 'avc1.64001f',
  bitrate: 1000,
  source: { type: 'url' as const, url: 'https://cdn.example.com/clip.mp4' },
}

describe('editor', () => {
  it('edits a new project and saves it as a document', async () => {
    const e = await newEditor()
    await e.createProject({ name: 'Demo', width: 1280, height: 720, fps: 30 })

    const [track, text] = e.apply([
      { op: 'addTrack', callerId: 'track', kind: 'video' },
      {
        op: 'addText',
        trackId: { $ref: 'track#/detail/trackId' },
        text: 'Hello',
        durationInFrames: 60,
      },
    ])

    const document = e.toDocument()
    const item = document.project.timeline?.items.find(
      (i) => i.id === (text!.detail as { id: string }).id,
    )
    expect(item).toMatchObject({
      type: 'text',
      text: 'Hello',
      trackId: (track!.detail as { trackId: string }).trackId,
    })
    expect(document.requires).toEqual([])
  })

  it('undoes a batch of operations as one step', async () => {
    const e = await newEditor()
    await e.createProject({ name: 'Demo' })
    e.apply({ op: 'addTrack', kind: 'video' })

    e.apply([
      { op: 'addText', text: 'One' },
      { op: 'addText', text: 'Two' },
    ])
    expect(e.timeline.items).toHaveLength(2)

    e.undo()
    expect(e.timeline.items).toHaveLength(0)
    e.redo()
    expect(e.timeline.items).toHaveLength(2)
  })

  it('trims with in and out points that undo with the rest of the batch', async () => {
    const e = await newEditor()
    await e.createProject({ name: 'Demo', fps: 30 })
    e.apply({ op: 'setInOutPoints', inPoint: 30, outPoint: 120 })
    const tracks = e.timeline.tracks.length

    const [, trim] = e.apply([
      { op: 'addTrack', kind: 'video' },
      { op: 'setInOutPoints', inPoint: 60, outPoint: 240 },
    ])
    expect(trim!.detail).toEqual({ inPoint: 60, outPoint: 240 })
    expect(e.timeline).toMatchObject({ inPoint: 60, outPoint: 240 })

    e.undo()
    expect(e.timeline).toMatchObject({ inPoint: 30, outPoint: 120 })
    expect(e.timeline.tracks).toHaveLength(tracks)
  })

  it('announces an edit once, however many stores it writes', async () => {
    const e = await newEditor()
    await e.createProject({ name: 'Demo' })
    await Promise.resolve()
    let changes = 0
    e.on('change', () => changes++)

    e.apply([
      { op: 'addTrack', kind: 'video' },
      { op: 'addText', text: 'One' },
    ])
    await Promise.resolve()

    expect(changes).toBe(1)
  })

  it("renders without rewriting the editor's compositions", async () => {
    const e = await newEditor()
    await e.createProject({ name: 'Demo' })
    const [, text] = e.apply([
      { op: 'addTrack', kind: 'video' },
      { op: 'addText', text: 'Nested', durationInFrames: 30 },
    ])
    expect(createPreComp('Nest', [(text!.detail as { id: string }).id])).not.toBeNull()
    await Promise.resolve()
    const compositions = useCompositionsStore.getState().compositions
    expect(compositions).toHaveLength(1)
    let changes = 0
    e.on('change', () => changes++)

    // jsdom can't draw, so the render fails, but only after it has read its inputs.
    await e.renderFrame({ frame: 0 }).catch(() => {})
    await Promise.resolve()

    expect(useCompositionsStore.getState().compositions).toBe(compositions)
    expect(changes).toBe(0)
  })

  it('stops an export its signal cancels, before it renders anything', async () => {
    const e = await newEditor()
    await e.createProject({ name: 'Demo' })
    e.apply([
      { op: 'addTrack', kind: 'video' },
      { op: 'addText', text: 'Probe', durationInFrames: 30 },
    ])
    const onProgress = vi.fn()

    const early = await e
      .export({ signal: AbortSignal.abort(), onProgress })
      .catch((error: unknown) => error)
    const controller = new AbortController()
    // jsdom has no encoder, so an export that got as far as rendering would
    // fail on its codec instead.
    const preparing = e.export({ signal: controller.signal, onProgress }).catch((error) => error)
    controller.abort()

    expect((early as Error).name).toBe('AbortError')
    expect(((await preparing) as Error).name).toBe('AbortError')
    expect(onProgress).not.toHaveBeenCalled()
  })

  it('reloads its own documents without loss', async () => {
    const first = await newEditor()
    await first.createProject({ name: 'Round trip' })
    first.apply([
      { op: 'addTrack', kind: 'video' },
      { op: 'addText', text: 'Kept' },
    ])
    const saved = JSON.parse(JSON.stringify(first.toDocument())) as ProjectDocument
    first.dispose()

    const second = await newEditor()
    const { project, warnings } = await second.loadDocument(saved)

    expect(project.name).toBe('Round trip')
    expect(warnings).toEqual([])
    expect(second.timeline.items).toEqual(saved.project.timeline?.items)
  })

  it('allows one live editor per page', async () => {
    await newEditor()
    await expect(createEditor()).rejects.toSatisfy((error) => codeOf(error) === 'EDITOR_ACTIVE')
  })

  it('says whether projects live in a folder, private storage or nowhere', async () => {
    // jsdom has no private storage, as some private windows don't.
    expect((await newEditor()).workspaceKind).toBe('none')
    editor!.dispose()

    const origin = createRoot('origin')
    const storage = {
      getDirectory: async () =>
        Object.assign(asHandle(origin), {
          resolve: async (handle: FileSystemHandle) =>
            handle.name === 'embeddablecut' ? ['embeddablecut'] : null,
        }),
    }
    vi.stubGlobal('navigator', Object.assign(Object.create(navigator), { storage }))
    try {
      expect((await newEditor()).workspaceKind).toBe('private')
      editor!.dispose()
      // A folder the user picked, as only Chromium can give.
      expect((await newEditor({ workspace: asHandle(createRoot('Projects')) })).workspaceKind).toBe(
        'folder',
      )
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('refuses media sources the host turned off', async () => {
    const source = await newEditor()
    await source.createProject({ name: 'Remote' })
    const document = { ...source.toDocument(), assets: [urlAsset] }
    source.dispose()

    const e = await newEditor({ media: { url: false } })
    expect(e.mediaSources).toEqual({ local: true, url: false })
    await expect(e.loadDocument(document)).rejects.toSatisfy(
      (error) => codeOf(error) === 'MEDIA_SOURCE_DISABLED',
    )
  })
})

describe('transcript captions', () => {
  const mediaId = urlAsset.id

  afterEach(() => vi.restoreAllMocks())

  async function clips() {
    const e = await newEditor({
      workspace: asHandle(createRoot('Projects')),
      settings: {
        values: { defaultWhisperModel: 'whisper-small', defaultWhisperQuantization: 'q8' },
      },
    })
    await e.createProject({ name: 'Clips', fps: 30 })
    await e.loadDocument({ ...e.toDocument(), assets: [urlAsset] })
    e.apply([
      { op: 'addClip', mediaId },
      { op: 'addClip', mediaId, from: 120 },
    ])
    const read = vi
      .spyOn(mediaLibraryService, 'getMediaFile')
      .mockResolvedValue(new Blob(['audio']))
    const collect = vi.spyOn(TranscribeStream.prototype, 'collect').mockResolvedValue([
      { text: 'Hello', start: 0, end: 1 },
      { text: 'World', start: 2, end: 3 },
    ])
    return { e, read, collect, id: e.timeline.items[1]!.id }
  }

  it('prepares once, then adds styled captions only to the requested clip in one undo step', async () => {
    const { e, id, collect } = await clips()
    const transcriptCaptions = {
      type: 'transcript',
      mediaId,
      enabled: false,
      cues: [],
      updatedAt: 1,
      style: { color: '#ffcc00' },
    }
    e.apply({ op: 'updateItem', id, updates: { transcriptCaptions } })
    await e.loadDocument(e.toDocument())
    const before = e.timeline.items

    expect(await e.prepareTranscript(mediaId)).toBe('ready')
    expect(await mediaTranscriptionService.getTranscript(mediaId)).toMatchObject({
      model: 'whisper-small',
      quantization: 'q8',
    })
    expect(await e.prepareTranscript(mediaId)).toBe('ready')
    expect(collect).toHaveBeenCalledTimes(1)
    expect(e.timeline.items).toEqual(before)
    expect(e.canUndo).toBe(false)

    await expect(e.addTranscriptCaptions(mediaId, [])).rejects.toMatchObject({
      code: 'OPERATION_FAILED',
    })
    const ids = [id]
    const added = e.addTranscriptCaptions(mediaId, ids)
    ids.length = 0
    expect(await added).toBe(1)
    const captions = e
      .toDocument()
      .project.timeline!.items.filter((item) => item.type === 'subtitle')
    expect(captions).toMatchObject([{ color: '#ffcc00', source: { clipId: id, mediaId } }])
    expect(useSelectionStore.getState().selectedItemIds).toEqual([captions[0]!.id])
    expect(await e.addTranscriptCaptions(mediaId, [id])).toBe(0)
    e.undo()
    expect(e.timeline.items).toEqual(before)
  })

  it('does not start a job after disposal during the cache lookup', async () => {
    const { e, read } = await clips()
    vi.spyOn(mediaTranscriptionService, 'getTranscript').mockResolvedValueOnce(undefined)
    const pending = e.prepareTranscript(mediaId)
    e.dispose()
    expect(await pending).toBe('cancelled')
    expect(read).not.toHaveBeenCalled()
  })

  it('cancels a running transcription when disposed', async () => {
    const { e, read, collect } = await clips()
    read.mockImplementationOnce(async () => {
      e.dispose()
      return new Blob(['audio'])
    })
    expect(await e.prepareTranscript(mediaId)).toBe('cancelled')
    expect(read.mock.calls[0]![1]?.aborted).toBe(true)
    expect(collect).not.toHaveBeenCalled()
  })

  it.each(['reload', 'dispose'])(
    'cannot caption a replacement with identical IDs after %s',
    async (action) => {
      const { e, id } = await clips()
      await e.prepareTranscript(mediaId)
      const document = e.toDocument()
      const pending = e.addTranscriptCaptions(mediaId, [id])
      const rejected = expect(pending).rejects.toMatchObject({
        code: action === 'dispose' ? 'EDITOR_DISPOSED' : 'NO_PROJECT',
      })
      if (action === 'dispose') e.dispose()
      const next = action === 'dispose' ? await newEditor() : e
      await next.loadDocument(document)
      await rejected
      expect(next.timeline.items).toHaveLength(2)
      expect(next.canUndo).toBe(false)
    },
  )
})

describe('host policy', () => {
  it('refuses an operation that removes a guarded item, stopping the batch there', async () => {
    const e = await newEditor({
      guards: { remove: (items) => !items.some((i) => 'text' in i && i.text === 'Keep') },
    })
    await e.createProject({ name: 'Guarded' })
    const [, keep, other] = e.apply([
      { op: 'addTrack', kind: 'video' },
      { op: 'addText', text: 'Keep' },
      { op: 'addText', text: 'Other' },
    ])
    const idOf = (result: typeof keep) => (result!.detail as { id: string }).id

    let refusal: unknown
    try {
      e.apply([
        { op: 'removeItems', ids: [idOf(keep)] },
        { op: 'removeItems', ids: [idOf(other)] },
      ])
    } catch (error) {
      refusal = error
    }

    expect(codeOf(refusal)).toBe('EDIT_REFUSED')
    expect((refusal as EditorError).details).toEqual([expect.objectContaining({ id: idOf(keep) })])
    expect(e.timeline.items).toHaveLength(2)
    e.apply({ op: 'removeItems', ids: [idOf(other)] })
    expect(e.timeline.items).toHaveLength(1)
  })

  it('holds its settings policy until disposed', async () => {
    useSettingsStore.getState().setSetting('showWaveforms', false)
    const e = await newEditor({
      settings: { values: { showWaveforms: true }, locked: ['showWaveforms'] },
    })

    useSettingsStore.getState().setSetting('showWaveforms', false)
    expect(useSettingsStore.getState().showWaveforms).toBe(true)

    e.dispose()
    expect(useSettingsStore.getState().showWaveforms).toBe(false)
  })
})

describe('extensions', () => {
  const effect = {
    id: 'acme.tint',
    name: 'Tint',
    category: 'color' as const,
    shader: '',
    entryPoint: 'main',
    uniformSize: 16,
    params: {},
    packUniforms: () => null,
  }

  it('runs custom operations as editing steps', async () => {
    const extension: Extension = {
      id: 'acme.ops',
      operations: {
        addTitleCard: (op) => ({ text: `Title: ${String(op.title)}` }),
      },
    }
    const e = await newEditor({ extensions: [extension] })
    await e.createProject({ name: 'Ops' })

    expect(e.operations).toContain('addTitleCard')
    expect(e.apply({ op: 'addTitleCard', title: 'Intro' })[0]?.detail).toEqual({
      text: 'Title: Intro',
    })
  })

  it('names custom effects a document needs, and refuses it where they are missing', async () => {
    const withEffect = await newEditor({ extensions: [{ id: 'acme.looks', effects: [effect] }] })
    await withEffect.createProject({ name: 'Look' })
    const [, text] = withEffect.apply([
      { op: 'addTrack', kind: 'video' },
      { op: 'addText', text: 'Tinted' },
    ])
    withEffect.apply({
      op: 'addEffect',
      itemId: (text!.detail as { id: string }).id,
      gpuEffectType: 'acme.tint',
    })
    const document = withEffect.toDocument()
    withEffect.dispose()

    expect(document.requires).toEqual([{ kind: 'effect', id: 'acme.tint' }])
    const without = await newEditor()
    await expect(without.loadDocument(document)).rejects.toSatisfy(
      (error) => codeOf(error) === 'EXTENSION_MISSING',
    )
  })

  it('installs all of an extension or none of it', async () => {
    const e = await newEditor({ extensions: [{ id: 'acme.first', effects: [effect] }] })

    expect(() =>
      e.extensions.install({
        id: 'acme.second',
        operations: { noop: () => null },
        effects: [effect],
      }),
    ).toThrow(EditorError)
    expect(e.operations).not.toContain('noop')
    expect(e.extensions.list().map((x) => x.id)).toEqual(['acme.first'])
  })
})

describe('diagnostics', () => {
  it('returns a redacted diagnostics report and emits health events on status change', async () => {
    const e = await newEditor()
    await e.createProject({ name: 'HealthDemo' })
    const doc = e.toDocument()
    await e.loadDocument({
      ...doc,
      assets: [
        {
          ...urlAsset,
          fileName: 'secret-clip.mp4',
          source: { type: 'url', url: 'https://secret.example.com/private/video.mp4?token=xyz' },
        },
      ],
    })

    const report = e.diagnostics()
    expect(report.schemaVersion).toBe(1)
    expect(report.sdkVersion).toBe(e.version)
    expect(report.health.overall).toBe('ok')
    expect(JSON.stringify(report)).not.toContain('secret.example.com')
    expect(JSON.stringify(report)).not.toContain('token=xyz')
    expect(JSON.stringify(report)).not.toContain('secret-clip.mp4')

    const events: string[] = []
    const unsub = e.on('health', (snapshot) => {
      events.push(snapshot.overall)
    })

    setGpuSafeMode(true)
    expect(events).toEqual(['degraded'])
    expect(e.diagnostics().health.issues.map((i) => i.code)).toContain('gpu-safe-mode')

    unsub()
  })
})
