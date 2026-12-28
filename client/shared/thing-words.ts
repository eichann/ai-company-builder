import { implementsInterface } from '../../shared/core/record-types'
/**
 * The words members see for the things in the app (「新しい画面のデモ（言葉の決まり）」, owner
 * 2026-11-02): one plain name per kind of thing — never 「型」, a category (「やりとり」,
 * 「まとまり」), an id or a type's machine name — the states in everyday words, what to do next,
 * and the calm one-liners for waiting, empty and failing. Every screen (the task list, search,
 * ⌘K, the record tabs, 「あなたの番」) takes its words from here, so they stay the same
 * everywhere. Pure: main, the renderer and tests import it. The icons are
 * `src/shared/ui/ThingIcon.tsx`.
 */

/** What a member can open, by how it is shown (one icon and one name each). */
export type ThingKind =
  | 'task' | 'minutes_check' | 'meeting' | 'decision' | 'incoming' | 'outbound' | 'sent'
  | 'approval' | 'reply_request' | 'bundle' | 'consultation' | 'skill' | 'counterpart' | 'file' | 'folder' | 'other'

/** The fixed names; `bundle` and `other` are named by their type's own label (案件, 番組, プロジェクト…). */
export const THING_NAMES: Readonly<Record<Exclude<ThingKind, 'bundle' | 'other'>, string>> = {
  task: 'やること',
  minutes_check: '議事録を確認する',
  meeting: '会議の記録',
  decision: '決めたこと',
  incoming: '来た連絡',
  outbound: '送る文の下書き',
  sent: '送ったもの',
  approval: '承認のお願い',
  reply_request: '返事のお願い',
  consultation: 'AIへの相談',
  skill: 'Skill',
  counterpart: '相手',
  file: 'ファイル',
  folder: 'フォルダ',
}

/** What waits for a person and is no record of its own, by its plain name (counted in a Mac notification). */
export const WAITING_NAMES = Object.freeze({ question: 'AI からの質問', set: '確かめて送るもの' })

/** The work a card or a sentence comes from, when its title is not at hand (owner 2026-12-27: never 「元の記録」). */
export const SOURCE_WORK_NAME = '元の仕事'
/** The button that opens one: by its title, cut to fit a button; without one, `SOURCE_WORK_NAME`. */
export function openThingLabel(title?: string | null): string {
  const letters = [...(title ?? '').trim()]
  if (letters.length === 0) return `${SOURCE_WORK_NAME}を開く`
  return `「${letters.length > 24 ? `${letters.slice(0, 24).join('')}…` : letters.join('')}」を開く`
}

/**
 * A 「決めたこと」 not confirmed yet (decision version 6, owner decision 2026-11-07): an AI's proposal,
 * not a decision until the person who decides says 「そうです」 — named apart on every screen.
 */
export const DECISION_PROPOSAL_NAME = '決めたことの案'

/**
 * The automation words (inbox 「自動の仕事」画面の言葉の正 2026-12-23 §1): work the AI does on a trigger — a time, an
 * event, a business's `when:` step — is 「自動の仕事」 on every screen, the app's and the admin console's alike.
 */
export const AUTOMATION_NAMES = Object.freeze({
  job: '自動の仕事',
  /** Settings: the ones the member is responsible for. */
  mine: '自分の自動の仕事',
})

/** The names those replaced, kept off every screen (`thing-words.test.ts` reads the sources). */
export const RETIRED_AUTOMATION_NAMES: readonly string[] = ['定期の仕事', '時刻で動く手順', 'つなぎ先の手順', '自動（いまはクラウド）', '入力・保存まで']
/** What a member cannot tell the meaning of (owner 2026-12-27): say the work's title or its kind's name instead. */
export const RETIRED_RECORD_WORDS: readonly string[] = ['記録を開く', '記録を開いて', '記録の画面', '元の記録', 'もとの記録']

/** A record as far as its look goes: its type, the type's label and interfaces, its state. */
export interface ThingRecord {
  type: string
  /** The type's own label from its definition (案件, 番組…); used for types the core does not name. */
  typeLabel?: string | null
  implements?: readonly string[]
  state?: string | null
  /** An outbound message's way of sending, in its type's own words (`channelLabelOf`); not known: the name says none. */
  channelLabel?: string | null
  /** A task that is a meeting's 「議事録を確認する」. */
  minutesCheck?: boolean
}

const SENT_STATES = new Set(['sent', 'unknown'])

