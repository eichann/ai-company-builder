/**
 * 「クラウドで動かす」 (settings): the member connects their own AI subscription to their own cloud runner, so a 任せた仕事 can
 * run while their PC is closed. The server hands a one-time page of the runner (`POST /me/cloud-runner/connect`, 15 minutes);
 * main opens it in the browser itself, so its one-time pass never reaches the renderer. The login is typed on the runner's
 * page and stays there — ACB (server and app) never sees it. The screen reads only whether it is connected
 * (`GET /me/cloud-runner`). ［つながりを切る］ (`DELETE /me/cloud-runner`): the login is removed from the runner, said as done
 * only once the runner confirmed it.
 *
 * Pure: main, the renderer and tests use it.
 */

/** What the server answers of the member's runner (server/src/ports/cloud-runner.ts `CloudRunnerConnectionView`). */
export type MyCloudRunner =
  | { setUp: false }
  | { setUp: true; connected: boolean; cli: string | null; expiresAt: string | null; quotaWaitUntil: string | null; lastRunAt: string | null; /** One the member disconnected is not confirmed as removed yet. */ removing: boolean }

export type CloudRunnerStatusResult =
  | { success: true; data: MyCloudRunner }
  /** `unanswered`: the company's server answered, the cloud did not: the member may still disconnect. */
  | { success: false; offline: boolean; error: string; unanswered?: boolean }

/** ［つながりを切る］. `removed`: the login is gone (the cloud confirmed); false: not yet, the server goes on asking. */
export type CloudRunnerDisconnectResult =
  | { success: true; removed: boolean }
  | { success: false; offline: boolean; error: string }

/** ［クラウドに自分の契約をつなぐ］: main opened the runner's page in the browser (the URL itself stays in main). */
export type CloudRunnerConnectResult =
  | { success: true }
  | { success: false; offline: boolean; error: string }

export const CLOUD_RUNNER_OFFLINE_TEXT = 'サーバーに接続できませんでした。時間をおいてもう一度お試しください。'
export const CLOUD_RUNNER_OPENED_TEXT = 'ブラウザでクラウドの画面を開きました。そこで契約をつないだら、この画面に戻ってください。'
/** The one line of why: the login goes to the cloud's page, never to ACB. */
export const CLOUD_RUNNER_WHY_TEXT = 'PCを閉じていても AI がクラウドで仕事を進められるよう、あなたの AI の契約をつなぎます（会社がクラウドで動かすことを許していれば使われます）。契約のログインはクラウドの画面に入れ、ACB には残りません。'

/** ［つながりを切る］ and what it says before it is pressed. */
export const CLOUD_RUNNER_DISCONNECT = {
  button: 'つながりを切る',
  title: 'クラウドのつながりを切りますか？',
  message: 'クラウドに入れた、あなたの AI の契約のログインを消します。いまクラウドで進んでいる仕事は止まり、新しい仕事も始まりません。これまでにできたものは残ります。任せた仕事は、もう一度つなぐとまた始まります。もう要らない仕事は、先に［止める］で終わりにしてください。',
  cancel: 'やめる',
  removed: 'つながりを切り、クラウドに入れたログインを消しました。',
  notYet: 'つながりを切りました。新しい仕事は、もうクラウドでは始まりません。ログインは、クラウドに届かないため、まだ消えたと確かめられていません。あとで自動で消しにいきます。',
  serverOld: 'この会社のサーバーでは、まだここから切れません（サーバーの更新が必要です）。',
} as const

/** The runner's names of a subscription, as the member reads them. */
const CLI_LABEL: Readonly<Record<string, string>> = { claude: 'Claude', codex: 'Codex' }

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const strOrNull = (v: unknown): v is string | null => v === null || typeof v === 'string'

