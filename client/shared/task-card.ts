/**
 * The task card (やることのカード, stage 2 S7c; `.claude/rules/tasks-ui.md` "The card"): what main
 * answers for one task, built from the server's answers by `taskCardOf`. What the member can do
 * is offered from the type definition and the member's place in the record (assignee, requester,
 * OK-giver); the server's engine still decides every action. Pure.
 */
import { linkedDriveFileOf, type LinkedDriveFile } from './drive-links'
import { handOverInForce, REVIEW_OKS, WAIT_OVER, waitCameBack } from '../../shared/core/core-types'
import { actionWho, fieldLabel, parseTagsValue, type TypeDefinition } from '../../shared/core/record-types'
import type { ComputedField, LedgerEntry } from '../../shared/core/record-ledger'
import type { AiRunView } from '../../shared/types/ai-runs'
import type { ViewersLabel } from '../../shared/types/viewers'
import type { RecordDetail, RecordSummary } from '../../shared/types/records'
import { personInWho, recordActionChoices } from './record-actions'
import {
  cardFields, historyEntries, historyLines, linkedPathOf, removableOf, summaryView,
  type LinkedPath, type RecordCardField, type RecordCardHistoryLine, type RecordCardLink, type RecordViewSummary,
} from './record-views'

/**
 * A file of the member's own PC linked to the task (a company without the shared folder; records.md
 * "Drive and PC file links"): `path` inside their working folder. The server answers it
 * to its owner alone, so a card that has one is that member's.
 */
export interface TaskLocalFile { path: string }

/** A Google Drive file linked to the task (`drive-links.ts`, shared with the 案件・プロジェクト card). */
export type TaskDriveFile = LinkedDriveFile
export { DRIVE_FILE_NEUTRAL, driveFileUrl } from './drive-links'

/** Under 「ファイル」 in a company with the shared folder: company files and Drive files (owner decision 2026-11-13). */
export const COMPANY_AND_DRIVE_FILES_NOTE = 'つながりは、このやることを見られる人みんなに見えます（Google Drive のファイルの名前は、つないだ人だけ）。Drive のファイルを開けるのは Drive で共有されている人だけで、つないでも共有はされません'

/** Under 「ファイル」 in a company without the shared folder: who sees what. */
export const TYPED_FILES_NOTE = 'Google Drive のファイルは、このやることを見られる人みんなにリンクが見えます（名前は、つないだ人だけ）。開けるのは Drive で共有されている人だけで、つないでも共有はされません。このパソコンのファイルは、あなただけに見えます'

/** What a PC file's row says when it is not on this computer (moved, deleted, or another PC of the member). */
export const LOCAL_FILE_MISSING = 'このパソコンに見つかりません（動かしたか、消したかもしれません）'

export interface TaskCardArg {
  name: string
  label: string
  kind: string
}

export interface TaskCardAction {
  action: string
  title: string
  noteRequired: boolean
  args: TaskCardArg[]
  /** The member may do it only by saying whose OK it was (the assignee completing). */
  needsOk: boolean
  /** Not possible from the current state yet: 着手 first, then this (完了 from 未着手). */
  startFirst: boolean
}

/** An execution run of this record that waits for a person (records.md "Execution runs"). */
export interface TaskCardRun {
  runId: string
  /** The run's state in words (AI_RUN_STATE_LABELS). */
  label: string
  /** 「もう一度」 gives it back to the AI (not while an outside result is unknown). */
  canRetry: boolean
  /** Outside operations whose result is unknown: the member looks in the outside system and says (`seen`: which attempt this shows). */
  unknown: Array<{ key: string; kind: string; seen: string }>
}

/** Where a task came from (言葉の決まり 7.): the meeting or the 連絡 it was made of. */
export interface TaskCardOrigin {
  kind: 'meeting' | 'interaction'
  recordId: string
  title: string
  /** `YYYY-MM-DD…` of the meeting or the 連絡, when known. */
  at: string | null
  /** The AI made it (from a meeting's minutes, a mail…). */
  byAi: boolean
  /** The person who made it, when a person did (or confirmed the AI's suggestion). */
  addedBy: string | null
  /** The words it rests on (the note the AI wrote when it made it). */
  basis: string | null
}

