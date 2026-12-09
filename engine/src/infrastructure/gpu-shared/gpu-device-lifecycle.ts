// SPDX-License-Identifier: MIT

/**
 * When the page's shared WebGPU device goes away and when a new one is ready.
 *
 * Everything built on a device (pipelines, textures, configured canvases) dies
 * with it, whether the GPU was reset, its driver crashed, or the editor moved to
 * another GPU. Holders compare `getGpuDeviceGeneration()` with the one they
 * built on and rebuild lazily, or listen here to drop their resources at once.
 */

export type GpuDeviceGoneCause =
  /** The browser or driver took it (a TDR, a GPU process crash). */
  | 'lost'
  /** The editor let it go: a GPU reset, safe mode, or a move to another GPU. */
  | 'released'

export type GpuDeviceChange =
  | { kind: 'gone'; cause: GpuDeviceGoneCause; generation: number }
  /** A device is ready after one went away: rebuild and redraw. */
  | { kind: 'ready'; generation: number }

type Listener = (change: GpuDeviceChange) => void

let generation = 0
const listeners = new Set<Listener>()

/** Counts devices gone: a holder built on an older generation holds a dead device. */
export function getGpuDeviceGeneration(): number {
  return generation
}

export function onGpuDeviceChange(listener: Listener): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

function emit(change: GpuDeviceChange): void {
  for (const listener of listeners) {
    try {
      listener(change)
    } catch (error) {
      console.error('EmbeddableCut: a GPU device listener threw', error)
    }
  }
}

/** @internal The device owner (`EffectsPipeline`) calls these. */
export function noteGpuDeviceGone(cause: GpuDeviceGoneCause): void {
  generation += 1
  emit({ kind: 'gone', cause, generation })
}

/** @internal */
export function noteGpuDeviceReady(): void {
  emit({ kind: 'ready', generation })
}
