// SPDX-License-Identifier: MIT

/**
 * Drives Playwright's WebKit, the nearest thing to Safari off Apple hardware:
 * on Linux it is WPE WebKit with Playwright's patches, decoding and encoding
 * media through GStreamer. `EMBEDDABLECUT_WEBKIT_PATH` names its launcher
 * (`pw_run.sh`; the dev shell sets it on Linux, with GStreamer's plugins on
 * its path), else Playwright's own download (`npx playwright install webkit`).
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { webkit } from 'playwright'

const PAGE_TIMEOUT_MS = 30_000

async function openInitialPage(context) {
  const existing = context.pages()[0]
  if (existing) return existing
  let timer
  try {
    return await Promise.race([
      context.newPage(),
      new Promise((_, reject) => {
        timer = setTimeout(
          () =>
            reject(
              new Error(
                `WebKit did not open a page within ${PAGE_TIMEOUT_MS / 1000}s (WPEWebProcess may have aborted on EGL/sandbox init)`,
              ),
            ),
          PAGE_TIMEOUT_MS,
        )
      }),
    ])
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Launches WebKit and returns a session on one page. A plain context is
 * ephemeral, like a private window, and WebKit refuses private storage (OPFS)
 * there; `persistent` gives it a throwaway profile on disk instead.
 */
export async function launchWebKit({ headless = true, persistent = false, viewport } = {}) {
  const options = {
    executablePath: process.env.EMBEDDABLECUT_WEBKIT_PATH || undefined,
    headless,
  }
  let profile = null
  let browser = null
  let context
  if (persistent) {
    profile = fs.mkdtempSync(path.join(os.tmpdir(), 'embeddablecut-webkit-'))
    context = await webkit.launchPersistentContext(profile, { ...options, viewport })
  } else {
    browser = await webkit.launch(options)
    context = await browser.newContext({ viewport })
  }
  let page
  try {
    page = await openInitialPage(context)
  } catch (error) {
    await (browser ?? context).close().catch(() => {})
    if (profile)
      fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
    throw error
  }
  const consoleListeners = new Set()
  const emit = (entry) => {
    for (const listener of consoleListeners) listener(entry)
  }
  page.on('console', (message) =>
    emit({ level: message.type(), text: message.text(), url: message.location().url }),
  )
  page.on('pageerror', (error) => emit({ level: 'error', text: String(error?.stack ?? error) }))

  return {
    browserVersion: (browser ?? context.browser())?.version() ?? 'unknown',
    page,
    onConsole(listener) {
      consoleListeners.add(listener)
      return () => consoleListeners.delete(listener)
    },
    async goto(url) {
      await page.goto(url, { waitUntil: 'load' })
    },
    /** Evaluates an expression in the page, awaiting a promise; returns its JSON value. */
    async evaluate(expression) {
      const json = await page.evaluate(`(async () => JSON.stringify(await (${expression})))()`)
      return json === undefined ? undefined : JSON.parse(json)
    },
    async close() {
      await (browser ?? context).close().catch(() => {})
      if (profile) fs.rmSync(profile, { recursive: true, force: true })
    },
  }
}
