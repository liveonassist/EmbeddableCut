// SPDX-License-Identifier: MIT

/**
 * What the native media library, the sidebars' catalogs (text, shapes,
 * effects, transitions, stickers), the transcript and AI tabs, and export
 * ask of the engine.
 *
 * Each does what the web sidebar's component does, with the same engine
 * functions, so an item added natively lands where the web would put it.
 * Copy that the engine translates (catalog names, preflight checks, task
 * labels) comes translated; the shell draws the rest itself.
 */

import { i18n } from '@/i18n'
import type { MediaMetadata, MediaTranscript, MediaTranscriptModel } from '@/types/storage'
import type { TimelineItem, ShapeType, TextItem, ShapeItem } from '@/types/timeline'
import type { GpuEffect, VisualEffect } from '@/types/effects'
import { EFFECT_PRESETS } from '@/types/effects'
import type {
  ExportMode,
  ExportSettings,
  ExtendedExportSettings,
  SubtitleExportMode,
} from '@/types/export'
import type { FlipDirection, SlideDirection, WipeDirection } from '@/types/transition'
import { useMediaLibraryStore } from '@/features/media-library/stores/media-library-store'
import { useMediaPreparationStore } from '@/features/media-library/stores/media-preparation-store'
import { importMediaLibraryService } from '@/features/media-library/services/media-library-service-loader'
import { importMediaAnalysisService } from '@/features/media-library/services/media-analysis-service-loader'
import { proxyService } from '@/features/media-library/services/proxy-service'
import { frameInterpolationService } from '@/features/media-library/services/frame-interpolation-service'
import { upscaleService } from '@/features/media-library/services/upscale-service'
import { mediaTranscriptionService } from '@/features/media-library/services/media-transcription-service'
import {
  cancelMediaTranscriptionJob,
  runMediaTranscriptionJob,
} from '@/features/media-library/services/media-transcription-runner'
import { getMediaTranscriptionModelOptions } from '@/features/media-library/transcription/registry'
import { isParakeetModel } from '@/features/media-library/transcription/transcription-engine'
import { getSharedProxyKey } from '@/features/media-library/utils/proxy-key'
import { getMediaType } from '@/features/media-library/utils/validation'
import { resolveMediaUrl } from '@/features/media-library/utils/media-resolver'
import {
  getMediaDeletionImpact,
  removeProjectItems,
  editRefusedDuring,
  saveTimeline,
} from '@/features/media-library/deps/timeline-stores'
import {
  SUPPORTED_INTERPOLATION_FACTORS,
  type InterpolationFactor,
} from '@/infrastructure/interpolation'
import { UPSCALE_VARIANTS, type UpscaleVariant } from '@/infrastructure/upscale'
import { updateMedia as updateMediaDB } from '@/infrastructure/storage'
import { getWorkspaceRoot } from '@/infrastructure/storage/workspace-fs/root'
import { blobUrlManager } from '@/infrastructure/browser/blob-url-manager'
import {
  getGpuCategoriesWithEffects,
  getGpuEffect,
  getGpuEffectDefaultParams,
} from '@/infrastructure/gpu-effects'
import type { GpuEffectInstance } from '@/infrastructure/gpu-effects'
import {
  getTranscriptionOverallProgress,
  getTranscriptionProgressDetail,
  getTranscriptionProgressLabel,
  getTranscriptionStageLabel,
  isIndeterminateTranscriptionProgress,
} from '@/shared/utils/transcription-progress'
import {
  isTranscriptionOutOfMemoryError,
  TRANSCRIPTION_OOM_HINT,
} from '@/shared/utils/transcription-cancellation'
import {
  DEFAULT_WHISPER_MODEL,
  DEFAULT_WHISPER_QUANTIZATION,
  WHISPER_AUTO_LANGUAGE_VALUE,
  WHISPER_LANGUAGE_OPTIONS,
  WHISPER_QUANTIZATION_OPTIONS,
  getWhisperLanguageSelectValue,
  getWhisperLanguageSettingValue,
  normalizeSelectableWhisperModel,
} from '@/shared/utils/whisper-settings'
import { formatDuration } from '@/shared/utils/time-utils'
import { needsTranscriptWordSeparator } from '@/shared/utils/transcript-text'
import { TEXT_STYLE_PRESETS } from '@/shared/typography/text-style-presets'
import { useSelectionStore } from '@/shared/state/selection'
import { usePlaybackStore } from '@/shared/state/playback'
import { useClipboardStore } from '@/shared/state/clipboard'
import { useSettingsStore } from '@/features/settings/stores/settings-store'
import { useProjectStore } from '@/features/projects/stores/project-store'
import { useItemsStore } from '@/features/timeline/stores/items-store'
import { useTransitionsStore } from '@/features/timeline/stores/transitions-store'
import { useKeyframesStore } from '@/features/timeline/stores/keyframes-store'
import { useMarkersStore } from '@/features/timeline/stores/markers-store'
import { useTimelineSettingsStore } from '@/features/timeline/stores/timeline-settings-store'
import { useCompositionsStore } from '@/features/timeline/stores/compositions-store'
import { useCompositionNavigationStore } from '@/features/timeline/stores/composition-navigation-store'
import {
  addEffect,
  addItem,
  addItemOnNewTrack,
  addItemWithLinkedAudio,
  addTransition,
  removeTranscriptRangesFromItems,
  updateTransition,
} from '@/features/timeline/stores/timeline-actions'
import {
  countIgnoredSpans,
  totalIgnoredSeconds,
  useTranscriptIgnoreStore,
} from '@/features/timeline/stores/transcript-ignore-store'
import {
  buildRemovalRangesByMediaId,
  buildTranscriptTokens,
  getSelectedTokenSlice,
  isTranscriptableItem,
  type TranscriptToken,
  type TranscriptableItem,
} from '@/features/timeline/utils/transcript-edit-model'
import { isSpanIgnored } from '@/features/timeline/utils/source-range-intervals'
import { findTranscriptWordMatches } from '@/features/timeline/utils/transcript-fuzzy'
import { buildTranscriptClipboardItems } from '@/features/timeline/utils/transcript-clipboard'
import {
  createDefaultGradientItem,
  createDefaultShapeItem,
  createDefaultSolidColorItem,
  createOverlayLayerTrack,
  createTextTemplateItem,
  getDefaultGeneratedLayerDurationInFrames,
  resolveTransitionTargetFromSelection,
} from '@/features/editor/deps/timeline-utils'
import {
  buildDroppedMediaTimelineItem,
  findBestCanvasDropPlacement,
  getDroppedMediaDurationInFrames,
} from '@/features/preview/deps/timeline-utils'
import { useMaskEditorStore } from '@/features/preview/stores/mask-editor-store'
import { addAdjustmentLayer } from '@/features/editor/utils/add-adjustment-layer'
import { resolveGeneratedLayerCanvasSize } from '@/features/editor/utils/generated-layer-canvas-size'
import {
  TRANSITION_CATEGORY_INFO,
  TRANSITION_CATEGORY_ORDER,
  getTransitionConfigsByCategory,
} from '@/features/editor/utils/transition-ui-config'
import { transitionRegistry } from '@/shared/timeline/transitions'
import {
  PREVIEW_HEIGHT,
  PREVIEW_WIDTH,
  getSampleFrames,
} from '@/features/editor/components/transition-preview/sample-frames'
import {
  ensureGpuTransitionPipeline,
  getReadyGpuTransitionPipeline,
} from '@/features/editor/components/transition-preview/gpu-transition-preview'
import {
  blendParams,
  ensureEffectPreviewPipeline,
  getEffectPreviewSample,
  getShowcaseParams,
} from '@/features/effects/components/effect-thumbnail/engine'
import {
  LOTTIE_PAGE_SIZE,
  useLottieBrowserStore,
} from '@/features/lottie-browser/stores/lottie-browser-store'
import type { LottieBrowseCategory } from '@/features/lottie-browser/services/lottiefiles-api'
import {
  KOKORO_TTS_BEST_MODEL,
  KOKORO_TTS_VOICE_OPTIONS,
  getKokoroTtsModelOption,
  getKokoroTtsVoiceOption,
  kokoroTtsService,
  type KokoroTtsVoice,
} from '@/features/editor/services/kokoro-tts-service'
import {
  MOSS_TTS_VOICE_OPTIONS,
  getMossTtsVoiceOption,
  mossTtsService,
  type MossTtsVoice,
} from '@/features/editor/services/moss-tts-service'
import {
  SUPERTONIC_TTS_EXPRESSIVE_TAG_OPTIONS,
  SUPERTONIC_TTS_LANGUAGE_OPTIONS,
  SUPERTONIC_TTS_VOICE_OPTIONS,
  supertonicTtsService,
  type SupertonicTtsLanguageSelection,
  type SupertonicTtsVoice,
} from '@/features/editor/services/supertonic-tts-service'
import {
  DEFAULT_MUSICGEN_MODEL,
  MUSICGEN_MODEL_OPTIONS,
  musicgenService,
} from '@/features/editor/services/musicgen-service'
import { getMusicgenModelDefinition } from '@/shared/utils/musicgen-models'
import {
  getStoredTtsEngine,
  setStoredTtsEngine,
  type StoredTtsEngine,
} from '@/shared/utils/tts-settings'
import { getLanguageDisplayName } from '@/features/editor/utils/tts-ui-helpers'
import { insertGeneratedAudioOnNewTrack } from '@/features/editor/utils/insert-generated-audio'
import {
  estimateFileSize,
  getDefaultVideoCodec,
  getSupportedCodecs,
  isExtendedSettings,
  mapRequestedClientSettings,
  mapToClientSettings,
  resolveClientSettings,
  resolveVideoBitrate,
  runRender,
  buildTranscriptSubtitleCues,
  type ClientAudioContainer,
  type ClientCodec,
  type ClientRenderResult,
  type ClientVideoContainer,
  type RenderProgress,
} from '@/features/export/deps/renderer'
import {
  getActiveExportSequenceId,
  getExportableSequence,
  listExportableSequences,
} from '@/features/export/deps/timeline-compositions'
import { resolveMediaUrls } from '@/features/export/deps/media-library'
import {
  assessExportPreflight,
  summarizePreflightSeverity,
} from '@/features/export/utils/export-preflight'
import { assessSmartCopyEligibility, trySmartCopyExport } from '@/features/export/utils/smart-copy'
import {
  detectTranscriptSubtitles,
  getSubtitleModeOptions,
} from '@/features/export/utils/export-subtitles'
import {
  findDominantVideoMediaId,
  getExportRange,
  getTimelineDurationFrames,
  hasInOutRange,
} from '@/features/export/utils/export-range'
import {
  areExportActionsDisabled,
  doesPreflightBlockExport,
  resolveFallbackCodec,
  resolveSupportedContainer,
} from '@/features/export/utils/export-capabilities'
import {
  EXPORT_PRESETS,
  findActivePresetId,
  getResolutionOptions,
  getVideoCodecOptions,
  getVideoContainerOptions,
  scaledResolution,
} from '@/features/export/utils/export-options'
import { convertTimelineToComposition } from '@/features/export/utils/timeline-to-composition'
import { serializeSrt } from '@/shared/utils/subtitles'
import { DEFAULT_PROJECT_HEIGHT, DEFAULT_PROJECT_WIDTH } from '@/shared/projects/defaults'
import { EditorError } from '@embeddablecut/sdk'
import { DEVICE_KEY_PREFIX, deviceFileUrl } from './loopback'
import { plain } from './mirror'
import type { NativeContext, NativeMethods } from './context'

type Params = Record<string, unknown>
type Translate = (key: string, options?: Record<string, unknown>) => string

const t: Translate = (key, options) => i18n.t(key, options) as string

const record = (params: unknown): Params => (params ?? {}) as Params
const strings = (value: unknown): string[] => (Array.isArray(value) ? value.map(String) : [])

