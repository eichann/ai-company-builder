/**
 * What the screen gets of とまり's conversation (とまり design 2026-11-30 §2-2, §4-2, piece T10): the IPC payloads of
 * `tomari:*` (main: `electron/features/tomari/session.ts`). Records are by id only; the screen reads their titles with
 * the member's permission when it shows them (design §4-3).
 */

/** とまり for this member in this company: its conversation id, or not offered (and why, for the log only). */
export type TomariOpenResult = { offered: true; conversationId: string } | { offered: false; reason: string }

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
