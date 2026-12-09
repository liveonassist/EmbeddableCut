// SPDX-License-Identifier: MIT

// Firefox end-to-end: renders through the headless harness in stock Firefox,
// driven over WebDriver BiDi, and probes what comes out (`lib/harness-e2e.mjs`
// has the cases). WebGPU is forced on: release Firefox enables it on Windows
// and Apple Silicon only. EMBEDDABLECUT_FIREFOX_WEBGPU=default leaves it off,
// and checks GPU effects are skipped on request instead.
//
// Usage: node render/firefox-e2e.mjs   (requires dist/, ffmpeg and Firefox;
// EMBEDDABLECUT_FIREFOX_PATH names the binary)

import { launchFirefox } from './lib/firefox-bidi.mjs'
import { runHarnessE2e } from './lib/harness-e2e.mjs'

await runHarnessE2e({
  label: 'Firefox',
  // EMBEDDABLECUT_FIREFOX_WEBGPU=default keeps release Firefox's own setting,
  // which is WebGPU off on Linux: everything but the GPU effect still renders.
  launch: () =>
    launchFirefox({
      prefs:
        process.env.EMBEDDABLECUT_FIREFOX_WEBGPU === 'default' ? {} : { 'dom.webgpu.enabled': true },
    }),
  ignoredErrors: [/garbage collected without first being closed/],
})
