import { describe, expect, it } from 'vite-plus/test'
import type { Project, ProjectTimeline } from '@/types/project'
import type { MediaMetadata } from '@/types/storage'
import { editProject } from './edit'
import type { EditOp } from './edit-op-support'

/**
 * Integration tests through the REAL timeline stores/actions (the module
 * hydrates stores from the project and serializes them back) — this is the
 * interpreter every headless montage build runs on.
 */

function baseProject(timeline?: Partial<ProjectTimeline>): Project {
  return {
    id: 'p1',
    name: 'edit-test',
    description: '',
    createdAt: 0,
    updatedAt: 0,
    duration: 300,
    schemaVersion: 14,
    metadata: { width: 1920, height: 1080, fps: 25 },
    timeline: {
      tracks: [
        {
          id: 't_v',
          name: 'V1',
          kind: 'video',
          height: 80,
          locked: false,
          visible: true,
          muted: false,
          solo: false,
          order: 0,
        },
      ],
      items: [],
      transitions: [],
      keyframes: [],
      currentFrame: 0,
      zoomLevel: 1,
      scrollPosition: 0,
      ...timeline,
    } as ProjectTimeline,
  } as Project
}

const videoMedia: MediaMetadata = {
  id: 'm-vid',
  fileName: 'clip.mp4',
  fileSize: 1,
  mimeType: 'video/mp4',
  duration: 4,
  width: 1920,
  height: 1080,
  fps: 30,
  codec: 'h264',
  audioCodec: 'aac',
  bitrate: 1,
} as MediaMetadata

