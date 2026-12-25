/**
 * Slack's events for one company (stage 3 A2, `.claude/rules/slack-connector.md`):
 * `POST /api/slack/events/:companyId` (routes/slack.ts) lands here. The URL is
 * fixed — each company registers it in its own Slack app — so it never moves.
 *
 * Order: the company id's shape → **the signature** with that company's own
 * signing secret (within 5 minutes; anything unsigned, signed for another
 * company, or for a company without an app is the same 401) → the body →
 * Slack's URL check (`url_verification`) → the workspace must be the
 * company's → the switches (operator stop, the app on, the vault) → the
 * event id once (Slack retries) → signals.
 *
 * A signal says only that something for a member arrived (a DM or a mention of
 * them) and where (channel, ts), with the sender's display name (`users.info`,
 * cached a day: slack-names.ts): **the text is read in memory to find mentions
 * and is never stored, logged or passed on**. An @channel / @here / @everyone
 * alone is not taken in (owner decision 2026-11-04). Only members with an active Slack grant that reads (`read`, not
 * turned off) get one; the Slack user is matched to the member by the account
 * their grant signed in with. Messages by bots and edits are left out.
 *
 * Not wired yet: A3 mounts the route, B2 consumes the signals (来た連絡).
 */
import type { CompanyDataSource } from '../ports/company-data'
import type { Clock } from '../ports/clock'
import type { SlackDataSource } from '../ports/slack'
import { slackFeaturesOf, type SlackClient } from './slack-client'
import type { SlackNames } from './slack-names'
import { logId, safeLog, type SafeLog } from '../lib/error-log'
import { VAULT_UNAVAILABLE } from '../ports/secret-cipher'

/** Slack ends a request after 3 s and the body is small; anything bigger is not Slack. */
export const SLACK_EVENT_MAX_BYTES = 1024 * 1024
const SEEN_KEEP_MS = 24 * 60 * 60 * 1000
const COMPANY_ID_RE = /^[A-Za-z0-9_-]{1,100}$/
const SLACK_USER_RE = /^[UW][A-Z0-9]{2,32}$/
/** Message subtypes that are a person's new message (others: edits, joins, bots…). */
const NEW_MESSAGE_SUBTYPES = new Set([undefined, 'thread_broadcast', 'file_share'])
/** How long a signal waits for the sender's name (Slack ends the request after 3 s). */
export const SLACK_SENDER_NAME_WAIT_MS = 1_500

/** `own`: the member's own message in a DM or a thread (their reply: the inbox ends what it answered, B4). */
export type SlackSignalKind = 'dm' | 'mention' | 'own'

/** Something for a member arrived in Slack. Never the text. */
export interface SlackSignal {
  companyId: string
  userId: string
  kind: SlackSignalKind
  channelId: string
  ts: string
  threadTs: string | null
  /** The sender's Slack user id (to match a person later), null when Slack gave none. */
  senderSlackUserId: string | null
  /** The sender's display name in Slack (name only, like a mail sender's), null when not known in time. */
  senderName: string | null
  /** From a channel shared with another organisation (Slack Connect) or a sender of another workspace: an outside message. */
  external: boolean
  /**
   * `own` only: whom the member's message mentions (Slack user ids; a user group as `!subteam:<id>`, @channel / @here /
   * @everyone as `!<name>`) — whether it is her reply to the one who wrote (`shared/core/reply-seen.ts`). Ids only.
   */
  mentions?: string[]
}

const RETRY_AFTER_VAULT_SECONDS = 60

export type SlackEventAnswer =
  | { status: 200; json?: { challenge: string } }
  | { status: 400 | 401 | 413 }
  /** The vault cannot be used now, so the signature was not checked: send it again later. */
  | { status: 503; retryAfterSeconds: number }

export interface SlackEventsDeps {
  companyData: CompanyDataSource
  slackData: SlackDataSource
  slack: SlackClient
  clock: Clock
  isMember(companyId: string, userId: string): boolean
  operatorStopped(): Promise<boolean>
  vaultEnabled(): boolean
  /**
   * The member's own 受信を読む is on (within the company's 使ってよいか; services/work-switches.ts):
   * off, ACB takes nothing of their Slack — as if they had not allowed reading.
   */
  readsIncoming(companyId: string, userId: string): boolean
  /** Where signals go (B2's 来た連絡). Must return quickly: Slack waits at most 3 s. */
  onSignal(signal: SlackSignal): void
  /**
   * Somebody sent this member a direct message: who, and nothing else of it (no text, no place, no time). Said also to a
   * member who keeps 受信を読む off, whose permission to read stands: whoever listens may use it for what that member
   * themselves asked to be stopped by an answer, and keeps nothing of it.
   */
  onWrote?(wrote: { companyId: string; userId: string; senderSlackUserId: string }): void
  /** The sender's name (slack-names.ts); absent: no names. */
  names?: Pick<SlackNames, 'nameOf'>
  /** Warnings (reason codes and ids only); default console. */
  log?: Pick<SafeLog, 'warn'>
}

