/**
 * Headless edit op handlers.
 *
 * One handler per op kind, dispatched by name from applyOp below. Each body is
 * the previous applyOp switch case, unchanged: the handler validates its op
 * fields, resolves or creates the target through the real timeline stores, and
 * calls the real timeline action. The dispatch table is what keeps applyOp a
 * lookup instead of a 111-branch chain.
 */
import type { MediaMetadata } from '@/types/storage'
import type { TimelineItem, VideoItem, AudioItem, ImageItem } from '@/types/timeline'
import type { Transition } from '@/types/transition'
import type { AnimatableProperty, EasingType } from '@/types/keyframe'
import type { VisualEffect } from '@/types/effects'
import type { TransformProperties } from '@/types/transform'

import { useTransitionsStore } from '@/features/timeline/stores/transitions-store'
import { useTimelineSettingsStore } from '@/features/timeline/stores/timeline-settings-store'
import { useMediaLibraryStore } from '@/features/media-library/stores/media-library-store'
import { createClassicTrack } from '@/features/timeline/utils/classic-tracks'
import { getGpuEffect } from '@/infrastructure/gpu-effects'
import {
  addItem,
  updateItem,
  moveItem,
  removeItems,
  splitItem,
  trimItemStart,
  trimItemEnd,
  addTransition,
  updateTransition,
  removeTransition,
  setTransformParent,
  addKeyframes,
  setTracks,
  addKeyframe,
  removeKeyframesForProperty,
  addEffect,
  removeEffect,
  updateItemTransform,
  insertSpace,
  setInOutPoints,
  clearInOutPoints,
} from '@/features/timeline/stores/timeline-actions'
import {
  type EditOp,
  type EditOperationName,
  asNumber,
  asString,
  assertTransitionUpdateApplied,
  buildTextItem,
  getEditCanvas,
  getOrCreateFreeAudioTrack,
  getOrCreateTrack,
  newId,
  resolveOrCreateTrack,
  requireItem,
  requireTrack,
  requireTransition,
  clipRangeFor,
  tracks,
} from './edit-op-support'
import { isVideoMimeType } from '@/shared/utils/media-mime'
import { placeText } from './text-placement'

/** EmbeddableCut: where an added item landed; addItem moves one whose place is taken. */
function placed(id: string): { id: string; trackId: string; from: number } {
  const { trackId, from } = requireItem(id)
  return { id, trackId, from }
}

function applyAddText(op: EditOp): unknown {
  const item = buildTextItem(op)
  const trackId = placeText(item, asString(op.trackId))
  return { id: item.id, trackId, from: item.from }
}

function applyAddItem(op: EditOp): unknown {
  const item = op.item as TimelineItem | undefined
  if (!item || typeof item !== 'object') throw new Error('addItem requires `item`')
  const withId: TimelineItem = { ...item, id: item.id || newId() }
  requireTrack(withId.trackId, 'item.trackId')
  addItem(withId)
  return placed(withId.id)
}

function applyUpdateItem(op: EditOp): unknown {
  const id = asString(op.id)
  if (!id) throw new Error('updateItem requires `id`')
  requireItem(id)
  const updates = (op.updates ?? {}) as Partial<TimelineItem>
  if (updates.trackId) requireTrack(updates.trackId, 'updates.trackId')
  updateItem(id, updates)
  return { id }
}

function applyMoveItem(op: EditOp): unknown {
  const id = asString(op.id)
  const from = asNumber(op.from)
  if (!id || from === undefined) throw new Error('moveItem requires `id` and `from`')
  requireItem(id)
  const destination = asString(op.trackId)
  if (destination) requireTrack(destination)
  moveItem(id, from, destination)
  return { id, from }
}

function applyRemoveItems(op: EditOp): unknown {
  const ids = Array.isArray(op.ids) ? (op.ids.filter((x) => typeof x === 'string') as string[]) : []
  if (ids.length === 0) throw new Error('removeItems requires non-empty `ids`')
  for (const id of ids) requireItem(id, 'ids')
  removeItems(ids)
  return { removed: ids }
}

function applySplit(op: EditOp): unknown {
  const id = asString(op.id)
  const frame = asNumber(op.frame)
  if (!id || frame === undefined) throw new Error('split requires `id` and `frame`')
  requireItem(id)
  const result = splitItem(id, frame)
  if (!result) throw new Error(`split failed for item ${id} at frame ${frame}`)
  return { leftId: result.leftItem.id, rightId: result.rightItem.id }
}

