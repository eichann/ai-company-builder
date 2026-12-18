// The Google connection as the app sees it (.claude/rules/google-connector.md):
// what main answers the renderer, the plain-Japanese words for the member's
// state, and which sign-in page main may open. Pure: used by main (the server
// client) and the renderer. Nothing here ever holds a token: the app has none.
import { GOOGLE_AUTHORIZE_HOST, GOOGLE_AUTHORIZE_PATH, type GoogleFeature } from '../../shared/core/google'
import type { GoogleGrantStatus, GoogleUnavailableReason, MyGoogle, MyGoogleRelay } from '../../shared/types/google'
import { GOOGLE_RELAY_SERVICE_FEATURE, type GoogleRelayService } from '../../shared/core/google-relay'

export type { GoogleFeature } from '../../shared/core/google'
export type { GoogleGrantStatus, GoogleRelayRecord, GoogleUnavailableReason, MyGoogle, MyGoogleRelay } from '../../shared/types/google'
export { googleRelayRecordWords } from '../../shared/core/google-relay'
export type { GoogleRelayService } from '../../shared/core/google-relay'

/** What main answers the renderer: the member's view, or why not (built from status codes only). */
export type GoogleStatusResult =
  | { success: true; data: MyGoogle }
  | { success: false; offline: boolean; error: string }

/** 「Google で許可」: main opened the sign-in page in the browser (the URL itself stays in main). */
export type GoogleConnectResult =
  | { success: true }
  | { success: false; offline: boolean; error: string }

export const GOOGLE_OFFLINE_TEXT = 'サーバーに接続できませんでした。時間をおいてもう一度お試しください。'

/** What each feature lets ACB do, in the member's words. */
export const GOOGLE_FEATURE_LABEL: Record<GoogleFeature, string> = {
  minutes: '予定と議事録を読む',
  mail: 'メールを送る',
  drive: 'Drive で選んだものを読む・置く',
  inbox: '受信を読む',
  sheets: 'スプレッドシートを中継で使う',
  inbox_archive: '済んだメールを Gmail でもアーカイブする',
  documents: 'ドキュメントを中継で使う',
}

export const GOOGLE_UNAVAILABLE_TEXT: Record<GoogleUnavailableReason, string> = {
  'not-configured': '管理者がまだ Google をつないでいません。',
  off: '管理者が Google を止めています。',
  'vault-off': 'サーバーの準備ができていないため使えません。管理者に確かめてください。',
  'operator-stopped': 'いまは Google を使えません（運用担当者が止めています）。',
}

export const GOOGLE_GRANT_STATUS_TEXT: Partial<Record<GoogleGrantStatus, string>> = {
  stopped: '管理者がこの許可を止めました。もう一度「Google で許可」を押すと使えます。',
  revoked: 'Google 側で許可が取り消されました。もう一度「Google で許可」を押してください。',
}

export const GOOGLE_OPENED_TEXT = 'ブラウザで Google の画面を開きました。許可したらこの画面に戻ってください。'
export const GOOGLE_PRACTICE_TEXT = '練習用の Google につながっています'

/**
 * The words for a refused request. Built only from the status and the
 * server's codes — never from its error text.
 */
export function googleErrorText(status: number, body: unknown): string {
  const b = (body && typeof body === 'object' ? body : {}) as { code?: unknown; reason?: unknown }
  if (b.code === 'GOOGLE_UNAVAILABLE') {
    return typeof b.reason === 'string' && b.reason in GOOGLE_UNAVAILABLE_TEXT
      ? GOOGLE_UNAVAILABLE_TEXT[b.reason as GoogleUnavailableReason]
      : 'いまは Google とつなげません。管理者に確かめてください。'
  }
  if (b.code === 'GOOGLE_FEATURE_COMPANY_OFF') return 'この機能は会社で使っていません。管理者に確かめてください。'
  if (status === 401) return 'サインインし直してから、もう一度お試しください。'
  if (status === 404) return 'このサーバーは Google との連携にまだ対応していません。'
  return `うまくいきませんでした（サーバーの応答 ${status}）。`
}

