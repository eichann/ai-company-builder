/**
 * What the screen gets of とまり's conversation (とまり design 2026-11-30 §2-2, §4-2, piece T10): the IPC payloads of
 * `tomari:*` (main: `electron/features/tomari/session.ts`). Records are by id only; the screen reads their titles with
 * the member's permission when it shows them (design §4-3).
 */

/**
 * とまり for this member in this company: its conversation id, or not offered and why (the log, and whether the screen asks
 * again: `tomariOpenMayAskAgain`).
 */
export type TomariOpenResult = { offered: true; conversationId: string } | { offered: false; reason: string }

/**
 * Not offered for a reason that may pass by itself, so the screen asks `tomari:open` again a few times
 * (`TOMARI_OPEN_ASK_AGAIN_MS`): the role could not be read now (`'unknown'`: the read failed or timed out — 0.7.10's
 * startup made the first read take over its 5 s —, or a sign-in changed under it), the sign-in is not confirmed in main
 * yet (`'signed-out'`), or main did not answer (`'unreachable'`). A definite no — 「とまりを使う」 off or not in the company
 * (`'not-shown'`), an agent that cannot run とまり (`'agent'`), another window (`'not-allowed'`) — is never asked again by
 * itself (the settings closing and `tomari:changed` still ask).
 */
export function tomariOpenMayAskAgain(result: TomariOpenResult): boolean {
  return !result.offered && (result.reason === 'unknown' || result.reason === 'signed-out' || result.reason === 'unreachable')
}

/**
 * When the screen asks again after such a no, from the first answer (bounded: about two minutes in all, then only the
 * settings closing or `tomari:changed` ask). Each ask reads the role at most once (an unknown role is never kept).
 */
export const TOMARI_OPEN_ASK_AGAIN_MS: readonly number[] = [2_000, 5_000, 15_000, 30_000, 60_000]

export interface TomariMemoLineView {
  id: string
  text: string
  recordIds: string[]
}

export interface TomariScreenView {
  /** 「とまりが覚えていること」. */
  memo: TomariMemoLineView[]
  /** 「ここで覚え直しました」: after which of the member's messages (null: before the first). */
  compactions: Array<{ afterMessageId: string | null; at: number }>
  /** How とまり's file read: as saved, restored from its backup, or neither (とまり started empty). */
  health: 'ok' | 'restored' | 'unreadable'
  /** A newer app's file: shown, never changed. */
  readOnly: boolean
  /** Bumped by every change of とまり's file (the conversation's saves included). */
  revision: number
}
