/**
 * Project Bundle Import Service
 *
 * Imports a .embeddablecut.zip bundle (ZIP archive) and creates a project with media.
 * Media files are extracted to a user-selected directory and referenced via
 * FileSystemFileHandle for local-first storage.
 */

import type { Project } from '@/types/project'
import type { MediaMetadata, ThumbnailData } from '@/types/storage'
import type {
  BundleManifest,
  BundleProject,
  ImportProgress,
  ImportResult,
  ImportOptions,
  ImportConflict,
} from '../types/bundle'
import {
  createProject,
  createMedia,
  saveThumbnail,
  saveProjectThumbnail,
  associateMediaWithProject,
  updateProject,
  saveAnimationPresets,
  sanitizeAnimationPresets,
} from '@/infrastructure/storage'
import { type ZipEntry, readZip, readZipEntry } from '@/infrastructure/zip/zip'
import { generateThumbnail } from '@/features/project-bundle/deps/media-library'
import { createLogger } from '@/shared/logging/logger'
import { fileSystemService } from './file-system-service'
import { restoreTimelineFromBundle } from './bundle-timeline'

const logger = createLogger('BundleImportService')

/**
 * Import a project bundle
 *
 * @param file - The .embeddablecut.zip bundle file to import
 * @param destinationDirectory - Directory where media files will be extracted (must be provided by caller)
 * @param options - Import options (new name, etc.)
 * @param onProgress - Progress callback
 * @returns Import result with project and media counts
 */
export async function importProjectBundle(
  file: File,
  destinationDirectory: FileSystemDirectoryHandle,
  options: Omit<ImportOptions, 'destinationDirectory'> = {},
  onProgress?: (progress: ImportProgress) => void,
): Promise<ImportResult> {
  const conflicts: ImportConflict[] = []

  // Step 1: Validate bundle
  onProgress?.({ percent: 0, stage: 'validating' })
  const validation = await validateBundle(file)
  if (!validation.valid || !validation.manifest || !validation.entries) {
    throw new Error(`Invalid bundle: ${validation.errors.join(', ')}`)
  }

  const { manifest, entries } = validation
  onProgress?.({ percent: 10, stage: 'validating' })

  // Step 2: Read the project
  const bundleProject = (await readJsonEntry(entries.get('project.json')!)) as BundleProject

  // Step 3: Create project subdirectory in destination
  const projectName = options.newProjectName ?? bundleProject.name
  const projectDir = await fileSystemService.getOrCreateSubdirectory(
    destinationDirectory,
    projectName,
  )

  // Step 5: Extract and import media files
  onProgress?.({ percent: 20, stage: 'extracting' })
  const mediaIdMap = new Map<string, string>() // originalId -> newId
  const totalMedia = manifest.media.length
  let imported = 0
  let skipped = 0

  for (const entry of manifest.media) {
    const percent = 20 + ((manifest.media.indexOf(entry) + 1) / totalMedia) * 50

    onProgress?.({
      percent,
      stage: 'extracting',
      currentFile: entry.fileName,
    })

    try {
      const zipEntry = entries.get(entry.relativePath)
      if (!zipEntry) {
        logger.warn(`Missing file in bundle: ${entry.relativePath}`)
        skipped++
        continue
      }

      // Generate unique filename if needed
      const uniqueFileName = await fileSystemService.getUniqueFileName(projectDir, entry.fileName)

      // Write file to destination directory
      const fileHandle = await fileSystemService.writeFile(
        projectDir,
        uniqueFileName,
        await readZipEntry(zipEntry),
      )

      // Create new media ID
      const newMediaId = crypto.randomUUID()
      mediaIdMap.set(entry.originalId, newMediaId)

      // Generate thumbnail from the extracted file
      onProgress?.({
        percent,
        stage: 'importing_media',
        currentFile: entry.fileName,
      })

      let thumbnailId: string | undefined
      try {
        const extractedFile = await fileHandle.getFile()
        const thumbnailBlob = await generateThumbnail(extractedFile)
        thumbnailId = crypto.randomUUID()

        const thumbnailData: ThumbnailData = {
          id: thumbnailId,
          mediaId: newMediaId,
          blob: thumbnailBlob,
          timestamp: 1,
          width: 320,
          height: 180,
        }
        await saveThumbnail(thumbnailData)
      } catch (thumbnailError) {
        logger.warn(`Failed to generate thumbnail for ${entry.fileName}:`, thumbnailError)
        // Continue without thumbnail - not critical
      }

      // Create media metadata entry
      const mediaMetadata: MediaMetadata = {
        id: newMediaId,
        storageType: 'handle',
        fileHandle,
        fileName: uniqueFileName,
        fileSize: entry.fileSize,
        mimeType: entry.mimeType,
        contentHash: entry.sha256,
        duration: entry.metadata.duration,
        width: entry.metadata.width,
        height: entry.metadata.height,
        fps: entry.metadata.fps,
        codec: entry.metadata.codec,
        bitrate: entry.metadata.bitrate,
        thumbnailId,
        tags: [],
        createdAt: Date.now(),
        updatedAt: Date.now(),
      }

      await createMedia(mediaMetadata)
      imported++
    } catch (error) {
      logger.error(`Failed to import media ${entry.fileName}:`, error)
      conflicts.push({
        type: 'media_duplicate',
        description: `Failed to import: ${entry.fileName}`,
        resolution: 'skip',
        originalValue: entry.fileName,
      })
      skipped++
    }
  }

  // Step 6: Create project with remapped timeline
  onProgress?.({ percent: 85, stage: 'linking' })

  const newProjectId = crypto.randomUUID()
  const importNote = `Imported from Project ${bundleProject.name}`
  const project: Project = {
    id: newProjectId,
    name: projectName,
    description: bundleProject.description
      ? `${bundleProject.description}\n\n${importNote}`
      : importNote,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    duration: bundleProject.duration,
    schemaVersion: bundleProject.schemaVersion,
    thumbnail: bundleProject.thumbnail,
    metadata: bundleProject.metadata,
    // Store the project folder handle for smarter relinking and path display
    rootFolderHandle: projectDir,
    rootFolderName: projectName,
    timeline: restoreTimelineFromBundle(bundleProject.timeline, mediaIdMap),
  }

  await createProject(project)

  // Step 7: Restore project cover thumbnail if exists in bundle
  const cover = entries.get('cover.jpg')
  if (cover) {
    try {
      const blob = new Blob([await readZipEntry(cover)], { type: 'image/jpeg' })
      const thumbnailId = `project:${newProjectId}:cover`
      await saveProjectThumbnail(newProjectId, blob)
      project.thumbnailId = thumbnailId
      await updateProject(newProjectId, { thumbnailId })
    } catch (err) {
      // Thumbnail restoration is optional, continue without it
      logger.warn('Could not restore project thumbnail:', err)
    }
  }

  // Step 7b: Restore animation presets only when the manifest declares them —
  // an undeclared sidecar isn't covered by the manifest checksum, so it is not
  // trusted. Absent → empty set; a malformed declared file is sanitized.
  const presetsPath = manifest.animationPresets?.relativePath
  const presetsEntry = presetsPath ? entries.get(presetsPath) : undefined
  if (presetsEntry) {
    try {
      const presets = sanitizeAnimationPresets(await readJsonEntry(presetsEntry))
      if (presets.length > 0) {
        await saveAnimationPresets(newProjectId, presets)
      }
    } catch (err) {
      // Malformed presets file must not abort the import.
      logger.warn('Could not restore animation presets:', err)
    }
  }

  // Step 8: Associate all imported media with the project
  onProgress?.({ percent: 95, stage: 'linking' })

  for (const [, newMediaId] of mediaIdMap) {
    await associateMediaWithProject(newProjectId, newMediaId)
  }

  onProgress?.({ percent: 100, stage: 'complete' })

  return {
    project,
    mediaImported: imported,
    mediaSkipped: skipped,
    conflicts,
  }
}

