import { afterEach, describe, expect, it } from 'vite-plus/test'
import {
  clearDomVideoElementRegistry,
  getBestDomVideoElementForItem,
  registerDomVideoElement,
  unregisterDomVideoElement,
} from './dom-video-element-registry'

function createConnectedVideo({
  readyState,
  videoWidth,
  currentTime = 0,
}: {
  readyState: number
  videoWidth: number
  currentTime?: number
}): HTMLVideoElement {
  const element = document.createElement('video')
  Object.defineProperty(element, 'readyState', {
    configurable: true,
    get: () => readyState,
  })
  Object.defineProperty(element, 'videoWidth', {
    configurable: true,
    get: () => videoWidth,
  })
  Object.defineProperty(element, 'currentTime', {
    configurable: true,
    get: () => currentTime,
  })
  document.body.appendChild(element)
  return element
}

describe('dom-video-element-registry', () => {
  afterEach(() => {
    clearDomVideoElementRegistry()
    document.body.innerHTML = ''
  })

  it('returns the best-ready connected element for an item id', () => {
    const lowReady = createConnectedVideo({ readyState: 2, videoWidth: 1920 })
    const highReady = createConnectedVideo({ readyState: 4, videoWidth: 1920 })

    registerDomVideoElement('clip-1', lowReady)
    registerDomVideoElement('clip-1', highReady)

    expect(getBestDomVideoElementForItem('clip-1')).toBe(highReady)
  })

  it("returns the element nearest a source time among one item's placements", () => {
    const later = createConnectedVideo({ readyState: 4, videoWidth: 1920, currentTime: 8 })
    const nearest = createConnectedVideo({ readyState: 2, videoWidth: 1920, currentTime: 3 })
    registerDomVideoElement('clip-1', later)
    registerDomVideoElement('clip-1', nearest)

    expect(getBestDomVideoElementForItem('clip-1', 3.02)).toBe(nearest)
    expect(getBestDomVideoElementForItem('clip-1', 7.5)).toBe(later)
  })

  it('ignores disconnected elements and prunes stale entries', () => {
    const stale = createConnectedVideo({ readyState: 4, videoWidth: 1920 })
    registerDomVideoElement('clip-1', stale)
    stale.remove()

    expect(getBestDomVideoElementForItem('clip-1')).toBeNull()
    expect(getBestDomVideoElementForItem('clip-1')).toBeNull()
  })

  it('removes elements from the item registry on unregister', () => {
    const element = createConnectedVideo({ readyState: 4, videoWidth: 1920 })
    registerDomVideoElement('clip-1', element)

    unregisterDomVideoElement('clip-1', element)

    expect(getBestDomVideoElementForItem('clip-1')).toBeNull()
  })
})
