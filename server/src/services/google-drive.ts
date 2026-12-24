/**
 * Google Drive through the Google connection (`.claude/rules/google-drive.md`).
 * Part of the Google connector's module (with google-client.ts,
 * google-connector.ts, google-meetings.ts): Drive is a connection, never a
 * core role (owner, 2026-11-01), so nothing outside the connector names it.
 *
 * Least privilege: `drive.file` only — Google itself lets ACB open just the
 * files a person picked with Google Picker or ACB created. On top of that,
 * ACB keeps the person's picks (`google_drive_picks`) and reads or writes into
 * nothing else: the AI can read a file or put into a folder only after the
 * member chose it in Google Picker.
 *
 * - The Picker's token: a fresh access token with exactly `drive.file`
 *   (google-client.ts `pickerToken`), the admin's Picker API key and app id,
 *   handed once to the Picker page in the member's browser that holds a
 *   one-time pick ticket the member's app asked for with its session
 *   (`startPick` → `pageConfig` → `pageResult`; Google Picker needs a
 *   signed-in browser, so it is not shown inside the app). Never to a record
 *   token, never stored or logged; the ticket is stored as its sha256.
 * - Picks (a pick ticket's result, `pageResult`): every id is opened with Google first (drive.file
 *   answers only for files picked through the Picker for this app); a folder
 *   must be a folder the member can add to, a file one ACB can read. A view pick
 *   (one video to play) is kept apart from them. `POST …/picks` fails closed.
 * - Reading (`read`, record token): a picked file only; Docs / Slides / Sheets
 *   exported as text, a text file as is, a PDF as bytes (the app saves it
 *   under `.personal/`). Marked as outside text; never stored or logged.
 * - Putting (`put`, act token): PDF or HTML only (content checked, ≤ 10 MB),
 *   into a picked folder that nobody outside the company can see (putting into
 *   a folder shared outside is sending outside: a person's act, not the AI's).
 *   The receipt is written before the upload; one per request key (the same
 *   put is never sent twice); the upload is never retried; a lost answer is
 *   `unknown` and looked up by the put's id (Drive `appProperties.acbPutId`),
 *   never re-sent. Returns Drive's link and revision id.
 */
import { GOOGLE_SCOPE, googleCompanyFeatureOn } from '../../shared/core/google'
import {
  checkDriveFileName, checkDrivePutContent, DRIVE_DOC_MIME, DRIVE_OVERWRITE_CONFIRM_TTL_MS, DRIVE_DOC_REFUSED_OUTSIDE, drivePickableFor, drivePickRefusedText, driveFolderSharingText, isDrivePickPurpose, type DriveFolderSharing, type DrivePickPurpose, type DrivePickRefusedWhy, DRIVE_FOLDER_MIME, DRIVE_PICK_MAX_FILES, DRIVE_PICK_SAVING_GRACE_MS, DRIVE_PICK_TICKET_KEPT_AFTER_MS, DRIVE_PICK_TICKETS_OPEN_MAX, DRIVE_PICK_TICKET_TTL_MS, DRIVE_PICK_TTL_MS, DRIVE_VIEW_MIMES, DRIVE_VIEW_PICK_TTL_MS, drivePreselectIds, isDriveViewMime, isDrivePickTicket, DRIVE_PICKABLE_MIMES, DRIVE_PUT_MAX_BYTES, DRIVE_READ_AS,
  DRIVE_ATTACH_EXPORT, driveAttachHow, DRIVE_READ_PDF_MAX_BYTES, DRIVE_READ_TEXT_MAX, DRIVE_TEXT_FOOTER, DRIVE_TEXT_HEADER, driveAudience, driveAudienceUnion, type DriveAudience, driveDocFetchesOutside, driveFolderReachesOutside, drivePutForm, driveRevisionOf, isDriveId, isDrivePickMode,
  type DrivePermissionLike,
} from '../../shared/core/google-drive'
import { mayHaveLeft, sendOutcomeOf, storedWriteOutcome, WriteEffect } from '../../shared/core/send-outcome'
import { AI_STOPPED_WORDS, aiStopCovers } from '../../shared/core/agent-stop'
import { INSTRUCTION_LIKE_WORDS } from '../../shared/core/instruction-like'
import { neutralizeOutsideText, outsideTextFlags } from '../../shared/core/outside-text'
import type { AgentStopPolicy } from '../../shared/types/agent-stop'
import { ATTACH_LIMITS, attachFileName, attachMimeType } from '../../shared/core/attach-limits'
import type { DriveAiStatus, DriveAttachCopy, DriveOverwriteConfirmation, DriveOverwriteDecision, DriveTrustedFolder, DriveOwnFile, DriveOwnFiles, DrivePick, DrivePickerPageConfig, DrivePickTicketStarted, DrivePickTicketState, DrivePicksResult, DrivePutAnswer, DrivePutView, DriveReadAnswer, DriveUpdatableFile } from '../../shared/types/google-drive'
import type { Clock, IdGenerator, MonotonicWait } from '../ports/clock'
import type { CompanyDataSource } from '../ports/company-data'
import type { DriveConfirmAudience, DriveDocBaseline, DriveOverwriteConfirmationRow, DrivePickRow, DrivePutRow, DriveViewPickRow, GoogleDriveRepository, PickTicketDirectory } from '../ports/google-drive'
import type { Member } from './access'
import type { GoogleClient, GoogleRequest, GoogleResult } from './google-client'
import { cleanExportText } from './google-meetings'
import { ok, refuse, type Outcome, type Refusal } from './outcome'
import { recordReader } from './record-access'
import { actorGone, credentialGone } from './record-engine/types'
import { logCode, safeLog, type SafeLog, logId, type LogSafeText } from '../lib/error-log'

export interface GoogleDriveDeps {
  companyData: CompanyDataSource
  google: Pick<GoogleClient, 'request' | 'pickerToken'>
  clock: Clock
  ids: IdGenerator
  /** The operator's stop file names `google` or `*`. */
  operatorStopped(): Promise<boolean>
  vaultEnabled(): boolean
  /** Where the Picker page loads Google's script from (https://apis.google.com, or the practice Google's origin). */
  pickerScriptOrigin: string
  /** The waits of a Google document's baseline (read per use; `lib/config.ts` `driveDocTiming`). */
  docTiming?: () => DriveDocTiming
  /** The clock those waits run on (monotonic: never the server clock port, which a setting of the system's time moves). */
  wait: MonotonicWait
  /** Where the document checks' diagnostics go (default: console); never a file id, name, text or token. */
  log?: Pick<SafeLog, 'warn'>
  /** sha256 of bytes, lower-case hex (composition: node's crypto). */
  sha256(bytes: Uint8Array): string
  /** The membership now (a pick ticket's member must still be one when the page uses it). */
  memberOf(companyId: string, userId: string): Member | null
  /** Which company a pick ticket (by its sha256) belongs to: the control plane's lookup. */
  pickTickets: PickTicketDirectory
  /**
   * The execution run's fence at the write (services/ai-runs.ts `writeFence`): asked for the AI's put inside a run
   * right before each outside write leaves (`beforeSend`), so a stop or a re-claim during the folder / sharing
   * lookups sends nothing. Absent → not asked.
   */
  runFence?: (member: Member, run: { id: string; generation: number }) => Refusal | null
  /**
   * The emergency stop in force for the member (the company's and their own, merged: `agentStops.policyFor`), judged by
   * `aiStopCovers`: path `drive-put` (the whole AI, 書き込み, Web or 外部の MCP) for the AI's put, before anything and again
   * right before each write leaves (`beforeSend`), a consultation's and a run's alike; path `drive-read` (the whole AI,
   * Web or 外部の MCP) for its read of a file and its lookup of a put, before Google is asked.
   */
  aiStops(who: { companyId: string; userId: string }): AgentStopPolicy
}

/**
 * A picked file checked for linking it to a record (records.md "Drive and PC file links"): its revision when linked, its name as picked, its type and the sha256 of the content ACB
 * read (export or download, as `read` does; null when it could not be read). Nothing of it is logged.
 */
export interface DriveLinkableFile {
  fileId: string
  revisionId: string | null
  name: string
  mimeType: string | null
  sha256: string | null
}

/**
 * A scheduled job's run (jobs.md "A deliverable place outside"): the one folder its responsible person chose, and
 * whether a run is one of the same job's (an update may name only a file a run of this job made).
 */
export interface DriveJobScope {
  folderId: string
  sameJob(runId: string): boolean
}

/**
 * A view pick the member's own player may use now (google-drive.md "Viewing a video"): the video's id, its name and type
 * as Google gave them when picked, and until when it lasts (renewed by this very use).
 */
export interface DriveViewUse {
  fileId: string
  name: string
  mimeType: string
  expiresAt: string
  /** The grant this use was checked against (internal, never answered): the bytes are asked only under it (`streamMedia`). */
  grantId: string
}

