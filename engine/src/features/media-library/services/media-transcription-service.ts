import {
  deleteTranscript,
  getTranscript,
  getTranscriptMediaIds,
  saveTranscript,
} from '@/infrastructure/storage'
import type { CaptionWord } from '@/shared/state/clipboard'
import { usePlaybackStore } from '@/shared/state/playback'
import { useSelectionStore } from '@/shared/state/selection'
import { createLogger } from '@/shared/logging/logger'
import { joinTranscriptWords } from '@/shared/utils/transcript-text'
import { DEFAULT_PROJECT_HEIGHT, DEFAULT_PROJECT_WIDTH } from '@/shared/projects/defaults'
import type { MediaTranscript, MediaTranscriptModel, MediaTranscriptSegment } from '@/types/storage'
import type {
  AudioItem,
  SubtitleSegmentItem,
  TimelineTranscriptCaptionCue,
  TimelineItem,
  TimelineTrack,
  VideoItem,
} from '@/types/timeline'
import type { TranscriptSegment, TranscribeOptions } from '../transcription/types'
import {
  getDefaultMediaTranscriptionAdapter,
  getMediaTranscriptionModelLabel,
} from '../transcription/registry'
import { importMediaLibraryService } from './media-library-service-loader'
import {
  buildSubtitleSegmentForClip,
  getCaptionStyleTemplateFromPreset,
  type CaptionTextItemTemplate,
  findReplaceableCaptionItemsForClip,
  isCaptionTrackCandidate,
  getCaptionTextItemTemplate,
  getCaptionRangeForClip,
} from '../utils/caption-items'
import {
  buildCaptionsTrack,
  findCaptionsTrackForRange,
  resolveProjectCaptionStyle,
} from '../utils/caption-track-placement'
import { useProjectStore } from '@/features/media-library/deps/projects'
import {
  addItems,
  asOneUndoStep,
  removeTimelineItemsExact,
  setTracks,
  updateItem,
  useCompositionNavigationStore,
  useCompositionsStore,
  useItemsStore,
  useTimelineSettingsStore,
} from '@/features/media-library/deps/timeline-stores'
import { useSettingsStore } from '@/features/media-library/deps/settings-contract'
import {
  needsCustomAudioDecoder,
  resolvePreviewAudioConformUrl,
  startPreviewAudioConform,
} from '@/features/media-library/deps/composition-runtime-contract'
import {
  DEFAULT_WHISPER_MODEL,
  DEFAULT_WHISPER_QUANTIZATION,
  normalizeWhisperLanguage,
} from '@/shared/utils/whisper-settings'
import { TRANSCRIPTION_CANCELLED_MESSAGE } from '@/shared/utils/transcription-cancellation'

const logger = createLogger('MediaTranscriptionService')
const DEFAULT_MODEL: MediaTranscriptModel = DEFAULT_WHISPER_MODEL
const MAX_TRANSCRIPT_CAPTION_CHARS = 42
const MAX_TRANSCRIPT_CAPTION_WORDS = 8
const MAX_TRANSCRIPT_CAPTION_SECONDS = 2.2
const PREFERRED_TRANSCRIPT_CAPTION_SECONDS = 1.4
const MIN_TRANSCRIPT_CAPTION_WORDS = 2
// A short but audible pause is a better phrase boundary than a blanket timing offset.
const TRANSCRIPT_CAPTION_BREAK_GAP_SECONDS = 0.18
const TRANSCRIPT_CAPTION_TIMING_VERSION = 4
const SENTENCE_END_PATTERN = /[.!?。！？]$/
const DEFAULT_QUANTIZATION = DEFAULT_WHISPER_QUANTIZATION

type CaptionableClip = AudioItem | VideoItem
interface CaptionTarget {
  clip: CaptionableClip
  mediaId: string
  segments: MediaTranscriptSegment[]
  /** Only a full transcript can replace earlier captions or inherit their edited cues. */
  transcriptUpdatedAt?: number
}

interface InsertTranscriptAsCaptionsOptions {
  clipIds?: readonly string[]
  replaceExisting?: boolean
  selectUpdatedClips?: boolean
  /** A caption style preset to apply; otherwise new captions match the project's. */
  stylePresetId?: string
}

/** An audio clip whose linked video carries the captions for both. */
function isCaptionedByLinkedVideo(items: readonly TimelineItem[], clip: CaptionableClip): boolean {
  return (
    clip.type === 'audio' &&
    clip.linkedGroupId !== undefined &&
    items.some(
      (item) =>
        item.type === 'video' &&
        item.id !== clip.id &&
        item.linkedGroupId === clip.linkedGroupId &&
        item.mediaId === clip.mediaId,
    )
  )
}

interface InsertTranscriptAsCaptionsResult {
  insertedItemCount: number
  removedItemCount: number
}

interface EnableTranscriptCaptionsResult {
  updatedClipCount: number
  removedItemCount: number
}

