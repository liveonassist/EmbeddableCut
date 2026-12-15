// SPDX-License-Identifier: MIT

import type { TrackSidechain } from '@/types/timeline'
import moduleUrl from '../worklets/sidechain.worklet.ts?worker&url'

const modules = new WeakMap<AudioContext, Promise<void>>()

async function loadDetector(context: AudioContext) {
  let pending = modules.get(context)
  if (!pending) {
    pending = context.audioWorklet.addModule(moduleUrl)
    modules.set(context, pending)
    pending.catch(() => modules.delete(context))
  }
  await pending
}

interface TrackBus {
  input: GainNode
  output: GainNode
}

interface KeyConnection {
  sources: GainNode[]
  detector: AudioWorkletNode
}

// Each track needs its own worklet input. Connecting two sources to the
// same input would sum them before the detector can check their levels.
function connectKeys(key: KeyConnection, sources: GainNode[]) {
  for (const [i, source] of key.sources.entries()) {
    if (source !== sources[i]) source.disconnect(key.detector, 0, i)
  }
  for (const [i, source] of sources.entries()) {
    if (source !== key.sources[i]) source.connect(key.detector, 0, i)
  }
  key.sources = sources
}

export class PreviewSidechains {
  private readonly master: GainNode
  private readonly buses = new Map<string, TrackBus>()
  private readonly keys = new Map<string, KeyConnection>()
  private revision = 0

  constructor(
    private readonly context: AudioContext,
    private readonly onReduction: (id: string, db: number | null) => void,
  ) {
    this.master = context.createGain()
    this.master.gain.value = 0
    this.master.connect(context.destination)
  }

  setMaster(gain: number) {
    this.master.gain.setTargetAtTime(gain, this.context.currentTime, 0.004)
  }

  reset() {
    for (const { detector } of this.keys.values()) detector.port.postMessage('reset')
  }

  private removeKey(id: string, key: KeyConnection) {
    connectKeys(key, [])
    key.detector.disconnect()
    key.detector.port.onmessage = null
    key.detector.port.postMessage('dispose')
    key.detector.port.close()
    this.keys.delete(id)
    this.onReduction(id, 0)
  }

  update(routes: Map<string, TrackSidechain>) {
    const revision = ++this.revision
    const inputs = new Map<string, GainNode>()
    for (const [target, { sourceTrackIds }] of routes) {
      for (const id of [target, ...sourceTrackIds]) {
        let bus = this.buses.get(id)
        if (!bus) {
          const input = this.context.createGain()
          const output = this.context.createGain()
          input.connect(output).connect(this.master)
          bus = { input, output }
          this.buses.set(id, bus)
        }
        inputs.set(id, bus.input)
      }
    }
    for (const [id, key] of this.keys) {
      const route = routes.get(id)
      if (!route || route.sourceTrackIds.length > key.detector.numberOfInputs) {
        this.removeKey(id, key)
        continue
      }
      connectKeys(
        key,
        route.sourceTrackIds.map((sourceId) => inputs.get(sourceId)!),
      )
      key.detector.port.postMessage(route)
    }
    for (const [id, bus] of this.buses) {
      if (inputs.has(id)) continue
      bus.input.disconnect()
      bus.output.disconnect()
      this.buses.delete(id)
    }
    if (routes.size > this.keys.size) {
      void loadDetector(this.context)
        .then(() => {
          if (this.revision !== revision) return
          for (const [id, settings] of routes) {
            if (this.keys.has(id)) continue
            const detector = new AudioWorkletNode(this.context, 'track-sidechain', {
              // Input count is immutable. Leave room for live edits without
              // restarting the attack on a typical multi-mic mix.
              numberOfInputs: Math.max(4, settings.sourceTrackIds.length),
              outputChannelCount: [1],
              channelCount: 2,
              channelCountMode: 'explicit',
              processorOptions: settings,
            })
            detector.port.onmessage = ({ data }: MessageEvent<number>) => this.onReduction(id, data)
            detector.onprocessorerror = () => this.onReduction(id, null)
            // Key from the dry bus, not the return: A and B can duck each other
            // without creating a feedback loop or depending on connection order.
            const key: KeyConnection = { sources: [], detector }
            connectKeys(
              key,
              settings.sourceTrackIds.map((sourceId) => inputs.get(sourceId)!),
            )
            detector.connect(this.buses.get(id)!.output.gain)
            this.keys.set(id, key)
            this.onReduction(id, 0)
          }
        })
        .catch(() => {
          if (this.revision !== revision) return
          for (const id of routes.keys()) if (!this.keys.has(id)) this.onReduction(id, null)
        })
    }
    return inputs
  }

  dispose() {
    this.update(new Map())
    this.master.disconnect()
  }
}