/**
 * The only pages main opens for 「Google で許可」: Google's sign-in page over
 * https, or (staging) the practice Google on this machine.
 */
export function isGoogleSignInUrl(url: unknown): url is string {
  if (typeof url !== 'string') return false
  let u: URL
  try { u = new URL(url) } catch { return false }
  if (u.pathname !== GOOGLE_AUTHORIZE_PATH || u.username || u.password) return false
  if (u.protocol === 'https:') return u.hostname === GOOGLE_AUTHORIZE_HOST && u.port === ''
  return u.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname)
}

/** A grant from before the Docs API: reading works, without Gemini's notes. */
export const GOOGLE_RENEW_MINUTES_TEXT = 'Google の許可をし直すと、会議のメモも読め、返事で決まった打ち合わせの日時をカレンダーに入れられるようになります'

/** What the section shows for the member's state. */
export interface GoogleSectionView {
  /** The account and what is allowed, when connected. */
  account: string | null
  allowed: string[]
  /** Why it cannot be used / why the old permission ended (one sentence), or null. */
  notice: string | null
  /** 「Google で許可」 asks for these (minutes first); null = no button. */
  connectFeatures: GoogleFeature[] | null
  /** 「メールを送る許可も足す」 when connected without mail. */
  canAddMail: boolean
  /** 「受信を読む許可も足す」 when connected without 受信を読む (asked only when the member wants it). */
  canAddInbox: boolean
  /** 「許可をし直す」: connected before the minutes' documents could be read by name (`MyGoogle.renew`). */
  canRenewMinutes: boolean
  canDisconnect: boolean
  domainHint: string | null
  /**
   * 「済んだメールを Gmail でもアーカイブする」 (owner decision 2026-11-05), only while the company offers it
   * and the member is connected: allow = ［許可する］ (Google's page), resume = ［オンにする］ (they only
   * turned it off: no new consent), on = ［やめる］. null: not shown.
   */
  archive: 'allow' | 'resume' | 'on' | null
  /**
   * 「Drive で選んだものを読む・置く」 (the member's own switch inside their grant, member-oauth.md), only while the company
   * offers Drive and the member is connected: allow = ［許可する］ (Google's page), resume = ［オンにする］ (they turned it off:
   * no new consent), on = ［オフにする］. null: not shown.
   */
  drive: 'allow' | 'resume' | 'on' | null
}

/** What the Drive card says (plain words). */
export const GOOGLE_DRIVE_TEXT = 'あなたが Google Drive で選んだファイル・フォルダだけを、AI が読んだり、そこに置いたりします（ほかのファイルは見ません）。やることにファイルをつなぐときにも使います。'
export const GOOGLE_DRIVE_OFF_TEXT = 'オフにすると、AI は Drive のファイルを読んだり置いたりしなくなり、カードの「Google Drive のファイルをつなぐ」も使えなくなります。Google での許可そのものは残ります。'

/** What the archive card says (plain words: no labels, scopes or permissions' names). */
export const GOOGLE_ARCHIVE_TEXT = 'ACB で来た連絡を「済んだ」「取り込まない」にしたときや、そこから作ったやることがすべて終わったときに、Gmail でもそのメールをアーカイブします（受信トレイから外すだけで、消したり送ったりはしません）。知らせの［元に戻す］で受信トレイに戻せます。'

/** 「やめる」 stops ACB using it; the permission itself stays with Google until 「許可をやめる」. */
export const GOOGLE_ARCHIVE_STOP_TEXT = '「やめる」と ACB は Gmail をアーカイブしなくなりますが、Google での許可そのものは残ります。許可ごと取り消すには上の「許可をやめる」を押してください（予定や議事録なども読めなくなります）。'

/** The company offers the feature (an older server without the list: as before, offered). */
const offered = (my: MyGoogle, f: GoogleFeature) => !my.companyFeatures || my.companyFeatures.includes(f)