function definedCaptionStyleFields(
  template: Partial<CaptionTextItemTemplate> | undefined,
): Partial<CaptionTextItemTemplate> {
  if (!template) return {}
  const defined: Partial<CaptionTextItemTemplate> = {}
  for (const key of Object.keys(template) as Array<keyof CaptionTextItemTemplate>) {
    const value = template[key]
    if (value !== undefined) {
      ;(defined as Record<string, unknown>)[key] = value
    }
  }
  return defined
}

type QueueState = 'queued' | 'running'

interface TranscriptionRequestOptions {
  language?: string
  model?: MediaTranscriptModel
  quantization?: TranscribeOptions['quantization']
  onProgress?: TranscribeOptions['onProgress']
  onQueueStatusChange?: (state: QueueState) => void
}

interface QueuedTranscriptionListener {
  onProgress?: TranscribeOptions['onProgress']
  onQueueStatusChange?: (state: QueueState) => void
}

interface QueuedTranscriptionJob {
  mediaId: string
  requestKey: string
  model: MediaTranscriptModel
  quantization: NonNullable<TranscribeOptions['quantization']>
  language?: string
  listeners: QueuedTranscriptionListener[]
  promise: Promise<MediaTranscript>
  resolve: (value: MediaTranscript) => void
  reject: (reason?: unknown) => void
  state: QueueState
  stream: { collect(): Promise<TranscriptSegment[]>; cancel(message?: string): void } | null
  controller: AbortController
}

function sanitizeTranscriptWord(word: NonNullable<TranscriptSegment['words']>[number]) {
  return {
    text: word.text.trim(),
    start: word.start,
    end: word.end,
    ...(typeof word.confidence === 'number' ? { confidence: word.confidence } : {}),
  }
}

function buildTranscriptSegmentFromWords(
  words: ReturnType<typeof sanitizeTranscriptWord>[],
): MediaTranscriptSegment | null {
  const validWords = words.filter((word) => word.text.length > 0 && word.end > word.start)
  const first = validWords[0]
  const last = validWords.at(-1)
  if (!first || !last) return null

  return {
    text: joinTranscriptWords(validWords.map((word) => word.text)),
    start: first.start,
    end: last.end,
    words: validWords,
  }
}

function shouldBreakTranscriptCaption(
  currentWords: ReturnType<typeof sanitizeTranscriptWord>[],
  nextWord: ReturnType<typeof sanitizeTranscriptWord>,
): boolean {
  const first = currentWords[0]
  const previous = currentWords.at(-1)
  if (!first || !previous) return false

  const nextText = joinTranscriptWords([...currentWords, nextWord].map((word) => word.text))
  const currentDuration = previous.end - first.start
  const nextDuration = nextWord.end - first.start
  const gap = nextWord.start - previous.end

  if (
    currentWords.length >= MIN_TRANSCRIPT_CAPTION_WORDS &&
    gap >= TRANSCRIPT_CAPTION_BREAK_GAP_SECONDS
  ) {
    return true
  }
  if (
    currentWords.length >= MIN_TRANSCRIPT_CAPTION_WORDS &&
    (currentWords.length >= MAX_TRANSCRIPT_CAPTION_WORDS ||
      nextText.length > MAX_TRANSCRIPT_CAPTION_CHARS ||
      nextDuration > MAX_TRANSCRIPT_CAPTION_SECONDS)
  ) {
    return true
  }
  if (
    currentDuration >= PREFERRED_TRANSCRIPT_CAPTION_SECONDS &&
    SENTENCE_END_PATTERN.test(previous.text)
  ) {
    return true
  }

  return false
}

function transcriptCaptionGroupFitsLimits(
  words: ReturnType<typeof sanitizeTranscriptWord>[],
): boolean {
  const first = words[0]
  const last = words.at(-1)
  if (!first || !last) return false

  const hasPhraseBreakingGap = words.some((word, index) => {
    const previous = words[index - 1]
    return (
      previous !== undefined && word.start - previous.end >= TRANSCRIPT_CAPTION_BREAK_GAP_SECONDS
    )
  })

  return (
    words.length <= MAX_TRANSCRIPT_CAPTION_WORDS &&
    joinTranscriptWords(words.map((word) => word.text)).length <= MAX_TRANSCRIPT_CAPTION_CHARS &&
    last.end - first.start <= MAX_TRANSCRIPT_CAPTION_SECONDS &&
    !hasPhraseBreakingGap
  )
}

