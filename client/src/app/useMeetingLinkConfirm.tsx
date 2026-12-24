// A 〇〇 chosen or made for a meeting: who will see part of the meeting is said first, and it is linked only on ［つなぐ］
// (design §2/§5). The question's ［はい］ says the same beside itself (useMeetingQuestion.ts).
import { useState } from 'react'
import { meetingLinkSentence } from '../../shared/minutes-app'
import { bundleViewers } from '../features/minutes/api'
import { ConfirmDialog } from '../shared/ui/ConfirmDialog'

type Asking = { title: string; message: string; answer: (yes: boolean) => void }

export function useMeetingLinkConfirm(companyId: string) {
  const [asking, setAsking] = useState<Asking | null>(null)
  return {
    /** True once the member agreed to show part of the meeting to the 〇〇's people (`b` null: a new one). */
    agreed: async (b: { id: string; title: string; typeLabel?: string } | null, word: string): Promise<boolean> => {
      const viewers = b ? await bundleViewers(companyId, b.id) : null
      return new Promise(resolve => setAsking({
        title: b ? `「${b.title}」につなぐ` : `新しい${word}につなぐ`, message: meetingLinkSentence(b?.typeLabel ?? word, viewers),
        answer: yes => { setAsking(null); resolve(yes) },
      }))
    },
    dialog: (
      <ConfirmDialog isOpen={asking !== null} title={asking?.title ?? ''} message={asking?.message ?? ''} confirmText="つなぐ" cancelText="やめる"
        confirmOnEnter={false} onConfirm={() => asking?.answer(true)} onCancel={() => asking?.answer(false)} />
    ),
  }
}
