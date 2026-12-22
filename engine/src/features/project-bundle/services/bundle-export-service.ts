/**
 * Project Bundle Export Service
 *
 * Exports a project with all its media as a .embeddablecut.zip bundle
 */

import type { MediaMetadata } from '@/types/storage'
import {
  type BundleManifest,
  type BundleProject,
  type ExportProgress,
  type ExportResult,
  BUNDLE_VERSION,
  BUNDLE_EXTENSION,
  BUNDLE_ANIMATION_PRESETS_PATH,
} from '../types/bundle'
import {
  getProject,
  getProjectMediaIds,
  loadProjectThumbnail,
  readAnimationPresets,
  readMediaSource,
} from '@/infrastructure/storage'
import { ZipWriter, readChunks } from '@/infrastructure/zip/zip'
import { importMediaLibraryService } from '@/features/project-bundle/deps/media-library'

import { createLogger } from '@/shared/logging/logger'
import { convertTimelineForBundle } from './bundle-timeline'
import {
  computeBundleManifestChecksum,
  getUniqueBundleFileName,
  sanitizeDownloadFilename,
} from './pure-utils'

const logger = createLogger('BundleExportService')

// App version - should be imported from a config
const APP_VERSION = '1.0.0'

interface ExportOptions {
  /** Where the bundle is written. Without it the result holds the bundle, to download. */
  fileHandle?: FileSystemFileHandle
  onProgress?: (progress: ExportProgress) => void
}

interface MediaFile {
  media: MediaMetadata
  file: Blob
}

/** Progress once the files are collected; by bytes from there. The rest is for closing the file. */
const COLLECTED_PERCENT = 10
const WRITTEN_PERCENT = 99

/**
 * Asks for the linked files the browser won't let the page read until the user
 * agrees again, as after a restart. It only asks shortly after a click or a
 * pick, which an export outlasts: call this first.
 */
export async function requestMediaAccess(projectId: string): Promise<void> {
  const { mediaLibraryService } = await importMediaLibraryService()
  // The export reports a workspace that can't be read.
  const mediaIds = await getProjectMediaIds(projectId).catch(() => [])
  for (const mediaId of mediaIds) {
    try {
      // The browser asks once per file: spare the ones the workspace has a copy of.
      const copy = await readMediaSource(mediaId)
      if (!copy?.size) await mediaLibraryService.requestPermission(mediaId)
    } catch (error) {
      logger.warn(`Could not ask for access to media: ${mediaId}`, error)
    }
  }
}

/** The project's media files, and the names of those that can't be read. */
async function collectMediaFiles(
  projectId: string,
  onProgress: ExportOptions['onProgress'],
): Promise<{ mediaFiles: MediaFile[]; unreadableFiles: string[] }> {
  const mediaFiles: MediaFile[] = []
  const unreadableFiles: string[] = []
  const mediaIds = await getProjectMediaIds(projectId)
  const { mediaLibraryService } = await importMediaLibraryService()

  for (const [i, mediaId] of mediaIds.entries()) {
    const media = await mediaLibraryService.getMedia(mediaId)
    if (!media) continue
    onProgress?.({
      percent: (i / mediaIds.length) * COLLECTED_PERCENT,
      stage: 'collecting',
      currentFile: media.fileName,
    })
    let file: Blob | null = null
    try {
      // getMediaFile would ask for access again, even to a file with a copy to read.
      file = (await mediaLibraryService.needsPermission(mediaId))
        ? await readMediaSource(mediaId)
        : await mediaLibraryService.getMediaFile(mediaId)
    } catch (error) {
      logger.warn(`Could not get file for media: ${mediaId}`, error)
    }
    // An empty file is a copy into the workspace that never finished.
    if (file && (file.size > 0 || media.fileSize === 0)) mediaFiles.push({ media, file })
    else unreadableFiles.push(media.fileName)
  }
  return { mediaFiles, unreadableFiles }
}

function jsonBlob(value: unknown): Blob {
  return new Blob([JSON.stringify(value, null, 2)])
}

/**
 * Write a bundle to disk a chunk at a time, so it's never in memory whole. A
 * failed write leaves the file as it was.
 */
async function writeBundleFile(
  bundle: Blob,
  fileHandle: FileSystemFileHandle,
  onWrite: (bytes: number) => void,
): Promise<void> {
  const writable = await fileHandle.createWritable()
  try {
    for await (const chunk of readChunks(bundle)) {
      await writable.write(chunk)
      onWrite(chunk.length)
    }
    await writable.close()
  } catch (error) {
    await writable.abort().catch(() => {})
    throw error
  }
}

/**
 * Export a project as a bundle: every media file that can be read, with the
 * names of the others in the result.
 */