/** The task card's ［Google Drive のファイルをつなぐ］ when the company has not set Drive up (no technical words). */
export const DRIVE_LINK_SETUP_TEXT = 'Google Drive のファイルをつなぐには、会社の管理者による準備が必要です。管理者に頼んでください。'
/** The member turned 「Drive で選んだものを読む・置く」 off: where to turn it back on. */
export const DRIVE_TURNED_OFF_TEXT = '「Drive で選んだものを読む・置く」をオフにしています。「設定」→「Google」でオンにすると使えます。'
/** Said before the first press, while the member has not allowed Drive yet (owner FB #27: the browser page came as a surprise). */
export const DRIVE_FIRST_USE_TEXT = '初めてのときは、ブラウザに Google の画面が出ます。あなたが選んだファイルだけを使う許可なので、「許可」を押してください。'

/**
 * Whether the card offers ［Google Drive のファイルをつなぐ］ (and a pasted link), from the member's
 * Google status: Google off or not set up for the company, or Drive not offered (the Picker not
 * registered) → not usable, with the note; not allowed yet → usable, with the first-use note.
 * Not known (still reading, offline, a refusal) → usable: the press itself tells what is wrong.
 */
export function driveLinkView(status: GoogleStatusResult | null): { usable: boolean; note: string | null } {
  if (!status || !status.success) return { usable: true, note: null }
  const my = status.data
  // Stopped by the service's operator or its server not ready: not the company admin's set-up (the app's usual words).
  if (!my.available && (my.reason === 'operator-stopped' || my.reason === 'vault-off')) return { usable: false, note: GOOGLE_UNAVAILABLE_TEXT[my.reason] }
  if (!my.available || !offered(my, 'drive')) return { usable: false, note: DRIVE_LINK_SETUP_TEXT }
  if (!my.connected || !my.features.includes('drive')) return { usable: true, note: DRIVE_FIRST_USE_TEXT }
  // The member turned it off themselves: the switch is in 設定 → Google (owner FB 2026-11-14).
  if ((my.featuresOff ?? []).includes('drive')) return { usable: false, note: DRIVE_TURNED_OFF_TEXT }
  return { usable: true, note: null }
}

export function googleSectionView(my: MyGoogle): GoogleSectionView {
  const unavailable = my.available ? null : GOOGLE_UNAVAILABLE_TEXT[my.reason ?? 'not-configured']
  const ended = !my.connected && my.status ? GOOGLE_GRANT_STATUS_TEXT[my.status] ?? null : null
  return {
    account: my.connected ? my.googleEmail : null,
    allowed: my.connected ? my.features.map(f => `${GOOGLE_FEATURE_LABEL[f]}${(my.featuresOff ?? []).includes(f) ? '（オフにしています）' : ''}`) : [],
    notice: unavailable ?? ended,
    connectFeatures: my.available && !my.connected ? ['minutes'] : null,
    canAddMail: my.available && my.connected && !my.features.includes('mail') && offered(my, 'mail'),
    canAddInbox: my.available && my.connected && !my.features.includes('inbox') && offered(my, 'inbox'),
    canRenewMinutes: my.available && my.connected && (my.renew ?? []).includes('minutes'),
    canDisconnect: my.connected || my.status !== null,
    domainHint: my.domain ? `会社の Google アカウント（@${my.domain}）で許可してください。` : null,
    archive: !my.available || !my.connected || !(my.offeredByName ?? []).includes('inbox_archive') ? null
      : !my.features.includes('inbox_archive') ? 'allow'
        : (my.featuresOff ?? []).includes('inbox_archive') ? 'resume' : 'on',
    drive: !my.available || !my.connected || !offered(my, 'drive') ? null
      : !my.features.includes('drive') ? 'allow'
        : (my.featuresOff ?? []).includes('drive') ? 'resume' : 'on',
  }
}

// ---------------------------------------------------------------------------
// 「スプレッドシート（ドキュメント）を中継で使う」 (google-connector.md "The relay").