/** The kind a record is shown as. A business plugin's type implementing `bundle` is a `bundle`. */
export function thingKindOf(r: ThingRecord): ThingKind {
  switch (r.type) {
    case 'task': return r.minutesCheck ? 'minutes_check' : 'task'
    case 'meeting': return 'meeting'
    case 'decision': return 'decision'
    case 'interaction': return 'incoming'
    case 'outbound_message': return r.state && SENT_STATES.has(r.state) ? 'sent' : 'outbound'
    case 'approval': return 'approval'
    case 'reply_request': return 'reply_request'
  }
  if (implementsInterface(r, 'bundle')) return 'bundle'
  if (implementsInterface(r, 'actor')) return 'counterpart'
  return 'other'
}

/** The plain name of a record's kind: the core's own words, a company's or plugin's type by its label. */
export function thingName(r: ThingRecord): string {
  const kind = thingKindOf(r)
  if (kind === 'outbound') return outboundDraftName(label(r.channelLabel))
  if (kind === 'counterpart' || kind === 'bundle' || kind === 'other') return label(r.typeLabel) ?? (kind === 'counterpart' ? THING_NAMES.counterpart : '記録')
  if (kind === 'decision' && r.state === 'unconfirmed') return DECISION_PROPOSAL_NAME
  return THING_NAMES[kind]
}

const label = (s: string | null | undefined): string | null => (s && s.trim() ? s.trim() : null)

/** 「送る〇〇の下書き」 by the way it is sent; a name in Latin letters stands between spaces. */
const outboundDraftName = (way: string | null): string =>
  way === null ? THING_NAMES.outbound : `送る${/^[\x21-\x7e]/.test(way) ? ' ' : ''}${way}${/[\x21-\x7e]$/.test(way) ? ' ' : ''}の下書き`

/** The way a record is sent, as its type's definition names it (its `channel` field's option label): never a name written here. */
export function channelLabelOf(
  fields: Readonly<Record<string, unknown>> | undefined,
  def: { fields?: Readonly<Record<string, { optionLabels?: Readonly<Record<string, string>> }>> } | undefined,
): string | null {
  const channel = fields?.channel
  const labels = def?.fields?.channel?.optionLabels
  return typeof channel === 'string' && labels && Object.prototype.hasOwnProperty.call(labels, channel) ? label(labels[channel]) : null
}

/** Which picture a bundle type gets: its own label decides (the core never names a plugin's type). */
export function bundleLook(typeLabel: string | null | undefined): 'deal' | 'program' | 'project' {
  const l = typeLabel ?? ''
  if (/案件|商談|取引/.test(l)) return 'deal'
  if (/番組|企画|制作/.test(l)) return 'program'
  return 'project'
}

/**
 * Where bundles of several kinds mix (the member's own list, search across departments): the kinds
 * actually there, joined (「案件・プロジェクト」). One kind → its name; none → the company's word.
 */
export function bundleWords(typeLabels: ReadonlyArray<string | null | undefined>, fallback = 'プロジェクト'): string {
  const seen: string[] = []
  for (const l of typeLabels) {
    const t = label(l)
    if (t && !seen.includes(t)) seen.push(t)
  }
  return seen.length ? seen.join('・') : fallback
}

// --- States -----------------------------------------------------------------------------
// Shown only in the header of an opened record; list rows say what to do next instead (3b).
const STATE_WORDS: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  task: {
    todo: '未着手', in_progress: '進めている', review: '確かめてもらっている', waiting: '返事待ち', done: '完了',
    awaiting_acceptance: '引き受け待ち', declined: '受けられないと返した', preparing: 'AI が用意している', cancelled: 'アーカイブ済み',
    proposed: 'AI の案', dismissed: '外した AI の案',
  },
  interaction: {
    received: '届いた', handled: '対応済み', unsure: '確認待ち', unclaimed: '部署の番', excluded: 'やることにしなかった', replied: '返事のあとを確かめる',
  },
  meeting: { arrived: '議事録が届いた', received: '届いた', reading: 'AI が読んでいる', read: 'AI が読み終えた', failed: '読めなかった', skipped: '読まない' },
  decision: { unconfirmed: 'まだ決まっていない（案）', confirmed: '決まった', retracted: '取り下げた' },
  outbound_message: { draft: '下書き', sent: '送った', unknown: '届いたか分からない', discarded: 'やめた（しまった）' },
  approval: {
    pending: '承認待ち', approved: '承認した', sent_back: '差し戻した', stale: '中身が変わったので使えない',
    withdrawn: '取り下げた', failed: 'うまくいかなかった',
  },
  reply_request: {
    preparing: 'AI が用意している', open: '返事をする', waiting_reply: '相手の返事待ち', checking: 'AI が確かめている',
    closed: '終わった', dropped: '返事をしない',
  },
}

