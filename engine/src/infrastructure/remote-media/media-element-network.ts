// SPDX-License-Identifier: MIT

import { getObjectUrlSourceMetadata } from '@/infrastructure/browser/object-url-registry'
import { useSystemHealthStore } from '@/shared/state/system-health'
import { getNetworkScheduler, type NetworkPurpose } from './network-scheduler'

const watched = new WeakSet<HTMLMediaElement>()
const SETTLED = ['seeked', 'playing', 'canplay', 'pause', 'emptied', 'error', 'abort']

/**
 * Counts a preview element's buffering of a URL as a read in flight: a seek
 * as the preview's, a stall in playback as playback's. The browser fetches
 * for the element on its own, so the reads the scheduler holds make way for it.
 */
export function watchMediaElementNetwork(element: HTMLMediaElement): void {
  if (watched.has(element)) return
  watched.add(element)
  const demand = (purpose: NetworkPurpose | null) => {
    const src = element.currentSrc || element.src
    const scheduler = getNetworkScheduler()
    if (!purpose || !/^https?:/i.test(src)) {
      scheduler.setMediaDemand(element, null)
      return
    }
    const mediaId = getObjectUrlSourceMetadata(src)?.mediaId
    scheduler.setMediaDemand(element, { read: { purpose }, mediaId })
  }
  element.addEventListener('seeking', () => demand('preview'))
  element.addEventListener('waiting', () => {
    demand(element.seeking ? 'preview' : 'playback')
    useSystemHealthStore.getState().recordBufferingState(true)
  })
  for (const type of SETTLED) {
    element.addEventListener(type, () => {
      demand(element.seeking ? 'preview' : null)
      useSystemHealthStore.getState().recordBufferingState(false)
    })
  }
}