async function readJsonEntry(entry: ZipEntry): Promise<unknown> {
  return JSON.parse(await (await readZipEntry(entry)).text())
}

/**
 * Validate a bundle file without importing: its directory and manifest are
 * read, its media isn't
 */
async function validateBundle(file: File): Promise<{
  valid: boolean
  manifest?: BundleManifest
  entries?: Map<string, ZipEntry>
  errors: string[]
}> {
  const errors: string[] = []

  try {
    const entries = await readZip(file)

    // Check manifest
    const manifestEntry = entries.get('manifest.json')
    if (!manifestEntry) {
      errors.push('Missing manifest.json')
      return { valid: false, errors }
    }

    const manifest = (await readJsonEntry(manifestEntry)) as BundleManifest

    // Check project.json
    if (!entries.has('project.json')) {
      errors.push('Missing project.json')
      return { valid: false, manifest, errors }
    }

    // Verify checksum
    const manifestForHash = { ...manifest, checksum: '' }
    const computedHashBuffer = await crypto.subtle.digest(
      'SHA-256',
      new TextEncoder().encode(JSON.stringify(manifestForHash)),
    )
    const computedChecksum = Array.from(new Uint8Array(computedHashBuffer))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('')

    if (computedChecksum !== manifest.checksum) {
      errors.push('Checksum mismatch - file may be corrupted')
      return { valid: false, manifest, errors }
    }

    // Check media files exist
    for (const media of manifest.media) {
      if (!entries.has(media.relativePath)) {
        errors.push(`Missing media file: ${media.fileName}`)
      }
    }

    // Check the animation presets sidecar exists when referenced. A malformed
    // file is tolerated on import (sanitized), but a referenced-yet-absent file
    // signals a corrupt bundle.
    if (manifest.animationPresets && !entries.has(manifest.animationPresets.relativePath)) {
      errors.push('Missing animation presets file')
    }

    return {
      valid: errors.length === 0,
      manifest,
      entries,
      errors,
    }
  } catch (error) {
    errors.push(error instanceof Error ? error.message : 'Unknown error')
    return { valid: false, errors }
  }
}