/** The relay as main answers the renderer: the member's view, or why not (built from status codes only). */
export type GoogleRelayResult =
  | { success: true; data: MyGoogleRelay }
  | { success: false; offline: boolean; error: string }

/** Said on the card while the company has not turned that relay on (Google itself is usable). */
export const GOOGLE_RELAY_COMPANY_OFF_TEXT = '会社でまだオンになっていません。使うときは管理者に頼んでください。'

/** What the card shows, or null when Google is not usable for the company at all (no card). */
export interface GoogleRelayCardView {
  /**
   * allow: ［許可する］ opens Google's page (a consent); resume: ［許可する］ turns it back on (no consent: the permission is kept);
   * allowed: ［やめる］; companyOff: no button, only `GOOGLE_RELAY_COMPANY_OFF_TEXT` (the server would refuse the consent).
   */
  state: 'allow' | 'resume' | 'allowed' | 'companyOff'
  /** 「今日 37回 ／ 上限 500回」 */
  usage: string
  /** Why scripts cannot reach a sheet / Doc now although the member allowed it (an admin's stop), or null. */
  notice: string | null
}

/**
 * One relay service's card (`sheets` 「スプレッドシートを中継で使う」, `docs` 「ドキュメントを中継で使う」). Null — no card — when Google
 * is not usable for the company (`available` false: not set up, off, the vault off, the operator's stop) or the server does not
 * know the service; a service the company has not turned on yet is `companyOff` (owner FB #44: say why, not hide it).
 */
export function googleRelayCardView(r: MyGoogleRelay, service: GoogleRelayService = 'sheets'): GoogleRelayCardView | null {
  const one = r.services.find(s => s.service === service)
  if (!r.available || !one) return null
  if (!one.offered) return { state: 'companyOff', usage: `今日 ${r.usedToday}回 ／ 上限 ${r.capPerDay}回`, notice: GOOGLE_RELAY_COMPANY_OFF_TEXT }
  const state = one.allowed ? 'allowed' : one.turnedOff ? 'resume' : 'allow'
  const thing = service === 'docs' ? 'ドキュメント' : '表'
  const notice = !one.allowed ? null
    : r.stopped === 'company' ? `管理者が、いま全員の Google の中継を止めています。スクリプトは${thing}に届きません（許可はそのまま残っています）。`
      : r.stopped === 'member' ? `管理者が、いまあなたの Google の中継を止めています。スクリプトは${thing}に届きません（許可はそのまま残っています）。` : null
  return { state, usage: `今日 ${r.usedToday}回 ／ 上限 ${r.capPerDay}回`, notice }
}

/**
 * The chat's card when a script hit 「Google の許可が要ります」 (B3, `[ACB_GOOGLE_GRANT:<service>]`): what to say and whether
 * Settings → Google is worth offering, from the member's relay view now (the marker is only a hint: the permission may have been
 * given since, or only an admin can help). `null` view = the server could not be asked: offer the settings anyway.
 */
export function googleGrantCardWords(r: MyGoogleRelay | null, service: GoogleRelayService): { title: string; text: string; offer: boolean } {
  const label = GOOGLE_FEATURE_LABEL[GOOGLE_RELAY_SERVICE_FEATURE[service]]
  const title = `Google の「${label}」の許可が要ります`
  const ask = 'AI にもう一度頼んでください。'
  if (!r) return { title, text: `設定 → Google で「${label}」の［許可する］を押してから、${ask}`, offer: true }
  const view = googleRelayCardView(r, service)
  if (!view) return { title, text: r.reason ? GOOGLE_UNAVAILABLE_TEXT[r.reason] : '今はこの会社で Google を使えません。管理者に確かめてください。', offer: false }
  if (view.state === 'companyOff' || view.notice) return { title, text: view.notice ?? GOOGLE_RELAY_COMPANY_OFF_TEXT, offer: false }
  if (view.state === 'allowed') return { title: `「${label}」は許可済みです`, text: ask, offer: true }
  return { title, text: `設定 → Google で「${label}」の［許可する］を押してから、${ask}`, offer: true }
}