function segmentTranscriptForCaptions(segments: TranscriptSegment[]): MediaTranscriptSegment[] {
  const sanitizedBySegment = segments.map((segment) =>
    (segment.words?.map(sanitizeTranscriptWord) ?? []).filter(
      (word) => word.text.length > 0 && word.end > word.start,
    ),
  )
  const words = sanitizedBySegment.flat().toSorted((left, right) => left.start - right.start)

  if (words.length === 0) {
    return segments.map((segment) => ({
      text: segment.text.trim(),
      start: segment.start,
      end: segment.end,
    }))
  }

  const captionWordGroups: (typeof words)[] = []
  let currentWords: typeof words = []

  for (const word of words) {
    if (currentWords.length > 0 && shouldBreakTranscriptCaption(currentWords, word)) {
      captionWordGroups.push(currentWords)
      currentWords = []
    }
    currentWords.push(word)
  }

  if (currentWords.length > 0) captionWordGroups.push(currentWords)

  // Avoid ending on a one-word flash. Rebalance with the preceding phrase when possible.
  const trailingGroup = captionWordGroups.at(-1)
  const previousGroup = captionWordGroups.at(-2)
  if (trailingGroup?.length === 1 && previousGroup) {
    if (previousGroup.length >= 3) {
      const shortenedPreviousGroup = previousGroup.slice(0, -1)
      const rebalancedTrailingGroup = [previousGroup.at(-1)!, ...trailingGroup]
      if (
        transcriptCaptionGroupFitsLimits(shortenedPreviousGroup) &&
        transcriptCaptionGroupFitsLimits(rebalancedTrailingGroup)
      ) {
        captionWordGroups.splice(-2, 2, shortenedPreviousGroup, rebalancedTrailingGroup)
      }
    } else if (transcriptCaptionGroupFitsLimits([...previousGroup, ...trailingGroup])) {
      previousGroup.push(...trailingGroup)
      captionWordGroups.pop()
    }
  }

  const captionSegments = captionWordGroups
    .map(buildTranscriptSegmentFromWords)
    .filter((segment): segment is MediaTranscriptSegment => segment !== null)

  segments.forEach((segment, index) => {
    if ((sanitizedBySegment[index]?.length ?? 0) > 0) return
    const text = segment.text.trim()
    if (text.length === 0) return
    captionSegments.push({ text, start: segment.start, end: segment.end })
  })

  return captionSegments.toSorted((left, right) => left.start - right.start)
}

function buildTimelineTranscriptCaptionCues(
  mediaId: string,
  segments: readonly MediaTranscriptSegment[],
): TimelineTranscriptCaptionCue[] {
  return segmentTranscriptForCaptions([...segments]).map((segment, index) => ({
    id: `transcript-${mediaId}-${index}`,
    startSeconds: segment.start,
    endSeconds: segment.end,
    text: segment.text,
  }))
}

function buildSyncedTranscriptCaptionItem(
  item: TimelineItem,
  mediaId: string,
  transcript: MediaTranscript,
  sourceCues: TimelineTranscriptCaptionCue[],
): TimelineItem | null {
  if (
    (item.type !== 'video' && item.type !== 'audio') ||
    item.mediaId !== mediaId ||
    item.transcriptCaptions?.type !== 'transcript' ||
    item.transcriptCaptions.mediaId !== mediaId ||
    // A disabled clip with no cues only supplies a style for future captions.
    (!item.transcriptCaptions.enabled && item.transcriptCaptions.cues.length === 0) ||
    (item.transcriptCaptions.sourceTranscriptUpdatedAt === transcript.updatedAt &&
      item.transcriptCaptions.timingVersion === TRANSCRIPT_CAPTION_TIMING_VERSION)
  ) {
    return null
  }

  return {
    ...item,
    transcriptCaptions: {
      ...item.transcriptCaptions,
      cues: sourceCues,
      sourceTranscriptUpdatedAt: transcript.updatedAt,
      timingVersion: TRANSCRIPT_CAPTION_TIMING_VERSION,
      updatedAt: Date.now(),
    },
  }
}

function syncTranscriptCaptionItems(
  items: readonly TimelineItem[],
  mediaId: string,
  transcript: MediaTranscript,
  sourceCues: TimelineTranscriptCaptionCue[],
): { items: TimelineItem[]; updatedClipCount: number } {
  let updatedClipCount = 0
  const nextItems = items.map((item) => {
    const updatedItem = buildSyncedTranscriptCaptionItem(item, mediaId, transcript, sourceCues)
    if (!updatedItem) return item
    updatedClipCount += 1
    return updatedItem
  })

  return {
    items: updatedClipCount > 0 ? nextItems : [...items],
    updatedClipCount,
  }
}

class MediaTranscriptionService {
  private readonly adapter = getDefaultMediaTranscriptionAdapter()
  private readonly transcriber = this.adapter.createTranscriber({
    model: DEFAULT_MODEL,
    quantization: DEFAULT_QUANTIZATION,
  })
  private activeJob: QueuedTranscriptionJob | null = null
  private queue: QueuedTranscriptionJob[] = []
  private readonly transcriptChangeListeners = new Set<(mediaId: string) => void>()

  getTranscript = getTranscript
  getTranscriptMediaIds = getTranscriptMediaIds

  /** Notifies subscribers when a media's stored transcript is created, replaced, or deleted. */
  onTranscriptChanged(listener: (mediaId: string) => void): () => void {
    this.transcriptChangeListeners.add(listener)
    return () => {
      this.transcriptChangeListeners.delete(listener)
    }
  }

  private emitTranscriptChanged(mediaId: string): void {
    for (const listener of this.transcriptChangeListeners) {
      listener(mediaId)
    }
  }

