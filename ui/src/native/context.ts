// SPDX-License-Identifier: MIT

import type { BinaryResult, Editor } from '@embeddablecut/sdk'

/** What a group of native-page methods works with. */
export interface NativeContext {
  editor: Editor
  /** Sends an event to the shell. */
  emit(event: string, payload: unknown): void
  /** Hands bytes to the shell's loopback sink and names them (`ref`). */
  upload(blob: Blob, fileName?: string): Promise<BinaryResult>
}

/**
 * Methods one area of the native UI adds to the bridge, by name
 * (`<area>.<verb>`). Each area keeps its own file, so they grow apart.
 */
export type NativeMethods = (context: NativeContext) => Record<string, (params: unknown) => unknown>