/** Any type's states the core's types share, for a type without its own words above. */
const COMMON_STATE_WORDS: Readonly<Record<string, string>> = {
  ...STATE_WORDS.task, ...STATE_WORDS.meeting, ...STATE_WORDS.decision, ...STATE_WORDS.outbound_message, ...STATE_WORDS.approval,
  // Archiving (アーカイブ) is the task's word; another type's 中止 stays 「やめた」.
  cancelled: 'やめた（しまった）', handled: '対応済み', active: '進めている', bundle_waiting: 'まとまりの分を待っている', bundle_working: 'まとまりの分を進めている',
  // A company's or a plugin's type often opens with `open` and ends with `closed` without naming them (staging 2026-11-29:
  // a 案件's chip read 「open」).
  open: '進めている', closed: '終わった',
}

/**
 * A state in members' words: the type's own `state_labels` first (a company's or a plugin's type
 * names its states, records.md "Type definitions"), then the core's words above. A state no one names
 * is null — never its machine name on a member's screen (言葉の決まり 1.; staging 2026-11-29).
 */
export function stateWord(state: string | null | undefined, type?: string, labels?: Readonly<Record<string, string>>): string | null {
  if (!state) return null
  // Own keys only: a state named like an object's built-in (`constructor`) is no word of any table.
  const own = (table: Readonly<Record<string, string>> | undefined) => (table && Object.prototype.hasOwnProperty.call(table, state) ? table[state] : undefined)
  return own(labels) ?? own(type && Object.prototype.hasOwnProperty.call(STATE_WORDS, type) ? STATE_WORDS[type] : undefined) ?? own(COMMON_STATE_WORDS) ?? null
}

// --- Next steps and turns ---------------------------------------------------------------

/**
 * A 来た連絡 the member set aside themselves (`drop`): what its button's hint and the line after it say. The app has no
 * list of such messages (「AI が済ませたもの」 shows only what the AI or intake closed), so the words never point to one;
 * the line after the press offers ［取り消す］.
 */
export const SET_ASIDE_WORDS = Object.freeze({ hint: 'やることから外します。消しません', done: 'やることから外しました' })

/** The one main button of a row or a record (5.). */
export const NEXT_STEP = {
  complete: '完了にする',
  askToCheck: '終わったので見てもらう',
  accept: '引き受ける',
  takeOver: '自分で進める',
  checkAndSend: '確かめて送る',
  check: '確かめる',
  finishCheck: '確認を終える',
  reopen: 'やり直す',
  /** A 来た連絡 whose talk is over (owner FB #20): where a task says 完了にする. */
  settle: '済んだ',
  /** Taking 「済んだ」 back (the generic undo). */
  unsettle: '元に戻す',
  /** A 来た連絡 not taken in (`drop`: SET_ASIDE_WORDS). */
  dropMessage: '取り込まない',
  /** A 来た連絡 the AI could not judge, ended by its person (interaction `handle`). */
  handleMessage: '対応済みにする',
  /** The same on 「連絡」1枚, beside ［済んだ］ (owner decision 2026-12-04). */
  setAside: 'やることにしない',
  /** A 返事のお願い ended by its person, the AI's turn included (its state then reads 「終わった」). */
  endReply: '終わりにする',
  /** A 返事のお願い answered where ACB cannot see (the phone, another channel). */
  repliedElsewhere: 'もう返した',
  /** 「連絡」1枚 (owner decision 2026-11-28 「5番」): the reply is needed — the 返事のお願い and the 連絡 end together. */
  replied: '返した',
  /** …while a draft waits: answered elsewhere (a chat, the phone), the draft not sent — beside the main button. */
  repliedWithoutDraft: 'ほかで返した',
  /** …a draft the AI prepared: the main button opens it to check and send. */
  checkDraftAndSend: '下書きを確かめて送る',
  /** …waiting for their answer: stop waiting. */
  doneWaiting: '済んだ（もう待たない）',
  /** …their answer came and is being checked. */
  doneChecking: '済んだ',
  /** …no reply after all (返事をしない): one press, the app's note 「返事は要らない」 (no reason asked). */
  noReplyNeeded: '返事は要らなくなった',
  /** …the same, for a member who wants to write why (optional, in 「…」). */
  noReplyNeededWithReason: 'わけを書いて返事をしない',
  /** Taking 「返した」/「済んだ」 back, both records together. */
  undoFinish: '取り消す',
} as const

/**
 * What a member sees of a 来た連絡 and its 返事のお願い together (「連絡」1枚, owner decision 2026-11-28 「5番」): one card,
 * one row of the inbox. The two records keep their own names where they are shown apart (the task list, 探す).
 */