export interface TaskCardData {
  record: RecordViewSummary & { state: string | null; version: number }
  /** `YYYY-MM-DD` or `YYYY-MM-DDTHH:MM`, or null. */
  due: string | null
  tags: string[]
  /** 目的: why it is done. */
  purpose: string | null
  fields: RecordCardField[]
  /** The member's place in it. */
  roles: { assignee: boolean; requester: boolean; okGiver: boolean; reviewer: boolean }
  /** People by name (null = nobody, or not a member any more). */
  names: { assignee: string | null; requester: string | null; reviewer: string | null }
  /** The checker's member id (「終わったので見てもらう」 hands it to them). */
  reviewerId: string | null
  /** The assignee's member id; null = nobody holds it (「自分が担当する」 heads the 「…」). */
  assigneeId: string | null
  /** The member themselves (「自分が担当する」, 「終わったら」's 確かめる人 may be them). */
  self: { id: string; name: string | null }
  /** 終わったら (task version 9): 知らせるだけ or 確かめてから; null before version 9 or unset. */
  whenDone: 'notify' | 'check' | null
  /** The task's 案件 / プロジェクト (its `bundle` link), shown at its head rather than in 「つながっているもの」. */
  bundle: RecordViewSummary | null
  /** The company's チームの進め方: the team's steps (返事待ち, 進めている印, 見てもらう, 差し戻す) are shown. */
  teamMode: boolean
  /** The member may change the task's 案件 (its type's `bundle` link can be set by hand, the task not finished). */
  canSetBundle: boolean
  origin: TaskCardOrigin | null
  /**
   * The task links the 来た連絡 it came from (`interaction`, out): only then does the card ask for
   * the original thread (もとの連絡). A task made by hand has none, so a company without mail or
   * chat never sees that block (owner decision 2026-11-03).
   */
  fromIncoming: boolean
  /** 見られる人 (`POST …/viewers`), only when the server answered it for this task. */
  viewers?: ViewersLabel
  /** Set on 「議事録を確認する」 (`task_kind: minutes_review`), else null. */
  review: MinutesReviewView | null
  actions: TaskCardAction[]
  /** The member may set its tags (タグを付ける: requester or assignee, not finished); tag suggestions add through it. */
  canSetTags: boolean
  /**
   * 件名 and 目的 corrected in place on the card (task version 16: `retitle`, `set_purpose`): what the member may correct now — the
   * requester or the assignee of an open task. Both false on an older server's type (no such actions).
   */
  canEdit: { title: boolean; purpose: boolean }
  /** 「佐藤さんが田中さんの了承を得たとして完了にしました」 while the task stands on that OK. */
  okLine: string | null
  /**
   * Being looked at (確かめ中) after a 「見てもらう」 that attached no file (owner decision 2026-12-19, 4): the card says so in
   * one line (`NO_FILE_HANDED_LINE`); its OK is not stopped. With files attached, the OK is checked against their versions.
   */
  noFileHanded?: boolean
  /** What the AI checked and made (its preparation). */
  prepSummary: string | null
  /** The drafts and approval requests the AI made (「AI が用意したもの」), newest first. */
  prepared: RecordViewSummary[]
  files: LinkedPath[]
  /** A company without the shared folder: the member's own PC files linked here (theirs alone). */
  localFiles: TaskLocalFile[]
  /** Drive files linked here (every company, owner decision 2026-11-13). */
  driveFiles: TaskDriveFile[]
  links: RecordCardLink[]
  history: RecordCardHistoryLine[]
  runs: TaskCardRun[]
  /** Members by name (for 「誰の OK か」 and person arguments), the member excluded. */
  people: Array<{ id: string; name: string }>
  /** 返事待ち's part: while waiting or after the clock gave it back; null otherwise. */
  wait: TaskCardWait | null
  /** The company's own holidays (`YYYY-MM-DD`): the chips and the days count business days. */
  holidays: string[]
}

/**
 * 返事待ち and its 見込み (task version 12): while the task waits, and after the clock gave it
 * back (「先方からの返事が来ていません（3日）」, ［催促の下書きを作る］［もう少し待つ］［完了にする］).
 */
