import { create } from '@/shared/state/bound-store'

interface DebugState {
  /** Show debug overlay on video clips */
  showVideoDebugOverlay: boolean
  setShowVideoDebugOverlay: (show: boolean) => void
  toggleVideoDebugOverlay: () => void
  /** Show preview performance diagnostics panel */
  showPreviewPerfPanel: boolean
  setShowPreviewPerfPanel: (show: boolean) => void
  togglePreviewPerfPanel: () => void
  /** Debug panel open state */
  debugPanelOpen: boolean
  setDebugPanelOpen: (open: boolean) => void
  toggleDebugPanel: () => void
}

/**
 * Debug store for runtime diagnostics and dev-only overlays.
 * `showPreviewPerfPanel` works in both dev and production builds (Alt+Shift+P)
 * so users and developers can inspect live playback timing anywhere.
 *
 * Note: Safe check for import.meta.env to support both Vite (client) and
 * webpack (Composition server-side rendering) bundlers
 */
const isDev =
  typeof import.meta !== 'undefined' &&
  typeof import.meta.env !== 'undefined' &&
  import.meta.env.DEV

export const useDebugStore = create<DebugState>((set) => ({
  showVideoDebugOverlay: false,
  setShowVideoDebugOverlay: isDev ? (show) => set({ showVideoDebugOverlay: show }) : () => {},
  toggleVideoDebugOverlay: isDev
    ? () => set((s) => ({ showVideoDebugOverlay: !s.showVideoDebugOverlay }))
    : () => {},
  showPreviewPerfPanel: false,
  setShowPreviewPerfPanel: (show) => set({ showPreviewPerfPanel: show }),
  togglePreviewPerfPanel: () => set((s) => ({ showPreviewPerfPanel: !s.showPreviewPerfPanel })),
  debugPanelOpen: false,
  setDebugPanelOpen: isDev ? (open) => set({ debugPanelOpen: open }) : () => {},
  toggleDebugPanel: isDev ? () => set((s) => ({ debugPanelOpen: !s.debugPanelOpen })) : () => {},
}))