function applyTrimStart(op: EditOp): unknown {
  const id = asString(op.id)
  const amount = asNumber(op.amount)
  if (!id || amount === undefined) throw new Error('trimStart requires `id` and `amount`')
  requireItem(id)
  trimItemStart(id, amount)
  return { id }
}

function applyTrimEnd(op: EditOp): unknown {
  const id = asString(op.id)
  const amount = asNumber(op.amount)
  if (!id || amount === undefined) throw new Error('trimEnd requires `id` and `amount`')
  requireItem(id)
  trimItemEnd(id, amount)
  return { id }
}

/** Apply addTransition's optional `timing` / `properties` overrides to the new transition. */
function applyTransitionOverrides(transitionId: string, op: EditOp): void {
  if (op.timing === undefined && op.properties === undefined) return
  updateTransition(transitionId, {
    ...(op.timing !== undefined ? { timing: asString(op.timing) as Transition['timing'] } : {}),
    ...(op.properties !== undefined
      ? { properties: op.properties as Transition['properties'] }
      : {}),
  })
}

function applyAddTransition(op: EditOp): unknown {
  const left = asString(op.leftClipId)
  const right = asString(op.rightClipId)
  if (!left || !right) throw new Error('addTransition requires `leftClipId` and `rightClipId`')
  requireItem(left, 'leftClipId')
  requireItem(right, 'rightClipId')
  const added = addTransition(
    left,
    right,
    asString(op.type) as Parameters<typeof addTransition>[2],
    asNumber(op.durationInFrames),
    asString(op.presentation) as Parameters<typeof addTransition>[4],
    asString(op.direction) as Parameters<typeof addTransition>[5],
    asNumber(op.alignment) ?? 0.5,
  )
  if (!added) throw new Error(`addTransition failed for clips "${left}" and "${right}"`)
  const created = useTransitionsStore
    .getState()
    .transitions.filter((t) => t.leftClipId === left && t.rightClipId === right)
    .at(-1)
  if (created) applyTransitionOverrides(created.id, op)
  return { added, id: created?.id, presentation: created?.presentation }
}

function applyUpdateTransition(op: EditOp): unknown {
  const id = asString(op.id)
  if (!id) throw new Error('updateTransition requires `id`')
  requireTransition(id)
  const updates: Parameters<typeof updateTransition>[1] = {
    ...(op.durationInFrames !== undefined
      ? { durationInFrames: asNumber(op.durationInFrames) }
      : {}),
    ...(op.presentation !== undefined
      ? { presentation: asString(op.presentation) as Transition['presentation'] }
      : {}),
    ...(op.direction !== undefined
      ? { direction: asString(op.direction) as Transition['direction'] }
      : {}),
    ...(op.timing !== undefined ? { timing: asString(op.timing) as Transition['timing'] } : {}),
    ...(op.alignment !== undefined ? { alignment: asNumber(op.alignment) } : {}),
    ...(op.properties !== undefined
      ? { properties: op.properties as Transition['properties'] }
      : {}),
  }
  if (Object.keys(updates).length === 0)
    throw new Error('updateTransition requires at least one field to change')
  updateTransition(id, updates)
  // The store action validates handles for duration/alignment and, when the
  // requested value doesn't fit, logs a warning and leaves the transition
  // untouched — it returns void, so the rejection is invisible from here.
  // Verify against the resulting state so a rejected edit fails loudly
  // instead of reporting ok with the old value still in place.
  assertTransitionUpdateApplied(id, updates)
  return { id }
}

function applyRemoveTransition(op: EditOp): unknown {
  const id = asString(op.id)
  if (!id) throw new Error('removeTransition requires `id`')
  requireTransition(id)
  removeTransition(id)
  return { id }
}

function applyAddTrack(op: EditOp): unknown {
  const kind = op.kind === 'audio' ? 'audio' : 'video'
  const all = tracks()
  const orders = all.map((t) => t.order)
  const order =
    asNumber(op.order) ??
    (kind === 'video' ? Math.min(0, ...orders) - 1 : Math.max(0, ...orders) + 1)
  const track = createClassicTrack({ tracks: all, kind, order })
  setTracks([...all, track])
  return { trackId: track.id, name: track.name }
}

