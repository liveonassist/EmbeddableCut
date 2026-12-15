// @vitest-environment node

import { describe, expect, it, vi } from 'vite-plus/test'
import { CURRENT_SCHEMA_VERSION } from '@/shared/projects/migrations'
import { importProjectFromJsonString, validateSnapshotData } from './json-import-service'
import { generateFixture } from './test-fixtures'

vi.mock('@/infrastructure/storage', () => ({ createProject: vi.fn() }))

const settings = {
  enabled: true,
  thresholdDb: -24,
  reductionDb: 12,
  attackSec: 0.1,
  releaseSec: 0.5,
}

it('remaps every sidechain source in order when snapshot import generates track IDs', async () => {
  const { snapshot } = generateFixture('single-audio')
  snapshot.project.schemaVersion = CURRENT_SCHEMA_VERSION
  const tracks = snapshot.project.timeline!.tracks
  const receiver = tracks[0]!
  tracks.push(
    { ...receiver, id: 'voice', name: 'Voice', order: 1 },
    { ...receiver, id: 'guest', name: 'Guest', order: 2 },
  )
  receiver.sidechain = { ...settings, sourceTrackIds: ['guest', 'voice'] }

  const { project } = await importProjectFromJsonString(JSON.stringify(snapshot))

  const [music, voice, guest] = project.timeline!.tracks
  expect(voice!.id).not.toBe('voice')
  expect(guest!.id).not.toBe('guest')
  expect(music!.sidechain).toEqual({ ...settings, sourceTrackIds: [guest!.id, voice!.id] })
})

it('points compound clips at their source tracks when snapshot import generates track IDs', async () => {
  const { snapshot } = generateFixture('single-audio')
  snapshot.project.schemaVersion = CURRENT_SCHEMA_VERSION
  const timeline = snapshot.project.timeline!
  const source = timeline.tracks[0]!
  timeline.compositions = [
    {
      id: 'compound',
      name: 'Compound',
      items: [],
      tracks: [{ ...source, id: 'inner' }],
      trackSources: { inner: source.id },
      fps: 30,
      width: 1920,
      height: 1080,
      durationInFrames: 30,
    },
  ]

  const { project } = await importProjectFromJsonString(JSON.stringify(snapshot))

  const sourceId = project.timeline!.tracks[0]!.id
  expect(sourceId).not.toBe(source.id)
  expect(project.timeline!.compositions?.[0]?.trackSources).toEqual({ inner: sourceId })
})

describe('validateSnapshotData', () => {
  it('accepts snapshots that use any shipped text preset id', async () => {
    const result = await validateSnapshotData({
      version: '1.0',
      exportedAt: '2026-03-30T11:29:25.781Z',
      editorVersion: '1.0.0',
      project: {
        id: 'preset-project',
        name: 'Preset Project',
        description: '',
        createdAt: 0,
        updatedAt: 0,
        duration: 0,
        schemaVersion: 1,
        metadata: {
          width: 1920,
          height: 1080,
          fps: 30,
          backgroundColor: '#000000',
        },
        timeline: {
          tracks: [
            {
              id: 'track-video',
              name: 'V1',
              kind: 'video',
              height: 100,
              locked: false,
              visible: true,
              muted: false,
              solo: false,
              volume: 0,
              order: 0,
            },
          ],
          items: [
            {
              id: 'item-text',
              type: 'text',
              trackId: 'track-video',
              from: 0,
              durationInFrames: 30,
              label: 'Poster',
              text: 'Tonight',
              color: '#ffffff',
              textStylePresetId: 'poster',
            },
          ],
          zoomLevel: 1,
          scrollPosition: 0,
        },
      },
      mediaReferences: [],
    })

    expect(result.valid).toBe(true)
    expect(result.errors).toEqual([])
  })

  it('accepts Animation Core v2 vector lanes and scalar links', async () => {
    const result = await validateSnapshotData({
      version: '1.0',
      exportedAt: '2026-07-17T00:00:00.000Z',
      editorVersion: '1.0.0',
      project: {
        id: 'motion-project',
        name: 'Motion Project',
        description: '',
        createdAt: 0,
        updatedAt: 0,
        duration: 1,
        schemaVersion: 1,
        metadata: { width: 1920, height: 1080, fps: 30 },
        timeline: {
          tracks: [
            {
              id: 'track-1',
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
              id: 'shape-1',
              type: 'shape',
              trackId: 'track-1',
              from: 0,
              durationInFrames: 30,
              label: 'Shape',
              shapeType: 'rectangle',
            },
          ],
          keyframes: [
            {
              itemId: 'shape-1',
              animationVersion: 2,
              properties: [],
              expressions: [
                {
                  type: 'link',
                  targetProperty: 'rotation',
                  sourceItemId: 'shape-1',
                  sourceProperty: 'x',
                  enabled: false,
                  timeOffsetFrames: 0,
                },
              ],
              vectorProperties: [
                {
                  property: 'position',
                  keyframes: [
                    {
                      id: 'p1',
                      frame: 0,
                      value: { x: 0, y: 0 },
                      easing: 'hold',
                      temporalEase: { out: { speed: 0, influence: 33.333 } },
                      spatial: {
                        inTangent: { x: 0, y: 0 },
                        outTangent: { x: 100, y: 0 },
                        continuous: true,
                      },
                    },
                  ],
                },
              ],
            },
          ],
        },
      },
      mediaReferences: [],
    })

    expect(result.valid).toBe(true)
    expect(result.errors).toEqual([])
  })

  it('accepts null controllers and pose-preserving transform parent bindings', async () => {
    const reference = { x: 0, y: 0, width: 100, height: 100, rotation: 0 }
    const result = await validateSnapshotData({
      version: '1.0',
      exportedAt: '2026-07-18T00:00:00.000Z',
      editorVersion: '1.0.0',
      project: {
        id: 'hierarchy-project',
        name: 'Hierarchy Project',
        description: '',
        createdAt: 0,
        updatedAt: 0,
        duration: 1,
        schemaVersion: 1,
        metadata: { width: 1920, height: 1080, fps: 30 },
        timeline: {
          tracks: [
            {
              id: 'track-1',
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
              id: 'controller-1',
              type: 'controller',
              controllerKind: 'null',
              trackId: 'track-1',
              from: 0,
              durationInFrames: 30,
              label: 'Controller',
              transform: reference,
            },
            {
              id: 'shape-1',
              type: 'shape',
              shapeType: 'rectangle',
              trackId: 'track-1',
              from: 0,
              durationInFrames: 30,
              label: 'Child',
              transformParent: {
                parentItemId: 'controller-1',
                parentReference: reference,
                childLocalReference: { ...reference, x: 20 },
                childWorldReference: { ...reference, x: 20 },
              },
            },
          ],
        },
      },
      mediaReferences: [],
    })

    expect(result.valid).toBe(true)
    expect(result.errors).toEqual([])
  })
})
