// SPDX-License-Identifier: MIT
//
// The web editor's translations, one merged file per language, for the
// native UI to read by the same keys: engine/src/i18n/locales/<lang>.json
// and its partials/<lang>/*.json, merged as engine/src/i18n/index.ts does.
//
// Usage: node tool/make_strings.mjs   (from flutter/packages/embeddablecut)

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const locales = path.resolve(here, '../../../../engine/src/i18n/locales')
const out = path.resolve(here, '../assets/i18n')

const isObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value)

function deepMerge(target, source) {
  for (const [key, value] of Object.entries(source)) {
    if (isObject(target[key]) && isObject(value)) deepMerge(target[key], value)
    else target[key] = value
  }
}

/** index.ts's normalizePartialSlice: effects.json may hold the slice bare. */
function normalize(file, slice) {
  return file.endsWith('effects.json') && !isObject(slice.effects) ? { effects: slice } : slice
}

fs.rmSync(out, { recursive: true, force: true })
fs.mkdirSync(out, { recursive: true })
const languages = []
for (const file of fs.readdirSync(locales).filter((name) => name.endsWith('.json')).sort()) {
  const language = path.basename(file, '.json')
  const tree = JSON.parse(fs.readFileSync(path.join(locales, file), 'utf8'))
  const partials = path.join(locales, 'partials', language)
  if (fs.existsSync(partials)) {
    for (const partial of fs.readdirSync(partials).filter((name) => name.endsWith('.json')).sort()) {
      deepMerge(tree, normalize(partial, JSON.parse(fs.readFileSync(path.join(partials, partial), 'utf8'))))
    }
  }
  fs.writeFileSync(path.join(out, `${language}.json`), JSON.stringify(tree))
  languages.push(language)
}
fs.writeFileSync(path.join(out, 'languages.json'), JSON.stringify(languages))
console.log(`strings for ${languages.join(', ')}`)