export async function exportProjectBundle(
  projectId: string,
  { fileHandle, onProgress }: ExportOptions = {},
): Promise<ExportResult> {
  onProgress?.({ percent: 0, stage: 'collecting' })

  const project = await getProject(projectId)
  if (!project) {
    throw new Error(`Project not found: ${projectId}`)
  }

  const { mediaFiles, unreadableFiles } = await collectMediaFiles(projectId, onProgress)

  const manifest: BundleManifest = {
    version: BUNDLE_VERSION,
    createdAt: Date.now(),
    editorVersion: APP_VERSION,
    projectId: project.id,
    projectName: project.name,
    media: [],
    checksum: '', // Computed at end
  }

  const zip = new ZipWriter()
  const usedFilenames = new Set<string>()

  // Every byte is read once for its checksum, then to disk once more.
  const readPercent = fileHandle ? (COLLECTED_PERCENT + WRITTEN_PERCENT) / 2 : WRITTEN_PERCENT
  const mediaSize = mediaFiles.reduce((total, { file }) => total + file.size, 0)
  let sizeBefore = 0

  for (const { media, file } of mediaFiles) {
    // Media whose hash isn't known yet isn't read whole to compute it.
    const folder = media.contentHash || media.id
    const bundleFileName = getUniqueBundleFileName(usedFilenames, folder, media.fileName)
    const relativePath = `media/${folder}/${bundleFileName}`

    let read = sizeBefore
    try {
      await zip.add(relativePath, file, (bytes) => {
        read += bytes
        onProgress?.({
          percent: COLLECTED_PERCENT + (read / mediaSize) * (readPercent - COLLECTED_PERCENT),
          stage: 'hashing',
          currentFile: media.fileName,
        })
      })
    } catch (error) {
      logger.warn(`Could not read file for media: ${media.id}`, error)
      unreadableFiles.push(media.fileName)
      continue
    } finally {
      sizeBefore += file.size
    }

    usedFilenames.add(`${folder}/${bundleFileName}`)
    manifest.media.push({
      originalId: media.id,
      relativePath,
      fileName: media.fileName,
      fileSize: media.fileSize,
      sha256: media.contentHash,
      mimeType: media.mimeType,
      metadata: {
        duration: media.duration,
        width: media.width,
        height: media.height,
        fps: media.fps,
        codec: media.codec,
        bitrate: media.bitrate,
      },
    })
  }

  // project.json has mediaRef instead of mediaId
  const bundleProject: BundleProject = {
    ...project,
    timeline: project.timeline ? convertTimelineForBundle(project.timeline) : undefined,
  }
  await zip.add('project.json', jsonBlob(bundleProject))

  if (project.thumbnailId) {
    try {
      const thumbnailBlob = await loadProjectThumbnail(project.id)
      if (thumbnailBlob) await zip.add('cover.jpg', thumbnailBlob)
    } catch (err) {
      // Thumbnail is optional, continue without it
      logger.warn('Could not export project thumbnail:', err)
    }
  }

  // Left out when the project has no presets: import tolerates its absence.
  const presets = await readAnimationPresets(projectId)
  if (presets.length > 0) {
    // The same `{ version, presets }` envelope the storage layer uses, so the
    // import sanitizer accepts the file unchanged.
    await zip.add(BUNDLE_ANIMATION_PRESETS_PATH, jsonBlob({ version: 4, presets }))
    manifest.animationPresets = {
      relativePath: BUNDLE_ANIMATION_PRESETS_PATH,
      count: presets.length,
    }
  }

  manifest.checksum = await computeBundleManifestChecksum(manifest)
  await zip.add('manifest.json', jsonBlob(manifest))

  const bundle = zip.finish('application/zip')
  if (fileHandle) {
    let written = 0
    await writeBundleFile(bundle, fileHandle, (bytes) => {
      written += bytes
      onProgress?.({
        percent: readPercent + (written / bundle.size) * (WRITTEN_PERCENT - readPercent),
        stage: 'packaging',
      })
    })
  }

  onProgress?.({ percent: 100, stage: 'complete' })

  return {
    blob: fileHandle ? undefined : bundle,
    filename: sanitizeDownloadFilename(project.name, { fallback: 'untitled' }) + BUNDLE_EXTENSION,
    size: bundle.size,
    mediaCount: manifest.media.length,
    unreadableFiles,
  }
}

/**
 * Trigger browser download of exported bundle
 */
export function downloadBundle(result: ExportResult): void {
  if (!result.blob) return // Already saved to disk

  const url = URL.createObjectURL(result.blob)
  const a = document.createElement('a')
  a.href = url
  a.download = result.filename
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
  URL.revokeObjectURL(url)
}