describe('editProject', () => {
  it('addText places a text item with defaults on the existing video track', async () => {
    const result = await editProject({
      project: baseProject(),
      ops: [{ op: 'addText', text: 'Привет', from: 10 } as EditOp],
    })
    expect(result.applied).toBe(1)
    const items = result.project.timeline!.items
    expect(items).toHaveLength(1)
    expect(items[0]).toMatchObject({
      type: 'text',
      text: 'Привет',
      trackId: 't_v',
      from: 10,
      durationInFrames: 90,
    })
  })

  it('a project with zero tracks gets a default track during hydration (addText still lands)', async () => {
    const result = await editProject({
      project: baseProject({ tracks: [] }),
      ops: [{ op: 'addText', text: 'x' } as EditOp],
    })
    expect(result.project.timeline!.items).toHaveLength(1)
    const trackId = result.project.timeline!.items[0]!.trackId
    expect(result.project.timeline!.tracks.some((t) => t.id === trackId)).toBe(true)
  })

  it('addTrack follows the order convention: video on top, audio at the bottom', async () => {
    const result = await editProject({
      project: baseProject(),
      ops: [
        { op: 'addTrack', kind: 'video' } as EditOp,
        { op: 'addTrack', kind: 'audio' } as EditOp,
      ],
    })
    const tracks = result.project.timeline!.tracks
    const orders = Object.fromEntries(tracks.map((t) => [t.kind ?? 'video', t.order]))
    const video = tracks.filter((t) => (t.kind ?? 'video') === 'video').map((t) => t.order)
    // New video track goes above the existing one (order 0 → min-1 = -1).
    expect(Math.min(...video)).toBe(-1)
    expect(orders['audio']).toBe(1)
  })

  it('resolves $ref chains between operations (track from a prior op)', async () => {
    const result = await editProject({
      project: baseProject(),
      ops: [
        { op: 'addTrack', kind: 'video', callerId: 'newTrack' } as EditOp,
        {
          op: 'addText',
          text: 'on new track',
          trackId: { $ref: 'newTrack#/detail/trackId' },
        } as EditOp,
      ],
    })
    const trackId = (result.results[0]!.detail as { trackId: string }).trackId
    const item = result.project.timeline!.items[0]!
    expect(item.trackId).toBe(trackId)
    expect(item.trackId).not.toBe('t_v')
  })

  it('addText keeps its frame and layers over what plays then, as the editor does', async () => {
    const footage = {
      id: 'footage',
      type: 'video',
      trackId: 't_v',
      from: 0,
      durationInFrames: 100,
      mediaId: 'm-vid',
      sourceStart: 0,
      sourceEnd: 120,
      sourceDuration: 120,
      sourceFps: 30,
      speed: 1,
      label: 'footage',
    }
    const result = await editProject({
      project: baseProject({ items: [footage] as never }),
      media: [{ mediaId: 'm-vid', metadata: videoMedia }],
      ops: [
        { op: 'addText', text: 'Title', from: 15, durationInFrames: 60 },
        { op: 'addText', text: 'Next caption', from: 75, durationInFrames: 60 },
        { op: 'addText', text: 'Over the title', from: 30, durationInFrames: 10 },
      ] as EditOp[],
    })
    const tracks = result.project.timeline!.tracks
    const order = (trackId: string) => tracks.find((t) => t.id === trackId)!.order
    const [title, next, over] = result.results.map(
      (r) => r.detail as { id: string; trackId: string; from: number },
    )
    expect([title!.from, next!.from, over!.from]).toEqual([15, 75, 30])
    expect(order(title!.trackId)).toBeLessThan(order('t_v'))
    expect(next!.trackId).toBe(title!.trackId)
    expect(order(over!.trackId)).toBeLessThan(order(title!.trackId))
    for (const placed of [title, next, over]) {
      expect(result.project.timeline!.items.find((i) => i.id === placed!.id)).toMatchObject({
        trackId: placed!.trackId,
        from: placed!.from,
      })
    }
  })

  it('addText on a named track refuses a span that is taken rather than move', async () => {
    const ops = (from: number) =>
      [
        { op: 'addText', text: 'a', from: 0, durationInFrames: 50, trackId: 't_v' },
        { op: 'addText', text: 'b', from, trackId: 't_v' },
      ] as EditOp[]
    await expect(editProject({ project: baseProject(), ops: ops(49) })).rejects.toThrow(
      /track "t_v" already has an item between frames 49 and 139/,
    )
    const result = await editProject({ project: baseProject(), ops: ops(50) })
    expect(result.project.timeline!.items.map((i) => [i.trackId, i.from])).toEqual([
      ['t_v', 0],
      ['t_v', 50],
    ])
  })

  it('split produces left/right ids and both halves land in the project', async () => {
    const result = await editProject({
      project: baseProject(),
      ops: [
        { op: 'addText', text: 'x', from: 0, durationInFrames: 100, callerId: 'a' } as EditOp,
        { op: 'split', id: { $ref: 'a#/detail/id' }, frame: 40 } as EditOp,
      ],
    })
    const detail = result.results[1]!.detail as { leftId: string; rightId: string }
    expect(detail.leftId).toBeTruthy()
    expect(detail.rightId).toBeTruthy()
    const items = result.project.timeline!.items
    expect(items.map((i) => i.durationInFrames).sort((a, b) => a - b)).toEqual([40, 60])
    expect(items.find((i) => i.id === detail.rightId)!.from).toBe(40)
  })

  it('removeItems accepts $ref inside the ids array', async () => {
    const result = await editProject({
      project: baseProject(),
      ops: [
        { op: 'addText', text: 'x', callerId: 'a' } as EditOp,
        { op: 'removeItems', ids: [{ $ref: 'a#/detail/id' }] } as EditOp,
      ],
    })
    expect(result.project.timeline!.items).toHaveLength(0)
  })

  it('rejects duplicate callerIds', async () => {
    await expect(
      editProject({
        project: baseProject(),
        ops: [
          { op: 'addText', text: 'x', callerId: 'dup' } as EditOp,
          { op: 'addText', text: 'y', callerId: 'dup' } as EditOp,
        ],
      }),
    ).rejects.toThrow(/Duplicate edit callerId/)
  })

  it('rejects operation names inherited from Object.prototype', async () => {
    await expect(
      editProject({
        project: baseProject(),
        ops: [{ op: 'toString' } as unknown as EditOp],
      }),
    ).rejects.toThrow(/Unknown edit op: toString/)
  })

  it('rejects a $ref to an unknown prior operation', async () => {
    await expect(
      editProject({
        project: baseProject(),
        ops: [{ op: 'addText', text: 'x', trackId: { $ref: 'nope#/detail/trackId' } } as EditOp],
      }),
    ).rejects.toThrow(/not a prior successful operation/)
  })

  it('rejects $ref in non-id fields (no data smuggling through refs)', async () => {
    await expect(
      editProject({
        project: baseProject(),
        ops: [
          { op: 'addText', text: 'x', callerId: 'a' } as EditOp,
          { op: 'addText', text: { $ref: 'a#/detail/id' } } as EditOp,
        ],
      }),
    ).rejects.toThrow(/\$ref is not allowed/)
  })

  it('addClip (video with audio) creates a linked audio companion with source-native frames', async () => {
    const result = await editProject({
      project: baseProject(),
      ops: [{ op: 'addClip', mediaId: 'm-vid', from: 5 } as EditOp],
      media: [{ mediaId: 'm-vid', metadata: videoMedia }],
    })
    const items = result.project.timeline!.items
    expect(items).toHaveLength(2)
    const video = items.find((i) => i.type === 'video')!
    const audio = items.find((i) => i.type === 'audio')!
    // Linked pair shares the group and the source cut.
    expect((video as { linkedGroupId?: string }).linkedGroupId).toBeTruthy()
    expect((audio as { linkedGroupId?: string }).linkedGroupId).toBe(
      (video as { linkedGroupId?: string }).linkedGroupId,
    )
    // 4s at source fps 30 → sourceEnd 120 (source-native frames, not project fps).
    expect(video).toMatchObject({ sourceStart: 0, sourceEnd: 120, sourceFps: 30 })
    // 4s at project fps 25 → 100 timeline frames.
    expect(video.durationInFrames).toBe(100)
    // The audio companion got its own bottom track.
    const audioTrack = result.project.timeline!.tracks.find((t) => t.id === audio.trackId)!
    expect(audioTrack.kind).toBe('audio')
  })

  it('addClip plays a range of its media and leaves the rest to trim out to', async () => {
    const edit = (op: object) =>
      editProject({
        project: baseProject(),
        ops: [{ op: 'addClip', mediaId: 'm-vid', ...op } as EditOp],
        media: [{ mediaId: 'm-vid', metadata: videoMedia }],
      })
    const result = await edit({ sourceStartSeconds: 1, sourceEndSeconds: 3 })
    // Seconds 1 to 3: 50 timeline frames at 25 fps, 30 to 90 of the source at 30 fps.
    const range = {
      from: 0,
      durationInFrames: 50,
      sourceStart: 30,
      sourceEnd: 90,
      sourceDuration: 120,
    }
    expect(result.project.timeline!.items).toMatchObject([range, range])

    await expect(edit({ sourceStartSeconds: 3, sourceEndSeconds: 1 })).rejects.toThrow(
      /sourceEndSeconds/,
    )
    await expect(edit({ sourceEndSeconds: 5 })).rejects.toThrow(/sourceEndSeconds/)
    await expect(edit({ sourceStartSeconds: 4 })).rejects.toThrow(/sourceStartSeconds/)
    await expect(edit({ sourceEndSeconds: 1, durationInFrames: 26 })).rejects.toThrow(
      /durationInFrames/,
    )
  })

  it('addClip keeps each clip and its audio together when two play at once', async () => {
    const result = await editProject({
      project: baseProject(),
      ops: [
        { op: 'addClip', mediaId: 'm-vid', from: 10 },
        { op: 'addTrack', callerId: 'above', kind: 'video' },
        { op: 'addClip', mediaId: 'm-vid', from: 10, trackId: { $ref: 'above#/detail/trackId' } },
        { op: 'addClip', mediaId: 'm-vid', from: 30, trackId: { $ref: 'above#/detail/trackId' } },
        { op: 'addClip', mediaId: 'm-vid', from: 300, audio: false },
      ] as EditOp[],
      media: [{ mediaId: 'm-vid', metadata: videoMedia }],
    })
    const placed = result.project.timeline!.items.map((i) => [i.type, i.from])
    // Each clip reports where it landed, moved or not.
    const reported = result.results.flatMap(
      (r) => (r.detail as { created?: { type: string; from: number }[] }).created ?? [],
    )
    expect(reported.map((c) => [c.type, c.from])).toEqual(placed)
    expect(placed).toEqual([
      ['video', 10],
      ['audio', 10],
      ['video', 10],
      ['audio', 10],
      // Its place was taken, so it went after, its audio with it.
      ['video', 110],
      ['audio', 110],
      ['video', 300],
    ])
  })

  it('addClip insert splits what it lands in and moves every rippling track along', async () => {
    const track = (id: string, kind: 'video' | 'audio', order: number, extra = {}) => ({
      ...baseProject().timeline!.tracks[0]!,
      id,
      kind,
      order,
      ...extra,
    })
    const media = { mediaId: 'm-vid', sourceStart: 0, sourceEnd: 120, sourceFps: 30 }
    const clip = (id: string, type: string, trackId: string, from: number, group: string) => ({
      ...media,
      id,
      type,
      trackId,
      from,
      durationInFrames: 100,
      label: id,
      linkedGroupId: group,
    })
    const text = (id: string, trackId: string, from: number, durationInFrames: number) => ({
      id,
      type: 'text',
      trackId,
      from,
      durationInFrames,
      label: id,
      text: id,
      color: '#fff',
    })
    const result = await editProject({
      project: baseProject({
        tracks: [
          track('titles', 'video', -1),
          track('t_v', 'video', 0),
          track('t_a', 'audio', 1),
          track('kept', 'video', 2, { locked: true }),
        ],
        items: [
          clip('v1', 'video', 't_v', 0, 'one'),
          clip('a1', 'audio', 't_a', 0, 'one'),
          clip('v2', 'video', 't_v', 100, 'two'),
          clip('a2', 'audio', 't_a', 100, 'two'),
          text('bed', 'titles', 0, 90),
          text('title', 'titles', 100, 30),
          text('locked', 'kept', 100, 30),
        ],
      } as Partial<ProjectTimeline>),
      ops: [
        { op: 'addClip', mediaId: 'm-vid', trackId: 't_v', from: 60, insert: true } as EditOp,
      ],
      media: [{ mediaId: 'm-vid', metadata: videoMedia }],
    })
    const on = (trackId: string) =>
      result.project
        .timeline!.items.filter((i) => i.trackId === trackId)
        .sort((a, b) => a.from - b.from)
        .map((i) => [i.from, i.durationInFrames])
    const cut = [
      [0, 60],
      [60, 100],
      [160, 40],
      [200, 100],
    ]
    expect(on('t_v')).toEqual(cut)
    expect(on('t_a')).toEqual(cut)
    expect(on('titles')).toEqual([
      [0, 90],
      [200, 30],
    ])
    expect(on('kept')).toEqual([[100, 30]])
  })

  it('addClip image defaults to a 150-frame still', async () => {
    const result = await editProject({
      project: baseProject(),
      ops: [{ op: 'addClip', mediaId: 'm-img' } as EditOp],
      media: [
        {
          mediaId: 'm-img',
          metadata: {
            ...videoMedia,
            id: 'm-img',
            mimeType: 'image/png',
            audioCodec: undefined,
          } as MediaMetadata,
        },
      ],
    })
    expect(result.project.timeline!.items[0]).toMatchObject({
      type: 'image',
      durationInFrames: 150,
      mediaId: 'm-img',
    })
  })

  const adjacentVideoTimeline = () => ({
    items: [
      {
        id: 'A',
        type: 'video',
        trackId: 't_v',
        from: 0,
        durationInFrames: 50,
        mediaId: 'm-vid',
        sourceStart: 15,
        sourceEnd: 75,
        sourceDuration: 120,
        speed: 1,
        label: 'A',
      },
      {
        id: 'B',
        type: 'video',
        trackId: 't_v',
        from: 50,
        durationInFrames: 50,
        mediaId: 'm-vid',
        sourceStart: 55,
        sourceEnd: 115,
        sourceDuration: 120,
        speed: 1,
        label: 'B',
      },
    ] as never,
  })

  it('addTransition carries GPU presentation, alignment and shader properties', async () => {
    const result = await editProject({
      project: baseProject(adjacentVideoTimeline()),
      media: [{ mediaId: 'm-vid', metadata: videoMedia }],
      ops: [
        {
          op: 'addTransition',
          leftClipId: 'A',
          rightClipId: 'B',
          durationInFrames: 10,
          presentation: 'glitch',
          alignment: 0.4,
          timing: 'ease-in-out',
          properties: { intensity: 2 },
          callerId: 'tr',
        } as EditOp,
      ],
    })
    const transitions = result.project.timeline!.transitions!
    expect(transitions).toHaveLength(1)
    expect(transitions[0]).toMatchObject({
      type: 'crossfade',
      leftClipId: 'A',
      rightClipId: 'B',
      durationInFrames: 10,
      presentation: 'glitch',
      alignment: 0.4,
      timing: 'ease-in-out',
      properties: { intensity: 2 },
    })
    expect((result.results[0]!.detail as { id?: string }).id).toBe(transitions[0]!.id)
  })

  it('updateTransition and removeTransition round-trip through $ref', async () => {
    const base = {
      project: baseProject(adjacentVideoTimeline()),
      media: [{ mediaId: 'm-vid', metadata: videoMedia }],
    }
    const updated = await editProject({
      ...base,
      ops: [
        { op: 'addTransition', leftClipId: 'A', rightClipId: 'B', callerId: 'tr' } as EditOp,
        {
          op: 'updateTransition',
          id: { $ref: 'tr#/detail/id' },
          presentation: 'wipe',
          direction: 'from-left',
        } as EditOp,
      ],
    })
    expect(updated.project.timeline!.transitions![0]).toMatchObject({
      presentation: 'wipe',
      direction: 'from-left',
    })

    const removed = await editProject({
      ...base,
      ops: [
        { op: 'addTransition', leftClipId: 'A', rightClipId: 'B', callerId: 'tr' } as EditOp,
        { op: 'removeTransition', id: { $ref: 'tr#/detail/id' } } as EditOp,
      ],
    })
    expect(removed.project.timeline!.transitions ?? []).toHaveLength(0)
  })

  it('updateTransition fails loudly when the store rejects the new duration', async () => {
    // Regression: the store action validates against the handles available on
    // both clips and, on rejection, only logs — it returns void. The op used to
    // report ok while the transition kept its old duration.
    await expect(
      editProject({
        project: baseProject(adjacentVideoTimeline()),
        media: [{ mediaId: 'm-vid', metadata: videoMedia }],
        ops: [
          { op: 'addTransition', leftClipId: 'A', rightClipId: 'B', callerId: 'tr' } as EditOp,
          {
            op: 'updateTransition',
            id: { $ref: 'tr#/detail/id' },
            // Far longer than either clip, so no handle arrangement can fit it.
            durationInFrames: 100_000,
          } as EditOp,
        ],
      }),
    ).rejects.toThrow(/was rejected: durationInFrames=100000/)
  })

  it('removeTransition on an unknown id fails loudly', async () => {
    await expect(
      editProject({
        project: baseProject(adjacentVideoTimeline()),
        ops: [{ op: 'removeTransition', id: 'ghost' } as EditOp],
      }),
    ).rejects.toThrow('transition "ghost" does not exist')
  })

  it('setTransformParent binds via the real action and round-trips the binding', async () => {
    const result = await editProject({
      project: baseProject(adjacentVideoTimeline()),
      media: [{ mediaId: 'm-vid', metadata: videoMedia }],
      ops: [{ op: 'setTransformParent', id: 'B', parentItemId: 'A' } as EditOp],
    })
    const child = result.project.timeline!.items.find((item) => item.id === 'B') as Record<
      string,
      unknown
    >
    const binding = child.transformParent as {
      parentItemId?: string
      parentReference?: { width: number }
      childLocalReference: { width: number }
      childWorldReference: { width: number }
    }
    expect(binding?.parentItemId).toBe('A')
    // The action computes bind references from resolved transforms — all present and sane.
    expect(binding.childLocalReference.width).toBeGreaterThan(0)
    expect(binding.childWorldReference.width).toBeGreaterThan(0)
    expect(binding.parentReference?.width).toBeGreaterThan(0)

    const detached = await editProject({
      project: result.project,
      media: [{ mediaId: 'm-vid', metadata: videoMedia }],
      ops: [{ op: 'setTransformParent', id: 'B', parentItemId: null } as EditOp],
    })
    const freed = detached.project.timeline!.items.find((item) => item.id === 'B') as {
      transformParent?: { parentItemId?: string }
    }
    // Detach keeps the bind-space record but drops the parent link.
    expect(freed.transformParent?.parentItemId).toBeUndefined()
  })

  it('setTransformParent fails loudly on a missing parent', async () => {
    await expect(
      editProject({
        project: baseProject(adjacentVideoTimeline()),
        ops: [{ op: 'setTransformParent', id: 'A', parentItemId: 'ghost' } as EditOp],
      }),
    ).rejects.toThrow('parentItemId: item "ghost" does not exist')
  })

  it('addKeyframe carries a custom spring easingConfig', async () => {
    const result = await editProject({
      project: baseProject(adjacentVideoTimeline()),
      ops: [
        {
          op: 'addKeyframe',
          itemId: 'A',
          property: 'rotation',
          frame: 0,
          value: 0,
          easing: 'spring',
          easingConfig: { type: 'spring', spring: { tension: 300, friction: 10, mass: 1 } },
        } as EditOp,
      ],
    })
    const group = result.project.timeline!.keyframes!.find(
      (candidate) => candidate.itemId === 'A',
    ) as unknown as {
      properties: Array<{ property: string; keyframes: Array<Record<string, unknown>> }>
    }
    const rotation = group.properties.find((candidate) => candidate.property === 'rotation')!
    expect(rotation.keyframes[0]).toMatchObject({
      easing: 'spring',
      easingConfig: { type: 'spring', spring: { tension: 300, friction: 10, mass: 1 } },
    })
  })

  it('setInOutPoints sets the range, clamped to the timeline end, and clears it', async () => {
    // No items: the timeline ends at the 10 s floor, 250 frames at 25 fps.
    const set = await editProject({
      project: baseProject(),
      ops: [
        { op: 'setInOutPoints', inPoint: 25, outPoint: 100 } as EditOp,
        { op: 'setInOutPoints', inPoint: 50, outPoint: 1000 } as EditOp,
      ],
    })
    expect(set.results.map((result) => result.detail)).toEqual([
      { inPoint: 25, outPoint: 100 },
      { inPoint: 50, outPoint: 250 },
    ])
    expect(set.project.timeline).toMatchObject({ inPoint: 50, outPoint: 250 })

    const cleared = await editProject({
      project: set.project,
      ops: [{ op: 'setInOutPoints', inPoint: null, outPoint: null } as EditOp],
    })
    expect(cleared.results[0]!.detail).toEqual({ inPoint: null, outPoint: null })
    expect(cleared.project.timeline!.inPoint).toBeUndefined()
    expect(cleared.project.timeline!.outPoint).toBeUndefined()
  })

  it('setInOutPoints refuses half a range, non-finite frames and an empty range', async () => {
    for (const points of [
      { inPoint: null, outPoint: 100 },
      { inPoint: 25 },
      { inPoint: Number.NaN, outPoint: 100 },
      { inPoint: 25, outPoint: Number.POSITIVE_INFINITY },
      { inPoint: 100, outPoint: 100 },
      { inPoint: 100, outPoint: 25 },
    ]) {
      await expect(
        editProject({
          project: baseProject({ inPoint: 10, outPoint: 50 }),
          ops: [{ op: 'setInOutPoints', ...points } as EditOp],
        }),
        JSON.stringify(points),
      ).rejects.toThrow(/setInOutPoints/)
    }
  })
})