  async deleteTranscript(mediaId: string): Promise<void> {
    await deleteTranscript(mediaId)
    this.emitTranscriptChanged(mediaId)
  }

  async transcribeMedia(
    mediaId: string,
    options: TranscriptionRequestOptions = {},
  ): Promise<MediaTranscript> {
    const settings = useSettingsStore.getState()
    const model = options.model ?? settings.defaultWhisperModel ?? DEFAULT_MODEL
    const quantization =
      options.quantization ?? settings.defaultWhisperQuantization ?? DEFAULT_QUANTIZATION
    const language = normalizeWhisperLanguage(options.language ?? settings.defaultWhisperLanguage)
    const requestKey = `${mediaId}:${model}:${quantization}:${language ?? 'auto'}`
    const listener: QueuedTranscriptionListener = {
      onProgress: options.onProgress,
      onQueueStatusChange: options.onQueueStatusChange,
    }
    const existingJob = this.findJobByKey(requestKey)

    if (existingJob) {
      this.attachListener(existingJob, listener)
      return existingJob.promise
    }

    const job = this.createJob({
      mediaId,
      requestKey,
      model,
      quantization,
      language,
      listener,
    })

    if (this.activeJob) {
      this.queue.push(job)
      this.setJobState(job, 'queued')
    } else {
      this.startJob(job)
    }

    return job.promise
  }

  cancelTranscription(mediaId: string, message = TRANSCRIPTION_CANCELLED_MESSAGE): boolean {
    let cancelled = false

    this.queue = this.queue.filter((job) => {
      if (job.mediaId !== mediaId) {
        return true
      }

      cancelled = true
      this.cancelJob(job, message)
      return false
    })

    if (this.activeJob?.mediaId === mediaId) {
      cancelled = true
      this.cancelJob(this.activeJob, message)
    }

    return cancelled
  }

  private findJobByKey(requestKey: string): QueuedTranscriptionJob | null {
    if (this.activeJob?.requestKey === requestKey) {
      return this.activeJob
    }

    return this.queue.find((job) => job.requestKey === requestKey) ?? null
  }

  private createJob({
    mediaId,
    requestKey,
    model,
    quantization,
    language,
    listener,
  }: {
    mediaId: string
    requestKey: string
    model: MediaTranscriptModel
    quantization: NonNullable<TranscribeOptions['quantization']>
    language?: string
    listener: QueuedTranscriptionListener
  }): QueuedTranscriptionJob {
    let resolve!: (value: MediaTranscript) => void
    let reject!: (reason?: unknown) => void
    const promise = new Promise<MediaTranscript>((resolvePromise, rejectPromise) => {
      resolve = resolvePromise
      reject = rejectPromise
    })

    return {
      mediaId,
      requestKey,
      model,
      quantization,
      language,
      listeners: [listener],
      promise,
      resolve,
      reject,
      state: 'queued',
      stream: null,
      controller: new AbortController(),
    }
  }

  private attachListener(job: QueuedTranscriptionJob, listener: QueuedTranscriptionListener): void {
    job.listeners.push(listener)
    listener.onQueueStatusChange?.(job.state)
  }

  private setJobState(job: QueuedTranscriptionJob, state: QueueState): void {
    job.state = state
    for (const listener of job.listeners) {
      listener.onQueueStatusChange?.(state)
    }
  }

  private cancelJob(job: QueuedTranscriptionJob, message: string): void {
    job.controller.abort(new Error(message))

    if (job.state === 'queued') {
      job.reject(job.controller.signal.reason)
      return
    }

    job.stream?.cancel(message)
  }

  private startJob(job: QueuedTranscriptionJob): void {
    this.activeJob = job
    this.setJobState(job, 'running')

    void (async () => {
      try {
        const transcript = await this.executeTranscriptionJob(job)
        job.resolve(transcript)
      } catch (error) {
        job.reject(job.controller.signal.reason ?? error)
      } finally {
        if (this.activeJob === job) {
          this.activeJob = null
        }
        this.processNextJob()
      }
    })()
  }

  private processNextJob(): void {
    if (this.activeJob) {
      return
    }

    const nextJob = this.queue.shift()
    if (nextJob) {
      this.startJob(nextJob)
    }
  }

