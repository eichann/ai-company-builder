/**
 * The write side of an opened line in the app (generalization PR 5c; agent-browser.md "Writing on the new path"). Pure:
 * main, the renderer and the tests import it.
 *
 * - **A writer** (`BrowserLineWriter`) is a site's reviewed code that builds the ONE request of one write of a map thing
 *   (`<thing>.<verb>`), from the ids main hands it and the pages it reads (GET only, through the member's window's
 *   page-less read session), and — for a create — names the new object's id in the site's answer (a candidate only: main
 *   identifies it, C3). Its `mechanics` say what may be sent at all: the method, the exact path and the encoding; for a
 *   form write also every key and where its value comes from (`lineWriteRequestProblem` holds the built request to them —
 *   a form write carries exactly the declared keys with exactly the plan's values, plus the page's ignored fields).
 * - **The gate** (`createLineWriteGate`): the one rule for every request of a write run — the page's own writes refused
 *   for the whole run, the page's reads of the operated host only its parts without a query, nothing from main's write
 *   session but the one armed request, byte for byte, once.
 * - **The card's words** for a write plan: what will be done (`browserWriteSentences`, from the map's headings and the
 *   line's labels), and the stopped card's four lists (§16-3: 済んだこと／していないこと／分からないこと／手でやること).
 *   Built only from the map's and the line's words, the values the person confirmed and the ids main read — never the
 *   AI's word or a page's text.
 * - **The AI's words** (`BROWSER_WRITE_WORDS`): fixed sentences; never a site's value, a plan's value or a result's detail.
 */
import type { BrowserSentBefore } from '../../shared/types/browser-frames'
import type { RecordLine } from './browser-for-record'
import { keptUnshown, readKeptView, type KeptView } from './browser-kept'
import { BROWSER_BROWSE_LIMITS } from './browser-browse'
import type { BrowserCard } from '../../shared/core/browser-card'
import { BROWSER_PROMISE_LIMITS } from '../../shared/core/browser-run-promise'
import type { BrowserMap } from '../../shared/core/browser-map'
import type { BrowserOpenedLine } from '../../shared/core/browser-opened'
import type { BrowserLineWrite } from '../../shared/core/browser-write-line'
import type { BrowserGateDecision, BrowserRunGateHooks } from './browser-runner'
import { readCarriedFrom, type WorkValue } from './browser-carried'
import { readReminderCard, type ReminderCard } from './reminder-views'
import { readBrowserOperatorTrail, readBrowserStopNext, readBrowserStopScreen, readFixDraft, type BrowserOperatorTrail, type BrowserStopNext, type BrowserStopScreen } from './browser-operator-trail'
import { readFilledPicture, type FilledPicture } from './browser-filled-picture'

/** A form write's value source: the written object's id, its parent's id, or the value the line adds. */
export type BrowserFormValueSource = '{id}' | '{parent}' | '{value}'

/** What a write of a map thing may send (site data, reviewed with its writer). */
export type BrowserLineWriteMechanics =
  | { method: 'POST'; path: string; encoding: 'form'; form: Readonly<Record<string, BrowserFormValueSource>>; ignoreBody: readonly string[] }
  | { method: 'POST'; path: string; encoding: 'json' | 'multipart' }

/** The one request a writer built. */
export interface BrowserLineWriteRequest {
  method: string
  path: string
  contentType: string
  body: string
}

/** What main hands a writer: the ids it built from the plan and the states it read before, and a read of the site. */
export interface BrowserLineWriteInput {
  /** `add_child`: the written object's id, its parent's id (or null) and the id the line adds. */
  ids?: { id: string; parent: string | null; value: string }
  /** `create_from`: the original's state as main read it, and each set field's value (a created id is the server's). */
  original?: Readonly<Record<string, unknown>>
  set?: Readonly<Record<string, string>>
  /** One GET of exactly this address through the member's window's page-less read session; null: no answer. */
  read(address: string): Promise<{ status: number; body: string } | null>
}

export type BrowserLineWriterBuilt = { request: BrowserLineWriteRequest } | { problem: 'csrf-missing' | 'read-failed' | 'plan' }

export interface BrowserLineWriter {
  mechanics: BrowserLineWriteMechanics
  build(input: BrowserLineWriteInput): Promise<BrowserLineWriterBuilt>
  /** A create's new id in the site's answer (a candidate: main identifies it), or null. */
  createdId?(answer: { status: number; body: string }): string | null
}

/** A site's writers by `<thing>.<verb>` (handed in by main.ts from the site's map folder; none = the line never writes). */
export type BrowserLineWriters = Readonly<Record<string, BrowserLineWriter>>

export const writerKey = (thing: string, verb: string) => `${thing}.${verb}`

