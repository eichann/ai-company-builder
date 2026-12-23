// これを外すと起きる事故：非公開フォルダを読んだ相談の言葉を別の相談へ移しても印が移らず、尋ねずに公開の場所や外へ出る（#1271・#1285）
/**
 * Whether a consultation read a private folder — 読んだ / 読んでいない / 分からない — and the one way words move from one
 * consultation into another (private-read-guard.ts says what the mark then makes the AI ask).
 *
 * Before, "did that consultation read a private folder" was answered in several places, each from part of what is known:
 * this run's memory (`privateReadStateIfAny`: absent read as 「読んでいない」), the mark kept on disk
 * (private-marks-store.ts), とまり's finishing (`carriesPrivateReads`). A path that asked only one of them lost the mark
 * (audit F17, #1271, #1285). Here every source is asked, in one place:
 *
 * - 読んだ `read`: this run saw it read one, the mark is kept on disk, or it is とまり's finishing of consultations that did.
 * - 分からない `unknown`: none of them says so and the member may read a private folder (a consultation not seen from its
 *   first turn is never known clean: its stored history keeps no tool inputs), or とまり's record could not be read.
 * - 読んでいない `not-read`: nothing says so and the member reads no private folder now.
 *
 * `PrivateMark` is a checked type (shared/guardrails/gates.mjs): only this file makes one. `moveWords` is the one way
 * words of another consultation get into a conversation; it carries the mark unless the source is 読んでいない.
 */
import { carryPrivateReads, hasReadPrivate, privateReadStateIfAny, type PrivateReadState } from './private-read-guard'
import type { PrivateMarks } from './private-marks-store'

declare const checkedMark: unique symbol

export type PrivateMark = ('read' | 'not-read' | 'unknown') & { readonly [checkedMark]: true }

const mark = (m: 'read' | 'not-read' | 'unknown'): PrivateMark => m as PrivateMark

export interface PrivateMarkSources {
  /** The mark kept with each consultation on this PC. Absent: memory only (tests). */
  kept?: Pick<PrivateMarks, 'read'>
  /** とまり's finishing made from consultations that read a private folder (chat-server.ts `carriesPrivateReads`). */
  finishing?: (companyId: string, conversationId: string) => boolean
  /** This run's memory of a consultation (default: private-read-guard.ts's). */
  inMemory?: (conversationId: string) => PrivateReadState | undefined
}

export interface PrivateMarkBook {
  /**
   * Whether a source says `conversationId` read a private folder (読んだ; a source that cannot be read says nothing), for
   * a record that keeps only what is known — とまり's group of a finishing. Its 分からない is decided where the words
   * arrive: the finishing's own turn gets them from とまり through `moveWords`.
   */
  saysRead(companyId: string, conversationId: string): boolean
  /**
   * Whether `conversationId` read a private folder. `null`: words from a consultation that cannot be named now (the
   * record of it did not read). `mayReadPrivate`: whether the member may read a private folder now (a throw counts as yes).
   */
  markOf(companyId: string | null, conversationId: string | null, mayReadPrivate: () => boolean): PrivateMark
  /**
   * Words of `from` were put into the conversation `to` (a tool read them, とまり handed or relayed them, they were kept
   * as its source): its mark comes along unless `from` is 読んでいない.
   */
  moveWords(companyId: string | null, from: string | null, to: PrivateReadState, mayReadPrivate: () => boolean): void
}

export function createPrivateMarkBook(sources: PrivateMarkSources = {}): PrivateMarkBook {
  const inMemory = sources.inMemory ?? privateReadStateIfAny

  /** 'read' when a source says so, 'unsure' when とまり's record could not be read, else null. */
  function said(companyId: string | null, conversationId: string): 'read' | 'unsure' | null {
    const seen = inMemory(conversationId)
    if (seen && hasReadPrivate(seen)) return 'read'
    if (companyId !== null && sources.kept) {
      // A kept mark that cannot be read: not known — the member's own reach decides (markOf).
      try { if (sources.kept.read(companyId, conversationId).marked) return 'read' } catch { /* not known */ }
    }
    if (companyId !== null && sources.finishing) {
      // とまり's file did not read: as if it said so (asking costs a confirmation; not asking could copy private words out).
      try { if (sources.finishing(companyId, conversationId)) return 'read' } catch { return 'unsure' }
    }
    return null
  }

  function markOf(companyId: string | null, conversationId: string | null, mayReadPrivate: () => boolean): PrivateMark {
    const s = conversationId === null ? null : said(companyId, conversationId)
    if (s === 'read') return mark('read')
    if (s === 'unsure') return mark('unknown')
    // Nothing says it read one. Never proof that it did not (a consultation not seen from its first turn); only a member
    // who reads no private folder now cannot have brought one in.
    let may = true
    try { may = mayReadPrivate() } catch { may = true }
    return mark(may ? 'unknown' : 'not-read')
  }

  return {
    saysRead: (companyId, conversationId) => said(companyId, conversationId) === 'read',
    markOf,
    moveWords(companyId, from, to, mayReadPrivate) {
      // Only 読んでいない keeps the mark back; anything else (a state added later too) carries it.
      if (markOf(companyId, from, mayReadPrivate) === 'not-read') return
      carryPrivateReads(to)
    },
  }
}
