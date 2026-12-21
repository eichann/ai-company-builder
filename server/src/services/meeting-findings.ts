/**
 * 「会議で分かったこと」 (shared/core/meeting-findings.ts): kept when a meeting's reading finishes, shown to the meeting's
 * people.
 *
 * - **Kept**: the server opens the minutes again with the reader's own Google permission and keeps a finding only when its
 *   quote is there word for word. The findings and the end of the reading are one write: never one without the other.
 * - When Google does not open them, or the event is private now, the reading still finishes and nothing is kept — and the
 *   answer says so, for the AI tells the member what it was told.
 * - **Shown**: those who attended see the statement, the quote and the speaker; someone added to the meeting later sees no
 *   speaker. Everyone else gets what the meeting itself answers them.
 * - No statement, quote or name is logged or put in a refusal.
 */
import { checkFindings, FINDINGS_MAX, type FindingProblem, type MeetingFindingInput } from '../../shared/core/meeting-findings'
import type { MeetingFindings, MinutesFinishResult } from '../../shared/types/minutes'
import type { Clock, IdGenerator } from '../ports/clock'
import type { CompanyDataSource } from '../ports/company-data'
import type { Member } from './access'
import { MEETING_CHANGED, type MinutesService } from './minutes'
import { ok, refuse, type Outcome, type Refusal } from './outcome'
import type { RecordEngine } from './record-engine'
import type { ActorInput } from './record-engine/types'
import { RECORD_NOT_FOUND } from './records'

export interface MeetingFindingsDeps {
  companyData: CompanyDataSource
  clock: Clock
  ids: IdGenerator
  minutes: Pick<MinutesService, 'meetingFor' | 'documentsFor'>
  act: RecordEngine['act']
}

const FINISH_ACTION = 'finish_reading'
const READING = 'reading'
type NotKept = NonNullable<MinutesFinishResult['findings']['notKept']>

const NOT_KEPT_WHY: Readonly<Record<NotKept, string>> = {
  'none-given': '分かったことは渡されていないので、1件も残していません。',
  'all-had-problems': '分かったことは、どれも残せる形ではなかったため、1件も残していません。',
  'google-not-opened': 'Google で議事録を開けず、引用を確かめられなかったため、分かったことは1件も残していません。',
  'private-event': 'この予定は非公開になっているため、分かったことは1件も残していません。',
}
const notKeptNotice = (why: NotKept) => `議事録は読み終えました。${NOT_KEPT_WHY[why]}メンバーには、分かったことを残したと伝えないでください。`

/** One line, spaces aside: a quote is compared the same way. */
const oneLine = (s: string) => s.normalize('NFC').replace(/[\s\u3000]+/g, ' ').trim()

/** The findings as sent, or null when they are not of the shape (a length is a finding's own problem, told by its place). */
function findingsOf(raw: unknown): MeetingFindingInput[] | null {
  if (!Array.isArray(raw) || raw.length > FINDINGS_MAX) return null
  const out: MeetingFindingInput[] = []
  for (const item of raw as unknown[]) {
    if (typeof item !== 'object' || item === null) return null
    const { text, quote, saidBy } = item as Record<string, unknown>
    if (typeof text !== 'string' || typeof quote !== 'string' || (saidBy !== undefined && saidBy !== null && typeof saidBy !== 'string')) return null
    out.push({ text: oneLine(text), quote: oneLine(quote), saidBy: typeof saidBy === 'string' ? oneLine(saidBy) || null : null })
  }
  return out
}

