// SPDX-License-Identifier: MIT

import { untrack } from 'svelte'

import type { PreviewClipAudioGraph } from '@/runtime/composition-runtime/utils/preview-audio-graph'

const routedOutputs = new WeakMap<PreviewClipAudioGraph, GainNode>()

// Pooled media elements keep their graph when they move between tracks.
// The volume is read untracked, so a caller's effect doesn't re-run on every change.
export function routePreviewOutput(
  graph: PreviewClipAudioGraph,
  bus: GainNode | undefined,
  volume: () => number,
) {
  if (routedOutputs.get(graph) === bus) return
  graph.outputGainNode.disconnect()
  // Moving the monitor gain between the clip and the bus must be atomic.
  // Ramping from the old pre-monitor gain could briefly unmute a bypassed clip.
  const param = graph.outputGainNode.gain
  param.cancelScheduledValues(graph.context.currentTime)
  param.setValueAtTime(untrack(volume), graph.context.currentTime)
  graph.outputGainNode.connect(bus ?? graph.context.destination)
  if (bus) routedOutputs.set(graph, bus)
  else routedOutputs.delete(graph)
}
