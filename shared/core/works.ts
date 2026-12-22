/**
 * 「任せた仕事」 (owner 12/20, design 2026-12-19 §3.1–§3.3): when a consultation turns from talk into a task (「30社を調べて
 * 比較表に」), the task is cut out as one record — what it is for, what it may read, when it is done, by when, who checks —
 * with a link back to the conversation. That record is the one place the task lives: the chat, the phone and the PC all
 * read the same one, and no second ticket is made for it.
 *
 * This module is the one copy of its rules: the input's shape, the moves between states, where it may run, and the plain
 * one-liners a member reads (§3.1). The server, the app and the phone page use it. Pure: imports only the core's own stop
 * words.
 */
import { AI_STOPPED_WORDS } from './agent-stop'
import { parseCompanyDay } from './company-day'

/**
 * Where a work may run (§3.1), as kept and as the apps out there send it. Which of them really starts a work now is
 * `workStart`'s to say — a screen offers only those. `auto` (the default): wherever one can start (today the cloud).
 */
export const WORK_PLACES = ['auto', 'pc', 'cloud'] as const
export type WorkRunPlace = typeof WORK_PLACES[number]
export const WORK_PLACE_DEFAULT: WorkRunPlace = 'auto'
export const WORK_PLACE_WORDS: Record<WorkRunPlace, string> = {
  auto: 'おまかせ（いまはクラウド）',
  pc: 'このPCのみ',
  cloud: 'クラウド',
}

/**
 * What a work needs (the "kind" the cloud may take): `company` reads only the company's folders and records, so another
 * place can carry it on; `this_pc` needs something only the member's PC has (a file not shared, their browser) and never
 * leaves it.
 */
export const WORK_KINDS = ['company', 'this_pc'] as const
export type WorkKind = typeof WORK_KINDS[number]

/**
 * A work's states. `draft` is not handed yet (a phone request, before the member's ［任せる］); `waiting` is handed and not
 * running; `running` is held by the PC or the cloud; `check` waits for its checker; `done`, `stopped` and `dropped` are
 * final. A `stopped` work is never resumed (a stop is not a disconnection, §3.1).
 */
export const WORK_STATES = ['draft', 'waiting', 'running', 'check', 'done', 'stopped', 'dropped'] as const
export type WorkState = typeof WORK_STATES[number]
export const WORK_FINAL_STATES: readonly WorkState[] = ['done', 'stopped', 'dropped']
export const WORK_OPEN_STATES: readonly WorkState[] = ['draft', 'waiting', 'running', 'check']

/** Where it was asked from. */
export const WORK_SOURCES = ['chat', 'phone'] as const
export type WorkSource = typeof WORK_SOURCES[number]

/** Who holds a running work. */
export const WORK_RUNNERS = ['pc', 'cloud'] as const
export type WorkRunner = typeof WORK_RUNNERS[number]

/** A person's acts on a work, and the states each may start from (the one table of moves). */
export const WORK_MOVES = {
  /** ［任せる］: the requester hands a draft over. */
  confirm: { from: ['draft'], to: 'waiting' },
  /** ［クラウドで始める］: the requester lets a work kept for the PC only (which nothing starts) go to the cloud. */
  toCloud: { from: ['waiting'], to: 'waiting' },
  /** ［やめる］ on a draft: never handed. */
  drop: { from: ['draft'], to: 'dropped' },
  /** ［止める］: the requester stops it for good, wherever it is. */
  stop: { from: ['waiting', 'running', 'check'], to: 'stopped' },
  /**
   * ［続けて頼む］ (クラウド実行 付録F): the requester adds a request to a work waiting for its check; it waits again as its next
   * turn, and the cloud carries on the same conversation (計算は使い捨て、会話は続く).
   */
  followUp: { from: ['check'], to: 'waiting' },
} as const satisfies Record<string, { from: readonly WorkState[]; to: WorkState }>
export type WorkMove = keyof typeof WORK_MOVES

