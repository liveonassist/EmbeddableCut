// SPDX-License-Identifier: MIT

// WebKit end-to-end: renders through the headless harness in Playwright's
// WebKit and probes what comes out (`lib/harness-e2e.mjs` has the cases). On
// Linux that is WPE WebKit, with no WebGPU: the GPU cases skip there, and run
// wherever the build has an adapter.
//
// Usage: node render/webkit-e2e.mjs   (requires dist/, ffmpeg and WebKit;
// EMBEDDABLECUT_WEBKIT_PATH names its launcher)

import { runHarnessE2e } from './lib/harness-e2e.mjs'
import { launchWebKit } from './lib/webkit.mjs'

await runHarnessE2e({ label: 'WebKit', launch: () => launchWebKit() })