const PLAIN_TOKEN_RE = /^[A-Za-z0-9+/=_.:-]{1,512}$/
const PATH_RE = /^\/[A-Za-z0-9/_.-]{1,200}$/
export const FORM_TYPE = 'application/x-www-form-urlencoded;charset=UTF-8'
/** A created id as the server records it (routes/browser-lines.ts `CREATED_ID_RE`). */
export const BROWSER_CREATED_ID_RE = /^[1-9][0-9]{0,18}$/

/** A mechanics' own problem (a path with a query, braces, dot segments; a form without keys), or null. */
export function lineWriteMechanicsProblem(m: unknown): string | null {
  if (!m || typeof m !== 'object') return 'shape'
  const x = m as Record<string, unknown>
  if (x.method !== 'POST') return 'method'
  if (typeof x.path !== 'string' || !PATH_RE.test(x.path) || x.path.split('/').some(s => s === '.' || s === '..') || x.path.includes('//')) return 'path'
  if (x.encoding === 'form') {
    const form = x.form as Record<string, unknown> | undefined
    if (!form || typeof form !== 'object' || Object.keys(form).length === 0) return 'form'
    if (!Object.values(form).every(v => v === '{id}' || v === '{parent}' || v === '{value}')) return 'form'
    if (!Array.isArray(x.ignoreBody) || !x.ignoreBody.every(k => typeof k === 'string' && !Object.prototype.hasOwnProperty.call(form, k))) return 'form'
    return null
  }
  return x.encoding === 'json' || x.encoding === 'multipart' ? null : 'encoding'
}

/**
 * Why a built request is not exactly what the mechanics let this write send, or null: the method, the exact path, and for
 * a form write the content type and every pair — the declared keys once each with exactly the plan's value, the ignored
 * keys once each with a plain token (the page's CSRF value), nothing else (no repeated key, no `_method`).
 */
export function lineWriteRequestProblem(m: BrowserLineWriteMechanics, request: BrowserLineWriteRequest, ids?: { id: string; parent: string | null; value: string }): string | null {
  if (lineWriteMechanicsProblem(m)) return 'mechanics'
  if (request.method !== m.method) return 'method'
  if (request.path !== m.path) return 'path'
  if (typeof request.body !== 'string' || request.body.length > 1_000_000) return 'body'
  if (m.encoding !== 'form') return typeof request.contentType === 'string' && request.contentType.length > 0 ? null : 'content-type'
  if (request.contentType !== FORM_TYPE || !ids) return 'content-type'
  const pairs = [...new URLSearchParams(request.body)]
  const keys = pairs.map(([k]) => k)
  if (new Set(keys).size !== keys.length) return 'repeated'
  const expected = Object.keys(m.form).length + m.ignoreBody.length
  if (pairs.length !== expected) return 'keys'
  for (const [k, v] of pairs) {
    if (Object.prototype.hasOwnProperty.call(m.form, k)) {
      const src = m.form[k]
      const want = src === '{id}' ? ids.id : src === '{parent}' ? ids.parent : ids.value
      if (want === null || v !== want) return 'value'
    } else if (m.ignoreBody.includes(k)) {
      if (!PLAIN_TOKEN_RE.test(v)) return 'ignored'
    } else return 'keys'
  }
  return null
}

/** The page's parts (scripts, styles, images, fonts) load as they are, without a query. */
const PAGE_PART_TYPES = new Set(['Script', 'Stylesheet', 'Image', 'Font'])