export const CONTACT_NAME = '連絡'

/** 「あなたの番」 groups by kind with one line on what to do (4.). */
export const TURN_ASKS: Readonly<Partial<Record<ThingKind, string>>> = {
  minutes_check: '確かめてください',
  outbound: '確かめて送ってください',
  approval: '承認してください',
  reply_request: '返事をしてください',
  meeting: '選んでください',
}

/** 「承認のお願い 3件 — 承認してください」. */
export function turnGroupLine(name: string, count: number, ask?: string): string {
  return `${name} ${count}件${ask ? ` — ${ask}` : ''}`
}

// --- Waiting, empty, failing (6.) -------------------------------------------------------
export const CALM = {
  loading: '読み込んでいます',
  emptyTasks: 'まだやることはありません。ここに、あなたが動かすものが並びます',
  emptyLinks: 'まだありません',
  notFound: '見つかりませんでした',
  offline: 'サーバーにつながらないため、表示できません。つながると自動で読み直します',
  failed: 'うまくいきませんでした。少し待ってから、もう一度押してください',
  notAllowed: (who?: string) => `このやることは、あなたには変えられません${who ? `（${who}さんに頼んでください）` : ''}`,
  changedFirst: (who?: string) => `${who ? `${who}さんが` : 'ほかの人が'}先に変えました。最新を読み込みました。もう一度押してください`,
  aiWorking: 'AI が反映しています…（あと少し）',
  aiDone: (what: string) => `AI が反映しました：${what}`,
  /** The AI wrote nothing yet: what it prepared waits for a person (an unattended run asks first). */
  aiPrepared: 'AI が変更を準備しました',
  /** Who checks what the AI prepared (「あなた」 or 「〇〇さん」, several joined with ・). */
  aiWaitsFor: (who: string) => `${who}の確かめを待っています`,
  /** The AI wrote some and prepared the rest. */
  aiOthersWaitFor: (who: string) => `ほかの変更は、${who}の確かめを待っています`,
  /** What the AI changed on its own, the changes first (「確度 C（低）→ B（中）、金額 … — AI が変えました（顧客の台帳）」). */
  aiChanged: (changes: readonly string[], places: readonly string[]) => `${changes.join('、')} — AI が変えました${places.length > 0 ? `（${places.join('・')}）` : ''}`,
} as const

/**
 * A linked file of the member's own PC (`.personal/`) that was looked for here and not found: true whether it was made on
 * another PC, moved or deleted. (A shared file the server says is gone keeps 「つながりが切れています」.)
 */
export const NOT_FOUND_ON_THIS_PC = 'この PC には見つかりません（ほかの PC にあるか、移した・消したファイルです）'

/**
 * The watch AI's character, as members read it (owner 2026-11-28: its own name is not decided yet).
 * The one place the name is written: ids, data, files and types say `watch` (`.claude/rules/watch.md`).
 */
export const WATCH_NAME = 'とまり'

/** Who can see it, in plain words: 「あなただけ」 is the one that gets a lock (5b). */
export const ONLY_YOU = 'あなただけ'

// --- The middle's tabs grouped by kind (「種類ごとにまとめる」, owner 2026-11-04) ---------------
/** The groups, in the order they stand: files, tasks, bundles (案件／プロジェクト…), meetings, decisions, the rest. */
export const TAB_KIND_GROUPS = ['file', 'task', 'bundle', 'meeting', 'decision', 'other'] as const satisfies readonly ThingKind[]
export type TabKindGroup = typeof TAB_KIND_GROUPS[number]

/** Which group a record's tab stands in (a file's is `file`; a record not read yet, `other`). */
export function tabKindGroupOf(r: ThingRecord | null | undefined): TabKindGroup {
  if (!r) return 'other'
  switch (thingKindOf(r)) {
    case 'task': case 'minutes_check': return 'task'
    case 'bundle': return 'bundle'
    case 'meeting': return 'meeting'
    case 'decision': return 'decision'
    default: return 'other'
  }
}

/**
 * A group's name: the core's words, the bundles by the labels of the ones open (「案件・プロジェクト」,
 * `bundleWords`), and 「その他」 for the rest.
 */
export function tabKindGroupName(group: TabKindGroup, bundleTypeLabels: ReadonlyArray<string | null | undefined> = []): string {
  switch (group) {
    case 'file': return THING_NAMES.file
    case 'task': return THING_NAMES.task
    case 'bundle': return bundleWords(bundleTypeLabels)
    case 'meeting': return THING_NAMES.meeting
    case 'decision': return THING_NAMES.decision
    case 'other': return 'その他'
  }
}