/** A notice for the shell to show, as the web shows a toast. */
interface Notice {
  type: 'success' | 'info' | 'warning' | 'error'
  message: string
}

/**
 * Sends `read()` as `event` whenever one of `stores` changes, once per
 * microtask, and only when it changed.
 */
function follow(
  stores: Array<{ subscribe(listener: () => void): () => void }>,
  read: () => unknown,
  send: (payload: unknown) => void,
): () => void {
  let queued = false
  let last = ''
  const flush = () => {
    queued = false
    const payload = plain(read())
    const json = JSON.stringify(payload)
    if (json === last) return
    last = json
    send(payload)
  }
  const mark = () => {
    if (queued) return
    queued = true
    queueMicrotask(flush)
  }
  const stops = stores.map((store) => store.subscribe(mark))
  flush()
  return () => stops.forEach((stop) => stop())
}

// --- media -------------------------------------------------------------------

function mediaOf(id: string): MediaMetadata | undefined {
  return useMediaLibraryStore.getState().mediaById[id]
}

function mediaOfIds(ids: string[]): MediaMetadata[] {
  return ids.map(mediaOf).filter((media): media is MediaMetadata => media !== undefined)
}

function readableSource(item: MediaMetadata) {
  return item.storageType === 'opfs' && item.opfsPath
    ? { kind: 'opfs' as const, path: item.opfsPath, mimeType: item.mimeType }
    : async () => {
        const { mediaLibraryService } = await importMediaLibraryService()
        return mediaLibraryService.getMediaFile(item.id)
      }
}

/** The background task bars under the web library, as rows the shell draws. */
function taskBars() {
  const library = useMediaLibraryStore.getState()
  const byId = library.mediaById
  const name = (id: string) => byId[id]?.fileName ?? id
  const generating = (statuses: Map<string, string>, progress: Map<string, number>) => {
    const rows: Array<{ name: string; percent: number }> = []
    for (const [id, status] of statuses) {
      if (status === 'generating') {
        rows.push({ name: name(id), percent: Math.round((progress.get(id) ?? 0) * 100) })
      }
    }
    return rows
  }
  const average = (rows: Array<{ percent: number }>) =>
    rows.length === 0 ? 0 : rows.reduce((sum, row) => sum + row.percent, 0) / rows.length
  const eta = (statuses: Map<string, string>, etaSeconds: Map<string, number>) => {
    let longest: number | null = null
    for (const [id, status] of statuses) {
      if (status !== 'generating') continue
      const value = etaSeconds.get(id)
      if (value !== undefined && (longest === null || value > longest)) longest = value
    }
    return longest === null || longest < 1
      ? null
      : t('media.library.timeRemaining', { time: formatDuration(longest) })
  }
  const bars: unknown[] = []

  const analysis = library.analysisProgress
  if (analysis) {
    bars.push({
      id: 'analysis',
      color: 'purple',
      spinner: true,
      label:
        analysis.total > 1
          ? t('media.library.analyzingMultiple', {
              current: Math.min(analysis.completed + 1, analysis.total),
              total: analysis.total,
            })
          : t('media.library.analyzingSingle'),
      percent: analysis.total > 0 ? (analysis.completed / analysis.total) * 100 : 0,
      meta: analysis.cancelRequested ? [t('media.library.cancelling')] : [],
      cancel: analysis.cancelRequested
        ? null
        : analysis.total > 1
          ? t('media.library.cancelAll')
          : t('common.cancel'),
      rows: [],
    })
  }

  const groups = new Map<
    string,
    { name: string; kinds: string[]; progress: number; count: number; running: boolean }
  >()
  for (const task of useMediaPreparationStore.getState().tasks.values()) {
    if (task.type === 'import' || (task.status !== 'queued' && task.status !== 'running')) continue
    const kind =
      task.type === 'filmstrip'
        ? t('media.library.preparationType.filmstrip')
        : t('media.library.preparationType.waveform')
    const group = groups.get(task.mediaId)
    if (group) {
      group.kinds.push(kind)
      group.progress += task.progress
      group.count += 1
      group.running ||= task.status === 'running'
    } else {
      groups.set(task.mediaId, {
        name: name(task.mediaId),
        kinds: [kind],
        progress: task.progress,
        count: 1,
        running: task.status === 'running',
      })
    }
  }
  if (groups.size > 0) {
    const rows = [...groups.values()]
    const progress = rows.reduce((sum, row) => sum + row.progress / row.count, 0) / rows.length
    const running = rows.some((row) => row.running)
    bars.push({
      id: 'preparation',
      color: 'cyan',
      icon: 'film',
      label: t('media.library.preparingMediaWithCount', { count: rows.length }),
      percent: progress * 100,
      meta: [running ? `${Math.round(progress * 100)}%` : t('media.library.preparationQueued')],
      cancel: null,
      rows:
        rows.length > 1
          ? rows.map((row) => ({
              name: row.name,
              detail: row.kinds.join(' + '),
              value: row.running
                ? `${Math.round((row.progress / row.count) * 100)}%`
                : t('media.library.preparationQueued'),
            }))
          : [],
    })
  }

  const transcribing = [...library.transcriptStatus].filter(
    ([, status]) => status === 'queued' || status === 'transcribing',
  )
  if (transcribing.length > 0) {
    const progressOf = (id: string) => library.transcriptProgress.get(id)
    const overall =
      transcribing.reduce((sum, [id]) => {
        const progress = progressOf(id)
        return sum + (progress ? getTranscriptionOverallProgress(progress) : 0)
      }, 0) / transcribing.length
    const single = transcribing.length === 1 ? (progressOf(transcribing[0]![0]) ?? null) : null
    const detail = single?.stage === 'downloading' ? getTranscriptionProgressDetail(single) : null
    const indeterminate = single ? isIndeterminateTranscriptionProgress(single) : false
    bars.push({
      id: 'transcription',
      color: 'blue',
      icon: 'file-text',
      label: single
        ? getTranscriptionProgressLabel(single)
        : t('media.library.generatingTranscripts', { count: transcribing.length }),
      percent: overall * 100,
      indeterminate,
      meta: [
        ...(detail ? [detail] : []),
        ...(!indeterminate && !detail ? [`${Math.round(overall * 100)}%`] : []),
      ],
      cancel: t('media.library.cancelAll'),
      rows:
        transcribing.length > 1
          ? transcribing.map(([id]) => {
              const progress = progressOf(id)
              return {
                name: name(id),
                detail: progress ? getTranscriptionStageLabel(progress.stage) : null,
                value: `${progress ? Math.round(getTranscriptionOverallProgress(progress) * 100) : 0}%`,
              }
            })
          : [],
    })
  }

  const simple = (
    id: string,
    color: string,
    label: (count: number) => string,
    statuses: Map<string, string>,
    progress: Map<string, number>,
    etaLabel: string | null,
  ) => {
    const rows = generating(statuses, progress)
    if (rows.length === 0) return
    bars.push({
      id,
      color,
      spinner: true,
      label: label(rows.length),
      percent: average(rows),
      meta: [`${Math.round(average(rows))}%`, ...(etaLabel ? [etaLabel] : [])],
      cancel: t('media.library.cancelAll'),
      rows:
        rows.length > 1 ? rows.map((row) => ({ name: row.name, value: `${row.percent}%` })) : [],
    })
  }
  simple(
    'proxy',
    'green',
    (count) => t('media.library.generatingProxies', { count }),
    library.proxyStatus,
    library.proxyProgress,
    null,
  )
  const downloadingModel = [...library.interpolationStatus].some(
    ([id, status]) =>
      status === 'generating' && library.interpolationStage.get(id) === 'downloading-model',
  )
  simple(
    'interpolation',
    'sky',
    (count) =>
      downloadingModel
        ? t('media.library.downloadingInterpolationModel')
        : t('media.library.interpolatingFrames', { count }),
    library.interpolationStatus,
    library.interpolationProgress,
    downloadingModel ? null : eta(library.interpolationStatus, library.interpolationEtaSeconds),
  )
  simple(
    'upscale',
    'violet',
    (count) => t('media.library.upscalingVideo', { count }),
    library.upscaleStatus,
    library.upscaleProgress,
    eta(library.upscaleStatus, library.upscaleEtaSeconds),
  )
  return bars
}

/** What a media item's card and menu need that the mirror doesn't carry. */
function mediaFlags() {
  const library = useMediaLibraryStore.getState()
  const flags: Record<string, unknown> = {}
  for (const media of library.mediaItems) {
    const type = getMediaType(media.mimeType)
    const preparing =
      library.importingIds.includes(media.id) ||
      [...useMediaPreparationStore.getState().tasks.values()].some(
        (task) => task.mediaId === media.id && task.type !== 'import' && task.status !== 'error',
      )
    const progress = library.transcriptProgress.get(media.id)
    flags[media.id] = {
      type,
      preparing,
      canProxy: type === 'video' && proxyService.canGenerateProxy(media.mimeType),
      canInterpolate: type === 'video' && frameInterpolationService.canInterpolate(media.mimeType),
      canUpscale:
        type === 'video' &&
        upscaleService.canUpscaleMedia(media.mimeType, media.width, media.height),
      interpolating: library.interpolationStatus.get(media.id) === 'generating',
      upscaling: library.upscaleStatus.get(media.id) === 'generating',
      tagging: library.taggingMediaIds.has(media.id),
      transcriptPercent: progress ? Math.round(getTranscriptionOverallPercentOf(progress)) : null,
      captions: media.aiCaptions?.length ?? 0,
      storage: media.storageType,
    }
  }
  return flags
}

function getTranscriptionOverallPercentOf(
  progress: Parameters<typeof getTranscriptionOverallProgress>[0],
): number {
  return getTranscriptionOverallProgress(progress) * 100
}

/** Places media at the playhead on the best track, as a drop on the preview does. */
async function addMediaAtPlayhead(mediaIds: string[]): Promise<Notice | null> {
  let frame = Math.max(0, usePlaybackStore.getState().currentFrame)
  const placed: string[] = []
  for (const media of mediaOfIds(mediaIds)) {
    const mediaType = getMediaType(media.mimeType)
    if (mediaType === 'unknown') continue
    const { items, tracks } = useItemsStore.getState()
    const { fps } = useTimelineSettingsStore.getState()
    const selection = useSelectionStore.getState()
    const project = useProjectStore.getState().currentProject
    const durationInFrames = getDroppedMediaDurationInFrames(media, mediaType, fps)
    const itemType = mediaType === 'image' ? 'image' : mediaType === 'audio' ? 'audio' : 'video'
    const blobUrl = await resolveMediaUrl(media.id)
    if (!blobUrl) return { type: 'error', message: t('preview.canvasDrop.unableToLoadMedia') }
    const { mediaLibraryService } = await importMediaLibraryService()
    const thumbnailUrl = await mediaLibraryService.getThumbnailBlobUrl(media.id)
    const placement = findBestCanvasDropPlacement({
      tracks,
      items,
      activeTrackId: selection.activeTrackId,
      proposedFrame: frame,
      durationInFrames,
      itemType,
    })
    const overlay = placement
      ? null
      : createOverlayLayerTrack({ tracks, activeTrackId: selection.activeTrackId })
    const trackId = placement?.trackId ?? overlay?.trackId
    if (!trackId) return { type: 'warning', message: t('preview.canvasDrop.noCompatibleTrack') }
    const from = placement?.from ?? frame
    const item = buildDroppedMediaTimelineItem({
      media,
      mediaId: media.id,
      mediaType,
      label: media.fileName,
      timelineFps: fps,
      blobUrl,
      thumbnailUrl,
      canvasWidth: project?.metadata.width ?? DEFAULT_PROJECT_WIDTH,
      canvasHeight: project?.metadata.height ?? DEFAULT_PROJECT_HEIGHT,
      placement: { trackId, from, durationInFrames },
    })
    if (overlay) addItemOnNewTrack(item, overlay.tracks)
    else if (item.type === 'video' && media.audioCodec) addItemWithLinkedAudio(item)
    else addItem(item)
    selection.setActiveTrack(trackId)
    placed.push(item.id)
    frame = from + durationInFrames
  }
  if (placed.length > 0) useSelectionStore.getState().selectItems(placed)
  return null
}

