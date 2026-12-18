// 「相談に渡す」 for とまり's AI (とまり design 2026-11-30 §3-1, §3-4, N6, piece T7): `tomari_hand_off`. Rides on the
// turn's record token, made per turn with what the turn knows (`turn.ts`, `NarrowedTurnContext`), as 「伝える」 is.
//
// - Only in a turn of the member's own words (T4's marks): an app line, a resume or a re-delivery hands nothing on, so
//   work is never started without the member's request.
// - Several distinct jobs per turn, up to `TOMARI_HANDOFF_LIMITS.perTurn` (orchestrator design 2026-12-04 §4 I2, I3): the
//   turn's intake ledger (`tomariTurnIntake`) counts a job at the call's first synchronous step, before anything is
//   awaited, so calls made at the same time are counted in their order. The same job again (`tomariHandoffJobKey`:
//   folder, 件, title and first message) waits for the first call and gets its answer, marked `sameAsBefore` — never a
//   second consultation. A job not handed on (not written, the gate or the 件 not checkable) gives its place back.
// - The answer is the queue's outcome in the app's fixed words (`TOMARI_HANDOFF_ANSWER_WORDS`, I7): 「受け付けました」 and
//   why one waits; the AI repeats facts, it does not explain. The fields of the answers before (`handed`, `requestId`,
//   `state`, `reason`, `consultations`) stay: conversations kept on this PC hold them, and the chat draws the link.
// - For the person the turn is for: the handle is taken when the turn's tools are made (`forSignedIn`), never later.
// - One turn's jobs are one group: each request keeps the member's message of the turn (`memberMessageId`, an id only),
//   so 「頼んだこと」 shows them together and the app says once when all of them are over (orchestrator design stage 1).
// - The AI chooses only words (title, first message) and the folder the work writes in; whether and when it starts is
//   the app's (`handoff.ts`), and the handed consultation gets the first message as the app's words.
// - About a 件 (`recordId`, memo 62): a consultation of that 件 already on this PC is used, never a second one — nothing
//   is started and the answer names it (the words go there through 「伝える」, the chat draws the link); with none, the
//   new consultation takes the record as its main topic, so the next 「この件を相談する」 finds it. The record's lineage is
//   read here with the turn's token (one the member cannot read now is the same as none given; a failed read with
//   nothing found starts nothing); whether the 件 has one is decided by the queue (`handOff`, I4) in the same
//   synchronous step as the write, with the consultations' list taken right then.
// - 「終わったら比較表に仕上げて」 (orchestrator design 2026-12-04 stage 2a, I13, D-N1): `finish` on any call of the turn.
//   The AI reads the intent; the app checks where it came from — `finish.words` must be a verbatim part of the member's
//   own words of this turn (`isOwnWordsFragment`), and the queue keeps that whole message with it (`takeFinish`). Once
//   per turn's group: the same again is the same, another one is refused. Whether and how it starts is the queue's, after
//   the group closed.
import { randomUUID } from 'crypto'
import { z } from 'zod'
import { OUTSIDE_VALUE_NOTE, outsideValue } from '../../../../shared/core/outside-text'
import { RECORD_ID_RE } from '../../../../shared/core/records'
import type { ChatSessionSummary } from '../../../shared/chat-history'
import { originLineage } from '../../../shared/record-lineage'
import type { RecordTurnAccess } from '../../records/api'
import type { ExtraRecordTools, RecordToolDescriptor, RecordToolProvider } from '../../records/tools'
import { readForLineage, TOMARI_CANNOT_LOOK_NOW } from './consultations-tool'
import type { NarrowedTurnContext } from '../chat/narrowed-turn'
import { isOwnWordsFragment } from '../../../shared/own-words'
import {
  TOMARI_FINISH_ANSWER_WORDS, TOMARI_HANDOFF_ANSWER_WORDS, TOMARI_HANDOFF_LIMITS, TOMARI_TURN_LEDGER_EMPTY, tomariGroupLineId, tomariHandoffFolder, tomariHandoffJobKey,
  tomariTurnIntake, tomariTurnRelease, type TomariTurnLedger,
} from '../../../shared/tomari-handoff'
import type { TomariHandOffMatter, TomariHandoffs } from './handoff'
import type { TomariStore } from './store'

export const TOMARI_HAND_OFF_TOOL = 'tomari_hand_off'

export interface TomariHandoffToolDeps {
  store: Pick<TomariStore, 'forSignedIn'>
  handoffs: Pick<TomariHandoffs, 'handOff' | 'takeFinish'>
  /** とまり is shown to the member in this company (T10's gate): nothing is handed off otherwise. */
  shown: (companyId: string) => Promise<boolean>
  /** This company's consultations on this PC (memo 62: a 件's consultation is used, not a second one). Absent: none known. */
  summaries?: (companyId: string) => readonly ChatSessionSummary[]
  /** Read once before the list is asked (the consultations put away: their index). Fails → nothing is handed on. */
  summariesReady?: (companyId: string) => Promise<void>
  newId?: () => string
}

