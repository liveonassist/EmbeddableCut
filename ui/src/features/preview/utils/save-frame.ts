// SPDX-License-Identifier: MIT

import { toast } from 'svelte-sonner'
import {
  importMediaLibraryService,
  useMediaLibraryStore,
} from '@/features/preview/deps/media-library-contract'
import { i18n } from '@/i18n'
import { usePlaybackStore } from '@/shared/state/playback'
import { usePreviewBridgeStore } from '@/shared/state/preview-bridge'
import { formatTimecode } from '@/shared/utils/time-utils'
import type { TimelineTrack } from '@/types/timeline'

async function canvasToBlob(
  canvas: OffscreenCanvas | HTMLCanvasElement,
  type: string,
): Promise<Blob> {
  if ('convertToBlob' in canvas) {
    return canvas.convertToBlob({ type })
  }

  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) {
        resolve(blob)
        return
      }
      reject(new Error('Failed to convert frame to blob'))
    }, type)
  })
}

async function dataUrlToBlob(dataUrl: string): Promise<Blob> {
  const response = await fetch(dataUrl)
  return response.blob()
}

function scheduleBlobUrlRevoke(url: string): void {
  if (typeof window !== 'undefined' && 'requestIdleCallback' in window) {
    window.requestIdleCallback(() => URL.revokeObjectURL(url))
    return
  }

  setTimeout(() => URL.revokeObjectURL(url), 0)
}

function downloadBlob(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = fileName
  document.body.appendChild(anchor)
  anchor.click()
  document.body.removeChild(anchor)
  scheduleBlobUrlRevoke(url)
}

function buildFrameFileName(
  frame: number,
  fps: number,
  totalFrames: number,
  trackName?: string,
): string {
  const safeFrame = Math.max(0, Math.round(frame))
  const safeFps = Number.isFinite(fps) && fps > 0 ? fps : 30
  const frameDigits = Math.max(String(Math.max(0, totalFrames - 1)).length, 1)
  const paddedFrame = String(safeFrame).padStart(frameDigits, '0')
  const safeTimecode = formatTimecode(safeFrame, safeFps).replaceAll(':', '-')
  const suffix = trackName ? `-${trackName.replace(/[<>:"/\\|?*\s]+/g, '_')}` : ''
  return `frame-${paddedFrame}-${safeTimecode}${suffix}.png`
}

/**
 * Downloads the picture at the playhead as a PNG and adds it to the media
 * library: the whole frame, or one track alone over transparency.
 */
export async function saveFrame({
  fps,
  totalFrames,
  track,
}: {
  fps: number
  totalFrames: number
  track?: Pick<TimelineTrack, 'id' | 'name'>
}): Promise<void> {
  try {
    const playback = usePlaybackStore.getState()
    const previewBridge = usePreviewBridgeStore.getState()
    const currentFrame = playback.previewFrame ?? playback.currentFrame
    const fileName = buildFrameFileName(currentFrame, fps, totalFrames, track?.name)

    let frameBlob: Blob | null = null
    let frameWidth: number | undefined
    let frameHeight: number | undefined

    if (previewBridge.captureCanvasSource) {
      const canvasSource = await previewBridge.captureCanvasSource({
        fullResolution: true,
        trackId: track?.id,
      })
      if (canvasSource) {
        frameBlob = await canvasToBlob(canvasSource, 'image/png')
        frameWidth = canvasSource.width
        frameHeight = canvasSource.height
      }
    }

    if (!frameBlob && previewBridge.captureFrame) {
      const dataUrl = await previewBridge.captureFrame({
        format: 'image/png',
        quality: 1,
        fullResolution: true,
        trackId: track?.id,
      })

      if (dataUrl) {
        frameBlob = await dataUrlToBlob(dataUrl)
      }
    }

    if (!frameBlob) {
      toast.error(i18n.t('preview.controls.captureFailed'))
      return
    }

    downloadBlob(frameBlob, fileName)

    const currentProjectId = useMediaLibraryStore.getState().currentProjectId
    if (!currentProjectId) {
      toast.error(i18n.t('preview.controls.frameDownloadedNoProject'))
      return
    }

    const frameFile = new File([frameBlob], fileName, {
      type: 'image/png',
      lastModified: Date.now(),
    })

    const { mediaLibraryService } = await importMediaLibraryService()
    const savedMedia = await mediaLibraryService.importGeneratedImage(frameFile, currentProjectId, {
      width: frameWidth,
      height: frameHeight,
      tags: ['frame-capture'],
      codec: 'png',
    })

    useMediaLibraryStore.getState().prependMediaItem(savedMedia)

    toast.success(i18n.t('preview.controls.frameSaved', { name: savedMedia.fileName }))
  } catch (error) {
    const message =
      error instanceof Error ? error.message : i18n.t('preview.controls.saveFrameFailed')
    toast.error(i18n.t('preview.controls.frameDownloadedNotSaved', { message }))
  }
}