/** May `move` start from `state`? */
export function workMoveAllowed(move: WorkMove, state: WorkState): boolean {
  return (WORK_MOVES[move].from as readonly WorkState[]).includes(state)
}

export const WORK_TITLE_MAX = 80
export const WORK_GOAL_MAX = 2000
export const WORK_DONE_WHEN_MAX = 1000
export const WORK_INPUTS_MAX = 10
export const WORK_INPUT_MAX = 500
/** A member's works not finished yet (drafts included): a ceiling against a runaway proposer, not a quota. */
export const WORK_OPEN_PER_MEMBER = 50
const WORK_ID_RE = /^wk_[0-9a-f]{32}$/
/** The app's conversation id (a chat's own id; the link back). */
const CONVERSATION_RE = /^[A-Za-z0-9_-]{1,200}$/
const USER_ID_RE = /^[A-Za-z0-9_-]{1,100}$/
/** The press's own id (the chat card's): the same ref twice makes one work. */
const REF_RE = /^[A-Za-z0-9_-]{1,100}$/

export const isWorkId = (v: unknown): v is string => typeof v === 'string' && WORK_ID_RE.test(v)
export const newWorkId = (hex32: string): string => `wk_${hex32}`

/** What a member (or their AI's card, pressed by them) hands over. */
export interface WorkInput {
  title: string
  goal: string
  /** Folders of the company it may read (each the member's to read; checked by the server). */
  inputs: string[]
  doneWhen: string
  /** YYYY-MM-DD, company date, or null. */
  due: string | null
  /** The member who checks the result (the requester when not said). */
  checker: string | null
  place: WorkRunPlace
  kind: WorkKind
  source: WorkSource
  /** The conversation it was cut out of (`chat` only). */
  conversationId: string | null
  /** The press's own id (the chat card's id): pressed twice, one work. Null: none. */
  ref: string | null
}

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
// eslint-disable-next-line no-control-regex -- a NUL is refused here, not stored
const text = (v: unknown, max: number): v is string => typeof v === 'string' && v.trim().length > 0 && v.length <= max && !/\u0000/.test(v)
const KEYS = new Set(['title', 'goal', 'inputs', 'doneWhen', 'due', 'checker', 'place', 'kind', 'source', 'conversationId', 'ref', 'confirm'])
/** A folder as kept: no slash at either end; '' (the whole company) is not a folder a work names. */
const folderOf = (p: string) => p.trim().replace(/^\/+|\/+$/g, '')

/**
 * The input as sent, checked for shape only (the server checks the places and the checker against the member). Returns the
 * input, or the names of the fields that are wrong (never their values).
 */
