// SPDX-License-Identifier: MIT

import assert from 'node:assert/strict'
import { afterEach, describe, it } from 'node:test'
import { chromeLaunchArgs, chromeLaunchTarget } from './lib/cli.mjs'

const savedEnv = {
  EMBEDDABLECUT_CHROME_PATH: process.env.EMBEDDABLECUT_CHROME_PATH,
  EMBEDDABLECUT_CHROME_CHANNEL: process.env.EMBEDDABLECUT_CHROME_CHANNEL,
  EMBEDDABLECUT_CHROME_ARGS: process.env.EMBEDDABLECUT_CHROME_ARGS,
  EMBEDDABLECUT_CHROME_ARGS_REPLACE: process.env.EMBEDDABLECUT_CHROME_ARGS_REPLACE,
}

afterEach(() => {
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
})

describe('chromeLaunchTarget', () => {
  it('defaults to chrome channel and respects EMBEDDABLECUT_CHROME_CHANNEL', () => {
    delete process.env.EMBEDDABLECUT_CHROME_PATH
    delete process.env.EMBEDDABLECUT_CHROME_CHANNEL
    assert.deepEqual(chromeLaunchTarget(), { channel: 'chrome' })

    process.env.EMBEDDABLECUT_CHROME_CHANNEL = 'msedge'
    assert.deepEqual(chromeLaunchTarget(), { channel: 'msedge' })

    process.env.EMBEDDABLECUT_CHROME_PATH = '/opt/chrome/chrome'
    assert.deepEqual(chromeLaunchTarget(), { executablePath: '/opt/chrome/chrome' })
  })
})

describe('chromeLaunchArgs', () => {
  it('passes Vulkan only on linux and selects platform ANGLE backends', () => {
    delete process.env.EMBEDDABLECUT_CHROME_ARGS
    delete process.env.EMBEDDABLECUT_CHROME_ARGS_REPLACE

    const linux = chromeLaunchArgs('linux')
    assert.ok(linux.includes('--enable-features=Vulkan'))
    assert.ok(linux.includes('--use-angle=vulkan'))

    const win = chromeLaunchArgs('win32')
    assert.equal(win.includes('--enable-features=Vulkan'), false)
    assert.ok(win.includes('--use-angle=d3d11'))

    const mac = chromeLaunchArgs('darwin')
    assert.equal(mac.includes('--enable-features=Vulkan'), false)
    assert.ok(mac.includes('--use-angle=metal'))
  })
})