/** One entry of addClip's `created` detail. */
type CreatedClip = { id: string; type: string; trackId: string; from: number }

/** Everything an addClip placement needs, resolved once by applyAddClip. */
interface ClipPlacement {
  mediaId: string
  media: MediaMetadata
  from: number
  /** Not for images. */
  range: ReturnType<typeof clipRangeFor>
}

/** Place an `image/` clip: a still on a video track. */
function placeImageClip(op: EditOp, { mediaId, media, from }: ClipPlacement): CreatedClip[] {
  const item: ImageItem = {
    id: newId(),
    type: 'image',
    trackId: resolveOrCreateTrack(op.trackId, 'video'),
    from,
    durationInFrames: asNumber(op.durationInFrames, 150)!,
    label: media.fileName ?? mediaId,
    mediaId,
    src: '',
    ...(media.width ? { sourceWidth: media.width } : {}),
    ...(media.height ? { sourceHeight: media.height } : {}),
  }
  addItem(item)
  return [{ ...placed(item.id), type: 'image' }]
}

/** Place an `audio/` clip on an audio track. */
function placeAudioClip(
  op: EditOp,
  { mediaId, media, from, range }: ClipPlacement,
): CreatedClip[] {
  const item: AudioItem = {
    id: newId(),
    type: 'audio',
    trackId: resolveOrCreateTrack(op.trackId, 'audio'),
    from,
    durationInFrames: range.durationInFrames,
    label: media.fileName ?? mediaId,
    mediaId,
    src: '',
    volume: 0,
    ...range.source,
  }
  addItem(item)
  return [{ ...placed(item.id), type: 'audio' }]
}

/** Place a `video/` clip plus the linked audio companion the app creates on import. */
function placeVideoClip(
  op: EditOp,
  { mediaId, media, from, range }: ClipPlacement,
): CreatedClip[] {
  const { durationInFrames } = range
  const label = media.fileName ?? mediaId
  const linkedGroupId = crypto.randomUUID()
  const video: VideoItem = {
    id: newId(),
    type: 'video',
    trackId: resolveOrCreateTrack(op.trackId, 'video'),
    from,
    durationInFrames,
    label,
    mediaId,
    src: '',
    volume: 0,
    linkedGroupId,
    ...(media.width ? { sourceWidth: media.width } : {}),
    ...(media.height ? { sourceHeight: media.height } : {}),
    ...range.source,
  }
  addItem(video)
  const created: CreatedClip[] = [{ ...placed(video.id), type: 'video' }]
  // Linked audio companion (as the app creates on import) so audio renders.
  if (!media.audioCodec || op.audio === false) return created
  // EmbeddableCut: with the video, which was moved past whatever was in its way; another clip's
  // audio at the same time is left where it is, on its own track.
  const placedFrom = created[0]!.from
  const audio: AudioItem = {
    id: newId(),
    type: 'audio',
    trackId: getOrCreateFreeAudioTrack(placedFrom, placedFrom + durationInFrames),
    from: placedFrom,
    durationInFrames,
    label: `${label} audio`,
    mediaId,
    src: '',
    volume: 0,
    linkedGroupId,
    ...range.source,
  }
  addItem(audio)
  created.push({ ...placed(audio.id), type: 'audio' })
  return created
}

/** EmbeddableCut: `insert` makes room for the clip where the placements below will put it. */
function openInsertGap(op: EditOp, { media, from, range }: ClipPlacement): void {
  const isAudio = media.mimeType.startsWith('audio/')
  const isImage = media.mimeType.startsWith('image/')
  const length = isImage ? asNumber(op.durationInFrames, 150)! : range.durationInFrames
  const targets = [resolveOrCreateTrack(op.trackId, isAudio ? 'audio' : 'video')]
  if (isVideoMimeType(media.mimeType) && media.audioCodec && op.audio !== false)
    targets.push(getOrCreateTrack('audio'))
  if (!insertSpace(from, length, targets)) {
    throw new Error(
      `addClip: can't insert at frame ${from}: its track is locked, or the clip there can't be split`,
    )
  }
}

