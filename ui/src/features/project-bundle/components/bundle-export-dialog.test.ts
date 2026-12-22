// SPDX-License-Identifier: MIT
// @vitest-environment jsdom

import { expect, it, vi } from 'vite-plus/test'
import { render, screen } from '@testing-library/svelte'
import type { ExportResult } from '@/features/project-bundle/types/bundle'
import BundleExportDialog from './bundle-export-dialog.svelte'

const exportProjectBundle = vi.fn<() => Promise<ExportResult>>()

vi.mock('@/features/project-bundle/services/bundle-export-service', () => ({
  exportProjectBundle: () => exportProjectBundle(),
  downloadBundle: vi.fn(),
}))

it('names the files that are missing from the bundle, instead of announcing success', async () => {
  exportProjectBundle.mockResolvedValue({
    filename: 'Recap.embeddablecut.zip',
    size: 1000,
    mediaCount: 3,
    unreadableFiles: ['interview.mov', 'drone.mp4'],
  })

  render(BundleExportDialog, {
    open: true,
    onClose: () => {},
    projectId: 'p1',
    fileHandle: {} as FileSystemFileHandle,
  })

  expect(await screen.findByText(/2 files couldn't be read/)).toBeInTheDocument()
  expect(screen.getByText('interview.mov')).toBeInTheDocument()
  expect(screen.getByText('drone.mp4')).toBeInTheDocument()
  expect(screen.queryByText(/successfully|complete/i)).toBeNull()
})
