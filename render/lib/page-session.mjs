import { chromeLaunchTarget } from './cli.mjs'

/**
 * One-shot harness page for CLI drivers (frame/layout/edit): launches Chrome,
 * mirrors page errors to stderr, waits for the engine to become ready, runs
 * `operation(page)` and always tears the browser down. `ignoreConsoleError`
 * filters known-noisy console errors (media probes, favicon) from the mirror.
 */
export async function withHarnessPage(options, operation) {
  const { chromium } = await import('playwright')
  const {
    harnessUrl,
    headless = true,
    launchArgs,
    acceptDownloads = false,
    ignoreConsoleError = () => false,
    extensionUrls = [],
  } = options
  const browser = await chromium.launch({
    ...chromeLaunchTarget(),
    headless,
    ...(launchArgs ? { args: launchArgs } : {}),
  })
  try {
    const context = await browser.newContext(acceptDownloads ? { acceptDownloads: true } : {})
    const page = await context.newPage()
    page.on('pageerror', (e) => console.error('  [pageerror]', e.message))
    page.on('console', (m) => {
      if (m.type() === 'error' && !ignoreConsoleError(m.text())) {
        console.error('  [page:error]', m.text())
      }
    })
    await page.goto(harnessUrl, { waitUntil: 'load', timeout: 60_000 })
    await page.waitForFunction(() => Boolean(window.embeddablecut?.ready), { timeout: 30_000 })
    await installExtensions(page, extensionUrls)
    return await operation(page)
  } finally {
    await browser.close().catch(() => {})
  }
}

/** Installs EmbeddableCut extensions in a ready harness page; returns their ids. */
export async function installExtensions(page, extensionUrls) {
  if (!extensionUrls?.length) return []
  return page.evaluate((urls) => window.embeddablecut.installExtensions(urls), extensionUrls)
}

/**
 * The engine's WebGPU verdict, taken once Chrome's GPU process is up: for about
 * a second after launch `requestAdapter()` returns null even on a GPU host, and
 * a verdict taken then sticks for the page. Renders call it first for the same
 * reason; it waits once per page.
 */
export function probeGpu(page, { readyTimeoutMs = 3_000 } = {}) {
  let verdict = gpuVerdicts.get(page)
  if (verdict) return verdict
  verdict = page
    .evaluate(async (timeoutMs) => {
      if (navigator.gpu) {
        const deadline = performance.now() + timeoutMs
        while (!(await navigator.gpu.requestAdapter()) && performance.now() < deadline)
          await new Promise((resolve) => setTimeout(resolve, 100))
      }
      return window.embeddablecut.gpu()
    }, readyTimeoutMs)
    .catch(() => ({ available: false }))
  gpuVerdicts.set(page, verdict)
  return verdict
}
const gpuVerdicts = new WeakMap()