export function parseWorkInput(raw: unknown): { ok: true; input: WorkInput; confirm: boolean } | { ok: false; problems: string[] } {
  if (!isObject(raw)) return { ok: false, problems: ['body'] }
  const problems = Object.keys(raw).filter(k => !KEYS.has(k)).map(k => `unknown:${k.slice(0, 40).replace(/[^A-Za-z0-9_]/g, '')}`)
  if (!text(raw.title, WORK_TITLE_MAX) || /[\r\n]/.test(raw.title as string)) problems.push('title')
  if (!text(raw.goal, WORK_GOAL_MAX)) problems.push('goal')
  if (!text(raw.doneWhen, WORK_DONE_WHEN_MAX)) problems.push('doneWhen')
  const inputs = raw.inputs ?? []
  if (!Array.isArray(inputs) || inputs.length > WORK_INPUTS_MAX || !inputs.every(p => text(p, WORK_INPUT_MAX) && !/[\r\n]/.test(p) && folderOf(p) !== '')) problems.push('inputs')
  if (raw.due !== undefined && raw.due !== null && parseCompanyDay(raw.due) === null) problems.push('due')
  if (raw.ref !== undefined && raw.ref !== null && !(typeof raw.ref === 'string' && REF_RE.test(raw.ref))) problems.push('ref')
  if (raw.checker !== undefined && raw.checker !== null && !(typeof raw.checker === 'string' && USER_ID_RE.test(raw.checker))) problems.push('checker')
  const place = raw.place ?? WORK_PLACE_DEFAULT
  if (!(WORK_PLACES as readonly unknown[]).includes(place)) problems.push('place')
  const kind = raw.kind ?? 'company'
  if (!(WORK_KINDS as readonly unknown[]).includes(kind)) problems.push('kind')
  if (!(WORK_SOURCES as readonly unknown[]).includes(raw.source)) problems.push('source')
  const conversationId = raw.conversationId ?? null
  if (conversationId !== null && !(typeof conversationId === 'string' && CONVERSATION_RE.test(conversationId))) problems.push('conversationId')
  // A conversation's link is the chat's alone; a phone request has none.
  if (raw.source === 'phone' && conversationId !== null) problems.push('conversationId')
  if (raw.confirm !== undefined && typeof raw.confirm !== 'boolean') problems.push('confirm')
  if (problems.length > 0) return { ok: false, problems }
  return {
    ok: true,
    confirm: raw.confirm === true,
    input: {
      title: (raw.title as string).trim(), goal: (raw.goal as string).trim(), inputs: [...new Set((inputs as string[]).map(folderOf))],
      doneWhen: (raw.doneWhen as string).trim(), due: (raw.due as string | null | undefined) ?? null, checker: (raw.checker as string | null | undefined) ?? null,
      place: place as WorkRunPlace, kind: kind as WorkKind, source: raw.source as WorkSource, conversationId: conversationId as string | null,
      ref: (raw.ref as string | null | undefined) ?? null,
    },
  }
}

/** A follow-up's words (［続けて頼む］), at most this long. */
export const WORK_FOLLOW_UP_MAX = 1000
/** A work's turns at most (the first request and its follow-ups): past it, the member asks anew. */
export const WORK_TURNS_MAX = 10

/** A follow-up's words, checked (null: not one). */
export function parseWorkFollowUp(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const text = raw.normalize('NFC').trim()
  // eslint-disable-next-line no-control-regex
  return text.length > 0 && text.length <= WORK_FOLLOW_UP_MAX && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(text) ? text : null
}

/**
 * How long a member's runner keeps a work's conversation after a turn: past it nothing can be continued, and ACB neither
 * offers nor starts a follow-up.
 */
export const WORK_CONVERSATION_KEPT_MS = 7 * 24 * 60 * 60_000
const KEPT_CONVERSATION_RE = /^[A-Za-z0-9_-]{8,64}$/
/** The conversation a finish says the runner kept (its own opaque id), or null: none, or not one. */
export const parseWorkConversation = (raw: unknown): string | null => (typeof raw === 'string' && KEPT_CONVERSATION_RE.test(raw) ? raw : null)
/** A finish's failure code: the runner has no such conversation to carry on (nothing was run). */
export const WORK_CONVERSATION_GONE = 'CONVERSATION_GONE'

/** How long the cloud's hold lasts without its runner asking whether it may continue (each yes renews it). */
export const WORK_CLOUD_LEASE_MS = 15 * 60_000

/** A runner's progress report, checked (null: not one). */
/**
 * A work's result as the cloud hands it back (クラウド実行: the server never writes the company repository, so what the cloud
 * made is kept on the work for its requester and checker to read): plain text, at most this long.
 */
export const WORK_RESULT_MAX = 8000
export function parseWorkResult(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const text = raw.normalize('NFC').trim()
  // eslint-disable-next-line no-control-regex
  return text.length > 0 && text.length <= WORK_RESULT_MAX && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(text) ? text : null
}

/**
 * What a run was not given of the material it was asked to read (クラウド実行): counted by the runner while it copies the
 * files, never by the AI. Counts only, no names.
 */
