// SPDX-License-Identifier: MIT
// @vitest-environment node

/** A project's media through the bundle: exported, imported, and what neither can read or write. */

import { Zip, ZipDeflate, ZipPassThrough } from 'fflate'
import { beforeEach, describe, expect, it, vi } from 'vite-plus/test'
import {
  type MemDir,
  asHandle,
  createRoot,
  readFileText,
} from '@/infrastructure/storage/workspace-fs/__tests__/in-memory-handle'
import type { MediaMetadata } from '@/types/storage'
import { computeBundleManifestChecksum } from './pure-utils'

const mocks = vi.hoisted(() => ({
  library: new Map<string, { media: MediaMetadata; read: () => Promise<Blob | null> }>(),
  createMedia: vi.fn(async (_media: MediaMetadata) => {}),
  /** Files the browser must be asked for, and those the workspace has a copy of. */
  locked: new Set<string>(),
  copies: new Map<string, Blob>(),
  requestPermission: vi.fn(async (_id: string) => false),
}))

vi.mock('@/infrastructure/storage', () => ({
  getProject: async () => project,
  getProjectMediaIds: async () => [...mocks.library.keys()],
  readAnimationPresets: async () => [],
  readMediaSource: async (id: string) => mocks.copies.get(id) ?? null,
  createProject: async () => {},
  createMedia: mocks.createMedia,
  saveThumbnail: async () => {},
  associateMediaWithProject: async () => {},
}))

vi.mock('@/features/project-bundle/deps/media-library', () => ({
  importMediaLibraryService: async () => ({
    mediaLibraryService: {
      getMedia: async (id: string) => mocks.library.get(id)?.media ?? null,
      getMediaFile: async (id: string) => mocks.library.get(id)!.read(),
      needsPermission: async (id: string) => mocks.locked.has(id),
      requestPermission: mocks.requestPermission,
    },
  }),
  generateThumbnail: async () => new Blob(),
}))

import { exportProjectBundle, requestMediaAccess } from './bundle-export-service'
import { importProjectBundle } from './bundle-import-service'

const project = {
  id: 'project-a',
  name: 'My Project',
  schemaVersion: 1,
  metadata: { width: 1920, height: 1080, fps: 30 },
}

function addMedia(
  id: string,
  fileName: string,
  contents: string | (() => Promise<Blob | null>),
  contentHash?: string,
): void {
  const read = typeof contents === 'string' ? async () => new Blob([contents]) : contents
  const fileSize = typeof contents === 'string' ? contents.length : 100
  const media = { id, fileName, fileSize, contentHash, mimeType: 'video/mp4' } as MediaMetadata
  mocks.library.set(id, { media, read })
}

/** A file whose reads fail after the first `readable` bytes, as when it changes on disk. */
function failingFile(size: number, readable: number): Blob {
  return {
    size,
    slice: (from: number, to: number) => ({
      arrayBuffer: async () => {
        if (to > readable) throw new DOMException('File changed', 'NotReadableError')
        return new ArrayBuffer(to - from)
      },
    }),
  } as Blob
}

/** Imports the bundle and gives what's in the project's folder afterwards. */
async function importInto(destination: MemDir, bundle: Blob) {
  const result = await importProjectBundle(new File([bundle], 'a.zip'), asHandle(destination))
  const folder = await destination.getDirectoryHandle('My_Project')
  return { result, readText: (name: string) => readFileText(folder, name) }
}

beforeEach(() => {
  mocks.library.clear()
  mocks.locked.clear()
  mocks.copies.clear()
  vi.clearAllMocks()
})