function applyAddClip(op: EditOp): unknown {
  const mediaId = asString(op.mediaId)
  if (!mediaId) throw new Error('addClip requires `mediaId`')
  const media = useMediaLibraryStore.getState().mediaById[mediaId]
  if (!media) {
    throw new Error(`addClip: no metadata for media ${mediaId} (pass it via the CLI's media list)`)
  }
  const placement: ClipPlacement = {
    mediaId,
    media,
    from: asNumber(op.from, 0)!,
    range: clipRangeFor(op, media, useTimelineSettingsStore.getState().fps || 30),
  }
  if (op.insert === true) openInsertGap(op, placement)
  if (media.mimeType.startsWith('image/')) return { created: placeImageClip(op, placement) }
  if (media.mimeType.startsWith('audio/')) return { created: placeAudioClip(op, placement) }
  if (isVideoMimeType(media.mimeType)) return { created: placeVideoClip(op, placement) }
  throw new Error(`addClip: unsupported media mimeType ${media.mimeType}`)
}

function applyAddKeyframe(op: EditOp): unknown {
  const itemId = asString(op.itemId)
  const property = asString(op.property)
  const frame = asNumber(op.frame)
  const value = asNumber(op.value)
  if (!itemId || !property || frame === undefined || value === undefined) {
    throw new Error('addKeyframe requires `itemId`, `property`, `frame`, `value`')
  }
  requireItem(itemId, 'itemId')
  const easing = asString(op.easing) as EasingType | undefined
  // easingConfig (e.g. custom spring tension/friction/mass) goes through the
  // batch action — the scalar addKeyframe action does not accept it.
  const keyframeId = op.easingConfig
    ? (addKeyframes([
        {
          itemId,
          property: property as AnimatableProperty,
          frame,
          value,
          easing,
          easingConfig: op.easingConfig as Parameters<
            typeof addKeyframes
          >[0][number]['easingConfig'],
        },
      ])[0] ?? '')
    : addKeyframe(itemId, property as AnimatableProperty, frame, value, easing)
  if (!keyframeId) throw new Error(`addKeyframe failed (item ${itemId} @ frame ${frame})`)
  return { keyframeId }
}

/** Resolve setTransformParent's target: `undefined` detaches, a string attaches to that item. */
function resolveTransformParent(op: EditOp): string | undefined {
  if (op.parentItemId === null) return undefined
  const parentItemId = asString(op.parentItemId)
  if (!parentItemId) {
    throw new Error(
      'setTransformParent requires `parentItemId` (item id to attach, null to detach)',
    )
  }
  requireItem(parentItemId, 'parentItemId')
  return parentItemId
}

function applySetTransformParent(op: EditOp): unknown {
  const id = asString(op.id)
  if (!id) throw new Error('setTransformParent requires `id`')
  const child = requireItem(id)
  const parentItemId = resolveTransformParent(op)
  const ok = setTransformParent({
    childItemId: id,
    ...(parentItemId ? { parentItemId } : {}),
    behavior: asString(op.behavior) as Parameters<typeof setTransformParent>[0]['behavior'],
    frame: asNumber(op.frame) ?? child.from,
    canvas: getEditCanvas(),
  })
  if (!ok) {
    throw new Error(
      `setTransformParent failed for "${id}"${parentItemId ? ` -> "${parentItemId}"` : ' (detach)'}`,
    )
  }
  return { id, parentItemId: parentItemId ?? null }
}

function applyRemoveKeyframes(op: EditOp): unknown {
  const itemId = asString(op.itemId)
  const property = asString(op.property)
  if (!itemId || !property) throw new Error('removeKeyframes requires `itemId` and `property`')
  requireItem(itemId, 'itemId')
  removeKeyframesForProperty(itemId, property as AnimatableProperty)
  return { itemId, property }
}

function applyAddEffect(op: EditOp): unknown {
  const itemId = asString(op.itemId)
  if (!itemId) throw new Error('addEffect requires `itemId`')
  requireItem(itemId, 'itemId')
  const effect =
    op.effect && typeof op.effect === 'object'
      ? op.effect
      : op.gpuEffectType
        ? { type: 'gpu-effect', gpuEffectType: op.gpuEffectType, params: op.params ?? {} }
        : null
  if (!effect) throw new Error('addEffect requires `effect` or `gpuEffectType`')
  const gpuEffectType = (effect as { gpuEffectType?: unknown }).gpuEffectType
  if (typeof gpuEffectType !== 'string' || !getGpuEffect(gpuEffectType)) {
    throw new Error(`gpuEffectType: unknown GPU effect "${String(gpuEffectType)}"`)
  }
  addEffect(itemId, effect as VisualEffect)
  return { itemId }
}

