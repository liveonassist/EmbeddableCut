// SPDX-License-Identifier: MIT
// @vitest-environment node

import { expect, it } from 'vite-plus/test'
import { resolveTrackRenderState } from '@/features/preview/deps/composition-runtime'
import type { CompositionInputProps } from '@/types/export'
import { isolateTrack } from './isolate-track'

it('shows only the track asked for, though it is hidden and another is soloed', () => {
  const track = (id: string, flags: object) => ({ id, name: id, order: 0, items: [], ...flags })
  const input = {
    tracks: [track('hidden', { visible: false }), track('soloed', { visible: true, solo: true })],
  } as unknown as CompositionInputProps

  const { visibleTracks } = resolveTrackRenderState(isolateTrack(input, 'hidden').tracks)

  expect(visibleTracks.map(({ id }) => id)).toEqual(['hidden'])
})