async function deleteMedia(mediaIds: string[]): Promise<boolean> {
  const impact = getMediaDeletionImpact(mediaIds)
  if (impact.itemIds.length > 0) {
    let removed = false
    // Media whose clips the host keeps on the timeline stays in the library.
    const refused = editRefusedDuring(() => {
      removed = removeProjectItems(impact.itemIds)
    })
    if (refused) return false
    const projectId = useMediaLibraryStore.getState().currentProjectId
    if (removed && projectId) await saveTimeline(projectId)
  }
  const store = useMediaLibraryStore.getState()
  if (mediaIds.length === 1) await store.deleteMedia(mediaIds[0]!)
  else await store.deleteMediaBatch(mediaIds)
  return true
}

/**
 * Points a media item at a device file the shell now serves, keeping its id,
 * clips and caches: the native relink, where the web's takes a file handle.
 */
async function relinkToDeviceFile(mediaId: string, fileId: string): Promise<void> {
  const media = mediaOf(mediaId)
  if (!media) throw new EditorError('MEDIA_NOT_FOUND', `No media ${mediaId}`)
  const remote = { url: deviceFileUrl(fileId), key: `${DEVICE_KEY_PREFIX}${fileId}` }
  const moved: MediaMetadata = {
    ...media,
    storageType: 'url',
    remote,
    fileHandle: undefined,
    opfsPath: undefined,
    updatedAt: Date.now(),
  }
  if (media.storageType !== 'memory' && getWorkspaceRoot()) {
    await updateMediaDB(mediaId, {
      storageType: 'url',
      remote,
      fileHandle: undefined,
      opfsPath: undefined,
      updatedAt: moved.updatedAt,
    })
  }
  useMediaLibraryStore.setState((state) => ({
    mediaById: { ...state.mediaById, [mediaId]: moved },
    mediaItems: state.mediaItems.map((item) => (item.id === mediaId ? moved : item)),
  }))
  blobUrlManager.invalidate(mediaId)
  useMediaLibraryStore.getState().markMediaHealthy(mediaId)
}

function generateProxies(mediaIds: string[]): void {
  const statuses = useMediaLibraryStore.getState().proxyStatus
  for (const item of mediaOfIds(mediaIds)) {
    if (!proxyService.canGenerateProxy(item.mimeType)) continue
    const status = statuses.get(item.id)
    if (status === 'ready' || status === 'generating') continue
    try {
      const proxyKey = getSharedProxyKey(item)
      proxyService.setProxyKey(item.id, proxyKey)
      void proxyService.generateProxy(
        item.id,
        readableSource(item),
        item.width,
        item.height,
        proxyKey,
      )
    } catch {
      useMediaLibraryStore.getState().setProxyStatus(item.id, 'error')
    }
  }
}

async function deleteProxies(mediaIds: string[]): Promise<void> {
  const ready = mediaOfIds(mediaIds).filter(
    (item) => useMediaLibraryStore.getState().proxyStatus.get(item.id) === 'ready',
  )
  const byKey = new Map<string, MediaMetadata>()
  for (const item of ready) {
    const key = getSharedProxyKey(item)
    if (!byKey.has(key)) byKey.set(key, item)
  }
  for (const [key, representative] of byKey) {
    const sharing = () =>
      useMediaLibraryStore
        .getState()
        .mediaItems.filter(
          (other) => other.mimeType.startsWith('video/') && getSharedProxyKey(other) === key,
        )
    try {
      await proxyService.deleteProxy(representative.id, key)
      for (const other of sharing()) {
        useMediaLibraryStore.getState().clearProxyStatus(other.id)
        proxyService.clearProxyKey(other.id)
      }
    } catch {
      for (const other of sharing())
        useMediaLibraryStore.getState().setProxyStatus(other.id, 'error')
    }
  }
}

function cancelTasks(kind: string): void {
  const library = useMediaLibraryStore.getState()
  if (kind === 'proxy') {
    for (const [id, status] of library.proxyStatus) {
      if (status !== 'generating') continue
      const media = mediaOf(id)
      proxyService.cancelProxy(id, media ? getSharedProxyKey(media) : undefined)
    }
  } else if (kind === 'interpolation') {
    for (const [id, status] of library.interpolationStatus) {
      if (status === 'generating') frameInterpolationService.cancel(id)
    }
  } else if (kind === 'upscale') {
    for (const [id, status] of library.upscaleStatus) {
      if (status === 'generating') upscaleService.cancel(id)
    }
  } else if (kind === 'transcription') {
    for (const [id, status] of library.transcriptStatus) {
      if (status === 'queued' || status === 'transcribing') cancelMediaTranscriptionJob(id)
    }
  } else if (kind === 'analysis') {
    void importMediaAnalysisService().then(({ mediaAnalysisService }) =>
      mediaAnalysisService.requestCancel(),
    )
  }
}

function interpolate(mediaIds: string[], factor: InterpolationFactor): void {
  const projectId = useMediaLibraryStore.getState().currentProjectId
  if (!projectId) return
  for (const item of mediaOfIds(mediaIds)) {
    if (!frameInterpolationService.canInterpolate(item.mimeType)) continue
    if (frameInterpolationService.isGenerating(item.id)) continue
    void frameInterpolationService.generate({
      mediaId: item.id,
      projectId,
      fileName: item.fileName,
      factor,
      source: readableSource(item),
      sourceFps: item.fps || 30,
    })
  }
}

function upscale(mediaIds: string[], variant: UpscaleVariant): void {
  const projectId = useMediaLibraryStore.getState().currentProjectId
  if (!projectId) return
  for (const item of mediaOfIds(mediaIds)) {
    if (!upscaleService.canUpscaleMedia(item.mimeType, item.width, item.height)) continue
    if (upscaleService.isGenerating(item.id)) continue
    void upscaleService.generate({
      mediaId: item.id,
      projectId,
      fileName: item.fileName,
      variant,
      source: readableSource(item),
      sourceFps: item.fps,
    })
  }
}

async function analyze(mediaIds: string[]): Promise<void> {
  const library = useMediaLibraryStore.getState()
  const analyzable = mediaOfIds(mediaIds).filter((media) => {
    const type = getMediaType(media.mimeType)
    return (
      (type === 'video' || type === 'image') &&
      !library.brokenMediaIds.includes(media.id) &&
      !library.importingIds.includes(media.id)
    )
  })
  if (analyzable.length === 0) return
  const { mediaAnalysisService } = await importMediaAnalysisService()
  if (analyzable.length > 1) {
    await mediaAnalysisService.analyzeBatch({ mediaIds: analyzable.map((media) => media.id) })
  } else {
    await mediaAnalysisService.analyzeMedia(analyzable[0]!)
  }
}

interface TranscribeValues {
  model: MediaTranscriptModel
  quantization: MediaTranscriptQuantizationValue
  language: string
  captions?: boolean
}
type MediaTranscriptQuantizationValue = (typeof WHISPER_QUANTIZATION_OPTIONS)[number]['value']

function transcriptionOptions() {
  const settings = useSettingsStore.getState()
  const model = normalizeSelectableWhisperModel(
    settings.defaultWhisperModel ?? DEFAULT_WHISPER_MODEL,
  )
  return {
    models: getMediaTranscriptionModelOptions().map((option) => ({
      value: option.value,
      label: option.label,
      autoLanguage: isParakeetModel(option.value),
    })),
    quantizations: WHISPER_QUANTIZATION_OPTIONS.map((option) => ({ ...option })),
    languages: WHISPER_LANGUAGE_OPTIONS.map((option) => ({ ...option })),
    defaults: {
      model,
      quantization: settings.defaultWhisperQuantization ?? DEFAULT_WHISPER_QUANTIZATION,
      language: isParakeetModel(model)
        ? WHISPER_AUTO_LANGUAGE_VALUE
        : getWhisperLanguageSelectValue(settings.defaultWhisperLanguage),
    },
    hasProjectCaptions: mediaTranscriptionService.hasTranscriptCaptions(),
  }
}

function transcriptionRun(values: TranscribeValues) {
  return {
    model: values.model,
    quantization: values.quantization,
    language:
      getWhisperLanguageSettingValue(
        isParakeetModel(values.model) ? WHISPER_AUTO_LANGUAGE_VALUE : values.language,
      ) || undefined,
  }
}

/** The media card's Generate transcript: every target in turn, captions after if asked. */
async function transcribeMedia(
  mediaIds: string[],
  values: TranscribeValues,
  notify: (notice: Notice) => void,
): Promise<void> {
  const targets = mediaOfIds(mediaIds)
  let succeeded = 0
  let failed = 0
  let lastError: string | null = null
  for (const target of targets) {
    try {
      const result = await runMediaTranscriptionJob(target.id, {
        ...transcriptionRun(values),
        onModelFallback: () =>
          notify({ type: 'info', message: t('transcript.largeTurboFallback') }),
      })
      if (result.status === 'cancelled') continue
      succeeded += 1
      if (values.captions) {
        await mediaTranscriptionService.captionUncaptionedClips(target.id).catch(() => {})
      }
    } catch (error) {
      lastError = isTranscriptionOutOfMemoryError(error)
        ? TRANSCRIPTION_OOM_HINT
        : error instanceof Error
          ? error.message
          : t('media.card.transcribeFailed')
      failed += 1
    }
  }
  const store = useMediaLibraryStore.getState()
  if (failed === 0 && succeeded > 0) {
    store.showNotification({
      type: 'success',
      message:
        targets.length === 1
          ? t('media.card.transcriptReadyFor', { name: targets[0]!.fileName })
          : t('media.card.transcriptsReady', { count: succeeded }),
    })
  } else if (failed > 0) {
    store.showNotification({
      type: 'error',
      message:
        targets.length === 1
          ? (lastError ?? t('media.card.transcribeFailed'))
          : t('media.card.transcriptionFailedFor', { failed, total: targets.length }),
    })
  }
}

async function deleteTranscripts(mediaIds: string[]): Promise<void> {
  const store = useMediaLibraryStore.getState()
  const targets = mediaOfIds(mediaIds).filter(
    (media) => store.transcriptStatus.get(media.id) === 'ready',
  )
  let failures = 0
  for (const item of targets) {
    try {
      await mediaTranscriptionService.deleteTranscript(item.id)
      store.setTranscriptStatus(item.id, 'idle')
      store.clearTranscriptProgress(item.id)
    } catch {
      failures += 1
    }
  }
  if (failures === 0 && targets.length === 1) {
    store.showNotification({
      type: 'success',
      message: t('media.card.transcriptDeletedFor', { name: targets[0]!.fileName }),
    })
  } else if (failures === 0 && targets.length > 1) {
    store.showNotification({
      type: 'success',
      message: t('media.card.transcriptsDeleted', { count: targets.length }),
    })
  } else if (failures > 0) {
    store.showNotification({
      type: 'error',
      message:
        failures === targets.length
          ? t('media.card.transcriptDeleteFailed')
          : t('media.card.transcriptDeleteFailedFor', { failed: failures, total: targets.length }),
    })
  }
}

// --- catalogs ----------------------------------------------------------------

