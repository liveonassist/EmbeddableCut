// SPDX-License-Identifier: MIT
// @vitest-environment node

/** A project's media through the bundle. */

import { Zip, ZipDeflate, ZipPassThrough } from 'fflate'
import { describe, expect, it, vi } from 'vite-plus/test'
import {
  type MemDir,
  asHandle,
  createRoot,
  readFileText,
} from '@/infrastructure/storage/workspace-fs/__tests__/in-memory-handle'
import { computeBundleManifestChecksum } from './pure-utils'

vi.mock('@/infrastructure/storage', () => ({
  createProject: async () => {},
  createMedia: async () => {},
  saveThumbnail: async () => {},
  associateMediaWithProject: async () => {},
}))

vi.mock('@/features/project-bundle/deps/media-library', () => ({
  generateThumbnail: async () => new Blob(),
}))

import { importProjectBundle } from './bundle-import-service'

const project = {
  id: 'project-a',
  name: 'My Project',
  schemaVersion: 1,
  metadata: { width: 1920, height: 1080, fps: 30 },
}

/** Imports the bundle and gives what's in the project's folder afterwards. */
async function importInto(destination: MemDir, bundle: Blob) {
  const result = await importProjectBundle(new File([bundle], 'a.zip'), asHandle(destination))
  const folder = await destination.getDirectoryHandle('My_Project')
  return { result, readText: (name: string) => readFileText(folder, name) }
}

describe('project bundle media', () => {
  it('is read from a bundle exported before bundles were store-only ZIP64', async () => {
    const manifest = {
      version: '1.0',
      createdAt: 1,
      editorVersion: '1.0.0',
      projectId: 'project-a',
      projectName: 'My Project',
      media: [
        {
          originalId: 'm1',
          relativePath: 'media/abc/Ünï.mp4',
          fileName: 'Ünï.mp4',
          fileSize: 8,
          sha256: 'abc',
          mimeType: 'video/mp4',
          metadata: { duration: 1, width: 1, height: 1, fps: 30, codec: 'avc', bitrate: 1 },
        },
      ],
      checksum: '',
    }
    manifest.checksum = await computeBundleManifestChecksum(manifest)
    const chunks: BlobPart[] = []
    const zip = new Zip((error, chunk) => {
      if (error) throw error
      chunks.push(chunk as Uint8Array<ArrayBuffer>)
    })
    const add = (file: ZipPassThrough | ZipDeflate, contents: string) => {
      zip.add(file)
      file.push(new TextEncoder().encode(contents), true)
    }
    add(new ZipPassThrough('media/abc/Ünï.mp4'), 'the clip')
    add(new ZipDeflate('project.json'), JSON.stringify(project, null, 2))
    add(new ZipDeflate('manifest.json'), JSON.stringify(manifest, null, 2))
    zip.end()

    const { result, readText } = await importInto(createRoot(), new Blob(chunks))

    expect(result.project).toMatchObject({ name: 'My Project', schemaVersion: 1 })
    expect(await readText('Ünï.mp4')).toBe('the clip')
  })
})