/** The server's answer, checked (null: not one). */
export function readMyCloudRunner(v: unknown): MyCloudRunner | null {
  if (!isObject(v)) return null
  if (v.setUp === false) return { setUp: false }
  if (v.setUp !== true || typeof v.connected !== 'boolean') return null
  if (![v.cli, v.expiresAt, v.quotaWaitUntil, v.lastRunAt].every(strOrNull)) return null
  return { setUp: true, connected: v.connected, cli: v.cli as string | null, expiresAt: v.expiresAt as string | null, quotaWaitUntil: v.quotaWaitUntil as string | null, lastRunAt: v.lastRunAt as string | null, removing: v.removing === true }
}

/**
 * Only the runner's connect page is opened: https (http only on this machine, for a runner tried locally), no name or
 * password in it, its path ending in `/connect`. Anything else the server might name is never opened.
 */
export function isCloudRunnerConnectUrl(url: unknown): url is string {
  if (typeof url !== 'string' || url.length > 4000) return false
  let u: URL
  try { u = new URL(url) } catch { return false }
  // The runner's page and its one-time pass in the fragment (never sent to a server): nothing else, no query. The runner's
  // own address is the company server's setting, which the app does not know; the server (the member's session) names it.
  if (u.username || u.password || u.search || !/\/connect$/.test(u.pathname) || !/^#t=[A-Za-z0-9._~-]{20,}$/.test(u.hash)) return false
  if (u.protocol === 'https:') return true
  return u.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname)
}

/** A refusal in the member's words, from the status and the code only (never the server's text). */
export function cloudRunnerErrorText(status: number, body: unknown): string {
  const code = isObject(body) ? body.code : undefined
  if (code === 'CLOUD_NOT_SET_UP') return 'この会社では、まだクラウドで動かせません。管理者に相談してください。'
  if (code === 'AI_STOPPED') return '管理者が AI の動きを止めています。再開されるまで使えません。'
  if (code === 'RUNNER_NOT_ANSWERED') return 'いまは確かめられませんでした。少し待ってから開き直してください。'
  if (status === 404) return 'この会社のサーバーでは、まだクラウドで動かせません（サーバーの更新が必要です）。'
  return `うまくいきませんでした（サーバーの応答 ${status}）。`
}

const dayTime = (iso: string | null): string | null => {
  if (!iso) return null
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? null : d.toLocaleString('ja-JP', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })
}

/** What the section shows. `connectLabel` null: no button (not set up on this server). */
export interface CloudRunnerSectionView {
  state: string
  details: string[]
  connectLabel: string | null
  canDisconnect: boolean
}

export function cloudRunnerSectionView(data: MyCloudRunner, nowMs: number): CloudRunnerSectionView {
  if (!data.setUp) return { state: 'この会社では、まだクラウドで動かせません。', details: [], connectLabel: null, canDisconnect: false }
  const which = data.cli ? CLI_LABEL[data.cli] ?? null : null
  const expiresMs = data.expiresAt ? Date.parse(data.expiresAt) : NaN
  const details: string[] = []
  if (data.connected) {
    if (Number.isFinite(expiresMs)) details.push(expiresMs <= nowMs ? '契約のつながりの期限が切れています。もう一度つないでください。' : `つながりの期限：${dayTime(data.expiresAt)}`)
    const quota = data.quotaWaitUntil ? Date.parse(data.quotaWaitUntil) : NaN
    if (Number.isFinite(quota) && quota > nowMs) details.push(`使える量を使い切っています（${dayTime(data.quotaWaitUntil)}ごろ戻ります）。`)
    const last = dayTime(data.lastRunAt)
    if (last) details.push(`最後にクラウドで動いた時：${last}`)
  }
  if (data.removing) details.push('前のログインは、まだ消えたと確かめられていません。確かめられるまで、自動で消しにいきます。')
  return {
    state: data.connected ? `${which ? `${which} の` : ''}契約がつながっています。` : data.removing ? 'つながりを切りました。新しい仕事は、クラウドでは始まりません。' : 'まだつないでいません。',
    details,
    connectLabel: data.connected ? 'つなぎ直す' : 'クラウドに自分の契約をつなぐ',
    canDisconnect: data.connected,
  }
}
