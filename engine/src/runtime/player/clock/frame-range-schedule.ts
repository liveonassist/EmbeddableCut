// SPDX-License-Identifier: MIT

/**
 * A reader whose answer depends only on which side of a few frame boundaries
 * the playhead is: `frame < boundary` for each of them.
 */
export interface FrameRangeEntry {
  readonly boundaries: readonly number[]
  /** Called when the playhead crossed at least one of this entry's boundaries. */
  notify(): void
}

/**
 * Tells only the entries whose boundaries a frame change crossed, so readers
 * outside their range cost nothing per frame. `frame < b` flips between two
 * frames exactly when `b` lies in `(min, max]`, which a binary search over the
 * sorted boundaries finds without visiting the other entries.
 */
export class FrameRangeSchedule {
  private readonly entries = new Set<FrameRangeEntry>()
  private positions: number[] = []
  private owners: FrameRangeEntry[] = []
  private stale = false

  add(entry: FrameRangeEntry): void {
    this.entries.add(entry)
    this.stale = true
  }

  delete(entry: FrameRangeEntry): void {
    if (this.entries.delete(entry)) this.stale = true
  }

  /** An entry's boundaries changed. */
  invalidate(): void {
    this.stale = true
  }

  advance(previous: number, next: number): void {
    if (previous === next) return
    if (this.stale) this.rebuild()
    const lo = Math.min(previous, next)
    const hi = Math.max(previous, next)
    let notified: Set<FrameRangeEntry> | null = null
    for (let index = upperBound(this.positions, lo); index < this.positions.length; index++) {
      if (this.positions[index]! > hi) break
      const owner = this.owners[index]!
      notified ??= new Set()
      if (notified.has(owner)) continue
      notified.add(owner)
      owner.notify()
    }
  }

  private rebuild(): void {
    const boundaries: Array<{ at: number; owner: FrameRangeEntry }> = []
    for (const owner of this.entries) {
      for (const at of owner.boundaries) {
        if (Number.isFinite(at)) boundaries.push({ at, owner })
      }
    }
    boundaries.sort((a, b) => a.at - b.at)
    this.positions = boundaries.map((boundary) => boundary.at)
    this.owners = boundaries.map((boundary) => boundary.owner)
    this.stale = false
  }
}

/** The first index whose value is greater than `value`. */
function upperBound(sorted: readonly number[], value: number): number {
  let low = 0
  let high = sorted.length
  while (low < high) {
    const mid = (low + high) >>> 1
    if (sorted[mid]! <= value) low = mid + 1
    else high = mid
  }
  return low
}
