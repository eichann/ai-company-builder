/**
 * The member's own Claude Code sign-in, as the official CLI reports it (pure).
 * The app only asks `claude auth status --json` and starts `claude auth login`;
 * the CLI keeps the login itself. The app never reads, stores or relays it
 * (Anthropic's terms for products that run Claude Code; chat-and-agents.md "Signing in").
 */
import { compareCliVersions, parseCliVersion } from './agents/cli-version'

/**
 * The oldest CLI whose `auth status` / `auth login` the app runs. The commands
 * exist since 2.1.41, but the CLI's changelog fixes sign-outs caused by them in
 * 2.1.301 (a short command exiting mid token refresh) and 2.1.317 (`auth status`
 * exiting before a slow refresh was saved). The app checks on every chat start,
 * so it waits for 2.1.317; older CLIs keep today's behaviour (no check, no button).
 */
export const CLAUDE_SIGN_IN_MIN_VERSION = '2.1.317'

/** The kind of account. */
export type ClaudeAccountKind = 'team' | 'enterprise' | 'personal' | 'other'

export interface ClaudeSignIn {
  /**
   * `signed-out` only when the CLI says so plainly; anything the app cannot
   * read (an old CLI, Bedrock, a timeout) is `unknown` and the chat starts as before.
   * `rejected`: the CLI says signed in, but a turn showed Anthropic no longer accepts that
   * login (removed from the company's organisation, expired, revoked: `isClaudeLoginRejected`).
   */
  state: 'signed-in' | 'signed-out' | 'unknown' | 'rejected'
  account?: ClaudeAccountKind
  /**
   * Which account is signed in, shown to the member on this computer only (so they can tell
   * the account that stopped working): never logged, stored or sent anywhere.
   */
  email?: string
  orgName?: string
}

export const UNKNOWN_SIGN_IN: ClaudeSignIn = { state: 'unknown' }

/** Reads `claude auth status --json`; keeps the state, the account kind and, for display, the address and organisation. */
export function readClaudeAuthStatus(stdout: string): ClaudeSignIn {
  const start = stdout.indexOf('{')
  const end = stdout.lastIndexOf('}')
  if (start < 0 || end < start) return UNKNOWN_SIGN_IN
  let parsed: unknown
  try { parsed = JSON.parse(stdout.slice(start, end + 1)) } catch { return UNKNOWN_SIGN_IN }
  if (!parsed || typeof parsed !== 'object') return UNKNOWN_SIGN_IN
  const status = parsed as Record<string, unknown>
  if (typeof status.loggedIn !== 'boolean') return UNKNOWN_SIGN_IN
  // Bedrock / Vertex / a gateway sign in elsewhere; the app has nothing to offer there.
  if (status.apiProvider !== undefined && status.apiProvider !== 'firstParty') return UNKNOWN_SIGN_IN
  if (!status.loggedIn) return { state: 'signed-out' }
  const email = shownText(status.email)
  const orgName = shownText(status.orgName)
  return { state: 'signed-in', account: accountKind(status.authMethod, status.subscriptionType), ...(email ? { email } : {}), ...(orgName ? { orgName } : {}) }
}

function shownText(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const text = value.replace(/\p{Cc}/gu, '').trim()
  return text ? text.slice(0, 120) : undefined
}

function accountKind(method: unknown, subscription: unknown): ClaudeAccountKind {
  if (method !== 'claude.ai') return 'other'
  if (subscription === 'team') return 'team'
  if (subscription === 'enterprise') return 'enterprise'
  if (subscription === 'pro' || subscription === 'max' || subscription === 'free') return 'personal'
  return 'other'
}

/** Is this `claude --version` output new enough for the app to check or start a sign-in? */
export function claudeSignInSupported(versionOutput: string): boolean {
  const version = parseCliVersion(versionOutput)
  const floor = parseCliVersion(CLAUDE_SIGN_IN_MIN_VERSION)
  return !!version && !!floor && compareCliVersions(version, floor) >= 0
}

/**
 * The sign-in page the CLI printed for a browser that did not open, only when it
 * is Anthropic's own page. The address stays in main: the renderer can only ask
 * main to open it again.
 */
