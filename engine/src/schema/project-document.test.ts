// @vitest-environment node

import { describe, expect, it } from 'vite-plus/test'
import type { Project } from '@/types/project'
import type { TrackSidechain } from '@/types/timeline'
import { CURRENT_SCHEMA_VERSION } from '@/shared/projects/migrations'
import type { AssetRecord } from './asset'
import { SchemaError } from './errors'
import {
  PROJECT_DOCUMENT_FORMAT,
  readProjectDocument,
  writeProjectDocument,
} from './project-document'

function makeProject(overrides: Partial<Project> = {}): Project {
  return {
    id: 'project-1',
    name: 'Demo',
    description: '',
    createdAt: 1,
    updatedAt: 2,
    duration: 3,
    schemaVersion: CURRENT_SCHEMA_VERSION,
    metadata: { width: 1920, height: 1080, fps: 30 },
    timeline: {
      tracks: [
        {
          id: 'v1',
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
      items: [
        {
          id: 'clip-1',
          type: 'video',
          trackId: 'v1',
          from: 0,
          durationInFrames: 90,
          label: 'clip.mp4',
          mediaId: 'media-1',
        },
      ],
    },
    ...overrides,
  } as Project
}

const sidechain: TrackSidechain = {
  enabled: true,
  sourceTrackIds: ['v1', 'guest'],
  thresholdDb: -24,
  reductionDb: 12,
  attackSec: 0.05,
  releaseSec: 0.4,
}

function makeDuckedProject(): Project {
  const project = makeProject()
  const tracks = project.timeline!.tracks
  tracks.push(
    { ...tracks[0]!, id: 'a1', kind: 'audio', name: 'Music', order: 1, sidechain },
    { ...tracks[0]!, id: 'guest', kind: 'audio', name: 'Guest', order: 2 },
  )
  return project
}

const asset: AssetRecord = {
  id: 'media-1',
  fileName: 'clip.mp4',
  mimeType: 'video/mp4',
  fileSize: 1024,
  duration: 3,
  width: 1920,
  height: 1080,
  fps: 30,
  codec: 'avc1.640028',
  bitrate: 1000,
  source: { type: 'url', url: 'https://cdn.example.com/clip.mp4', expiresAt: 1_900_000_000_000 },
}

function codeOf(run: () => unknown): string | undefined {
  try {
    run()
  } catch (error) {
    if (error instanceof SchemaError) return error.code
    throw error
  }
  return undefined
}

describe('project documents', () => {
  it('round-trips a project and its assets without loss', () => {
    const written = writeProjectDocument(makeProject(), [asset])
    const { document, warnings } = readProjectDocument(JSON.parse(JSON.stringify(written)))

    expect(document.project.timeline?.items[0]).toMatchObject({ id: 'clip-1', mediaId: 'media-1' })
    expect(document.assets).toEqual([asset])
    expect(warnings).toEqual([])
  })

  it('refuses a project with no schemaVersion rather than reading it as current', () => {
    const written = writeProjectDocument(makeProject(), [asset])
    const { schemaVersion: _schemaVersion, ...unversioned } = written.project

    expect(codeOf(() => readProjectDocument({ ...written, project: unversioned }))).toBe(
      'SCHEMA_MIGRATION_FAILED',
    )
  })

  it('round-trips active and bypassed sidechains in separate timelines', () => {
    const project = makeDuckedProject()
    const [source, receiver] = project.timeline!.tracks
    const bypassed = { ...sidechain, enabled: false, sourceTrackIds: ['voice'] }
    project.timeline!.compositions = [
      {
        id: 'comp',
        name: 'Nested',
        tracks: [
          { ...source!, id: 'voice' },
          { ...receiver!, sidechain: bypassed },
        ],
        items: [],
        ...project.metadata,
        durationInFrames: 90,
      },
    ]

    const written = writeProjectDocument(project, [asset])
    const { document } = readProjectDocument(JSON.parse(JSON.stringify(written)))
    const timeline = document.project.timeline!
    expect(timeline.tracks[1]?.sidechain).toEqual(sidechain)
    expect(timeline.compositions?.[0]?.tracks[1]?.sidechain).toEqual(bypassed)
  })

  it('round-trips the tracks a compound clip was made from, each naming a track', () => {
    const project = makeProject()
    const [track] = project.timeline!.tracks
    project.timeline!.compositions = [
      {
        id: 'comp',
        name: 'Compound',
        tracks: [{ ...track!, id: 'inner' }],
        trackSources: { inner: track!.id },
        items: [],
        ...project.metadata,
        durationInFrames: 90,
      },
    ]

    const written = writeProjectDocument(project, [asset])
    const { document } = readProjectDocument(JSON.parse(JSON.stringify(written)))
    expect(document.project.timeline?.compositions?.[0]?.trackSources).toEqual({ inner: track!.id })

    written.project.timeline!.compositions![0]!.trackSources = { inner: '' }
    expect(codeOf(() => readProjectDocument(written))).toBe('SCHEMA_INVALID')
  })

  it.each([
    { enabled: undefined },
    { sourceTrackIds: [] },
    { sourceTrackIds: ['v1', ''] },
    { sourceTrackIds: ['v1', 'v1'] },
    { sourceTrackIds: 'v1' },
    { thresholdDb: -81 },
    { thresholdDb: 1 },
    { reductionDb: -1 },
    { reductionDb: 61 },
    { attackSec: -0.1 },
    { attackSec: 5.1 },
    { releaseSec: -0.1 },
    { releaseSec: 5.1 },
    { ratio: 2 },
  ])('refuses invalid sidechain fields: %o', (patch) => {
    const written = writeProjectDocument(makeDuckedProject(), [asset])
    Object.assign(written.project.timeline!.tracks[1]!.sidechain!, patch)
    expect(codeOf(() => readProjectDocument(written))).toBe('SCHEMA_INVALID')
  })

  it('refuses newer envelopes and newer projects rather than reading what it can', () => {
    const written = writeProjectDocument(makeProject(), [asset])

    expect(codeOf(() => readProjectDocument({ ...written, schemaVersion: 2 }))).toBe(
      'SCHEMA_TOO_NEW',
    )
    expect(
      codeOf(() =>
        readProjectDocument({
          ...written,
          project: { ...written.project, schemaVersion: CURRENT_SCHEMA_VERSION + 1 },
        }),
      ),
    ).toBe('SCHEMA_TOO_NEW')
  })

  it('refuses other formats and fields it does not know', () => {
    const written = writeProjectDocument(makeProject(), [asset])

    expect(codeOf(() => readProjectDocument(makeProject()))).toBe('SCHEMA_UNKNOWN_FORMAT')
    expect(codeOf(() => readProjectDocument({ ...written, clips: [] }))).toBe('SCHEMA_INVALID')
  })

  it('names the path of invalid content', () => {
    const written = writeProjectDocument(makeProject(), [asset])

    try {
      readProjectDocument({
        ...written,
        assets: [{ ...asset, source: { type: 'url', url: 'not a url' } }],
      })
      expect.unreachable()
    } catch (error) {
      expect(error).toBeInstanceOf(SchemaError)
      expect((error as SchemaError).issues[0]?.path).toBe('assets.0.source.url')
    }
  })

  it('warns about items whose media has no asset record', () => {
    const { warnings } = readProjectDocument(writeProjectDocument(makeProject(), []))

    expect(warnings).toEqual([
      expect.objectContaining({ code: 'ASSET_MISSING', mediaId: 'media-1', itemIds: ['clip-1'] }),
    ])
  })

  it('writes the format and both versions', () => {
    const written = writeProjectDocument(makeProject({ schemaVersion: undefined }), [asset])

    expect(written.format).toBe(PROJECT_DOCUMENT_FORMAT)
    expect(written.schemaVersion).toBe(1)
    expect(written.project.schemaVersion).toBe(CURRENT_SCHEMA_VERSION)
    expect(codeOf(() => writeProjectDocument(makeProject({ schemaVersion: 7 }), [asset]))).toBe(
      'SCHEMA_INVALID',
    )
  })
})
