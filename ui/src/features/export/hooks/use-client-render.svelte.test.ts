// SPDX-License-Identifier: MIT
// @vitest-environment jsdom

import { afterEach, expect, it, vi } from 'vite-plus/test'
import { blobUrlManager } from '@/infrastructure/browser/blob-url-manager'
import { isLiveObjectUrl } from '@/infrastructure/browser/object-url-registry'
import { useClientRender } from './use-client-render.svelte'

const runRender = vi.hoisted(() => vi.fn())

vi.mock('@/features/export/deps/renderer', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/features/export/deps/renderer')>()),
  runRender,
  resolveClientSettings: async () => ({
    clientSettings: { resolution: { width: 1280, height: 720 } },
    codecFallback: null,
  }),
}))
vi.mock('@/features/export/utils/smart-copy', () => ({
  trySmartCopyExport: async () => ({ result: null }),
}))

afterEach(() => {
  blobUrlManager.releaseAll()
})

it('keeps the media an export reads until it ends, though the preview replaces it', async () => {
  const url = blobUrlManager.acquire('media-1', new Blob(['video']))
  let readableDuringRender: boolean | undefined
  runRender.mockImplementation(async () => {
    blobUrlManager.invalidate('media-1')
    readableDuringRender = isLiveObjectUrl(url)
    throw new Error('stop here')
  })
  let render!: ReturnType<typeof useClientRender>
  const stop = $effect.root(() => {
    render = useClientRender()
  })

  await render.startExport({
    codec: 'h264',
    quality: 'high',
    resolution: { width: 1280, height: 720 },
  } as Parameters<typeof render.startExport>[0])

  expect(render.error).toBe('stop here')
  expect(readableDuringRender).toBe(true)
  expect(isLiveObjectUrl(url)).toBe(false)
  stop()
})
