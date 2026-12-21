// SPDX-License-Identifier: MIT
// @vitest-environment jsdom

import { fireEvent, screen } from '@testing-library/svelte'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vite-plus/test'
import { resolveGpuSelection } from '@/infrastructure/gpu-shared/gpu-adapter-choice'
import { mountApp, type MountedApp } from './mount-app'

let mounted: MountedApp | null = null
// Routes load their pages lazily; under a full parallel run, transforming them takes seconds.
const ROUTE_LOAD = { timeout: 10_000 }

beforeAll(() => {
  // jsdom has no constructable stylesheets.
  if (!('replaceSync' in CSSStyleSheet.prototype)) {
    Object.assign(CSSStyleSheet.prototype, { replaceSync() {} })
  }
  window.scrollTo = () => {}
})

afterEach(async () => {
  await mounted?.unmount()
  mounted = null
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
  window.history.replaceState(null, '', '/')
})

describe('mountApp', () => {
  it('renders the landing page without a workspace, and routes to the docs from it', async () => {
    const target = document.createElement('div')
    document.body.append(target)
    window.history.replaceState(null, '', '/')

    mounted = await mountApp(target)

    expect(target.querySelector('.ec-root')?.getAttribute('data-theme')).toBe('dark')
    expect(await screen.findByRole('heading', { level: 1 }, ROUTE_LOAD)).toHaveTextContent(
      'Edit videos. In your browser.',
    )

    const [docsLink] = await screen.findAllByRole('link', { name: 'Docs' })
    await fireEvent.click(docsLink!)

    expect(
      await screen.findByRole('heading', { name: 'User Guide' }, ROUTE_LOAD),
    ).toBeInTheDocument()
    expect(window.location.pathname).toBe('/docs')
  }, 30_000)

  it('asks which GPU to use once there are two, on whichever page is open', async () => {
    vi.stubGlobal('navigator', {
      ...window.navigator,
      gpu: {
        requestAdapter: async (options?: GPURequestAdapterOptions) => ({
          info: { vendor: options?.powerPreference === 'low-power' ? 'intel' : 'nvidia' },
        }),
      },
    })
    const target = document.createElement('div')
    document.body.append(target)
    mounted = await mountApp(target)
    expect(screen.queryByRole('alertdialog')).toBeNull()

    await resolveGpuSelection()

    expect(await screen.findByRole('alertdialog', {}, ROUTE_LOAD)).toBeInTheDocument()
    expect(screen.getByTestId('gpu-choice-low-power')).toBeInTheDocument()
    await fireEvent.click(screen.getByTestId('gpu-choice-high-performance'))
    await vi.waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
  }, 30_000)

  it('removes everything it mounted on unmount', async () => {
    const target = document.createElement('div')
    document.body.append(target)
    window.history.replaceState(null, '', '/docs/getting-started')

    const app = await mountApp(target)
    expect(
      await screen.findByRole('heading', { name: 'Getting Started' }, ROUTE_LOAD),
    ).toBeInTheDocument()

    await app.unmount()
    expect(target.querySelector('.ec-root')).toBeNull()
    expect(target.querySelector('.ec-portal')).toBeNull()
  }, 20_000)
})
