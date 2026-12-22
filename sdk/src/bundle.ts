// SPDX-License-Identifier: MIT

/**
 * A project in one file: its document, and the bytes of every asset that
 * isn't at a URL. A store-only ZIP64, of any size, so it's written and read
 * without holding the media in memory: media is spliced in and sliced out as
 * `Blob`s.
 */

import { ZipError, ZipWriter, isZip, readZip } from '@embeddablecut/engine/infrastructure/zip/zip'
import { EditorError } from './errors'

export const BUNDLE_MIME_TYPE = 'application/zip'
const DOCUMENT_PATH = 'document.json'
const MEDIA_FOLDER = 'media/'

export interface BundleContents {
  document: unknown
  /** The bytes of embedded assets, by asset id. */
  media: Map<string, Blob>
}

function invalid(): EditorError {
  return new EditorError('BUNDLE_INVALID', "The file isn't a project, or is damaged")
}

/** Puts a document and its embedded media in one file. */
export async function writeBundle(contents: BundleContents): Promise<Blob> {
  const zip = new ZipWriter()
  await zip.add(DOCUMENT_PATH, new Blob([JSON.stringify(contents.document)]))
  for (const [id, blob] of contents.media) {
    await zip.add(MEDIA_FOLDER + encodeURIComponent(id), blob)
  }
  return zip.finish(BUNDLE_MIME_TYPE)
}

/** The file's entries. Every one is stored: a bundle is written no other way. */
async function readEntries(file: Blob): Promise<Map<string, Blob>> {
  const entries = new Map<string, Blob>()
  try {
    for (const [path, { data, deflated }] of await readZip(file)) {
      if (deflated) throw new ZipError()
      entries.set(path, data)
    }
  } catch (error) {
    throw error instanceof ZipError ? invalid() : error
  }
  return entries
}

/**
 * Reads a file {@link writeBundle} wrote, or a bare document's JSON.
 *
 * @throws {EditorError} `BUNDLE_INVALID` when it's neither.
 */
export async function readBundle(file: Blob): Promise<BundleContents> {
  const entries = (await isZip(file)) ? await readEntries(file) : null
  const json = entries ? entries.get(DOCUMENT_PATH) : file
  if (!json) throw invalid()
  let document: unknown
  try {
    document = JSON.parse(new TextDecoder().decode(await json.arrayBuffer()))
  } catch {
    throw invalid()
  }
  const media = new Map<string, Blob>()
  for (const [path, blob] of entries ?? []) {
    if (path.startsWith(MEDIA_FOLDER)) {
      media.set(decodeURIComponent(path.slice(MEDIA_FOLDER.length)), blob)
    }
  }
  return { document, media }
}