function catalogs() {
  return {
    text: TEXT_STYLE_PRESETS.map(({ id, label, previewKind, layout, sample }) => ({
      id,
      label,
      previewKind,
      layout,
      sample,
    })),
    effects: {
      presets: EFFECT_PRESETS.map((preset) => ({
        id: preset.id,
        name: preset.name,
        key: `preset:${preset.id}`,
      })),
      categories: getGpuCategoriesWithEffects().map(({ category, effects }) => ({
        category,
        effects: effects.map((effect) => ({ id: effect.id, name: effect.name, key: effect.id })),
      })),
    },
    transitions: TRANSITION_CATEGORY_ORDER.map((category) => {
      const info = TRANSITION_CATEGORY_INFO[category]
      return {
        category,
        title: info ? t(info.titleKey) : category,
        transitions: (getTransitionConfigsByCategory()[category] ?? []).map((config) => {
          const renderer = transitionRegistry.getRenderer(config.id)
          return {
            id: config.id,
            label: config.label,
            description: config.description,
            icon: config.icon,
            direction: config.direction ?? config.defaultDirection ?? null,
            key: `${config.id}:${config.direction ?? config.defaultDirection ?? ''}`,
            preview: Boolean(renderer?.gpuTransitionId || renderer?.renderCanvas),
          }
        }),
      }
    }).filter((category) => category.transitions.length > 0),
  }
}

type EffectSpec = { gpuEffectType: string; target: Record<string, number | boolean | string> }

function effectSpecs(key: string): EffectSpec[] {
  if (key.startsWith('preset:')) {
    const preset = EFFECT_PRESETS.find((entry) => `preset:${entry.id}` === key)
    return (preset?.effects ?? [])
      .filter((effect): effect is GpuEffect => effect.type === 'gpu-effect')
      .map((effect) => ({
        gpuEffectType: effect.gpuEffectType,
        target: effect.params as EffectSpec['target'],
      }))
  }
  const definition = getGpuEffect(key)
  return definition ? [{ gpuEffectType: key, target: getShowcaseParams(definition) }] : []
}

/** Draws an effect over the sample frame at `strength` (0 original, 1 showcase). */
async function effectFrame(key: string, strength: number): Promise<CanvasImageSource | null> {
  const sample = await getEffectPreviewSample()
  if (!sample) return null
  const pipeline = await ensureEffectPreviewPipeline()
  const specs = effectSpecs(key)
  if (pipeline && specs.length > 0) {
    const instances: GpuEffectInstance[] = specs.map((spec, index) => ({
      id: `preview-${index}`,
      type: spec.gpuEffectType,
      name: spec.gpuEffectType,
      enabled: true,
      params: blendParams(spec.gpuEffectType, spec.target, strength),
    }))
    const result = pipeline.applyEffectsToCanvas(sample, instances)
    if (result) return result
  }
  return sample
}

const BRIGHT_POSTER_IDS = new Set(['fade', 'dipToColorDissolve', 'flip'])

/** Draws a transition between the sample stills at `progress`, or null when it has no preview. */
async function transitionFrame(key: string, progress: number): Promise<CanvasImageSource | null> {
  const [id, rawDirection] = key.split(':')
  const direction = (rawDirection || undefined) as
    | WipeDirection
    | SlideDirection
    | FlipDirection
    | undefined
  const frames = await getSampleFrames()
  if (!frames || !id) return null
  const renderer = transitionRegistry.getRenderer(id)
  await ensureGpuTransitionPipeline()
  const pipeline = getReadyGpuTransitionPipeline()
  const gpuId = renderer?.gpuTransitionId
  if (gpuId && pipeline?.has(gpuId)) {
    const result = pipeline.render(
      gpuId,
      frames.a,
      frames.b,
      progress,
      PREVIEW_WIDTH,
      PREVIEW_HEIGHT,
      direction,
    )
    if (result) return result
  }
  if (!renderer?.renderCanvas) return null
  const out = new OffscreenCanvas(PREVIEW_WIDTH, PREVIEW_HEIGHT)
  const context = out.getContext('2d')
  if (!context) return null
  renderer.renderCanvas(context, frames.a, frames.b, progress, direction, {
    width: PREVIEW_WIDTH,
    height: PREVIEW_HEIGHT,
  })
  return out
}

/**
 * Frames side by side in one JPEG, a tile each: the catalog's posters in one
 * upload, or one entry's hover sweep.
 */
async function sprite(
  context: NativeContext,
  tiles: Array<() => Promise<CanvasImageSource | null>>,
  columns: number,
) {
  const rows = Math.max(1, Math.ceil(tiles.length / columns))
  const canvas = new OffscreenCanvas(columns * PREVIEW_WIDTH, rows * PREVIEW_HEIGHT)
  const drawing = canvas.getContext('2d')
  if (!drawing) return null
  const drawn: boolean[] = []
  for (const [index, tile] of tiles.entries()) {
    // Each tile is drawn before the next renders: the GPU paths reuse one output canvas.
    const image = await tile().catch(() => null)
    drawn.push(image !== null)
    if (!image) continue
    const x = (index % columns) * PREVIEW_WIDTH
    const y = Math.floor(index / columns) * PREVIEW_HEIGHT
    drawing.drawImage(image, x, y, PREVIEW_WIDTH, PREVIEW_HEIGHT)
  }
  const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.85 })
  const { ref } = await context.upload(blob)
  return { ref, columns, tileWidth: PREVIEW_WIDTH, tileHeight: PREVIEW_HEIGHT, drawn }
}

const SWEEP_FRAMES = 16

async function posters(context: NativeContext, kind: string) {
  if (kind === 'effects') {
    const { effects } = catalogs()
    const keys = [
      ...effects.presets.map((preset) => preset.key),
      ...effects.categories.flatMap((category) => category.effects.map((effect) => effect.key)),
    ]
    const result = await sprite(
      context,
      keys.map((key) => () => effectFrame(key, 1)),
      8,
    )
    return result && { ...result, keys }
  }
  const keys = catalogs().transitions.flatMap((category) =>
    category.transitions.filter((entry) => entry.preview).map((entry) => entry.key),
  )
  const result = await sprite(
    context,
    keys.map(
      (key) => () => transitionFrame(key, BRIGHT_POSTER_IDS.has(key.split(':')[0]!) ? 0.1 : 0.5),
    ),
    8,
  )
  return result && { ...result, keys }
}

/** One entry's hover animation: a triangle sweep for effects, A to B for transitions. */
async function sweep(context: NativeContext, kind: string, key: string) {
  const tiles = Array.from({ length: SWEEP_FRAMES }, (_, index) => {
    const phase = index / (SWEEP_FRAMES - 1)
    return kind === 'effects' ? () => effectFrame(key, phase) : () => transitionFrame(key, phase)
  })
  return sprite(context, tiles, SWEEP_FRAMES)
}

function canvasSize() {
  const project = useProjectStore.getState().currentProject
  const activeId = useCompositionNavigationStore.getState().activeCompositionId
  const composition = activeId
    ? useCompositionsStore.getState().getComposition(activeId)
    : undefined
  return resolveGeneratedLayerCanvasSize(composition, project?.metadata)
}

function addText(presetId: string | undefined): boolean {
  const { tracks } = useItemsStore.getState()
  const { fps } = useTimelineSettingsStore.getState()
  const selection = useSelectionStore.getState()
  const project = useProjectStore.getState().currentProject
  const track = createOverlayLayerTrack({ tracks, activeTrackId: selection.activeTrackId })
  if (!track) return false
  const preset = presetId ? TEXT_STYLE_PRESETS.find((entry) => entry.id === presetId) : undefined
  const item: TextItem = createTextTemplateItem({
    placement: {
      trackId: track.trackId,
      from: Math.max(0, usePlaybackStore.getState().currentFrame),
      durationInFrames: getDefaultGeneratedLayerDurationInFrames(fps),
      canvasWidth: project?.metadata.width ?? DEFAULT_PROJECT_WIDTH,
      canvasHeight: project?.metadata.height ?? DEFAULT_PROJECT_HEIGHT,
      fps,
    },
    label: preset?.label,
    text: t('editor.textSection.defaultText'),
    textStylePresetId: preset?.id,
  })
  addItemOnNewTrack(item, track.tracks)
  selection.setActiveTrack(track.trackId)
  selection.selectItems([item.id])
  return true
}

function addShape(shapeType: ShapeType, preset: string | undefined): boolean {
  const { tracks } = useItemsStore.getState()
  const { fps } = useTimelineSettingsStore.getState()
  const selection = useSelectionStore.getState()
  const track = createOverlayLayerTrack({ tracks, activeTrackId: selection.activeTrackId })
  if (!track) return false
  const { width, height } = canvasSize()
  const placement = {
    trackId: track.trackId,
    from: Math.max(0, usePlaybackStore.getState().currentFrame),
    durationInFrames: getDefaultGeneratedLayerDurationInFrames(fps),
    canvasWidth: width,
    canvasHeight: height,
    shapeType,
  }
  const item: ShapeItem =
    preset === 'solid'
      ? createDefaultSolidColorItem(placement)
      : preset === 'gradient'
        ? createDefaultGradientItem(placement)
        : createDefaultShapeItem(placement)
  addItemOnNewTrack(item, track.tracks)
  selection.setActiveTrack(track.trackId)
  selection.selectItems([item.id])
  return true
}

/** A GPU effect on the selected visual clips, or on an adjustment layer when none are. */
function addGpuEffect(gpuEffectId: string): void {
  const { selectedItemIds } = useSelectionStore.getState()
  const { itemById } = useItemsStore.getState()
  const visual = selectedItemIds.filter((id) => {
    const item = itemById[id]
    return item && item.type !== 'audio'
  })
  const effect: GpuEffect = {
    type: 'gpu-effect',
    gpuEffectType: gpuEffectId,
    params: getGpuEffectDefaultParams(gpuEffectId),
  }
  if (visual.length > 0) visual.forEach((id) => addEffect(id, effect))
  else addAdjustmentLayer([effect])
}

function transitionTarget() {
  const { selectedItemIds } = useSelectionStore.getState()
  const info =
    selectedItemIds.length === 1
      ? resolveTransitionTargetFromSelection({
          selectedItemIds,
          items: useItemsStore.getState().items,
          transitions: useTransitionsStore.getState().transitions,
          timelineFps: useTimelineSettingsStore.getState().fps,
        })
      : null
  const valid = !!info && (info.hasExisting || info.canApply)
  const count = selectedItemIds.length
  return {
    valid,
    hint: valid
      ? t('editor.transitions.hintClickToApply')
      : info?.reason
        ? t('editor.transitions.hintUnavailable', { reason: info.reason })
        : count === 1
          ? t('editor.transitions.hintSelectOne')
          : count > 1
            ? t('editor.transitions.hintSelectSingle')
            : t('editor.transitions.hintSelectClip'),
  }
}

function applyTransition(presentation: string, direction: string | null): boolean {
  const info = resolveTransitionTargetFromSelection({
    selectedItemIds: useSelectionStore.getState().selectedItemIds,
    items: useItemsStore.getState().items,
    transitions: useTransitionsStore.getState().transitions,
    timelineFps: useTimelineSettingsStore.getState().fps,
  })
  if (!info || (!info.hasExisting && !info.canApply)) return false
  const dir = (direction ?? undefined) as WipeDirection | SlideDirection | FlipDirection | undefined
  if (info.hasExisting && info.existingTransitionId) {
    updateTransition(info.existingTransitionId, {
      presentation: presentation as never,
      direction: dir,
    })
    return true
  }
  return addTransition(
    info.leftClipId,
    info.rightClipId,
    'crossfade',
    info.suggestedDurationInFrames,
    presentation as never,
    dir,
  )
}

function stickers() {
  const s = useLottieBrowserStore.getState()
  return {
    category: s.category,
    query: s.query,
    page: s.page,
    pageSize: LOTTIE_PAGE_SIZE,
    items: s.items,
    status: s.status,
    error: s.error,
    hasFetched: s.hasFetched,
    totalCount: s.totalCount,
    importingIds: s.importingIds,
    importedIds: s.importedIds,
    failedIds: s.failedIds,
  }
}