  private async executeTranscriptionJob(job: QueuedTranscriptionJob): Promise<MediaTranscript> {
    const mediaId = job.mediaId
    const { signal } = job.controller
    const { mediaLibraryService } = await importMediaLibraryService()
    const media = await mediaLibraryService.getMedia(mediaId)
    if (!media) {
      throw new Error(`Media not found: ${mediaId}`)
    }
    signal.throwIfAborted()

    if (!media.mimeType.startsWith('audio/') && !media.mimeType.startsWith('video/')) {
      throw new Error('Only audio and video files can be transcribed')
    }

    const transcriptionBlob = await this.resolveTranscriptionBlob(media, async () => {
      // A URL asset may live only in the library, not in the workspace an ID reads from.
      const source = await mediaLibraryService.getMediaFile(media, signal)
      signal.throwIfAborted()
      if (!source) throw new Error(`Could not load media file: ${media.fileName}`)
      return source
    })
    signal.throwIfAborted()

    const file =
      transcriptionBlob instanceof File
        ? transcriptionBlob
        : new File([transcriptionBlob], media.fileName, {
            type: transcriptionBlob.type || media.mimeType,
            lastModified: media.fileLastModified ?? Date.now(),
          })

    const stream = this.transcriber.transcribe(file, {
      model: job.model,
      language: job.language,
      quantization: job.quantization,
      onProgress: (progress) => {
        for (const listener of job.listeners) {
          listener.onProgress?.(progress)
        }
      },
    })
    job.stream = stream
    const segments = await stream.collect()
    signal.throwIfAborted()

    const transcript: MediaTranscript = {
      id: mediaId,
      mediaId,
      model: job.model,
      language: job.language,
      quantization: job.quantization,
      text: joinTranscriptWords(segments.map((segment) => segment.text)),
      segments: segmentTranscriptForCaptions(segments),
      createdAt: Date.now(),
      updatedAt: Date.now(),
    }

    await saveTranscript(transcript)
    signal.throwIfAborted()
    this.syncExistingTranscriptCaptions(mediaId, transcript)
    this.emitTranscriptChanged(mediaId)
    logger.info('Saved transcript', {
      mediaId,
      segments: transcript.segments.length,
      model: getMediaTranscriptionModelLabel(transcript.model),
    })
    return transcript
  }

  /**
   * Refresh transcript-derived cues already attached to timeline clips. Caption
   * visibility and styling remain clip-owned and are intentionally preserved.
   */
  syncExistingTranscriptCaptions(mediaId: string, transcript: MediaTranscript): number {
    const { items } = useItemsStore.getState()
    const sourceCues = buildTimelineTranscriptCaptionCues(mediaId, transcript.segments)
    let updatedClipCount = 0

    for (const item of items ?? []) {
      const updatedItem = buildSyncedTranscriptCaptionItem(item, mediaId, transcript, sourceCues)
      if (!updatedItem) continue
      updateItem(item.id, {
        transcriptCaptions: updatedItem.transcriptCaptions,
      } as Partial<TimelineItem>)
      updatedClipCount += 1
    }

    // Compound contents are stored outside the active timeline. Refresh every
    // registered composition so deeply nested and reused instances cannot keep
    // an older transcript snapshot.
    const compositionsState = useCompositionsStore.getState()
    for (const composition of compositionsState.compositions) {
      const synced = syncTranscriptCaptionItems(composition.items, mediaId, transcript, sourceCues)
      if (synced.updatedClipCount === 0) continue
      compositionsState.updateComposition(composition.id, { items: synced.items })
      updatedClipCount += synced.updatedClipCount
    }

    // While drilling through compounds, parent timelines are held in navigation
    // stashes and can later overwrite the composition registry. Keep those
    // snapshots in sync too.
    const navigationState = useCompositionNavigationStore.getState()
    let updatedStashedClipCount = 0
    const syncStash = <T extends { items: TimelineItem[] }>(stash: T): T => {
      const synced = syncTranscriptCaptionItems(stash.items, mediaId, transcript, sourceCues)
      updatedStashedClipCount += synced.updatedClipCount
      return synced.updatedClipCount > 0 ? { ...stash, items: synced.items } : stash
    }
    const nextStashStack = navigationState.stashStack.map(syncStash)
    const nextMainHolder = navigationState.mainHolder ? syncStash(navigationState.mainHolder) : null
    if (updatedStashedClipCount > 0) {
      useCompositionNavigationStore.setState({
        stashStack: nextStashStack,
        mainHolder: nextMainHolder,
      })
      updatedClipCount += updatedStashedClipCount
    }

    return updatedClipCount
  }

  private async resolveTranscriptionBlob(
    media: { id: string; fileName: string; mimeType: string; codec: string; audioCodec?: string },
    loadSource: () => Promise<Blob>,
  ): Promise<Blob> {
    const transcriptionCodec = media.mimeType.startsWith('audio/')
      ? media.codec
      : (media.audioCodec ?? media.codec)

    if (!needsCustomAudioDecoder(transcriptionCodec)) {
      return loadSource()
    }

    let conformedUrl = await resolvePreviewAudioConformUrl(media.id)
    if (!conformedUrl) {
      await startPreviewAudioConform(media.id, await loadSource())
      conformedUrl = await resolvePreviewAudioConformUrl(media.id)
    }

    if (!conformedUrl) {
      throw new Error(`Failed to prepare ${transcriptionCodec || 'custom'} audio for transcription`)
    }

    const response = await fetch(conformedUrl)
    if (!response.ok) {
      throw new Error(`Failed to load conformed audio for transcription (${response.status})`)
    }

    return await response.blob()
  }