/** User groups and @channel / @here / @everyone a message names (`<!subteam^S…>`, `<!here>`): ids and fixed words only. */
function groupMentionsOf(text: string): string[] {
  return [...text.matchAll(/<!(subteam\^[A-Z0-9]{2,32}|channel|here|everyone)(\|[^>]*)?>/g)].map(m => `!${m[1].replace('^', ':')}`)
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const str = (v: unknown): string | null => (typeof v === 'string' && v !== '' && v.length <= 200 ? v : null)

export function createSlackEvents(deps: SlackEventsDeps) {
  const log = deps.log ?? safeLog

  /** The member a Slack user is, in this company: only through an active grant that reads. */
  function readerOf(companyId: string, slackUserId: string): string | null {
    if (!SLACK_USER_RE.test(slackUserId)) return null
    const email = deps.slackData.forCompany(companyId).emailOfSlackUser(slackUserId)
    if (!email) return null
    const grant = deps.companyData.forCompany(companyId).connectors.grants('slack')
      .find(g => g.status === 'active' && g.accountEmail === email)
    if (!grant) return null
    if (!slackFeaturesOf(grant.scopes).includes('read') || grant.featuresOff.includes('read')) return null
    return deps.isMember(companyId, grant.userId) ? grant.userId : null
  }
  /** …whose messages ACB takes in. */
  function memberOf(companyId: string, slackUserId: string): string | null {
    const userId = readerOf(companyId, slackUserId)
    return userId !== null && deps.readsIncoming(companyId, userId) ? userId : null
  }
  /** Whom a message was delivered for (the members whose user grant subscribed). */
  const authorizedOf = (envelope: Record<string, unknown>, teamId: string): string[] =>
    (Array.isArray(envelope.authorizations) ? envelope.authorizations : [])
      .filter(isObj).filter(a => a.is_bot !== true && a.team_id === teamId).map(a => str(a.user_id)).filter((u): u is string => !!u)

  /** Who sent whom a direct message, told to `onWrote` alone. */
  function tellWrote(companyId: string, teamId: string, envelope: Record<string, unknown>): void {
    const event = isObj(envelope.event) ? envelope.event : null
    if (!deps.onWrote || event?.type !== 'message' || event.channel_type !== 'im' || event.bot_id !== undefined || !NEW_MESSAGE_SUBTYPES.has(event.subtype as string | undefined)) return
    const sender = str(event.user)
    if (!sender) return
    for (const u of new Set(authorizedOf(envelope, teamId))) {
      const userId = u === sender ? null : readerOf(companyId, u)
      if (userId) deps.onWrote({ companyId, userId, senderSlackUserId: sender })
    }
  }

  function signalsOf(companyId: string, teamId: string, envelope: Record<string, unknown>): Array<Omit<SlackSignal, 'senderName'>> {
    const event = isObj(envelope.event) ? envelope.event : null
    if (!event || event.type !== 'message') return []
    if (!NEW_MESSAGE_SUBTYPES.has(event.subtype as string | undefined) || event.bot_id !== undefined) return []
    const channelId = str(event.channel)
    const ts = str(event.ts)
    if (!channelId || !ts) return []
    const sender = str(event.user)
    const text = typeof event.text === 'string' ? event.text : ''
    const external = event.is_ext_shared_channel === true || (typeof event.user_team === 'string' && event.user_team !== teamId)
    const base = { companyId, channelId, ts, threadTs: str(event.thread_ts), senderSlackUserId: sender, external }

    // Who the event was delivered for (the members whose user grant subscribed): DMs.
    const authorized = authorizedOf(envelope, teamId)
    const mentioned = [...text.matchAll(/<@([UW][A-Z0-9]{2,32})(\|[^>]*)?>/g)].map(m => m[1])
    const isDm = event.channel_type === 'im'

    const kinds = new Map<string, SlackSignalKind>()
    const offer = (slackUser: string, kind: SlackSignalKind) => {
      if (slackUser === sender || kinds.has(slackUser)) return
      kinds.set(slackUser, kind)
    }
    if (isDm) for (const u of authorized) offer(u, 'dm')
    for (const u of mentioned) offer(u, 'mention')
    // An @channel / @here / @everyone alone is not taken in (owner decision 2026-11-04): Slack lists one
    // authorized member per event, so it reached one member at random.

    const out: Array<Omit<SlackSignal, 'senderName'>> = []
    const members = new Set<string>()
    // The member's own reply (a DM, or a thread): the inbox matches it to what it answers; never intake.
    const threaded = base.threadTs !== null && base.threadTs !== ts
    const self = sender && (isDm || threaded) ? memberOf(companyId, sender) : null
    if (self) {
      members.add(self)
      out.push({ ...base, userId: self, kind: 'own', mentions: [...new Set([...mentioned.filter(u => u !== sender), ...groupMentionsOf(text)])] })
    }
    for (const [slackUser, kind] of kinds) {
      const userId = memberOf(companyId, slackUser)
      if (!userId || members.has(userId)) continue
      members.add(userId)
      out.push({ ...base, userId, kind })
    }
    return out
  }

  /** The sender's name, waited for at most `SLACK_SENDER_NAME_WAIT_MS` (then the signal goes without it). */
  async function senderNameOf(companyId: string, slackUserId: string, asMember: string): Promise<string | null> {
    if (!deps.names) return null
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      return await Promise.race([
        deps.names.nameOf(companyId, slackUserId, asMember),
        new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), SLACK_SENDER_NAME_WAIT_MS) }),
      ])
    } catch {
      return null
    } finally {
      clearTimeout(timer)
    }
  }

  return {
    async receive(companyId: string, headers: { timestamp?: string; signature?: string }, rawBody: string): Promise<SlackEventAnswer> {
      if (!COMPANY_ID_RE.test(companyId)) return { status: 401 }
      if (rawBody.length > SLACK_EVENT_MAX_BYTES) return { status: 413 }
      const signature = await deps.slack.checkSignature(companyId, headers.timestamp, headers.signature, rawBody)
      // Not checked is not refused: Slack is told to send it again, and it is no failure of the sender's (address-limit.ts).
      if (signature === VAULT_UNAVAILABLE) return { status: 503, retryAfterSeconds: RETRY_AFTER_VAULT_SECONDS }
      if (signature !== 'signed') return { status: 401 }

      let envelope: unknown
      try { envelope = JSON.parse(rawBody) } catch { return { status: 400 } }
      if (!isObj(envelope)) return { status: 400 }
      if (envelope.type === 'url_verification') {
        const challenge = str(envelope.challenge)
        return challenge ? { status: 200, json: { challenge } } : { status: 400 }
      }
      if (envelope.type !== 'event_callback') return { status: 200 }

      const store = deps.slackData.forCompany(companyId)
      const app = store.app()
      // Signed with this company's secret but about another workspace: not this company's.
      if (!app || envelope.team_id !== app.teamId) {
        log.warn('slack', 'event for another workspace ignored', { company: logId(companyId) })
        return { status: 200 }
      }
      // A stop answers 200 too: Slack would otherwise keep re-sending what is dropped on purpose.
      if (!app.enabled || await deps.operatorStopped() || !deps.vaultEnabled()) return { status: 200 }
      const eventId = str(envelope.event_id)
      if (!eventId) return { status: 200 }
      const now = deps.clock.now()
      if (!store.firstSeen(eventId, now)) return { status: 200 }
      store.pruneSeen(new Date(deps.clock.nowMs() - SEEN_KEEP_MS).toISOString())

      try {
        tellWrote(companyId, app.teamId, envelope)
      } catch {
        log.warn('slack', 'who wrote could not be handed on', { company: logId(companyId) })
      }
      const found = signalsOf(companyId, app.teamId, envelope)
      const incoming = found.find(s => s.kind !== 'own')
      const senderName = incoming && incoming.senderSlackUserId ? await senderNameOf(companyId, incoming.senderSlackUserId, incoming.userId) : null
      for (const signal of found) {
        try {
          deps.onSignal({ ...signal, senderName: signal.kind === 'own' ? null : senderName })
        } catch {
          log.warn('slack', 'a signal could not be handed on', { company: logId(companyId) })
        }
      }
      return { status: 200 }
    },
  }
}

export type SlackEvents = ReturnType<typeof createSlackEvents>