export interface WorkUnread {
  /** Files past the runner's ceilings (how many, how much text). */
  leftOut: number
  /** Files that are not text (PDF, images…). */
  notText: number
  /** Long files given only from their start. */
  cutShort: number
  /** A folder's list came back incomplete: more files exist, how many nobody knows. */
  listCut: boolean
}

/** Room kept for the note in a result, so an answer of the length the AI is told still fits with the longest note. */
const WORK_UNREAD_NOTE_MAX = 300
/** The AI's own answer at most (its instruction says this number). */
export const WORK_ANSWER_MAX = WORK_RESULT_MAX - WORK_UNREAD_NOTE_MAX

/** The note put before a result made without all of its material, for whoever reads or checks it; null when all was read. */
export function workUnreadNote(u: WorkUnread): string | null {
  const parts = [
    ...(u.leftOut > 0 ? [`多すぎて渡せなかったファイル ${u.leftOut}件`] : []),
    ...(u.notText > 0 ? [`文字として読めないファイル（PDF・画像など） ${u.notText}件`] : []),
    ...(u.cutShort > 0 ? [`長くて途中までしか読めなかったファイル ${u.cutShort}件`] : []),
    ...(u.listCut ? ['一覧に出しきれなかったファイル（数は分かりません）'] : []),
  ]
  return parts.length === 0 ? null : `【資料を全部は読めていません】\n${parts.map(p => `・${p}`).join('\n')}\n\n`
}

export function parseWorkProgress(raw: unknown): WorkProgress | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const p = raw as Record<string, unknown>
  const count = (v: unknown) => Number.isInteger(v) && (v as number) >= 0 && (v as number) <= 100_000
  if (!count(p.done) || !(p.total === null || p.total === undefined || count(p.total))) return null
  if (typeof p.unit !== 'string' || p.unit.length < 1 || p.unit.length > 4 || /[\r\n\u0000]/.test(p.unit)) return null
  if (!(p.step === null || p.step === undefined || (typeof p.step === 'string' && p.step.length >= 1 && p.step.length <= 10 && !/[\r\n\u0000]/.test(p.step)))) return null
  return { done: p.done as number, total: (p.total as number | null | undefined) ?? null, unit: p.unit, step: (p.step as string | null | undefined) ?? null }
}

/**
 * Why the cloud cannot take a work now (a code; the words are `WORK_CLOUD_REASON_WORDS`), or null when it may. Checked in
 * this order, so the member reads the first thing to do.
 */
export type WorkCloudReason = 'FINISHED' | 'PC_ONLY' | 'NEEDS_THIS_PC' | 'NOT_OFFERED' | 'NOT_CONNECTED' | 'STOPPED'

export interface WorkCloudFacts {
  state: WorkState
  place: WorkRunPlace
  kind: WorkKind
  /** This server hands works to the cloud at all (the dispatch's contract is wired). */
  offered: boolean
  /** The member connected their own subscription to their cloud runner. */
  connected: boolean
  /** The member's unattended AI is stopped now (`aiStopCovers(…, 'unattended-run')`). */
  stopped: boolean
}

/**
 * May this work run in the cloud — the only place that starts a work today, so also whether it can start at all? Only when
 * the kind is allowed, the member chose a place that allows it, and connected.
 */
export function workCloudReason(f: WorkCloudFacts): WorkCloudReason | null {
  if (WORK_FINAL_STATES.includes(f.state)) return 'FINISHED'
  if (f.kind !== 'company') return 'NEEDS_THIS_PC'
  if (f.place === 'pc') return 'PC_ONLY'
  if (!f.offered) return 'NOT_OFFERED'
  if (!f.connected) return 'NOT_CONNECTED'
  if (f.stopped) return 'STOPPED'
  return null
}

