/**
 * What ACB itself sent as a member (writing-style.md "ACB's own sends"): a reply or a mail the member confirmed with
 * 「この内容で送る」 went out from their own account, so it sits among their sent messages — but its words are the AI's
 * draft, and taking it as a sample would make AI text "the member's style" (a loop). The writing readers
 * (google-writing.ts, slack-writing.ts) leave these out with `sentByAcb`, from pointers only:
 *
 *   - every send row of the member (`outbound_sends.by_user`) that went out, is going out or may have gone out
 *     (`sent`, `sending`, `unknown`) — also a `sent` settled by the person (「送られていた」), which has no provider id;
 *   - its provider id (Gmail's message id, Slack's ts) and its place (a reply's Gmail thread from its fixed content
 *     while the body is kept; a Slack reply's channel from the record's `slack_thread`);
 *   - a send whose id is not known excludes the member's messages in its place (any place when that is not known
 *     either) from 1 minute before it started to a day after (owner decision D4, 2026-12-03: over-excluding on
 *     purpose — fewer samples, never a loop).
 *
 * Nothing of a message is read here: ids, places and times.
 */
import type { CompanyDataSource } from '../../ports/company-data'
import type { AcbSend, AcbSendsOf } from '../../ports/sent-samples'

export const ACB_SEND_WINDOW_BEFORE_MS = 60 * 1000
export const ACB_SEND_WINDOW_AFTER_MS = 24 * 60 * 60 * 1000
/**
 * At most this many send rows are read per look (a member sends a few a day). More than that: one send of unknown
 * id, place and time is answered instead, which excludes every message — no sample at all rather than a missed one.
 */
const SENDS_MAX = 5000
/** Matches every message (`sentByAcb`: an id-less send whose place and time are not known). */
export const ACB_SENDS_UNKNOWN: AcbSend = { id: null, place: null, startedAt: 'unknown' }

const PLACE_RE = /^[A-Za-z0-9_-]{1,100}$/

/**
 * Whether a message of the member is (or may be) one ACB sent: its id is a recorded send's (in the same place when
 * both are known), or it is in the place of a send whose id is not known — any place when that is not known — within
 * the window. A message whose time is not known is excluded by such a send (never taken as outside the window).
 */
export function sentByAcb(sends: readonly AcbSend[], m: { id: string; place: string | null; atMs: number | null }): boolean {
  for (const s of sends) {
    if (s.id !== null) {
      if (s.id === m.id && (s.place === null || m.place === null || s.place === m.place)) return true
      continue
    }
    if (s.place !== null && m.place !== null && s.place !== m.place) continue
    const start = Date.parse(s.startedAt)
    if (m.atMs === null || !Number.isFinite(start)) return true
    if (m.atMs >= start - ACB_SEND_WINDOW_BEFORE_MS && m.atMs <= start + ACB_SEND_WINDOW_AFTER_MS) return true
  }
  return false
}

/**
 * The sends of one role: `mail` = the records with channel `email` (every record before channels were kept), `chat` =
 * the Slack replies (`channel: slack` is the stored value of outbound_message, not a connector named by the core).
 */
export function createAcbSends(deps: { companyData: CompanyDataSource }): (role: 'mail' | 'chat') => AcbSendsOf {
  return role => (companyId, userId, sinceMs) => {
    const handle = deps.companyData.forCompany(companyId)
    const rows = handle.outbound.sendsBy(userId, new Date(Math.max(0, sinceMs)).toISOString(), SENDS_MAX + 1)
    if (rows.length === 0) return []
    if (rows.length > SENDS_MAX) return [ACB_SENDS_UNKNOWN]
    const ids = [...new Set(rows.map(r => r.messageId))]
    const fields = new Map<string, Record<string, unknown>>()
    for (const s of handle.records.states(ids)) {
      try { fields.set(s.recordId, JSON.parse(s.fields) as Record<string, unknown>) } catch { fields.set(s.recordId, {}) }
    }
    // A reply's Gmail thread, from the fixed content (kept until retention clears the body).
    const threads = new Map<string, string>()
    if (role === 'mail') {
      for (const p of handle.fixedPayloads.latestOf('outbound_message', ids)) {
        if (p.canonical === null) continue
        try {
          const thread = (JSON.parse(p.canonical) as { reply?: { threadId?: unknown } }).reply?.threadId
          if (typeof thread === 'string' && PLACE_RE.test(thread)) threads.set(p.ownerId, thread)
        } catch { /* no thread: any place */ }
      }
    }
    const out: AcbSend[] = []
    for (const r of rows) {
      const f = fields.get(r.messageId) ?? {}
      // A send whose record is gone is counted for both roles: which one it was is not known.
      const isChat = f.channel === 'slack'
      if (fields.has(r.messageId) && isChat !== (role === 'chat')) continue
      let place: string | null = null
      if (role === 'chat' && typeof f.slack_thread === 'string') {
        const channel = f.slack_thread.slice(0, f.slack_thread.indexOf(':'))
        place = PLACE_RE.test(channel) ? channel : null
      } else if (role === 'mail') {
        place = threads.get(r.messageId) ?? null
      }
      const id = r.providerMessageId ? r.providerMessageId : null
      out.push({ id, place, startedAt: r.startedAt })
    }
    return out
  }
}
