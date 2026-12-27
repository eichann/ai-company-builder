/**
 * Reading members' mailboxes (the server clock): who is connected, the window each poll reads, the gaps never skipped
 * silently, and the notification mails of connected services left out.
 */
import { pollWindow, BACKFILL_DAYS } from '../../../shared/core/intake-settings'
import { BUILTIN_NOTIFICATION_SENDERS, notificationServiceOf, type ConnectedNotifier } from '../../../shared/core/notification-senders'
import { INBOX_CHANNELS, type InboxChannel, type InboxStatus } from '../../../shared/types/inbox'
import type { InboxSource } from '../../ports/inbox'
import type { MailAddressFilter } from '../../ports/mail'
import { type Member, ok, refuse, type Outcome, isObject, readMessage, type InboxContext } from './inbox-core'
import { logError, logId, logInfo } from '../../lib/error-log'
import type { InboxIntake } from './inbox-intake'
import type { InboxMailbox } from './inbox-mailbox'
import { createSentNumbers } from './sent-numbers'

/** How far before its window each poll also lists (mail that shows up late keeps its earlier time). */
export const INBOX_POLL_OVERLAP_MS = 10 * 60_000

export const INBOX_NOT_CONNECTED = { error: 'まだつないでいません。設定から「つなぐ」を押してください', code: 'INBOX_NOT_CONNECTED' }

