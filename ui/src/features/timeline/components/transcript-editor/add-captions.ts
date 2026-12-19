// SPDX-License-Identifier: MIT

import { toast } from 'svelte-sonner'
import { t } from '$lib/i18n.svelte'
import type { CaptionWord } from '@/shared/state/clipboard'
import { useSelectionStore } from '@/shared/state/selection'
import { mediaTranscriptionService } from '@/features/timeline/deps/media-transcription-service'

/** Keep the speaker selected so the transcript stays open until the user asks to edit the captions. */
export function addCaptions(words: readonly CaptionWord[]): void {
  try {
    const ids = mediaTranscriptionService.insertCaptionWords(words)
    if (!ids.length) {
      toast.info(t('transcript.noNewCaptions'))
      return
    }
    toast.success(t('transcript.captionsAdded'), {
      action: {
        label: t('transcript.editCaptions'),
        onClick: () => useSelectionStore.getState().selectItems(ids),
      },
    })
  } catch (error) {
    toast.error(error instanceof Error ? error.message : t('transcript.captionError'))
  }
}
