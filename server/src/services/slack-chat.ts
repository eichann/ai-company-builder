/**
 * Slack as the core role チャットの連絡を受け取る・返す (`ports/chat.ts`,
 * `.claude/rules/slack-connector.md` "Threads and replies"), on demand and
 * with the member's own user token (`slack-client.ts` `userCall`, which
 * re-checks every switch on every call):
 *
 * - `thread`: one thread (`conversations.replies`) the member can see — only
 *   while their 自分あての DM とメンションを読む (`read`) is granted and not
 *   turned off. The newest messages, each cut at a length; names through
 *   `users.info` (a few per thread, cached a day: slack-names.ts). Slack's
 *   markup becomes plain text (`slackPlainText`: `<@U…>` → `@name`, links →
 *   their label, `&lt;` → `<`); the app draws it as text, never as HTML.
 *   Nothing is stored; no text or name is logged (the client records the
 *   method name only).
 * - `reply`: `chat.postMessage` with `thread_ts`, as the member — only while
 *   返事を送る (`reply`) is granted and not turned off. Never retried: a
 *   lost answer is `unknown`. A `@name` the member approved becomes Slack's
 *   mention `<@U…>` only when it is exactly a name of one person of that
 *   thread (`slackMentionsOf`; display name, real name or handle — from
 *   `users.info`, else from the thread itself for a Slack Connect guest), else
 *   it stays text. Everything else of the approved text is escaped
 *   (`slackEscape`): nothing in it can become Slack's markup (`<!channel>`,
 *   `<!subteam^…>`, `<@U…>`, `<url|label>`); the mentions are the only
 *   markup of a reply, and ACB's own.
 * - a first message to one colleague (`reply` of approved content that names a person, no thread): the same permission,
 *   the same one post, never retried; the person is found by their company address (`findPerson`).
 */
import { CUT_END_LINE } from '../../shared/core/outside-text'
import { openChatReplyToSend } from './approved-content'
import type { ChatMessage, ChatPersonAnswer, ChatReader, ChatReplierAccount, ChatSender, ChatSendResult, ChatThreadRef } from '../ports/chat'
import type { CompanyDataSource } from '../ports/company-data'
import { VAULT_UNAVAILABLE } from '../ports/secret-cipher'
import type { SlackDataSource } from '../ports/slack'
import type { SlackClient, SlackFeature, SlackResult } from './slack-client'
import { SLACK_FEATURE_SCOPES, slackFeaturesOf } from './slack-client'
import type { SlackNames } from './slack-names'
import { slackNamesOfUser } from './slack-names'

/** At most this many of a thread's newest messages, each at most this long, names for this many senders. */
export const SLACK_THREAD_MESSAGES_MAX = 30
export const SLACK_THREAD_TEXT_MAX = 8_000
const NAMES_MAX = 10
/** Slack's own limit is 40,000; a reply from ACB is a short message. */
export const SLACK_REPLY_MAX = 4_000
/** Slack's own limit on a message's text (it would cut a longer one): what is posted, escaped, never goes over. */
const SLACK_POST_MAX = 40_000

export const SLACK_CHANNEL_RE = /^[CDG][A-Z0-9]{2,30}$/
export const SLACK_TS_RE = /^\d{9,11}\.\d{1,6}$/
const USER_RE = /^[UW][A-Z0-9]{2,30}$/
const MENTION_RE = /<@([UW][A-Z0-9]{2,30})(?:\|([^>]*))?>/g
/** Slack's own word for a person not looked up (more than the per-thread lookups, or Slack would not say). */
const UNKNOWN_PERSON = 'Slack の人'
const TRUNCATED = `\n${CUT_END_LINE}`
/** A reply's `@name`s are looked up for at most this long (then it goes as text; far below the send's cut-off). */
export const SLACK_MENTION_LOOKUP_MS = 5_000
/** More people than this in the thread (or one of them without a name): who `@name` is cannot be told, it stays text. */
const MENTION_PEOPLE_MAX = 30

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

export interface SlackChatDeps {
  slack: Pick<SlackClient, 'userCall'>
  companyData: CompanyDataSource
  slackData: SlackDataSource
  names: Pick<SlackNames, 'nameOf' | 'namesOf'>
}