export function createInboxPolling(ctx: InboxContext, intake: { receive: InboxIntake['receive'] }, mailbox: { syncLeft: InboxMailbox['syncLeft'] }) {
  const sentNumbers = createSentNumbers({ companyData: ctx.companyData, clock: ctx.clock, numberOf: ctx.deps.sentMailNumber })
  const { deps, clock, sources, handleOf, featureOn, takesFor, settingsOf, sourceFor } = ctx
  const { receive } = intake
  const { syncLeft } = mailbox

  /** What of a member's mailbox is read: all of it, only what these shared addresses got or sent, or nothing (`unknown`: not now). */
  function mailOf(companyId: string, userId: string): 'all' | 'none' | 'unknown' | { sharedOnly: MailAddressFilter } {
    const takes = takesFor(companyId, userId)
    if (takes === null) return 'unknown'
    if (takes) return 'all'
    const [first, ...rest] = settingsOf(companyId).sharedAddresses.map(s => s.address)
    return first !== undefined ? { sharedOnly: [first, ...rest] } : 'none'
  }

  /**
   * The connected services whose notification mails the member's mail intake leaves out (owner FB
   * #18, inbox.md "Notification mails of connected services"): a built-in connector's senders while
   * it serves the role whose own intake brings the thing in (Slack's only for a member whose grant
   * reads), and what installed, on connector plugins declare. A failing lookup leaves that one out
   * (the mail is then taken in as before: never lost).
   */
  async function notifiersFor(companyId: string, userId: string): Promise<ConnectedNotifier[]> {
    const out: ConnectedNotifier[] = []
    if (deps.roles) {
      for (const [connectorId, entries] of Object.entries(BUILTIN_NOTIFICATION_SENDERS)) {
        for (const e of entries) {
          const r = await deps.roles.resolve(companyId, e.role, e.operation).catch(() => null)
          if (!r?.ok || r.connectorId !== connectorId) continue
          if (e.perMember && !deps.connectorReadsFor?.(companyId, userId, connectorId)) continue
          out.push({ service: e.service, from: e.from, sender: e.sender })
        }
      }
    }
    if (deps.pluginNotifiers) out.push(...await deps.pluginNotifiers(companyId).catch(() => []))
    return out
  }

  function status(member: Member): InboxStatus {
    const inbox = handleOf(member.companyId).inbox
    return {
      connections: inbox.connections(member.userId).map(c => ({ channel: c.channel, connectedAt: c.connectedAt, checkedUntil: c.checkedUntil })),
      gaps: inbox.gaps(member.userId).map(g => ({ channel: g.channel, from: g.from, to: g.to })),
    }
  }

  /**
   * One poll of one member's mail (the server clock): the window from where
   * the last one got to, at most 7 days back — a longer break is kept as an
   * unchecked gap, shown to the member, never silently skipped.
   */
  async function poll(companyId: string, userId: string): Promise<{ read: number; outcome: 'done' | 'not-connected' | 'no-source' | 'turned-off' }> {
    const handle = handleOf(companyId)
    const conn = handle.inbox.connection(userId, 'email')
    if (!conn) return { read: 0, outcome: 'not-connected' }
    const reads = mailOf(companyId, userId)
    if (reads === 'none') return { read: 0, outcome: 'turned-off' }
    if (reads === 'unknown') return { read: 0, outcome: 'not-connected' }
    const source = await sourceFor(companyId)
    if (!source) return { read: 0, outcome: 'no-source' }
    const startedMs = clock.nowMs()
    // Before what came in: an answer to a mail whose number was not read at its send is known by it from here.
    await sentNumbers.readBriefly(companyId, userId)
    const window = pollWindow(conn.checkedUntil, startedMs)
    // A little before the window too (mail listed late keeps its earlier time; seen ones are
    // `duplicate`), never before the connection unless the window itself is (「過去7日を見直す」).
    const fromMs = Date.parse(window.from)
    const since = new Date(Math.max(fromMs - INBOX_POLL_OVERLAP_MS, Math.min(fromMs, Date.parse(conn.connectedAt)))).toISOString()
    let listed: Awaited<ReturnType<InboxSource['listSince']>>
    try {
      listed = await source.listSince(companyId, userId, since, reads === 'all' ? undefined : reads.sharedOnly)
    } catch {
      return { read: 0, outcome: 'not-connected' }
    }
    if (listed === 'not-connected' || mailOf(companyId, userId) === 'unknown') return { read: 0, outcome: 'not-connected' }
    const messages = Array.isArray(listed) ? listed : listed.messages
    if (window.gap) handle.inbox.addGap({ userId, channel: 'email', from: window.gap.from, to: window.gap.to, notedAt: clock.now() })
    // The source stopped at its limit: what came before its oldest is an unchecked gap, never skipped silently.
    if (!Array.isArray(listed) && Date.parse(listed.readFrom) > fromMs) {
      handle.inbox.addGap({ userId, channel: 'email', from: window.from, to: new Date(Date.parse(listed.readFrom)).toISOString(), notedAt: clock.now() })
    }
    // A connected service's notification mail (a Meet note, a calendar invitation, a Slack mention
    // digest, a plugin service's notice) is not taken in: that service's own intake brings it in.
    // Decided from From / Sender only; nothing is written, and only counts are logged.
    const notifiers = messages.length > 0 ? await notifiersFor(companyId, userId) : []
    const left = new Map<string, number>()
    for (const m of messages) {
      const parsed = notifiers.length > 0 ? readMessage(m) : null
      const service = parsed?.channel === 'email' ? notificationServiceOf({ from: parsed.from.address, sender: parsed.senderAddress }, notifiers) : null
      if (service) { left.set(service, (left.get(service) ?? 0) + 1); continue }
      receive(companyId, userId, m, reads !== 'all')
    }
    for (const [service, count] of left) logInfo('inbox', 'notification mails of a connected service left out', { service: logId(service), count })
    handle.inbox.setCheckedUntil(userId, 'email', new Date(startedMs).toISOString())
    // What left the mailbox inbox since the last look (owner decision 2026-11-05): closed or noted here.
    if (reads === 'all') await syncLeft(companyId, userId, source).catch(() => 0)
    return { read: messages.length, outcome: 'done' }
  }

  /**
   * The member can be read (the poll, when the source says they are ready): a first
   * connection starts now (no reading back: spec §7-1); a reconnection keeps where the
   * last poll got to, so the next poll reads back up to 7 days.
   */
  function connect(companyId: string, userId: string, channel: InboxChannel): void {
    const now = clock.now()
    const existing = handleOf(companyId).inbox.connection(userId, channel)
    handleOf(companyId).inbox.putConnection({ userId, channel, connectedAt: now, checkedUntil: existing?.checkedUntil ?? now })
  }

  return {
    /** A core connector that serves the `mail` role's `read` registers how to list a member's messages. */
    registerSource(connectorId: string, source: InboxSource): void {
      if (sources.has(connectorId)) throw new Error(`Inbox source registered twice: ${connectorId}`)
      sources.set(connectorId, source)
    },

    connect,

    poll,

    /**
     * The real numbers of the mails this member sent (sent-numbers.ts), read only where the poll would read their mailbox:
     * the inbox on, connected, their mail taken in. Never throws.
     */
    async readSentNumbers(companyId: string, userId: string): Promise<void> {
      try {
        if (!featureOn(companyId) || !handleOf(companyId).inbox.connection(userId, 'email')) return
        if (['none', 'unknown'].includes(mailOf(companyId, userId) as string) || !await sourceFor(companyId)) return
        await sentNumbers.read(companyId, userId)
      } catch (err) { logError('inbox', 'the number of a sent mail was not looked for', err) }
    },

    /**
     * Every connected member's mail of one company (the server clock's job). A member the
     * source can read now but not yet connected (they granted, 受信を読む on) is connected
     * first: their first window starts at this run. `between` lets the event loop serve
     * requests between members (the clock's yield).
     */
    async pollCompany(companyId: string, between: () => Promise<void> = async () => {}): Promise<number> {
      // The inbox turned off: no mailbox is read (the clock skips it; on again, it reads from where it stopped).
      if (!featureOn(companyId)) return 0
      const source = await sourceFor(companyId)
      if (source?.ready) {
        for (const { userId } of deps.memberAddresses(companyId)) {
          if (handleOf(companyId).inbox.connection(userId, 'email')) continue
          if (['none', 'unknown'].includes(mailOf(companyId, userId) as string)) continue
          if (await source.ready(companyId, userId).catch(() => false)) connect(companyId, userId, 'email')
        }
      }
      let read = 0
      for (const c of handleOf(companyId).inbox.connected('email')) {
        read += (await poll(companyId, c.userId)).read
        await between()
      }
      return read
    },

    /** The member's own connections and unchecked gaps (GET /inbox/status). */
    status,

    /** 「過去7日を見直す」: the member's next poll reads the last 7 days again (already seen messages are skipped). */
    backfill(member: Member, body: unknown): Outcome<InboxStatus> {
      const channel = isObject(body) ? body.channel : null
      if (!INBOX_CHANNELS.includes(channel as InboxChannel)) return refuse('bad-request', 'channel は email か chat です', { code: 'BAD_REQUEST' })
      const inbox = handleOf(member.companyId).inbox
      const conn = inbox.connection(member.userId, channel as InboxChannel)
      if (!conn) return refuse('not-found', INBOX_NOT_CONNECTED.error, { code: INBOX_NOT_CONNECTED.code })
      const back = new Date(clock.nowMs() - BACKFILL_DAYS * 24 * 60 * 60 * 1000).toISOString()
      if (back < conn.checkedUntil) inbox.setCheckedUntil(member.userId, channel as InboxChannel, back)
      return ok(status(member))
    },
  }
}

export type InboxPolling = ReturnType<typeof createInboxPolling>
