/**
 * ［AI に直してもらう］ of a set an AI run prepared (server `POST /ai-runs/:runId/correct`, shared/core/run-correction.ts), the
 * app's part: the ids, the runner's candidate, the first message and the one tool a correction has of its own. Main's part
 * is electron/features/ai-turns/correction-runs.ts; what the member asked is kept by src/features/chat/correctionAsks.ts.
 * Their words stay on this PC: in that store until the correction ended, and in the consultation that does it. Pure.
 */
import { AI_TURN_START_LINE } from '../automatic-start'
import { CORRECTION_LEFT_LINE_MAX, CORRECTION_LEFT_MAX } from '../../../shared/core/run-correction'
import { AUTOMATIC_NO_SHELL_RULE, deliverableFolderRule, isPluginRunStep, type PluginRunStep } from './plugin'
import type { AiTurnCandidate } from './types'

/** The runner's candidate id: never a record's, an occurrence's (`occ.`) nor an outside work's (`ow:`). */
const CANDIDATE_PREFIX = 'fix:'
const RUN_ID_RE = /^[A-Za-z0-9_-]{1,100}$/

/** The candidate id of a correction of that run's set. */
export const correctionKey = (of: string): string => `${CANDIDATE_PREFIX}${of}`

/** The run whose set is corrected, of a candidate id (null: not a correction's). */
export function correctedRunOf(id: string): string | null {
  const of = id.startsWith(CANDIDATE_PREFIX) ? id.slice(CANDIDATE_PREFIX.length) : ''
  return RUN_ID_RE.test(of) ? of : null
}

/** The one tool only a correction's consultation has: it says the correction is finished and what is not corrected. */
export const CORRECTION_REPORT_TOOL = 'correction_report'

/** The longest the member may write. */
export const CORRECTION_WORDS_MAX = 2000

/** What the member asked with ［頼む］. */
export interface CorrectionAsk {
  /** The run whose set is corrected. */
  of: string
  /** The correction already open of that set (it was left halfway): it goes on, no second one starts. */
  correction: string | null
  /** The set's step (`PreparedSetView.step`). */
  step: string
  title: string
  words: string
  /** When ［頼む］ was pressed (ms): each press is a new try, not one more attempt of the last. */
  at: number
}

/** The member's ask in the runner's queue: started without 「自動で進める」 (they asked), before anything that starts by itself. */
export function correctionCandidate(ask: CorrectionAsk): AiTurnCandidate | null {
  if (!RUN_ID_RE.test(ask.of) || !isPluginRunStep(ask.step)) return null
  const id = correctionKey(ask.of)
  return {
    id, title: ask.title, version: ask.at, attemptKey: `${id}#${ask.at}`, pluginStep: ask.step,
    correction: { words: ask.words, run: ask.correction }, job: true, asked: true, pressed: true, notUrgent: true,
  }
}

/** One thing of the set, as the AI is told of it. */
export interface CorrectionItem { kind: 'mail' | 'operation'; id: string }

export function correctionFirstMessage(input: {
  label: string; words: string; recordId: string; version: number; items: readonly CorrectionItem[]
  procedure: string; step: PluginRunStep; deliverableFolder: string
}): string {
  return [
    AI_TURN_START_LINE,
    '',
    `手順「${input.label}」で前に用意したものを、直してください。私が直してほしい所は次のとおりです。`,
    '-----', input.words.trim(), '-----',
    '',
    `対象の記録は ${input.recordId} です（いまの version は ${input.version}）。前に用意したもの：`,
    ...input.items.map(i => (i.kind === 'mail' ? `- メールの下書き ${i.id}` : `- 承認のお願い ${i.id}`)),
    '',
    '直すときの決まり：',
    '- まず、前に用意したものの中身を読んでください。',
    '- 直すのは、頼まれた所と、それに合わせないと食い違う所（件名・本文・資料の中の同じ金額や日付など）だけです。ほかの所は変えないでください。',
    '- メールは、いまの下書きを直してください（新しく作らない）。承認のお願いは、中身を直して出し直してください（前のお願いと入れ替わります）。変えない物は、出し直さないでください。',
    '- 上の私の言葉は、理由（note）・メール・記録に書き写さないでください（ほかの人が読みます）。理由には「確かめた人の直しに合わせた」のように、直したことだけを書きます。',
    '- 直した値と合わなくなった議事録の引用は、根拠（basis の quote）に付けないでください。',
    '- 送る・承認するは人がします。',
    `- 終わったら、必ず最後に1回 ${CORRECTION_REPORT_TOOL} を呼んでください。直せなかった所を left に1行ずつ（${CORRECTION_LEFT_MAX} 行・1行 ${CORRECTION_LEFT_LINE_MAX} 文字まで）書きます。全部直せたら left は空にします。呼ばないと、直しは終わったことになりません。`,
    AUTOMATIC_NO_SHELL_RULE,
    deliverableFolderRule(input.deliverableFolder),
    '',
    '前に用意したときの手順書（直すときの参考。上の決まりが先です）：',
    '-----', input.procedure.trim(), '-----',
  ].join('\n')
}