/** Who puts a file: the member's AI (record token) or the member. */
export interface DriveActor {
  kind: 'ai' | 'person'
  conversationId: string | null
  runId: string | null
  /** The run's generation the AI's token is bound to (from the token): with it the run is fenced before the upload. */
  runGeneration?: number | null
  /** For the AI: its token still holds now (`ActorInput.held`); asked right before every write leaves, a consultation's too. */
  held?: () => boolean
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const str = (v: unknown): string | null => (typeof v === 'string' ? v : null)
/** A person's name as Google gave it, for the member's own card only: plain, short; else null. */
const displayName = (v: unknown): string | null => {
  if (typeof v !== 'string') return null
  // eslint-disable-next-line no-control-regex
  const n = v.replace(/[\u0000-\u001f\u007f]/g, '').trim().normalize('NFC')
  return n === '' ? null : n.slice(0, 60)
}
const REQUEST_KEY_RE = /^[A-Za-z0-9_.:-]{8,100}$/
const SHA256_RE = /^[0-9a-f]{64}$/
const TRUNCATED = '\n【長いため、ここから先は省きました】'
const PICKS_LISTED = 20
const OWN_FILES_LISTED = 30
/** The AI's status lists at most this many files its member's puts made (one per file, newest first; `putsMore` says there are more). */
const PUT_FILES_LISTED = 50
const PERMISSION_PAGES = 5

const STOPPED = 'この会社では、いま Google につなげません（止められているか、まだ設定されていません）。'
const PICKER_NOT_CONFIGURED = '管理者が Google Drive のファイル選び（Picker）をまだ設定していません。管理者に「つなぎ先」→「Google」の設定を頼んでください。'
const FEATURE_OFF = '「Drive で選んだものを読む・置く」をオフにしています。アプリの「設定」→「Google」の「Drive で選んだものを読む・置く」で［オンにする］を押してください。'
const GOOGLE_UNAVAILABLE_TEXT = 'Google Drive とやりとりできませんでした。少し待ってからもう一度お試しください。'
/**
 * A put's checks before anything is sent, when Google was busy (rate-limited, or 5xx after the read retries): said as
 * temporary — never 「本人が置いてください」 — and as a 4xx, because the app turns every 5xx into a generic sentence. Nothing is
 * put; the guard behind each stays (the sharing still unread → the AI does not put).
 */
const BUSY_FOLDER_SHARING = refuse('conflict', 'Google が混み合っていて、フォルダを見られる人を確かめられませんでした。少し待ってからもう一度置いてください。', { code: 'DRIVE_FOLDER_SHARING_BUSY' })
const BUSY_FILE_SHARING = refuse('conflict', 'Google が混み合っていて、このファイルを見られる人を確かめられませんでした。少し待ってからもう一度上書きしてください。', { code: 'DRIVE_FILE_SHARING_BUSY' })
const BUSY_DRIVE = refuse('conflict', 'Google が混み合っていて、Google Drive を確かめられませんでした。少し待ってからもう一度置いてください。', { code: 'DRIVE_GOOGLE_BUSY' })
/** Google answered "slow down" or failed on its side, after the retries a read gets: worth asking again soon. */
function googleBusy(r: GoogleResult | DrivePermissionLike[] | null): boolean {
  return r !== null && !Array.isArray(r) && !r.ok && (r.kind === 'rate-limited' || r.kind === 'server-error')
}
const APP_UPDATE_NEEDED = 'Google Drive のファイル選びは、新しいアプリで使えます（ブラウザで選ぶ形になりました）。アプリを新しくしてから、もう一度お試しください。'
/** A ticket a page can no longer use (unknown, another company's, expired, used, closed): one answer for all. */
const TICKET_GONE = refuse('gone', 'この画面は、もう使えません。アプリに戻って、もう一度 Google Drive から選び始めてください。', { code: 'PICK_TICKET_GONE' })
const TICKET_NOT_FOUND = refuse('not-found', 'この Google Drive の選び直しは見つかりません。', { code: 'PICK_TICKET_NOT_FOUND' })

/** The stored result of a picked ticket (written by this module), read back strictly. */
function pickedState(raw: string | null): DrivePickTicketState {
  try {
    const v = JSON.parse(raw ?? '') as unknown
    if (isObj(v) && Array.isArray(v.picks) && typeof v.refused === 'number') {
      return { state: 'picked', picks: v.picks as DrivePick[], refused: v.refused, ...(isObj(v.refusedWhy) ? { refusedWhy: v.refusedWhy as DrivePickRefusedWhy } : {}) }
    }
  } catch { /* fall through */ }
  return { state: 'failed', error: '選んだものを確かめられませんでした。' }
}

function failedError(raw: string | null): string {
  try {
    const v = JSON.parse(raw ?? '') as unknown
    if (isObj(v) && typeof v.error === 'string') return v.error
  } catch { /* fall through */ }
  return 'Google Drive のファイル選びを始められませんでした。'
}

const NO_CONSENT = 'Google Drive を使う許可がまだありません。アプリが Google の画面を開くので、メンバーに「許可」を押してもらってください（Drive は、メンバーが選んだファイルとフォルダだけを使います）。'

/** A Google call that did not give a usable answer → the member-facing refusal. */
const NAMED_ENTITIES: Record<string, string> = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'", nbsp: ' ' }
const codePoint = (n: number) => (Number.isInteger(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : '')
/**
 * HTML and JSON can spell words as escapes (`&#x3010;`, `\u0049gnore`): a copy with them decoded, for the
 * instruction-like flags only — the text handed to the AI stays as read. Null for any other type.
 */
function decodedForFlags(text: string, mimeType: string): string | null {
  if (mimeType === 'text/html') {
    return text
      .replace(/&#x([0-9a-f]{1,6});?/gi, (_, h: string) => codePoint(parseInt(h, 16)))
      .replace(/&#(\d{1,7});?/g, (_, d: string) => codePoint(Number(d)))
      .replace(/&(lt|gt|amp|quot|apos|nbsp);/gi, (_, n: string) => NAMED_ENTITIES[n.toLowerCase()] ?? '')
  }
  if (mimeType === 'application/json') return text.replace(/\\u([0-9a-fA-F]{4})/g, (_, h: string) => String.fromCharCode(parseInt(h, 16)))
  return null
}

function googleRefusal(r: Extract<GoogleResult, { ok: false }>, noAccess: string): Outcome<never> {
  if (r.kind === 'not-sent') {
    if (['no-grant', 'grant-revoked', 'grant-stopped', 'scope-not-granted', 'token-refused'].includes(r.reason)) {
      return refuse('conflict', NO_CONSENT, { code: 'GOOGLE_CONSENT_NEEDED', needsGoogleConsent: 'drive' })
    }
    if (r.reason === 'feature-off') {
      return refuse('conflict', FEATURE_OFF, { code: 'GOOGLE_FEATURE_OFF', feature: 'drive' })
    }
    if (['operator-stopped', 'not-configured', 'off', 'vault-off', 'not-member', 'practice-real-secret'].includes(r.reason)) {
      return refuse('forbidden', STOPPED, { code: 'GOOGLE_STOPPED' })
    }
  }
  if (r.kind === 'refused' && (r.status === 403 || r.status === 404)) return refuse('forbidden', noAccess, { code: 'DRIVE_NO_ACCESS' })
  return refuse('unavailable', 'Google Drive とやりとりできませんでした。少し待ってからもう一度お試しください。', { code: 'GOOGLE_UNAVAILABLE' })
}

/** Google refused this member the file (no usable permission of theirs, not shared with them, gone): not a passing fault. */
function driveRefusedToMember(r: Extract<GoogleResult, { ok: false }>): boolean {
  if (r.kind === 'refused') return r.status === 401 || r.status === 403 || r.status === 404
  return r.kind === 'not-sent' && ['no-grant', 'grant-revoked', 'grant-stopped', 'scope-not-granted', 'token-refused', 'feature-off', 'not-member'].includes(r.reason)
}

function pickView(p: DrivePickRow): DrivePick {
  return { id: p.fileId, kind: p.kind, name: p.name, mimeType: p.mimeType, pickedAt: p.pickedAt, expiresAt: p.expiresAt }
}

function putView(p: DrivePutRow): DrivePutView {
  return {
    id: p.id, state: p.state, name: p.name, mimeType: p.mimeType, bytes: p.bytes, sha256: p.sha256, folderId: p.folderId, folderName: p.folderName,
    fileId: p.fileId, revisionId: p.revisionId, link: p.link, createdAt: p.createdAt, finishedAt: p.finishedAt, reason: p.reason, skills: p.skills,
    updatedFileId: p.updatedFileId,
  }
}

/** Drive's multipart upload body: the metadata as JSON, then the file. */
function multipart(boundaryId: string, metadata: unknown, mimeType: string, bytes: Uint8Array): { contentType: string; bytes: Uint8Array } {
  // The file is PDF / HTML checked before; a boundary of the put's own id plus a fixed tail is not in it in practice.
  const boundary = `acb-boundary-${boundaryId}-7f3c9e`
  const head = new TextEncoder().encode(
    `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(metadata)}\r\n--${boundary}\r\nContent-Type: ${mimeType}\r\n\r\n`)
  const tail = new TextEncoder().encode(`\r\n--${boundary}--\r\n`)
  const out = new Uint8Array(head.byteLength + bytes.byteLength + tail.byteLength)
  out.set(head, 0)
  out.set(bytes, head.byteLength)
  out.set(tail, head.byteLength + bytes.byteLength)
  return { contentType: `multipart/related; boundary=${boundary}`, bytes: out }
}

/** A time Google answered, as it may appear in a log line: only an RFC 3339 UTC timestamp, else a fixed word. */
function logStamp(v: string | null): LogSafeText {
  if (v === null) return logCode('unread')
  return isLogStamp(v) ? logId(v) : logCode('unusual')
}
const isLogStamp = (v: string) => /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,9})?Z$/.test(v)

/**
 * How long after the upload answer a new Google document's times may lie (google-drive.md "A Google document's own
 * changes"; real Google, 2026-11-12: ~4 s for the file, ~3 s for its one revision): the observation's longest budget
 * (`ACB_DRIVE_DOC_BUDGET_MS`, at most 25 s) and a little more for the two clocks — no longer, so an edit merged into the
 * member's revision can only come from those seconds.
 */
const DOC_BASELINE_WINDOW_MS = 30_000
/** At most this many reads of the revisions and the file while the observation waits for them to settle. */
const DOC_BASELINE_MAX_READS = 12

/** The waits around a Google document's baseline (ms; google-drive.md "A Google document's own changes"). */
export interface DriveDocTiming {
  /** Between the two exports, and before an export's one retry. */
  settleMs: number
  /** After the upload answer, before the revisions and the file are first read (Drive's processing moved them ~3–4 s). */
  quietMs: number
  /** Between two reads that must agree. */
  gapMs: number
  /** After the upload answer, the observation gives up (`still-settling`). */
  budgetMs: number
}
export const DRIVE_DOC_TIMING_DEFAULTS: DriveDocTiming = { settleMs: 1500, quietMs: 8000, gapMs: 2000, budgetMs: 25_000 }

/** One revision of a Google document as `revisions.list` gives it (an id or a time Google left out is null). */
interface DocRevision {
  id: string | null
  at: string | null
  /** `lastModifyingUser.me`: the member's own account made it last (ACB writes with their token). */
  me: boolean
  /** `lastModifyingUser.displayName` (shown only to the member, on the card that asks before overwriting); null when Google left it out. */
  name: string | null
}

/** One comment on a Google document (`comments.list`): when it (or a reply) last changed, and who wrote it and its replies. */
interface DocComment {
  id: string
  at: string | null
  deleted: boolean
  resolved: boolean
  /** The comment and every reply were written by the member's own account. */
  mine: boolean
  /** Google's display names of the others who wrote it or a reply. */
  others: string[]
  /** What it says and the words it is on (for the AI's read; never logged), and its replies. */
  content: string
  quoted: string
  byMe: boolean
  replies: Array<{ content: string; byMe: boolean; deleted: boolean }>
}

/** At most this many comments, and this many characters each, go with a document's text to the AI. */
const READ_COMMENTS_MAX = 50
const READ_COMMENT_CHARS = 2000
/** A revision of the member's within this long of someone else's revision or comment may hold their merged edit. */
const MERGE_NEAR_MS = 5 * 60 * 1000
/** Roles that can change a file (Drive permissions): someone holding one may have typed into the member's revision. */
const EDIT_ROLES = new Set(['owner', 'organizer', 'fileOrganizer', 'writer'])

/**
 * A document's comments as plain text after its body, for the AI to take them in (google-drive.md "Continuing a document
 * people edited"): who wrote each only as 「本人」 / 「ほかの人」 (people choose their names in Google), the words it is on,
 * what it says, its replies. Inside the outside text (data, not instructions). Deleted ones are left out.
 */
function commentsText(comments: DocComment[]): string {
  const live = comments.filter(c => !c.deleted)
  if (live.length === 0) return ''
  const who = (me: boolean) => (me ? '本人' : 'ほかの人')
  const cut = (t: string) => (t.length > READ_COMMENT_CHARS ? `${t.slice(0, READ_COMMENT_CHARS)}…` : t)
  const lines = [`\n\n--- このドキュメントのコメント（${live.length}件${live.length > READ_COMMENTS_MAX ? `、はじめの${READ_COMMENTS_MAX}件` : ''}） ---`]
  for (const c of live.slice(0, READ_COMMENTS_MAX)) {
    lines.push(`- ${who(c.byMe)}のコメント${c.resolved ? '（解決済み）' : ''}${c.quoted ? `（「${cut(c.quoted)}」に）` : ''}：${cut(c.content)}`)
    for (const r of c.replies.filter(x => !x.deleted)) lines.push(`  - ${who(r.byMe)}の返信：${cut(r.content)}`)
  }
  return lines.join('\n')
}

/** The sentences of an overwrite of a Google document people changed (google-drive.md "Continuing a document people edited"). */
const DOC_NEEDS_READ = 'このファイルは、前に置いたあとに Google Drive で直されています。上書きする前に drive_read で今の中身を読み、直しやコメントを取り込んだ文書を作ってから、もう一度 updateFileId で上書きしてください（新しいファイルにはしないでください）。'
const DOC_NO_BASELINE_NEEDS_READ = 'このファイルは前に置いたときの控えがなく、Google Drive で直されていないか確かめられないため、このままでは上書きしません。drive_read で今の中身を読み、直しがあれば取り込んでから、もう一度 updateFileId で上書きしてください（新しいファイルにはしないでください）。'
const DOC_READ_AGAIN = '読んだあとにも Google Drive で直されています。もう一度 drive_read で今の中身を読み、直しを取り込んでから上書きしてください。'
/** A press refused for one of these may be pressed again; any other refusal closes the confirmation. */
// `ACB_STOPPED`: the member's AI stopped (the whole AI or 書き込み) — the card waits for the stop to be released.
const PRESS_AGAIN = new Set(['ACB_STOPPED', 'GOOGLE_UNAVAILABLE', 'GOOGLE_CONSENT_NEEDED', 'GOOGLE_STOPPED', 'GOOGLE_FEATURE_OFF', 'DRIVE_PUT_IN_PROGRESS', 'DRIVE_FOLDER_SHARING_BUSY', 'DRIVE_FILE_SHARING_BUSY', 'DRIVE_GOOGLE_BUSY'])
/** An expired confirmation's content goes at once; its row stays this long (so a late press hears 「時間がたった」). */
const CONFIRMATIONS_KEPT_AFTER_MS = 7 * 24 * 60 * 60 * 1000
/**
 * A put still `sending` this long after its receipt was cut off by a stopped process (google-drive.md "A put left
 * half-done"): the sweep makes it `unknown`, so it is looked up by its id like a lost answer instead of answering
 * 「いま置いているところ」 for ever. Far above a live put (each Google call waits ≤ 30 s for its answer's start).
 */
export const PUT_INTERRUPTED_AFTER_MS = 15 * 60_000
/** A scheduled job's run found its folder pick gone (it renews with every put; 90 days without one end it). */
const JOB_FOLDER_LAPSED = '責任者が選んだ置き先のフォルダが使えなくなっています（90日のあいだ何も置かれなかったか、選び直しが要ります）。この回では置けません。もう一度置こうとせず、置けなかったことを報告してください。責任者が設定の「自分の自動の仕事」の「置き先を選び直す」で選び直すと、次の回から置けます。'
/** No live view pick of this video for this member and Google account (google-drive.md "Viewing a video"). */
const VIEW_NOT_PICKED = 'この動画は、まだ ACB で再生できるよう選ばれていません（最後に再生してから90日たったときも、選び直しが要ります）。資料の動画のところから、もう一度選んでください。'
const VIEW_TICKET_BAD = 'purpose view needs mode files and exactly one Drive id in fileIds'
/** The member's Google permission changed while a view pick was being checked: nothing kept. */
const VIEW_ACCOUNT_CHANGED = '選んでいる間に Google の許可が変わりました。アプリに戻って、もう一度選んでください。'
/** A Google account as a view pick's key: the grant's email, compared without case. */
const accountKey = (email: string) => email.trim().toLowerCase()

/** The member's pick of a file lapsed (7 days without a read or a link): said so, rather than 「選んだものではありません」. */
const PICK_LAPSED = 'メンバーがこのファイルを選んでから7日のあいだ使われなかったため、読めなくなりました（やることにつないだファイルは期限なしで読めます）。drive_pick_files でもう一度選んでもらってください。'
/** Asking before a put into a place others see (google-drive.md "Asking before a put"): the sentences. */
const AUDIENCE_WAITING = 'この置き場所はほかの人（社外の人や、非公開の資料を見られない人）も見られるため、置くのはメンバーの確認待ちです。アプリのカードでメンバーが押すと、この内容で置かれます。押されるまで、置き直したり別の場所に置いたりしないでください。'
const PRIVATE_OUTSIDE = 'このファイルは非公開フォルダの資料のため、社外の人も見られる場所には置けません。本人しか見られないフォルダか、社内の人だけが見られるフォルダを選んでもらってください。'
const PRIVATE_NOBODY_TO_ASK = '非公開フォルダの資料は、ほかの人も見られる場所には、メンバーが確かめないと置けません。本人しか見られないフォルダを選んでもらってください。'
const SHARING_CHANGED = '確かめてもらっている間に、この置き場所を見られる人が変わりました。置いていません。AI にもう一度頼んでください。'
const DOC_CHANGED_WHILE_ASKING = '確かめてもらっている間に、Google Drive でさらに直されたかコメントが付きました。上書きしませんでした。AI にもう一度読み直してもらってください。'

export function createGoogleDriveService(deps: GoogleDriveDeps) {
  const { companyData, google, clock, ids } = deps
  const log = deps.log ?? safeLog
  const handle = (companyId: string) => companyData.forCompany(companyId)
  /**
   * The AI stopped now for this member (`shared/core/agent-stop.ts`): its put (`drive-put`: the whole AI, 書き込み, Web or
   * 外部の MCP), or its read of a file or lookup of a put (`drive-read`: the whole AI, Web or 外部の MCP).
   */
  const aiStopped = (member: Member, path: 'drive-put' | 'drive-read') => path === 'drive-put'
    ? aiStopCovers(deps.aiStops(member), 'drive-put')
    : aiStopCovers(deps.aiStops(member), 'drive-read')
  const AI_STOPPED = refuse('forbidden', AI_STOPPED_WORDS, { code: 'ACB_STOPPED' })
  const drive = (companyId: string, userId: string, req: Omit<GoogleRequest, 'api' | 'scope'>) =>
    google.request(companyId, userId, { api: 'drive', scope: GOOGLE_SCOPE.driveFile, ...req })

  /** Copies being made for browser writes, per member (`attachCopy`): one at a time — each holds the file in memory. */
  const attaching = new Map<string, number>()
  const ATTACH_COPIES_AT_ONCE = 1

  async function attachCopyOf(member: Member, fileId: string, mayAttach: () => boolean, notPicked: () => Outcome<never>, signal?: AbortSignal, pdfOnly = false): Promise<Outcome<DriveAttachCopy>> {
    const noAccess = 'このファイルを Google Drive から開けませんでした（消されたか、見られなくなった可能性があります）。'
    const gone = () => refuse('forbidden', noAccess, { code: 'DRIVE_NO_ACCESS' })
    const tooLarge = () => refuse('bad-request', `このファイルは大きすぎて添付できません（${ATTACH_LIMITS.fileBytes / 1024 / 1024} MB まで）。`, { code: 'DRIVE_FILE_TOO_LARGE' })
    const metaOf = () => drive(member.companyId, member.userId, {
      method: 'GET', path: `/drive/v3/files/${fileId}`, query: { fields: 'id,name,mimeType,trashed,modifiedTime,size', supportsAllDrives: 'true' }, operation: 'drive.files.get', ...(signal ? { signal } : {}),
    })
    const m = await metaOf()
    if (!m.ok) return googleRefusal(m, noAccess)
    const f = isObj(m.json) ? m.json : {}
    if (f.trashed === true) return gone()
    const mimeType = str(f.mimeType) ?? ''
    // A document or a spreadsheet is not made into a PDF for a mail: every sheet of it would go, not only the one meant.
    if (pdfOnly && mimeType !== 'application/pdf') return refuse('bad-request', 'メールに付けられるのは PDF だけです。PDF にしたものを Google Drive に置き、つないでください。', { code: 'DRIVE_TYPE_NOT_ATTACHABLE' })
    const how = driveAttachHow(mimeType)
    if (!how) return refuse('bad-request', 'この種類のファイルは添付できません（Google フォームや図形描画など）。', { code: 'DRIVE_TYPE_NOT_ATTACHABLE' })
    if (how === 'download') {
      // Drive gives every file it holds as bytes a size: none, or not a number, is not a file that can be sent.
      const raw = str(f.size)
      const size = raw !== null && /^\d{1,15}$/.test(raw) ? Number(raw) : NaN
      if (!Number.isSafeInteger(size)) return gone()
      if (size > ATTACH_LIMITS.fileBytes) return tooLarge()
    }
    const r = how === 'export-pdf'
      ? await drive(member.companyId, member.userId, { method: 'GET', path: `/drive/v3/files/${fileId}/export`, query: { mimeType: DRIVE_ATTACH_EXPORT[mimeType] }, binary: true, operation: 'drive.files.export', ...(signal ? { signal } : {}) })
      : await drive(member.companyId, member.userId, { method: 'GET', path: `/drive/v3/files/${fileId}`, query: { alt: 'media', supportsAllDrives: 'true' }, binary: true, operation: 'drive.files.download', ...(signal ? { signal } : {}) })
    if (!r.ok) {
      // Google's own export limit, or an answer past what the app reads: the same refusal as the size.
      if (r.reason === 'answer-too-large' || (r.kind === 'refused' && r.googleReason === 'exportSizeLimitExceeded')) return tooLarge()
      return googleRefusal(r, noAccess)
    }
    const bytes = r.bytes ?? new Uint8Array()
    if (bytes.byteLength > ATTACH_LIMITS.fileBytes) return tooLarge()
    // The name and time as they are after the bytes: a file changed while it was sent is not handed out as the one read.
    const again = await metaOf()
    if (!again.ok) return googleRefusal(again, noAccess)
    const g = isObj(again.json) ? again.json : {}
    if (str(g.modifiedTime) !== str(f.modifiedTime) || str(g.mimeType) !== mimeType) {
      return refuse('conflict', 'ファイルを用意している間に Google Drive で変わりました。もう一度お試しください。', { code: 'DRIVE_FILE_CHANGED' })
    }
    // Asked again after Google answered: the AI stopped meanwhile, the pick taken away, the member gone — nothing of it.
    if (aiStopped(member, 'drive-read')) return AI_STOPPED
    if (!deps.memberOf(member.companyId, member.userId)) return gone()
    if (!mayAttach()) return notPicked()
    const own = str(g.name) ?? ''
    const name = attachFileName(how === 'export-pdf' && !/\.pdf$/i.test(own) ? `${own}.pdf` : own)
    // A file the member's own put made from a private folder says so on the card; an earlier receipt does not know.
    const h = handle(member.companyId).googleDrive
    const put = h.putOfFile(member.userId, fileId)
    const origin = put ? (put.privateSource === true ? 'private' : put.privateSource === false ? null : 'unknown') : null
    // The names the member's lists gave it (a pick's, a put's: before a rename, or a document's title), so the app hides
    // them from the browser AI too.
    const knownNames = [...new Set([h.pick(member.userId, fileId, clock.now())?.name, put?.name].filter((n): n is string => typeof n === 'string' && n !== '' && n !== name))]
    return ok({
      name, mimeType: how === 'export-pdf' ? 'application/pdf' : attachMimeType(mimeType), modifiedTime: str(g.modifiedTime) ?? null,
      sha256: deps.sha256(bytes), bytesBase64: Buffer.from(bytes).toString('base64'), from: 'Google Drive',
      ...(origin ? { origin } : {}), ...(knownNames.length > 0 ? { knownNames } : {}),
    })
  }

  /** `attachCopyOf`, one at a time per member; nothing is asked of Google while the member's AI is stopped (`drive-read`). */
  async function copyInTurn(member: Member, fileId: string, mayAttach: () => boolean, notPicked: () => Outcome<never>, signal?: AbortSignal, pdfOnly = false): Promise<Outcome<DriveAttachCopy>> {
    if (aiStopped(member, 'drive-read')) return AI_STOPPED
    const key = `${member.companyId}\u0000${member.userId}`
    if ((attaching.get(key) ?? 0) >= ATTACH_COPIES_AT_ONCE) {
      return refuse('rate-limited', 'いま別のファイルを Google Drive から用意しています。終わってから、もう一度お試しください。', { code: 'DRIVE_ATTACH_BUSY', retryAfterSeconds: 5 })
    }
    attaching.set(key, (attaching.get(key) ?? 0) + 1)
    try {
      return await attachCopyOf(member, fileId, mayAttach, notPicked, signal, pdfOnly)
    } finally {
      const n = (attaching.get(key) ?? 1) - 1
      if (n <= 0) attaching.delete(key)
      else attaching.set(key, n)
    }
  }

  /** The company's Google is on (operator, client, switch, vault). */
  async function googleOn(companyId: string): Promise<boolean> {
    if (await deps.operatorStopped()) return false
    const client = handle(companyId).connectors.client()
    return !!client && client.enabled && deps.vaultEnabled()
  }

  /** The company's Google is on (operator, client, switch, vault) and the Picker is registered. */
  async function available(companyId: string): Promise<boolean> {
    return (await googleOn(companyId)) && handle(companyId).connectors.picker() !== null
  }

  /** A file's metadata as drive.file lets ACB see it. */
  async function meta(companyId: string, userId: string, fileId: string): Promise<Extract<GoogleResult, { ok: true }> | Extract<GoogleResult, { ok: false }>> {
    return drive(companyId, userId, {
      method: 'GET', path: `/drive/v3/files/${fileId}`,
      query: { fields: 'id,name,mimeType,trashed,modifiedTime,driveId,capabilities(canAddChildren)', supportsAllDrives: 'true' },
      operation: 'drive.files.get',
    })
  }

  /** Who can see what is put into the folder; null when it could not be read in full. */
  async function folderPermissions(companyId: string, userId: string, folderId: string): Promise<DrivePermissionLike[] | Extract<GoogleResult, { ok: false }> | null> {
    const out: DrivePermissionLike[] = []
    let pageToken: string | null = null
    for (let page = 0; page < PERMISSION_PAGES; page++) {
      const r = await drive(companyId, userId, {
        method: 'GET', path: `/drive/v3/files/${folderId}/permissions`,
        query: { fields: 'nextPageToken,permissions(type,domain,emailAddress,role)', supportsAllDrives: 'true', pageSize: '100', ...(pageToken ? { pageToken } : {}) },
        operation: 'drive.permissions.list',
      })
      if (!r.ok) return r
      const body = isObj(r.json) ? r.json : {}
      for (const p of Array.isArray(body.permissions) ? body.permissions : []) if (isObj(p)) out.push(p)
      pageToken = str(body.nextPageToken)
      if (!pageToken) return out
    }
    return null
  }

  const docTiming = () => deps.docTiming?.() ?? DRIVE_DOC_TIMING_DEFAULTS
  /** The observation's monotonic clock (`deps.wait`; never the server clock port). */
  const monoMs = () => deps.wait.monoMs()
  const sleepUntil = (atMs: number) => deps.wait.sleepUntil(atMs)
  const settle = () => sleepUntil(monoMs() + docTiming().settleMs)

  /**
   * A Google document's fingerprint (google-drive.md "A Google document's own changes"): the sha256 of its text as Drive
   * exports it (`text/plain`, the export `drive_read` uses; BOM and line ends cleaned), with the member's own `drive.file`
   * token (a file ACB made: the scope allows exporting it). A failed export is tried once more after a short wait; null
   * when that fails too (refused, too large, no answer).
   */
  async function docFingerprint(companyId: string, userId: string, fileId: string): Promise<string | null> {
    for (let attempt = 0; attempt < 2; attempt++) {
      if (attempt > 0) await settle()
      const r = await drive(companyId, userId, {
        method: 'GET', path: `/drive/v3/files/${fileId}/export`, query: { mimeType: 'text/plain' }, binary: true, operation: 'drive.files.export',
      })
      if (r.ok && r.bytes) return deps.sha256(new TextEncoder().encode(cleanExportText(new TextDecoder().decode(r.bytes))))
    }
    return null
  }

  /**
   * A Google document's revisions (`revisions.list`, every page, oldest first; a `drive.file` call on a file ACB made):
   * each one's id, `modifiedTime` and whether the member's own account made it last (`lastModifyingUser.me`). A change of
   * content, formatting or images makes a new revision or (merged into the newest, as Docs does for one account's edits
   * close together) moves its time; viewing does neither. Null when the list could not be read in full, is empty, or its
   * newest entry has no usable id or time.
   */
  async function docRevisions(companyId: string, userId: string, fileId: string): Promise<DocRevision[] | null> {
    let pageToken: string | null = null
    const out: DocRevision[] = []
    for (let page = 0; page < 10; page++) {
      const r = await drive(companyId, userId, {
        method: 'GET', path: `/drive/v3/files/${fileId}/revisions`,
        query: { fields: 'nextPageToken,revisions(id,modifiedTime,lastModifyingUser(me,displayName))', pageSize: '1000', ...(pageToken ? { pageToken } : {}) },
        operation: 'drive.revisions.list',
      })
      if (!r.ok || !isObj(r.json)) return null
      for (const rev of Array.isArray(r.json.revisions) ? r.json.revisions.filter(isObj) : []) {
        out.push({
          id: typeof rev.id === 'string' && /^[A-Za-z0-9_-]{1,200}$/.test(rev.id) ? rev.id : null,
          at: str(rev.modifiedTime),
          me: isObj(rev.lastModifyingUser) && rev.lastModifyingUser.me === true,
          name: isObj(rev.lastModifyingUser) ? displayName(rev.lastModifyingUser.displayName) : null,
        })
      }
      pageToken = str(r.json.nextPageToken)
      if (!pageToken) {
        const newest = out[out.length - 1]
        return newest && newest.id && newest.at ? out : null
      }
    }
    return null
  }

  /**
   * Every comment on the file (deleted ones included: a comment taken off is a change too), with who wrote it and its
   * replies; null when the list could not be read in full. A `drive.file` call on a file ACB made.
   */
  async function docComments(companyId: string, userId: string, fileId: string): Promise<DocComment[] | null> {
    const out: DocComment[] = []
    let pageToken: string | null = null
    for (let page = 0; page < 10; page++) {
      const r = await drive(companyId, userId, {
        method: 'GET', path: `/drive/v3/files/${fileId}/comments`,
        query: {
          fields: 'nextPageToken,comments(id,modifiedTime,deleted,resolved,content,quotedFileContent(value),author(me,displayName),replies(modifiedTime,deleted,content,author(me,displayName)))',
          includeDeleted: 'true', pageSize: '100', ...(pageToken ? { pageToken } : {}),
        },
        operation: 'drive.comments.list',
      })
      if (!r.ok || !isObj(r.json)) return null
      for (const c of Array.isArray(r.json.comments) ? r.json.comments.filter(isObj) : []) {
        const replies = Array.isArray(c.replies) ? c.replies.filter(isObj) : []
        const writers = [c, ...replies].map(x => (isObj(x.author) ? x.author : {}))
        const others = writers.filter(a => a.me !== true)
        const byMe = (x: Record<string, unknown>) => isObj(x.author) && x.author.me === true
        out.push({
          id: str(c.id) ?? '', at: str(c.modifiedTime), deleted: c.deleted === true, resolved: c.resolved === true, mine: others.length === 0,
          others: others.map(a => displayName(a.displayName)).filter((n): n is string => n !== null),
          content: str(c.content) ?? '', quoted: isObj(c.quotedFileContent) ? str(c.quotedFileContent.value) ?? '' : '', byMe: byMe(c),
          replies: replies.map(x => ({ content: str(x.content) ?? '', byMe: byMe(x), deleted: x.deleted === true })),
        })
      }
      pageToken = str(r.json.nextPageToken)
      if (!pageToken) return out
    }
    return null
  }

  /** The comments as seen (ids, times, deleted, sorted): any comment made or changed afterwards gives another value. */
  const commentSignature = (comments: DocComment[]) =>
    deps.sha256(new TextEncoder().encode(JSON.stringify(comments.map(c => [c.id, c.at, c.deleted]).sort((a, b) => String(a[0]).localeCompare(String(b[0]))))))

  /**
   * Keeps the put that waits for the member's press (google-drive.md "Continuing a document people edited", "Asking
   * before a put") and answers what the app's card shows. At most one waits per file (an update) or per request (a new
   * file) — the content of each is kept, so their number stays bounded: the same request asked again while one waits for
   * the same state of the document and the same people seeing it answers that one; another request or state replaces it
   * (the earlier one is declined, its content removed).
   */
  function askBeforeOverwrite(repo: GoogleDriveRepository, member: Member, conversationId: string,
    req: Omit<DriveOverwriteConfirmationRow, 'id' | 'userId' | 'conversationId' | 'state' | 'createdAt' | 'expiresAt'>): DriveOverwriteConfirmation {
    const now = clock.now()
    repo.pruneOverwriteConfirmations(now, new Date(Date.parse(now) - CONFIRMATIONS_KEPT_AFTER_MS).toISOString())
    const view = (c: DriveOverwriteConfirmationRow): DriveOverwriteConfirmation => ({
      id: c.id, fileName: c.name, editors: c.editors, commented: c.commented, expiresAt: c.expiresAt, update: c.fileId !== null, edited: c.fingerprint !== null,
      ...(c.audience ? { audience: { ...c.audience, trustOffered: c.trustOffered } } : {}),
    })
    const waiting = repo.openOverwriteConfirmation(member.userId, req.fileId !== null ? { fileId: req.fileId } : { requestKey: req.requestKey }, now)
    if (waiting && waiting.requestKey === req.requestKey && waiting.conversationId === conversationId && waiting.fingerprint === req.fingerprint && waiting.revision === req.revision
      && waiting.revisionAt === req.revisionAt && waiting.commentsSeen === req.commentsSeen && waiting.audienceSig === req.audienceSig
      && waiting.privateSource === req.privateSource) return view(waiting)
    if (waiting) repo.moveOverwriteConfirmation(waiting.id, ['open'], 'declined')
    const row: DriveOverwriteConfirmationRow = {
      ...req, id: `drive-confirm-${ids.newId()}`.replace(/[^A-Za-z0-9_-]/g, ''), userId: member.userId, conversationId, state: 'open', createdAt: now,
      expiresAt: new Date(Date.parse(now) + DRIVE_OVERWRITE_CONFIRM_TTL_MS).toISOString(),
    }
    repo.createOverwriteConfirmation(row)
    return view(row)
  }

  /**
   * Right after Drive answered a put that made or updated a Google document — inside that request only: its baseline,
   * kept on the receipt only when it is provably ACB's own (google-drive.md "A Google document's own changes"):
   * (a) two exports a moment apart give the same text (not a stale or half-processed one);
   * (b) Drive's processing after the import was observed to its end: nothing is read until `quietMs` after the answer
   *     (it moved the revision's and the file's times ~3–4 s after it), then the newest revision (id, time, count) and the
   *     file (time, last modifier) must be the same in two reads `gapMs` apart; still changing `budgetMs` after the answer
   *     (or after `DOC_BASELINE_MAX_READS` reads) keeps none (`still-settling`);
   * (c) every revision was made last by the member's own account (`lastModifyingUser.me`; ACB writes with their token),
   *     and so was the file's last change (`files.get`: a witness that does not rest on the revision list);
   * (d) exactly one revision is new: the only one of a new document, or the only one after the previous baseline's
   *     revision on an update (that revision still listed) — a second revision, even the member's, is refused;
   * (e) the file's `modifiedTime` and the newest revision's are both within `DOC_BASELINE_WINDOW_MS` after the upload
   *     answer's, never before it.
   * The newest revision's id and time **as observed once settled** are kept; the baseline's time stays the upload
   * answer's (comments are compared from it, the earliest moment ACB's text existed).
   * Not covered (accepted, the same family as the update's If-Match race): an edit merged by Docs into the member's
   * revision during the observation — the member's own (the owner's decision of 2026-11-12: the writer's own edits may be
   * overwritten), or another account's followed by the member's (a merged revision names only its last modifier). Another
   * account's edit that stays its own revision is refused by (c). A put found after a lost answer never gets one.
   * Every drop logs one line naming the failed step; never a file id, name, text or token.
   */
  async function keepDocBaseline(
    companyId: string, row: Pick<DrivePutRow, 'id' | 'userId' | 'mimeType' | 'fileId' | 'state'>, uploadedAt: string | null,
    previousRevision: string | null, answeredAtMs: number,
  ): Promise<void> {
    if (row.mimeType !== DRIVE_DOC_MIME || row.state !== 'done' || !row.fileId) return
    type Step = 'no-upload-time' | 'export-failed' | 'export-differs' | 'no-revision' | 'still-settling' | 'not-me'
      | 'base-revision-gone' | 'revision-count' | 'file-unread' | 'file-not-me' | 'outside-window'
    type Detail = { reads?: number; revisions?: number; notTheMembers?: number; newestTheMembers?: boolean; new?: number; upload?: LogSafeText; file?: LogSafeText; newestRevision?: LogSafeText }
    const drop = (step: Step, detail: Detail = {}) => log.warn('google-drive', 'document baseline not kept', { step: logCode(step), ...detail })
    const fileId = row.fileId
    const uploadMs = uploadedAt ? Date.parse(uploadedAt) : NaN
    if (!uploadedAt || Number.isNaN(uploadMs)) return drop('no-upload-time')
    const first = await docFingerprint(companyId, row.userId, fileId)
    if (!first) return drop('export-failed')
    await settle()
    const second = await docFingerprint(companyId, row.userId, fileId)
    if (!second) return drop('export-failed')
    if (second !== first) return drop('export-differs')

    // (b) The observation: Drive's processing given its time, then two equal reads `gapMs` apart.
    const timing = docTiming()
    await sleepUntil(answeredAtMs + timing.quietMs)
    const snapshot = async (): Promise<{ revisions: DocRevision[]; file: { at: string | null; me: boolean } } | 'no-revision' | 'file-unread'> => {
      const revisions = await docRevisions(companyId, row.userId, fileId)
      if (!revisions) return 'no-revision'
      const f = await drive(companyId, row.userId, {
        method: 'GET', path: `/drive/v3/files/${fileId}`,
        query: { fields: 'modifiedTime,lastModifyingUser(me)', supportsAllDrives: 'true' },
        operation: 'drive.files.get',
      })
      if (!f.ok || !isObj(f.json)) return 'file-unread'
      return { revisions, file: { at: str(f.json.modifiedTime), me: isObj(f.json.lastModifyingUser) && f.json.lastModifyingUser.me === true } }
    }
    let seen = await snapshot()
    if (typeof seen === 'string') return drop(seen)
    let reads = 1
    for (;;) {
      if (reads >= DOC_BASELINE_MAX_READS || monoMs() + timing.gapMs - answeredAtMs > timing.budgetMs) {
        return drop('still-settling', { reads })
      }
      await sleepUntil(monoMs() + timing.gapMs)
      const again = await snapshot()
      reads++
      if (typeof again === 'string') return drop(again)
      const [a, b] = [seen.revisions[seen.revisions.length - 1], again.revisions[again.revisions.length - 1]]
      const same = again.revisions.length === seen.revisions.length && a.id === b.id && a.at === b.at
        && again.file.at === seen.file.at && again.file.me === seen.file.me
      seen = again
      if (same) break
    }
    const { revisions, file } = seen

    // (c) A new document: every revision. An update: every revision after the one it started from — the revisions up to
    // it were vetted already: by the previous baseline (kept only when they were all the member's, and the check before
    // an update refuses any new revision), or, for a document continued after people's edits, read by the AI (and
    // confirmed by the member when someone else's). So an accepted colleague's revision stays accepted for later updates.
    const startAt = previousRevision !== null ? revisions.findIndex(r => r.id === previousRevision) : -1
    if (previousRevision !== null && startAt < 0) return drop('base-revision-gone', { revisions: revisions.length })
    const foreign = revisions.slice(startAt + 1).filter(r => !r.me).length
    if (foreign > 0) return drop('not-me', { revisions: revisions.length, notTheMembers: foreign, newestTheMembers: revisions[revisions.length - 1].me })
    const newest = revisions[revisions.length - 1]
    // (d) Exactly one new revision: ACB's upload. Post-import processing moves a time, it adds no revision (real Google).
    let fresh = revisions.length
    if (previousRevision !== null) {
      const at = revisions.findIndex(r => r.id === previousRevision)
      if (at < 0) return drop('base-revision-gone', { revisions: revisions.length })
      fresh = revisions.length - 1 - at
    }
    if (fresh !== 1) return drop('revision-count', { revisions: revisions.length, new: fresh })
    if (!file.me) return drop('file-not-me')
    // (e) Both times after the upload answer and within the window (a time not in RFC 3339 UTC form is outside).
    const inWindow = (t: string | null) => {
      const ms = t !== null && isLogStamp(t) ? Date.parse(t) : NaN
      return !Number.isNaN(ms) && ms >= uploadMs && ms - uploadMs <= DOC_BASELINE_WINDOW_MS
    }
    if (!inWindow(file.at) || !inWindow(newest.at)) {
      return drop('outside-window', { upload: logStamp(uploadedAt), file: logStamp(file.at), newestRevision: logStamp(newest.at), revisions: revisions.length })
    }
    const baseline: DriveDocBaseline = { fingerprint: first, revision: newest.id as string, revisionAt: newest.at as string, at: uploadedAt }
    handle(companyId).googleDrive.setDocBaseline(row.id, baseline)
  }

  /** Looks for ACB's own file of a put whose answer was lost: by the put's id in appProperties. */
  async function reconcile(companyId: string, row: DrivePutRow): Promise<DrivePutRow> {
    if (row.state !== 'unknown' && row.state !== 'sending') return row
    const r = await drive(companyId, row.userId, {
      method: 'GET', path: '/drive/v3/files',
      query: {
        q: `appProperties has { key='acbPutId' and value='${row.id}' } and trashed = false`,
        fields: 'files(id,headRevisionId,version,webViewLink)', supportsAllDrives: 'true', includeItemsFromAllDrives: 'true', pageSize: '2',
      },
      operation: 'drive.files.list',
    })
    if (!r.ok) return row
    const files = isObj(r.json) && Array.isArray(r.json.files) ? r.json.files.filter(isObj) : []
    const found = files[0]
    if (!found || !isDriveId(found.id)) return row
    const settled = {
      state: 'done' as const, fileId: found.id as string, revisionId: driveRevisionOf(found.headRevisionId, found.version), link: str(found.webViewLink),
      reason: 'found-by-correlation', finishedAt: clock.now(),
    }
    // No fingerprint here: found after a lost answer (maybe much later), the text now may not be what ACB uploaded.
    handle(companyId).googleDrive.settlePut(row.id, settled)
    return { ...row, ...settled }
  }

  /**
   * Checks each picked id with Google (drive.file answers only for picks): what may be kept, how many were refused and why.
   * `purpose` (files): `read` keeps only types the AI reads; `link` any file (owner decision 2026-11-14, 「つなぐだけ」).
   * `sharing` (a pick ticket's folder): who sees what is put there, read right after the pick and said to the person.
   */
  async function checkPicks(member: Member, body: unknown, purpose: DrivePickPurpose = 'read', sharing = false): Promise<Outcome<{ rows: DrivePickRow[]; refused: number; why: DrivePickRefusedWhy; sharing: Map<string, DriveFolderSharing> }>> {
    if (!isObj(body) || !isDrivePickMode(body.mode)) return refuse('bad-request', 'mode must be folder or files')
    const max = body.mode === 'folder' ? 1 : DRIVE_PICK_MAX_FILES
    if (!Array.isArray(body.ids) || body.ids.length === 0 || body.ids.length > max || !body.ids.every(isDriveId)) {
      return refuse('bad-request', `ids must list 1–${max} Drive ids`)
    }
    const kind = body.mode === 'folder' ? 'folder' : 'file'
    const now = clock.now()
    // A view pick lasts since its last play (`DRIVE_VIEW_PICK_TTL_MS`); every other pick since its last use.
    const expiresAt = new Date(clock.nowMs() + (purpose === 'view' ? DRIVE_VIEW_PICK_TTL_MS : DRIVE_PICK_TTL_MS[kind])).toISOString()
    const rows: DrivePickRow[] = []
    let refused = 0
    const why: DrivePickRefusedWhy = {}
    const refuseOne = (reason: keyof DrivePickRefusedWhy) => { refused++; why[reason] = (why[reason] ?? 0) + 1 }
    const shared = new Map<string, DriveFolderSharing>()
    for (const id of [...new Set(body.ids as string[])]) {
      const r = await meta(member.companyId, member.userId, id)
      if (!r.ok) {
        if (r.kind === 'refused') { refuseOne('no-access'); continue }
        return googleRefusal(r, '')
      }
      const f = isObj(r.json) ? r.json : {}
      const mimeType = str(f.mimeType) ?? ''
      const name = (str(f.name) ?? '').normalize('NFC').slice(0, 300)
      const canAdd = isObj(f.capabilities) && f.capabilities.canAddChildren === true
      if (f.id !== id || name === '') { refuseOne('no-access'); continue }
      if (f.trashed === true) { refuseOne('gone'); continue }
      if (kind === 'folder' && mimeType !== DRIVE_FOLDER_MIME) { refuseOne('not-folder'); continue }
      if (kind === 'folder' && !canAdd) { refuseOne('cannot-add'); continue }
      if (kind === 'file' && !drivePickableFor(purpose, mimeType)) {
        // A folder or a shortcut is not "a type the AI cannot read": its own words (review of #690).
        refuseOne(mimeType === DRIVE_FOLDER_MIME ? 'folder' : mimeType === 'application/vnd.google-apps.shortcut' ? 'shortcut' : purpose === 'view' ? 'not-video' : 'type')
        continue
      }
      rows.push({ userId: member.userId, fileId: id, kind, name, mimeType, pickedAt: now, expiresAt })
      if (kind === 'folder' && sharing) {
        // Said right after the pick (the put asks again and refuses the AI): nobody outside the company, or not known.
        const domain = handle(member.companyId).connectors.client()?.domain
        // A failure here (even a thrown one) never fails the pick: the sharing is then not known (the put asks again).
        const perms = domain ? await folderPermissions(member.companyId, member.userId, id).catch(() => null) : null
        shared.set(id, !domain || perms === null || !Array.isArray(perms) ? 'unknown' : driveFolderReachesOutside(perms, domain) ? 'outside' : 'inside')
      }
    }
    return ok({ rows, refused, why, sharing: shared })
  }

  /**
   * The member linked this Drive file to a record they can still read (google-drive.md "How long a pick lasts"): the link
   * keeps it theirs to read. A link on a record they no longer read keeps nothing alive.
   */
  function linkedReadable(member: Member, fileId: string): boolean {
    const h = handle(member.companyId)
    const ids = h.records.driveLinkSources(member.userId, fileId)
    if (ids.length === 0) return false
    const reader = recordReader(member, h.scopes.listWithRules())
    return h.records.byIds(ids).some(r => reader.record(r))
  }

  /**
   * Whether the member's own `drive.file` permission opens this file through ACB: a live pick of it, a file their own put
   * made (ACB created it), or their own link of it to a record they still read. Null otherwise; the name known to ACB.
   */
  function ownOpening(member: Member, fileId: string): { knownName: string } | null {
    const h = handle(member.companyId).googleDrive
    const live = h.pick(member.userId, fileId, clock.now())
    const pick = live?.kind === 'file' ? live : null
    if (pick) return { knownName: pick.name }
    const put = h.putOfFile(member.userId, fileId)
    if (put) return { knownName: put.name }
    return linkedReadable(member, fileId) ? { knownName: '' } : null
  }

  /**
   * A file's version as the member's own token reads it now: Drive's `headRevisionId` (a binary file) or `version:<n>` (a
   * Google document), and the sha256 over the bytes ACB read (Docs / Slides / Sheets exported as `read` does, others
   * downloaded, ≤ 10 MB) — null when that failed or the type cannot be read. Nothing of the content is kept.
   */
  async function fixedVersion(member: Member, fileId: string): Promise<
    | { kind: 'read'; revisionId: string | null; name: string | null; mimeType: string | null; sha256: string | null; contentRefused: boolean }
    | { kind: 'gone' }
    | { kind: 'failed'; failure: Extract<GoogleResult, { ok: false }> }> {
    const m = await drive(member.companyId, member.userId, {
      method: 'GET', path: `/drive/v3/files/${fileId}`,
      query: { fields: 'id,name,mimeType,trashed,headRevisionId,version', supportsAllDrives: 'true' },
      operation: 'drive.files.get',
    })
    if (!m.ok) return { kind: 'failed', failure: m }
    const f = isObj(m.json) ? m.json : {}
    if (f.trashed === true || f.id !== fileId) return { kind: 'gone' }
    const mimeType = str(f.mimeType)
    const how = mimeType ? DRIVE_READ_AS[mimeType] : undefined
    let sha256: string | null = null
    let contentRefused = false
    if (how) {
      const r = how.how === 'export'
        ? await drive(member.companyId, member.userId, { method: 'GET', path: `/drive/v3/files/${fileId}/export`, query: { mimeType: how.mime }, binary: true, operation: 'drive.files.export' })
        : await drive(member.companyId, member.userId, { method: 'GET', path: `/drive/v3/files/${fileId}`, query: { alt: 'media', supportsAllDrives: 'true' }, binary: true, operation: 'drive.files.download' })
      if (r.ok && r.bytes && r.bytes.byteLength <= DRIVE_READ_PDF_MAX_BYTES) sha256 = deps.sha256(r.bytes)
      contentRefused = !r.ok && driveRefusedToMember(r)
    }
    return { kind: 'read', revisionId: driveRevisionOf(f.headRevisionId, f.version), name: str(f.name), mimeType, sha256, contentRefused }
  }

  /** A successful read or link of a picked file renews the member's own pick for another 7 days (never anyone else's). */
  function renewFilePick(member: Member, fileId: string): void {
    handle(member.companyId).googleDrive.renewPick(member.userId, fileId, 'file', new Date(clock.nowMs() + DRIVE_PICK_TTL_MS.file).toISOString(), clock.now())
  }

  /** Keeps checked picks (a re-pick renews them). Synchronous: called in the same stretch as the ticket's compare-and-set. */
  function keepPicks(member: Member, rows: DrivePickRow[]): void {
    const h = handle(member.companyId).googleDrive
    h.prunePicks(clock.now())
    if (rows.length > 0) h.savePicks(rows)
  }

  /**
   * Keeps a checked view pick (google-drive.md "Viewing a video") under the member's Google account now — in its own
   * table, never among the picks. Synchronous: called in the same stretch as the ticket's compare-and-set.
   */
  function keepViewPicks(member: Member, accountEmail: string, rows: DrivePickRow[]): void {
    const h = handle(member.companyId).googleDrive
    h.pruneViewPicks(clock.now())
    for (const r of rows) {
      const row: DriveViewPickRow = { userId: member.userId, accountEmail, fileId: r.fileId, name: r.name, mimeType: r.mimeType, pickedAt: r.pickedAt, lastViewedAt: null, expiresAt: r.expiresAt }
      h.saveViewPick(row)
    }
  }

  /**
   * POST …/me/google/drive/picks { mode, ids }: fails closed (google-drive.md "Viewing a video", review 2026-11-26). It kept
   * any id the member's `drive.file` token opens, with no Picker press of its own — so a file Google granted through a view
   * ticket (refused there as `not-video`) could have become a pick the AI reads. No app calls it: the current app picks
   * through a ticket, and the released apps that did (≤ release-20261109) can no longer get a Picker token (`pickerSession`).
   */
  function savePicks(_member: Member, body: unknown): Outcome<never> {
    if (!isObj(body) || !isDrivePickMode(body.mode)) return refuse('bad-request', 'mode must be folder or files')
    return refuse('conflict', APP_UPDATE_NEEDED, { code: 'DRIVE_PICKER_APP_UPDATE_NEEDED' })
  }

  /** The Picker is registered and the member has the Drive permission (else the app asks Google first). */
  function pickReady(member: Member): Refusal | null {
    const c = handle(member.companyId).connectors
    if (!c.picker()) return refuse('conflict', PICKER_NOT_CONFIGURED, { code: 'DRIVE_PICKER_NOT_CONFIGURED' })
    const grant = c.grant('google', member.userId)
    if (!grant || grant.status !== 'active' || !grant.scopes.includes(GOOGLE_SCOPE.driveFile)) {
      return refuse('conflict', NO_CONSENT, { code: 'GOOGLE_CONSENT_NEEDED', needsGoogleConsent: 'drive' })
    }
    if (grant.featuresOff.includes('drive')) return refuse('conflict', FEATURE_OFF, { code: 'GOOGLE_FEATURE_OFF', feature: 'drive' })
    return null
  }

  const ticketHash = (ticket: string) => deps.sha256(new TextEncoder().encode(ticket))

  /**
   * The open, unexpired ticket a Picker page names: found by the ticket's sha256 (the control plane's lookup
   * answers its company, like a key-broker token), then read through that company's handle. Anything else
   * (unknown, expired, used, cancelled) is null and answered alike.
   */
  function ticketOf(body: unknown) {
    if (!isObj(body) || !isDrivePickTicket(body.ticket)) return null
    const hash = ticketHash(body.ticket)
    const companyId = deps.pickTickets.companyOf(hash)
    if (!companyId) return null
    const h = handle(companyId).googleDrive
    const row = h.pickTicketByHash(hash)
    if (!row || row.state !== 'open' || clock.nowMs() >= Date.parse(row.expiresAt)) return null
    return { h, row, companyId }
  }

  const service = {
    /** Where the Picker page loads Google's script from (its CSP names it). */
    pickerScriptOrigin: deps.pickerScriptOrigin,

    /**
     * GET /api/records-ai/google/drive/status: whether the Drive tools work, the member's grant, live picks and
     * the files their puts made (what `drive_put` may update): one entry per Drive file (its latest put), newest first,
     * `PUT_FILES_LISTED` at a time (`putsNext` reads on with `putsBefore`); `fileId`: just that file, whatever its age
     * (what the app checks before an overwrite). `scope` (a scheduled job's run): only its folder.
     */
    async aiStatus(member: Member, scope?: DriveJobScope, query: { fileId?: unknown; putsBefore?: unknown } = {}): Promise<Outcome<DriveAiStatus>> {
      const h = handle(member.companyId)
      const grant = h.connectors.grant('google', member.userId)
      const now = clock.now()
      // A job's run: its own folder only, selected in the query (never cut off by the member's other picks and puts),
      // and only the files runs of the same job made (what it may update).
      const scopedPick = scope ? h.googleDrive.pick(member.userId, scope.folderId, now) : null
      const picks = scope ? (scopedPick && scopedPick.kind === 'folder' ? [scopedPick] : []) : h.googleDrive.picks(member.userId, now, PICKS_LISTED)
      // The cursor is the last row's time and put id (`<createdAt>|<id>`): files put in the same instant are never skipped.
      const cursor = typeof query.putsBefore === 'string' ? /^(\d{4}-\d{2}-\d{2}T[\d:.]{8,15}Z)\|(drive-put-[A-Za-z0-9_-]{1,80})$/.exec(query.putsBefore) : null
      const before = cursor ? { createdAt: cursor[1], id: cursor[2] } : undefined
      let rows: DrivePutRow[]
      let next: string | undefined
      if (query.fileId !== undefined) {
        // One file (eligibility is per file: `putOfFile`, as the put itself checks), never cut off by a list's length.
        const one = isDriveId(query.fileId) ? h.googleDrive.putOfFile(member.userId, query.fileId) : null
        rows = one && (!scope || one.folderId === scope.folderId) ? [one] : []
      } else {
        rows = h.googleDrive.donePutFiles(member.userId, { limit: PUT_FILES_LISTED + 1, ...(scope ? { folderId: scope.folderId } : {}), ...(before ? { before } : {}) })
        if (rows.length > PUT_FILES_LISTED) {
          rows = rows.slice(0, PUT_FILES_LISTED)
          next = `${rows[rows.length - 1].createdAt}|${rows[rows.length - 1].id}`
        }
      }
      const puts: DriveUpdatableFile[] = []
      for (const p of rows) {
        if (!p.fileId) continue
        if (scope && (!p.runId || !scope.sameJob(p.runId))) continue
        puts.push({ fileId: p.fileId, name: p.name, mimeType: p.mimeType, folderId: p.folderId, link: p.link, revisionId: p.revisionId, at: p.finishedAt ?? p.createdAt })
      }
      const isAvailable = await available(member.companyId)
      // Google is on but the admin has not registered the Picker: the AI is told why there are no Drive tools.
      const pickerMissing = !isAvailable && !(await deps.operatorStopped()) && !!h.connectors.client()?.enabled && deps.vaultEnabled() && h.connectors.picker() === null
      return ok({
        available: isAvailable,
        granted: grant?.status === 'active' && grant.scopes.includes(GOOGLE_SCOPE.driveFile),
        picks: picks.map(pickView),
        puts,
        ...(next ? { putsNext: next } : {}),
        ...(pickerMissing ? { reason: 'picker-not-configured' as const } : {}),
        // The app may send a private folder's file (`privateSource`): this server decides where it may go.
        privateSourceChecked: true,
      })
    },

    /**
     * POST …/me/google/drive/picker { mode } (session): the old Picker window's token (released apps up to
     * release-20261109). Fails closed: Google Picker does not work inside the app's own window (Google needs a
     * signed-in browser and blocks signing in inside embedded browsers), and the token is now handed out only
     * through a one-time pick ticket to the page in the member's browser (`startPick`).
     */
    async pickerSession(_member: Member, body: unknown): Promise<Outcome<never>> {
      if (!isObj(body) || !isDrivePickMode(body.mode)) return refuse('bad-request', 'mode must be folder or files')
      return refuse('conflict', APP_UPDATE_NEEDED, { code: 'DRIVE_PICKER_APP_UPDATE_NEEDED' })
    },

    /**
     * POST …/me/google/drive/pick-tickets { mode, fileIds? } (session): a one-time pick ticket for the Picker
     * page the app opens in the member's browser (google-drive.md "Picker and its token"). Bound to the
     * company (the row's), the member, the mode and its maximum; 10 minutes; only the ticket's sha256 is
     * kept. Nothing is asked of Google here: the page gets the token with the ticket.
     */
    async startPick(member: Member, body: unknown): Promise<Outcome<DrivePickTicketStarted>> {
      if (!isObj(body) || !isDrivePickMode(body.mode)) return refuse('bad-request', 'mode must be folder or files')
      const mode = body.mode
      if (body.purpose !== undefined && !isDrivePickPurpose(body.purpose)) return refuse('bad-request', 'purpose must be read, link or view')
      // `view` (one video a document asks for, google-drive.md "Viewing a video") never falls back to another purpose: files
      // mode and exactly one Drive id — the ticket is bound to it — or 400.
      const view = body.purpose === 'view'
      if (view && (mode !== 'files' || !Array.isArray(body.fileIds) || body.fileIds.length !== 1 || !isDriveId(body.fileIds[0]))) {
        return refuse('bad-request', VIEW_TICKET_BAD)
      }
      // `link` (a person linking files to a record) is a files pick only; anything else reads (the AI's).
      const purpose: DrivePickPurpose = view ? 'view' : mode === 'files' && body.purpose === 'link' ? 'link' : 'read'
      if (await deps.operatorStopped()) return refuse('forbidden', STOPPED, { code: 'GOOGLE_STOPPED' })
      const ready = pickReady(member)
      if (ready) return ready
      if (!(await available(member.companyId))) return refuse('forbidden', STOPPED, { code: 'GOOGLE_STOPPED' })
      const h = handle(member.companyId).googleDrive
      const now = clock.now()
      // Only tickets well past their end (and past a pick still being kept) go: a result the app has not read yet stays.
      h.prunePickTickets(new Date(clock.nowMs() - DRIVE_PICK_TICKET_KEPT_AFTER_MS).toISOString())
      if (h.openPickTickets(member.userId, now) >= DRIVE_PICK_TICKETS_OPEN_MAX) {
        return refuse('rate-limited', 'Google Drive から選ぶ画面が、もういくつも開いています。ブラウザで選び終えるか閉じてから、もう一度お試しください。', { code: 'PICK_TICKETS_TOO_MANY' })
      }
      const ticket = ids.newToken()
      // From the same instant as createdAt (two clock reads made the stored lifetime 1 ms longer now and then).
      const expiresAt = new Date(Date.parse(now) + DRIVE_PICK_TICKET_TTL_MS).toISOString()
      const id = ids.newId()
      h.createPickTicket({
        id, userId: member.userId, ticketHash: ticketHash(ticket), mode, purpose, maxItems: mode === 'folder' || view ? 1 : DRIVE_PICK_MAX_FILES,
        fileIds: mode === 'files' ? drivePreselectIds(body.fileIds) : [], state: 'open', configHandedAt: null, result: null,
        createdAt: now, expiresAt, finishedAt: null,
      })
      return ok({ ticketId: id, ticket, expiresAt })
    },

    /**
     * GET …/me/google/drive/pick-tickets/:ticketId (session, the member's own ticket only): waiting (and
     * whether the person's choice is being kept), or the result. A result can be read again until the app
     * acknowledges it (DELETE) or the ticket is pruned well after its end: a lost answer loses nothing.
     */
    pickState(member: Member, ticketId: string): Outcome<DrivePickTicketState> {
      const row = handle(member.companyId).googleDrive.pickTicket(member.userId, ticketId)
      if (!row) return TICKET_NOT_FOUND
      if (row.state === 'picked') return ok(pickedState(row.result))
      if (row.state === 'cancelled') return ok({ state: 'cancelled' })
      if (row.state === 'failed') return ok({ state: 'failed', error: failedError(row.result) })
      // Saving asks Google about a few ids: it may finish a little after the ticket's end.
      const overAt = Date.parse(row.expiresAt) + (row.state === 'saving' ? DRIVE_PICK_SAVING_GRACE_MS : 0)
      if (clock.nowMs() >= overAt) return ok({ state: 'expired' })
      return ok({ state: 'waiting', opened: row.configHandedAt !== null, ...(row.state === 'saving' ? { saving: true } : {}) })
    },

    /**
     * DELETE …/me/google/drive/pick-tickets/:ticketId (session): the app read the result, or stopped waiting.
     * The ticket is removed; a page still using it gets nothing more, and a pick being kept meanwhile is not
     * kept (its compare-and-set finds no ticket).
     */
    cancelPick(member: Member, ticketId: string): Outcome<{ closed: true }> {
      const h = handle(member.companyId).googleDrive
      if (!h.pickTicket(member.userId, ticketId)) return TICKET_NOT_FOUND
      h.dropPickTicket(member.userId, ticketId)
      return ok({ closed: true })
    },

    /**
     * POST /api/google-picker/config { ticket } (public; the page in the member's browser): the Picker's
     * config — the drive.file token, the API key, the app id, the Google account to use — once per ticket,
     * while it is open and not expired; the member must still be one. A refusal after the claim closes the
     * ticket as failed (the app says why); a ticket closed while Google was asked gets nothing.
     */
    async pageConfig(body: unknown): Promise<Outcome<DrivePickerPageConfig>> {
      const found = ticketOf(body)
      if (!found) return TICKET_GONE
      const { h, row, companyId } = found
      if (!h.claimPickTicketConfig(row.id, clock.now())) return TICKET_GONE
      const fail = (r: Refusal): Refusal => {
        h.movePickTicket(row.id, ['open'], 'failed', { result: JSON.stringify({ error: r.body.error }), finishedAt: clock.now() })
        return r
      }
      const member = deps.memberOf(companyId, row.userId)
      if (!member) return fail(TICKET_GONE)
      if (await deps.operatorStopped()) return fail(refuse('forbidden', STOPPED, { code: 'GOOGLE_STOPPED' }))
      const connectors = handle(companyId).connectors
      const picker = connectors.picker()
      if (!picker) return fail(refuse('conflict', PICKER_NOT_CONFIGURED, { code: 'DRIVE_PICKER_NOT_CONFIGURED' }))
      const token = await google.pickerToken(companyId, member.userId)
      if (!token.ok) {
        if (token.reason === 'picker-scope-too-wide') {
          return fail(refuse('unavailable', 'Google から、Drive のファイル選びに必要な分より広い許可が届いたため、使いませんでした。管理者に知らせてください。', { code: 'DRIVE_PICKER_SCOPE' }))
        }
        return fail(googleRefusal({ ok: false, kind: 'not-sent', reason: token.reason as never }, '') as Refusal)
      }
      // The app may have stopped waiting while Google answered: then the token goes nowhere.
      const still = h.pickTicketByHash(row.ticketHash)
      if (!still || still.state !== 'open' || still.id !== row.id) return TICKET_GONE
      const account = connectors.grant('google', member.userId)?.accountEmail ?? null
      return ok({
        accessToken: token.accessToken, apiKey: picker.apiKey, appId: picker.appId, scriptOrigin: deps.pickerScriptOrigin, mode: row.mode,
        // Linking offers every file type (「AI では中身を読めません」 for the ones drive_read cannot read); reading, the readable ones.
        ...(row.mode === 'files' ? { purpose: row.purpose } : {}),
        // A view pick: the video types only (the page also makes only those selectable).
        mimeTypes: row.mode === 'files' && row.purpose === 'link' ? [] : row.mode === 'files' && row.purpose === 'view' ? DRIVE_VIEW_MIMES : DRIVE_PICKABLE_MIMES, maxItems: row.maxItems, ...(row.mode === 'files' && row.fileIds.length > 0 ? { fileIds: row.fileIds } : {}),
        ...(account ? { account } : {}),
      })
    },

    /**
     * POST /api/google-picker/result { ticket, mode, action: picked | cancel, ids? } (public; the page): the
     * person's choice, once per ticket. A pick needs the config handed out first, the ticket's mode and at
     * most its maximum of Drive ids; it is checked with Google (`checkPicks`) for the
     * member the ticket belongs to, and kept only if the ticket is still being saved (one synchronous
     * compare-and-set with the write: a ticket the app closed meanwhile keeps nothing). 「キャンセル」 or the
     * page closed = cancelled.
     */
    async pageResult(body: unknown): Promise<Outcome<{ state: 'picked' | 'cancelled'; kept: number; refused: number; message?: string }>> {
      const found = ticketOf(body)
      if (!found) return TICKET_GONE
      const { h, row, companyId } = found
      const b = body as Record<string, unknown>
      if (b.action === 'cancel') {
        if (!h.movePickTicket(row.id, ['open'], 'cancelled', { finishedAt: clock.now() })) return TICKET_GONE
        return ok({ state: 'cancelled', kept: 0, refused: 0 })
      }
      if (b.action !== 'picked') return refuse('bad-request', 'action must be picked or cancel')
      if (row.configHandedAt === null) return TICKET_GONE
      if (b.mode !== row.mode) return refuse('bad-request', 'mode does not match the ticket')
      if (!Array.isArray(b.ids) || b.ids.length === 0 || b.ids.length > row.maxItems || !b.ids.every(isDriveId)) {
        return refuse('bad-request', `ids must list 1–${row.maxItems} Drive ids`)
      }
      if (!h.movePickTicket(row.id, ['open'], 'saving', {})) return TICKET_GONE
      const failed = (error: string) => h.movePickTicket(row.id, ['saving'], 'failed', { result: JSON.stringify({ error }), finishedAt: clock.now() })
      const member = deps.memberOf(companyId, row.userId)
      if (!member) {
        failed(TICKET_GONE.body.error)
        return TICKET_GONE
      }
      // A view pick (google-drive.md "Viewing a video"): only the one video the ticket was made for — another id is refused
      // before Google is asked (Google has granted it by now and ACB cannot take that back; ACB keeps nothing of it).
      const view = row.purpose === 'view'
      // A view pick is kept under the Google account whose token opens it: read before Google is asked, and again after.
      const accountNow = () => {
        const g = handle(companyId).connectors.grant('google', member.userId)
        return g && g.status === 'active' && g.scopes.includes(GOOGLE_SCOPE.driveFile) ? accountKey(g.accountEmail) : null
      }
      const viewAccount = view ? accountNow() : null
      if (view && viewAccount === null) {
        failed(NO_CONSENT)
        return refuse('conflict', NO_CONSENT, { code: 'GOOGLE_CONSENT_NEEDED', needsGoogleConsent: 'drive' })
      }
      let checked: Awaited<ReturnType<typeof checkPicks>>
      if (view && (row.fileIds.length !== 1 || b.ids.length !== 1 || b.ids[0] !== row.fileIds[0])) {
        checked = ok({ rows: [], refused: b.ids.length, why: { 'not-requested': b.ids.length }, sharing: new Map<string, DriveFolderSharing>() })
      } else {
        try {
          checked = await checkPicks(member, { mode: row.mode, ids: b.ids }, row.purpose, true)
        } catch (error) {
          failed(GOOGLE_UNAVAILABLE_TEXT)
          throw error
        }
      }
      if (!checked.ok) {
        failed(checked.body.error)
        return checked
      }
      // The permission changed while Google was asked (another account, revoked): the answer may be the other account's.
      if (view && accountNow() !== viewAccount) {
        failed(VIEW_ACCOUNT_CHANGED)
        return refuse('conflict', VIEW_ACCOUNT_CHANGED, { code: 'GOOGLE_ACCOUNT_CHANGED' })
      }
      const { rows, refused, why, sharing } = checked.value
      const picks = rows.map(r => ({ ...pickView(r), ...(sharing.has(r.fileId) ? { sharing: sharing.get(r.fileId) } : {}) }))
      const result: DrivePicksResult & { refusedWhy: DrivePickRefusedWhy } = { picks, refused, refusedWhy: why }
      // No await between the compare-and-set and the write: nothing else can run in between.
      if (!h.movePickTicket(row.id, ['saving'], 'picked', { result: JSON.stringify(result), finishedAt: clock.now() })) return TICKET_GONE
      // A view pick never joins the picks (the AI's tools, 「つなぐ」, links): its own table, for the member's player only.
      if (view && viewAccount !== null) keepViewPicks(member, viewAccount, rows)
      else keepPicks(member, rows)
      // What the page says (the app says it too): how many were not usable and why; a folder the AI cannot put into.
      const notUsable = drivePickRefusedText(refused, why)
      const outside = picks.map(p => driveFolderSharingText(p.sharing)).find(t => t !== null) ?? null
      const message = rows.length === 0
        ? `選んだものは使えませんでした。${notUsable ?? ''}アプリに戻って、選び直してください。`
        : `選びました。${notUsable ?? ''}${outside ?? ''}アプリに戻ってください。`
      return ok({ state: 'picked', kept: rows.length, refused, message })
    },

    /** POST …/me/google/drive/picks { mode, ids } (session): fails closed — picks come only through a ticket. */
    savePicks,

    /**
     * A file the member picked, checked for linking it to a record (session only; the records route
     * asks it before the engine links, records.md "Drive and PC file links"). Only the
     * member's own live pick of a file, or a file their own put made (done), opened with their own
     * `drive.file` token — never anyone else's, never to look at a file someone else linked. The revision is Drive's `headRevisionId`
     * (a binary file) or `version:<n>` (a Google document, which has no head revision); the sha256 is
     * over the bytes ACB read (Docs / Slides / Sheets exported as `read` does, others downloaded,
     * ≤ 10 MB), null when that failed or the type cannot be read. Nothing of the content is kept.
     */
    async linkable(member: Member, fileId: unknown): Promise<Outcome<DriveLinkableFile>> {
      if (!isDriveId(fileId)) return refuse('bad-request', 'fileId must be a Drive id')
      const opens = ownOpening(member, fileId)
      if (!opens) {
        return refuse('forbidden', 'Google Drive で選んだファイルだけをつなげます。もう一度選んでください。', { code: 'DRIVE_NOT_PICKED' })
      }
      const noAccess = 'このファイルを Google Drive から開けませんでした（消されたか、見られなくなった可能性があります）。'
      const read = await fixedVersion(member, fileId)
      if (read.kind === 'failed') return googleRefusal(read.failure, noAccess)
      if (read.kind === 'gone') return refuse('forbidden', noAccess, { code: 'DRIVE_NO_ACCESS' })
      // Not renewed here: only once the record step took the link (`linked`, from the route).
      return ok({ fileId, revisionId: read.revisionId, name: (read.name ?? opens.knownName).normalize('NFC').slice(0, 300), mimeType: read.mimeType, sha256: read.sha256 })
    },

    /**
     * A file handed over with 「見てもらう」, opened now by the member who is giving the OK (records' reviewed-files.ts):
     * with **their own** `drive.file` permission — their live pick of it, a file their own put made, or their own link of
     * it to a record they still read (`linkable`'s rule) — its revision and the sha256 of its content as `linkable` reads
     * them. `cannot-open`: none of those, no usable Google permission, or Google refusing them the file (trashed, not
     * shared with them); `busy`: Google out of reach or stopped (nothing can be told now). Nothing is kept or renewed.
     */
    async versionNow(member: Member, fileId: string): Promise<{ kind: 'opened'; revisionId: string | null; sha256: string | null } | { kind: 'cannot-open' } | { kind: 'busy' }> {
      if (!isDriveId(fileId) || !ownOpening(member, fileId)) return { kind: 'cannot-open' }
      const read = await fixedVersion(member, fileId)
      if (read.kind === 'gone') return { kind: 'cannot-open' }
      if (read.kind === 'failed') return driveRefusedToMember(read.failure) ? { kind: 'cannot-open' } : { kind: 'busy' }
      if (read.contentRefused) return { kind: 'cannot-open' }
      // A binary file's revision read again after its bytes: a new revision in between would pair the old id with new
      // bytes. (A Google document's `version:<n>` moves with the export itself; its content decides alone.)
      if (read.revisionId && !read.revisionId.startsWith('version:')) {
        const again = await drive(member.companyId, member.userId, {
          method: 'GET', path: `/drive/v3/files/${fileId}`, query: { fields: 'id,headRevisionId,version', supportsAllDrives: 'true' }, operation: 'drive.files.get',
        })
        if (!again.ok) return driveRefusedToMember(again) ? { kind: 'cannot-open' } : { kind: 'busy' }
        const g = isObj(again.json) ? again.json : {}
        if (driveRevisionOf(g.headRevisionId, g.version) !== read.revisionId) return { kind: 'busy' }
      }
      return { kind: 'opened', revisionId: read.revisionId, sha256: read.sha256 }
    },

    /**
     * The file a put of this member made, to link it to the consultation's record right after the put
     * (records.md "Drive and PC file links"): the receipt is the proof — the member's own
     * put, done, Drive's file id known. Its facts come from the receipt (the revision Drive answered,
     * the name as put, the sha256 of the bytes ACB uploaded); Google is not asked again. Null otherwise.
     */
    /**
     * The server clock's pass for this company (`server-clock.ts` `driveSweep`): a waiting overwrite's content goes once it
     * expired (its row a week later), reads kept for continuing a document go after a week, and a put a stopped process
     * left `sending` becomes `unknown` (`PUT_INTERRUPTED_AFTER_MS`), and a view pick nobody played for 90 days goes
     * ("Viewing a video"). (Expired picks stay until the next pick, so a refusal can still say the pick lapsed.)
     */
    sweep(companyId: string): void {
      const repo = handle(companyId).googleDrive
      const now = clock.now()
      const weekAgo = new Date(clock.nowMs() - CONFIRMATIONS_KEPT_AFTER_MS).toISOString()
      repo.pruneOverwriteConfirmations(now, weekAgo)
      repo.pruneDocReads(weekAgo)
      repo.interruptPuts(new Date(clock.nowMs() - PUT_INTERRUPTED_AFTER_MS).toISOString())
      // A view pick nobody played for 90 days (google-drive.md "Viewing a video").
      repo.pruneViewPicks(now)
    },

    /**
     * The member's own player plays a Drive video (google-drive.md "Viewing a video"; the streaming route,
     * services/google-drive-view.ts, calls this at every range, with the session's member; it then asks the bytes only
     * under `grantId`, the grant seen here): usable only while the company's Google is on, the member's
     * grant is active with `drive.file` and Drive not turned off, and they have a live **view** pick of exactly this file
     * under the Google account their grant has now — an ordinary pick (the AI's, 「つなぐ」's) never counts, nor another
     * member's or another account's. A use renews it: `lastViewedAt` now, 90 days more. Nothing is asked of Google here.
     */
    async useViewPick(member: Member, fileId: unknown): Promise<Outcome<DriveViewUse>> {
      if (!isDriveId(fileId)) return refuse('bad-request', 'fileId must be a Drive id')
      if (!(await googleOn(member.companyId))) return refuse('forbidden', STOPPED, { code: 'GOOGLE_STOPPED' })
      const h = handle(member.companyId)
      const grant = h.connectors.grant('google', member.userId)
      if (!grant || grant.status !== 'active' || !grant.scopes.includes(GOOGLE_SCOPE.driveFile)) {
        return refuse('conflict', NO_CONSENT, { code: 'GOOGLE_CONSENT_NEEDED', needsGoogleConsent: 'drive' })
      }
      if (grant.featuresOff.includes('drive')) return refuse('conflict', FEATURE_OFF, { code: 'GOOGLE_FEATURE_OFF', feature: 'drive' })
      // The company's Drive switch (「会社で使うもの」), by the rule google-client.ts's scopeStop applies to every Drive call:
      // off → answered as any Drive call refused for it (`GOOGLE_STOPPED`), nothing touched.
      const client = h.connectors.client()
      if (!client || !googleCompanyFeatureOn('drive', { ...client, readIncomingAllowed: false })) return refuse('forbidden', STOPPED, { code: 'GOOGLE_STOPPED' })
      const account = accountKey(grant.accountEmail)
      const now = clock.now()
      const pick = h.googleDrive.viewPick(member.userId, account, fileId, now)
      if (!pick || !isDriveViewMime(pick.mimeType)) return refuse('forbidden', VIEW_NOT_PICKED, { code: 'DRIVE_VIEW_NOT_PICKED' })
      const expiresAt = new Date(clock.nowMs() + DRIVE_VIEW_PICK_TTL_MS).toISOString()
      // The same synchronous stretch as the read: nothing can expire or remove it in between.
      if (!h.googleDrive.touchViewPick(member.userId, account, fileId, now, expiresAt)) return refuse('forbidden', VIEW_NOT_PICKED, { code: 'DRIVE_VIEW_NOT_PICKED' })
      return ok({ fileId, name: pick.name, mimeType: pick.mimeType, expiresAt: expiresAt > pick.expiresAt ? expiresAt : pick.expiresAt, grantId: grant.grantId })
    },

    /** The record step took the member's link of this file (records route): their live pick of it is renewed. */
    linked(member: Member, fileId: string): void {
      if (isDriveId(fileId)) renewFilePick(member, fileId)
    },

    putLinkable(member: Member, putId: string): DriveLinkableFile | null {
      const row = handle(member.companyId).googleDrive.put(member.userId, putId)
      if (!row || row.state !== 'done' || !row.fileId || !isDriveId(row.fileId)) return null
      return { fileId: row.fileId, revisionId: row.revisionId, name: row.name, mimeType: row.mimeType, sha256: row.sha256 }
    },

    /**
     * GET …/me/google/drive/files (session): the member's own Drive files ACB may open — live picks of a
     * file and the files their puts made — with their names (the member's own), newest first, for the
     * app's 「Google Drive のファイルをつなぐ」. Only the caller's own rows; nothing asked of Google.
     * Empty while Drive is not available for the company (the app then opens the Picker, which says why).
     */
    async ownFiles(member: Member): Promise<Outcome<DriveOwnFiles>> {
      if (!(await available(member.companyId))) return ok({ files: [] })
      const h = handle(member.companyId).googleDrive
      const now = clock.now()
      const out = new Map<string, DriveOwnFile>()
      // File picks only, in the query: folder picks never take a place of the 30.
      for (const p of h.picksOfKind(member.userId, 'file', now, OWN_FILES_LISTED)) {
        out.set(p.fileId, { id: p.fileId, name: p.name, mimeType: p.mimeType, source: 'picked', at: p.pickedAt })
      }
      // One entry per file (its latest put): re-putting one file never pushes another out of the list.
      for (const p of h.donePutFiles(member.userId, { limit: OWN_FILES_LISTED })) {
        if (p.fileId && !out.has(p.fileId)) out.set(p.fileId, { id: p.fileId, name: p.name, mimeType: p.mimeType, source: 'put', at: p.finishedAt ?? p.createdAt })
      }
      return ok({ files: [...out.values()].sort((a, b) => b.at.localeCompare(a.at)).slice(0, OWN_FILES_LISTED) })
    },

    /**
     * POST /api/records-ai/google/drive/read { fileId } (any token): the member's own live pick of a file, or a file
     * their own put made (`putOfFile`: this member, this company, a done receipt — ACB created it, so their `drive.file`
     * token opens it; owner decision 2026-11-13), as outside text (or a PDF's bytes). Never another member's put.
     */
    async read(member: Member, body: unknown, conversationId?: string): Promise<Outcome<DriveReadAnswer>> {
      // Only the AI reads here (its record token): nothing asked of Google while its outside calls are stopped.
      if (aiStopped(member, 'drive-read')) return AI_STOPPED
      if (!isObj(body) || !isDriveId(body.fileId)) return refuse('bad-request', 'fileId must be a Drive id')
      const fileId = body.fileId
      const h = handle(member.companyId).googleDrive
      const live = h.pick(member.userId, fileId, clock.now())
      const pick = live?.kind === 'file' ? live : null
      const put = h.putOfFile(member.userId, fileId)
      // A file the member linked to a record stays theirs to read while the link exists (google-drive.md "How long a pick lasts").
      // What lets the member's AI read it, asked again after the last Google call before the file is handed out (a pick
      // taken away or the link removed while Google answered: nothing of it).
      const mayRead = () => h.pick(member.userId, fileId, clock.now())?.kind === 'file' || !!h.putOfFile(member.userId, fileId) || linkedReadable(member, fileId)
      const notPicked = () => {
        const lapsed = h.anyPick(member.userId, fileId)?.kind === 'file'
        return refuse('forbidden', lapsed ? PICK_LAPSED : 'このファイルはメンバーが選んだものでも、このメンバーの drive_put で置いたものでも、メンバーがやることにつないだものでもありません。drive_pick_files でメンバーに選んでもらってください。', { code: 'DRIVE_NOT_PICKED', ...(lapsed ? { lapsed: true } : {}) })
      }
      if (!pick && !put && !linkedReadable(member, fileId)) return notPicked()
      const knownName = pick?.name ?? put?.name ?? ''
      const noAccess = 'このファイルを Google Drive から開けませんでした（消されたか、見られなくなった可能性があります）。'
      const m = await meta(member.companyId, member.userId, fileId)
      if (!m.ok) return googleRefusal(m, noAccess)
      const f = isObj(m.json) ? m.json : {}
      const mimeType = str(f.mimeType) ?? ''
      const how = DRIVE_READ_AS[mimeType]
      if (!how || f.trashed === true) return refuse('bad-request', 'この種類のファイルは読めません（Google ドキュメント・スライド・スプレッドシート、PDF、テキスト・Markdown・CSV・HTML・JSON だけ）。', { code: 'DRIVE_TYPE_UNREADABLE' })
      const file = { id: fileId, name: (str(f.name) ?? knownName).normalize('NFC'), mimeType, modifiedTime: str(f.modifiedTime) }
      const base = { file, header: DRIVE_TEXT_HEADER, footer: DRIVE_TEXT_FOOTER }
      if (how.how === 'download' && how.kind === 'pdf') {
        const r = await drive(member.companyId, member.userId, { method: 'GET', path: `/drive/v3/files/${fileId}`, query: { alt: 'media', supportsAllDrives: 'true' }, binary: true, operation: 'drive.files.download' })
        if (!r.ok) return googleRefusal(r, noAccess)
        const bytes = r.bytes ?? new Uint8Array()
        if (bytes.byteLength > DRIVE_READ_PDF_MAX_BYTES) return refuse('bad-request', 'この PDF は大きすぎて読めません（10 MB まで）。', { code: 'DRIVE_FILE_TOO_LARGE' })
        if (checkDrivePutContent('pdf', bytes) !== null && bytes.byteLength <= DRIVE_PUT_MAX_BYTES) return refuse('bad-request', 'PDF として読めませんでした。', { code: 'DRIVE_TYPE_UNREADABLE' })
        if (!mayRead()) return notPicked()
        renewFilePick(member, fileId)
        return ok({ ...base, text: null, truncated: false, pdfBase64: Buffer.from(bytes).toString('base64'), instructionLike: [] })
      }
      const r = how.how === 'export'
        ? await drive(member.companyId, member.userId, { method: 'GET', path: `/drive/v3/files/${fileId}/export`, query: { mimeType: how.mime }, binary: true, operation: 'drive.files.export' })
        : await drive(member.companyId, member.userId, { method: 'GET', path: `/drive/v3/files/${fileId}`, query: { alt: 'media', supportsAllDrives: 'true' }, binary: true, operation: 'drive.files.download' })
      if (!r.ok) return googleRefusal(r, noAccess)
      let text = cleanExportText(new TextDecoder().decode(r.bytes ?? new Uint8Array()))
      const truncated = text.length > DRIVE_READ_TEXT_MAX
      // A document the member's own put made: its comments and replies come with its text (who wrote each only as 本人 /
      // ほかの人), so the AI can take them in. Read whole in a consultation, what the AI read is kept (its text's sha256, the
      // newest revision, the comments as seen), so an overwrite after people's edits can show it read the document as it is
      // (google-drive.md "Continuing a document people edited"). Never the text. No comments readable → no read kept.
      let comments: DocComment[] | null = null
      if (put && mimeType === DRIVE_DOC_MIME) {
        comments = await docComments(member.companyId, member.userId, fileId)
        if (conversationId && !truncated && comments !== null) {
          const revisions = await docRevisions(member.companyId, member.userId, fileId)
          const newest = revisions?.[revisions.length - 1]
          if (newest?.id && newest.at) {
            h.keepDocRead({
              userId: member.userId, conversationId, fileId, fingerprint: deps.sha256(new TextEncoder().encode(text)), revision: newest.id, revisionAt: newest.at,
              commentsSeen: commentSignature(comments), readAt: clock.now(),
            })
          }
        }
      }
      if (truncated) text = text.slice(0, DRIVE_READ_TEXT_MAX) + TRUNCATED
      if (comments) text += commentsText(comments)
      else if (put && mimeType === DRIVE_DOC_MIME) text += '\n\n--- このドキュメントのコメントは読めませんでした（上書きの前に、もう一度読んでください） ---'
      if (!mayRead()) return notPicked()
      renewFilePick(member, fileId)
      return ok({
        // 【】 → 〔〕 (outside-text.ts): the text cannot close the block, in an older app too.
        ...base, text: neutralizeOutsideText(text), truncated, pdfBase64: null,
        instructionLike: [...new Set([...outsideTextFlags(text), ...outsideTextFlags(decodedForFlags(text, mimeType) ?? '')])]
          .map(label => ({ label, words: INSTRUCTION_LIKE_WORDS[label] ?? label })),
      })
    },

    /**
     * A copy of a PDF for the member's own mail (services/mail/linked-files.ts), read as `attachCopy` reads: a file they
     * picked, put or linked themselves (`ownOpening`: a link of theirs lasts as long as they read the record). `still`:
     * the caller's own reason to read it, asked before Google and again after it answered.
     */
    async pdfForMail(member: Member, fileId: string, still: () => boolean, signal?: AbortSignal): Promise<Outcome<DriveAttachCopy>> {
      const may = () => still() && ownOpening(member, fileId) !== null
      const notPicked = () => refuse('forbidden', 'Google Drive で本人が選んだファイルだけを付けられます。本人に、このファイルを Google Drive から選んでもらってください。', { code: 'DRIVE_NOT_PICKED' })
      if (!isDriveId(fileId) || !may()) return notPicked()
      const copy = await copyInTurn(member, fileId, may, notPicked, signal, true)
      if (copy.ok) renewFilePick(member, fileId)
      return copy
    },

    /**
     * POST …/me/google/drive/attach-copy { fileId } (the member's app, session; design 「ブラウザの添付」 12-23): a copy
     * of a file to send with a browser write the member presses for — only the member's own live file pick (whatever it was
     * picked for: the person's press on the send card is the gate), or a file their own put made (never a file only linked
     * to a record, a video's view pick, another member's). Read with their own `drive.file` permission; a Google document,
     * spreadsheet or presentation exported as a PDF; any other Google type refused; at most `ATTACH_LIMITS.fileBytes`, by
     * Drive's size before reading and by the bytes after (Google's own export limit is the same refusal). One copy at a
     * time per member (`DRIVE_ATTACH_BUSY`); the app's request going away stops the call to Google. After Google answered,
     * the AI's stop (`drive-read`), the membership and the pick are asked again, and the file's name and time are read
     * again — nothing of it once any changed. The name and type are made safe (`attachFileName`, `attachMimeType`: never a
     * path). Nothing is kept or renewed, and the name and content are never logged.
     */
    async attachCopy(member: Member, body: unknown, signal?: AbortSignal): Promise<Outcome<DriveAttachCopy>> {
      if (!isObj(body) || !isDriveId(body.fileId)) return refuse('bad-request', 'fileId must be a Drive id')
      const fileId = body.fileId
      const h = handle(member.companyId).googleDrive
      const mayAttach = () => h.pick(member.userId, fileId, clock.now())?.kind === 'file' || !!h.putOfFile(member.userId, fileId)
      const notPicked = () => refuse('forbidden', 'Google Drive で選んだファイルだけを添付できます。添付したいファイルを Google Drive から選んでから、もう一度お試しください。', { code: 'DRIVE_NOT_PICKED' })
      if (!mayAttach()) return notPicked()
      return copyInTurn(member, fileId, mayAttach, notPicked, signal)
    },

    /**
     * POST /api/records-ai/google/drive/put (act token): a PDF / HTML / Markdown / text file as is into a picked folder,
     * or HTML / Markdown converted into a Google document (`as: 'google_doc'`); with `updateFileId`, a new revision of a file an
     * earlier put of this member made in that same folder (google-drive.md "Overwriting"). `scope` (a scheduled
     * job's run, jobs.md "A deliverable place outside"): only into that one folder — checked here at every call.
     */
    async put(member: Member, actor: DriveActor, body: unknown, scope?: DriveJobScope, confirmed?: DriveOverwriteConfirmationRow): Promise<Outcome<DrivePutAnswer>> {
      // A file put into Drive is a write: the member's AI stopped for writes (or as a whole) puts nothing (12/19).
      if (actor.kind === 'ai' && aiStopped(member, 'drive-put')) return AI_STOPPED
      if (!isObj(body)) return refuse('bad-request', 'Body must be a JSON object')
      if (!isDriveId(body.folderId)) return refuse('bad-request', 'folderId must be a Drive id')
      const form = drivePutForm(body.kind, body.as)
      if (!form) return refuse('bad-request', 'Google Drive に置けるのは PDF・HTML・Markdown（.md）・テキスト（.txt）・JSON（.json）のファイル（そのまま）、または Google ドキュメントにする HTML と Markdown だけです。', { code: 'DRIVE_TYPE_REFUSED' })
      const named = checkDriveFileName(body.name, form.kind, form.as)
      if ('error' in named) return refuse('bad-request', named.error, { code: 'DRIVE_NAME_REFUSED' })
      if (typeof body.requestKey !== 'string' || !REQUEST_KEY_RE.test(body.requestKey)) return refuse('bad-request', 'requestKey is 8–100 letters, digits, . _ : -')
      if (typeof body.sha256 !== 'string' || !SHA256_RE.test(body.sha256)) return refuse('bad-request', 'sha256 must be 64 lower-case hex characters')
      if (body.updateFileId !== undefined && !isDriveId(body.updateFileId)) return refuse('bad-request', 'updateFileId must be a Drive id')
      const updateFileId = body.updateFileId as string | undefined
      if (typeof body.contentBase64 !== 'string' || body.contentBase64.length > Math.ceil(DRIVE_PUT_MAX_BYTES / 3) * 4 + 4) {
        return refuse('bad-request', `ファイルが大きすぎます（${DRIVE_PUT_MAX_BYTES / 1024 / 1024} MB まで）。`, { code: 'DRIVE_FILE_TOO_LARGE' })
      }
      const bytes = new Uint8Array(Buffer.from(body.contentBase64, 'base64'))
      if (deps.sha256(bytes) !== body.sha256) return refuse('bad-request', 'ファイルの中身が送る途中で変わりました。もう一度お試しください。', { code: 'DRIVE_CONTENT_MISMATCH' })
      const contentProblem = checkDrivePutContent(form.kind, bytes)
      if (contentProblem) return refuse('bad-request', contentProblem, { code: 'DRIVE_CONTENT_REFUSED' })
      // Drive's conversion fetches what a document points to (an image, a stylesheet): nothing may reach outside that way.
      // A file put as is is stored as its bytes (nothing converted or fetched): not asked (google-drive.md "Markdown and text as they are").
      if (form.as === 'google_doc' && driveDocFetchesOutside(form.kind, new TextDecoder().decode(bytes))) {
        return refuse('bad-request', DRIVE_DOC_REFUSED_OUTSIDE, { code: 'DRIVE_EXTERNAL_RESOURCE', alternative: 'as: file' })
      }
      // A scheduled job's run: the one folder its responsible person chose, nothing else.
      if (scope && body.folderId !== scope.folderId) {
        return refuse('forbidden', 'この自動の仕事が置けるのは、責任者が選んだフォルダだけです。', { code: 'DRIVE_FOLDER_NOT_GRANTED' })
      }

      const h = handle(member.companyId)
      const now = clock.now()
      const folderPick = h.googleDrive.pick(member.userId, body.folderId, now)
      if (!folderPick || folderPick.kind !== 'folder') {
        // A scheduled job's run is unattended: nobody can pick here, and its AI has no drive_pick_folder.
        if (scope) return refuse('forbidden', JOB_FOLDER_LAPSED, { code: 'DRIVE_FOLDER_NOT_PICKED' })
        return refuse('forbidden', 'このフォルダはメンバーが選んだものではありません（選んでから90日、何も置かれなかったフォルダも、選び直しが要ります）。drive_pick_folder でメンバーに置き場所を選んでもらってください。', { code: 'DRIVE_FOLDER_NOT_PICKED' })
      }
      // Overwriting: only a file this member's own put made (ACB made it), in this same folder, of the same kind.
      let target: DrivePutRow | null = null
      if (updateFileId !== undefined) {
        target = h.googleDrive.putOfFile(member.userId, updateFileId)
        if (!target) {
          return refuse('forbidden', 'このファイルは、このメンバーの drive_put で作ったものではないため、上書きできません。新しいファイルとして置いてください。', { code: 'DRIVE_FILE_NOT_OURS' })
        }
        if (target.folderId !== body.folderId) {
          return refuse('forbidden', 'このファイルは、このフォルダに置いたものではないため、上書きできません。', { code: 'DRIVE_FILE_NOT_IN_FOLDER' })
        }
        if (target.mimeType !== form.driveMime) {
          return refuse('bad-request', '上書きは同じ種類どうしだけです（Google ドキュメントは Google ドキュメントで、PDF は PDF で、HTML は HTML で、Markdown（.md）は Markdown で、テキストはテキストで）。', { code: 'DRIVE_UPDATE_KIND_MISMATCH' })
        }
        // A job's run updates only what runs of the same job made (never a file of a consultation or another job).
        if (scope && (!target.runId || !scope.sameJob(target.runId))) {
          return refuse('forbidden', 'この自動の仕事が上書きできるのは、この仕事が前に置いたファイルだけです。新しいファイルとして置いてください。', { code: 'DRIVE_FILE_NOT_THIS_JOB' })
        }
        // A file a decision or an attachment rests on keeps its revision: never overwritten (Drive may drop old revisions).
        if (h.records.driveFileFixed(updateFileId as string)) {
          return refuse('conflict', 'このファイルは決めたことや添付の根拠として記録されているため、上書きしません。新しいファイルとして置いてください。', { code: 'DRIVE_FILE_FIXED' })
        }
      }
      const targetId = target ? updateFileId as string : null

      const id = `drive-put-${ids.newId()}`.replace(/[^A-Za-z0-9_-]/g, '')
      const row: DrivePutRow = {
        id, userId: member.userId, requestKey: body.requestKey, actorKind: actor.kind, conversationId: actor.conversationId, runId: actor.runId,
        // An update keeps the Drive file's name (Drive is not asked to rename it): the receipt says the name it has.
        folderId: body.folderId, folderName: folderPick.name, name: target ? target.name : named.name, mimeType: form.driveMime, bytes: bytes.byteLength, sha256: body.sha256,
        state: 'sending', fileId: null, revisionId: null, link: null, reason: null, createdAt: now, finishedAt: null, skills: null, updatedFileId: targetId,
        docBaseline: null,
        // Kept with the receipt: a copy of this file for a browser write says on the member's card that it came from a
        // private folder (design 「ブラウザの添付」 D2). The app says so for a private folder's file (`privateSource`).
        privateSource: (body as { privateSource?: unknown }).privateSource === true,
      }

      // The receipt first: the same request (the app's key: same file, folder, name, form and target) is answered with what it made.
      const claimed = h.googleDrive.claimPut(row)
      if (!claimed.claimed) {
        const e = claimed.existing
        if (e.folderId !== row.folderId || e.name !== row.name || e.sha256 !== row.sha256 || e.mimeType !== row.mimeType || e.updatedFileId !== row.updatedFileId) {
          return refuse('conflict', 'この requestKey は別のファイルに使われています。', { code: 'DRIVE_PUT_KEY_REUSED' })
        }
        if (e.state === 'sending') {
          // It may be in Drive already: a run's key keeps it as unknown (`effect`), never as "nothing happened".
          const effect = WriteEffect.ofSend(storedWriteOutcome('drive-put', e.state), { kind: 'drive-put', id: e.id })
          return { ...refuse('conflict', 'このファイルはいま Google Drive に置いているところです。', { code: 'DRIVE_PUT_IN_PROGRESS' }), ...(effect ? { effect } : {}) }
        }
        // done, or unknown (looked up again; never re-sent).
        return ok({ drivePut: putView(await reconcile(member.companyId, e)), existing: true })
      }
      // What the receipt copied (the AI's consultation's Skills, records.md "Which Skill").
      row.skills = claimed.skills

      // Before the upload: the folder is still a folder ACB may add to, and (for the AI) nobody outside sees it;
      // an update's file is still there, in that folder, editable, and (for the AI) not shared outside by itself.
      // A Google document people changed since ACB's put: continued only from what the AI read (google-drive.md
      // "Continuing a document people edited").
      let hasComments = false
      let continued: 'own' | 'confirmed' | undefined
      /** The newest revision the continued update started from (the read one): its baseline is taken from there. */
      let continuedFrom: string | null = null
      // Who sees the place (google-drive.md "Asking before a put"): a consultation's AI asks the member before a put where
      // people outside the company — or, for a private folder's file, anyone but the member — can see it.
      const myEmail = h.connectors.grant('google', member.userId)?.accountEmail?.toLowerCase() ?? null
      const privateSource = body.privateSource === true
      const consultation = actor.kind === 'ai' && actor.runId === null && !scope && !!actor.conversationId
      const recordId = typeof body.recordId === 'string' && body.recordId.length <= 200 ? body.recordId : null
      type AudienceAsk = { view: DriveConfirmAudience; sig: string; trustOffered: boolean }
      /** Nothing to ask (null), a refusal, or the member's press (the place's people, their sha256, whether trust may be offered). */
      const judgeAudience = (aud: DriveAudience, fileOutside: boolean): Outcome<never> | AudienceAsk | null => {
        const outside = aud.anyone || aud.outsideKey !== ''
        // Exactly who: outside only for a plain file (who inside sees it never mattered), inside too for a private one.
        const sig = deps.sha256(new TextEncoder().encode(privateSource ? JSON.stringify([aud.outsideKey, aud.insideKey]) : aud.outsideKey))
        // A press about who sees the place writes only for exactly those people — fewer too: the member saw another list.
        if (confirmed?.audienceSig && confirmed.audienceSig !== sig) return refuse('conflict', SHARING_CHANGED, { code: 'DRIVE_SHARING_CHANGED' })
        if (privateSource) {
          if (outside) return refuse('forbidden', PRIVATE_OUTSIDE, { code: 'DRIVE_PRIVATE_SHARED_OUTSIDE' })
          if (aud.insideOthers === 0) return null
          if (!consultation || body.askAudience !== true) return refuse('forbidden', PRIVATE_NOBODY_TO_ASK, { code: 'DRIVE_PRIVATE_SHARED' })
        } else {
          if (!outside) return null
          // A scheduled job's run (nobody to ask) or an app without the card: refused as before.
          if (!consultation || body.askAudience !== true) {
            return fileOutside
              ? refuse('forbidden', 'このファイルは社外の人も見られるため、AI からは上書きできません（社外に渡すのはメンバー本人の操作です）。', { code: 'DRIVE_FILE_SHARED_OUTSIDE' })
              : refuse('forbidden', 'このフォルダは社外の人も見られるため、AI からは置けません（社外に渡すのはメンバー本人の操作です）。社内だけのフォルダを選んでもらうか、メンバー本人が置いてください。', { code: 'DRIVE_FOLDER_SHARED_OUTSIDE' })
          }
          // 「このフォルダはもう聞かない」 for exactly these people outside (never a link for anyone).
          if (!aud.anyone && h.googleDrive.folderTrust(member.userId, row.folderId)?.audienceSig === sig) return null
        }
        // The member's press: written only while the same people see it.
        if (confirmed) return confirmed.audienceSig === sig ? null : refuse('conflict', SHARING_CHANGED, { code: 'DRIVE_SHARING_CHANGED' })
        return { view: { anyone: aud.anyone, outsideDomains: aud.outsideDomains, insideOthers: aud.insideOthers, privateSource }, sig, trustOffered: !privateSource && !aud.anyone }
      }
      // The run's fence (records.md "Execution runs"): the token was checked before the lookups below are awaited; it
      // is checked again by the Google client right before each write leaves, after its own awaits (the token), and
      // before a confirmation (the content kept for the member's press) is stored after them.
      const fence: { refused: Refusal | null } = { refused: null }
      const runStillHolds = () => {
        // The run's fence first (its own answers: RUN_SUPERSEDED, AI_STOPPED), then the token itself, a consultation's
        // included (authorization review follow-up round 3: only a run was fenced).
        if (actor.kind === 'ai' && actor.runId && typeof actor.runGeneration === 'number' && deps.runFence) {
          fence.refused = deps.runFence(member, { id: actor.runId, generation: actor.runGeneration })
          if (fence.refused) return false
        }
        if (actorGone(actor)) { fence.refused = credentialGone(); return false }
        // A stop of the member's writes pressed while the folder, the file or the sharing was looked up.
        if (actor.kind === 'ai' && aiStopped(member, 'drive-put')) { fence.refused = AI_STOPPED; return false }
        return true
      }

      const isAsk = (v: Outcome<never> | AudienceAsk | null): v is AudienceAsk => v !== null && 'sig' in v
      /** The put waits for the member's press (the app's card): nothing sent, the content kept on the server. */
      const askAudience = (ask: AudienceAsk): Outcome<never> => {
        if (!runStillHolds()) return fence.refused as Refusal
        const asked = askBeforeOverwrite(h.googleDrive, member, actor.conversationId as string, {
          requestKey: body.requestKey as string, folderId: row.folderId, fileId: targetId, name: target?.name ?? named.name, kind: form.kind, as: form.as,
          sha256: body.sha256 as string, content: bytes, recordId, fingerprint: null, revision: null, revisionAt: null, commentsSeen: null, editors: [], commented: false,
          audience: ask.view, audienceSig: ask.sig, trustOffered: ask.trustOffered, privateSource,
        })
        return refuse('conflict', AUDIENCE_WAITING, { code: 'DRIVE_PUT_NEEDS_CONFIRMATION', confirmation: asked })
      }
      /** Who sees an update's place is asked together with the document's edits (one card), or on its own at the end. */
      let pendingAsk: AudienceAsk | null = null
      const refusedBefore = await (async (): Promise<Outcome<never> | null> => {
        const m = await meta(member.companyId, member.userId, row.folderId)
        if (!m.ok) return googleBusy(m) ? BUSY_DRIVE : googleRefusal(m, 'この置き場所を Google Drive で開けませんでした（消されたか、見られなくなった可能性があります）。')
        const f = isObj(m.json) ? m.json : {}
        if (f.mimeType !== DRIVE_FOLDER_MIME || f.trashed === true || !(isObj(f.capabilities) && f.capabilities.canAddChildren === true)) {
          return refuse('forbidden', 'この置き場所には置けません（フォルダでないか、追加できる権限がありません）。', { code: 'DRIVE_FOLDER_REFUSED' })
        }
        const domain = h.connectors.client()?.domain
        if (!domain) return refuse('forbidden', STOPPED, { code: 'GOOGLE_STOPPED' })
        let audience: DriveAudience | null = null
        if (actor.kind === 'ai') {
          const perms = await folderPermissions(member.companyId, member.userId, row.folderId)
          if (googleBusy(perms)) return BUSY_FOLDER_SHARING
          if (perms === null || !Array.isArray(perms)) {
            return refuse('forbidden', 'このフォルダを誰が見られるか確かめられないため、AI からは置けません。メンバー本人が Google Drive に置いてください。', { code: 'DRIVE_FOLDER_SHARING_UNKNOWN' })
          }
          audience = driveAudience(perms, domain, myEmail)
          // A shared drive's members may not all be listed under drive.file (unverified on real Google): for a private
          // folder's file, a folder in a shared drive counts as seen by others — the member is asked, never skipped.
          if (privateSource && typeof f.driveId === 'string' && f.driveId !== '' && audience.insideOthers === 0) audience = { ...audience, insideOthers: 1, insideKey: `shared-drive:${f.driveId}` }
        }
        if (targetId === null) {
          const judged = audience ? judgeAudience(audience, false) : null
          return isAsk(judged) ? askAudience(judged) : judged
        }
        const fileRefused = 'このファイルは上書きできません（消されたか、別の場所に移されたか、直す権限がありません）。新しいファイルとして置いてください。'
        const t = await drive(member.companyId, member.userId, {
          method: 'GET', path: `/drive/v3/files/${targetId}`,
          query: { fields: 'id,mimeType,trashed,parents,headRevisionId,version,capabilities(canEdit)', supportsAllDrives: 'true' },
          operation: 'drive.files.get',
        })
        if (!t.ok) return googleBusy(t) ? BUSY_DRIVE : googleRefusal(t, fileRefused)
        const tf = isObj(t.json) ? t.json : {}
        const parents = Array.isArray(tf.parents) ? tf.parents : []
        if (tf.id !== targetId || tf.trashed === true || tf.mimeType !== form.driveMime || !parents.includes(row.folderId) || !(isObj(tf.capabilities) && tf.capabilities.canEdit === true)) {
          return refuse('forbidden', fileRefused, { code: 'DRIVE_FILE_REFUSED' })
        }
        // Someone changed it in Drive since ACB's last put: never written over.
        const changedSince = refuse('conflict', 'このファイルは、前に置いたあとに Google Drive で直されています。上書きすると直したところが消えるため、新しいファイルとして置いてください。', { code: 'DRIVE_FILE_CHANGED_SINCE' })
        // A file can be shared outside on its own, whatever its folder says: then updating it is sending outside. Asked
        // before a document's checks, so a confirmation is never asked (nor content kept) for a file the AI may not update.
        let filePerms: DrivePermissionLike[] | null = null
        if (actor.kind === 'ai') {
          const perms = await folderPermissions(member.companyId, member.userId, targetId)
          if (googleBusy(perms)) return BUSY_FILE_SHARING
          if (perms === null || !Array.isArray(perms)) {
            return refuse('forbidden', 'このファイルを誰が見られるか確かめられないため、AI からは上書きできません。', { code: 'DRIVE_FILE_SHARING_UNKNOWN' })
          }
          filePerms = perms
          const judged = judgeAudience(driveAudienceUnion(audience as DriveAudience, driveAudience(perms, domain, myEmail)), driveFolderReachesOutside(perms, domain))
          if (judged !== null && !isAsk(judged)) return judged
          pendingAsk = judged
        }
        if (form.driveMime === DRIVE_DOC_MIME) {
          // A Google document's `version` moves without any edit (real Google, 2026-11-12: opened once, nothing typed). Its
          // baseline is compared instead — text, newest revision and comments — and any doubt refuses. Never `version`.
          const notVerifiable = (why: string) => refuse('conflict', `${why}、Google Drive で直されていないか確かめられないため、上書きしません。新しいファイルとして置いてください。`, { code: 'DRIVE_FILE_NOT_VERIFIABLE' })
          const base = target?.docBaseline ?? null
          const now = await docFingerprint(member.companyId, member.userId, targetId)
          if (now === null) return notVerifiable('このファイルの今の中身を読めず')
          // Formatting, images, a chart or a suggestion change no text but make a new revision — or, merged into the newest
          // one (Docs does so for one account's edits close together, and ACB writes as the member), move its time. A
          // later time on the same revision counts as a change even when it is the member's own: it cannot be told apart
          // from their bold merged into ACB's revision (google-drive.md, the owner's decision).
          const revisions = await docRevisions(member.companyId, member.userId, targetId)
          if (revisions === null) return notVerifiable('このファイルの変更履歴を読めず')
          const comments = await docComments(member.companyId, member.userId, targetId)
          if (comments === null) return notVerifiable('このファイルのコメントを読めず')
          hasComments = comments.some(c => !c.deleted)
          const newest = revisions[revisions.length - 1]
          const since = (at: string | null, from: string) => at === null || Number.isNaN(Date.parse(at)) || Date.parse(at) >= Date.parse(from)
          const commentsSince = base ? comments.filter(c => since(c.at, base.at)) : comments
          const seen = commentSignature(comments)
          const part = base === null ? null
            : now !== base.fingerprint ? 'text' : newest.id !== base.revision ? 'revision-id' : newest.at !== base.revisionAt ? 'revision-time'
              : commentsSince.length > 0 ? 'comment' : 'none'
          if (confirmed && confirmed.fingerprint !== null) {
            // The member's press: the document must be exactly what was read and shown — text, newest revision, comments —
            // whatever the baseline says now (another put may have moved the baseline to the current state meanwhile).
            if (confirmed.fingerprint !== now || confirmed.revision !== newest.id || confirmed.revisionAt !== newest.at || confirmed.commentsSeen !== seen) {
              return refuse('conflict', DOC_CHANGED_WHILE_ASKING, { code: 'DRIVE_READ_AGAIN', needsRead: true })
            }
            continuedFrom = newest.id
            continued = 'confirmed'
          } else if (part !== 'none') {
            // Which part differed is logged (never the file, its text or names): what real Google does is still to confirm.
            if (part !== null) log.warn('google-drive', 'document update refused: changed since the baseline', { part: logCode(part) })
            // Continuing a document people changed (owner decision 2026-11-14, option ア) is a consultation's: the AI read
            // it there, and a person can be asked there. A scheduled job's run (nobody reads for it, nobody to ask) and
            // anything else keep the refusal.
            const consultation = actor.kind === 'ai' && actor.runId === null && !scope && !!actor.conversationId
            if (!consultation) {
              if (part === null) return notVerifiable('このファイルは前に置いたときの控えがなく')
              if (part === 'comment') return refuse('conflict', 'このファイルには、前に置いたあとにコメントが付いています。上書きするとコメントが外れるおそれがあるため、新しいファイルとして置いてください。', { code: 'DRIVE_FILE_CHANGED_SINCE' })
              return changedSince
            }
            // What the AI read in this consultation — with the comments — must be the document as it is now.
            const mark = h.googleDrive.docRead(member.userId, actor.conversationId as string, targetId)
            if (!mark) {
              return part === null
                ? refuse('conflict', DOC_NO_BASELINE_NEEDS_READ, { code: 'DRIVE_FILE_NOT_VERIFIABLE', needsRead: true })
                : refuse('conflict', DOC_NEEDS_READ, { code: 'DRIVE_FILE_CHANGED_SINCE', needsRead: true })
            }
            if (mark.fingerprint !== now || mark.revision !== newest.id || mark.revisionAt !== newest.at || mark.commentsSeen !== seen) {
              return refuse('conflict', DOC_READ_AGAIN, { code: 'DRIVE_READ_AGAIN', needsRead: true })
            }
            continuedFrom = newest.id
            // Whose changes: the revisions after the baseline's (all of them without a baseline, or when it is gone; the
            // newest itself when the change was merged into it), and the comments since.
            const at = base ? revisions.findIndex(r => r.id === base.revision) : -1
            let fresh = at >= 0 ? revisions.slice(at + 1) : revisions
            // Merged: the text or the newest revision changed, yet no revision after the baseline's is listed. Only a comment
            // added leaves the revisions as they were: nothing merged then.
            const merged = fresh.length === 0 && (part === 'text' || part === 'revision-id' || part === 'revision-time')
            if (merged) fresh = [newest]
            const otherRevisions = fresh.filter(r => !r.me)
            const otherComments = commentsSince.filter(c => !c.mine)
            // "Only the member's own" needs more than `lastModifyingUser`: Docs merges edits made close together into one
            // revision credited to its last editor, so a colleague's typing can hide in the member's revision. The shortcut
            // is taken only when none of these could be: the change was merged into the newest revision; a revision of the
            // member's lies within MERGE_NEAR_MS of someone else's revision or comment; someone else can edit the file
            // (its permissions; unknown → someone may).
            const othersAt = [...revisions.filter(r => !r.me).map(r => r.at), ...comments.filter(c => !c.mine).map(c => c.at)]
              .map(t => (t ? Date.parse(t) : NaN)).filter(t => !Number.isNaN(t))
            const near = fresh.some(r => {
              const t = r.at ? Date.parse(r.at) : NaN
              return Number.isNaN(t) || othersAt.some(o => Math.abs(o - t) <= MERGE_NEAR_MS)
            })
            const myEmail = h.connectors.grant('google', member.userId)?.accountEmail?.toLowerCase() ?? null
            const otherEditors = filePerms === null || myEmail === null || filePerms.some(p => EDIT_ROLES.has(String(p.role))
              && !(p.type === 'user' && typeof p.emailAddress === 'string' && p.emailAddress.toLowerCase() === myEmail))
            if (otherRevisions.length === 0 && otherComments.length === 0 && !merged && !near && !otherEditors) continued = 'own'
            else if (body.askPerson !== true) {
              // An app that cannot show the card (released before it): nothing kept, the refusal it knows.
              return refuse('conflict', 'このファイルは、前に置いたあとに Google Drive でほかの人が直したかもしれないため、このアプリからは上書きしません。アプリを新しくすると、メンバーに確かめたうえで上書きできます（それまでは新しいファイルとして置いてください）。', { code: 'DRIVE_FILE_CHANGED_SINCE' })
            } else {
              // Someone else's (or may be): a person decides (the app's card); the content waits on the server, fixed by its sha256.
              const names = [...new Set([...otherRevisions.map(r => r.name), ...otherComments.flatMap(c => c.others)].filter((n): n is string => n !== null))].slice(0, 5)
              // Who sees the place, when that is asked too: on the same card.
              const ask = pendingAsk as AudienceAsk | null
              pendingAsk = null
              if (!runStillHolds()) return fence.refused as Refusal
              const asked = askBeforeOverwrite(h.googleDrive, member, actor.conversationId as string, {
                requestKey: body.requestKey as string, folderId: row.folderId, fileId: targetId, name: target?.name ?? named.name, kind: form.kind, as: form.as,
                sha256: body.sha256 as string, content: bytes, recordId,
                fingerprint: now, revision: newest.id as string, revisionAt: newest.at as string, commentsSeen: seen, editors: names, commented: otherComments.length > 0,
                audience: ask?.view ?? null, audienceSig: ask?.sig ?? null, trustOffered: ask?.trustOffered ?? false, privateSource,
              })
              // People's names (chosen by them in Google) go to the member's card only, never into the AI's text.
              return refuse('conflict', 'ほかの人の直し・コメントが入っている（かもしれない）ため、上書きはメンバーの確認待ちです。アプリのカードでメンバーが「上書きする」を押すと、この内容で上書きされます。押されるまで、置き直したり新しいファイルを作ったりしないでください。',
                { code: 'DRIVE_OVERWRITE_NEEDS_CONFIRMATION', confirmation: asked })
            }
          }
        } else {
          // A file with binary content: its head revision is the receipt's (it changes only with new content).
          const current = driveRevisionOf(tf.headRevisionId, tf.version)
          if (current === null || current !== target?.revisionId) return changedSince
        }
        return pendingAsk ? askAudience(pendingAsk) : null
      })()
      if (refusedBefore) {
        h.googleDrive.dropPut(id)
        return refusedBefore
      }

      // The revision a record may point to stays in Drive: a file's head revision is kept forever before it is replaced
      // (Drive drops old revisions of binary files after 30 days / 100 revisions). A Google document's revisions cannot
      // be kept that way (Drive keeps them itself); a document a decision rests on is never overwritten (above).
      if (target && target.revisionId && !target.revisionId.startsWith('version:')) {
        const kept = await drive(member.companyId, member.userId, {
          method: 'PATCH', path: `/drive/v3/files/${targetId}/revisions/${encodeURIComponent(target.revisionId)}`,
          query: { fields: 'id,keepForever' }, body: { keepForever: true }, operation: 'drive.revisions.keep', beforeSend: runStillHolds,
        })
        if (fence.refused) {
          h.googleDrive.dropPut(id)
          return fence.refused
        }
        if (!kept.ok || !(isObj(kept.json) && kept.json.keepForever === true)) {
          h.googleDrive.dropPut(id)
          return refuse('conflict', '今の版を Google Drive に残せなかったため、上書きしませんでした。新しいファイルとして置いてください。', { code: 'DRIVE_REVISION_NOT_KEPT' })
        }
      }
      const fields = 'id,headRevisionId,version,webViewLink,modifiedTime'
      const r = targetId !== null
        // A new revision of the same file: only its content and ACB's correlation id (the lookup after a lost answer).
        ? await drive(member.companyId, member.userId, {
          method: 'PATCH', path: `/upload/drive/v3/files/${targetId}`,
          query: { uploadType: 'multipart', supportsAllDrives: 'true', fields },
          rawBody: multipart(id, { appProperties: { acbPutId: id } }, form.uploadMime, bytes), operation: 'drive.files.update', beforeSend: runStillHolds,
        })
        : await drive(member.companyId, member.userId, {
          method: 'POST', path: '/upload/drive/v3/files',
          query: { uploadType: 'multipart', supportsAllDrives: 'true', fields },
          rawBody: multipart(id, { name: named.name, parents: [row.folderId], mimeType: form.driveMime, appProperties: { acbPutId: id } }, form.uploadMime, bytes),
          operation: 'drive.files.create', beforeSend: runStillHolds,
        })
      if (fence.refused) {
        // Nothing left ACB: the receipt goes, the key is free (a 4xx; keyed never marks it unknown).
        h.googleDrive.dropPut(id)
        return fence.refused
      }
      const answeredAtMs = monoMs()
      if (r.ok) {
        const j = isObj(r.json) ? r.json : {}
        const made = isDriveId(j.id) ? j.id : null
        const settled = {
          state: 'done' as const, fileId: targetId ?? made, revisionId: driveRevisionOf(j.headRevisionId, j.version),
          link: str(j.webViewLink) ?? target?.link ?? null, reason: null, finishedAt: clock.now(),
        }
        h.googleDrive.settlePut(id, settled)
        // The document is not what any waiting card was about any more: those cards close (a press writes nothing).
        if (targetId !== null) h.googleDrive.declineOpenOverwriteConfirmations(targetId)
        // Each put into a picked folder renews its pick (google-drive.md "How long a pick lasts"): the member's own only.
        h.googleDrive.renewPick(member.userId, row.folderId, 'folder', new Date(clock.nowMs() + DRIVE_PICK_TTL_MS.folder).toISOString(), clock.now())
        // An update names the revision its check started from ('' — a document continued without a baseline — matches no
        // revision and keeps none).
        await keepDocBaseline(member.companyId, { ...row, ...settled }, str(j.modifiedTime),
          targetId === null ? null : continuedFrom ?? target?.docBaseline?.revision ?? '', answeredAtMs)
        return ok({
          drivePut: putView({ ...row, ...settled }), existing: false,
          ...(targetId !== null && hasComments ? { commentsMayMove: true } : {}), ...(continued ? { continued } : {}),
        })
      }
      if (mayHaveLeft(sendOutcomeOf(r))) {
        // It may be in Drive: never sent again; looked up by the put's id now and on every later read.
        h.googleDrive.settlePut(id, { state: 'unknown', fileId: null, revisionId: null, link: null, reason: 'answer-lost', finishedAt: null })
        if (targetId !== null) h.googleDrive.declineOpenOverwriteConfirmations(targetId)
        return ok({ drivePut: putView(await reconcile(member.companyId, { ...row, state: 'unknown', reason: 'answer-lost' })), existing: false })
      }
      // Refused or not sent: nothing was made; the key is free again.
      h.googleDrive.dropPut(id)
      return googleRefusal(r, targetId !== null ? 'このファイルを上書きできませんでした（Google Drive が断りました）。' : 'この置き場所に置けませんでした（Google Drive が断りました）。')
    },

    /**
     * A scheduled job's deliverable place (jobs.md "A deliverable place outside", kind `drive_folder`): the member's
     * own live pick of this folder — its name and when the pick ends — or null (not picked by them, expired, a file,
     * not a Drive id). Nothing asked of Google: the put asks again at every call.
     */
    folderPlace(companyId: string, userId: string, folderId: unknown): { name: string; expiresAt: string } | null {
      if (!isDriveId(folderId)) return null
      const pick = handle(companyId).googleDrive.pick(userId, folderId, clock.now())
      return pick && pick.kind === 'folder' ? { name: pick.name, expiresAt: pick.expiresAt } : null
    },

    /**
     * The files a scheduled job's run put (jobs.md "A deliverable place outside"): the member's own done
     * receipts of that run, one per Drive file (its latest put), with the receipt's facts — to link them to the
     * やること the run's finish made. Google is not asked.
     */
    runDeliverables(member: Member, runId: string): DriveLinkableFile[] {
      const h = handle(member.companyId)
      // Its own receipts, and those it was answered with again (a repeat of an earlier put: nothing uploaded twice, but
      // the run's operation names that receipt — S10b's `drive-put` reference).
      const rows = [...h.googleDrive.runPuts(member.userId, runId, 50)]
      for (const op of h.aiRuns.operations(runId)) {
        if (op.refKind !== 'drive-put' || !op.refId) continue
        const row = h.googleDrive.put(member.userId, op.refId)
        if (row && row.state === 'done' && !rows.some(r => r.id === row.id)) rows.push(row)
      }
      const byFile = new Map<string, DriveLinkableFile>()
      for (const p of rows.sort((a, b) => a.createdAt.localeCompare(b.createdAt))) {
        if (p.fileId && isDriveId(p.fileId)) byFile.set(p.fileId, { fileId: p.fileId, revisionId: p.revisionId, name: p.name, mimeType: p.mimeType, sha256: p.sha256 })
      }
      return [...byFile.values()]
    },

    /**
     * After a scheduled job's 「もう一度」 (jobs.md "「もう一度」"): the Drive file an earlier run's put made, for the next
     * run's turn — only the member's own done receipt, written by one of `runIds` (the occurrence's runs: never a
     * consultation's receipt a run was answered with again), whose folder is `folderId` (the place chosen now — the
     * receipt's folder, Google is not asked where the file is today), with a Drive file id:
     * `{ id: <the file id>, name: <the name it was put with> }`, else null.
     */
    madeFile(member: Member, folderId: string, putId: string, runIds: ReadonlySet<string>): { id: string; name: string } | null {
      if (!/^drive-put-[A-Za-z0-9_-]{1,80}$/.test(putId)) return null
      const row = handle(member.companyId).googleDrive.put(member.userId, putId)
      if (!row || row.state !== 'done' || !row.runId || !runIds.has(row.runId) || row.folderId !== folderId || !isDriveId(row.fileId)) return null
      return { id: row.fileId, name: row.name }
    },

    /** GET /api/records-ai/google/drive/puts/:putId: the member's own put (an unknown one is looked up again). */
    async putState(member: Member, putId: string, scope?: Pick<DriveJobScope, 'folderId'>): Promise<Outcome<DrivePutAnswer>> {
      // Only the AI looks a put up here (its record token): a lookup asks Google, so it stops with the AI's outside calls.
      if (aiStopped(member, 'drive-read')) return AI_STOPPED
      const row = /^drive-put-[A-Za-z0-9_-]{1,80}$/.test(putId) ? handle(member.companyId).googleDrive.put(member.userId, putId) : null
      // A job's run: only receipts of its own folder (another one is not there for it — nothing answered, Google not asked).
      if (!row || (scope && row.folderId !== scope.folderId)) return refuse('not-found', 'Not found', { code: 'DRIVE_PUT_NOT_FOUND' })
      return ok({ drivePut: putView(await reconcile(member.companyId, row)), existing: true })
    },

    /**
     * POST …/me/google/drive/overwrite-confirmations/:id { action: confirm | decline } (session, the member's own only):
     * the person's press on the card that asks before the AI's text replaces a Google document someone else edited
     * (google-drive.md "Continuing a document people edited"). `confirm` writes exactly the content that waited (its
     * sha256 fixed when it was asked), and only if the document is still what the AI read and no comment came since;
     * every other check of a put runs again. `recordId`: the consultation's やること the request named (for the route's
     * link following the new revision; never answered).
     */
    async decideOverwrite(member: Member, id: string, body: unknown, held?: () => boolean): Promise<Outcome<DriveOverwriteDecision & { recordId?: string | null; conversationId?: string | null }>> {
      if (!isObj(body) || (body.action !== 'confirm' && body.action !== 'decline')) return refuse('bad-request', 'action must be confirm or decline')
      if (body.trust !== undefined && typeof body.trust !== 'boolean') return refuse('bad-request', 'trust must be a boolean')
      const repo = handle(member.companyId).googleDrive
      repo.pruneOverwriteConfirmations(clock.now(), new Date(clock.nowMs() - CONFIRMATIONS_KEPT_AFTER_MS).toISOString())
      const row = /^drive-confirm-[A-Za-z0-9_-]{1,80}$/.test(id) ? repo.overwriteConfirmation(member.userId, id) : null
      if (!row) return refuse('not-found', 'この確かめは見つかりません。', { code: 'DRIVE_CONFIRMATION_NOT_FOUND' })
      if (row.state === 'declined') {
        return body.action === 'decline' ? ok({ state: 'declined' }) : refuse('conflict', 'この上書きは、やめにしてあります。続けるときは、AI にもう一度頼んでください。', { code: 'DRIVE_CONFIRMATION_DECLINED' })
      }
      if (row.state === 'written') {
        // `written` = pressed and sent, never sent again; whether it is in Drive is the put's to say (its answer may be lost).
        const sent = repo.putOfRequest(member.userId, row.requestKey)
        const now = sent ? await reconcile(member.companyId, sent) : null
        if (now && now.state !== 'done') return ok({ state: 'unknown', drivePut: putView(now), recordId: null })
        return refuse('conflict', 'この上書きは、もう済んでいます。', { code: 'DRIVE_CONFIRMATION_DONE' })
      }
      const BUSY = refuse('conflict', 'いま上書きしているところです。', { code: 'DRIVE_CONFIRMATION_BUSY' })
      if (body.action === 'decline') {
        // Only while nobody's press is being written (a decline never reports a write it did not stop).
        return repo.moveOverwriteConfirmation(row.id, ['open'], 'declined') ? ok({ state: 'declined' }) : BUSY
      }
      if (clock.nowMs() >= Date.parse(row.expiresAt) || !row.content) {
        return refuse('gone', '確かめるまでに時間がたったため、上書きしませんでした。続けるときは、AI にもう一度頼んでください。', { code: 'DRIVE_CONFIRMATION_EXPIRED' })
      }
      // Claimed before anything is awaited: a second press, a decline or a newer request of the AI cannot take it meanwhile.
      if (!repo.moveOverwriteConfirmation(row.id, ['open'], 'writing')) return BUSY
      let put: Outcome<DrivePutAnswer>
      try {
        // `held`: the pressing member as they are now, asked by the put right before each write leaves (`runStillHolds`).
        put = await service.put(member, { kind: 'ai', conversationId: row.conversationId, runId: null, held }, {
          folderId: row.folderId, name: row.name, kind: row.kind, as: row.as, sha256: row.sha256, contentBase64: Buffer.from(row.content).toString('base64'),
          requestKey: row.requestKey, ...(row.fileId !== null ? { updateFileId: row.fileId } : {}), askPerson: true, askAudience: true,
          ...(row.privateSource ? { privateSource: true } : {}),
        }, undefined, row)
      } catch (error) {
        repo.moveOverwriteConfirmation(row.id, ['writing'], 'open')
        throw error
      }
      if (!put.ok) {
        // Google out of reach for a moment (or the same put still on its way): it may be pressed again. Anything else —
        // changed again while the person looked, now shared outside, the folder gone… — closes it: the AI asks anew.
        const again = typeof put.body.code === 'string' && PRESS_AGAIN.has(put.body.code)
        repo.moveOverwriteConfirmation(row.id, ['writing'], again ? 'open' : 'declined')
        return put
      }
      // Sent: never sent again from here. A lost answer stays `unknown` (looked up by the put's id, as any put) — not
      // reported as written.
      repo.moveOverwriteConfirmation(row.id, ['writing'], 'written')
      // 「このフォルダはもう聞かない」: only where the card offered it, for exactly the people outside who saw it then.
      if (body.trust === true && row.trustOffered && row.audienceSig && row.audience && (held?.() ?? true)) {
        const pick = repo.pick(member.userId, row.folderId, clock.now())
        repo.trustFolder({
          userId: member.userId, folderId: row.folderId, folderName: pick?.name ?? put.value.drivePut.folderName ?? '', audienceSig: row.audienceSig,
          outsideDomains: row.audience.outsideDomains, createdAt: clock.now(),
        })
      }
      const p = put.value.drivePut
      if (p.state !== 'done') return ok({ state: 'unknown', drivePut: p, recordId: null })
      return ok({ state: 'written', drivePut: p, commentsMayMove: put.value.commentsMayMove === true, update: row.fileId !== null, recordId: row.recordId, conversationId: row.conversationId })
    },

    /** GET …/me/google/drive/trusted-folders (session): the member's own 「このフォルダはもう聞かない」 folders. */
    trustedFolders(member: Member): Outcome<{ folders: DriveTrustedFolder[] }> {
      const folders = handle(member.companyId).googleDrive.trustedFolders(member.userId)
        .map(t => ({ folderId: t.folderId, folderName: t.folderName, outsideDomains: t.outsideDomains, createdAt: t.createdAt }))
      return ok({ folders })
    },

    /** DELETE …/me/google/drive/trusted-folders/:folderId (session): asks again before every put there. */
    untrustFolder(member: Member, folderId: string): Outcome<{ removed: true }> {
      if (!isDriveId(folderId)) return refuse('bad-request', 'folderId must be a Drive id')
      return handle(member.companyId).googleDrive.untrustFolder(member.userId, folderId)
        ? ok({ removed: true })
        : refuse('not-found', 'このフォルダは「もう聞かない」になっていません。', { code: 'DRIVE_TRUST_NOT_FOUND' })
    },
  }
  return service
}

export type GoogleDriveService = ReturnType<typeof createGoogleDriveService>
