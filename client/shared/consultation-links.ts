/**
 * What a consultation is linked to (つながり, UX stage 5 M1; `chat-ui-and-history.md` "History store").
 * One consultation may be linked to many things; one of them may be its main topic (主な話題).
 * `topicRecordId` stays the main topic's copy for app versions that do not know `links`, and it is
 * the authority when the two disagree: an older app changes or takes off the topic through it alone.
 *
 * Pure: the history store (the one place that writes `links`) and the session summaries use it.
 * Only `kind: 'record'` is known today; a link of another kind (a newer app's) is kept as stored
 * and never shown or counted as the main topic.
 */
import type { ChatSession, ConsultationLink, ConsultationLinkRef, StoredConsultationLink } from './chat-history'
import { TOPIC_RECORD_RE } from './task-consult'

/** Most links one consultation keeps (the main topic included); one more is refused. */
export const MAX_CONSULTATION_LINKS = 20

export const CONSULTATION_LINKS_FULL = `つなげられるのは ${MAX_CONSULTATION_LINKS} 件までです。`
export const CONSULTATION_LINK_INVALID = '不正な記録です。'

function isObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

/** A stored entry of a known kind with a valid id (an entry of an unknown kind is never one). */
export function isRecordLink(link: StoredConsultationLink): link is ConsultationLink {
  return link.kind === 'record' && typeof link.id === 'string' && TOPIC_RECORD_RE.test(link.id)
}

/** A link the renderer or main asks to add or remove: only a known kind with a valid id. */
function checkedRef(ref: unknown): ConsultationLinkRef {
  if (!isObject(ref) || ref.kind !== 'record' || typeof ref.id !== 'string' || !TOPIC_RECORD_RE.test(ref.id)) {
    throw new Error(CONSULTATION_LINK_INVALID)
  }
  return { kind: 'record', id: ref.id }
}

/**
 * The links made consistent with the topic (`topicRecordId`), whatever wrote them:
 * - the topic is the one link marked `main` — added when missing (an older app set it, or the
 *   first save brought it), promoted when it was already linked;
 * - a `main` link that is not the topic is dropped (an older app changed the topic, or took it
 *   off: then there is no topic and no main link);
 * - a second copy of a record id is dropped; entries of an unknown kind, record links with an id
 *   this version does not read, and anything else a newer app wrote are kept as stored (never shown,
 *   never the main topic); a record link keeps the fields a newer app added.
 * Nothing else is dropped and nothing is cut to the limit, so a read never loses a link.
 * Answers undefined when nothing is linked.
 */
export function reconcileLinks(stored: unknown, topicRecordId: string | undefined, at: string): StoredConsultationLink[] | undefined {
  const topic = typeof topicRecordId === 'string' && TOPIC_RECORD_RE.test(topicRecordId) ? topicRecordId : undefined
  const out: StoredConsultationLink[] = []
  const seen = new Set<string>()
  for (const entry of Array.isArray(stored) ? stored : []) {
    if (!isObject(entry) || typeof entry.kind !== 'string') continue
    if (entry.kind !== 'record') { out.push(entry as StoredConsultationLink); continue }
    const id = entry.id
    // An id this version does not read (a newer app's shape) is kept as stored, like an unknown kind.
    if (typeof id !== 'string' || !TOPIC_RECORD_RE.test(id)) { out.push(entry as StoredConsultationLink); continue }
    if (seen.has(id)) continue
    // The topic was changed or taken off by an app that wrote only `topicRecordId`.
    if (entry.main === true && id !== topic) continue
    seen.add(id)
    const kept: Record<string, unknown> = { ...entry, kind: 'record', id, at: typeof entry.at === 'string' ? entry.at : at }
    if (id === topic) kept.main = true
    else delete kept.main
    out.push(kept as StoredConsultationLink)
  }
  if (topic && !seen.has(topic)) out.unshift({ kind: 'record', id: topic, at, main: true })
  return out.length > 0 ? out : undefined
}

/** A session's links as they hold now (an older app may have written the file). */
export function linksOf(session: Pick<ChatSession, 'links' | 'topicRecordId' | 'updatedAt'>): StoredConsultationLink[] | undefined {
  return reconcileLinks(session.links, session.topicRecordId, session.updatedAt)
}

/**
 * `links` with one more record linked (not the main topic); full → refused. Linked already (not as the main topic) → the
 * same link, made again at `at`: whoever linked it last owns its 取り消す (`removeLink.at`), so an undo of an earlier add
 * never takes off a link someone linked again since. The main topic stays as it is.
 */
export function withLinkAdded(links: readonly StoredConsultationLink[] | undefined, ref: unknown, at: string): StoredConsultationLink[] {
  const { kind, id } = checkedRef(ref)
  const current = [...(links ?? [])]
  const index = current.findIndex(link => isRecordLink(link) && link.id === id)
  if (index >= 0) {
    const found = current[index] as ConsultationLink
    if (!found.main) current[index] = { ...found, at }
    return current
  }
  if (current.length >= MAX_CONSULTATION_LINKS) throw new Error(CONSULTATION_LINKS_FULL)
  return [...current, { kind, id, at }]
}

/** When the link to `ref`'s record was made (last), or undefined when it is not linked. */
export function linkMadeAt(links: readonly StoredConsultationLink[] | undefined, ref: unknown): string | undefined {
  const { id } = checkedRef(ref)
  const found = (links ?? []).find((link): link is ConsultationLink => isRecordLink(link) && link.id === id)
  return found?.at
}

/**
 * `links` without one record. `removedMain` says it was the main topic: the caller takes the topic
 * off (`topicDetached`); no other link becomes the topic by itself.
 */
export function withLinkRemoved(links: readonly StoredConsultationLink[] | undefined, ref: unknown): { links: StoredConsultationLink[] | undefined; removedMain: boolean } {
  const { id } = checkedRef(ref)
  let removedMain = false
  const out = (links ?? []).filter(link => {
    if (!isRecordLink(link) || link.id !== id) return true
    if (link.main) removedMain = true
    return false
  })
  return { links: out.length > 0 ? out : undefined, removedMain }
}

/** What a card's 「外す」 (`patch { topicRecordId: null, ifTopicRecordId }`) left, in members' words; null = taken off. */
export const DETACH_TOPIC_CHANGED = 'この相談の主な話題は、もうこのやることではありません。外していません。'
export const DETACH_SESSION_GONE = '相談が見つかりませんでした。消されたかもしれません。'
export const DETACH_FAILED = '外せませんでした。もう一度お試しください。'

/**
 * The answer to a compare-and-clear of the topic: the stored conversation after the patch (null: not found). Still about
 * another record → the topic was changed meanwhile and nothing was written; no topic → taken off (by this press or before).
 */
export function detachOutcome(after: Pick<ChatSession, 'topicRecordId'> | null): string | null {
  if (!after) return DETACH_SESSION_GONE
  return after.topicRecordId ? DETACH_TOPIC_CHANGED : null
}

/** What a session list shows: known links only, without their times. */
export function summaryLinks(links: readonly StoredConsultationLink[] | undefined): ConsultationLinkRef[] | undefined {
  const out: ConsultationLinkRef[] = []
  for (const link of links ?? []) {
    if (isRecordLink(link)) out.push({ kind: 'record', id: link.id, ...(link.main ? { main: true as const } : {}) })
  }
  return out.length > 0 ? out : undefined
}