export interface TaskCardWait {
  /** 待っているもの (`waiting_on`). */
  on: string | null
  /** 見込み (`wait_until`, `YYYY-MM-DD[THH:MM]`), or null (a task that waited before version 12). */
  until: string | null
  /** Given back by the clock (`waitCameBack`): when it began to wait (ISO), null when unknown. Null while waiting. */
  cameBack: { waitedSince: string | null } | null
  /** ［見込みを変える］ (`set_wait_until`): the member may, the task still waiting. */
  canChange: boolean
}

export type TaskCardResult =
  | { success: true; card: TaskCardData }
  | { success: false; offline: boolean; notFound?: boolean; error: string }

/** Actions that are the AI's own or need a chooser the card does not have. */
const NOT_ON_CARD = new Set(['finish_prep', 'hand_over', 'set_bundle', 'set_tags', 'set_wait_until',
  // The title and 目的 are corrected where they are shown (`canEdit`), not from 「…」.
  'retitle', 'set_purpose',
  // 「別のもの」 answers 「似ている案があります」 on the meeting's list of proposals (MinutesReview), not here.
  'keep_apart'])
const FIELDS_SHOWN_ELSEWHERE = new Set(['title', 'due', 'tags', 'prep_summary', 'ok_by', 'ok_note', 'accepted_by', 'purpose', 'similar_to', 'apart_by',
  // What the app reads an application's state by (shared/core/chase.ts): nothing a member reads.
  'chase_reading', 'chase_same'])

/** The one line of a 「見てもらう」 with no file attached (`TaskCardData.noFileHanded`). */
export const NO_FILE_HANDED_LINE = 'ファイルは添えずに見てもらっています（どの版に OK したかは残りません）'

const nameOf = (people: Record<string, string>, id: unknown) => (typeof id === 'string' && id ? people[id] ?? 'メンバー' : 'メンバー')
const str = (v: unknown): string | null => (typeof v === 'string' && v ? v : null)

/** The statement of an OK in members' words (never "approved": an OK is not an approval). */
export function okWords(actor: string, okBy: string | null, okNote: string | null): string {
  const whose = okBy ? `${okBy}さんの了承を得たとして` : '了承を得たとして'
  return `${actor}さんが${whose}完了にしました${okNote ? `（${okNote}）` : ''}`
}

/**
 * 経緯's line for archiving a task and bringing it back: 「佐藤さんがアーカイブしました（理由）」,
 * 「佐藤さんがアーカイブから戻しました」. The type still calls the action 中止する (`cancel`); the
 * words are the app's, so released apps and the type's version are untouched.
 */
export function archiveLine(e: Pick<LedgerEntry, 'action' | 'note' | 'fromState' | 'askedBy'>, who: string | undefined): string | null {
  // The member's own AI at their request (task 17): said as such, like every such line (`aiAskedHistoryText`).
  const person = !who ? 'メンバーが' : who === 'AI' ? (e.askedBy ? 'AI が（本人の頼みで）' : 'AI が') : `${who}さんが`
  if (e.action === 'cancel') return `${person}アーカイブしました${e.note ? `（${e.note}）` : ''}`
  if (e.action === 'reopen' && e.fromState === 'cancelled') return `${person}アーカイブから戻しました${e.note ? `（${e.note}）` : ''}`
  return null
}

/**
 * A decision the AI left from the meeting (decision version 6): `may` — whether ［そうです］ (confirm) /
 * ［違う］ (reject) are the member's to press, as the server answers it (`decisionChecks`: the まとまり's
 * 責任者, else the meeting's readers; a department manager, an admin); `cannotRead` — the names of a
 * 責任者 who cannot read this meeting (「〇〇さんはこの会議を見られません」; given only to a reader of the
 * まとまり).
 */
export interface MinutesReviewDecision {
  id: string
  title: string
  state: string | null
  version: number
  may: { confirm: boolean; reject: boolean }
  cannotRead: string[]
}

/** 「議事録を確認する」's own parts (task version 11): the meeting, its summary and the decisions the AI left. */
export interface MinutesReviewView {
  meetingId: string
  meetingTitle: string
  summary: string | null
  decisions: MinutesReviewDecision[]
}

