// SPDX-License-Identifier: MIT

/**
 * Runs a frame's tasks in z-order. A task still running after `staggerMs`
 * lets the next one start beside it, up to `maxConcurrent`: a frame waiting on
 * several decodes waits for the slowest rather than their sum, while one whose
 * tasks finish at once runs them one at a time, each drawing in turn. Every
 * task started is settled before this settles; the first failure is rethrown.
 *
 * Resolves whether `shouldStop` left tasks unstarted. Once it has, the frame
 * is incomplete even if `shouldStop` would say otherwise by the end.
 */
export async function runFrameTasks(
  count: number,
  options: { maxConcurrent: number; staggerMs: number; shouldStop: () => boolean },
  run: (index: number) => Promise<void>,
): Promise<boolean> {
  const { maxConcurrent, staggerMs, shouldStop } = options
  const running = new Set<Promise<void>>()
  const failures: unknown[] = []
  let stopped = false
  for (let index = 0; index < count && failures.length === 0; index++) {
    if (shouldStop()) {
      stopped = true
      break
    }
    const task: Promise<void> = run(index)
      .catch((error: unknown) => {
        failures.push(error)
      })
      .finally(() => running.delete(task))
    running.add(task)
    if (running.size >= maxConcurrent) await Promise.race(running)
    else if (staggerMs > 0) await settledOrTimeout(task, staggerMs)
  }
  await Promise.all(running)
  if (failures.length > 0) throw failures[0]
  return stopped
}

function settledOrTimeout(task: Promise<void>, ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms)
    void task.finally(() => {
      clearTimeout(timer)
      resolve()
    })
  })
}

/**
 * A frame's 2D layers, drawn into one canvas in z-order as their tasks finish,
 * in whatever order that is. The task whose layers below are all in may draw
 * itself straight into the canvas (`isNext`, `context`); any other hands its
 * layer to `finish` to be drawn in turn.
 */
export class OrderedCanvasLayers<TLayer> {
  private nextIndex = 0
  private readonly finished = new Map<number, TLayer | null>()

  constructor(
    private readonly content: { get(): { ctx: OffscreenCanvasRenderingContext2D } },
    private readonly draw: (
      index: number,
      layer: TLayer,
      ctx: OffscreenCanvasRenderingContext2D,
    ) => void,
    private readonly discardLayer: (layer: TLayer) => void,
  ) {}

  /** Whether every layer below `index` is drawn, so task `index` may draw into `context()`. */
  isNext(index: number): boolean {
    return index === this.nextIndex
  }

  context(): OffscreenCanvasRenderingContext2D {
    return this.content.get().ctx
  }

  /** Task `index` is done: `layer` to draw in turn, or null when it drew itself or draws nothing. */
  finish(index: number, layer: TLayer | null): void {
    this.finished.set(index, layer)
    while (this.finished.has(this.nextIndex)) {
      const next = this.finished.get(this.nextIndex)!
      this.finished.delete(this.nextIndex)
      if (next) this.draw(this.nextIndex, next, this.context())
      this.nextIndex++
    }
  }

  /** Drops the layers not drawn yet, those of a frame given up. */
  discard(): void {
    for (const layer of this.finished.values()) if (layer) this.discardLayer(layer)
    this.finished.clear()
  }
}