  /**
   * EmbeddableCut: place a clip's transcript as a caption segment on a
   * captions track, where the timeline and the canvas can select, move and
   * restyle it like any other item. The segment is attached to its clip
   * (`source.clipId`), so it moves, trims and deletes with it. Clips that held
   * upstream's virtual transcript captions hand them over, edits and style
   * included. One undo step.
   */
  async insertTranscriptAsCaptions(
    mediaId: string,
    options: InsertTranscriptAsCaptionsOptions & { signal?: AbortSignal } = {},
  ): Promise<InsertTranscriptAsCaptionsResult> {
    const transcript = await getTranscript(mediaId)
    options.signal?.throwIfAborted()
    if (!transcript) {
      throw new Error('No transcript found for this media item')
    }
    const clips = this.resolveCaptionTargetClips(mediaId, options.clipIds)
    if (!clips.length) {
      throw new Error('Select a clip for this media, or place one on the timeline first')
    }
    const targets = clips.map((clip) => ({
      clip,
      mediaId,
      segments: transcript.segments,
      transcriptUpdatedAt: transcript.updatedAt,
    }))
    const { ids, removedItemCount } = asOneUndoStep('ADD_CAPTIONS', () =>
      this.placeTranscriptCaptions(targets, options),
    )
    return { insertedItemCount: ids.length, removedItemCount }
  }

  /** Place only the chosen words, timed against their clips as they are now, not the playhead. */
  insertCaptionWords(words: readonly CaptionWord[]): string[] {
    const { items } = useItemsStore.getState()
    const { fps } = useTimelineSettingsStore.getState()
    const targets: CaptionTarget[] = []
    const byClip = new Map<string, CaptionWord[]>()
    for (const word of words) {
      const group = byClip.get(word.itemId)
      if (group) group.push(word)
      else byClip.set(word.itemId, [word])
    }
    for (const [itemId, selection] of byClip) {
      const clip = items.find((item) => item.id === itemId)
      const mediaId = selection[0]!.mediaId
      if (
        !clip ||
        (clip.type !== 'video' && clip.type !== 'audio') ||
        clip.mediaId !== mediaId ||
        clip.isReversed
      ) {
        throw new Error(
          'The original clip is no longer available. Select words from the current timeline.',
        )
      }
      if (clip.transcriptCaptions?.enabled) continue
      // Leave edited captions in place. Adding the rest later fills the gaps around them.
      const existing = findReplaceableCaptionItemsForClip(items, clip, 'transcript')
      let run: MediaTranscriptSegment[] = []
      for (const word of selection) {
        const part = { text: word.text, start: word.sourceStart, end: word.sourceEnd }
        const range = getCaptionRangeForClip(clip, [part], fps)
        if (!range) continue
        if (
          existing.some(
            (item) =>
              item.from < range.endFrame && item.from + item.durationInFrames > range.startFrame,
          )
        ) {
          run = []
          continue
        }
        if (!run.length) targets.push({ clip, mediaId, segments: run })
        run.push({ ...part, words: [part] })
      }
    }
    if (!targets.length) return []
    return asOneUndoStep(
      'ADD_CAPTIONS',
      () => this.placeTranscriptCaptions(targets, { selectUpdatedClips: false }).ids,
    )
  }

  /** Whether the timeline has transcript captions, whose look new ones keep. */
  hasTranscriptCaptions(): boolean {
    return useItemsStore
      .getState()
      .items.some((item) => item.type === 'subtitle' && item.source.type === 'transcript')
  }

  /** Captions for every clip of `mediaId` on the timeline that has none yet. */
  async captionUncaptionedClips(
    mediaId: string,
    stylePresetId?: string,
  ): Promise<InsertTranscriptAsCaptionsResult> {
    const { items } = useItemsStore.getState()
    const clipIds = items
      .filter(
        (item): item is CaptionableClip =>
          (item.type === 'video' || item.type === 'audio') &&
          item.mediaId === mediaId &&
          item.isReversed !== true &&
          !isCaptionedByLinkedVideo(items, item) &&
          findReplaceableCaptionItemsForClip(items, item, 'transcript').length === 0,
      )
      .map((clip) => clip.id)
    if (clipIds.length === 0) return { insertedItemCount: 0, removedItemCount: 0 }
    return this.insertTranscriptAsCaptions(mediaId, {
      clipIds,
      selectUpdatedClips: false,
      stylePresetId,
    })
  }