export const WORK_CLOUD_REASON_WORDS: Record<WorkCloudReason, string> = {
  FINISHED: 'この仕事は終わっています。',
  PC_ONLY: '「このPCのみ」の仕事は、まだ始められません。',
  NEEDS_THIS_PC: 'あなたのPCにあるものを使う仕事は、まだ任せられません。そのPCのアプリの相談で、AI にそのまま頼んでください。',
  NOT_OFFERED: 'この会社では、まだ仕事を任せられません。PCのアプリの相談で、AI にそのまま頼んでください。',
  NOT_CONNECTED: 'クラウドに、あなたの AI の契約（Claude など）がまだつながっていません。PCのアプリの「設定」→「クラウドで動かす」でつなぐと、任せられます。',
  STOPPED: AI_STOPPED_WORDS,
}

/**
 * What a member may hand a work of this kind to right now — the one answer every screen offers from and the server refuses by
 * (`GET /me/work-start`). Only places that really start a work: no app takes a work over on the PC, so `pc` is never here.
 */
export interface WorkStart {
  /** The places to choose from, best first; empty: it cannot be handed over now. */
  places: WorkRunPlace[]
  /** Why it cannot (null: it can). */
  reason: WorkCloudReason | null
  /** `reason` in plain words with what to do instead ('' when it can). */
  text: string
}
export function workStart(f: Omit<WorkCloudFacts, 'state' | 'place'>): WorkStart {
  const reason = workCloudReason({ ...f, state: 'draft', place: 'cloud' })
  return { places: reason === null ? ['cloud'] : [], reason, text: reason === null ? '' : WORK_CLOUD_REASON_WORDS[reason] }
}
/**
 * A press that asks for 「このPCのみ」 (the apps up to 0.8.12 still offer it): refused, never kept as a work nothing starts. Its
 * card cannot choose again after a press, so the words ask for a new one.
 */
export const WORK_PC_ONLY_REFUSED = '「このPCのみ」では、まだ仕事を始められません（何も作っていません）。クラウドでよければ、AI に「任せる案」をもう一度出してもらい、「クラウド」を選んでください。'

/**
 * Why the cloud did not take a work the last time it was offered (the dispatch's or the runner's answer, kept on the work as
 * one of these stable codes — never the answer itself): what the member reads on the phone and the PC, and what to do.
 * Only a waiting work carries one; the next hold (the cloud's or the PC's) clears it.
 */
export const WORK_CLOUD_WAITS = ['NOT_CONNECTED', 'QUOTA_WAIT', 'OUTSIDE_WINDOW', 'DAY_LIMIT', 'BUSY', 'AI_STOPPED', 'NOT_SET_UP', 'RUNNER_STOPPED', 'NOT_STARTED'] as const
export type WorkCloudWait = typeof WORK_CLOUD_WAITS[number]

/** The dispatch's and the runner's refusal codes (cloud-dispatch.ts, ports/cloud-runner.ts), grouped by what the member does. */
const CLOUD_WAIT_OF: Readonly<Record<string, WorkCloudWait>> = {
  NOT_CONNECTED: 'NOT_CONNECTED', REVOKED: 'RUNNER_STOPPED',
  QUOTA_WAIT: 'QUOTA_WAIT',
  OUTSIDE_WINDOW: 'OUTSIDE_WINDOW', NOT_NIGHT: 'OUTSIDE_WINDOW',
  DAY_LIMIT: 'DAY_LIMIT', NIGHT_LIMIT: 'DAY_LIMIT', DAILY_LIMIT: 'DAY_LIMIT',
  BUSY: 'BUSY', MEMBER_BUSY: 'BUSY', COMPANY_BUSY: 'BUSY', CAPACITY: 'BUSY', HELD: 'BUSY',
  AI_STOPPED: 'AI_STOPPED',
  CLOUD_NOT_SET_UP: 'NOT_SET_UP', RUNNER_NOT_SET_UP: 'NOT_SET_UP',
}

/** The stable code for a refusal; anything not known (a code added later, no answer at all) is `NOT_STARTED`. */
export function workCloudWaitOf(code: string): WorkCloudWait {
  return Object.prototype.hasOwnProperty.call(CLOUD_WAIT_OF, code) ? CLOUD_WAIT_OF[code] : 'NOT_STARTED'
}

