import type { GpuEffectCategory, GpuEffectDefinition } from './types'

import * as colorEffects from './effects/color'
import * as lutEffects from './effects/lut'
import * as blurEffects from './effects/blur'
import * as distortEffects from './effects/distort'
import * as stylizeEffects from './effects/stylize'
import * as keyingEffects from './effects/keying'

export const GPU_EFFECT_REGISTRY = new Map<string, GpuEffectDefinition>()

const GPU_EFFECT_CATEGORIES: Record<GpuEffectCategory, GpuEffectDefinition[]> = {
  color: [],
  blur: [],
  distort: [],
  stylize: [],
  keying: [],
}

function isEffectDefinition(obj: unknown): obj is GpuEffectDefinition {
  return (
    typeof obj === 'object' &&
    obj !== null &&
    'id' in obj &&
    'name' in obj &&
    'category' in obj &&
    'shader' in obj &&
    'entryPoint' in obj &&
    'packUniforms' in obj
  )
}

function registerEffects(effects: Record<string, unknown>) {
  Object.values(effects).forEach((effect) => {
    if (isEffectDefinition(effect)) {
      GPU_EFFECT_REGISTRY.set(effect.id, effect)
      GPU_EFFECT_CATEGORIES[effect.category]?.push(effect)
    }
  })
}

/**
 * Adds an effect from outside the built-in set (an SDK extension). Pipelines
 * already running compile it the first time a frame uses it.
 *
 * @throws when `id` is already registered: an extension can't replace a
 *   built-in or another extension.
 */
export function registerGpuEffect(effect: GpuEffectDefinition): void {
  if (GPU_EFFECT_REGISTRY.has(effect.id)) {
    throw new Error(`GPU effect "${effect.id}" is already registered`)
  }
  GPU_EFFECT_REGISTRY.set(effect.id, effect)
  GPU_EFFECT_CATEGORIES[effect.category]?.push(effect)
}

/** Removes an effect `registerGpuEffect` added; built-ins stay. Returns whether it was there. */
export function unregisterGpuEffect(id: string): boolean {
  const effect = GPU_EFFECT_REGISTRY.get(id)
  if (!effect || BUILT_IN_GPU_EFFECT_IDS.has(id)) return false
  GPU_EFFECT_REGISTRY.delete(id)
  const category = GPU_EFFECT_CATEGORIES[effect.category]
  category?.splice(category.indexOf(effect), 1)
  return true
}

registerEffects(colorEffects)
registerEffects(lutEffects)
registerEffects(blurEffects)
registerEffects(distortEffects)
registerEffects(stylizeEffects)
registerEffects(keyingEffects)

const BUILT_IN_GPU_EFFECT_IDS = new Set(GPU_EFFECT_REGISTRY.keys())

/** Whether the effect `id` gives the same output for the same input at every moment. */
export function isTimeInvariantGpuEffect(id: string): boolean {
  return GPU_EFFECT_REGISTRY.get(id)?.timeInvariant === true
}

/** Whether `id` names one of FreeCut's own effects rather than an extension's. */
export function isBuiltInGpuEffect(id: string): boolean {
  return BUILT_IN_GPU_EFFECT_IDS.has(id)
}

export function getGpuEffect(id: string): GpuEffectDefinition | undefined {
  return GPU_EFFECT_REGISTRY.get(id)
}

export function getGpuEffectDefaultParams(id: string): Record<string, number | boolean | string> {
  const effect = GPU_EFFECT_REGISTRY.get(id)
  if (!effect) return {}
  const defaults: Record<string, number | boolean | string> = {}
  for (const [key, param] of Object.entries(effect.params)) {
    defaults[key] = param.default
  }
  return defaults
}

/** True when the gpu effect type belongs to the color category (a "grade" effect). */
export function isColorGradeEffectType(gpuEffectType: string): boolean {
  return GPU_EFFECT_REGISTRY.get(gpuEffectType)?.category === 'color'
}

export function getGpuEffectsByCategory(category: GpuEffectCategory): GpuEffectDefinition[] {
  return GPU_EFFECT_CATEGORIES[category] ?? []
}

export function getGpuCategoriesWithEffects(): {
  category: GpuEffectCategory
  effects: GpuEffectDefinition[]
}[] {
  return Object.entries(GPU_EFFECT_CATEGORIES)
    .filter(([, effects]) => effects.length > 0)
    .map(([category, effects]) => ({
      category: category as GpuEffectCategory,
      effects,
    }))
}