const json = (v: unknown) => JSON.stringify(v)

/** One job's answer, and whether it was handed on (or answered for good): `release` gives its place in the turn back. */
interface JobAnswer { answer: Record<string, unknown>; release: boolean }

const refused = (error: string): JobAnswer => ({ answer: { handed: false, outcome: 'refused', error }, release: true })

/** A summing-up turn (［まとめを聞く］, stage 1b) only reads: said where the tool runs, whatever the AI was told. */
export const TOMARI_READ_ONLY_TURN = 'まとめの番は読むだけです。相談に渡したり伝えたりはできません。続けて頼みたいことがあれば、本人に聞いてください。'

export function createTomariHandoffTool(deps: TomariHandoffToolDeps, companyId: string, turn: Pick<NarrowedTurnContext, 'ownWords'> & Partial<Pick<NarrowedTurnContext, 'memberMessageId' | 'readOnly'>>, access?: RecordTurnAccess, signal?: AbortSignal): ExtraRecordTools {
  // Taken now, when the turn starts: the turn writes for this person only.
  const handle = deps.store.forSignedIn(companyId)
  // The turn's group: the member's message it answers (an id too long for its line groups nothing). A turn run again on
  // the same message (［続ける］, 再生成) whose group already got its 「全部終わった」 line starts a group of its own, so its
  // jobs are not lost behind a line already written. Decided once, at the turn's first call.
  let group: string | undefined | null = null
  const groupOf = (): string | undefined => {
    if (group !== null) return group
    const base = turn.memberMessageId && tomariGroupLineId(turn.memberMessageId) ? turn.memberMessageId : undefined
    const done = base ? tomariGroupLineId(base) : null
    const said = !!done && !!handle?.read()?.messages.some(m => m.id === done)
    const again = base && said ? `${base.slice(0, 80)}_${(deps.newId ?? randomUUID)().replace(/[^A-Za-z0-9]/g, '').slice(0, 8)}` : base
    group = again && tomariGroupLineId(again) ? again : undefined
    return group
  }
  // The turn's intake (I2, I3): the jobs it took, and each one's answer while it is worked out (the same job asked
  // again waits for it).
  let ledger: TomariTurnLedger = TOMARI_TURN_LEDGER_EMPTY
  const answers = new Map<string, Promise<Record<string, unknown>>>()
  const titles = new Map<string, string>()
  const schema = z.object({
    title: z.string().trim().min(1).max(TOMARI_HANDOFF_LIMITS.titleChars).describe('新しい相談の名前 / the new consultation\'s title'),
    message: z.string().trim().min(1).max(TOMARI_HANDOFF_LIMITS.messageChars)
      .describe('新しい相談の最初の文：メンバーの元の言葉と、分かっていること / its first message: the member\'s own words and what you know'),
    folder: z.string().max(TOMARI_HANDOFF_LIMITS.folderChars).nullable()
      .describe('作業でファイルを書くフォルダ（会社フォルダからのパス、"" は会社フォルダ全体）。ファイルを書かないなら null / the company folder the work writes in ("" = all of it), null when it writes no files'),
    recordId: z.string().regex(RECORD_ID_RE).optional()
      .describe('その仕事がある件（記録）についてなら、その記録の id。その件の相談がすでにあれば新しく作らず、それを返す / the record the work is about: an existing consultation of that matter is returned instead of starting another'),
    finish: z.object({
      words: z.string().trim().min(1).max(2_000)
        .describe('本人の今回の言葉のうち、仕上げを頼んだ部分をそのまま（例：「終わったら比較表に仕上げて」）/ the member\'s words asking for it, verbatim'),
      folder: z.string().max(TOMARI_HANDOFF_LIMITS.folderChars).nullable()
        .describe('仕上げの成果物を書くフォルダ（会社フォルダからのパス）。ファイルを書かないなら null / the folder the finished work is written in, null for none'),
    }).strict().optional()
      .describe('本人が「終わったらまとめて・仕上げて」と頼んだときだけ：この頼みで渡す仕事が全部終わったら、結果を1つに仕上げる相談をアプリが始める。どの呼び出しに付けてもよい（1回の頼みに1つ）/ only when the member asked to finish the results into one: the app starts it once every job of this request is done'),
  }).strict()
  type Input = z.infer<typeof schema>
  const spec: RecordToolDescriptor = {
    name: TOMARI_HAND_OFF_TOOL, readOnly: false,
    display: { label: '相談に渡しました', running: '相談に渡しています' },
    schema,
    description: `ファイル・調べもの・Skill・ブラウザ操作の仕事を、ふつうの相談に渡して裏で始める。別々の仕事は1つずつ呼ぶ（1回の頼みで${TOMARI_HANDOFF_LIMITS.perTurn}件まで、同時に動くのは${TOMARI_HANDOFF_LIMITS.running}つまで、ほかは順番待ち）。始める時はアプリが決める。答えの words をそのまま伝える。\n` +
      `Hand file work, research, Skills or browser work to an ordinary consultation started in the background: one call per separate job (up to ${TOMARI_HANDOFF_LIMITS.perTurn} per request, ${TOMARI_HANDOFF_LIMITS.running} at work at once, the rest wait). The app decides when each starts; tell the member the answer's words as they are.`,
  }

  /** One job, after it was counted: the gate, the 件's lineage, then the queue's one synchronous step. */
  async function handOne(data: Input, folder: string | null): Promise<JobAnswer> {
    if (!handle) return refused('とまりの記録を読めませんでした。')
    if (!(await deps.shown(companyId).catch(() => false))) return refused('いまは相談に渡せません。')
    let lineage: { ids: string[]; failed: boolean } | null = null
    if (data.recordId && access) {
      const read = await originLineage(data.recordId, id => readForLineage(access, id, signal))
      // Not readable now: as none given. Not known (a read failed, nothing read): nothing is started.
      if (read.ids.length > 0) lineage = { ids: read.ids, failed: !!read.failed }
      else if (read.failed) return refused(TOMARI_CANNOT_LOOK_NOW)
    }
    if (lineage && data.recordId && deps.summariesReady) {
      try { await deps.summariesReady(companyId) } catch { return refused(TOMARI_CANNOT_LOOK_NOW) }
    }
    // From here to the queue's answer nothing is awaited: the list is the one the queue decides the 件 by.
    let matter: TomariHandOffMatter | undefined
    if (lineage && data.recordId) {
      let consultations: readonly ChatSessionSummary[]
      try { consultations = deps.summaries?.(companyId) ?? [] } catch { return refused(TOMARI_CANNOT_LOOK_NOW) }
      matter = { recordId: data.recordId, lineage: lineage.ids, failed: lineage.failed, consultations }
    }
    // A turn stopped meanwhile (the member's stop): no new work starts, and its group's line may be decided already.
    if (signal?.aborted) return refused('止められたため、相談に渡していません。')
    const groupId = groupOf()
    const requestId = (deps.newId ?? randomUUID)()
    const result = deps.handoffs.handOff(handle, { requestId, title: data.title, message: data.message, folder, ...(groupId ? { groupId } : {}) }, matter)
    switch (result.outcome) {
      case 'accepted': {
        const words = result.waiting ? TOMARI_HANDOFF_ANSWER_WORDS[`wait:${result.wait ?? 'slots'}`] : TOMARI_HANDOFF_ANSWER_WORDS.starting
        return { release: false, answer: { handed: true, outcome: 'accepted', requestId, state: words, words, ...(result.waiting ? { waitReason: result.wait ?? 'slots' } : {}) } }
      }
      case 'alreadyHanded': {
        const words = TOMARI_HANDOFF_ANSWER_WORDS.alreadyHanded
        return { release: false, answer: { handed: false, outcome: 'alreadyHanded', requestId: result.requestId, reason: words, words } }
      }
      case 'existing': {
        const words = TOMARI_HANDOFF_ANSWER_WORDS.existing
        return {
          release: false,
          answer: {
            handed: false, outcome: 'existing', outsideNote: OUTSIDE_VALUE_NOTE, reason: words, words,
            consultations: result.consultations.map(s => ({ id: s.id, title: outsideValue(s.title), updatedAt: s.updatedAt })),
          },
        }
      }
      case 'unknown': return refused(TOMARI_CANNOT_LOOK_NOW)
      case 'refused': return refused(result.error)
    }
  }

  /**
   * 「仕上げて」 (I13): the words must be a verbatim part of one of the member's own texts of this turn; that whole text
   * goes with it (a negation or a condition next to it is then seen — and asked — by the queue). Fixed words back.
   */
  function finishAnswer(input: { words: string; folder: string | null }): { taken: boolean; words: string } {
    const own = turn.ownWords
    const folder = tomariHandoffFolder(input.folder)
    const text = own?.texts.find(t => isOwnWordsFragment(input.words, { kind: 'own-words', texts: [t] }))
    if (!own || text === undefined || folder === undefined) return { taken: false, words: TOMARI_FINISH_ANSWER_WORDS.notOwnWords }
    const groupId = groupOf()
    if (!handle || !groupId) return { taken: false, words: TOMARI_FINISH_ANSWER_WORDS.noGroup }
    const taken = deps.handoffs.takeFinish(handle, groupId, { text, words: input.words, folder })
    switch (taken) {
      case 'taken': return { taken: true, words: TOMARI_FINISH_ANSWER_WORDS.taken }
      case 'takenAsk': return { taken: true, words: TOMARI_FINISH_ANSWER_WORDS.takenAsk }
      case 'same': return { taken: true, words: TOMARI_FINISH_ANSWER_WORDS.same }
      case 'other': return { taken: false, words: TOMARI_FINISH_ANSWER_WORDS.other }
      case 'closed': return { taken: false, words: TOMARI_FINISH_ANSWER_WORDS.closed }
      case 'refused': return { taken: false, words: TOMARI_FINISH_ANSWER_WORDS.noGroup }
    }
  }

  /** What this turn took so far, for the AI to see (§5: a job said again in other words is not caught by the key). */
  const takenThisTurn = () => ledger.jobs.flatMap(key => { const title = titles.get(key); return title ? [title] : [] })

  return {
    specs: [spec],
    instructions: `\n資料・調べもの・Skill・ブラウザ操作の頼みは tomari_hand_off で相談に渡す。別々の仕事なら1つずつ呼ぶ（1回の頼みで${TOMARI_HANDOFF_LIMITS.perTurn}件まで）。渡したかどうかは答えの words のとおりに伝える。本人が「終わったら比較表に仕上げて」のように結果をまとめる仕上げも頼んだときは、どれか1つの呼び出しに finish（words は本人の言葉をそのまま）を付ける。仕上げの受け付けは答えの finish.words のとおりに伝える。`,
    async execute(name, input) {
      if (name !== spec.name) return json({ error: 'この道具はありません。' })
      const parsed = schema.safeParse(input ?? {})
      const folder = parsed.success ? tomariHandoffFolder(parsed.data.folder) : undefined
      if (!parsed.success || folder === undefined) return json({ error: '入力が正しくありません。' })
      if (turn.readOnly) return json({ handed: false, outcome: 'refused', error: TOMARI_READ_ONLY_TURN })
      if (!handle) return json({ error: 'とまりの記録を読めませんでした。' })
      if (!turn.ownWords) return json({ error: 'メンバーが頼んだときだけ相談に渡せます。' })
      // The finishing (I13), decided before the job and whatever the job's outcome: a synchronous step of its own.
      const finish = parsed.data.finish ? finishAnswer(parsed.data.finish) : undefined
      // Counted here, before anything is awaited (I2): calls made at the same time are taken in their order.
      const key = tomariHandoffJobKey({ folder, ...(parsed.data.recordId ? { recordId: parsed.data.recordId } : {}), title: parsed.data.title, message: parsed.data.message })
      const intake = tomariTurnIntake(ledger, key)
      if (intake.kind === 'full') {
        const words = TOMARI_HANDOFF_ANSWER_WORDS.full
        return json({ handed: false, outcome: 'full', error: words, words, takenThisTurn: takenThisTurn(), ...(finish ? { finish } : {}) })
      }
      if (intake.kind === 'same') {
        const first = await answers.get(key)!
        // The first one's answer; said to be the same job only when the first was taken (a refusal is just repeated).
        return json({ ...first, ...(first.outcome === 'refused' ? {} : { sameAsBefore: TOMARI_HANDOFF_ANSWER_WORDS.same }), takenThisTurn: takenThisTurn(), ...(finish ? { finish } : {}) })
      }
      ledger = intake.ledger
      titles.set(key, parsed.data.title)
      const pending = handOne(parsed.data, folder).then(
        ({ answer, release }) => {
          if (release) { ledger = tomariTurnRelease(ledger, key); answers.delete(key); titles.delete(key) }
          return answer
        },
        () => {
          ledger = tomariTurnRelease(ledger, key); answers.delete(key); titles.delete(key)
          return refused('相談に渡せませんでした。').answer
        },
      )
      answers.set(key, pending)
      const answer = await pending
      return json({ ...answer, takenThisTurn: takenThisTurn(), ...(finish ? { finish } : {}) })
    },
  }
}

/** 「相談に渡す」 for とまり's turn (`turn.ts`): made when the turn's tools are, with what the turn knows. */
export function tomariHandoffTool(deps: TomariHandoffToolDeps, companyId: string, turn: NarrowedTurnContext): RecordToolProvider {
  return (access, signal) => Promise.resolve(createTomariHandoffTool(deps, companyId, turn, access, signal))
}