  private placeTranscriptCaptions(
    targets: CaptionTarget[],
    options: InsertTranscriptAsCaptionsOptions,
  ): { ids: string[]; removedItemCount: number } {
    const { items, tracks } = useItemsStore.getState()
    const { fps } = useTimelineSettingsStore.getState()
    const project = useProjectStore.getState().currentProject
    const canvasWidth = project?.metadata.width ?? DEFAULT_PROJECT_WIDTH
    const canvasHeight = project?.metadata.height ?? DEFAULT_PROJECT_HEIGHT
    const presetTemplate = options.stylePresetId
      ? getCaptionStyleTemplateFromPreset(options.stylePresetId, canvasWidth, canvasHeight)
      : undefined
    const defaultTemplate =
      resolveProjectCaptionStyle(items) ??
      getCaptionStyleTemplateFromPreset(
        useSettingsStore.getState().defaultCaptionStylePresetId,
        canvasWidth,
        canvasHeight,
      )
    const newTracks: TimelineTrack[] = [...tracks]
    const idsToRemove = new Set<string>()
    const plannedItems = [...items]
    const insertedItems: SubtitleSegmentItem[] = []
    const handedOverClipIds: string[] = []
    let alreadyCaptioned = 0

    for (const { clip, mediaId, segments, transcriptUpdatedAt } of targets) {
      const existing =
        transcriptUpdatedAt === undefined
          ? []
          : findReplaceableCaptionItemsForClip(items, clip, 'transcript')
      if (existing.length > 0 && !options.replaceExisting) {
        alreadyCaptioned += 1
        continue
      }
      for (const item of existing) idsToRemove.add(item.id)

      const virtual = transcriptUpdatedAt === undefined ? undefined : clip.transcriptCaptions
      // Virtual cues the user may have edited stand until the transcript changes.
      const keepVirtualCues =
        virtual?.type === 'transcript' &&
        virtual.mediaId === mediaId &&
        virtual.cues.length > 0 &&
        virtual.sourceTranscriptUpdatedAt === transcriptUpdatedAt &&
        !options.replaceExisting
      const cues = keepVirtualCues
        ? virtual.cues
        : buildTimelineTranscriptCaptionCues(mediaId, segments)

      const clipRange = getCaptionRangeForClip(clip, segments, fps)
      if (!clipRange) continue

      const remaining = plannedItems.filter((item) => !idsToRemove.has(item.id))
      const preferredTrackId = this.resolvePreferredCaptionTrackId(
        newTracks,
        remaining,
        existing,
        clipRange,
      )
      let targetTrack =
        (preferredTrackId ? newTracks.find((track) => track.id === preferredTrackId) : null) ??
        findCaptionsTrackForRange(newTracks, remaining, clipRange)
      if (!targetTrack) {
        targetTrack = buildCaptionsTrack(newTracks)
        newTracks.push(targetTrack)
        newTracks.sort((a, b) => a.order - b.order)
      }

      const styleTemplate =
        presetTemplate ??
        (existing[0] ? getCaptionTextItemTemplate(existing[0]) : undefined) ??
        (virtual?.style
          ? ({
              ...definedCaptionStyleFields(defaultTemplate),
              ...definedCaptionStyleFields(virtual.style),
            } as CaptionTextItemTemplate)
          : defaultTemplate)

      const segment = buildSubtitleSegmentForClip({
        trackId: targetTrack.id,
        cues,
        clip,
        timelineFps: fps,
        canvasWidth,
        canvasHeight,
        label: 'Captions',
        source: { type: 'transcript', mediaId, clipId: clip.id },
        styleTemplate,
      })
      if (!segment) continue

      // Attached through `source.clipId`, not the clip's link group: a linked
      // split refuses when any member doesn't span the cut, and captions rarely
      // start where their clip does.
      const placed: SubtitleSegmentItem = { ...segment, linkedGroupId: undefined }
      if (virtual) handedOverClipIds.push(clip.id)
      insertedItems.push(placed)
      plannedItems.push(placed)
    }

    if (insertedItems.length === 0 && idsToRemove.size === 0) {
      if (alreadyCaptioned === targets.length) {
        return { ids: [], removedItemCount: 0 }
      }
      throw new Error('Transcript does not overlap the selected clip source range')
    }

    const tracksChanged =
      newTracks.length !== tracks.length ||
      newTracks.some((track, index) => track.id !== tracks[index]?.id)
    if (tracksChanged) setTracks(newTracks)
    if (idsToRemove.size > 0) removeTimelineItemsExact([...idsToRemove])
    for (const clipId of handedOverClipIds) {
      updateItem(clipId, { transcriptCaptions: undefined } as Partial<TimelineItem>)
    }
    const ids = insertedItems.map((item) => item.id)
    if (insertedItems.length > 0) {
      addItems(insertedItems)
      if (options.selectUpdatedClips !== false) {
        useSelectionStore.getState().selectItems(ids)
      }
    }

    return {
      ids,
      removedItemCount: idsToRemove.size,
    }
  }

