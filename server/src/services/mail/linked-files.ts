/**
 * A PDF kept outside (the member's file service) and linked to a mail's case, taken for that mail when their AI asks in a
 * consultation. The server takes the copy with the member's own permission and it goes the one way a file is attached
 * (outbound-mail.ts `attach`: PDF only, the limits, the retention, the fixed sha256), so what was read, what the card opens
 * and what is sent are the same bytes; they pass through neither the app nor the AI.
 *
 * The file must be linked to the mail's own まとまり, as the member reads it now — asked before the copy, and again after the last await, right before `put`.
 *
 * To take the feature out: this file, `attachLinked` and its route, `pdfForMail` and the tool's `driveFileId`.
 */
import type { OutboundMailView } from '../../../shared/types/outbound-mail'
import type { RecordDetail } from '../../../shared/types/records'
import type { Member } from '../access'
import { ok, refuse, type Outcome } from '../outcome'
import { documentFileName } from './record-documents'

export interface LinkedFilesDeps {
  /** A record as the member reads it now, with its links. */
  record: (member: Member, recordId: string) => Outcome<RecordDetail>
  memberOf: (companyId: string, userId: string) => Member | null
  /** The bytes of a PDF the member may open there; `still` is asked before and after the service answers. */
  pdf: (member: Member, fileId: string, still: () => boolean, signal?: AbortSignal) => Promise<Outcome<{ name: string; sha256: string; bytesBase64: string; origin?: 'private' | 'unknown' }>>
}

export interface LinkedCopy { name: string; contentBase64: string; origin?: 'private' | 'unknown' }

const NOT_LINKED = () => refuse('forbidden', 'このメールの案件につないだファイルだけを付けられます。付けていません。', { code: 'FILE_NOT_LINKED_HERE' })

/**
 * The まとまり the mail is about: its meeting's when it names one (one that names another besides is about none — its
 * recipients would be of one case and the file of another), else its own.
 */
function caseOf(deps: LinkedFilesDeps, member: Member, draft: OutboundMailView): string | null {
  if (draft.meetingId === null) return draft.bundleId
  const meeting = deps.record(member, draft.meetingId)
  if (!meeting.ok) return null
  const own = meeting.value.links.flatMap(l => (l.direction === 'out' && l.name === 'bundle' && l.record ? [l.record.id] : []))
  return draft.bundleId === null ? own[0] ?? null : own.includes(draft.bundleId) ? draft.bundleId : null
}

function linkedHere(deps: LinkedFilesDeps, member: Member, draft: OutboundMailView, fileId: string): boolean {
  const id = caseOf(deps, member, draft)
  const about = id === null ? null : deps.record(member, id)
  return about?.ok === true && about.value.links.some(l => l.direction === 'out' && l.drive?.fileId === fileId)
}

/**
 * The linked file's copy, put on the draft `draftFor` gives by `put`: with the member as they are after it was read, and
 * only while they may still have it. `put` runs with nothing awaited in between.
 */
export async function attachLinkedFile<T>(
  deps: LinkedFilesDeps | undefined, asked: Member, actor: { runId?: string | null; held?: () => boolean },
  draftFor: (member: Member) => Outcome<{ draft: OutboundMailView }>, body: { linked: unknown; expectedVersion?: unknown },
  put: (member: Member, file: LinkedCopy) => Outcome<T>, signal?: AbortSignal,
): Promise<Outcome<T & { attached: string }>> {
  if (!deps) return refuse('unavailable', 'いまはファイルを付けられません。', { code: 'ATTACHMENTS_UNAVAILABLE' })
  // Nobody is there in a step or a scheduled run: no file is read for it.
  if (actor.runId) return refuse('forbidden', '本人がいない間は、つないだファイルを読みに行けません。付けていません。付けるときは、本人との相談の中で頼んでもらってください。', { code: 'FILE_NEEDS_PERSON' })
  const fileId = body.linked
  if (typeof fileId !== 'string') return refuse('bad-request', 'linked: a file linked to the mail\'s record')
  const found = draftFor(asked)
  if (!found.ok) return found
  const { draft } = found.value
  if (draft.state !== 'draft') return refuse('conflict', 'この下書きはもう直せません。', { code: 'NOT_DRAFT', state: draft.state })
  if (draft.version !== body.expectedVersion) return refuse('conflict', 'ほかの変更が先にありました。もう一度読み込んでください。', { code: 'VERSION_CONFLICT', version: draft.version })
  if (!linkedHere(deps, asked, draft, fileId)) return NOT_LINKED()
  // The AI's token and its member, as they are at that moment.
  const now = () => (actor.held?.() === false ? null : deps.memberOf(asked.companyId, asked.userId))
  const still = () => {
    const member = now()
    const again = member && draftFor(member)
    return !!member && !!again?.ok && linkedHere(deps, member, again.value.draft, fileId)
  }
  const copy = await deps.pdf(asked, fileId, still, signal)
  if (!copy.ok) return copy
  const member = now()
  if (!member || !still()) return NOT_LINKED()
  const { name, sha256, bytesBase64, origin } = copy.value
  const done = put(member, { name: documentFileName(name.replace(/\.pdf$/i, '')), contentBase64: bytesBase64, ...(origin ? { origin } : {}) })
  return done.ok ? ok({ ...done.value, attached: sha256 }) : done
}
