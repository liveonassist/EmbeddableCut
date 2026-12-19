// SPDX-License-Identifier: MIT
// @vitest-environment node

import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test'
import type { CommittedPreviewSnapshotState } from './preview-display-canvas'
import { createPreviewPresentationGate } from './preview-presentation-gate'

type FakeCanvas = {
  width: number
  height: number
  draws: number
  getContext: () => unknown
}

function createFakeCanvas(width: number, height: number): FakeCanvas {
  const canvas: FakeCanvas = {
    width,
    height,
    draws: 0,
    getContext: () => ({
      canvas,
      clearRect: () => {},
      drawImage: () => {
        canvas.draws += 1
      },
      getImageData: () => ({ data: new Uint8ClampedArray([255, 255, 255, 255]) }),
    }),
  }
  return canvas
}

describe('createPreviewPresentationGate', () => {
  beforeEach(() => {
    vi.stubGlobal('OffscreenCanvas', function OffscreenCanvas(width: number, height: number) {
      return createFakeCanvas(width, height)
    } as unknown as typeof OffscreenCanvas)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('takes the committed snapshot after a live edit, not on every frame it presents', () => {
    const display = createFakeCanvas(642, 362)
    const source = createFakeCanvas(640, 360)
    const committed: CommittedPreviewSnapshotState = {
      canvas: null,
      frame: 24,
      guardFrame: null,
      guardUntilMs: 0,
    }
    let displayedFrame: number | null = 24
    let liveEditing = true
    const gate = createPreviewPresentationGate({
      getDisplayCanvas: () => display as unknown as HTMLCanvasElement,
      getRenderSize: () => ({ width: 640, height: 360 }),
      getDisplayedFrame: () => displayedFrame,
      getPlaybackState: () => ({ currentFrame: 24, previewFrame: null, isPlaying: false }),
      isDisplayVisible: () => true,
      getCommittedSnapshot: () => committed,
      getOffscreenCanvas: () => source as unknown as OffscreenCanvas,
      discardOffscreenRender: () => {},
      getPausedTransportHold: () => ({ heldFrame: null, holdUntilMs: 0 }),
      getTransportSettlingUntilMs: () => 0,
      setDisplayedFrame: (frame) => {
        displayedFrame = frame
      },
      recordPresentation: () => {},
      settleActiveRenderTarget: () => {},
      markColdStartVisibleFrame: () => {},
      isLiveEditing: () => liveEditing,
    })

    for (let move = 0; move < 3; move++) gate.drawToDisplay(24)
    expect(committed.canvas).toBeNull()
    expect(committed.frame).toBeNull()

    liveEditing = false
    gate.drawToDisplay(24)
    expect(committed.frame).toBe(24)
    expect(committed.canvas).toMatchObject({ width: 640, height: 360, draws: 1 })
  })
})
