// SPDX-License-Identifier: MIT

import { afterEach, describe, expect, it } from 'vite-plus/test'
import type { VideoItem } from '@/types/timeline'
import { useZoomStore } from '@/features/timeline/stores/zoom-store'
import { frameToPixelsNow } from '@/features/timeline/utils/zoom-conversions'
import { act, renderHook } from '../../test/render-hook.svelte'
import {
  useToolOperationOverlay,
  type ToolOperationOverlayInput,
} from './use-tool-operation-overlay.svelte'

const item: VideoItem = {
  id: 'clip-1',
  type: 'video',
  trackId: 'track-1',
  from: 30,
  durationInFrames: 60,
  label: 'clip.mp4',
  src: 'blob:test',
  mediaId: 'media-1',
  sourceStart: 30,
  sourceEnd: 90,
  sourceDuration: 300,
  sourceFps: 30,
}

describe('useToolOperationOverlay', () => {
  let unmount: (() => void) | undefined

  afterEach(() => {
    unmount?.()
    unmount = undefined
    useZoomStore.setState(useZoomStore.getInitialState(), true)
  })

  it('places a slip at the zoom it starts at, not the one the clip mounted at', () => {
    let isSlipping = $state(false)
    let shown: ReturnType<typeof useToolOperationOverlay>['current'] = null
    const input: ToolOperationOverlayInput = {
      item,
      fps: 30,
      get visualLeft() {
        return frameToPixelsNow(item.from)
      },
      get visualWidth() {
        return frameToPixelsNow(item.durationInFrames)
      },
      isTrimming: false,
      trimHandle: null,
      trimConstrained: false,
      isRollingEdit: false,
      isRippleEdit: false,
      isStretching: false,
      stretchHandle: null,
      stretchConstrained: false,
      get isSlipSlideActive() {
        return isSlipping
      },
      slipSlideMode: 'slip',
      slipSlideConstraintEdge: null,
      slipSlideConstrained: false,
      slideLeftNeighborForSlidItem: null,
      slideRightNeighborForSlidItem: null,
      slideRange: null,
      isLinkedSlideCompanion: false,
      isLinkedSlipCompanion: false,
      contentPreviewItem: item,
      previewBaseItem: item,
    }
    useZoomStore.setState({ pixelsPerSecond: 100 })
    unmount = renderHook(() => {
      const overlay = useToolOperationOverlay(() => input)
      $effect(() => {
        shown = overlay.current
      })
    }).unmount

    act(() => useZoomStore.setState({ pixelsPerSecond: 200 }))
    act(() => {
      isSlipping = true
    })

    expect(shown).toMatchObject({ mode: 'slip', edgePositionsPx: [200, 600] })
  })
})
