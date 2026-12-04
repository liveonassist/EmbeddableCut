// SPDX-License-Identifier: MIT

/**
 * The source tree the architecture checks walk: `engine/src` and `ui/src`,
 * which share one module space. `@/` resolves against the UI's tree first,
 * then the engine's, as the UI's Vite config and tsconfig resolve it, and a
 * module path lives in only one of them.
 *
 * A file's module id is its path in that space, `src/<path>`: the rules
 * (layers, features, deps/ seams) are about where a module sits in it,
 * whichever tree holds it. Findings name the file by its path in the repo.
 */

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const SOURCE_ROOTS = ['ui/src', 'engine/src'].map((root) => path.join(ROOT_DIR, root))

// The editor UI is Svelte; its components import as modules do.
const SOURCE_EXTENSIONS = new Set(['.ts', '.tsx', '.svelte'])
const RESOLVE_EXTENSIONS = ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs']

const IMPORT_EXPORT_SPEC_REGEX =
  /\b(?:import|export)\s+(?:type\s+)?(?:[\s\S]*?\s+from\s+)?["']([^"']+)["']/g
const DYNAMIC_IMPORT_SPEC_REGEX = /\bimport\s*\(\s*["']([^"']+)["']\s*\)/g

export function normalizePath(filePath) {
  return filePath.split(path.sep).join('/')
}

export function stripQueryAndHash(specifier) {
  const [withoutHash] = specifier.split('#')
  const [withoutQuery] = withoutHash.split('?')
  return withoutQuery
}

function collectFrom(dirPath, out) {
  for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
    const absolutePath = path.join(dirPath, entry.name)
    if (entry.isDirectory()) collectFrom(absolutePath, out)
    else if (entry.isFile() && SOURCE_EXTENSIONS.has(path.extname(entry.name))) {
      out.push(absolutePath)
    }
  }
  return out
}

/** Every source file under `src/<subdir>` in either tree. */
export function collectSourceFiles(subdir = '') {
  const out = []
  for (const root of SOURCE_ROOTS) {
    const dir = path.join(root, subdir)
    if (fs.existsSync(dir)) collectFrom(dir, out)
  }
  return out
}

/**
 * `src/<path>`: where the file sits in the shared module space. A file outside
 * both trees keeps its repo path, which no rule about `src/` matches.
 */
export function moduleId(absolutePath) {
  const root = SOURCE_ROOTS.find((candidate) => absolutePath.startsWith(candidate + path.sep))
  return root
    ? `src/${normalizePath(path.relative(root, absolutePath))}`
    : displayPath(absolutePath)
}

/** The file's path from the repo root, for findings. */
export function displayPath(absolutePath) {
  return normalizePath(path.relative(ROOT_DIR, absolutePath))
}

function firstFile(basePath) {
  const candidates = [
    basePath,
    ...RESOLVE_EXTENSIONS.map((ext) => `${basePath}${ext}`),
    ...RESOLVE_EXTENSIONS.map((ext) => path.join(basePath, `index${ext}`)),
  ]
  return candidates.find((candidate) => fs.existsSync(candidate) && fs.statSync(candidate).isFile())
}

export function resolveRelativeSpecifier(fromFile, rawSpecifier) {
  return (
    firstFile(path.resolve(path.dirname(fromFile), stripQueryAndHash(rawSpecifier))) ?? null
  )
}

/** Resolves a relative or `@/` specifier to a file, or null for a package or a miss. */
export function resolveImportTarget(fromFile, rawSpecifier) {
  const specifier = stripQueryAndHash(rawSpecifier)
  if (specifier.startsWith('.')) return resolveRelativeSpecifier(fromFile, specifier)
  if (!specifier.startsWith('@/')) return null
  for (const root of SOURCE_ROOTS) {
    const found = firstFile(path.join(root, specifier.slice(2)))
    if (found) return found
  }
  return null
}

export function collectSpecifiers(fileContent) {
  const specifiers = new Set()
  for (const regex of [IMPORT_EXPORT_SPEC_REGEX, DYNAMIC_IMPORT_SPEC_REGEX]) {
    regex.lastIndex = 0
    let match
    while ((match = regex.exec(fileContent)) !== null) {
      specifiers.add(match[1])
    }
  }
  return [...specifiers]
}
