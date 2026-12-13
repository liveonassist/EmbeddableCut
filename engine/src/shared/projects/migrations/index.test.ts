// @vitest-environment node

import { describe, expect, it } from 'vite-plus/test'
import type { Project, ProjectTimeline } from '@/types/project'
import {
  CURRENT_SCHEMA_VERSION,
  ProjectSchemaTooNewError,
  ProjectSchemaTooOldError,
  migrateProject,
} from './index'

function createTrack(
  id: string,
  order: number,
  kind: 'video' | 'audio',
): ProjectTimeline['tracks'][number] {
  return {
    id,
    name: id,
    kind,
    height: 80,
    locked: false,
    visible: true,
    muted: false,
    solo: false,
    order,
  }
}

function createBaseProject(timeline: ProjectTimeline): Project {
  return {
    id: 'project-1',
    name: 'Project',
    description: '',
    createdAt: 0,
    updatedAt: 0,
    duration: 300,
    schemaVersion: CURRENT_SCHEMA_VERSION,
    metadata: {
      width: 1920,
      height: 1080,
      fps: 30,
    },
    timeline,
  }
}

describe('migrateProject validation warnings', () => {
  it('reports a TRACK_OVERLAP_REPAIRED warning with both item ids when items overlap', () => {
    const project = createBaseProject({
      tracks: [createTrack('t-ov', 0, 'video')],
      items: [
        {
          id: 'ov_a',
          type: 'text',
          trackId: 't-ov',
          from: 0,
          durationInFrames: 50,
          label: 'A',
          text: 'A',
          color: '#fff',
        },
        {
          id: 'ov_b',
          type: 'text',
          trackId: 't-ov',
          from: 0,
          durationInFrames: 50,
          label: 'B',
          text: 'B',
          color: '#fff',
        },
      ] as ProjectTimeline['items'],
      transitions: [],
      currentFrame: 0,
      zoomLevel: 1,
      scrollPosition: 0,
    } as unknown as ProjectTimeline)

    const result = migrateProject(project)

    const overlap = result.warnings.filter((w) => w.code === 'TRACK_OVERLAP_REPAIRED')
    expect(overlap).toHaveLength(1)
    expect(overlap[0]!.itemIds).toEqual(['ov_a', 'ov_b'])
    expect(overlap[0]!.trackId).toBe('t-ov')
    // The repair itself is unchanged: the later item is shifted, not dropped.
    const shifted = result.project.timeline!.items.find((item) => item.id === 'ov_b')!
    expect(shifted.from).toBe(50)
  })

  it('reports SHAPE_MISSING_TYPE for a shape item without shapeType', () => {
    const project = createBaseProject({
      tracks: [createTrack('t-bg', 0, 'video')],
      items: [
        {
          id: 'bg',
          type: 'shape',
          trackId: 't-bg',
          from: 0,
          durationInFrames: 50,
          label: 'bg',
          // shapeType deliberately missing — the renderer draws nothing.
          fillColor: '#0B0E14',
        },
      ] as unknown as ProjectTimeline['items'],
      transitions: [],
      currentFrame: 0,
      zoomLevel: 1,
      scrollPosition: 0,
    } as unknown as ProjectTimeline)

    const result = migrateProject(project)

    const shape = result.warnings.filter((w) => w.code === 'SHAPE_MISSING_TYPE')
    expect(shape).toHaveLength(1)
    expect(shape[0]!.itemIds).toEqual(['bg'])
  })

  it('collects no warnings for a clean timeline', () => {
    const project = createBaseProject({
      tracks: [createTrack('t-1', 0, 'video')],
      items: [
        {
          id: 'ok',
          type: 'text',
          trackId: 't-1',
          from: 0,
          durationInFrames: 50,
          label: 'ok',
          text: 'ok',
          color: '#fff',
        },
      ] as ProjectTimeline['items'],
      transitions: [],
      currentFrame: 0,
      zoomLevel: 1,
      scrollPosition: 0,
    } as unknown as ProjectTimeline)

    expect(migrateProject(project).warnings).toEqual([])
  })
})

describe('migrateProject version guard', () => {
  it('refuses a project from a newer schema instead of loading what it can', () => {
    const project = {
      ...createBaseProject({ tracks: [], items: [] }),
      schemaVersion: CURRENT_SCHEMA_VERSION + 1,
    }

    expect(() => migrateProject(project)).toThrow(ProjectSchemaTooNewError)
  })

  it('refuses an unversioned project instead of reading it as the current schema', () => {
    const { schemaVersion: _schemaVersion, ...project } = createBaseProject({
      tracks: [],
      items: [],
    })

    expect(() => migrateProject(project)).toThrow(ProjectSchemaTooOldError)
  })
})