export function signInPageUrl(output: string): string | undefined {
  for (const match of output.matchAll(/https:\/\/[^\s"'<>]+/g)) {
    // Only an address the CLI has finished printing: a chunk may end mid-address, and a
    // terminal hyperlink wraps it in escape sequences (control characters end it too).
    const control = firstControl(match[0])
    const finished = control >= 0 || match.index + match[0].length < output.length
    if (!finished) continue
    let url: URL
    // Sentence punctuation after the address (「…visit: URL.」) is not part of it.
    const address = (control >= 0 ? match[0].slice(0, control) : match[0]).replace(/[.,;:!?)\]}]+$/, '')
    try { url = new URL(address) } catch { continue }
    if (url.protocol !== 'https:' || url.username || url.password || url.port) continue
    const host = url.hostname.toLowerCase()
    if (SIGN_IN_HOSTS.has(host)) return url.toString()
  }
  return undefined
}

function firstControl(text: string): number {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i)
    if (code < 0x20 || code === 0x7f) return i
  }
  return -1
}

const SIGN_IN_HOSTS = new Set(['claude.ai', 'claude.com', 'platform.claude.com', 'console.anthropic.com'])

export type ClaudeSignInOutcome =
  | 'signed-in'
  | 'cancelled'
  | 'timed-out'
  | 'failed'
  | 'still-signed-out'
  | 'unverified'
  | 'not-installed'
  | 'outdated'

export interface ClaudeSignInResult {
  outcome: ClaudeSignInOutcome
  message: string
  signIn?: ClaudeSignIn
}

/** Anthropic's own page on installing Claude Code (the app does not install it itself). */
export const CLAUDE_SETUP_GUIDE_URL = 'https://code.claude.com/docs/en/setup'

/** Claude Code is not on this computer: nothing was started. */
export const CLAUDE_NOT_FOUND_WORDS = 'このパソコンに Claude Code が見つかりません。Claude Code を入れてから、もう一度お試しください。'

/** It did not run: not there after all, or broken. */
export const CLAUDE_NOT_STARTED_WORDS = 'Claude Code を起動できませんでした。Claude Code を入れ直してから、もう一度お試しください。'

/** One plain-Japanese sentence per outcome, each saying what to do next. */
export function claudeSignInMessage(outcome: ClaudeSignInOutcome): string {
  switch (outcome) {
    case 'signed-in': return 'Claude にログインできました。'
    case 'cancelled': return 'ログインを途中でやめました。もう一度「Claude にログインする」を押すと、やり直せます。'
    case 'timed-out': return 'ログインが終わらないまま時間がたったため、いったん止めました。インターネットにつながっているか確かめてから、もう一度お試しください。'
    case 'failed': return 'ログインできませんでした。インターネットにつながっているか確かめてから、もう一度お試しください。'
    case 'unverified': return 'ログインが終わったかどうか確かめられませんでした。「もう一度確かめる」を押してください。'
    case 'still-signed-out': return 'ブラウザでのログインが終わっていないようです。もう一度「Claude にログインする」を押してください。'
    case 'not-installed': return 'このパソコンに Claude Code が見つかりません。入れてから「もう一度確かめる」を押してください。'
    case 'outdated': return 'このパソコンの Claude Code が古いため、アプリからログインできません。Claude Code を新しくしてから、もう一度お試しください。'
  }
}

/**
 * What the member reads where a turn failed because Anthropic no longer accepts the login
 * (`isClaudeLoginRejected`), and what 「AI の番」 says while it waits for a new one. The
 * chat recognises its own failure by these exact words (`isClaudeLoginRejectedText`).
 */
export const CLAUDE_LOGIN_REJECTED_WORDS = 'Claude のログインが使えなくなっています（会社の組織から外れたアカウントや、期限切れのことがあります）。会社の Claude のアカウントでログインし直してください。'

/** The chat's error is the rejected-login failure (the chat server sent `CLAUDE_LOGIN_REJECTED_WORDS`). */
export function isClaudeLoginRejectedText(message: string | undefined): boolean {
  return !!message && message.includes(CLAUDE_LOGIN_REJECTED_WORDS)
}

