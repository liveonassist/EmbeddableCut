// @vitest-environment jsdom

import { afterEach, expect, it } from 'vite-plus/test'
import { getNetworkScheduler } from '@embeddablecut/engine/infrastructure/remote-media/network-scheduler'
import { createEditor, type Editor } from './editor'
import { EditorError } from './errors'

let editor: Editor | null = null

afterEach(() => {
  editor?.dispose()
  editor = null
})

const filmstrip = (mediaId: string) => ({ read: { purpose: 'filmstrip' as const }, mediaId })
const priorityOf = (claim: ReturnType<typeof filmstrip>) => getNetworkScheduler().priorityOf(claim)

it('ranks reads by the host’s rules, the latest first, until they or the editor go', async () => {
  editor = await createEditor({
    workspace: 'none',
    network: { priorities: { filmstrip: 'normal' } },
  })
  expect(priorityOf(filmstrip('a'))).toBe('normal')

  const release = editor.network.prioritize({ media: 'a', purpose: 'filmstrip' }, 'interactive')
  expect(priorityOf(filmstrip('a'))).toBe('interactive')
  expect(priorityOf(filmstrip('b'))).toBe('normal')
  release()
  expect(priorityOf(filmstrip('a'))).toBe('normal')

  editor.network.prioritize({ media: ['b'] }, 'playback')
  editor.dispose()
  editor = null
  expect(priorityOf(filmstrip('b'))).toBe('background')
})

it('refuses a priority or purpose it doesn’t know', async () => {
  editor = await createEditor({ workspace: 'none' })
  const refusal = (run: () => unknown) => {
    try {
      run()
    } catch (error) {
      return error instanceof EditorError ? error.code : error
    }
  }
  expect(refusal(() => editor!.network.prioritize({}, 'high' as never))).toBe(
    'NETWORK_RULE_INVALID',
  )
  expect(
    refusal(() => editor!.network.prioritize({ purpose: 'thumbnails' as never }, 'background')),
  ).toBe('NETWORK_RULE_INVALID')
})
