/**
 * How a consultation とまり handed on ended, in a few words (owner decision 2026-12-17 B: no fixed prose format; the app
 * reads signals). Pure: the screen composes it from what the app already knows, never from the AI's prose.
 *
 * Invariants:
 * - Only facts the app holds: the request's state (T1, which reads the consultation's status: a pending approval or
 *   question, 「確認をお願いします」 — the AI's own validated signal, `request_review` —, a stop, a finish; an approval
 *   waiting from its status's kind), the cards of its latest reply still waiting for an answer (`tomari:handedCards`'s
 *   count: a card shown again outside may be pressed already, so only that count is read) and what the app recorded it made (`tomari:made`:
 *   files, cloud puts, records). Nothing here reads a reply's words, so a reply cannot claim 「終わった」 or invent a need.
 * - Said only once the turn is over: a consultation still working or waiting has no report (its row says so).
 * - Counts, never names: names stay where they are checked (the made list, the cards, the question line).
 */
import type { TomariRequestState } from './tomari-requests'

/** The three ends the owner named: 終わった／止まった／あなたが要る. */
export type TomariReportState = 'finished' | 'stopped' | 'needsYou'

/** What needs the member, by kind (each opens the consultation where it waits). */
export type TomariReportNeedKind = 'approval' | 'question' | 'check' | 'card'

export interface TomariReportNeed { kind: TomariReportNeedKind; count: number }

export interface TomariReport {
  state: TomariReportState
  needs: TomariReportNeed[]
  /** What the app recorded it made (named in the made list), and whether more may exist. */
  outputs: { count: number; more: boolean }
}

export interface TomariReportFacts {
  state: TomariRequestState
  /** What the consultation asks now, from its status: a question card, or 「確認をお願いします」 after its turn. */
  asks: 'approval' | 'question' | 'check' | null
  /** Cards of its latest reply with cards still waiting for the member's answer, pressed in the consultation. */
  cards: { waiting: number } | null
  /** What the app recorded it made: named now, counted only, and whether more may exist. */
  made: { shown: number; hidden: number; more: boolean } | null
}

const STATE_OF: Readonly<Partial<Record<TomariRequestState, TomariReportState>>> = Object.freeze({
  result: 'finished', stopped: 'stopped', yourTurn: 'needsYou',
})

/**
 * The report of one handed consultation, or null while it is not over (working, waiting, not known) and once the member
 * is done with it (済みました: its cards are no longer read, so nothing could say one still waits; the row says so).
 */
export function tomariReportOf(facts: TomariReportFacts): TomariReport | null {
  let state = STATE_OF[facts.state]
  if (!state) return null
  const needs: TomariReportNeed[] = []
  const add = (kind: TomariReportNeedKind, count: number) => { if (count > 0) needs.push({ kind, count }) }
  add('approval', facts.asks === 'approval' ? 1 : 0)
  add('question', facts.asks === 'question' ? 1 : 0)
  add('check', facts.asks === 'check' ? 1 : 0)
  add('card', facts.cards?.waiting ?? 0)
  // A finish whose last reply still holds a card waiting for an answer is not over for the member: it needs them.
  if (state === 'finished' && needs.length > 0) state = 'needsYou'
  const count = (facts.made?.shown ?? 0) + (facts.made?.hidden ?? 0)
  return { state, needs, outputs: { count, more: facts.made?.more ?? false } }
}

export const TOMARI_REPORT_WORDS = Object.freeze({
  state: { finished: '終わった', stopped: '止まった', needsYou: 'あなたが要る' } as Readonly<Record<TomariReportState, string>>,
  need: {
    approval: (n: number) => `承認${n}件`,
    question: () => '質問',
    check: () => '確認',
    card: (n: number) => `カード${n}件`,
  } as Readonly<Record<TomariReportNeedKind, (n: number) => string>>,
  outputs: (n: number, more: boolean) => `作ったもの${n}件${more ? '以上' : ''}`,
  label: '渡した相談の結果',
})

/** The report as one short line (the list's tag, a screen reader's label): 「あなたが要る・承認1件・作ったもの2件」. */
export function tomariReportLine(report: TomariReport): string {
  const parts = [TOMARI_REPORT_WORDS.state[report.state], ...report.needs.map(n => TOMARI_REPORT_WORDS.need[n.kind](n.count))]
  if (report.outputs.count > 0 || report.outputs.more) parts.push(TOMARI_REPORT_WORDS.outputs(report.outputs.count, report.outputs.more))
  return parts.join('・')
}
