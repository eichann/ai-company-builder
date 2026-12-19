/**
 * Slack's 本人が送った文を読む (`sent_samples` of the role チャットの連絡を受け取る・返す; ports/sent-samples.ts): the
 * member's newest own Slack messages, each with whether it went to people of the company's workspace (身内) or not (よそ:
 * a Slack Connect channel or DM), and whether a chat thread's other side is of the workspace.
 *
 * **No new permission**: only the member's own 自分あての DM とメンションを読む (`read`: the four `*:history` scopes, granted
 * and not turned off) while their 受信を読む is on — the same switches that let ACB take their DMs and mentions in. That
 * permission cannot list the member's conversations (no `*:read` scope) or search (no `search:read`), so the places read
 * are the ones ACB already knows are the member's own: the DMs and threads of the messages the inbox took in for them
 * (`recentRefs`, newest first; pointers only). Each place is read once, at most `READS_MAX` calls per making:
 *   - a DM (`D…`): `conversations.history`, a year back, the newest `HISTORY_LIMIT`;
 *   - any other place: that message's thread (`conversations.replies`).
 * Of what is read only the member's own messages are kept (not a bot's, not an edit or join notice, never a reply ACB
 * posted for them: acb-sends.ts — the recorded (channel, ts), and around a send whose ts is not known); the others' are
 * looked at in memory only for their workspace (`user_team` / `team`). A place where no one else's workspace shows is
 * left out (neither 身内 nor よそ can be told).
 *
 * **The history read** (`history`, 2026-12-03; writing-style.md "Slack's history read"): with the optional permission
 * 自分が送ったメッセージを探す (`own_history`, `search:read`) granted and on, one page of **one fixed search** — the member's
 * own messages of the last 92 days (`from:<@me> after:<day>`, `slack-client.ts` refuses any other) — of which only
 * messages confirmed as theirs (`user` = their Slack user) are kept, made sample-only plain (`slackSampleText`: no
 * person's or channel's name), ACB's own posts and bot DMs left out, 身内 / よそ by the conversation (a Slack Connect
 * conversation よそ, an Enterprise Grid shared one left out, a DM by the other member's workspace; anything not said
 * left out, never guessed). One read per member at a time.
 *
 * Nothing is stored and nothing of a message is logged (slack-client.ts records the method name only).
 */
import { WRITING_SAMPLE_TEXT_MAX, type WritingAudience, type WritingSample } from '../../shared/core/writing-style'
import type { CompanyDataSource } from '../ports/company-data'
import type { AcbSendsOf, SentHistoryRead, SentHistoryState, SentSamplesReader, SentSamplesRead, ThreadParty } from '../ports/sent-samples'
import type { SlackDataSource } from '../ports/slack'
import { sentByAcb } from './acb-sends'
import type { SlackClient, SlackResult } from './slack-client'
import { slackFeaturesOf, SLACK_FEATURE_SCOPES, SLACK_OWN_SEARCH_DAYS, SLACK_OWN_SEARCH_PAGES } from './slack-client'
import { historyScope, SLACK_CHANNEL_RE, SLACK_TS_RE, slackTeamOf } from './slack-chat'
import type { SlackNames } from './slack-names'

/** How far back a DM is read (a year: someone who rarely writes still has some). */
export const SLACK_SAMPLES_LOOKBACK_MS = 365 * 24 * 60 * 60 * 1000
/** At most this many Slack calls for one making. */
export const SLACK_SAMPLES_READS_MAX = 12
/** The newest messages of a DM looked at. */
const HISTORY_LIMIT = 100
/** The inbox's pointers looked at (newest first) to find the places. */
export const SLACK_SAMPLES_REFS_MAX = 200

const USER_RE = /^[UW][A-Z0-9]{2,30}$/
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
/** A history read's message is cut here (Slack messages are short; the prompt's size). */
export const SLACK_HISTORY_TEXT_MAX = 1000
/** At most this many other members' workspaces looked up per page (DMs; cached a day with the names). */
const FACT_LOOKUPS_PER_PAGE = 10
/** Results per search page (Slack's most). */
const SEARCH_COUNT = 100
const DAY_MS = 24 * 60 * 60 * 1000