// --- transcript --------------------------------------------------------------

type MediaStatus = 'loading' | 'ready' | 'needs' | 'error' | 'transcribing'

interface MediaEntry {
  status: MediaStatus
  transcript?: MediaTranscript
  errorMessage?: string
}

const PARAGRAPH_GAP_SECONDS = 0.6
const SEGMENT_SOFT_MAX_WORDS = 28
const SEGMENT_HARD_MAX_WORDS = 40
const SENTENCE_END = /[.?!]["')\]]?$/

function hasWordTimings(
  transcript: MediaTranscript | null | undefined,
): transcript is MediaTranscript {
  return !!transcript && transcript.segments.some((segment) => (segment.words?.length ?? 0) > 0)
}

/** The transcript panel's paragraphs: `buildSegments` in transcript-segments.ts. */
function segmentsOf(tokens: readonly TranscriptToken[], fps: number) {
  const segments: Array<{
    key: string
    startFrame: number
    startSeconds: number
    firstIndex: number
    lastIndex: number
    isClipStart: boolean
  }> = []
  let words = 0
  tokens.forEach((token, index) => {
    const previous = index > 0 ? tokens[index - 1] : undefined
    const current = segments.at(-1)
    const clipChange = !!previous && previous.itemId !== token.itemId
    const pause = !!previous && token.sourceStart - previous.sourceEnd >= PARAGRAPH_GAP_SECONDS
    const wrap = !!previous && words >= SEGMENT_SOFT_MAX_WORDS && SENTENCE_END.test(previous.text)
    if (!current || clipChange || pause || wrap || words >= SEGMENT_HARD_MAX_WORDS) {
      segments.push({
        key: token.key,
        startFrame: token.startFrame,
        startSeconds: token.startFrame / fps,
        firstIndex: index,
        lastIndex: index,
        isClipStart: clipChange,
      })
      words = 1
    } else {
      current.lastIndex = index
      words += 1
    }
  })
  return segments
}

/**
 * The transcript tab's document: the words of the selected clips (or every
 * clip), their staged deletions and what's being transcribed, sent whenever
 * one changes. Word selection and the playhead highlight stay in the shell.
 */
class TranscriptSession {
  private scope: 'selection' | 'project' = 'selection'
  private mediaState: Record<string, MediaEntry> = {}
  private readonly requested = new Set<string>()
  private items: TranscriptableItem[] = []
  private tokens: TranscriptToken[] = []
  private tokensFor = ''
  private stops: Array<() => void> = []

  constructor(
    private readonly send: (payload: unknown) => void,
    private readonly notify: (notice: Notice) => void,
  ) {}

  open(scope: 'selection' | 'project'): void {
    this.close()
    this.scope = scope
    const changed = () => this.refresh()
    this.stops = [
      useSelectionStore.subscribe(changed),
      useItemsStore.subscribe(changed),
      useTimelineSettingsStore.subscribe(changed),
      useTranscriptIgnoreStore.subscribe(changed),
      mediaTranscriptionService.onTranscriptChanged((mediaId) => {
        if (!this.requested.delete(mediaId)) return
        const next = { ...this.mediaState }
        delete next[mediaId]
        this.mediaState = next
        this.refresh()
      }),
    ]
    this.refresh()
  }

  close(): void {
    this.stops.forEach((stop) => stop())
    this.stops = []
  }

  setScope(scope: 'selection' | 'project'): void {
    this.scope = scope
    this.refresh()
  }

  private transcriptable(): TranscriptableItem[] {
    const { items, itemById } = useItemsStore.getState()
    return this.scope === 'project'
      ? items.filter(isTranscriptableItem).toSorted((a, b) => a.from - b.from)
      : useSelectionStore
          .getState()
          .selectedItemIds.map((id) => itemById[id])
          .filter(isTranscriptableItem)
  }

  private mediaIds(): string[] {
    return Array.from(new Set(this.items.map((item) => item.mediaId))).sort()
  }

  private queued = false

  refresh(): void {
    if (this.queued) return
    this.queued = true
    queueMicrotask(() => {
      this.queued = false
      this.flush()
    })
  }

  private flush(): void {
    this.items = this.transcriptable()
    const fps = useTimelineSettingsStore.getState().fps
    const mediaIds = this.mediaIds()
    this.load(mediaIds)
    const signature = JSON.stringify([
      fps,
      this.items.map((item) => [
        item.id,
        item.from,
        item.durationInFrames,
        item.sourceStart,
        item.speed,
      ]),
      mediaIds.map((id) => [id, this.mediaState[id]?.status]),
    ])
    if (signature !== this.tokensFor) {
      this.tokensFor = signature
      const transcripts: Record<string, MediaTranscript | undefined> = {}
      for (const id of mediaIds) transcripts[id] = this.mediaState[id]?.transcript
      this.tokens = buildTranscriptTokens(this.items, transcripts, fps)
    }
    const ranges = useTranscriptIgnoreStore.getState().ranges
    const tokens = this.tokens
    const needs = mediaIds.filter((id) => {
      const status = this.mediaState[id]?.status
      return status === 'needs' || status === 'error'
    })
    const busy = mediaIds.some((id) => {
      const status = this.mediaState[id]?.status
      return status === 'loading' || status === 'transcribing'
    })
    const coverage =
      this.scope === 'selection' && mediaIds.length === 1 && tokens.length > 0
        ? tokens.reduce(
            (span, token) => ({
              start: Math.min(span.start, token.sourceStart),
              end: Math.max(span.end, token.sourceEnd),
            }),
            { start: Number.POSITIVE_INFINITY, end: 0 },
          )
        : null
    this.send({
      scope: this.scope,
      clipCount: this.items.length,
      tokens: tokens.map((token, index) => {
        const next = tokens[index + 1]
        return {
          key: token.key,
          itemId: token.itemId,
          text: token.text,
          startFrame: token.startFrame,
          endFrame: token.endFrame,
          space:
            !!next &&
            next.itemId === token.itemId &&
            needsTranscriptWordSeparator(token.text, next.text),
          ignored: isSpanIgnored(token.sourceStart, token.sourceEnd, ranges[token.mediaId]),
        }
      }),
      segments: segmentsOf(tokens, fps),
      coverage,
      ignoredSpanCount: countIgnoredSpans(ranges),
      ignoredSeconds: totalIgnoredSeconds(ranges),
      needsTranscription: needs.length,
      busy,
      error:
        needs.map((id) => this.mediaState[id]).find((entry) => entry?.status === 'error')
          ?.errorMessage ?? null,
      fileName:
        needs.length === 1
          ? (this.items.find((item) => item.mediaId === needs[0])?.label ??
            t('transcript.selectedClip', { defaultValue: 'Selected clip' }))
          : t('transcript.selectedClips', {
              defaultValue: '{{count}} selected clips',
              count: needs.length,
            }),
    })
  }

  private load(mediaIds: string[]): void {
    const missing = mediaIds.filter((id) => !this.requested.has(id))
    if (missing.length === 0) return
    for (const id of missing) {
      this.requested.add(id)
      this.mediaState = { ...this.mediaState, [id]: { status: 'loading' } }
    }
    for (const mediaId of missing) {
      void mediaTranscriptionService
        .getTranscript(mediaId)
        .then((transcript) => {
          if (transcript)
            mediaTranscriptionService.syncExistingTranscriptCaptions(mediaId, transcript)
          this.mediaState = {
            ...this.mediaState,
            [mediaId]: hasWordTimings(transcript)
              ? { status: 'ready', transcript }
              : { status: 'needs' },
          }
        })
        .catch((error: unknown) => {
          this.mediaState = {
            ...this.mediaState,
            [mediaId]: {
              status: 'error',
              errorMessage:
                error instanceof Error && error.message.trim()
                  ? error.message
                  : t('transcript.toastTranscribeFailed'),
            },
          }
        })
        .finally(() => this.refresh())
    }
  }

  private slice(params: Params): TranscriptToken[] {
    return getSelectedTokenSlice(
      this.tokens,
      Number(params.anchor ?? -1),
      Number(params.focus ?? -1),
    )
  }

  toggleIgnore(params: Params): void {
    const slice = this.slice(params)
    if (slice.length === 0) return
    const ranges = buildRemovalRangesByMediaId(slice)
    const all = useTranscriptIgnoreStore.getState().ranges
    const allIgnored = slice.every((token) =>
      isSpanIgnored(token.sourceStart, token.sourceEnd, all[token.mediaId]),
    )
    if (allIgnored) useTranscriptIgnoreStore.getState().restore(ranges)
    else useTranscriptIgnoreStore.getState().ignore(ranges)
  }

  copy(params: Params): boolean {
    const slice = this.slice(params)
    if (slice.length === 0) return false
    const { itemById } = useItemsStore.getState()
    const fps = useTimelineSettingsStore.getState().fps
    const clones = buildTranscriptClipboardItems(slice, itemById, fps)
    if (clones.length === 0) return false
    const cut = params.cut === true
    useClipboardStore
      .getState()
      .copyItems(clones, usePlaybackStore.getState().currentFrame, cut ? 'cut' : 'copy')
    const count = slice.length
    if (!cut) {
      this.notify({
        type: 'success',
        message: t('transcript.toastCopied', { defaultValue: 'Copied {{count}} words', count }),
      })
      return true
    }
    try {
      removeTranscriptRangesFromItems(
        Array.from(new Set(slice.map((token) => token.itemId))),
        buildRemovalRangesByMediaId(slice),
      )
    } catch {
      this.notify({ type: 'error', message: t('transcript.toastRemoveFailed') })
      return false
    }
    this.notify({
      type: 'success',
      message: t('transcript.toastCut', { defaultValue: 'Cut {{count}} words', count }),
    })
    return true
  }

  apply(): void {
    const ignored = new Set(Object.keys(useTranscriptIgnoreStore.getState().ranges))
    if (ignored.size === 0) return
    const origins = new Set(
      useItemsStore
        .getState()
        .items.filter((item) => isTranscriptableItem(item) && ignored.has(item.mediaId))
        .map((item) => item.originId ?? item.id),
    )
    let result: { removedItemCount: number } | null
    try {
      result = useTranscriptIgnoreStore.getState().commit()
    } catch {
      this.notify({ type: 'error', message: t('transcript.toastRemoveFailed') })
      return
    }
    if (!result || result.removedItemCount === 0) {
      this.notify({ type: 'info', message: t('transcript.toastNothingRemoved') })
      return
    }
    // Re-select every surviving piece of the edited clips so the document stays whole.
    if (this.scope === 'selection') {
      const survivors = useItemsStore
        .getState()
        .items.filter((item: TimelineItem) => origins.has(item.originId ?? item.id))
        .map((item) => item.id)
      if (survivors.length > 0) useSelectionStore.getState().selectItems(survivors)
    }
    this.notify({
      type: 'success',
      message: t('transcript.toastRemoved', { count: result.removedItemCount }),
    })
  }

  search(query: string) {
    const { spans, approximate } = findTranscriptWordMatches(
      this.tokens.map((token) => token.text),
      query,
    )
    return { spans, approximate }
  }

  transcribe(values: TranscribeValues): void {
    const targets = this.mediaIds().filter((id) => {
      const status = this.mediaState[id]?.status
      return status === 'needs' || status === 'error'
    })
    for (const id of targets) {
      this.requested.add(id)
      this.mediaState = { ...this.mediaState, [id]: { status: 'transcribing' } }
    }
    this.refresh()
    for (const mediaId of targets) {
      void runMediaTranscriptionJob(mediaId, {
        ...transcriptionRun(values),
        onModelFallback: () =>
          this.notify({ type: 'info', message: t('transcript.largeTurboFallback') }),
      })
        .then((result) => {
          this.mediaState = {
            ...this.mediaState,
            [mediaId]:
              result.status === 'cancelled' || !hasWordTimings(result.transcript)
                ? { status: 'needs' }
                : { status: 'ready', transcript: result.transcript },
          }
        })
        .catch((error: unknown) => {
          const errorMessage = isTranscriptionOutOfMemoryError(error)
            ? TRANSCRIPTION_OOM_HINT
            : error instanceof Error && error.message.trim()
              ? error.message
              : t('transcript.toastTranscribeFailed')
          this.mediaState = { ...this.mediaState, [mediaId]: { status: 'error', errorMessage } }
          this.notify({ type: 'error', message: errorMessage })
        })
        .finally(() => this.refresh())
    }
  }

  cancel(): void {
    for (const mediaId of this.mediaIds()) cancelMediaTranscriptionJob(mediaId)
  }
}

// --- AI ----------------------------------------------------------------------

const MUSIC_PROMPT_PRESETS = [
  'lofiChill',
  'pop80s',
  'rock90s',
  'upbeatEdm',
  'country',
  'lofiElectro',
] as const

interface Generation {
  id: string
  list: 'tts' | 'music'
  file: File
  url: string
  byteSize: number
  duration: number
  summary: string
  details: string
  tags: string[]
  savedMediaId: string | null
  saving: boolean
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

/** The AI tab's generators, with their history kept here until saved or cleared. */
class AiStudio {
  private readonly generations = new Map<string, Generation>()
  private order: string[] = []
  private music: AbortController | null = null
  private progress: Record<'tts' | 'music', { message: string | null; fraction: number | null }> = {
    tts: { message: null, fraction: null },
    music: { message: null, fraction: null },
  }
  private errors: Record<'tts' | 'music', string | null> = { tts: null, music: null }
  private running: Record<'tts' | 'music', boolean> = { tts: false, music: false }
  private audio: HTMLAudioElement | null = null
  private playing: string | null = null

  constructor(private readonly send: (payload: unknown) => void) {}

  describe() {
    const musicModel = getMusicgenModelDefinition(DEFAULT_MUSICGEN_MODEL)
    const locale = i18n.language
    return {
      engine: getStoredTtsEngine(),
      defaultText: t('editor.aiPanel.defaultTtsPrompt'),
      engines: [
        {
          value: 'kokoro',
          label: t('editor.tts.kokoroOption'),
          supported: kokoroTtsService.isSupported(),
          unsupported: t('editor.tts.kokoroUnsupported'),
          runtime: 'Kokoro TTS Best',
          backend: 'WebGPU',
          speed: [0.5, 2],
        },
        {
          value: 'moss',
          label: t('editor.tts.mossOption'),
          supported: mossTtsService.isSupported(),
          unsupported: t('editor.tts.mossUnsupported'),
          runtime: 'MOSS Nano',
          backend: 'CPU',
          speed: null,
        },
        {
          value: 'supertonic',
          label: t('editor.tts.supertonicOption', {
            defaultValue: 'Supertonic 3 (31 languages, local ONNX)',
          }),
          supported: supertonicTtsService.isSupported(),
          unsupported: t('editor.tts.supertonicUnsupported'),
          runtime: 'Supertonic 3',
          backend: 'WebGPU/WASM',
          speed: [0.8, 1.3],
        },
      ].map((engine) => ({
        ...engine,
        runsLocally: t('editor.aiPanel.runsLocally', {
          runtime: engine.runtime,
          backend: engine.backend,
        }),
      })),
      voices: {
        kokoro: KOKORO_TTS_VOICE_OPTIONS.map((option) => ({ ...option })),
        moss: MOSS_TTS_VOICE_OPTIONS.map((option) => ({ ...option })),
        supertonic: SUPERTONIC_TTS_VOICE_OPTIONS.map((option) => ({ ...option })),
      },
      defaultVoices: { kokoro: 'af_heart', moss: 'Xiaoyu', supertonic: 'M3' },
      languages: SUPERTONIC_TTS_LANGUAGE_OPTIONS.map((option) => ({
        value: option.value,
        label: getLanguageDisplayName(
          option.value,
          option.label,
          locale,
          t('editor.tts.autoDetectLanguage', { defaultValue: 'Auto detect' }),
        ),
      })),
      tags: SUPERTONIC_TTS_EXPRESSIVE_TAG_OPTIONS.map((option) => ({ ...option })),
      music: {
        supported: musicgenService.isSupported(),
        presets: MUSIC_PROMPT_PRESETS.map((key) => ({
          label: t(`editor.aiPanel.musicPresets.${key}Label`),
          prompt: t(`editor.aiPanel.musicPresets.${key}Prompt`),
        })),
        models: MUSICGEN_MODEL_OPTIONS.map((option) => ({
          label: option.label,
          download: option.downloadLabel,
        })),
        min: musicModel.minDurationSeconds,
        max: musicModel.maxDurationSeconds,
        default: Math.min(
          musicModel.maxDurationSeconds,
          Math.max(musicModel.minDurationSeconds, musicModel.defaultDurationSeconds),
        ),
      },
    }
  }

  emit(): void {
    const list = (which: 'tts' | 'music') =>
      this.order
        .map((id) => this.generations.get(id))
        .filter((entry): entry is Generation => entry?.list === which)
        .map(({ file: _file, url: _url, list: _list, ...rest }) => ({
          ...rest,
          playing: rest.id === this.playing,
        }))
    const totals = (which: 'tts' | 'music') =>
      list(which).reduce((sum, entry) => sum + entry.byteSize, 0)
    this.send({
      running: this.running,
      progress: this.progress,
      errors: this.errors,
      tts: list('tts'),
      music: list('music'),
      ttsHistory: t('editor.aiPanel.history', {
        count: list('tts').length,
        size: formatBytes(totals('tts')),
      }),
      musicHistory: t('editor.aiPanel.musicHistory', {
        count: list('music').length,
        size: formatBytes(totals('music')),
      }),
    })
  }

  private add(generation: Generation): void {
    this.generations.set(generation.id, generation)
    this.order = [generation.id, ...this.order]
  }

  async speak(params: Params): Promise<void> {
    if (this.running.tts) return
    const engine = String(params.engine) as StoredTtsEngine
    const text = String(params.text ?? '').trim()
    setStoredTtsEngine(engine)
    this.errors.tts = null
    if (!useMediaLibraryStore.getState().currentProjectId) {
      this.errors.tts = t('editor.tts.errors.openProject')
      return this.emit()
    }
    if (!text) {
      this.errors.tts = t('editor.tts.errors.enterText')
      return this.emit()
    }
    const service =
      engine === 'kokoro'
        ? kokoroTtsService
        : engine === 'moss'
          ? mossTtsService
          : supertonicTtsService
    if (!service.isSupported()) {
      this.errors.tts = t(`editor.tts.errors.${engine}Unsupported`)
      return this.emit()
    }
    const voice = String(params.voice)
    const speed = Number(params.speed ?? 1)
    const onProgress = (message: string) => {
      this.progress.tts = { message, fraction: null }
      this.emit()
    }
    this.running.tts = true
    this.progress.tts = { message: t('editor.tts.progressPreparing'), fraction: null }
    this.emit()
    try {
      const result =
        engine === 'kokoro'
          ? await kokoroTtsService.generateSpeechFile({
              text,
              voice: voice as KokoroTtsVoice,
              speed,
              model: KOKORO_TTS_BEST_MODEL,
              onProgress,
            })
          : engine === 'moss'
            ? await mossTtsService.generateSpeechFile({
                text,
                voice: voice as MossTtsVoice,
                speed: 1,
                onProgress,
              })
            : await supertonicTtsService.generateSpeechFile({
                text,
                voice: voice as SupertonicTtsVoice,
                language: String(params.language ?? 'auto') as SupertonicTtsLanguageSelection,
                speed,
                onProgress,
              })
      const voiceLabel =
        engine === 'kokoro'
          ? getKokoroTtsVoiceOption(voice as KokoroTtsVoice).label
          : engine === 'moss'
            ? getMossTtsVoiceOption(voice as MossTtsVoice).label
            : (SUPERTONIC_TTS_VOICE_OPTIONS.find((option) => option.value === voice)?.label ??
              voice)
      const modelLabel =
        engine === 'kokoro'
          ? getKokoroTtsModelOption(KOKORO_TTS_BEST_MODEL).label
          : engine === 'moss'
            ? 'Multilingual Nano'
            : 'Supertonic 3'
      const { blob, file, duration } = result
      this.add({
        id: crypto.randomUUID(),
        list: 'tts',
        file,
        url: URL.createObjectURL(blob),
        byteSize: blob.size,
        duration,
        summary: text,
        details: `${voiceLabel} / ${modelLabel} / ${duration > 0 ? `${duration.toFixed(1)}s` : '-'} / ${formatBytes(blob.size)}`,
        tags:
          engine === 'kokoro'
            ? [
                'ai-generated',
                'kokoro-tts',
                'tts-engine:kokoro',
                `kokoro-quality:${KOKORO_TTS_BEST_MODEL}`,
                `kokoro-voice:${voice}`,
              ]
            : engine === 'moss'
              ? ['ai-generated', 'moss-tts', 'tts-engine:moss', `moss-voice:${voice}`]
              : [
                  'ai-generated',
                  'supertonic-tts',
                  'tts-engine:supertonic',
                  `supertonic-voice:${voice}`,
                ],
        savedMediaId: null,
        saving: false,
      })
    } catch (error) {
      this.errors.tts =
        error instanceof Error ? error.message : t('editor.tts.errors.generateFailed')
    } finally {
      this.running.tts = false
      this.progress.tts = { message: null, fraction: null }
      this.emit()
    }
  }

  async compose(params: Params): Promise<void> {
    if (this.running.music || !useMediaLibraryStore.getState().currentProjectId) return
    const prompt = String(params.prompt ?? '').trim()
    this.errors.music = null
    if (!prompt) {
      this.errors.music = t('editor.aiPanel.errors.describeMusic')
      return this.emit()
    }
    if (!musicgenService.isSupported()) {
      this.errors.music = t('editor.aiPanel.errors.musicgenUnsupported')
      return this.emit()
    }
    const seconds = Number(params.seconds)
    const abort = (this.music = new AbortController())
    this.running.music = true
    this.progress.music = { message: t('editor.aiPanel.progressPreparingMusic'), fraction: null }
    this.emit()
    try {
      const { blob, file, duration } = await musicgenService.generateMusicFile({
        prompt,
        model: DEFAULT_MUSICGEN_MODEL,
        durationSeconds: seconds,
        onProgress: (stage, fraction) => {
          this.progress.music = { message: stage, fraction: fraction ?? null }
          this.emit()
        },
        signal: abort.signal,
      })
      const modelLabel =
        MUSICGEN_MODEL_OPTIONS.find((option) => option.value === DEFAULT_MUSICGEN_MODEL)?.label ??
        DEFAULT_MUSICGEN_MODEL
      this.add({
        id: crypto.randomUUID(),
        list: 'music',
        file,
        url: URL.createObjectURL(blob),
        byteSize: blob.size,
        duration,
        summary: prompt,
        details: `${modelLabel} / target ${seconds}s / ${duration > 0 ? `${duration.toFixed(1)}s` : '-'} / ${formatBytes(blob.size)}`,
        tags: [
          'ai-generated',
          'musicgen',
          `musicgen-model:${DEFAULT_MUSICGEN_MODEL}`,
          `musicgen-target:${seconds}s`,
        ],
        savedMediaId: null,
        saving: false,
      })
    } catch (error) {
      if (!(error instanceof DOMException && error.name === 'AbortError')) {
        this.errors.music =
          error instanceof Error ? error.message : t('editor.aiPanel.errors.generateMusicFailed')
      }
    } finally {
      this.music = null
      this.running.music = false
      this.progress.music = { message: null, fraction: null }
      this.emit()
    }
  }

  cancelMusic(): void {
    this.music?.abort()
  }

  async save(id: string, insert: boolean): Promise<Notice | null> {
    const generation = this.generations.get(id)
    const projectId = useMediaLibraryStore.getState().currentProjectId
    if (!generation || !projectId) return null
    // The insertion point is where the playhead was when asked, not after the import.
    const frame = usePlaybackStore.getState().currentFrame
    generation.saving = true
    this.emit()
    try {
      const { mediaLibraryService } = await importMediaLibraryService()
      const media = await mediaLibraryService.importGeneratedAudio(generation.file, projectId, {
        tags: generation.tags,
      })
      const { loadMediaItems, selectMedia } = useMediaLibraryStore.getState()
      await loadMediaItems()
      selectMedia([media.id])
      generation.savedMediaId = media.id
      if (!insert) {
        return {
          type: 'success',
          message: t('editor.aiPanel.notifications.savedToLibrary', { fileName: media.fileName }),
        }
      }
      const inserted = insertGeneratedAudioOnNewTrack(media, generation.url, frame)
      return inserted
        ? {
            type: 'success',
            message: t('editor.aiPanel.notifications.savedAndAdded', { fileName: media.fileName }),
          }
        : {
            type: 'warning',
            message: t('editor.tts.notifications.savedNoTrack', { fileName: media.fileName }),
          }
    } catch (error) {
      this.errors[generation.list] =
        error instanceof Error ? error.message : t('editor.aiPanel.errors.saveAudioFailed')
      return null
    } finally {
      generation.saving = false
      this.emit()
    }
  }

  remove(ids: string[]): void {
    for (const id of ids) {
      const generation = this.generations.get(id)
      if (!generation || generation.saving) continue
      if (this.playing === id) this.stop()
      // A saved one's URL may be a timeline clip's src.
      if (!generation.savedMediaId) URL.revokeObjectURL(generation.url)
      this.generations.delete(id)
    }
    this.order = this.order.filter((id) => this.generations.has(id))
    this.emit()
  }

  clear(list: string): void {
    this.remove(this.order.filter((id) => this.generations.get(id)?.list === list))
  }

  play(id: string): void {
    const generation = this.generations.get(id)
    this.stop()
    if (!generation) return
    const audio = (this.audio = new Audio(generation.url))
    this.playing = id
    audio.onended = () => {
      this.playing = null
      this.emit()
    }
    void audio.play().catch(() => {
      this.playing = null
      this.emit()
    })
    this.emit()
  }

  stop(): void {
    this.audio?.pause()
    this.audio = null
    if (this.playing) {
      this.playing = null
      this.emit()
    }
  }
}

// --- export ------------------------------------------------------------------

interface ExportState {
  sequenceId: string | null
  mode: ExportMode
  container: ClientVideoContainer
  audioContainer: ClientAudioContainer
  settings: ExportSettings
  subtitleMode: SubtitleExportMode
  renderWholeProject: boolean
}

const codecProbes = new Map<string, Promise<ClientCodec[]>>()

function probeCodecs(width: number, height: number, bitrate: number): Promise<ClientCodec[]> {
  const key = `${width}x${height}@${bitrate}`
  let probe = codecProbes.get(key)
  if (!probe) {
    probe = getSupportedCodecs({ width, height, bitrate })
    probe.catch(() => codecProbes.delete(key))
    codecProbes.set(key, probe)
  }
  return probe
}

function extended(
  state: ExportState,
  subtitleMode: SubtitleExportMode,
  sourceVideo: ExportSettings['sourceVideo'],
): ExtendedExportSettings {
  return {
    ...state.settings,
    sourceVideo,
    mode: state.mode,
    videoContainer: state.mode === 'video' ? state.container : undefined,
    audioContainer: state.mode === 'audio' ? state.audioContainer : undefined,
    subtitleMode: state.mode === 'video' ? subtitleMode : undefined,
    renderWholeProject: state.renderWholeProject,
  }
}

function exportDefaults() {
  const sequenceId = getActiveExportSequenceId()
  const sequence = getExportableSequence(sequenceId)
  return {
    sequenceId,
    mode: 'video',
    container: 'mp4',
    audioContainer: 'mp3',
    subtitleMode: 'burn',
    renderWholeProject: false,
    settings: {
      codec: getDefaultVideoCodec('mp4'),
      quality: 'medium',
      resolution: { width: sequence.width, height: sequence.height },
      rateControl: 'auto',
      smartCopy: true,
    },
  }
}

/** Everything the export dialog derives from its state, as the dialog derives it. */
async function describeExport(state: ExportState) {
  const sequence = getExportableSequence(state.sequenceId)
  const { width, height, fps, tracks, items, transitions, keyframes, inPoint, outPoint } = sequence
  const dominant = findDominantVideoMediaId(items)
  const sourceMedia = dominant ? mediaOf(dominant) : undefined
  const sourceVideo =
    sourceMedia && sourceMedia.bitrate > 0
      ? { bitrate: sourceMedia.bitrate, fps: sourceMedia.fps, codec: sourceMedia.codec }
      : undefined
  const hasInOutPoints = hasInOutRange(inPoint, outPoint)
  const subtitleModeOptions = getSubtitleModeOptions(state.container)
  const subtitleMode = subtitleModeOptions.includes(state.subtitleMode)
    ? state.subtitleMode
    : 'burn'
  const range = getExportRange({
    renderWholeProject: state.renderWholeProject,
    inPoint,
    outPoint,
    timelineDurationFrames: getTimelineDurationFrames(items),
  })
  const { settings } = state
  const resolvedVideoBitrate = resolveVideoBitrate({
    codec: settings.codec,
    quality: settings.quality,
    width: settings.resolution.width,
    height: settings.resolution.height,
    fps,
    rateControl: settings.rateControl,
    customBitrate: settings.videoBitrate,
    sourceVideo,
  })
  const preview = mapToClientSettings({ ...settings, sourceVideo }, fps)
  preview.container = state.container
  const smartCopy = assessSmartCopyEligibility({
    settings: preview,
    tracks,
    items,
    transitions,
    keyframes,
    fps,
    width,
    height,
    inPoint: state.renderWholeProject || !hasInOutPoints ? null : inPoint,
    outPoint: state.renderWholeProject || !hasInOutPoints ? null : outPoint,
    source: sourceMedia,
  })
  const smartCopyWillRun = settings.smartCopy !== false && smartCopy.eligible
  const estimatedFileSizeBytes =
    smartCopyWillRun && sourceMedia
      ? sourceMedia.fileSize
      : estimateFileSize(preview, range.duration / fps)

  let supportedVideoCodecs: ClientCodec[] | null = null
  let supportError: string | null = null
  if (state.mode === 'video') {
    try {
      supportedVideoCodecs = await probeCodecs(
        settings.resolution.width,
        settings.resolution.height,
        resolvedVideoBitrate,
      )
    } catch (error) {
      supportError = error instanceof Error ? error.message : t('export.errors.verifyCodec')
    }
  }
  const containerOptions = getVideoContainerOptions(supportedVideoCodecs, t)
  const codecOptions = getVideoCodecOptions(supportedVideoCodecs, state.container)
  const hasCapabilityData = supportedVideoCodecs !== null && !supportError
  const hasSupportedVideoPath = containerOptions.some((option) => option.supported)
  const container =
    state.mode === 'video' && hasCapabilityData
      ? resolveSupportedContainer(containerOptions, state.container)
      : null
  const codec = smartCopyWillRun ? null : resolveFallbackCodec(codecOptions, settings.codec)

  const preflight = await assessExportPreflight({
    settings: extended(state, subtitleMode, sourceVideo),
    fps,
    composition: {
      fps,
      durationInFrames: range.duration,
      width,
      height,
      tracks,
      transitions,
      keyframes,
    },
    durationFrames: range.duration,
    supportedVideoCodecs: supportedVideoCodecs ?? [],
    brokenMediaIds: useMediaLibraryStore.getState().brokenMediaIds,
    smartCopyAssessment: smartCopy,
  })
  const visible = preflight.checks.filter((check) => check.severity !== 'ok').slice(0, 4)
  return {
    sequences: listExportableSequences(),
    projectWidth: width,
    projectHeight: height,
    fps,
    range,
    hasInOutPoints,
    presets: EXPORT_PRESETS.map((preset) => ({
      ...preset,
      label: t(preset.labelKey),
      resolution: scaledResolution(width, height, preset.scale),
    })),
    activePresetId: findActivePresetId(state.container, settings, width, height),
    resolutionOptions: getResolutionOptions(width, height, t),
    containerOptions,
    codecOptions,
    checkingSupport: false,
    supportError,
    hasSupportedVideoPath,
    corrections: {
      ...(container && container !== state.container ? { container } : {}),
      ...(codec && codec !== settings.codec ? { codec } : {}),
    },
    resolvedVideoBitrate,
    sourceVideo: sourceVideo ?? null,
    smartCopy: {
      eligible: smartCopy.eligible,
      willRun: smartCopyWillRun,
      status: t(`export.settings.smartCopyStatus.${smartCopy.reason}`),
    },
    estimatedFileSizeBytes,
    subtitles: {
      mode: subtitleMode,
      options: subtitleModeOptions.map((value) => ({
        value,
        label: t(`export.settings.subtitleMode.${value}`),
        description: t(`export.settings.subtitleMode.${value}Description`),
      })),
      available: detectTranscriptSubtitles(items),
    },
    audioContainers: (['mp3', 'aac', 'wav'] as const).map((value) => ({
      value,
      label: value.toUpperCase(),
      description: t(`export.audioContainer.${value}`),
    })),
    preflight: {
      severity: summarizePreflightSeverity(preflight.checks),
      path:
        preflight.predictedRenderPath === 'smart-copy'
          ? t('export.preflight.smartCopyPath')
          : preflight.predictedRenderPath === 'worker'
            ? t('export.preflight.workerPath')
            : t('export.preflight.fallback'),
      checks: (visible.length > 0 ? visible : preflight.checks.slice(0, 2)).map((check) => ({
        id: check.id,
        severity: check.severity,
        title: t(check.titleKey, check.titleParams),
        detail: t(check.detailKey, check.detailParams),
        fix: check.fixKey ? t(check.fixKey, check.fixParams) : null,
      })),
    },
    actionsDisabled: areExportActionsDisabled({
      exportMode: state.mode,
      smartCopyWillRun,
      hasSupportedVideoPath,
      isCheckingVideoSupport: false,
      preflightBlocksExport: doesPreflightBlockExport(preflight),
    }),
  }
}

function extensionOf(mimeType: string): string {
  const mime = mimeType.toLowerCase()
  if (mime.includes('webm')) return 'webm'
  if (mime.includes('matroska')) return 'mkv'
  if (mime.includes('quicktime') || mime.includes('mov')) return 'mov'
  if (mime.includes('audio/mpeg') || mime.includes('mp3')) return 'mp3'
  if (mime.includes('audio/wav') || mime.includes('wave')) return 'wav'
  if (mime.includes('audio/aac') || mime.includes('adts')) return 'aac'
  return 'mp4'
}

/**
 * The export dialog's render (`useClientRender().startExport`): smart copy
 * when the timeline allows it, else the worker render, with the sidecar
 * captions alongside. Throws an `AbortError` when cancelled.
 */
async function runExport(
  state: ExportState,
  signal: AbortSignal,
  onProgress: (progress: RenderProgress) => void,
): Promise<ClientRenderResult> {
  const { tracks, items } = useItemsStore.getState()
  const { transitions } = useTransitionsStore.getState()
  const { keyframes } = useKeyframesStore.getState()
  const { inPoint, outPoint } = useMarkersStore.getState()
  const { fps } = useTimelineSettingsStore.getState()
  const project = useProjectStore.getState().currentProject
  const { busAudioEq, masterBusDb } = usePlaybackStore.getState()
  const width = project?.metadata?.width ?? DEFAULT_PROJECT_WIDTH
  const height = project?.metadata?.height ?? DEFAULT_PROJECT_HEIGHT
  const sequence = getExportableSequence(state.sequenceId)
  const dominant = findDominantVideoMediaId(sequence.items)
  const source = dominant ? mediaOf(dominant) : undefined
  const subtitleModes = getSubtitleModeOptions(state.container)
  const settings = extended(
    state,
    subtitleModes.includes(state.subtitleMode) ? state.subtitleMode : 'burn',
    source && source.bitrate > 0
      ? { bitrate: source.bitrate, fps: source.fps, codec: source.codec }
      : undefined,
  )
  const requested = mapRequestedClientSettings(settings, fps)
  const effectiveIn = requested.renderWholeProject ? null : inPoint
  const effectiveOut = requested.renderWholeProject ? null : outPoint

  const smartCopy = await trySmartCopyExport(
    {
      settings: requested.clientSettings,
      tracks,
      items,
      transitions,
      keyframes,
      fps,
      width,
      height,
      inPoint: effectiveIn,
      outPoint: effectiveOut,
      busAudioEq,
      masterBusDb,
    },
    signal,
    onProgress,
  )
  if (smartCopy.result) return smartCopy.result

  const { clientSettings } = await resolveClientSettings(settings, fps)
  const composition = convertTimelineToComposition(
    tracks,
    items,
    transitions,
    fps,
    width,
    height,
    effectiveIn,
    effectiveOut,
    keyframes,
    project?.metadata?.backgroundColor,
    busAudioEq,
    masterBusDb,
  )
  // Export always reads full-resolution sources, never proxies.
  composition.tracks = await resolveMediaUrls(composition.tracks, { useProxy: false })
  const { result } = await runRender({
    clientSettings,
    exportMode: isExtendedSettings(settings) ? settings.mode : 'video',
    composition,
    signal,
    onProgress,
  })
  if (clientSettings.subtitleMode === 'sidecar') {
    const cues = buildTranscriptSubtitleCues(composition)
    if (cues.length > 0) {
      return {
        ...result,
        subtitleSidecar: { filename: 'subtitles.srt', content: serializeSrt(cues) },
      }
    }
  }
  return result
}

// --- methods -----------------------------------------------------------------

export const libraryMethods: NativeMethods = (context) => {
  const notify = (notice: Notice) => context.emit('libraryNotice', notice)
  const transcript = new TranscriptSession(
    (payload) => context.emit('libraryTranscript', payload),
    notify,
  )
  const studio = new AiStudio((payload) => context.emit('libraryAi', payload))
  let stopWatching: (() => void) | null = null
  let exporting: AbortController | null = null

  return {
    /** Starts (or restarts) the library's own state: task bars, card flags, stickers. */
    'library.watch': () => {
      stopWatching?.()
      stopWatching = follow(
        [useMediaLibraryStore, useMediaPreparationStore, useLottieBrowserStore],
        () => ({
          sources: context.editor.mediaSources,
          isLoading: useMediaLibraryStore.getState().isLoading,
          isScanning: useMediaLibraryStore.getState().isScanningMediaHealth,
          errorLink: useMediaLibraryStore.getState().errorLink,
          tasks: taskBars(),
          flags: mediaFlags(),
          stickers: stickers(),
        }),
        (payload) => context.emit('library', payload),
      )
      return null
    },
    'library.unwatch': () => {
      stopWatching?.()
      stopWatching = null
      return null
    },

    /** A media item's thumbnail as an upload, or null when it has none. */
    'library.thumbnail': async (params) => {
      const { mediaId } = record(params)
      const media = mediaOf(String(mediaId))
      if (!media) return null
      const { mediaLibraryService } = await importMediaLibraryService()
      const url = await mediaLibraryService.getThumbnailBlobUrl(media.id, media.thumbnailId)
      if (!url) return null
      const blob = await (await fetch(url)).blob()
      return context.upload(blob)
    },
    'library.addMedia': (params) => addMediaAtPlayhead(strings(record(params).mediaIds)),
    'library.deleteImpact': (params) => getMediaDeletionImpact(strings(record(params).mediaIds)),
    'library.deleteMedia': (params) => deleteMedia(strings(record(params).mediaIds)),
    'library.relink': (params) => {
      const { mediaId, fileId } = record(params)
      return relinkToDeviceFile(String(mediaId), String(fileId))
    },
    'library.importUrl': async (params) => {
      const { url, mode } = record(params)
      const trimmed = String(url ?? '').trim()
      if (mode === 'stream') {
        await context.editor.media.addUrl({ url: trimmed })
        return null
      }
      await useMediaLibraryStore.getState().importMediaFromUrl(trimmed)
      return useMediaLibraryStore.getState().error
    },
    'library.proxies': async (params) => {
      const { mediaIds, action } = record(params)
      if (action === 'delete') await deleteProxies(strings(mediaIds))
      else generateProxies(strings(mediaIds))
      return null
    },
    'library.cancelTasks': (params) => {
      cancelTasks(String(record(params).kind))
      return null
    },
    'library.interpolate': (params) => {
      const { mediaIds, factor } = record(params)
      if (factor === null) for (const id of strings(mediaIds)) frameInterpolationService.cancel(id)
      else interpolate(strings(mediaIds), Number(factor) as InterpolationFactor)
      return null
    },
    'library.upscale': (params) => {
      const { mediaIds, variant } = record(params)
      if (variant === null) for (const id of strings(mediaIds)) upscaleService.cancel(id)
      else upscale(strings(mediaIds), String(variant) as UpscaleVariant)
      return null
    },
    'library.mediaMenu': () => ({
      interpolationFactors: [...SUPPORTED_INTERPOLATION_FACTORS],
      upscaleVariants: UPSCALE_VARIANTS.map((variant) => ({
        value: variant,
        label: t(`media.card.upscaleVariant.${variant}`),
      })),
    }),
    'library.analyze': (params) => analyze(strings(record(params).mediaIds)),
    'library.transcriptionOptions': () => transcriptionOptions(),
    'library.transcribe': (params) => {
      const { mediaIds, values } = record(params)
      void transcribeMedia(strings(mediaIds), values as TranscribeValues, notify)
      return null
    },
    'library.cancelTranscription': (params) => {
      for (const id of strings(record(params).mediaIds)) cancelMediaTranscriptionJob(id)
      return null
    },
    'library.deleteTranscripts': (params) => deleteTranscripts(strings(record(params).mediaIds)),

    /** The text, effect and transition catalogs, translated. */
    'library.catalogs': () => catalogs(),
    /** Every preview of a catalog (`effects` or `transitions`) at rest, in one sprite. */
    'library.posters': (params) => posters(context, String(record(params).kind)),
    /** One entry's hover animation, as a strip of frames. */
    'library.sweep': (params) => {
      const { kind, key } = record(params)
      return sweep(context, String(kind), String(key))
    },
    'library.addText': (params) => addText(record(params).presetId as string | undefined),
    'library.addShape': (params) => {
      const { shapeType, preset } = record(params)
      return addShape(shapeType as ShapeType, preset as string | undefined)
    },
    'library.startPen': () => {
      useMaskEditorStore.getState().startShapePenMode()
      return null
    },
    'library.addAdjustmentLayer': (params) => {
      const { presetId } = record(params)
      const preset = presetId ? EFFECT_PRESETS.find((entry) => entry.id === presetId) : undefined
      return addAdjustmentLayer(preset?.effects as VisualEffect[] | undefined, preset?.name)
    },
    'library.addEffect': (params) => {
      addGpuEffect(String(record(params).effectId))
      return null
    },
    'library.transitionTarget': () => transitionTarget(),
    'library.applyTransition': (params) => {
      const { presentation, direction } = record(params)
      return applyTransition(String(presentation), (direction as string | null) ?? null)
    },

    'library.stickers': async (params) => {
      const { action, value } = record(params)
      const store = useLottieBrowserStore.getState()
      if (action === 'category') store.setCategory(value as LottieBrowseCategory)
      else if (action === 'query') store.setQuery(String(value ?? ''))
      else if (action === 'page') await store.goToPage(Number(value))
      else if (action === 'import') {
        const animation = store.items.find((item) => item.id === value)
        if (animation) await store.importAnimation(animation)
      } else await store.refresh()
      return null
    },

    'library.transcript.open': (params) => {
      transcript.open(record(params).scope === 'project' ? 'project' : 'selection')
      return null
    },
    'library.transcript.close': () => {
      transcript.close()
      return null
    },
    'library.transcript.scope': (params) => {
      transcript.setScope(record(params).scope === 'project' ? 'project' : 'selection')
      return null
    },
    'library.transcript.toggleIgnore': (params) => {
      transcript.toggleIgnore(record(params))
      return null
    },
    'library.transcript.copy': (params) => transcript.copy(record(params)),
    'library.transcript.apply': () => {
      transcript.apply()
      return null
    },
    'library.transcript.restoreAll': () => {
      useTranscriptIgnoreStore.getState().clear()
      return null
    },
    'library.transcript.search': (params) => transcript.search(String(record(params).query ?? '')),
    'library.transcript.transcribe': (params) => {
      transcript.transcribe(record(params).values as TranscribeValues)
      return null
    },
    'library.transcript.cancel': () => {
      transcript.cancel()
      return null
    },

    'library.ai.describe': () => {
      studio.emit()
      return studio.describe()
    },
    'library.ai.speak': (params) => {
      void studio.speak(record(params))
      return null
    },
    'library.ai.compose': (params) => {
      void studio.compose(record(params))
      return null
    },
    'library.ai.cancelMusic': () => {
      studio.cancelMusic()
      return null
    },
    'library.ai.save': (params) => {
      const { id, insert } = record(params)
      return studio.save(String(id), insert === true)
    },
    'library.ai.remove': (params) => {
      studio.remove(strings(record(params).ids))
      return null
    },
    'library.ai.clear': (params) => {
      studio.clear(String(record(params).list))
      return null
    },
    'library.ai.play': (params) => {
      const { id } = record(params)
      if (id) studio.play(String(id))
      else studio.stop()
      return null
    },

    /** The export dialog's state when it opens. */
    'export.defaults': () => exportDefaults(),
    'export.describe': (params) => describeExport(params as ExportState),
    /**
     * Renders, sending `exportDialogProgress`, and hands over the file, or
     * `{ cancelled: true }` once `export.cancel` stops it.
     */
    'export.start': async (params) => {
      exporting?.abort()
      const abort = (exporting = new AbortController())
      const releaseUrls = blobUrlManager.holdRevocations()
      try {
        const result = await runExport(params as ExportState, abort.signal, (progress) =>
          context.emit('exportDialogProgress', {
            progress: progress.progress,
            phase: progress.phase,
            message: progress.message ?? null,
            currentFrame: progress.currentFrame ?? null,
            totalFrames: progress.totalFrames ?? null,
          }),
        )
        const fileName = `export-${Date.now()}.${extensionOf(result.mimeType)}`
        const upload = await context.upload(result.blob, fileName)
        return {
          ...upload,
          fileName,
          mimeType: result.mimeType,
          fileSize: result.fileSize,
          durationSeconds: result.duration,
          subtitles: result.subtitleSidecar
            ? { fileName: result.subtitleSidecar.filename, content: result.subtitleSidecar.content }
            : null,
        }
      } catch (error) {
        if (
          abort.signal.aborted ||
          (error instanceof DOMException && error.name === 'AbortError')
        ) {
          return { cancelled: true }
        }
        throw error
      } finally {
        releaseUrls()
        if (exporting === abort) exporting = null
      }
    },
    'export.cancel': () => {
      exporting?.abort()
      return null
    },
  }
}
