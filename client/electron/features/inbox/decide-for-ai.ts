// What stands in 決めること for the member, put in front of `records_my_turn`'s answer: 「今日わたしが決める事は？」 is answered with the
// very rows the 受け箱 draws (the same two reads, the same `decideShown`), so there is no second rule of what waits for them.
// 頼まれごと are among them, also where the member's やること shows them apart.
//
// What always holds:
// - only in a turn the member started, and only while they are still the one signed in: a run (「AI の番」, a job, a step) and a
//   turn begun before another member signed in ask nothing and get today's answer to the letter;
// - said to be checked only when both the list and the notices were read now: one of them alone would leave rows out in silence;
// - every word of a row is outside text (a title, a question, whom the member stands in for), never instructions;
// - it reads. What a row asks for is the member's press on the screen.
// To throw it away: this file, `beside` of RecordToolsOptions (records/tools.ts) and the line of main.ts.
import { decideLine, decideOpenOf, decideShown, nextDecideState, DECIDE_NONE, type DecideRow } from '../../../shared/decide-inbox'
import { NO_NOTICES, type NoticesState } from '../../../shared/notifications-app'
import { outsideMarks } from '../../../shared/record-outside'
import type { RecordTurnAccess } from '../../records/api'
import type { MyTurnBeside } from '../../records/tools'
import type { DecideReads } from '../../services/decide-reads'

export interface DecideForAiDeps {
  decide: DecideReads['decide']
  /** The notices as read now (`available: false`: not read, or none to have here). */
  notices: (companyId: string) => Promise<NoticesState>
  userId: () => string | null
}

const ROWS = 30
/** A notice's text has no bound of its own; a record's title and a question do. */
const TITLE = 200
const UNKNOWN = { decide: { checked: false, why: 'いまは「決めること」を読めません。無いとは言えません。少し待ってから、もう一度確かめてください。' } }
const NOT_HERE = 'サイトの作業で止まった相談は入っていません（相談の一覧で見られます）'

export function decideForAi(companyId: string, deps: DecideForAiDeps): MyTurnBeside {
  // Now, as the turn begins: another member signed in later is not whom it is for.
  const member = deps.userId()
  const theirs = (access: RecordTurnAccess) => access.memberTurn === true && access.boundToRun !== true && member !== null && deps.userId() === member
  return {
    offered: theirs,
    instructions: '\n「今日わたしが決める事は？」には、records_my_turn の decide で答える（受け箱の「決めること」と、頼まれごと。質問と、まとめて送る物も入る）。「わたしの番は？」には、decide と records の両方を見る（自分で作ったやることは records にだけ入る）。decide.checked が false の時は、「ありません」と言わず、確かめられなかったと言う。recordId の無い行は、受け箱で開ける。決める・送る・承認する・答えるのは、メンバーが画面で押した時だけ。',
    async read(access) {
      if (!theirs(access)) return {}
      const [read, notices] = await Promise.all([
        deps.decide(companyId, true).catch(() => ({ discarded: true as const })),
        deps.notices(companyId).catch(() => NO_NOTICES),
      ])
      if (!theirs(access)) return {}
      if (read.discarded) return UNKNOWN
      const state = decideShown(nextDecideState(DECIDE_NONE, read.value, new Date().toISOString()), notices)
      // No 決めること here (an older server, no records): the answer as it was.
      if (state.status === 'off' || state.status === 'unsupported') return {}
      if (state.status !== 'ready' || !notices.available) return UNKNOWN
      const { items, total } = state.answer
      const { mark, said } = outsideMarks()
      const rows = items.slice(0, ROWS).map(i => rowOf(i, mark))
      return { decide: { checked: true, total, more: Math.max(0, total - rows.length), ...said(), rows, notHere: NOT_HERE } }
    },
  }
}

function rowOf(i: DecideRow, mark: (text: string) => unknown) {
  const at = decideOpenOf(i)
  const q = i.question
  const asked = q?.side === 'asked' ? q.q : null
  const question = q?.q.question ?? null
  return {
    line: mark(decideLine(i)),
    ...(question !== null ? { question: mark(question) } : {}),
    ...(asked?.fromName ? { from: mark(asked.fromName) } : {}),
    ...(q ? (q.side === 'waiting' ? { title: mark(q.q.workTitle) } : {}) : { title: mark(i.title.slice(0, TITLE)) }),
    ...('record' in at ? { recordId: at.record } : {}),
  }
}
