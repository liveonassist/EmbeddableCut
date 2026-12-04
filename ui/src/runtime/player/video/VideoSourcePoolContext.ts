// SPDX-License-Identifier: MIT

/**
 * The VideoSourcePool components acquire and release video elements from.
 * Every player shares the global pool: nothing provides one of its own.
 */

import type { VideoSourcePool } from '@/runtime/player/video/VideoSourcePool'
import { getGlobalVideoSourcePool } from '@/runtime/player/video/VideoSourcePool'

export function useVideoSourcePool(): VideoSourcePool {
  return getGlobalVideoSourcePool()
}
