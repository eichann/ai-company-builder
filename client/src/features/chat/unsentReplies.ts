// What the member was writing in a 連絡's reply box, kept while the app runs: the middle draws only the tab chosen, so
// another row, another tab or a clicked Mac notification takes the box off the screen, and it comes back as it was left.
// Per company and per box (a 連絡, or the draft it shows). Memory only: never on disk, never logged; gone once sent, and all
// of it at a sign-out or another member's sign-in.
import { useAuthStore } from '../../stores/authStore'

/** `from`: the saved text an edit started from (a draft's box only). `ticked`: the 宛先 the member chose (an empty box's). */
export interface UnsentReply { text: string; from?: string; ticked?: string[] | null }

const kept = new Map<string, UnsentReply>()
const keyOf = (companyId: string, boxId: string) => `${companyId}\n${boxId}`

export const unsentReplyOf = (companyId: string, boxId: string): UnsentReply | null => kept.get(keyOf(companyId, boxId)) ?? null

/** Null: nothing of the member's is in the box any more (sent, saved, emptied). */
export function keepUnsentReply(companyId: string, boxId: string, reply: UnsentReply | null): void {
  if (reply) kept.set(keyOf(companyId, boxId), reply)
  else kept.delete(keyOf(companyId, boxId))
}

useAuthStore.subscribe((now, before) => { if ((now.user?.id ?? null) !== (before.user?.id ?? null)) kept.clear() })