describe('project bundle media', () => {
  it('comes back as it was, from a bundle written to a file', async () => {
    addMedia('m1', 'clip.mp4', 'the clip', 'sha-of-the-clip')
    addMedia('m2', 'clip.mp4', 'another clip of that name')
    const disk = createRoot()
    const handle = await disk.getFileHandle('project.zip', { create: true })

    const exported = await exportProjectBundle('project-a', {
      fileHandle: handle as unknown as FileSystemFileHandle,
    })

    expect(exported).toMatchObject({ blob: undefined, mediaCount: 2, unreadableFiles: [] })
    const bundle = await (await handle.getFile()).arrayBuffer()
    expect(bundle.byteLength).toBe(exported.size)
    const { result, readText } = await importInto(disk, new Blob([bundle]))
    expect(result).toMatchObject({ mediaImported: 2, mediaSkipped: 0 })
    expect(await readText('clip.mp4')).toBe('the clip')
    expect(await readText('clip_1.mp4')).toBe('another clip of that name')
    // Media without a hash says so: a later match by hash must not be fooled.
    expect(mocks.createMedia.mock.calls.map(([media]) => media.contentHash)).toEqual([
      'sha-of-the-clip',
      undefined,
    ])
  })

  it('leaves out files that cannot be read, by name, and exports the rest', async () => {
    addMedia('m1', 'refused.mp4', async () => {
      throw new Error('Permission denied')
    })
    addMedia('m2', 'gone.mp4', async () => null)
    addMedia('m3', 'half-copied.mp4', async () => new Blob([]))
    addMedia('m4', 'changing.mp4', async () => failingFile(50 << 20, 40 << 20))
    addMedia('m5', 'fine.mp4', 'still here')

    const { blob, mediaCount, unreadableFiles } = await exportProjectBundle('project-a')

    expect(mediaCount).toBe(1)
    expect(unreadableFiles).toEqual(['refused.mp4', 'gone.mp4', 'half-copied.mp4', 'changing.mp4'])
    const { result, readText } = await importInto(createRoot(), blob!)
    expect(result.mediaImported).toBe(1)
    expect(await readText('fine.mp4')).toBe('still here')
  })

  it('asks once for the linked files that have no copy to read instead', async () => {
    addMedia('granted', 'granted.mp4', 'the original')
    addMedia('refused', 'refused.mp4', 'out of reach')
    addMedia('copied', 'copied.mp4', 'the original')
    for (const id of mocks.library.keys()) mocks.locked.add(id)
    mocks.copies.set('copied', new Blob(['the copy']))
    // What's left where copying into the workspace was cut off.
    mocks.copies.set('granted', new Blob([]))
    mocks.requestPermission.mockImplementation(
      async (id) => id === 'granted' && mocks.locked.delete(id),
    )

    await requestMediaAccess('project-a')
    const { blob, unreadableFiles } = await exportProjectBundle('project-a')

    expect(mocks.requestPermission.mock.calls).toEqual([['granted'], ['refused']])
    expect(unreadableFiles).toEqual(['refused.mp4'])
    const { readText } = await importInto(createRoot(), blob!)
    expect(await readText('granted.mp4')).toBe('the original')
    expect(await readText('copied.mp4')).toBe('the copy')
  })

  it('fails the export, and drops the partial file, when the disk is full', async () => {
    addMedia('m1', 'clip.mp4', 'the clip')
    const writable = {
      write: vi.fn().mockRejectedValue(new DOMException('Disk full', 'QuotaExceededError')),
      close: vi.fn(),
      abort: vi.fn(async () => {}),
    }
    const fileHandle = { createWritable: async () => writable } as unknown as FileSystemFileHandle

    await expect(exportProjectBundle('project-a', { fileHandle })).rejects.toThrow('Disk full')
    expect(writable.abort).toHaveBeenCalled()
    expect(writable.close).not.toHaveBeenCalled()
  })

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

  it('leaves no truncated file, nor media for one, when writing it fails', async () => {
    addMedia('m1', 'big.mp4', 'more than fits')
    addMedia('m2', 'small.mp4', 'fits')
    const { blob } = await exportProjectBundle('project-a')
    const disk = createRoot()
    const folder = await disk.getDirectoryHandle('My_Project', { create: true })
    const getFileHandle = folder.getFileHandle.bind(folder)
    vi.spyOn(folder, 'getFileHandle').mockImplementation(async (name, options) => {
      const handle = await getFileHandle(name, options)
      if (name === 'big.mp4') {
        const createWritable = handle.createWritable.bind(handle)
        handle.createWritable = async () => {
          const writable = await createWritable()
          const write = writable.write.bind(writable)
          // As Chrome does when the bundle is cut short: no error.
          writable.write = (data) => write((data as Blob).slice(0, 4))
          return Object.assign(writable, { abort: async () => {} })
        }
      }
      return handle
    })

    const { result, readText } = await importInto(disk, blob!)

    expect(result).toMatchObject({ mediaImported: 1, mediaSkipped: 1 })
    expect(mocks.createMedia.mock.calls.map(([media]) => media.fileName)).toEqual(['small.mp4'])
    expect(await readText('big.mp4')).toBeNull()
    expect(await readText('small.mp4')).toBe('fits')
  })
})
