// @vitest-environment jsdom

import { afterEach, beforeEach, expect, it, vi } from 'vite-plus/test'
import { resetGpuSelectionForTests } from '@embeddablecut/engine/infrastructure/gpu-shared/gpu-adapter-choice'
import { createEditor, type Editor } from './editor'
import { EditorError } from './errors'
import type { GpuAdapterOption } from './gpu'

let editor: Editor | null = null
const originalGpuDescriptor = Object.getOwnPropertyDescriptor(navigator, 'gpu')

/** A dual-GPU laptop in a browser that honours the power preference. */
function offerTwoGpus() {
  const infos: Record<GPUPowerPreference, Partial<GPUAdapterInfo>> = {
    'low-power': { vendor: 'intel', architecture: 'xe-lpg', device: '', description: '' },
    'high-performance': { vendor: 'nvidia', architecture: 'ada', device: '', description: '' },
  }
  Object.defineProperty(navigator, 'gpu', {
    configurable: true,
    value: {
      requestAdapter: vi.fn(async (options?: GPURequestAdapterOptions) =>
        options?.powerPreference ? ({ info: infos[options.powerPreference] } as GPUAdapter) : null,
      ),
    },
  })
}

beforeEach(() => {
  localStorage.clear()
  resetGpuSelectionForTests()
  offerTwoGpus()
})

afterEach(() => {
  editor?.dispose()
  editor = null
  localStorage.clear()
  if (originalGpuDescriptor) Object.defineProperty(navigator, 'gpu', originalGpuDescriptor)
  else Reflect.deleteProperty(navigator, 'gpu')
})

const settled = () => new Promise((resolve) => setTimeout(resolve, 0))

it("lets a host without the editor UI ask the user, and keeps the user's answer", async () => {
  editor = await createEditor({ workspace: 'none' })
  const offered =
    editor.gpu.status().selection.pending ??
    (await new Promise<GpuAdapterOption[]>((resolve) => editor!.on('gpuChoice', resolve)))
  expect(offered.map((option) => option.preference)).toEqual(['low-power', 'high-performance'])

  editor.gpu.choose('high-performance')
  expect(editor.gpu.status().selection).toMatchObject({
    mode: 'ask',
    preference: 'high-performance',
    pending: null,
    userCanChoose: true,
  })
})

it("takes the host's pick, and puts the default back when the editor goes", async () => {
  const chooser = vi.fn(() => 'low-power' as const)
  editor = await createEditor({ workspace: 'none', gpu: { selection: chooser, advice: false } })
  await settled()
  expect(chooser).toHaveBeenCalledOnce()
  expect(editor.gpu.status().selection).toMatchObject({
    mode: 'host',
    preference: 'low-power',
    advice: false,
  })
  expect(() => editor!.gpu.choose('high-performance')).toThrow(EditorError)

  editor.gpu.select('default')
  expect(editor.gpu.status().selection.preference).toBe('default')

  editor.dispose()
  editor = null
  editor = await createEditor({ workspace: 'none', gpu: { selection: 'high-performance' } })
  expect(editor.gpu.status().selection).toMatchObject({ mode: 'high-performance', advice: true })
})

it('refuses a selection it does not know before installing anything', async () => {
  await expect(
    createEditor({ workspace: 'none', gpu: { selection: 'fastest' as never } }),
  ).rejects.toSatisfy(
    (error) => error instanceof EditorError && error.code === 'GPU_SELECTION_INVALID',
  )
  // Nothing stayed live: another editor starts.
  editor = await createEditor({ workspace: 'none' })
})
