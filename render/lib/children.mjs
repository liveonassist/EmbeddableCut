// SPDX-License-Identifier: MIT

// The ffmpeg processes a render runs end with it. A render cut short by its
// timeout or a crash exits without waiting for them, and an ffmpeg converting
// a long source kept a render node's cores busy for minutes after.
const running = new Set()

process.on('exit', () => {
  for (const child of running) child.kill('SIGKILL')
})

/** Kills `child` when this process exits, if it hasn't ended first; returns it. */
export function endWithProcess(child) {
  running.add(child)
  child.once('exit', () => running.delete(child))
  return child
}

/** `promisify(execFile)`'s promise, its child killed when this process exits. */
export function endingWithProcess(promise) {
  endWithProcess(promise.child)
  return promise
}