export interface TaskCardSources {
  me: string
  detail: RecordDetail
  /** For 「議事録を確認する」: its meeting as the server answers it (decisions linked to it). */
  meeting?: RecordDetail
  def: TypeDefinition | undefined
  defs: Map<string, TypeDefinition>
  entries: Array<LedgerEntry & { computed?: ComputedField[] }>
  people: Record<string, string>
  runs: AiRunView[]
  /** The company's チームの進め方 (`/me/work-switches` `teamMode.on`); absent = off. */
  teamMode?: boolean
  /** The company's own holidays (`GET /task-settings`); absent = none. */
  holidays?: string[]
  /** `POST /viewers { linked }`'s `cannotOpen`: per linked path, how many who see the task cannot open it. */
  cannotOpen?: unknown
}

export function taskCardOf(src: TaskCardSources): TaskCardData {
  const { me, def, people } = src
  const r = src.detail.record
  const holds = (field: string) => r.fields[field] === me
  const roles = { assignee: holds('assignee'), requester: holds('requested_by'), okGiver: holds('ok_by'), reviewer: holds('reviewer') }
  const personName = (field: string) => { const id = str(r.fields[field]); return id ? people[id] ?? null : null }
  const names = { assignee: personName('assignee'), requester: personName('requested_by'), reviewer: personName('reviewer') }
  const whenDone = r.fields.when_done === 'check' ? 'check' as const : r.fields.when_done === 'notify' ? 'notify' as const : null
  // `link:<name>` (task version 13: 「その会議を読める人」): the server answered the link's record, so the member reads it.
  const readsLink = (name: string) => src.detail.links.some(l => l.direction === 'out' && l.name === name && !!l.record)
  const personMay = (who: string[]) => !!def && personInWho(who, def, r.fields, me, readsLink)
  const offer = (state: string | null, startFirst: boolean): TaskCardAction[] => (def ? recordActionChoices(def, state) : [])
    .filter(c => !NOT_ON_CARD.has(c.action) && c.links.length === 0)
    .flatMap(c => {
      const a = def!.actions[c.action]
      if (a.who.length === 1 && a.who[0] === 'ai') return []
      // `who_unless`: a task to be checked first (終わったら：確かめてから) is not the assignee's to complete.
      const direct = personMay(actionWho(a, r.fields))
      const viaOk = !direct && c.okFrom.some(f => holds(f))
      if (!direct && !viaOk) return []
      return [{
        action: c.action, title: c.title, noteRequired: c.noteRequired, needsOk: viaOk, startFirst,
        args: c.args.map(name => ({ name, label: fieldLabel(def, name), kind: a.args[name] })),
      }]
    })
  const actions = offer(r.state, false)
  // 完了 from 未着手 / 返事待ち: the type completes only what was started, so 着手 goes first.
  const start = actions.find(a => a.action === 'start')
  if (start && !actions.some(a => a.action === 'complete')) {
    const complete = offer(def?.actions.start?.to ?? null, true).find(a => a.action === 'complete')
    if (complete) actions.push(complete)
  }

  const setTags = def?.actions.set_tags
  const canSetTags = !!setTags && personMay(setTags.who) && !(def?.final ?? []).includes(r.state ?? '')
  // An action of the type the member may run on screen now: its `from` holds the state and a person field names them.
  const mayRun = (name: string) => {
    const a = def && Object.prototype.hasOwnProperty.call(def.actions, name) ? def.actions[name] : undefined
    return !!a && (!a.from || (r.state !== null && a.from.includes(r.state))) && personMay(actionWho(a, r.fields))
  }
  const canEdit = { title: mayRun('retitle'), purpose: mayRun('set_purpose') }

  const okBy = str(r.fields.ok_by)
  const okNote = str(r.fields.ok_note)
  const completedEntry = [...src.entries].reverse().find(e => e.action === 'complete')
  const okLine = r.state === 'done' && (okBy || okNote)
    ? okWords(completedEntry ? nameOf(people, completedEntry.actorId) : 'メンバー', okBy ? nameOf(people, okBy) : null, okNote)
    : null

  // 確かめ中 after a hand-over with no file attached (REVIEW_OKS: the core's 見てもらう and its OK).
  const handedBy = Object.prototype.hasOwnProperty.call(REVIEW_OKS, r.type) ? REVIEW_OKS[r.type].handedBy : null
  const handOver = handedBy && def && Object.prototype.hasOwnProperty.call(def.actions, handedBy) ? def.actions[handedBy] : undefined
  const lastHandOver = handedBy && handOver?.to && r.state === handOver.to ? handOverInForce(src.entries, handedBy) : null
  const noFileHanded = lastHandOver !== null && (lastHandOver.attachments ?? []).length === 0

  const lines = historyLines(src.entries, def, people)
  const history = historyEntries(src.entries, def).map((e, i) => {
    // アーカイブ (owner decision 2026-11-03): the app's word for `cancel`, and 戻す for bringing it back.
    const archive = archiveLine(e, lines[i].who)
    if (archive) return { ...lines[i], text: archive }
    const by = e.changes.find(c => c.field === 'ok_by')?.after
    const note = e.changes.find(c => c.field === 'ok_note')?.after
    if (e.action !== 'complete' || (!str(by) && !str(note))) return lines[i]
    return { ...lines[i], text: okWords(nameOf(people, e.actorId), str(by) ? nameOf(people, by) : null, str(note)) }
  })

  const links: RecordCardLink[] = []
  const prepared: RecordViewSummary[] = []
  let bundle: RecordViewSummary | null = null
  let originLink: { kind: 'meeting' | 'interaction'; record: RecordSummary } | null = null
  let fromIncoming = false
  const files: LinkedPath[] = []
  const localFiles: TaskLocalFile[] = []
  const driveFiles: TaskDriveFile[] = []
  for (const l of src.detail.links) {
    if (l.direction === 'out' && l.local && typeof l.local.path === 'string') { localFiles.push({ path: l.local.path }); continue }
    const drive = linkedDriveFileOf(l)
    if (drive) { driveFiles.push(drive); continue }
    if (l.path !== undefined) {
      if (l.direction === 'out') files.push(linkedPathOf({ ...l, path: l.path }, src.cannotOpen))
      continue
    }
    if (!l.record) continue
    const view = summaryView(l.record, src.defs.get(l.record.type))
    if (l.direction === 'out' && l.name === 'prepared') { prepared.push(view); continue }
    if (l.direction === 'out' && l.name === 'bundle') { bundle = view; continue }
    if (l.direction === 'out' && (l.name === 'meeting' || l.name === 'interaction')) originLink ??= { kind: l.name, record: l.record }
    if (l.direction === 'out' && l.name === 'interaction') fromIncoming = true
    // Only this record's own link names say something (「もとの会議」); another record's link to it says nothing more than its kind.
    const label = l.direction === 'out' ? def?.links[l.name]?.label ?? l.name : ''
    const removable = removableOf(r, l)
    links.push({ label, record: view, ...(removable ? { removable } : {}) })
  }
  prepared.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))

  const runs: TaskCardRun[] = src.runs.filter(x => x.recordId === r.id && x.needsPerson).map(x => {
    const unknown = x.operations.filter(o => o.state === 'unknown').map(o => ({ key: o.key, kind: o.kind, seen: o.updatedAt }))
    return { runId: x.id, label: x.label, canRetry: unknown.length === 0, unknown }
  })

  // 返事待ち (task version 12): the 見込み while waiting; given back by the clock, what to do next.
  const back = r.state === WAIT_OVER.task.personTurn && r.type === 'task' ? waitCameBack(r.type, [...src.entries].sort((a, b) => a.version - b.version)) : null
  const setWaitUntil = def?.actions.set_wait_until
  const wait: TaskCardWait | null = r.state === 'waiting' || back ? {
    on: str(r.fields.waiting_on), until: str(r.fields.wait_until),
    cameBack: back ? { waitedSince: back.waitedSince } : null,
    canChange: r.state === 'waiting' && !!setWaitUntil && personMay(setWaitUntil.who),
  } : null

  const created = src.entries.find(e => e.version === 1) ?? null
  const origin: TaskCardOrigin | null = originLink ? {
    kind: originLink.kind, recordId: originLink.record.id, title: originLink.record.title || '（名前なし）',
    at: str(originLink.record.fields.meeting_at) ?? str(originLink.record.fields.occurred_at),
    byAi: created?.actorKind === 'ai' || created?.proposedBy === 'ai',
    addedBy: created && created.actorKind === 'human' ? nameOf(people, created.actorId) : null,
    basis: created && created.actorKind === 'ai' ? str(created.note) : null,
  } : null

  return {
    record: { ...summaryView(r, def), state: r.state, version: r.version },
    due: str(r.fields.due),
    tags: parseTagsValue(r.fields.tags),
    purpose: str(r.fields.purpose),
    fields: cardFields({ ...r, fields: Object.fromEntries(Object.entries(r.fields).filter(([k]) => !FIELDS_SHOWN_ELSEWHERE.has(k))) }, def, people),
    review: r.fields.task_kind === 'minutes_review' && src.meeting ? reviewOf(src.meeting, me, people) : null,
    teamMode: src.teamMode === true,
    roles, names, reviewerId: str(r.fields.reviewer), assigneeId: str(r.fields.assignee), self: { id: me, name: people[me] ?? null }, whenDone, bundle, origin, fromIncoming,
    canSetBundle: !!def?.links.bundle && !def.links.bundle.origin && !(def.final ?? []).includes(r.state ?? ''), actions, canSetTags, canEdit, okLine, noFileHanded,
    prepSummary: str(r.fields.prep_summary),
    prepared, files, localFiles, driveFiles, links, history, runs,
    people: Object.entries(people).filter(([id]) => id !== me).map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name, 'ja')),
    wait, holidays: src.holidays ?? [],
  }
}