/**
 * A message's text as a writing sample: Slack's markup made plain **without any name** — a mention 「@Slack の人」 (its
 * label is the sender's text, often a name), a channel 「#チャンネル」 (its label is the channel's name), a broadcast its
 * word, a link 「（リンク）」 (its label or address may name a person or a deal), escapes undone.
 */
export function slackSampleText(raw: string): string {
  return raw
    .replace(/<@[A-Z0-9]+(?:\|[^>]*)?>/g, '@Slack の人')
    .replace(/<#[A-Z0-9]+(?:\|[^>]*)?>/g, '#チャンネル')
    .replace(/<!(channel|here|everyone)(?:\|[^>]*)?>/g, '@$1')
    .replace(/<![^>]*>/g, '')
    .replace(/<[^>\s]+>/g, '（リンク）')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
}

/** Not a sample: a command, only links / mentions, or mostly a code block. */
export function notASample(text: string): boolean {
  if (text.startsWith('/')) return true
  const words = text.replace(/@Slack の人|#チャンネル|（リンク）|@channel|@here|@everyone/g, '').replace(/\s+/g, '')
  if (Array.from(words).length < 2) return true
  const code = [...text.matchAll(/```[\s\S]*?(?:```|$)/g)].reduce((n, m) => n + m[0].length, 0)
  return code * 2 > text.length
}

export interface SlackWritingDeps {
  slack: Pick<SlackClient, 'userCall'>
  companyData: CompanyDataSource
  slackData: SlackDataSource
  /** The member's own 受信を読む within the company's (services/work-switches.ts). */
  readsIncoming(companyId: string, userId: string): boolean
  /** The other side of a DM: its workspace and whether it is a bot (cached a day with the names). */
  names?: Pick<SlackNames, 'factsOf' | 'cachedFacts'>
  /** An opaque key of a conversation (an HMAC with a key kept in memory): never the channel id itself. */
  placeOf?(channel: string): string
  /** The member turns their own 自分が送ったメッセージを探す on / off (`features_off`); false when not granted. */
  setOwnHistory?(companyId: string, userId: string, on: boolean): boolean
  /** What ACB posted as the member through the chat role (pointers only). */
  acbSends: AcbSendsOf
  nowMs(): number
}

/** `slack:<channel>:<ts>` (composition/inbox.ts `slackSignalMessage`) → its parts; null for anything else. */
export function parseSlackRef(ref: string): { channel: string; ts: string } | null {
  const m = /^slack:([^:]+):([^:]+)$/.exec(ref)
  return m && SLACK_CHANNEL_RE.test(m[1]) && SLACK_TS_RE.test(m[2]) ? { channel: m[1], ts: m[2] } : null
}

/**
 * よそ when anyone else's workspace is another; 身内 only when everyone else is known to be of the company's; null when
 * no one else shows or someone's workspace is not given (left out: never a guess).
 */
export function slackAudienceOf(teams: readonly (string | null)[], teamId: string): WritingAudience | null {
  if (teams.length === 0) return null
  if (teams.some(t => t !== null && t !== teamId)) return 'outside'
  return teams.every(t => t === teamId) ? 'inside' : null
}

type Failure = Extract<SentSamplesRead, { ok: false }>['reason']

/** A refusal that ends the making (the permission went) or only skips the place (gone, left). */
function failureOf(r: Extract<SlackResult, { ok: false }>): Failure | 'skip' {
  if (r.kind === 'not-sent') return ['no-grant', 'grant-revoked', 'grant-stopped', 'scope-not-granted', 'feature-off', 'not-member'].includes(r.reason) ? 'not-allowed' : 'unavailable'
  if (r.kind === 'refused' && ['channel_not_found', 'thread_not_found', 'not_in_channel', 'message_not_found', 'is_archived'].includes(r.slackError ?? '')) return 'skip'
  if (r.kind === 'refused' && ['invalid_auth', 'token_revoked', 'missing_scope', 'not_authed', 'account_inactive'].includes(r.slackError ?? '')) return 'not-allowed'
  return 'unavailable'
}

export function createSlackSentSamples(deps: SlackWritingDeps): SentSamplesReader {
  /** One history read per member at a time (memory only). */
  const inFlight = new Set<string>()

  /** The history permission of a member who can read now (null: cannot read through Slack now). */
  function historyStateOf(companyId: string, userId: string): SentHistoryState | null {
    if (!reading(companyId, userId)) return null
    const grant = deps.companyData.forCompany(companyId).connectors.grant('slack', userId)
    if (!grant || !slackFeaturesOf(grant.scopes).includes('own_history')) return 'not-granted'
    return grant.featuresOff.includes('own_history') ? 'off' : 'on'
  }

  /** 身内 / よそ of a search match's conversation; null = left out (never guessed). */
  async function audienceOfMatch(companyId: string, userId: string, teamId: string, ch: Record<string, unknown>, lookups: { left: number }): Promise<WritingAudience | null> {
    if (ch.is_ext_shared === true) return 'outside'
    if (ch.is_org_shared === true) return null
    const id = typeof ch.id === 'string' ? ch.id : ''
    if (ch.is_im === true || id.startsWith('D')) {
      const other = typeof ch.user === 'string' ? ch.user : typeof ch.name === 'string' ? ch.name : ''
      if (!USER_RE.test(other) || other === 'USLACKBOT') return null
      let facts = deps.names!.cachedFacts(companyId, other)
      if (!facts) {
        if (lookups.left <= 0) return null
        lookups.left--
        facts = await deps.names!.factsOf(companyId, other, userId)
      }
      if (!facts || facts.isBot || facts.team === null) return null
      return facts.team === teamId ? 'inside' : 'outside'
    }
    return ch.is_ext_shared === false && ch.is_org_shared === false ? 'inside' : null
  }

  async function historyPage(companyId: string, userId: string, who: { me: string; teamId: string }, q: { afterDay: string; page: number }): Promise<SentHistoryRead> {
    // UTC on purpose: these days only bound how far back the one allowed search reaches, and slack-client.ts
    // (`ownSearchProblem`) checks the same bound in UTC — the two must move together. No day here is shown to anyone.
    const today = new Date(deps.nowMs()).toISOString().slice(0, 10)
    const earliest = new Date(Date.parse(`${today}T00:00:00Z`) - SLACK_OWN_SEARCH_DAYS * DAY_MS).toISOString().slice(0, 10)
    const afterDay = /^\d{4}-\d{2}-\d{2}$/.test(q.afterDay) && q.afterDay > earliest && q.afterDay <= today ? q.afterDay : earliest
    if (!Number.isInteger(q.page) || q.page < 1 || q.page > SLACK_OWN_SEARCH_PAGES) return { ok: false, reason: 'unavailable' }
    const r = await deps.slack.userCall(companyId, userId, {
      method: 'search.messages', write: false, operation: 'search.messages.own', scope: SLACK_FEATURE_SCOPES.own_history[0],
      params: { query: `from:<@${who.me}> after:${afterDay}`, sort: 'timestamp', sort_dir: 'desc', count: String(SEARCH_COUNT), page: String(q.page) },
    })
    if (!r.ok) {
      if (r.kind === 'rate-limited') return { ok: false, reason: 'busy', retryAfterSeconds: r.retryAfterSeconds ?? 60 }
      if (r.kind === 'not-sent' && (r.reason === 'feature-off' || r.reason === 'scope-not-granted')) return { ok: false, reason: 'history-off' }
      if (r.kind === 'refused' && r.slackError === 'missing_scope') return { ok: false, reason: 'history-off' }
      const f = failureOf(r)
      return { ok: false, reason: f === 'skip' ? 'unavailable' : f }
    }
    const messages = isObj(r.json.messages) ? r.json.messages : {}
    const matches = (Array.isArray(messages.matches) ? messages.matches : []).filter(isObj)
    const paging = isObj(messages.paging) ? messages.paging : {}
    // Read after the search: a reply ACB posted meanwhile is among what it found.
    const acb = deps.acbSends(companyId, userId, deps.nowMs() - (SLACK_OWN_SEARCH_DAYS + 2) * DAY_MS)
    const lookups = { left: FACT_LOOKUPS_PER_PAGE }
    const samples: WritingSample[] = []
    for (const m of matches) {
      // Only what the member themselves posted (the search is theirs; checked again here).
      if (m.user !== who.me || typeof m.ts !== 'string' || !SLACK_TS_RE.test(m.ts) || typeof m.text !== 'string') continue
      if (m.bot_id !== undefined || (m.subtype !== undefined && m.subtype !== 'thread_broadcast')) continue
      const ch = isObj(m.channel) ? m.channel : null
      if (!ch || typeof ch.id !== 'string' || !SLACK_CHANNEL_RE.test(ch.id)) continue
      const atMs = Math.floor(Number(m.ts) * 1000)
      if (sentByAcb(acb, { id: m.ts, place: ch.id, atMs })) continue
      const text = Array.from(slackSampleText(m.text).replace(/\r\n?/g, '\n').normalize('NFC').trim()).slice(0, SLACK_HISTORY_TEXT_MAX).join('')
      if (notASample(text)) continue
      const audience = await audienceOfMatch(companyId, userId, who.teamId, ch, lookups)
      if (!audience) continue
      samples.push({ text, at: new Date(atMs).toISOString(), audience, place: deps.placeOf!(ch.id) })
    }
    const pages = typeof paging.pages === 'number' && Number.isInteger(paging.pages) ? paging.pages : q.page
    const total = typeof paging.total === 'number' && Number.isInteger(paging.total) && paging.total >= 0 ? paging.total : null
    return { ok: true, samples, next: q.page < Math.min(pages, SLACK_OWN_SEARCH_PAGES) ? q.page + 1 : null, total }
  }

  /** The member's Slack account and the company's workspace, while their 読む and 受信を読む are on. */
  function reading(companyId: string, userId: string): { me: string; teamId: string } | null {
    if (!deps.readsIncoming(companyId, userId)) return null
    const grant = deps.companyData.forCompany(companyId).connectors.grant('slack', userId)
    if (!grant || grant.status !== 'active' || !slackFeaturesOf(grant.scopes).includes('read') || grant.featuresOff.includes('read')) return null
    const slackData = deps.slackData.forCompany(companyId)
    const app = slackData.app()
    const me = slackData.slackUserOfEmail(grant.accountEmail)
    if (!app || !app.enabled || !me) return null
    return { me, teamId: app.teamId }
  }

  return {
    async readable(companyId, userId) {
      return reading(companyId, userId) !== null
    },

    async recentSent(companyId, userId, max) {
      const who = reading(companyId, userId)
      if (!who) return { ok: false, reason: 'not-allowed' }
      const oldestMs = deps.nowMs() - SLACK_SAMPLES_LOOKBACK_MS
      const oldest = String(Math.floor(oldestMs / 1000))
      // Read again after each Slack read: a reply ACB posts meanwhile is among what that read brought.
      const acbNow = () => deps.acbSends(companyId, userId, oldestMs - 24 * 60 * 60 * 1000)
      const refs = deps.companyData.forCompany(companyId).inbox.recentSourceRefs(userId, 'chat', SLACK_SAMPLES_REFS_MAX)
      const readChannels = new Set<string>()
      const seenTs = new Set<string>()
      const found: Array<WritingSample & { ts: number }> = []
      const taken = new Set<string>()
      let reads = 0
      for (const raw of refs) {
        if (reads >= SLACK_SAMPLES_READS_MAX) break
        const ref = parseSlackRef(raw)
        if (!ref) continue
        const dm = ref.channel.startsWith('D')
        if (dm ? readChannels.has(ref.channel) : seenTs.has(`${ref.channel}:${ref.ts}`)) continue
        if (dm) readChannels.add(ref.channel)
        reads++
        const r = await deps.slack.userCall(companyId, userId, dm
          ? { method: 'conversations.history', params: { channel: ref.channel, limit: String(HISTORY_LIMIT), oldest }, write: false, operation: 'conversations.history', scope: historyScope(ref.channel) }
          : { method: 'conversations.replies', params: { channel: ref.channel, ts: ref.ts, limit: '200', oldest }, write: false, operation: 'conversations.replies', scope: historyScope(ref.channel) })
        if (!r.ok) {
          const f = failureOf(r)
          if (f === 'skip') continue
          return { ok: false, reason: f }
        }
        const acb = acbNow()
        const messages = (Array.isArray(r.json.messages) ? r.json.messages : []).filter(isObj)
          .filter(m => typeof m.ts === 'string' && SLACK_TS_RE.test(m.ts))
        for (const m of messages) seenTs.add(`${ref.channel}:${m.ts as string}`)
        const person = (m: Record<string, unknown>) => typeof m.user === 'string' && USER_RE.test(m.user) && m.bot_id === undefined
        // Edits, joins, files without words…: only a plain message (or one also sent to the channel) is how they write.
        const plain = (m: Record<string, unknown>) => m.subtype === undefined || m.subtype === 'thread_broadcast'
        const others = messages.filter(m => person(m) && m.user !== who.me)
        const audience = slackAudienceOf(others.map(m => slackTeamOf(m)), who.teamId)
        if (!audience) continue
        for (const m of messages) {
          if (!person(m) || m.user !== who.me || !plain(m) || typeof m.text !== 'string') continue
          // Mentions become 「@Slack の人」, channels and links lose their names (a name is no habit).
          const text = Array.from(slackSampleText(m.text).replace(/\r\n?/g, '\n').normalize('NFC').trim()).slice(0, WRITING_SAMPLE_TEXT_MAX).join('')
          if (Array.from(text).length < 2) continue
          const seconds = Number(m.ts)
          // A reply ACB posted for the member is the AI's draft, not their words.
          if (sentByAcb(acb, { id: m.ts as string, place: ref.channel, atMs: Math.floor(seconds * 1000) })) continue
          if (taken.has(`${ref.channel}:${m.ts as string}`)) continue
          taken.add(`${ref.channel}:${m.ts as string}`)
          found.push({ text, at: new Date(Math.floor(seconds * 1000)).toISOString(), audience, ts: seconds })
        }
      }
      found.sort((a, b) => b.ts - a.ts)
      return { ok: true, samples: found.slice(0, max).map(({ text, at, audience }) => ({ text, at, audience })) }
    },

    historyState: async (companyId, userId) => historyStateOf(companyId, userId),

    async setHistory(companyId, userId, on) {
      return deps.setOwnHistory?.(companyId, userId, on) ?? false
    },

    async history(companyId, userId, q) {
      const who = reading(companyId, userId)
      if (!who) return { ok: false, reason: 'not-allowed' }
      if (historyStateOf(companyId, userId) !== 'on' || !deps.names || !deps.placeOf) return { ok: false, reason: 'history-off' }
      const key = `${companyId}\n${userId}`
      if (inFlight.has(key)) return { ok: false, reason: 'busy', retryAfterSeconds: 5 }
      inFlight.add(key)
      try {
        return await historyPage(companyId, userId, who, q)
      } finally {
        inFlight.delete(key)
      }
    },

    audienceOf(_companyId, _userId, thread: readonly ThreadParty[]) {
      const others = thread.filter(m => !m.mine)
      if (others.length === 0) return null
      if (others.some(m => m.external === true)) return 'outside'
      return others.every(m => m.external === false) ? 'inside' : null
    },
  }
}