function applyRemoveEffect(op: EditOp): unknown {
  const itemId = asString(op.itemId)
  const effectId = asString(op.effectId)
  if (!itemId || !effectId) throw new Error('removeEffect requires `itemId` and `effectId`')
  const item = requireItem(itemId, 'itemId')
  if (!item.effects?.some((candidate) => candidate.id === effectId)) {
    throw new Error(`effectId: effect "${effectId}" does not exist on item "${itemId}"`)
  }
  removeEffect(itemId, effectId)
  return { itemId, effectId }
}

function applySetTransform(op: EditOp): unknown {
  const id = asString(op.id)
  if (!id || !op.transform || typeof op.transform !== 'object') {
    throw new Error('setTransform requires `id` and `transform`')
  }
  requireItem(id)
  updateItemTransform(id, op.transform as Partial<TransformProperties>)
  return { id }
}

/**
 * EmbeddableCut: the timeline's in/out points, the range the editor's export offers. They're bounded
 * as the editor's markers are: by the content's end, or 10 s into a shorter timeline.
 */
function applySetInOutPoints(op: EditOp): unknown {
  if (op.inPoint === null && op.outPoint === null) {
    clearInOutPoints()
    return { inPoint: null, outPoint: null }
  }
  const inPoint = asNumber(op.inPoint)
  const outPoint = asNumber(op.outPoint)
  if (inPoint === undefined || outPoint === undefined) {
    throw new Error(
      'setInOutPoints requires finite `inPoint` and `outPoint` frames, or both null to clear them',
    )
  }
  if (inPoint >= outPoint) {
    throw new Error(`setInOutPoints: inPoint ${inPoint} must be before outPoint ${outPoint}`)
  }
  return setInOutPoints(inPoint, outPoint)
}

const OP_HANDLERS: Record<EditOperationName, (op: EditOp) => unknown> = {
  addText: applyAddText,
  addItem: applyAddItem,
  updateItem: applyUpdateItem,
  moveItem: applyMoveItem,
  removeItems: applyRemoveItems,
  split: applySplit,
  trimStart: applyTrimStart,
  trimEnd: applyTrimEnd,
  addTransition: applyAddTransition,
  updateTransition: applyUpdateTransition,
  removeTransition: applyRemoveTransition,
  addTrack: applyAddTrack,
  addClip: applyAddClip,
  addKeyframe: applyAddKeyframe,
  setTransformParent: applySetTransformParent,
  removeKeyframes: applyRemoveKeyframes,
  addEffect: applyAddEffect,
  removeEffect: applyRemoveEffect,
  setTransform: applySetTransform,
  setInOutPoints: applySetInOutPoints,
}

/** Ops added by SDK extensions, beside the built-in table. */
const EXTENSION_HANDLERS = new Map<string, (op: Record<string, unknown>) => unknown>()

/**
 * Adds an edit op an SDK extension defines. Its handler follows the built-ins'
 * contract: validate the op's fields, drive the timeline actions, return a
 * JSON-serializable result, throw on bad input.
 *
 * @throws when `name` is a built-in op or already registered.
 */
export function registerEditOperation(
  name: string,
  handler: (op: Record<string, unknown>) => unknown,
): void {
  if (Object.hasOwn(OP_HANDLERS, name) || EXTENSION_HANDLERS.has(name)) {
    throw new Error(`Edit op "${name}" is already registered`)
  }
  EXTENSION_HANDLERS.set(name, handler)
}

/** Removes an op `registerEditOperation` added. Returns whether it was there. */
export function unregisterEditOperation(name: string): boolean {
  return EXTENSION_HANDLERS.delete(name)
}

/** Every op name `applyOp` accepts right now, built-ins first. */
export function editOperationNames(): string[] {
  return [...Object.keys(OP_HANDLERS), ...EXTENSION_HANDLERS.keys()]
}

/** Apply a single op by driving the real timeline action modules. Throws on bad input. */
export function applyOp(op: EditOp): unknown {
  const handler = Object.hasOwn(OP_HANDLERS, op.op)
    ? OP_HANDLERS[op.op]
    : EXTENSION_HANDLERS.get(op.op)
  if (!handler) {
    throw new Error(`Unknown edit op: ${String(op.op)}`)
  }
  return handler(op)
}
