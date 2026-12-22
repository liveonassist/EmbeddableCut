/**
 * File System Service
 *
 * Abstracts File System Access API operations for directory picking
 * and file writing during bundle import.
 */

import { sanitizeBundleDirectoryName, sanitizeBundleFileName } from './pure-utils'

/** How much of a file is copied at once. */
const SLICE_LENGTH = 64 << 20

interface FileSystemServiceError {
  type: 'permission_denied' | 'user_cancelled' | 'write_failed' | 'unknown'
  message: string
  originalError?: unknown
}

/**
 * Request user to pick a directory via the File System Access API
 */
async function pickDirectory(options?: DirectoryPickerOptions): Promise<FileSystemDirectoryHandle> {
  try {
    return await window.showDirectoryPicker({
      mode: 'readwrite',
      startIn: 'documents',
      ...options,
    })
  } catch (error) {
    if (error instanceof DOMException) {
      if (error.name === 'AbortError') {
        throw createError('user_cancelled', 'User cancelled directory selection')
      }
      if (error.name === 'NotAllowedError') {
        throw createError('permission_denied', 'Permission denied to access directory')
      }
    }
    throw createError('unknown', 'Failed to pick directory', error)
  }
}

/**
 * Create a subdirectory within a parent directory
 */
async function getOrCreateSubdirectory(
  parent: FileSystemDirectoryHandle,
  name: string,
): Promise<FileSystemDirectoryHandle> {
  try {
    return await parent.getDirectoryHandle(sanitizeBundleDirectoryName(name), {
      create: true,
    })
  } catch (error) {
    if (error instanceof DOMException && error.name === 'NotAllowedError') {
      throw createError('permission_denied', `Permission denied to create directory: ${name}`)
    }
    throw createError('unknown', `Failed to create directory: ${name}`, error)
  }
}

/**
 * Write a file to a directory and return the file handle. A write that fails
 * leaves nothing behind.
 */
async function writeFile(
  directory: FileSystemDirectoryHandle,
  fileName: string,
  content: Blob,
): Promise<FileSystemFileHandle> {
  try {
    const name = sanitizeBundleFileName(fileName)
    const existed = await fileExists(directory, name)
    const fileHandle = await directory.getFileHandle(name, {
      create: true,
    })

    const writable = await fileHandle.createWritable()
    try {
      // In slices, as WebKit reads what it's given into memory whole.
      for (let at = 0; at < content.size; at += SLICE_LENGTH) {
        await writable.write(content.slice(at, at + SLICE_LENGTH))
      }
      await writable.close()
      // Chrome reports no error when what it copies from is cut short meanwhile.
      const { size } = await fileHandle.getFile()
      if (size !== content.size) throw new Error(`Wrote ${size} of ${content.size} bytes`)
    } catch (error) {
      await writable.abort().catch(() => {})
      if (!existed) await directory.removeEntry(name).catch(() => {})
      throw error
    }

    return fileHandle
  } catch (error) {
    if (error instanceof DOMException) {
      if (error.name === 'NotAllowedError') {
        throw createError('permission_denied', `Permission denied to write file: ${fileName}`)
      }
      if (error.name === 'QuotaExceededError') {
        throw createError('write_failed', `Not enough disk space to write: ${fileName}`)
      }
    }
    throw createError('write_failed', `Failed to write file: ${fileName}`, error)
  }
}

/**
 * Check if a file exists in a directory
 */
async function fileExists(
  directory: FileSystemDirectoryHandle,
  fileName: string,
): Promise<boolean> {
  try {
    await directory.getFileHandle(fileName)
    return true
  } catch {
    return false
  }
}

/**
 * Generate a unique filename if the target already exists
 */
async function getUniqueFileName(
  directory: FileSystemDirectoryHandle,
  fileName: string,
): Promise<string> {
  if (!(await fileExists(directory, fileName))) {
    return fileName
  }

  const ext = fileName.lastIndexOf('.')
  const baseName = ext > 0 ? fileName.substring(0, ext) : fileName
  const extension = ext > 0 ? fileName.substring(ext) : ''

  let counter = 1
  let newName: string
  do {
    newName = `${baseName}_${counter}${extension}`
    counter++
  } while (await fileExists(directory, newName))

  return newName
}

/**
 * Create a standardized error object
 */
function createError(
  type: FileSystemServiceError['type'],
  message: string,
  originalError?: unknown,
): FileSystemServiceError {
  return { type, message, originalError }
}

/**
 * Grouped exports for convenient import
 */
export const fileSystemService = {
  pickDirectory,
  getOrCreateSubdirectory,
  writeFile,
  fileExists,
  getUniqueFileName,
}
