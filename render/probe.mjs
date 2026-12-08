// Probe: does headless Chrome expose WebGPU + WebCodecs encoders we need?
// Run: node render/probe.mjs              (headless)
//      node render/probe.mjs --head       (headed, for comparison)
//      node render/probe.mjs --json out.json
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { chromium } from 'playwright'
import { chromeLaunchArgs, chromeLaunchTarget, parseArgs } from './lib/cli.mjs'

const args = parseArgs(process.argv.slice(2))
const HEADED = args.head === true
const JSON_OUT = typeof args.json === 'string' ? args.json : null

const probeInPage = async () => {
  const out = {}

  out.browser = {
    userAgent: typeof navigator !== 'undefined' ? navigator.userAgent : '',
  }

  // OffscreenCanvas + 2D
  out.offscreenCanvas = typeof OffscreenCanvas !== 'undefined'
  out.offlineAudioContext = typeof OfflineAudioContext !== 'undefined'

  // WebGPU
  if (typeof navigator !== 'undefined' && navigator.gpu) {
    try {
      const adapter = await navigator.gpu.requestAdapter()
      if (adapter) {
        const info = adapter.info || (await adapter.requestAdapterInfo?.()) || {}
        const device = await adapter.requestDevice()
        const name = `${info.vendor ?? ''} ${info.architecture ?? ''} ${info.description ?? ''}`
        const software =
          Boolean(info.isFallbackAdapter) ||
          /swiftshader|llvmpipe|lavapipe|software rasterizer|microsoft basic render driver|\bwarp\b|angle.*microsoft/i.test(
            name,
          )
        out.webgpu = {
          ok: !!device,
          software,
          vendor: info.vendor ?? '',
          architecture: info.architecture ?? '',
          description: info.description ?? '',
          limits: device?.limits
            ? {
                maxTextureDimension2D: device.limits.maxTextureDimension2D,
                maxBufferSize: device.limits.maxBufferSize,
              }
            : null,
        }
        device?.destroy?.()
      } else {
        out.webgpu = { ok: false, reason: 'requestAdapter() returned null' }
      }
    } catch (e) {
      out.webgpu = { ok: false, reason: String(e) }
    }
  } else {
    out.webgpu = { ok: false, reason: 'navigator.gpu undefined' }
  }

  // WebCodecs video encoders & decoders
  const codecConfigs = {
    'h264-L3.0': { codec: 'avc1.42E01E' },
    'h264-baseline-L4.0': { codec: 'avc1.42E028' },
    'h264-main-L4.0': { codec: 'avc1.4D4028' },
    'h264-high-L4.0': { codec: 'avc1.640028' },
    hevc: { codec: 'hvc1.1.6.L93.B0' },
    vp9: { codec: 'vp09.00.10.08' },
    av1: { codec: 'av01.0.04M.08' },
  }
  out.videoEncode = {}
  if (typeof VideoEncoder !== 'undefined') {
    for (const [name, cfg] of Object.entries(codecConfigs)) {
      try {
        const support = await VideoEncoder.isConfigSupported({
          ...cfg,
          width: 1920,
          height: 1080,
          bitrate: 5_000_000,
          framerate: 30,
        })
        out.videoEncode[name] = !!support.supported
      } catch (e) {
        out.videoEncode[name] = `error: ${String(e)}`
      }
    }
  } else {
    out.videoEncode = 'VideoEncoder undefined'
  }

  const decodeCodecs = {
    h264: 'avc1.640028',
    hevc: 'hvc1.1.6.L120.90',
    vp9: 'vp09.00.10.08',
    av1: 'av01.0.04M.08',
  }
  out.videoDecode = {}
  if (typeof VideoDecoder !== 'undefined') {
    for (const [name, codec] of Object.entries(decodeCodecs)) {
      try {
        const hw = await VideoDecoder.isConfigSupported({
          codec,
          codedWidth: 1920,
          codedHeight: 1080,
          hardwareAcceleration: 'prefer-hardware',
        })
        const any = await VideoDecoder.isConfigSupported({
          codec,
          codedWidth: 1920,
          codedHeight: 1080,
          hardwareAcceleration: 'no-preference',
        })
        out.videoDecode[name] = {
          preferHardware: !!hw.supported,
          supported: !!any.supported,
        }
      } catch (e) {
        out.videoDecode[name] = `error: ${String(e)}`
      }
    }
  } else {
    out.videoDecode = 'VideoDecoder undefined'
  }

  out.audioEncode = {}
  if (typeof AudioEncoder !== 'undefined') {
    for (const [name, codec] of Object.entries({ aac: 'mp4a.40.2', opus: 'opus' })) {
      try {
        const support = await AudioEncoder.isConfigSupported({
          codec,
          sampleRate: 48000,
          numberOfChannels: 2,
          bitrate: 128_000,
        })
        out.audioEncode[name] = !!support.supported
      } catch (e) {
        out.audioEncode[name] = `error: ${String(e)}`
      }
    }
  } else {
    out.audioEncode = 'AudioEncoder undefined'
  }

  return out
}

const main = async () => {
  const target = chromeLaunchTarget()
  const chrome = target.executablePath ?? `channel=${target.channel}`
  console.log(`Launching Chrome (${chrome}, headless=${!HEADED}) ...`)
  const browser = await chromium.launch({
    ...target,
    headless: !HEADED,
    args: chromeLaunchArgs(),
  })
  try {
    const page = await browser.newPage()
    page.on('console', (m) => console.log('  [page]', m.text()))
    // WebGPU + WebCodecs are [SecureContext]-gated. data: URLs are NOT secure
    // contexts, but localhost is. Fulfill a localhost document via route so we
    // get a secure-context origin without standing up a real server.
    await page.route('**/*', (route) =>
      route.fulfill({ contentType: 'text/html', body: '<title>probe</title>' }),
    )
    await page.goto('http://localhost/')
    const pageResult = await page.evaluate(probeInPage)
    const result = {
      os: {
        platform: process.platform,
        arch: process.arch,
        release: os.release(),
        cpuCount: os.cpus().length,
        totalMemoryGb: Math.round((os.totalmem() / 1e9) * 10) / 10,
      },
      browser: {
        target: chrome,
        userAgent: pageResult.browser?.userAgent ?? '',
      },
      offscreenCanvas: pageResult.offscreenCanvas,
      offlineAudioContext: pageResult.offlineAudioContext,
      webgpu: pageResult.webgpu,
      videoDecode: pageResult.videoDecode,
      videoEncode: pageResult.videoEncode,
      audioEncode: pageResult.audioEncode,
    }
    console.log('  isSecureContext:', await page.evaluate(() => self.isSecureContext))
    console.log('\n=== PROBE RESULT ===')
    const json = JSON.stringify(result, null, 2)
    console.log(json)
    if (JSON_OUT) {
      fs.mkdirSync(path.dirname(path.resolve(JSON_OUT)), { recursive: true })
      fs.writeFileSync(JSON_OUT, `${json}\n`)
      console.log(`Wrote probe JSON to ${JSON_OUT}`)
    }
  } finally {
    await browser.close()
  }
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
