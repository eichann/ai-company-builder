/**
 * The Slack connection's shared rules (stage 3 A2 / A3,
 * `.claude/rules/slack-connector.md`): the member features of a Slack
 * permission, the hosts the server talks to, and the practice values of the
 * fake Slack (staging: `ACB_FAKE_SLACK_URL`). One copy for the server, the
 * admin console and the app.
 *
 * Pure: imports nothing.
 */

/**
 * What a member's 「Slack で許可」 may allow:
 * - `read`    自分あての DM とメンションを読む
 * - `reply`   返事を送る (as the member)
 * - `notices` 大事な知らせを Slack の DM で受け取る (sent by the company's bot;
 *             needs no scope beyond knowing who the member is, so it is on with
 *             any grant until the member turns it off)
 * - `own_history` 自分が送ったメッセージを探す（書き方のため） (`search:read`, 2026-12-03): asked only of a member
 *             who turned 「返事の下書きを、わたしの書き方に合わせる」 on; used for one fixed search only — the member's
 *             own messages of the last 3 months (writing-style.md "Slack's history read")
 */
export const SLACK_FEATURES = ['read', 'reply', 'notices', 'own_history'] as const
export type SlackFeature = typeof SLACK_FEATURES[number]

/**
 * The features released apps know (`MySlack.features` / `featuresOff` list only these): an older app prints every
 * listed feature by its own label table and would show 「undefined」 for a new one. A later feature is answered in a
 * field of its own (`MySlack.ownHistory`).
 */
export const SLACK_LISTED_FEATURES: readonly SlackFeature[] = ['read', 'reply', 'notices']

/**
 * What 「Slack でつなぐ」 on 「仕事の道具をつなぐ」 asks for (and the settings'
 * first 「Slack で許可」): reading DMs and mentions, and the notice DMs.
 * 返事を送る is added later from the settings, when the member wants it.
 */
export const SLACK_SETUP_FEATURES: readonly SlackFeature[] = ['read', 'notices']

export const isSlackFeature = (v: unknown): v is SlackFeature => (SLACK_FEATURES as readonly unknown[]).includes(v)

/** The one Slack host: the Web API, OAuth and the browser's sign-in page. */
export const SLACK_HOST = 'slack.com'
export const SLACK_HOSTS: readonly string[] = [SLACK_HOST]

/** Where Slack sends the browser back to (relative to the server's public URL). */
export const SLACK_CALLBACK_PATH = '/api/oauth/slack/callback'
/** Where Slack sends a company's events: fixed, each company registers it (relative to the public URL). */
export const slackEventsPath = (companyId: string) => `/api/slack/events/${encodeURIComponent(companyId)}`

/** The fake Slack's values (server/tests/fakes/slack): only these are saved or sent while the practice Slack is on. */
export const PRACTICE_SLACK_CLIENT_SECRET_PREFIX = 'fake-slack-secret-'
export const PRACTICE_SLACK_SIGNING_SECRET_PREFIX = 'fake-slack-signing-'
const PRACTICE_SLACK_PREFIXES = [PRACTICE_SLACK_CLIENT_SECRET_PREFIX, PRACTICE_SLACK_SIGNING_SECRET_PREFIX, 'xoxp-fake-', 'xoxb-fake-', 'fake-slack-code-']

/** A secret, token or code of the fake Slack (a `Bearer ` prefix is ignored). */
export function isPracticeSlackSecret(value: string): boolean {
  const v = value.trim().replace(/^Bearer\s+/i, '')
  return PRACTICE_SLACK_PREFIXES.some(p => v.startsWith(p))
}

/** A workspace id as the admin registers it (`T…`; the server's `saveApp` takes only this shape). */
export const SLACK_TEAM_ID = /^T[A-Z0-9]{2,30}$/
const SLACK_CONVERSATION_ID = /^[A-Z0-9]{6,20}$/
const SLACK_TS = /^\d{9,11}\.\d{1,6}$/
const SLACK_USER_ID = /^[UW][A-Z0-9]{6,20}$/
/** Exactly what `slackAppLink` makes: nothing else of the `slack:` scheme is ever handed to the OS. */
const SLACK_APP_LINK = /^slack:\/\/(channel\?team=T[A-Z0-9]{2,30}&id=[A-Z0-9]{6,20}|user\?team=T[A-Z0-9]{2,30}&id=[UW][A-Z0-9]{6,20})$/

/** The pointer prefix of a message the inbox took in from Slack (`slack:<channel>:<ts>`, server composition/inbox.ts). */
export const SLACK_POINTER_PREFIX = 'slack:'

function slackPointer(ref: string | null): { channel: string; ts: string } | null {
  const m = ref?.match(/^slack:([^:]+):([^:]+)$/)
  return m && SLACK_CONVERSATION_ID.test(m[1]) && SLACK_TS.test(m[2]) ? { channel: m[1], ts: m[2] } : null
}

/**
 * 「Slack で開く」 straight in the Slack desktop app, without the browser first (owner FB 2026-12-02): the app's
 * link to the conversation of the message `sourceRef`, in workspace `team`, in Slack's documented forms only
 * (docs.slack.dev "Deep linking into Slack"): a DM (`D…`) as `slack://user?team=&id=<the sender>` ("a direct message
 * with a user"; the sender from `from`, `slack:<U…>`), any other conversation as `slack://channel?team=&id=`. No
 * documented form names one message, so a reply inside a thread — which the conversation alone does not show — gets
 * null and keeps the web link (`threadRef` is `slack:<channel>:<thread ts>`); null too for a malformed pointer or
 * workspace id, and for a DM whose sender is not known.
 */
export function slackAppLink(message: { sourceRef: string; threadRef: string | null; from: string | null }, team: string): string | null {
  const at = slackPointer(message.sourceRef)
  if (!at || !SLACK_TEAM_ID.test(team)) return null
  const thread = message.threadRef === null ? null : slackPointer(message.threadRef)
  if (message.threadRef !== null && (!thread || thread.channel !== at.channel || thread.ts !== at.ts)) return null
  if (!at.channel.startsWith('D')) return `slack://channel?team=${team}&id=${at.channel}`
  const sender = message.from?.match(/^slack:(.+)$/)?.[1]
  return sender && SLACK_USER_ID.test(sender) ? `slack://user?team=${team}&id=${sender}` : null
}

export const isSlackAppLink = (url: string): boolean => SLACK_APP_LINK.test(url)