/**
 * A Slack message's text as plain text (https://api.slack.com/reference/surfaces/formatting):
 * `<@U…>` → `@<name>` (from `names`, else its own label, else 「Slack の人」), `<#C…|general>` →
 * `#general`, `<!channel>` / `<!here>` / `<!everyone>` → `@channel` / `@here` / `@everyone`,
 * `<!subteam^S…|@team>` and `<!date^…|fallback>` → their label, `<url|label>` → the label,
 * `<url>` → the url; then Slack's three escapes (`&lt;` `&gt;` `&amp;`) are undone. The result is
 * only ever drawn as text (`*bold*` stays for the app to draw: client/shared/threads.ts).
 */
export function slackPlainText(text: string, names: ReadonlyMap<string, string | null>): string {
  return text
    .replace(/<([^<>]*)>/g, (_all, inner: string) => {
      const bar = inner.indexOf('|')
      const target = bar === -1 ? inner : inner.slice(0, bar)
      const label = bar === -1 ? '' : inner.slice(bar + 1)
      if (target.startsWith('@')) {
        const id = target.slice(1)
        return `@${names.get(id) ?? (label.replace(/^@/, '') || UNKNOWN_PERSON)}`
      }
      if (target.startsWith('#')) return `#${label || 'チャンネル'}`
      if (target.startsWith('!')) {
        const special = target.slice(1)
        if (special === 'channel' || special === 'here' || special === 'everyone') return `@${special}`
        return label || `@${special.split('^')[0]}`
      }
      return label || target.replace(/^mailto:/, '')
    })
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
}

/**
 * Text ACB posts to Slack, made inert (https://docs.slack.dev/messaging/formatting-message-text):
 * Slack's three control characters as its escapes (`&` → `&amp;`, `<` → `&lt;`, `>` → `&gt;`), so
 * no `<…>` of the text is ever markup — `<!channel>` / `<!here>` / `<!everyone>` (a broadcast),
 * `<!subteam^…>` (a user group), `<@U…>`, `<#C…>`, `<!date^…>`, `<url|a label that hides it>` —
 * while Slack shows exactly these characters. Plain URLs are still linked by Slack and `*bold*`,
 * `_italic_`, `` `code` `` still drawn (they use none of the three). The inverse of the escapes
 * `slackPlainText` undoes: a `&lt;!channel&gt;` read from a thread and quoted goes back escaped.
 */
