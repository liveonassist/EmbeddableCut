// SPDX-License-Identifier: MIT

/**
 * Uploads a render's frames off the page's main thread, which renders the
 * next frame meanwhile: each message is one frame's bytes, transferred, and
 * the reply says whether its PUT was taken. `framesTo` retires each worker
 * after a while, which frees the Blobs it made.
 */

interface FrameUpload {
  id: number
  url: string
  bytes: ArrayBuffer
}

self.onmessage = async ({ data }: MessageEvent<FrameUpload>) => {
  let error: string | null = null
  try {
    // A Blob: Chrome uploads a typed-array body about 20 times slower.
    const response = await fetch(data.url, { method: 'PUT', body: new Blob([data.bytes]) })
    if (!response.ok) error = `Sending a frame failed: ${response.status}`
  } catch (failure) {
    error = `Sending a frame failed: ${failure instanceof Error ? failure.message : String(failure)}`
  }
  self.postMessage({ id: data.id, error })
}
