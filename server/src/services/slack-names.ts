/**
 * Slack users' display names (`.claude/rules/slack-connector.md` "Names"): one
 * `users.info` per company and Slack user, kept in memory for a day. Used when
 * a signal arrives (the sender's name goes on the 来た連絡, like a mail
 * sender's name) and when a thread is read (authors and `<@U…>` mentions).
 *
 * Only the names are kept (display name, real name, handle), with the user's
 * workspace and whether it is a bot (`factsOf`: 「わたしの書き方に合わせる」 tells a
 * DM's other side) — never a message text, an address or anything else of the
 * profile — and only in this process
 * (a restart forgets it). Looked up
 * with the member's own token (`users:read` comes with every Slack grant),
 * else the company's bot. A failed lookup is not cached (asked again next time).
 */
import type { Clock } from '../ports/clock'
import type { SlackClient, SlackResult } from './slack-client'

export const SLACK_NAME_TTL_MS = 24 * 60 * 60 * 1000
/** The most names kept at once (all companies); the oldest goes first. */
const CACHE_MAX = 5_000
const NAME_MAX = 100
const USER_RE = /^[UW][A-Z0-9]{2,30}$/

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/** One name as ACB keeps it: NFC, one line, at most `NAME_MAX`; null when empty. */
function cleanSlackName(n: unknown): string | null {
  if (typeof n !== 'string') return null
  // eslint-disable-next-line no-control-regex
  const name = n.normalize('NFC').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, NAME_MAX)
  return name === '' ? null : name
}

/**
 * Every name Slack holds for a user, the one Slack shows first: display name, real name, handle
 * (each once). `user`: a `users.info` user, or a message's `user_profile` (the same fields, flat).
 */
export function slackNamesOfUser(user: Record<string, unknown>): string[] {
  const profile = isObj(user.profile) ? user.profile : {}
  const names: string[] = []
  for (const n of [profile.display_name, user.display_name, profile.real_name, user.real_name, user.name]) {
    const name = cleanSlackName(n)
    if (name !== null && !names.includes(name)) names.push(name)
  }
  return names
}

/** The names of a `users.info` answer (empty when Slack would not say). */
function namesOfAnswer(r: SlackResult): string[] {
  return r.ok && isObj(r.json.user) ? slackNamesOfUser(r.json.user) : []
}

/** The name Slack shows for a user: display name, else real name, else the handle. */
export function slackUserName(r: SlackResult): string | null {
  return namesOfAnswer(r)[0] ?? null
}

export interface SlackNamesDeps {
  slack: Pick<SlackClient, 'userCall' | 'botCall'>
  clock: Pick<Clock, 'nowMs'>
}

export function createSlackNames(deps: SlackNamesDeps) {
  /** `names`: every name Slack holds for the user, the shown one first (never empty). */
  const cache = new Map<string, { names: string[]; team: string | null; isBot: boolean; at: number }>()

  /** The user's names in this company's workspace (empty when Slack would not say). */
  async function entryOf(companyId: string, slackUserId: string, asMember: string | null): Promise<{ names: string[]; team: string | null; isBot: boolean } | null> {
    if (!USER_RE.test(slackUserId)) return null
    const key = `${companyId}\n${slackUserId}`
    const now = deps.clock.nowMs()
    const hit = cache.get(key)
    if (hit && now - hit.at < SLACK_NAME_TTL_MS) return hit
    const req = { method: 'users.info', params: { user: slackUserId }, write: false, operation: 'users.info' }
    let answer = asMember ? await deps.slack.userCall(companyId, asMember, { ...req, scope: 'users:read' }) : null
    let names = answer ? namesOfAnswer(answer) : []
    if (names.length === 0) { answer = await deps.slack.botCall(companyId, asMember, req); names = namesOfAnswer(answer) }
    if (names.length === 0 || !answer?.ok || !isObj(answer.json.user)) return null
    const user = answer.json.user
    const entry = { names, team: typeof user.team_id === 'string' && /^T[A-Z0-9]{2,30}$/.test(user.team_id) ? user.team_id : null, isBot: user.is_bot === true, at: now }
    cache.delete(key)
    cache.set(key, entry)
    if (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value as string)
    return entry
  }

  async function lookUp(companyId: string, slackUserId: string, asMember: string | null): Promise<string[]> {
    return (await entryOf(companyId, slackUserId, asMember))?.names ?? []
  }

  return {
    /** The cached name, without asking Slack (null: not known now). */
    cached(companyId: string, slackUserId: string): string | null {
      const hit = cache.get(`${companyId}\n${slackUserId}`)
      return hit && deps.clock.nowMs() - hit.at < SLACK_NAME_TTL_MS ? hit.names[0] : null
    },

    /**
     * The Slack user's name in this company's workspace; `asMember`: the member whose token asks
     * (else, or when theirs cannot, the company's bot). Null when Slack would not say.
     */
    async nameOf(companyId: string, slackUserId: string, asMember: string | null): Promise<string | null> {
      return (await lookUp(companyId, slackUserId, asMember))[0] ?? null
    },

    /**
     * Every name Slack holds for the user (display name, real name, handle; the shown one first),
     * for a reply's `@name` (`slack-chat.ts`). Empty when Slack would not say.
     */
    namesOf: lookUp,

    /**
     * The user's workspace and whether Slack says it is a bot (null: Slack would not say). `cachedFacts` answers
     * without asking (so a caller can count its new lookups).
     */
    async factsOf(companyId: string, slackUserId: string, asMember: string | null): Promise<{ team: string | null; isBot: boolean } | null> {
      const e = await entryOf(companyId, slackUserId, asMember)
      return e ? { team: e.team, isBot: e.isBot } : null
    },
    cachedFacts(companyId: string, slackUserId: string): { team: string | null; isBot: boolean } | null {
      const hit = cache.get(`${companyId}\n${slackUserId}`)
      return hit && deps.clock.nowMs() - hit.at < SLACK_NAME_TTL_MS ? { team: hit.team, isBot: hit.isBot } : null
    },
  }
}

export type SlackNames = ReturnType<typeof createSlackNames>
