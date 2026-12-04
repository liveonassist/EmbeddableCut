// SPDX-License-Identifier: MIT

/**
 * The native shell's loopback server, seen from its page. The shell serves
 * this page, the device's media files and a sink for bytes from one origin on
 * `127.0.0.1`, and checks a token on everything but the page itself: any app
 * on the device can reach a loopback port.
 */

import type { BinaryResult } from '@embeddablecut/sdk'

const params = new URLSearchParams(location.search)

/** The shell's secret for this run, from the page's URL. */
const loopbackToken = params.get('token') ?? ''

/** Bytes go up in pieces, so neither side holds a whole export at once. */
const CHUNK_BYTES = 8 * 1024 * 1024

/**
 * The URL the shell serves a device file at. Files are named by an id the
 * shell keeps, not by a path: iOS moves an app's container between launches.
 */
export function deviceFileUrl(id: string): string {
  return `${location.origin}/files/${encodeURIComponent(id)}?token=${encodeURIComponent(loopbackToken)}`
}

/** The key a device file's asset carries, so its URL is renewed on every launch. */
export const DEVICE_KEY_PREFIX = 'device:'

/** Sends `blob` to the shell's sink, a chunk at a time, and names it. */
export async function sendToShell(blob: Blob, fileName?: string): Promise<BinaryResult> {
  const ref = crypto.randomUUID()
  let offset = 0
  do {
    const end = Math.min(offset + CHUNK_BYTES, blob.size)
    const query = new URLSearchParams({
      token: loopbackToken,
      offset: String(offset),
      ...(end >= blob.size ? { final: '1' } : {}),
    })
    const response = await fetch(`/sink/${ref}?${query}`, {
      method: 'POST',
      body: blob.slice(offset, end),
      headers: { 'content-type': 'application/octet-stream' },
    })
    if (!response.ok) throw new Error(`The shell refused the upload (${response.status})`)
    offset = end
  } while (offset < blob.size)
  return {
    mimeType: blob.type || 'application/octet-stream',
    ...(fileName ? { fileName } : {}),
    ref,
    size: blob.size,
  }
}
