// SPDX-License-Identifier: MIT
// @vitest-environment node

import { describe, expect, it } from 'vite-plus/test'
import { readBundle, writeBundle } from './bundle'

describe('writeBundle', () => {
  it("records each entry's CRC-32, which a reader checks the bytes against", async () => {
    // The document's JSON is "123456789", CRC-32's check value.
    const bundle = await writeBundle({ document: 123456789, media: new Map() })
    const view = new DataView(await bundle.arrayBuffer())

    expect(view.getUint32(14, true)).toBe(0xcbf43926)
  })
})

describe('readBundle', () => {
  it('opens a bundle written before bundles were ZIP64, as backups are', async () => {
    // writeBundle's classic ZIP: `{ name: 'old' }`, and "old bytes" as the asset `clip`.
    const classic =
      'UEsDBBQAAAgAAAAAIQBkCXSUDgAAAA4AAAANAAAAZG9jdW1lbnQuanNvbnsibmFtZSI6Im9sZCJ9UEsDBBQAAAgAAAAAIQA8NnntCQAAAAkAAAAKAAAAbWVkaWEvY2xpcG9sZCBieXRlc1BLAQIUABQAAAgAAAAAIQBkCXSUDgAAAA4AAAANAAAAAAAAAAAAAAAAAAAAAABkb2N1bWVudC5qc29uUEsBAhQAFAAACAAAAAAhADw2ee0JAAAACQAAAAoAAAAAAAAAAAAAAAAAOQAAAG1lZGlhL2NsaXBQSwUGAAAAAAIAAgBzAAAAagAAAAAA'
    const { document, media } = await readBundle(
      new Blob([Uint8Array.from(atob(classic), (c) => c.charCodeAt(0))]),
    )

    expect(document).toEqual({ name: 'old' })
    expect(await media.get('clip')!.text()).toBe('old bytes')
  })
})
