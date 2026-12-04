// SPDX-License-Identifier: MIT

/**
 * Whether this browser can decode a source's primary video and audio tracks,
 * read through range requests as a render reads them. A render of a track it
 * can't decode doesn't fail: the picture freezes or goes black, the sound goes
 * silent. A server renderer asks first, and converts what fails.
 */

import {
  createMediabunnyInputSource,
  MEDIA_INPUT_FORMAT_OPTIONS,
} from '@/infrastructure/browser/mediabunny-input-source'
import { ensureProResDecoderRegistered } from '@/infrastructure/browser/register-prores-decoder'
import { ensureAc3DecoderRegistered } from '@/shared/utils/ac3-decoder'

export interface TrackDecodability {
  codec: string | null
  decodable: boolean
}

export interface MediaDecodability {
  mediaId: string
  /** The container's MIME type (`video/MP2T`, `video/mp4`, ...); null where it couldn't be read. */
  container: string | null
  /** Null where the source has no such track. */
  video: TrackDecodability | null
  audio: TrackDecodability | null
  /** Why the source couldn't be read at all. */
  error?: string
}

export async function probeDecodability(
  media: ReadonlyArray<{ mediaId: string; url: string }>,
): Promise<MediaDecodability[]> {
  const [mb] = await Promise.all([
    import('mediabunny'),
    ensureProResDecoderRegistered(),
    ensureAc3DecoderRegistered(),
  ])
  return Promise.all(
    media.map(async ({ mediaId, url }): Promise<MediaDecodability> => {
      const input = new mb.Input({
        formats: mb.ALL_FORMATS,
        formatOptions: MEDIA_INPUT_FORMAT_OPTIONS,
        source: createMediabunnyInputSource(mb, url, { read: { purpose: 'export' } }),
      })
      try {
        const [format, video, audio] = await Promise.all([
          input.getFormat(),
          input.getPrimaryVideoTrack(),
          input.getPrimaryAudioTrack(),
        ])
        const of = async (track: typeof video | typeof audio) =>
          track ? { codec: track.codec ?? null, decodable: await track.canDecode() } : null
        return {
          mediaId,
          container: format.mimeType,
          video: await of(video),
          audio: await of(audio),
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        return { mediaId, container: null, video: null, audio: null, error: message }
      } finally {
        input.dispose()
      }
    }),
  )
}
