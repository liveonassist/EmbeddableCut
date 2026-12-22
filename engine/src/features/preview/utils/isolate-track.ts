// SPDX-License-Identifier: MIT

import type { CompositionInputProps } from '@/types/export'

/**
 * The composition with one track showing, over transparency. The others stay
 * in it, hidden, since its clips can take their position from theirs.
 */
export function isolateTrack(input: CompositionInputProps, trackId: string): CompositionInputProps {
  return {
    ...input,
    backgroundColor: '#00000000',
    tracks: input.tracks.map((track) => ({
      ...track,
      solo: false,
      visible: track.id === trackId,
    })),
  }
}