/** 「いまのアカウント: …」 for the member, when the CLI named it. */
export function claudeSignedInAs(signIn: ClaudeSignIn | undefined): string | undefined {
  if (!signIn?.email && !signIn?.orgName) return undefined
  const who = `${signIn.email ?? ''}${signIn.orgName ? `（${signIn.orgName}）` : ''}`
  return `いまログインしているアカウント: ${who}`
}

/**
 * Did the agent turn fail because Anthropic does not accept this Claude Code login any more
 * (a 401 / revoked or expired OAuth token, an organisation that disabled it or the member
 * removed from it, 「Please run /login」)? Structured signals first — the SDK's assistant
 * error kind, the provider's authentication error, a 401 exit — then the CLI's own words.
 * A usage limit, an overload, a billing problem or a policy refusal is not one.
 */
export function isClaudeLoginRejected(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false
  const value = error as { name?: unknown; errorKind?: unknown; statusCode?: unknown; message?: unknown; data?: { exitCode?: unknown; stderr?: unknown; errorKind?: unknown } }
  const kind = value.errorKind ?? value.data?.errorKind
  if (kind === 'authentication_failed' || kind === 'oauth_org_not_allowed') return true
  if (typeof kind === 'string' && NOT_SIGN_IN_KINDS.has(kind)) return false
  if (value.statusCode === 401 || value.data?.exitCode === 401) return true
  // ai-sdk-provider-claude-code makes a LoadAPIKeyError of any message with 「/login」 in it (a 429 too) and drops the
  // SDK's kind, so its name proves nothing: the words below decide.
  // The message and the stderr tail are one failure: a status in either decides for both.
  const text = [value.message, value.data?.stderr].filter((t): t is string => typeof t === 'string').join('\n')
  if (REFUSAL_RE.test(text)) return false
  // An API status other than 401 is another failure, whatever hint follows it; a 403 counts only when it is about
  // OAuth, membership or a disabled organisation (a model the organisation lacks is not a sign-in).
  const status = /API Error: (\d{3})\b/.exec(text)?.[1]
  if (status === '403') return FORBIDDEN_LOGIN_RE.test(text)
  if (status && status !== '401') return false
  return REJECTED_LOGIN_RES.some(re => re.test(text))
}

// The SDK's other assistant error kinds that say plainly the login is not the problem.
const NOT_SIGN_IN_KINDS = new Set(['rate_limit', 'overloaded', 'billing_error', 'model_not_found', 'server_error', 'max_output_tokens', 'invalid_request'])

// The CLI's wording for a login Anthropic refuses (2.1.x): matched loosely on the stable parts.
const REJECTED_LOGIN_RES: readonly RegExp[] = [
  /please run \/login/i,
  /\bnot logged in\b/i,
  /invalid api key/i,
  /oauth token (?:has )?(?:been )?(?:revoked|expired)/i,
  /\boauth_org_not_allowed\b/i,
  /oauth authentication is (?:currently )?not allowed for this organi[sz]ation/i,
  /\bauthentication_error\b/,
  /invalid bearer token/i,
  /API Error: 401\b/,
  // The provider's own words when the CLI's failure said nothing more (its authentication error).
  /Claude Code SDK is properly authenticated/,
  /organi[sz]ation (?:has been|is) disabled/i,
]
const FORBIDDEN_LOGIN_RE = /oauth|not a member of|organi[sz]ation (?:has been |is )?disabled/i
// The usage-policy refusal is its own failure (isClaudeSafetyRefusal), never a sign-in.
const REFUSAL_RE = /anthropic\.com\/legal\/aup/i

/** A notice for an account that is not the company's kind; never blocks the chat. */
export function claudeAccountNotice(signIn: ClaudeSignIn | undefined): string | undefined {
  if (signIn?.state !== 'signed-in' || signIn.account !== 'personal') return undefined
  return '個人の Claude のアカウントでログインしているようです。会社の仕事には、会社から渡された Team のアカウントを使ってください。'
}