export function slackEscape(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

/** The Slack users of these messages: their authors first, then the people they mention (each once). */
function peopleIn(messages: readonly Record<string, unknown>[]): string[] {
  const people: string[] = []
  for (const m of messages) {
    const u = typeof m.user === 'string' && USER_RE.test(m.user) ? m.user : null
    if (u && !people.includes(u)) people.push(u)
  }
  for (const m of messages) {
    for (const [, u] of (m.text as string).matchAll(MENTION_RE)) if (!people.includes(u)) people.push(u)
  }
  return people
}

/**
 * The names the thread itself gives its authors, for those `users.info` does not answer (a Slack
 * Connect guest of another workspace, whose profile Slack may withhold): the `user_profile` Slack
 * puts on an author's messages (display name, real name, handle) — Slack's own data, not the
 * sender's text. A mention's label (`<@U…|name>`) is never one: whoever posted it wrote it.
 */
function profileNamesIn(messages: readonly Record<string, unknown>[]): Map<string, string[]> {
  const profiles = new Map<string, string[]>()
  for (const m of messages) {
    if (typeof m.user !== 'string' || !USER_RE.test(m.user) || !isObj(m.user_profile)) continue
    const list = profiles.get(m.user) ?? []
    for (const n of slackNamesOfUser(m.user_profile)) if (!list.includes(n)) list.push(n)
    if (list.length > 0) profiles.set(m.user, list)
  }
  return profiles
}

/** Left as written: code blocks and spans, Slack markup typed as is (`<…>`), links and addresses. */
const UNTOUCHED_RE = /```[\s\S]*?```|`[^`\n]*`|<[^<>\n]*>|(?:https?|mailto):[^\s<>]*/g
/** A character before `@` that makes it part of a word, an address or a link, not a mention. */
const GLUED_BEFORE_RE = /[A-Za-z0-9_.+\-/@:%=&?#~]/
/** After the name, these continue a word (`@ando` in `@ando_koki`), unless what follows is not a letter or number. */
const WORDISH_RE = /[\p{L}\p{N}\p{M}]/u
const JOINERS = new Set(['_', '.', '-', "'"])
/**
 * Japanese honorifics written right after a name (`@佐藤さん`), followed by the end, a space, a mark
 * or hiragana (`@佐藤さんに`) — never by more of a name (`@佐藤君子`: 君 starts another name).
 */
const HONORIFICS = ['さん', 'さま', '様', 'くん', '君', 'ちゃん', '氏', '殿']
const NAME_GOES_ON_RE = /^(?!\p{Script=Hiragana})[\p{L}\p{N}\p{M}]/u
/**
 * After a space, the rest of a longer name of someone else (`@Ken Tanaka` for Ken, `@佐藤 花子さん`
 * for 佐藤): a capitalised word, or a word with an honorific right after it.
 */
const NAME_CONTINUES_RE = /^[\s\u3000]+(?:[A-Z][a-z]|[\p{L}\p{N}\p{M}]+(?:さん|さま|様|くん|君|ちゃん|氏|殿))/u
const BROADCASTS = new Set(['channel', 'here', 'everyone'])

/**
 * A reply's text with each `@<name>` that is exactly the name of one person in `people` turned into
 * Slack's mention `<@U…>` — the reading side's `slackPlainText` turned back, never a guess:
 * - the longest name written there is taken; held by two people → left as text (a shorter name
 *   never stands in for it: `@Ken Sato` is not `@Ken`); nor when a shorter name of someone else
 *   also ends there (`@佐藤さん`: 佐藤 with an honorific, or a person named 「佐藤さん」 → text);
 * - the name must end there: followed by the end, a space, a punctuation mark or a Japanese
 *   honorific (`@佐藤さん`), not by more of a word (`@佐藤次郎`, `@佐藤君子`, `@ando_koki` for `ando`);
 * - not when the next word looks like the rest of someone else's name (`@Ken Tanaka`, `@佐藤 花子さん`);
 * - not inside code, Slack markup, a link or an address, nor glued to a word before it; nothing at
 *   all when a `<` or `>` is left outside those (a mention must never close the member's markup);
 * - never `@channel` / `@here` / `@everyone`.
 * The result is the text Slack is sent: every part of `text` escaped (`slackEscape`, decided on the
 * text as approved), the `<@U…>` made here the only markup in it.
 * `people`: every person of the thread with the name Slack shows for them (as `slackUserName` makes it).
 */
export function slackMentionsOf(text: string, people: readonly { id: string; name: string }[]): string {
  const idsOf = new Map<string, Set<string>>()
  for (const p of people) {
    if (p.name === '' || BROADCASTS.has(p.name.toLowerCase())) continue
    const ids = idsOf.get(p.name) ?? new Set<string>()
    ids.add(p.id)
    idsOf.set(p.name, ids)
  }
  if (idsOf.size === 0 || !text.includes('@')) return slackEscape(text)
  const names = [...idsOf.keys()].sort((a, b) => b.length - a.length)

  const ends = (rest: string): boolean => {
    if (rest === '') return true
    if (NAME_CONTINUES_RE.test(rest)) return false
    const honorific = HONORIFICS.find(h => rest.startsWith(h))
    if (honorific) return !NAME_GOES_ON_RE.test(rest.slice(honorific.length))
    const c = rest[0]
    if (WORDISH_RE.test(c)) return false
    if (JOINERS.has(c) && rest.length > 1 && WORDISH_RE.test(rest[1])) return false
    return true
  }
  const convert = (part: string, before: string): string => {
    let out = ''
    let i = 0
    while (i < part.length) {
      const at = part.indexOf('@', i)
      if (at === -1) break
      out += slackEscape(part.slice(i, at))
      const prev = at > 0 ? part[at - 1] : before
      const name = prev !== '' && GLUED_BEFORE_RE.test(prev) ? undefined : names.find(n => part.startsWith(n, at + 1))
      // Everyone a name written here could be: each name that starts here and ends where it stops
      // (`@佐藤さん` is 佐藤 with an honorific and also someone named 「佐藤さん」) — two people → text.
      const ids = name && ends(part.slice(at + 1 + name.length))
        ? new Set(names.filter(n => part.startsWith(n, at + 1) && ends(part.slice(at + 1 + n.length))).flatMap(n => [...idsOf.get(n)!]))
        : null
      if (name && ids && ids.size === 1) {
        out += `<@${[...ids][0]}>`
        i = at + 1 + name.length
      } else {
        out += '@'
        i = at + 1
      }
    }
    return out + slackEscape(part.slice(i))
  }

  const parts: { free: string; before: string; kept: string }[] = []
  let last = 0
  for (const m of text.matchAll(UNTOUCHED_RE)) {
    const start = m.index ?? 0
    parts.push({ free: text.slice(last, start), before: last > 0 ? text[last - 1] : '', kept: m[0] })
    last = start + m[0].length
  }
  parts.push({ free: text.slice(last), before: last > 0 ? text[last - 1] : '', kept: '' })
  // An unclosed `<` (or a stray `>`) outside the kept parts: a mention's `>` could close Slack markup
  // the member approved as inert text (`<!channel|@佐藤` → `<!channel|<@U…>`), so nothing is converted.
  if (parts.some(p => /[<>]/.test(p.free))) return slackEscape(text)
  return parts.map(p => convert(p.free, p.before) + slackEscape(p.kept)).join('')
}

const TEAM_RE = /^[TE][A-Z0-9]{2,30}$/
/** The workspace of a message's author as Slack names it (`user_team`, else `team`), null when not given. */
export function slackTeamOf(m: Record<string, unknown>): string | null {
  for (const v of [m.user_team, m.team]) if (typeof v === 'string' && TEAM_RE.test(v)) return v
  return null
}

export const isSlackThreadRef = (r: ChatThreadRef) => SLACK_CHANNEL_RE.test(r.channelId) && SLACK_TS_RE.test(r.threadTs)

/** The history scope that reads this kind of channel (all four come with `read`). */
export function historyScope(channelId: string): string {
  if (channelId.startsWith('D')) return 'im:history'
  if (channelId.startsWith('G')) return 'mpim:history'
  return 'channels:history'
}

function cut(text: string, max: number): { text: string; truncated: boolean } {
  const t = text.replace(/\r\n?/g, '\n').normalize('NFC')
  if (t.length <= max) return { text: t, truncated: false }
  return { text: `${t.slice(0, Math.max(0, max - TRUNCATED.length)).trimEnd()}${TRUNCATED}`, truncated: true }
}

export function createSlackChat(deps: SlackChatDeps): ChatReader & ChatSender {
  /** The member's active grant with the feature granted and on, or why not. */
  function featureState(companyId: string, userId: string, feature: SlackFeature): { ok: true; account: string } | { ok: false; reason: 'consent-needed' | 'turned-off' } {
    const grant = deps.companyData.forCompany(companyId).connectors.grant('slack', userId)
    if (!grant || grant.status !== 'active' || !slackFeaturesOf(grant.scopes).includes(feature)) return { ok: false, reason: 'consent-needed' }
    if (grant.featuresOff.includes(feature)) return { ok: false, reason: 'turned-off' }
    return { ok: true, account: grant.accountEmail }
  }

  const readReason = (r: Extract<SlackResult, { ok: false }>) => {
    if (r.kind === 'not-sent') {
      if (['no-grant', 'grant-revoked', 'grant-stopped', 'scope-not-granted'].includes(r.reason)) return 'not-connected' as const
      if (r.reason === 'feature-off') return 'turned-off' as const
      if (r.reason === VAULT_UNAVAILABLE) return 'unavailable' as const
      return 'stopped' as const
    }
    if (r.kind === 'refused' && ['channel_not_found', 'thread_not_found', 'not_in_channel', 'message_not_found'].includes(r.slackError ?? '')) return 'not-found' as const
    if (r.kind === 'refused' && ['invalid_auth', 'token_revoked', 'missing_scope', 'not_authed'].includes(r.slackError ?? '')) return 'not-connected' as const
    return 'unavailable' as const
  }

  /**
   * Everyone of the thread with every name Slack holds for them (`users.info`: display name, real
   * name, handle; and the `user_profile` on their messages: `profileNamesIn`, e.g. a Slack Connect
   * guest), one entry per name, for the reply's `@name`s — or null when that cannot be told for
   * sure: 読む not allowed or off, the thread not readable, longer than one read (`has_more`), more
   * than `MENTION_PEOPLE_MAX` people, or anyone without any name (a person left out could have the
   * same name).
   */
  async function everyoneOf(companyId: string, userId: string, ref: ChatThreadRef): Promise<{ id: string; name: string }[] | null> {
    if (!featureState(companyId, userId, 'read').ok) return null
    const r = await deps.slack.userCall(companyId, userId, {
      method: 'conversations.replies', params: { channel: ref.channelId, ts: ref.threadTs, limit: '200' },
      write: false, operation: 'conversations.replies.mentions', scope: historyScope(ref.channelId),
    })
    if (!r.ok || r.json.has_more === true || !Array.isArray(r.json.messages)) return null
    const messages = r.json.messages.filter(isObj).filter(m => typeof m.text === 'string')
    const people = peopleIn(messages)
    if (people.length > MENTION_PEOPLE_MAX) return null
    const profiles = profileNamesIn(messages)
    const named = await Promise.all(people.map(async id => (
      { id, names: [...new Set([...await deps.names.namesOf(companyId, id, userId), ...(profiles.get(id) ?? [])])] }
    )))
    if (named.some(p => p.names.length === 0)) return null
    return named.flatMap(p => p.names.map(name => ({ id: p.id, name })))
  }

  /**
   * The text Slack is sent for the approved text: escaped (`slackEscape`), its `@name`s as Slack
   * mentions where sure, waited for at most `SLACK_MENTION_LOOKUP_MS`; else escaped as written.
   */
  async function postedText(companyId: string, userId: string, ref: ChatThreadRef, text: string): Promise<string> {
    if (!text.includes('@')) return slackEscape(text)
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      const people = await Promise.race([
        everyoneOf(companyId, userId, ref),
        new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), SLACK_MENTION_LOOKUP_MS) }),
      ])
      return people ? slackMentionsOf(text, people) : slackEscape(text)
    } catch {
      return slackEscape(text)
    } finally {
      clearTimeout(timer)
    }
  }

  return {
    async thread(companyId, userId, ref) {
      if (!isSlackThreadRef(ref)) return { ok: false, reason: 'not-found' }
      const allowed = featureState(companyId, userId, 'read')
      if (!allowed.ok) return { ok: false, reason: allowed.reason === 'turned-off' ? 'turned-off' : 'not-connected' }
      const r = await deps.slack.userCall(companyId, userId, {
        method: 'conversations.replies', params: { channel: ref.channelId, ts: ref.threadTs, limit: '200' },
        write: false, operation: 'conversations.replies', scope: historyScope(ref.channelId),
      })
      if (!r.ok) return { ok: false, reason: readReason(r) }
      const slackData = deps.slackData.forCompany(companyId)
      const me = slackData.slackUserOfEmail(allowed.account)
      const teamId = slackData.app()?.teamId ?? null
      const raw = (Array.isArray(r.json.messages) ? r.json.messages : [])
        .filter(isObj)
        .filter(m => typeof m.ts === 'string' && SLACK_TS_RE.test(m.ts) && typeof m.text === 'string')
      const kept = raw.slice(-SLACK_THREAD_MESSAGES_MAX)
      // Names of the senders, then of the people mentioned (a few per thread; an unknown one stays
      // null: the app says 「Slack の人」 for a sender, the text 「@Slack の人」 for a mention).
      const people = peopleIn(kept)
      const profiles = profileNamesIn(kept)
      const names = new Map<string, string | null>()
      // Slack's own data (users.info, else the author's user_profile); a mention's label stays only
      // what `slackPlainText` falls back to for display.
      for (const u of people.slice(0, NAMES_MAX)) names.set(u, await deps.names.nameOf(companyId, u, userId) ?? profiles.get(u)?.[0] ?? null)
      const messages: ChatMessage[] = kept.map(m => {
        const authorId = typeof m.user === 'string' && USER_RE.test(m.user) ? m.user : null
        const seconds = Number(m.ts)
        // Of another workspace (a Slack Connect guest): only the team Slack names; absent = not known.
        const team = slackTeamOf(m)
        return {
          ts: m.ts as string,
          authorId,
          authorName: authorId ? names.get(authorId) ?? null : null,
          mine: authorId !== null && authorId === me,
          at: Number.isFinite(seconds) ? new Date(Math.floor(seconds * 1000)).toISOString() : null,
          ...cut(slackPlainText(m.text as string, names), SLACK_THREAD_TEXT_MAX),
          ...(team && teamId ? { external: team !== teamId } : {}),
        }
      })
      return { ok: true, value: { ref, messages, more: raw.length > kept.length || (isObj(r.json) && r.json.has_more === true) } }
    },

    /**
     * `users.lookupByEmail` with the member's own token (`users:read.email` comes with every Slack permission): a person
     * of the company's own workspace, not deleted, not a bot. The answer must be about the address asked, where Slack says it.
     */
    async findPerson(companyId, userId, email): Promise<ChatPersonAnswer> {
      const allowed = featureState(companyId, userId, 'reply')
      if (!allowed.ok) return { ok: false, reason: allowed.reason }
      const r = await deps.slack.userCall(companyId, userId, {
        method: 'users.lookupByEmail', params: { email }, write: false, operation: 'users.lookupByEmail', scope: 'users:read.email',
      })
      if (!r.ok) {
        if (r.kind === 'refused' && r.slackError === 'users_not_found') return { ok: false, reason: 'not-found' }
        return { ok: false, reason: readReason(r) === 'not-connected' ? 'consent-needed' : 'unavailable' }
      }
      const user = isObj(r.json.user) ? r.json.user : {}
      const teamId = deps.slackData.forCompany(companyId).app()?.teamId ?? null
      const profile = isObj(user.profile) ? user.profile : {}
      const other = typeof profile.email === 'string' && profile.email.trim().toLowerCase() !== email.trim().toLowerCase()
      if (typeof user.id !== 'string' || !USER_RE.test(user.id) || user.deleted === true || user.is_bot === true || user.team_id !== teamId || other) return { ok: false, reason: 'not-found' }
      return { ok: true, person: user.id }
    },

    async replierAccount(companyId, userId): Promise<ChatReplierAccount> {
      return featureState(companyId, userId, 'reply')
    },

    async reply(companyId, userId, approved, options): Promise<ChatSendResult> {
      const opened = openChatReplyToSend(approved, companyId, userId)
      const { text } = opened
      if (opened.ref === undefined ? !USER_RE.test(opened.person) : !isSlackThreadRef(opened.ref)) return { ok: false, kind: 'not-sent', reason: 'bad-thread' }
      const allowed = featureState(companyId, userId, 'reply')
      if (!allowed.ok) return { ok: false, kind: 'not-sent', reason: allowed.reason === 'turned-off' ? 'feature-off' : 'no-grant' }
      if (text.trim() === '' || text.length > SLACK_REPLY_MAX) return { ok: false, kind: 'not-sent', reason: 'bad-text' }
      // Escaped as approved, with ACB's own mentions. The escape alone is at most 5× longer (≤ 20,000);
      // a mention can be longer than its `@name`; with Slack's real id lengths it stays well under
      // Slack's 40,000, and a text over it is not sent (never cut by Slack).
      // A first message has no thread whose people `@name` could mean: it stays text.
      const posted = opened.ref === undefined ? slackEscape(text) : await postedText(companyId, userId, opened.ref, text)
      if (posted.length > SLACK_POST_MAX) return { ok: false, kind: 'not-sent', reason: 'bad-text' }
      const r = await deps.slack.userCall(companyId, userId, {
        method: 'chat.postMessage',
        // A person's id as `channel` opens the one-to-one conversation (https://docs.slack.dev/reference/methods/chat.postMessage;
        // `chat:write` alone by that page — with a member's own token not tried on the real Slack yet, 12/24).
        params: opened.ref === undefined ? { channel: opened.person, text: posted } : { channel: opened.ref.channelId, thread_ts: opened.ref.threadTs, text: posted },
        write: true, operation: opened.ref === undefined ? 'chat.postMessage.start' : 'chat.postMessage.reply', scope: SLACK_FEATURE_SCOPES.reply[0],
        ...(options?.beforeSend ? { beforeSend: options.beforeSend } : {}),
      })
      if (r.ok) {
        const ts = typeof r.json.ts === 'string' && SLACK_TS_RE.test(r.json.ts) ? r.json.ts : null
        if (opened.ref !== undefined) return { ok: true, ts }
        const channelId = typeof r.json.channel === 'string' && /^D/.test(r.json.channel) && SLACK_CHANNEL_RE.test(r.json.channel) ? r.json.channel : null
        // Posted, but Slack does not say into a one-to-one conversation: never told as sent to that person, never sent again.
        return channelId === null ? { ok: false, kind: 'unknown', reason: 'not-one-to-one' } : { ok: true, ts, channelId }
      }
      return { ok: false, kind: r.kind, reason: r.reason, ...(r.status !== undefined ? { status: r.status } : {}) }
    },
  }
}