/**
 * A refusal the member must act on (their own subscription not connected) is asked again only this often: the runner would
 * refuse every minute until they connect (the server learns of a connection when their settings show it, and asks at once).
 */
export const WORK_NOT_CONNECTED_RETRY_MS = 15 * 60_000

/** One line each: what happened and what to do. 「つないでください」 points at the PC app's settings (the phone has none). */
export const WORK_CLOUD_WAIT_WORDS: Record<WorkCloudWait, string> = {
  NOT_CONNECTED: 'クラウドに、あなたの AI の契約（Claude など）がまだつながっていません。PCのアプリの「設定」→「クラウドで動かす」でつないでください。',
  QUOTA_WAIT: 'あなたの AI の契約で使える量を使い切っています。使える量が戻ると、クラウドで始めます。',
  OUTSIDE_WINDOW: 'この会社では、クラウドで動かせる時間が決まっています。その時間になると、クラウドで始めます。',
  DAY_LIMIT: 'クラウドで1日に動かせる数を使い切りました。次の日になると、クラウドで始めます。',
  BUSY: 'クラウドで同時に動かせる数がいっぱいです。空くと、クラウドで始めます。',
  AI_STOPPED: AI_STOPPED_WORDS,
  NOT_SET_UP: 'この会社では、まだクラウドで動かせません。管理者に相談してください。',
  RUNNER_STOPPED: 'あなたのクラウドでの実行は、管理者が止めています。管理者に相談してください。',
  NOT_STARTED: 'クラウドが応えませんでした。少しあとで、もう一度クラウドで始めます。',
}

/**
 * A waiting work that will not start by itself, in its requester's words (what they can do on a work's own screen): its run
 * stopped and waits for a person, or its folders are no longer read by its requester or its checker (never which).
 */
export type WorkBlocked = 'stuck' | 'unreadable' | 'ended' | 'followUpsOff'
export const WORK_BLOCKED_WORDS: Record<WorkBlocked, string> = {
  stuck: 'うまく進められず、止まっています。内容を見直して、［止める］を押してから頼み直してください。',
  unreadable: 'この仕事のフォルダを、あなたか確かめる人が今は読めないため、進められません。［止める］を押して、頼み直してください。',
  followUpsOff: '続けて頼んだ分は、今は始められません。待つか、［止める］を押して、新しく頼み直してください。',
  // A follow-up whose conversation is over: never started without it.
  ended: '続けて頼んだ分は、前のやりとりがもう残っていないため、始められません。［止める］を押して、新しく頼み直してください。',
}

/** How far a running work got (the runner reports it; §3.1 「30社中8社」). */
export interface WorkProgress {
  done: number
  total: number | null
  /** The counting word (社, 件, ページ…), ≤ 4 characters. */
  unit: string
  /** What each step is (調査, 下書き…), ≤ 10 characters; null = 作業. */
  step: string | null
}

/** What the one-liner reads of a work (as the member who reads it sees it). */
export interface WorkLineFacts {
  state: WorkState
  place: WorkRunPlace
  kind: WorkKind
  runner: WorkRunner | null
  progress: WorkProgress | null
  /** Why the cloud cannot take it (null: it can). */
  cloud: WorkCloudReason | null
  /** The reader may let it go to the cloud instead (`toCloud`: kept for the PC only, and the cloud could take it). */
  toCloud?: boolean
  /** Why the cloud did not take it the last time it was offered (the requester's only; null / absent: nothing to say). */
  cloudWait?: WorkCloudWait | null
  /** The reader is the checker (and not the requester): told the state only, never where or how far it runs. */
  readerChecks: boolean
  /** It waits and will not start by itself (the requester's to know). */
  blocked?: WorkBlocked | null
  /** The work is past its first turn (a follow-up was asked): it goes on in the cloud only. */
  followUp?: boolean
}