  async enableTranscriptCaptions(
    mediaId: string,
    options: InsertTranscriptAsCaptionsOptions = {},
  ): Promise<EnableTranscriptCaptionsResult> {
    const transcript = await getTranscript(mediaId)
    if (!transcript) {
      throw new Error('No transcript found for this media item')
    }

    const { items } = useItemsStore.getState()
    const { fps } = useTimelineSettingsStore.getState()
    const project = useProjectStore.getState().currentProject
    const targetClips = this.resolveCaptionTargetClips(mediaId, options.clipIds)
    if (targetClips.length === 0) {
      throw new Error('Select a clip for this media, or place one on the timeline first')
    }

    const canvasWidth = project?.metadata.width ?? DEFAULT_PROJECT_WIDTH
    const canvasHeight = project?.metadata.height ?? DEFAULT_PROJECT_HEIGHT
    const defaultCaptionTemplate = getCaptionStyleTemplateFromPreset(
      useSettingsStore.getState().defaultCaptionStylePresetId,
      canvasWidth,
      canvasHeight,
    )
    const sourceCues = buildTimelineTranscriptCaptionCues(mediaId, transcript.segments)
    const generatedCaptionIdsToRemove = options.replaceExisting
      ? new Set(
          targetClips.flatMap((clip) =>
            findReplaceableCaptionItemsForClip(items, clip, 'transcript').map((item) => item.id),
          ),
        )
      : new Set<string>()

    let updatedClipCount = 0
    for (const clip of targetClips) {
      const clipRange = getCaptionRangeForClip(clip, transcript.segments, fps)
      if (!clipRange) continue

      const existingGeneratedCaptions = options.replaceExisting
        ? findReplaceableCaptionItemsForClip(items, clip, 'transcript')
        : []
      const previousVirtualStyle = clip.transcriptCaptions?.style
      const existingStyle =
        existingGeneratedCaptions[0] !== undefined
          ? getCaptionTextItemTemplate(existingGeneratedCaptions[0])
          : undefined
      const mergedStyleTemplate = {
        ...definedCaptionStyleFields(defaultCaptionTemplate),
        ...definedCaptionStyleFields(previousVirtualStyle),
        ...definedCaptionStyleFields(existingStyle),
      } as CaptionTextItemTemplate
      const styleTemplate =
        Object.keys(mergedStyleTemplate).length > 0 ? mergedStyleTemplate : undefined

      updateItem(clip.id, {
        transcriptCaptions: {
          type: 'transcript',
          mediaId,
          enabled: true,
          updatedAt: Date.now(),
          sourceTranscriptUpdatedAt: transcript.updatedAt,
          timingVersion: TRANSCRIPT_CAPTION_TIMING_VERSION,
          cues: sourceCues,
          ...(styleTemplate ? { style: styleTemplate } : {}),
        },
      } as Partial<TimelineItem>)
      updatedClipCount += 1
    }

    if (updatedClipCount === 0 && generatedCaptionIdsToRemove.size === 0) {
      throw new Error('Transcript does not overlap the selected clip source range')
    }

    if (generatedCaptionIdsToRemove.size > 0) {
      removeTimelineItemsExact([...generatedCaptionIdsToRemove])
    }

    if (updatedClipCount > 0 && options.selectUpdatedClips !== false) {
      useSelectionStore.getState().selectItems(targetClips.map((clip) => clip.id))
    }

    return {
      updatedClipCount,
      removedItemCount: generatedCaptionIdsToRemove.size,
    }
  }

  private resolveCaptionTargetClips(
    mediaId: string,
    clipIds?: readonly string[],
  ): CaptionableClip[] {
    const { items } = useItemsStore.getState()
    const selection = useSelectionStore.getState()
    const playheadFrame = usePlaybackStore.getState().currentFrame

    const matchingClips = items
      .filter(
        (item): item is CaptionableClip =>
          (item.type === 'video' || item.type === 'audio') && item.mediaId === mediaId,
      )
      .sort((a, b) => a.from - b.from)

    if (matchingClips.length === 0) {
      return []
    }

    if (clipIds && clipIds.length > 0) {
      const requestedClipIds = new Set(clipIds)
      return matchingClips.filter((clip) => requestedClipIds.has(clip.id))
    }

    const selectedClips = selection.selectedItemIds
      .map((id) => matchingClips.find((clip) => clip.id === id))
      .filter((clip): clip is CaptionableClip => clip !== undefined)

    if (selectedClips.length > 0) {
      return selectedClips
    }

    if (matchingClips.length === 1) {
      return matchingClips
    }

    const clipAtPlayhead = matchingClips.find(
      (clip) => playheadFrame >= clip.from && playheadFrame < clip.from + clip.durationInFrames,
    )
    if (clipAtPlayhead) {
      return [clipAtPlayhead]
    }

    return []
  }

  private resolvePreferredCaptionTrackId(
    tracks: readonly TimelineTrack[],
    items: readonly TimelineItem[],
    existingCaptions: ReadonlyArray<{ trackId: string }>,
    range: { startFrame: number; endFrame: number },
  ): string | null {
    const trackIds = [...new Set(existingCaptions.map((item) => item.trackId))]
    if (trackIds.length !== 1) {
      return null
    }

    const preferredTrack = tracks.find((track) => track.id === trackIds[0])
    if (!preferredTrack || !isCaptionTrackCandidate(preferredTrack, items)) {
      return null
    }

    const hasOverlap = items.some((item) => {
      if (item.trackId !== preferredTrack.id) {
        return false
      }

      const itemEnd = item.from + item.durationInFrames
      return item.from < range.endFrame && itemEnd > range.startFrame
    })

    return hasOverlap ? null : preferredTrack.id
  }
}

export const mediaTranscriptionService = new MediaTranscriptionService()
