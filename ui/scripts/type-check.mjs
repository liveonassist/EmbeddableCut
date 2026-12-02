// SPDX-License-Identifier: MIT
//
// Type-checks the UI twice, concurrently so the second costs no time:
//
//   - svelte-check over everything (scripts/svelte-check.mjs);
//   - tsc over `tsconfig.types.json` without emitting, which reports the
//     declaration errors (TS4094 and kin) only `build:kit`'s emit would
//     otherwise hit, for the UI's, SDK's and engine's public types alike.
//
// tsc's output is held until svelte-check's ends, so the two don't interleave.

import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const uiDir = fileURLToPath(new URL('..', import.meta.url))
const tsc = createRequire(import.meta.url).resolve('typescript6/bin/tsc')

function run(args, { buffer = false } = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, args, {
      cwd: uiDir,
      stdio: buffer ? ['ignore', 'pipe', 'pipe'] : 'inherit',
    })
    let output = ''
    if (buffer) {
      child.stdout.on('data', (chunk) => (output += chunk))
      child.stderr.on('data', (chunk) => (output += chunk))
    }
    child.on('close', (code) => resolve({ code: code ?? 1, output }))
  })
}

const declarations = run([tsc, '-p', 'tsconfig.types.json', '--noEmit'], { buffer: true })
const svelte = await run(['scripts/svelte-check.mjs', ...process.argv.slice(2)])
const decl = await declarations

if (decl.code !== 0) {
  process.stderr.write(`\nDeclaration check (tsconfig.types.json) failed:\n${decl.output}`)
}
process.exitCode = svelte.code || decl.code
