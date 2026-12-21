// SPDX-License-Identifier: MIT
// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'
import { asHandle, createRoot, readFileText } from './__tests__/in-memory-handle'
import { bootstrapWorkspace } from './bootstrap'
import { writeBlob } from './fs-primitives'

afterEach(() => {
  vi.useRealTimers()
})

describe('bootstrapWorkspace', () => {
  it('sweeps stranded .tmp files after opening, but none a write may still use', async () => {
    vi.useFakeTimers({ now: 0 })
    const root = createRoot()
    const handle = asHandle(root)
    await writeBlob(handle, ['projects', 'p1', 'project.json.tmp'], 'stranded')
    await writeBlob(handle, ['projects', 'p1', 'project.json'], 'saved')
    await writeBlob(handle, ['notes.tmp'], 'the user’s own')

    vi.setSystemTime(2 * 60 * 60 * 1000)
    await writeBlob(handle, ['media', 'm1', 'metadata.json.tmp'], 'being written')
    await bootstrapWorkspace(handle)
    expect(await readFileText(root, 'projects', 'p1', 'project.json.tmp')).toBe('stranded')

    await vi.runAllTimersAsync()
    expect(await readFileText(root, 'projects', 'p1', 'project.json.tmp')).toBeNull()
    expect(await readFileText(root, 'projects', 'p1', 'project.json')).toBe('saved')
    expect(await readFileText(root, 'media', 'm1', 'metadata.json.tmp')).toBe('being written')
    expect(await readFileText(root, 'notes.tmp')).toBe('the user’s own')
  })
})