function pathOf(url: string, host: string): { path: string; query: boolean } | null {
  let parsed: URL
  try { parsed = new URL(url) } catch { return null }
  if (parsed.protocol !== 'https:' || parsed.port !== '' || parsed.username || parsed.password || parsed.hostname !== host) return null
  const rest = url.replace(/^https:\/\/[^/?#]*/i, '')
  const cut = rest.search(/[?#]/)
  return { path: cut < 0 ? rest : rest.slice(0, cut), query: cut >= 0 }
}

/**
 * The gate of one write run (the window's `ai` mode and main's write session): the page's own writes refused for the whole
 * run, the page's reads of the operated host only its parts without a query (a GET with parameters may do something),
 * and from main's write session only the one armed request — the same method, path and body, byte for byte, never with a
 * query — once. Nothing while stopped. Main's reads never come here (they go through the read session's exact-GET rule).
 */
export function createLineWriteGate(options: { host: string; stopped: () => boolean }) {
  const { host, stopped } = options
  let armed: BrowserLineWriteRequest | null = null
  let sent = 0
  const refusals: string[] = []
  const refuse = (reason: string): BrowserGateDecision => { refusals.push(reason); return { allow: false, reason } }
  const hooks: BrowserRunGateHooks = {
    stopped: () => stopped(),
    pageRead(read) {
      let h: string
      try { h = new URL(read.url).hostname } catch { return false }
      if (h !== host) return true
      const at = pathOf(read.url, host)
      return !!at && !at.query && PAGE_PART_TYPES.has(read.resourceType)
    },
    sessionRequest(request) {
      const at = pathOf(request.url, host)
      if (!at) return refuse('host')
      if (stopped()) return refuse('stopped')
      if (at.query) return refuse('query')
      if (!armed) return refuse('not-armed')
      if (request.body === undefined) return refuse('no-body')
      if (request.method.toUpperCase() !== armed.method || at.path !== armed.path || request.body !== armed.body) return refuse('not-the-write')
      armed = null
      sent++
      return { allow: true }
    },
  }
  return {
    hooks,
    /** Lets exactly this request through once (the runner calls it right before the write). */
    arm(request: BrowserLineWriteRequest) { armed = { ...request, method: request.method.toUpperCase() } },
    disarm() { armed = null },
    /** How many writes the gate let through (tests). */
    sent: () => sent,
    refusals: (): readonly string[] => refusals,
  }
}

export type BrowserLineWriteGate = ReturnType<typeof createLineWriteGate>

// ---------------------------------------------------------------------------
// The card's words (built only from the map's and the line's words and the values the person confirmed)
// ---------------------------------------------------------------------------

/** One write as the card says it: what it does, in the map's headings. */
export function browserWriteSentences(line: BrowserOpenedLine, map: BrowserMap, values: Readonly<Record<string, string>>): string[] {
  const writes = (line.writes ?? []) as readonly BrowserLineWrite[]
  const labelOf = (read: string) => line.readLabels?.[read] ?? read
  const madeLabel: Record<string, string> = {}
  return writes.map(w => {
    const r = line.read.reads.find(x => x.name === w.read)
    const thing = r ? map.things[r.thing] : undefined
    if (!r || !thing) return '（読めない書き込み）'
    if (w.verb === 'add_child') {
      const field = thing.fields[w.field]?.label ?? w.field
      const valueRead = line.read.reads.find(x => 'value' in x.id && x.id.value === w.value)
      return `「${labelOf(w.read)}」の「${field}」に、「${valueRead ? labelOf(valueRead.name) : w.value}」を足す`
    }
    const parts = Object.entries(w.set).map(([f, src]) => {
      const heading = thing.fields[f]?.label ?? f
      if ('created' in src) return `${heading}は「${madeLabel[src.created] ?? src.created}」`
      const read = line.read.reads.find(x => 'value' in x.id && x.id.value === src.value)
      const text = read ? `「${labelOf(read.name)}」` : `「${values[src.value] ?? '—'}」`
      return `${heading}を${text}に`
    })
    madeLabel[w.as] = `新しい${thing.label}`
    return `新しい「${thing.label}」を作る（元：${labelOf(w.read)}。${parts.join('、')}）`
  })
}

/** A write's state as the card shows it (from the server's view of the execution, and this run's own result). */
export type BrowserWriteCardState = 'done' | 'not_sent' | 'unknown' | 'confirmed_done' | 'confirmed_not_done' | 'pending' | 'permitted'

/** The stopped card's four lists (§16-3): only writes surely not sent go to 「していないこと」 (§16-7 R4). */
export function browserStoppedLists(sentences: readonly string[], states: readonly BrowserWriteCardState[]): {
  done: string[]; notDone: string[]; unknown: string[]; byHand: string[]
} {
  const done: string[] = []
  const notDone: string[] = []
  const unknown: string[] = []
  sentences.forEach((s, i) => {
    const st = states[i] ?? 'pending'
    if (st === 'done' || st === 'confirmed_done') done.push(s)
    else if (st === 'unknown' || st === 'permitted') unknown.push(s)
    else notDone.push(s)
  })
  const byHand = unknown.length > 0 ? [] : notDone.map((s, i) => `${i + 1}. サイトの画面で、${s}`)
  return { done, notDone, unknown, byHand }
}

/** The rows to look at, by name while they are few. */
const pressMarked = (labels: readonly string[]) => (labels.length <= 3 ? labels.map(l => `「${l}」`).join('') : `色の付いた ${labels.length} 件`)

export const BROWSER_WRITE_CARD_WORDS = {
  title: (label: string) => `ブラウザ操作：${label}`,
  confirmHeading: '書く値を確かめてください',
  aiProposed: 'AI が提案した値です。1つずつ確かめてください',
  confirm: '確かめた',
  confirmed: '確かめました',
  targetsHeading: 'サイトから読む対象（番号）',
  willDo: 'これからすること',
  /** The same sentences once the run ended. */
  wasToDo: '頼んだこと',
  readHeading: 'アプリがサイトから読み取った情報（相談の AI には渡していません）',
  /** A write run's card: values the operator AI read on the page during its preview — read by an AI, never machine-checked. */
  previewValues: 'AI がサイトで読んだ値（機械では確かめていません）',
  /** A write run's card: the member's own values the work may type (as they gave them, whole). */
  ownValues: 'あなたが渡した値',
  /** A preview value the operator gave as one of the member's own values (by its number): which one, never the number. */
  ownValueRef: (label: string) => `あなたが渡した値「${label}」`,
  ownValueLength: (chars: number) => `${chars.toLocaleString('ja-JP')} 字・押すと全文`,
  /** Where a waiting write goes: the site and what is done there; the whole address is one press away. */
  sendsTo: '送り先',
  address: '送る先のアドレス',
  planAddresses: '読み書きするアドレス',
  aiWords: 'AI の説明（確かめた事実ではありません）',
  /** The card a person sends from: which rows to look at first (compared by machine with what they wrote; written-values.ts). */
  pressNotWritten: (labels: readonly string[]) => `${pressMarked(labels)}は、相談に書いていない値です。合っているか見てください`,
  pressNotWrittenRow: '相談に書いていない値',
  /** The fields sent empty, in one row. */
  /** A field of a value that was given, sent empty. */
  pressLeftOut: (labels: readonly string[]) => `${pressMarked(labels)}は、入るはずの値が入っていません（空のまま送ります）`,
  pressWrongField: '欄が違うかもしれない値があります。色の付いた行を見てください',
  pressEmptyRow: '空のまま',
  /** In ［くわしく］: the characters that go, where the card shows a value in an easier form. */
  pressSent: 'サイトに入れる文字そのまま',
  /** The state lines of a card (its title). */
  readyTitle: 'この作業を AI に任せますか？',
  runningTitle: 'AI がサイトで作業しています',
  unread: '読み取れませんでした',
  /** Read back otherwise than sent, or than what it was compared to. */
  differs: '違っていた項目',
  comparedTo: (value: string) => `比べた値：${value}`,
  receiptFrom: 'サイトが答えた番号',
  /** Over the site's own lines from after a send: the site's words, not the app's claim. */
  afterSend: '送ったあとの画面に出た文（今回の結果とは限りません）',
  receiptAsSent: 'サイトの答え（送った値と同じ番号です）',
  unknownCount: (n: number) => `届いたか分からない書き込みが ${n} 件あります。サイトの画面で確かめてください`,
  /** The same where the consultation's text is not at hand (the inbox): only what main knows is said. */
  pressNotGiven: (labels: readonly string[]) => `${pressMarked(labels)}は、あなたが入れた値ではありません。合っているか見てください`,
  pressTooEarly: 'まだ送っていません。中身を確かめてから、もう一度押してください。',
  pressUnseen: 'まだ送っていません。まだ表示していない値があるので、そこへ動かしました。確かめてから、もう一度押してください。',
  /** The other waits of a write card: ［任せる］ and ［書いてよい］. */
  tooEarly: 'まだ進めていません。中身を確かめてから、もう一度押してください。',
  entrust: '任せる',
  cancel: 'やめる',
  entrusting: '書いています…',
  preparing: 'サイトを読んで、計画を作っています…',
  doneAll: 'すべて済みました。書いたあと読んで、計画どおりの状態になっていることを確かめました。',
  notSentAny: '送る前に止めました。サイトは何も変えていません。',
  partial: (done: number, all: number) => `途中で止めました。${all}つのうち${done}つ目まで済んでいます。`,
  unknown: (k: number) => `${k}つ目が届いたか分かりません。`,
  doneList: '済んだこと',
  notDoneList: 'していないこと（送っていません）',
  tried: 'アプリが止めた送信の中身（サイトには書き込まれていません）',
  unknownList: '分からないこと',
  /** Beside ［済んでいた］: the one write it is about, then the others nobody knows of either. */
  confirmList: '確かめる書き込み',
  otherUnknownList: 'ほかの、届いたか分からない書き込み',
  byHandList: '手でやること',
  confirmUnknown: '［済んでいた］［されていなかった］は、サイトで確かめてから押してください。',
  confirmDone: '済んでいた',
  confirmNotDone: 'されていなかった',
  confirmAt: (hhmm: string) => `${hhmm} から確かめられます（まだ送られるかもしれないため）。`,
  noResend: 'もう一度は送りません。続きは、相談で頼み直してください（今のサイトの状態から読み直します）。',
  gone: 'このカードは、このアプリを開き直したので消えました（サイトから読んだ値は、パソコンに残しません）。もう一度やるときは、相談で頼み直してください。',
} as const

/**
 * What the consultation AI gets back from `browser_write` (and nothing else): fixed words. Never a site's value, a value
 * the plan holds, the plan's hash or a run's detail — the card is the member's.
 */
export const BROWSER_WRITE_WORDS = {
  off: 'ブラウザ操作は、このアプリではまだ使えません。ユーザーにそう伝えてください。',
  badInput: '頼み方の形が正しくありません。site と line と values（番号と、書く値の案）を入れて、もう一度呼んでください。',
  unknownLine: 'その操作の種類は、このアプリにはありません。',
  notApproved: 'この操作は、いまは使えません（まだ許可されていない、または取り下げられています）。ユーザーにそう伝えてください。',
  notSupported: 'この操作は、このアプリではまだ書き込めません（サイトへの書き方がまだ入っていません）。ユーザーにそう伝えてください。',
  values: '値の形が正しくありません。ユーザーに、番号と書く値を確かめてもらってから、もう一度呼んでください。',
  proposed: 'カードを相談に出しました。ユーザーがカードで書く値を1つずつ確かめると、アプリがサイトを読んで計画を作り、ユーザーが［任せる］を押したときだけ書きます。' +
    'あなたには結果もサイトの値も届きません。値を推測して書かず、ユーザーにカードを見るよう伝えてください。',
  failed: 'カードを作れませんでした。サイトは何も変えていません。少し待ってから、もう一度頼むようユーザーに伝えてください。',
} as const

// ---------------------------------------------------------------------------
// The write card as main hands it to the renderer (`browserLines:writeCard`): memory only, this member's
// ---------------------------------------------------------------------------

/** One value on the card: a target (a number the site is read by) or a value to write (AI proposed, the person confirms). */
export interface BrowserWriteCardValue {
  name: string
  label: string
  value: string
  /** A value only a person may confirm (which / when, or a person's value to write): ［確かめた］ until confirmed. */
  needsConfirm: boolean
  confirmed: boolean
}

export type BrowserWriteCardPhase = 'confirming' | 'preparing' | 'ready' | 'running' | 'finished' | 'failed'

export interface BrowserWriteResultView {
  outcome: 'succeeded' | 'stopped' | 'failed' | 'partial' | 'unknown'
  headline: string
  done: string[]
  notDone: string[]
  unknown: string[]
  byHand: string[]
  /** The unknown write's confirm: from when (ISO, the server's estimate), whether it can be pressed now, and which write the answer is of (`line`). */
  confirm: { from: string | null; canNow: boolean; line?: string } | null
  /** The numbers the site answered to the writes (`asSent`: the write itself carried it), shown large. Absent: none. */
  receipts?: Array<{ label: string; value: string; asSent?: true }>
  /** What the sends the app stopped held of the person's own values (`stoppedSendContents`). Absent: nothing to show. */
  tried?: string[]
  /**
   * The site's own lines that appeared on the page after the last send (outside text, the person's card only): what the
   * site said, never that the work is done. Absent: none.
   */
  afterSend?: string[]
}

/** A row of the person's press: `money` stands large; `sent` is the characters sent where `value` shows them otherwise. */
/** A file the send carries that only the app holds (kept-view.ts); `warnings`: what is unusual about it (`keptWarnings`). */
export interface PressShot { name: string; view: KeptView; warnings?: string[] }

export interface PressRow {
  label: string; value: string; byAi: boolean; money?: true; sent?: string
  /** Sent empty though a value of this name was given or seen. */
  leftOut?: true
  /** The value stands in a field of another name than the one it was given for. */
  wrongField?: true
}

export interface BrowserWriteView {
  title: string
  siteLabel: string
  /** The site's domain where `siteLabel` is a name (an opened line's card): what ［見る］ opens. */
  siteHost?: string
  phase: BrowserWriteCardPhase
  values: BrowserWriteCardValue[]
  sentences: string[]
  /** Where it writes and reads, address by address (folded on the card). Absent: none. */
  addresses?: string[]
  /** What main read from the site (the generic card), once read. */
  card: BrowserCard | null
  readAt: string | null
  /** The fixed content's hash the card shows (what ［任せる］ hands back). */
  contentHash: string | null
  /** A plain sentence (why it cannot go on), or null. */
  message: string | null
  result: BrowserWriteResultView | null
  /** ［やめる］ can be pressed (a write run's card waiting for ［任せる］, step ⑤b); absent: no such button. */
  cancellable?: boolean
  /** A write run's operator trail, its preview and its work (outside text, the person's card only; agent-browser.md "The operator's trail on the card"). */
  trail?: BrowserOperatorTrail
  /** What a write run that stopped asks of the member first (agent-browser.md "The stopped card asks one thing"); absent: nothing. */
  next?: BrowserStopNext
  /** The screen when it stopped to ask (beside `next` only; memory only: agent-browser.md "The stopped card shows the screen"). */
  screen?: BrowserStopScreen
  /** A run of the member's own draft that stopped where the draft can be mended, nothing written: the AI's fix is one press. */
  fixDraft?: true
  /**
   * A write run's own values the member gave (each label and the value whole, line breaks kept; the person's card only):
   * the card lists each with its length and opens to the full text (review of #1651). Absent: none given.
   */
  mine?: WorkValue[]
  /**
   * A write outside the run's promise waiting for the person's ［書いてよい］／［書かない］ (agent-browser.md "The run's promise"):
   * its line and what is outside the promise, in plain words (the person's card only); absent: none waiting.
   */
  ask?: BrowserWriteAsk & { seq: number }
  /**
   * A write the person sends from ACB (`confirm: person`) waiting for their ［申請する］ (or the target's own words, `verb`):
   * its registration's number (what the press names: a card replaced meanwhile is never pressed), the write's line and each
   * row as sent, the AI-entered ones marked (the person's card only; never the one-time value). Absent: none waiting.
   */
  press?: { seq: number; does: string; address: string; verb: string; items: PressRow[]; unplanned?: true; again?: true; /** This record's work already sent here: the card says when and who, and its button sends it again. */ sent?: BrowserSentBefore; shots?: PressShot[] }
  /** The site's page as the AI filled it, beside `press` or `ask` only (memory only: browser-filled-picture.ts). Absent: nothing filled. */
  picture?: Exclude<FilledPicture, null>
  /** The record of a business step the work is for, in one line (browser-for-record.ts). Absent: for none. */
  about?: RecordLine
  /** 催促 that go with this card's request (reminder-views.ts). Absent: none, and no row about them. */
  reminders?: ReminderCard
}

/** `afterReply`: it goes on from the person's reply to the operator, so `unseen` is every field it carries. `unseen`: each field going out with a value nobody was shown (browser-entered.ts), beside the one they saw (null: none has its name). */
export interface BrowserWriteAsk { does: string; address: string; items: string[]; unseen?: Array<{ label: string; shown: string | null; value: string }>; afterReply?: true }
export type BrowserWriteGetResult = { ok: true; view: BrowserWriteView } | { ok: false; message: string }

const isStrMax = (v: unknown, max: number): v is string => typeof v === 'string' && v.length <= max
const strList = (v: unknown, n = 20, chars = 1000): v is string[] => Array.isArray(v) && v.length <= n && v.every(x => isStrMax(x, chars))
/** The plan's sentences and addresses: room for all a declaration may hold (16 writes, 8 fixed and 8 bound fields each), so a full one never drops the card. */
const planList = (v: unknown): v is string[] => strList(v, 40, 4000)
const PHASES: readonly BrowserWriteCardPhase[] = ['confirming', 'preparing', 'ready', 'running', 'finished', 'failed']
const OUTCOMES = ['succeeded', 'stopped', 'failed', 'partial', 'unknown']

/** A write card's view as the renderer is handed it (every field checked for its shape and copied alone), or null. */
export function readBrowserWriteView(v: unknown, readCard: (c: unknown) => BrowserCard | null): BrowserWriteView | null {
  if (!v || typeof v !== 'object') return null
  const x = v as Record<string, unknown>
  if (!isStrMax(x.title, 200) || !isStrMax(x.siteLabel, 200) || !PHASES.includes(x.phase as BrowserWriteCardPhase)) return null
  if (!Array.isArray(x.values) || x.values.length > 20 || !planList(x.sentences) || (x.addresses !== undefined && !planList(x.addresses))) return null
  const values: BrowserWriteCardValue[] = []
  for (const raw of x.values) {
    const e = raw as Record<string, unknown>
    if (!e || !isStrMax(e.name, 64) || !isStrMax(e.label, 200) || !isStrMax(e.value, BROWSER_BROWSE_LIMITS.typeText) || typeof e.needsConfirm !== 'boolean' || typeof e.confirmed !== 'boolean') return null
    values.push({ name: e.name, label: e.label, value: e.value, needsConfirm: e.needsConfirm, confirmed: e.confirmed })
  }
  const about = x.about as { line?: unknown; checking?: unknown } | null | undefined
  const card = x.card === null ? null : readCard(x.card)
  if (x.card !== null && !card) return null
  if (!(x.readAt === null || isStrMax(x.readAt, 40)) || !(x.contentHash === null || (typeof x.contentHash === 'string' && /^sha256:[0-9a-f]{64}$/.test(x.contentHash)))) return null
  if (!(x.message === null || isStrMax(x.message, 1000))) return null
  let result: BrowserWriteResultView | null = null
  if (x.result !== null) {
    const r = x.result as Record<string, unknown>
    if (!r || !OUTCOMES.includes(r.outcome as string) || !isStrMax(r.headline, 300) || !strList(r.done) || !strList(r.notDone) || !strList(r.unknown) || !strList(r.byHand)) return null
    let confirm: BrowserWriteResultView['confirm'] = null
    if (r.confirm !== null) {
      const c = r.confirm as Record<string, unknown>
      if (!c || !(c.from === null || isStrMax(c.from, 40)) || typeof c.canNow !== 'boolean' || !(c.line === undefined || isStrMax(c.line, 1000))) return null
      confirm = { from: c.from as string | null, canNow: c.canNow, ...(c.line !== undefined ? { line: c.line as string } : {}) }
    }
    result = { outcome: r.outcome as BrowserWriteResultView['outcome'], headline: r.headline, done: [...r.done], notDone: [...r.notDone], unknown: [...r.unknown], byHand: [...r.byHand], confirm, ...readReceipts(r.receipts), ...readAfterSend(r.afterSend), ...(strList(r.tried, 5, 1000) && r.tried.length > 0 ? { tried: [...r.tried] } : {}) }
  }
  if (x.cancellable !== undefined && typeof x.cancellable !== 'boolean') return null
  // A trail not in its shape or past its caps is left off (the card itself still shows).
  const trail = x.trail === undefined ? null : readBrowserOperatorTrail(x.trail)
  // So is a `next` off its shape (the card then asks nothing; its fixed reason still shows).
  const next = x.next === undefined ? null : readBrowserStopNext(x.next)
  // The stop screen only beside what the card asks, and only in its exact shape (else left off; the card still shows).
  const screen = next && x.screen !== undefined ? readBrowserStopScreen(x.screen) : null
  // A question about the promise only in its exact shape (else left off: the write then waits until the card's time).
  const a = x.ask as Record<string, unknown> | undefined
  // Each item may hold a value as long as the held body allows (a text area's long text): never cut, never dropped for its length.
  const askItems = (v: unknown): v is string[] => Array.isArray(v) && v.length <= 50 && v.every(i => isStrMax(i, 1024 * 1024))
  const text = (v: unknown): v is string => isStrMax(v, 1024 * 1024)
  const unseen = Array.isArray(a?.unseen) && a.unseen.length > 0 && a.unseen.length <= 500
    && a.unseen.every((u: Record<string, unknown> | null) => u && text(u.label) && text(u.value) && (u.shown === null || text(u.shown)))
    ? a.unseen.map(({ label, shown, value }: NonNullable<BrowserWriteAsk['unseen']>[number]) => ({ label, shown, value })) : null
  const ask = a && typeof a === 'object' && Object.keys(a).length === 4 + (a.unseen === undefined ? 0 : 1) + (a.afterReply === undefined ? 0 : 1) && (a.afterReply === undefined || a.afterReply === true) && Number.isSafeInteger(a.seq) && isStrMax(a.does, 40) && isStrMax(a.address, 300) && askItems(a.items) && (a.unseen === undefined || unseen) ? { seq: a.seq as number, does: a.does, address: a.address, items: [...a.items], ...(unseen ? { unseen } : {}), ...(a.afterReply ? { afterReply: true as const } : {}) } : null
  // The member's own values out of shape, or more than the card shows: no card to press, never a card without them.
  const mine = readMine(x.mine)
  if (x.mine !== undefined && !mine) return null
  // The person's press (a write sent from ACB) only in its exact shape (else left off: nothing can be pressed, the write
  // waits until the card's time and is not sent). Without this the card never shows its ［申請する］.
  const press = readPress(x.press)
  // The picture only beside what is asked, and only in its exact shape (else left off; the question still stands).
  const picture = press || ask ? readFilledPicture(x.picture) : null
  const fixDraft = readFixDraft(x.fixDraft)
  // 催促 out of shape are left off whole: no row, and the request goes as it always did.
  const reminders = readReminderCard(x.reminders)
  return {
    title: x.title, siteLabel: x.siteLabel, ...(isStrMax(x.siteHost, 253) ? { siteHost: x.siteHost } : {}), phase: x.phase as BrowserWriteCardPhase, values, sentences: [...x.sentences], ...(planList(x.addresses) && x.addresses.length > 0 ? { addresses: [...x.addresses] } : {}), card,
    readAt: x.readAt as string | null, contentHash: x.contentHash as string | null, message: x.message as string | null, result,
    ...(x.cancellable === true ? { cancellable: true } : {}), ...(trail ? { trail } : {}), ...(next ? { next } : {}), ...(screen ? { screen } : {}),
    ...(ask ? { ask } : {}), ...(press ? { press } : {}), ...(picture ? { picture } : {}), ...(fixDraft ? { fixDraft } : {}), ...(mine ? { mine } : {}), ...(about && isStrMax(about.line, 400) && about.line !== '' ? { about: { line: about.line, ...(about.checking === true ? { checking: true as const } : {}) } } : {}), ...(reminders ? { reminders } : {}),
  }
}

/**
 * How many of their own values a member may give one task: what the request's door takes (`BROWSER_WORK_LIMITS.personValues`)
 * and what their card shows are this one number, so that no value goes that the card does not show.
 */
export const OWN_VALUES_MAX = 40

/** The member's own values as main sends them: at most `OWN_VALUES_MAX`, a label ≤ 200 and a value ≤ 10,000 characters each. */
function readMine(v: unknown): NonNullable<BrowserWriteView['mine']> | null {
  if (!Array.isArray(v) || v.length === 0 || v.length > OWN_VALUES_MAX) return null
  const out: WorkValue[] = []
  for (const raw of v) {
    const i = raw as Record<string, unknown>
    if (!i || typeof i !== 'object' || !isStrMax(i.label, 200) || !isStrMax(i.value, 10_000)) return null
    const f = i.from as Record<string, unknown> | undefined
    const from = f === undefined ? null : readCarriedFrom(f)
    if (f !== undefined && !from) return null
    out.push({ label: i.label, value: i.value, ...(from ? { from } : {}), ...(i.money === true ? { money: true as const } : {}) })
  }
  return out
}

/** The site's lines only in their exact shape (else left off). */
function readAfterSend(v: unknown): Pick<BrowserWriteResultView, 'afterSend'> {
  return Array.isArray(v) && v.length > 0 && v.length <= 6 && v.every(l => isStrMax(l, 121)) ? { afterSend: [...v as string[]] } : {}
}

/** The site's numbers only in their exact shape (else left off: the headline still names them). */
function readReceipts(v: unknown): Pick<BrowserWriteResultView, 'receipts'> {
  if (!Array.isArray(v) || v.length === 0 || v.length > 4) return {}
  const out: NonNullable<BrowserWriteResultView['receipts']> = []
  for (const raw of v) {
    const i = raw as Record<string, unknown> | null
    if (!i || !isStrMax(i.label, 200) || !isStrMax(i.value, 200) || (i.asSent !== undefined && i.asSent !== true)) return {}
    out.push({ label: i.label, value: i.value, ...(i.asSent === true ? { asSent: true as const } : {}) })
  }
  return { receipts: out }
}

/** What a press that sends again is told of the sends before it, read strictly (the server's answer and main's card). */
export function readSentBefore(v: unknown): BrowserSentBefore | null {
  const r = v as Record<string, unknown> | null | undefined
  return r && typeof r === 'object' && isStrMax(r.at, 40) && Number.isFinite(Date.parse(r.at)) && (r.by === null || isStrMax(r.by, 100)) && typeof r.unsure === 'boolean'
    && typeof r.later === 'boolean' && Number.isSafeInteger(r.count) && (r.count as number) >= 1
    ? { at: r.at, by: r.by, unsure: r.unsure, later: r.later, count: r.count as number } : null
}

/** A write card's press as main sends it: its registration's number, the write's line, the verb and the rows as sent. */
function readPress(v: unknown): NonNullable<BrowserWriteView['press']> | null {
  if (!v || typeof v !== 'object') return null
  const p = v as Record<string, unknown>
  if (!Number.isSafeInteger(p.seq) || (p.seq as number) < 1 || !isStrMax(p.does, 40) || !isStrMax(p.address, 400) || !isStrMax(p.verb, 40) || p.verb === '') return null
  // As many rows as main can make (the target's open address parts plus the checked fields; none for a write whose every
  // part is fixed), each value as long as the held body allows: the card shows the write whole, never cut.
  if (!Array.isArray(p.items) || p.items.length > BROWSER_PROMISE_LIMITS.checkFields + 16) return null
  const items: PressRow[] = []
  for (const raw of p.items) {
    const i = raw as Record<string, unknown>
    if (!i || typeof i !== 'object' || !isStrMax(i.label, 200) || !isStrMax(i.value, 1024 * 1024) || typeof i.byAi !== 'boolean') return null
    // Out of shape, the characters sent are not left off: the card would hide that it shows them otherwise.
    if ((i.money !== undefined && i.money !== true) || (i.sent !== undefined && !isStrMax(i.sent, 1024 * 1024))
      || (i.leftOut !== undefined && i.leftOut !== true) || (i.wrongField !== undefined && i.wrongField !== true)) return null
    items.push({ label: i.label, value: i.value, byAi: i.byAi, ...(i.money === true ? { money: true as const } : {}), ...(typeof i.sent === 'string' ? { sent: i.sent } : {}), ...(i.leftOut === true ? { leftOut: true as const } : {}), ...(i.wrongField === true ? { wrongField: true as const } : {}) })
  }
  if (p.unplanned !== undefined && p.unplanned !== true) return null
  if (p.again !== undefined && p.again !== true) return null
  const sent = p.sent === undefined ? undefined : readSentBefore(p.sent)
  // Out of shape drops the card: a send made before is never pressed with that left unsaid.
  if (sent === null) return null
  // Pictures out of shape drop the card whole: a send is never pressed with a file the person was to see left unsaid.
  if (p.shots !== undefined && !(Array.isArray(p.shots) && p.shots.length <= 10)) return null
  const shots: PressShot[] = []
  for (const raw of (p.shots as unknown[] | undefined) ?? []) {
    const shot = raw as { name?: unknown; view?: unknown; warnings?: unknown } | null
    const view = readKeptView(shot?.view)
    const warnings = shot?.warnings
    if (!shot || !isStrMax(shot.name, 200) || !view || (warnings !== undefined && !(Array.isArray(warnings) && warnings.length <= 5 && warnings.every(w => isStrMax(w, 20_000))))) return null
    // Something not shown with no word of it: never drawn as an ordinary card.
    if (keptUnshown(view) && !(warnings as string[] | undefined)?.length) return null
    shots.push({ name: shot.name, view, ...(warnings ? { warnings: warnings as string[] } : {}) })
  }
  return { seq: p.seq as number, does: p.does, address: p.address, verb: p.verb, items, ...(p.unplanned ? { unplanned: true as const } : {}), ...(p.again ? { again: true as const } : {}), ...(sent ? { sent } : {}), ...(shots.length > 0 ? { shots } : {}) }
}