/**
 * 「議事録を確認する」 and the meeting card: the meeting's summary and its decisions not retracted, each
 * with who may say 「そうです」 as the server answered (`decisionChecks`, decision version 6). An older
 * server sends none: then the decision's `owner` (its 確かめる人 then) may confirm, as before.
 */
export function reviewOf(meeting: RecordDetail, me: string, people: Record<string, string> = {}): MinutesReviewView {
  const m = meeting.record
  return {
    meetingId: m.id, meetingTitle: m.title || '（名前なし）', summary: str(m.fields.summary_text),
    decisions: meeting.links.flatMap(l => {
      if (l.record?.type !== 'decision' || l.record.state === 'retracted') return []
      const check = meeting.decisionChecks?.[l.record.id]
      const may = check ? { confirm: check.may.confirm, reject: check.may.reject } : { confirm: l.record.fields.owner === me, reject: false }
      const cannotRead = (check?.cannotRead ?? []).map(id => people[id] ?? '責任者')
      return [{ id: l.record.id, title: l.record.title || '（名前なし）', state: l.record.state, version: l.record.version, may, cannotRead }]
    }),
  }
}

/** 「〇〇さんはこの会議を見られません」: a 責任者 the meeting's decisions cannot reach (never widened). */
/**
 * The name of the meeting a やること links, as this card's read answered it (owner memo 「4b-4 挟む部分」 N1, S11 #1): the server
 * lists a linked record only while the reader reads it, so a meeting they no longer read gives null — said beside the
 * date-only title on screen only, never stored, copied into the title or sent anywhere.
 */
/** Whether a やること is still open: not in any final state of its type (完了, アーカイブ, 要らない). */
export function taskStillOpen(record: { state: string | null; finished?: true }): boolean {
  return !record.finished && record.state !== 'done' && record.state !== 'cancelled' && record.state !== 'dismissed'
}

export function linkedMeetingTitle(links: TaskCardData['links']): string | null {
  return links.find(l => l.record?.type === 'meeting')?.record?.title ?? null
}

export function cannotReadLine(names: readonly string[]): string | null {
  const unique = [...new Set(names)]
  if (unique.length === 0) return null
  return `${unique.map(n => `${n}さん`).join('・')}はこの会議を見られません。決めたことの案は、この会議を見られる人が確かめます。`
}