export function createMeetingFindings(deps: MeetingFindingsDeps) {
  const { minutes } = deps
  const notFound = () => refuse('not-found', RECORD_NOT_FOUND.error, { code: RECORD_NOT_FOUND.code })
  const notReading = () => refuse('conflict', 'この会議は、いまあなたの AI が読んでいるところではありません。', { code: 'MEETING_NOT_READING' })

  const changed = () => refuse('conflict', MEETING_CHANGED.error, { code: MEETING_CHANGED.code })

  /** A meeting's findings of readings that stand: a reading taken back (「元に戻す」) takes what it found with it. */
  function standing(companyId: string, recordId: string) {
    const handle = deps.companyData.forCompany(companyId)
    const undone = new Set(handle.records.ledger(recordId).map(e => e.reversesVersion))
    return handle.meetingFindings.list(recordId).filter(f => !undone.has(f.readVersion))
  }

  /** The meeting this member's AI is reading now. */
  function reading(member: Member, recordId: string) {
    const meeting = minutes.meetingFor(member, recordId)
    if (!meeting.ok) return meeting
    return meeting.value.state === READING && meeting.value.assignee === member.userId ? meeting : notReading()
  }

  return {
    /**
     * POST /records-ai/minutes/:recordId/finish. `now` reads the caller's credential again (null = gone), without
     * awaiting: it is asked after Google answered and once more inside the write.
     */
    async finish(member: Member, actor: ActorInput, recordId: string, body: unknown, now: () => Member | null): Promise<Outcome<MinutesFinishResult>> {
      const b = (typeof body === 'object' && body !== null ? body : {}) as Record<string, unknown>
      const items = findingsOf(b.findings)
      // Checked here, not left to the engine: its refusal names what it did not know, which may be the minutes' words.
      const args = b.args as Record<string, unknown> | null | undefined
      if (typeof args !== 'object' || args === null || typeof args.summary_text !== 'string' || Object.keys(args).length !== 1 || !Number.isInteger(b.expectedVersion)) {
        return refuse('bad-request', 'expectedVersion: the meeting\'s version; args: { summary_text } and nothing else', { code: 'BAD_REQUEST' })
      }
      if (!items || (b.leaveOutProblems !== undefined && typeof b.leaveOutProblems !== 'boolean')) {
        return refuse('bad-request', `findings: a list of at most ${FINDINGS_MAX} { text, quote, saidBy? }; leaveOutProblems: true or false`, { code: 'BAD_REQUEST' })
      }
      const before = reading(member, recordId)
      if (!before.ok) return before

      let keep: MeetingFindingInput[] = []
      let docVersion = ''
      let leftOut: Array<{ index: number; problem: FindingProblem }> = []
      let notKept: NotKept | null = null
      let current = member
      if (items.length === 0) notKept = 'none-given'
      else {
        const opened = before.value.isPrivate ? null : await minutes.documentsFor(member, recordId)
        // Everything asked before Google answered is asked again, as it is now.
        const again = now()
        if (!again || again.companyId !== member.companyId || again.userId !== member.userId) return notFound()
        current = again
        const after = reading(current, recordId)
        if (!after.ok) return after
        if (opened === null || after.value.isPrivate || (opened.ok && opened.value.isPrivate)) notKept = 'private-event'
        else if (!opened.ok && opened.body.code === MEETING_CHANGED.code) return changed()
        else if (!opened.ok) notKept = 'google-not-opened'
        else {
          const earlier = deps.companyData.forCompany(member.companyId).meetingFindings.list(recordId)
          const checked = checkFindings(items, opened.value.documents, { count: earlier.length, quoteLength: earlier.reduce((n, f) => n + (f.quote?.length ?? 0), 0) })
          leftOut = checked.problems
          if (leftOut.length > 0 && b.leaveOutProblems !== true) {
            return refuse('bad-request', '残せない「分かったこと」があります。まだ何も書いていません。引用は議事録の言葉をそのまま写して、もう一度送ってください。直せないものは leaveOutProblems: true で外せます。', { code: 'FINDINGS_PROBLEMS', problems: leftOut })
          }
          keep = checked.keep
          docVersion = opened.value.docVersion
          if (keep.length === 0) notKept = 'all-had-problems'
        }
      }

      const sourceRef = before.value.sourceRef
      const held = {
        check(): Refusal | null {
          const caller = now()
          if (!caller) return notFound()
          const meeting = reading(caller, recordId)
          if (!meeting.ok) return meeting
          // The documents looked in are still this meeting's, and nobody made the event private meanwhile.
          if (keep.length > 0 && (meeting.value.sourceRef !== sourceRef || meeting.value.isPrivate)) {
            return changed()
          }
          return null
        },
        keep(id: string): void {
          if (keep.length === 0) return
          const handle = deps.companyData.forCompany(member.companyId)
          handle.meetingFindings.add(
            id,
            { version: handle.records.states([id])[0].version, docVersion, readBy: member.userId, at: deps.clock.now() },
            keep.map(f => ({ id: `fnd-${deps.ids.newId()}`, text: f.text, quote: f.quote, speaker: f.saidBy })),
          )
        },
      }
      const done = await deps.act(current, actor, recordId, FINISH_ACTION, { expectedVersion: b.expectedVersion, args: { summary_text: args.summary_text } }, held)
      if (!done.ok) return done
      const { record } = done.value
      return ok({
        recordId: record.id, version: record.version, state: record.state,
        findings: {
          kept: keep.length, notKept, leftOut,
          notice: notKept ? notKeptNotice(notKept) : `分かったことを ${keep.length} 件残しました。${leftOut.length > 0 ? `${leftOut.length} 件は残していません。` : ''}だれが言ったかは AI の読み取りで、確かめたものではありません。`,
        },
      })
    },

    /** GET /me/minutes/item/:recordId/findings — one of the meeting's people. */
    view(member: Member, recordId: string): Outcome<MeetingFindings> {
      const meeting = minutes.meetingFor(member, recordId)
      if (!meeting.ok) return meeting
      const { id, attended } = meeting.value
      const items = standing(member.companyId, id).filter(f => f.hiddenAt === null)
      return ok({
        recordId: id,
        speakersShown: attended,
        items: items.map(f => ({
          id: f.id, text: f.text, quote: f.quote,
          saidBy: attended && f.speaker !== null ? { name: f.speaker, readBy: 'ai' as const, checked: false as const } : null,
        })),
      })
    },
  }
}

export type MeetingFindingsService = ReturnType<typeof createMeetingFindings>