function progressWords(p: WorkProgress | null): string {
  if (!p || p.done <= 0) return ''
  const step = p.step ?? '作業'
  if (p.total !== null && p.total > 0) {
    return p.done >= p.total ? `${p.total}${p.unit}すべての${step}が完了しました。` : `${p.total}${p.unit}中${p.done}${p.unit}の${step}が完了しました。`
  }
  return `${p.done}${p.unit}の${step}が完了しました。`
}

/**
 * The plain one-liner of a work (§3.1): what is finished and what comes next, before where it runs. Never 「必ず」, never a
 * state code; a stop is said as a stop.
 */
export function workLine(f: WorkLineFacts): string {
  if (f.readerChecks && f.state === 'waiting') return 'まだできあがっていません。できあがると、確認のお願いが届きます。'
  if (f.readerChecks && f.state === 'running') return '任せた人のもとで進んでいます。できあがると、確認のお願いが届きます。'
  const done = progressWords(f.progress)
  const saved = f.progress && f.progress.done > 0 ? `保存済みの${f.progress.done}${f.progress.unit}分` : null
  switch (f.state) {
    case 'draft':
      if (f.toCloud) return `まだ任せていません。${WORK_CLOUD_REASON_WORDS.PC_ONLY}クラウドでよければ［クラウドで始める］を、やめるなら［やめる］を押してください。`
      if (f.cloud !== null) return `まだ任せていません。${WORK_CLOUD_REASON_WORDS[f.cloud]}`
      return 'まだ任せていません。内容を確かめて［任せる］を押してください。'
    case 'waiting':
      if (f.blocked) return WORK_BLOCKED_WORDS[f.blocked]
      if (f.cloud === null && f.cloudWait) {
        return `${saved ? `${saved}は残っています。` : ''}クラウドでまだ始められていません。${WORK_CLOUD_WAIT_WORDS[f.cloudWait]}`
      }
      // A follow-up goes on in the cloud only (the PC does not carry a conversation on yet).
      if (f.followUp) return f.cloud === null ? '続けて頼んだ内容で、クラウドが続きを始めるのを待っています。PCを閉じていても進みます。' : `続けて頼んだ内容は、クラウドで続けます。今は始められません。${WORK_CLOUD_REASON_WORDS[f.cloud]}`
      if (f.cloud === null) {
        return saved ? `接続が切れました。${saved}を確認し、再開を準備しています。` : '始まるのを待っています。PCを閉じていても、クラウドで始められます。'
      }
      // Nothing starts it as it is: said, with what the member can do about it (never 「PCで開くと始まります」: no PC takes it).
      return `${saved ? `${saved}は残っています。` : ''}まだ始まっていません。${WORK_CLOUD_REASON_WORDS[f.cloud]}${
        f.toCloud ? 'クラウドでよければ［クラウドで始める］を、やめるなら［止める］を押してください。'
          : f.cloud === 'STOPPED' || f.cloud === 'NOT_CONNECTED' ? '' : 'この仕事は［止める］で終わりにできます。'}`
    case 'running':
      if (f.runner === 'cloud') return `${done}クラウドで続けています。PCを閉じていても進みます。`
      if (f.kind === 'this_pc') return `${done}このPCにあるものを使っています。閉じると、次に開くまで待ちます。`
      if (f.cloud === null) return `${done}PCを閉じても続けられます。`
      return `${done}このPCで動いています。閉じると、次に開くまで待ちます。`
    case 'check':
      return f.readerChecks ? 'できあがりました。確認をお願いします。' : 'できあがりました。確認を待っています。'
    case 'done':
      return '確認が済みました。'
    case 'stopped':
      return '止めました。この仕事は、もう動きません。'
    case 'dropped':
      return '任せずにやめました。'
  }
}

/** A phone request's title: the first line of the member's words, cut to a title (the whole words stay the goal). */
export function titleOfWords(words: string): string {
  const first = words.trim().split(/\r?\n/)[0].trim()
  return first.length <= WORK_TITLE_MAX ? first : `${first.slice(0, WORK_TITLE_MAX - 1)}…`
}
