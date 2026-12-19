// The new 受け箱's access to the main process (src/shared/ipc/electron-api.ts): one small read port. Main reads
// 「決めること」 with the member's session on the title bar's watcher's moments, only while the switch is on here.
import type { ElectronPort } from '../../shared/ipc/electron-api'
import { AI_DONE_NONE, DECIDE_NONE, NEEDS_REPLY_UNDO_NOTE, type AiDoneState, type DecideState } from '../../../shared/decide-inbox'
import type { AiDoneItemView } from '../../../../shared/types/decide-list'

export type DecideReads = ElectronPort<'watchDecide' | 'getDecideState' | 'onDecideChanged'>

/**
 * The switch is on for this company: main reads it now and on its moments, and `listener` hears when it may have changed
 * (also once at the start). `handed`: 頼まれごと too (`?include=handed`, the member turned やること off). Unsubscribing tells main the switch is off (it forgets what it read).
 */
export function subscribeDecide(companyId: string, listener: () => void, handed = false, reads: DecideReads = window.electronAPI): () => void {
  let active = true
  const stop = reads.onDecideChanged(change => { if (active && change.companyId === companyId) listener() })
  void Promise.resolve(reads.watchDecide(companyId, handed)).catch(() => {}).then(() => { if (active) listener() })
  return () => {
    active = false
    stop?.()
    void Promise.resolve(reads.watchDecide(null)).catch(() => {})
  }
}

export async function getDecideState(companyId: string, reads: DecideReads = window.electronAPI): Promise<DecideState> {
  try { return (await reads.getDecideState(companyId)) ?? DECIDE_NONE } catch { return DECIDE_NONE }
}

/** 「AI が済ませたもの」: read by main with the session, only while the switch is on (`none` hides it). */
export type AiDoneReads = ElectronPort<'getDecideAiDone' | 'onDecideChanged'>

/** `listener` hears each time main read 決めること of this company (its answer carries the time, so every read), and once now. */
export function subscribeAiDone(companyId: string, listener: () => void, reads: AiDoneReads = window.electronAPI): () => void {
  let active = true
  const stop = reads.onDecideChanged(change => { if (active && change.companyId === companyId) listener() })
  void Promise.resolve().then(() => { if (active) listener() })
  return () => { active = false; stop?.() }
}

export async function getAiDone(companyId: string, reads: AiDoneReads = window.electronAPI): Promise<AiDoneState> {
  try { return (await reads.getDecideAiDone(companyId)) ?? AI_DONE_NONE } catch { return AI_DONE_NONE }
}

/**
 * A row's press, by what the server listed (`putBack`): `take_up` 「やることに戻す」 is the type's own 「やることにする」 at
 * the listed version (back to 届いた; after it the AI may not set it aside again); `needs_reply` 「返事が要る」 makes a 返事のお願い
 * for that message (`inbox:needsReply`; the message is not moved, the AI does not judge the need again). The server decides
 * every press. 決めること is read again on main's own moments (the records signal the write brings): never `watchDecide` from
 * here, which would make a company watched again after a company change or the switch going off while the press ran (Codex).
 */
export type AiDonePutBack = ElectronPort<'actOnTask' | 'markNeedsReply' | 'getAutoTurnSettings'>

/** What a press did: put back, a 返事のお願い made (with what its ［取り消す］ needs), or the words why not. */
export type PutBackDone =
  /** `aiRunsByItself`: the member's 「自動で進める」 read after the press (unreadable: false — the AI is never promised). */
  | { ok: true; kind: 'take_up'; aiRunsByItself: boolean }
  | { ok: true; kind: 'needs_reply'; replyRequestId: string; version: number; state: 'preparing' | 'open' }
  | { ok: false; words: string }

const OFFLINE_WORDS = 'サーバーとつながっていません。もう一度お試しください。'

export async function putBackAiDone(companyId: string, item: AiDoneItemView, writes: AiDonePutBack = window.electronAPI): Promise<PutBackDone> {
  if (!item.putBack) return { ok: false, words: 'この連絡は戻せません。' }
  try {
    if (item.putBack === 'needs_reply') {
      const r = await writes.markNeedsReply(companyId, item.recordId, item.version)
      if (r.success) return { ok: true, kind: 'needs_reply', replyRequestId: r.result.replyRequestId, version: r.result.version, state: r.result.state }
      if (r.offline) return { ok: false, words: OFFLINE_WORDS }
      if (r.code === 'ALREADY_MADE') return { ok: false, words: r.replyRequestId ? 'もう返事のお願いになっています。' : r.error }
      if (r.code === 'VERSION_CONFLICT') return { ok: false, words: 'ほかで変わりました。もう一度開いてください。' }
      return { ok: false, words: r.error }
    }
    const r = await writes.actOnTask(companyId, item.recordId, { action: item.putBack, expectedVersion: item.version })
    if (!r.success) return { ok: false, words: r.offline ? OFFLINE_WORDS : r.error }
    // Written already: a failed read only means the AI is not promised (never 「戻せませんでした」).
    const auto = await (async () => writes.getAutoTurnSettings(companyId))().catch(() => null)
    return { ok: true, kind: 'take_up', aiRunsByItself: auto?.enabled === true }
  } catch {
    return { ok: false, words: '戻せませんでした。もう一度お試しください。' }
  }
}

/**
 * ［取り消す］ after 「返事が要る」: the 返事のお願い's own 返事をしない (`drop`, its note required) at the version the press answered
 * — never a later one, so whatever the AI or another PC did to it since is not undone (the server refuses). The row does
 * not come back (work was made from it); the 返事のお願い's card keeps 「やり直す」. Null when done, else the words.
 */
export async function undoNeedsReply(companyId: string, done: { replyRequestId: string; version: number }, writes: Pick<AiDonePutBack, 'actOnTask'> = window.electronAPI): Promise<string | null> {
  try {
    const r = await writes.actOnTask(companyId, done.replyRequestId, { action: 'drop', expectedVersion: done.version, note: NEEDS_REPLY_UNDO_NOTE })
    return r.success ? null : r.offline ? OFFLINE_WORDS : r.error
  } catch {
    return '取り消せませんでした。もう一度お試しください。'
  }
}
