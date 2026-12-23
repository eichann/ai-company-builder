// What the app shows of records (milestone 5 U8, records.md "The app's views"): search
// hits, the one read-only card a record opens in, and the records linked to a file.
// Main builds these from the server's answers (the server already left out what the
// member may not read); the renderer only draws them. Pure: types and wording.
import type { TypeRetirementReason } from '../../shared/core/type-retirement'
import type { LinkedDriveFile } from './drive-links'
import type { TypeDefinition } from '../../shared/core/record-types'
import { fieldLabel, implementsInterface, parseTagsValue } from '../../shared/core/record-types'
import { BUNDLE_PART_ENDED_ACTION, CORE_STATE_ACTION, OUTSIDE_TIME_ACTION, WAIT_OVER_ACTION } from '../../shared/core/core-types'
import { RECORD_TITLE_CHANGE, type LedgerEntry } from '../../shared/core/record-ledger'
import { fileLinkPath } from '../../shared/core/records'
import type { RecordFieldValue, RecordFindHit, RecordFindHub, RecordSummary } from '../../shared/types/records'
import type { OutsideOwned } from '../../shared/core/outside-fields'
import type { RecordDetailView } from './record-details'
import type { ViewersLabel } from '../../shared/types/viewers'
import type { MyPrivateFolder, PrivateFolderMember } from '../../shared/types/private-folders'
import { stateWord, thingKindOf, thingName, type ThingKind } from './thing-words'
import { aiAskedHistoryText } from './ai-asked'

/** The four kinds people see (design §7-2), plus anything else a company defined. */
export type RecordKind = 'bundle' | 'task' | 'decision' | 'interaction' | 'other'

export const RECORD_VIEWS_OFFLINE_TEXT = 'サーバーにつながらないため、表示できません。つながってから開き直してください。'

export interface RecordViewSummary {
  id: string
  type: string
  /** The kind's plain name (やること, 会議の記録, 案件…: `thingName`), shown small. */
  typeLabel: string
  kind: RecordKind
  title: string
  summary: string
  stateLabel: string | null
  updatedAt: string
  /** Owner-only (「あなただけ」): only the member reading it sees it. */
  personal?: true
  /** Members-only (「この人たちだけ」): only the members on its list see it. */
  membersOnly?: true
  /** A decision marked 例外（この件だけ）: never a precedent for another case. */
  exception?: true
  /** How it is shown (its icon, `ThingIcon`); `typeLabel` is its name. */
  thing: ThingKind
  /** A request (やること, 承認のお願い…) that is over: its row is drawn faint. */
  finished?: true
  /** A meeting's own 「議事録を確認する」: linked to it, but not something its reading made. */
  minutesReview?: true
}

/**
 * The server read only as far as its scan budget (`more` on a query or 探す, records.md "No leaks"): what is shown may
 * not be everything. Said wherever such results show.
 */
export const PARTIAL_RESULTS_NOTE = 'ほかにもある可能性があります（探す範囲の上限に達しました）'

/** `available: false`: records are off for this company (nothing to show, no error). `more`: `PARTIAL_RESULTS_NOTE`. */
export type RecordListResult =
  | { success: true; available: boolean; total: number; records: RecordViewSummary[]; more?: true }
  | { success: false; offline: boolean; error: string }

/** One record 探す found (`recordViews:find`): its row and what the tab narrows and labels by. */
export interface FindHitView {
  record: RecordViewSummary
  /** Its department folder; null = the whole company. */
  department: string | null
  /** The member is in it (owner-only for them, a person field, a meeting's attendee). */
  mine: boolean
  bundle?: { id: string; title: string }
  /** A meeting's own date and time (`meeting_at`), for 「この1週間の会議」. */
  meetingAt?: string
}

export type FindResult =
  | { success: true; available: boolean; total: number; hits: FindHitView[]; hubs: RecordFindHub[]; more?: true }
  | { success: false; offline: boolean; error: string }

export type FindHomeResult =
  | { success: true; available: boolean; bundles: Array<FindHitView & { hub: RecordFindHub }>; meetings: FindHitView[] }
  | { success: false; offline: boolean; error: string }

/** A server hit as the app shows it (`summaryView` with the type's definition). */
export function findHitView(h: RecordFindHit, def: TypeDefinition | undefined): FindHitView {
  const at = h.record.fields.meeting_at ?? h.record.fields.occurred_at
  return {
    record: summaryView(h.record, def), department: h.department, mine: h.mine,
    ...(h.bundle ? { bundle: h.bundle } : {}),
    ...(h.record.type === 'meeting' && typeof at === 'string' && at ? { meetingAt: at } : {}),
  }
}

export interface RecordCardField {
  label: string
  value: string
  /** A field its connected service owns (shared/core/outside-fields.ts): saved there, or changed there only. */
  outside?: OutsideFieldEdit
}
/** How the card offers a service-owned field: ［<service>に保存］ in place (`writable`, an editable kind) or words only. */
export interface OutsideFieldEdit {
  name: string
  rule: 'writable' | 'read-only'
  /** The stored value (what the editor starts from); null when empty. */
  raw: RecordFieldValue
  kind: 'text' | 'number' | 'date' | 'datetime' | 'choice' | 'other'
  /** A choice's options in members' words. */
  options?: Array<{ value: string; label: string }>
}
export interface RecordCardHistoryLine {
  at: string
  text: string
  ai: boolean
  /** The record's version after it, and who did it (「阿部さんが先に変えました」). */
  version?: number
  who?: string
}
export interface RecordCardLink {
  /** The link's label in the record's type (or the other side's inverse name). */
  label: string
  record?: RecordViewSummary
  /** A file or folder of the company folder (company path). */
  path?: string
  broken?: boolean
  /** With `path`: a folder (its row opens it in the file tree). */
  folder?: true
  /** With `path`: how many who can see the record cannot open it (a count, never who or where). */
  cannotOpen?: number
  /**
   * A link between records that can be taken off by hand (not where it came from, not a service's):
   * the record holding it (`id`, its `version` now) and the link's name there. Absent = no 「…」.
   */
  removable?: RemovableLink
  /** The record's own 案件・プロジェクト (its `bundle` link): shown at its head, not on the right. */
  bundle?: true
  /** The record's own 相手 (its `counterpart` link). */
  counterpart?: true
  /** The linked record's version now (to change it, e.g. put a meeting's 宿題 into a new 案件). */
  recordVersion?: number
}

/** A file link as the card shows it: the server's `broken` and `folder`, and who cannot open it. */
export interface LinkedPath { path: string; broken?: boolean; folder?: true; cannotOpen?: number }

/**
 * A file link of `GET /records/item/:id` with `cannotOpen` from `POST /viewers { linked }` (a
 * server without them answers neither: the row is a plain file, nobody counted).
 */
export function linkedPathOf(l: { path: string; broken?: boolean; folder?: unknown }, cannotOpen: unknown): LinkedPath {
  const n = cannotOpen && typeof cannotOpen === 'object' ? (cannotOpen as Record<string, unknown>)[l.path] : undefined
  return {
    path: l.path,
    ...(l.broken !== undefined ? { broken: l.broken } : {}),
    ...(l.folder === true ? { folder: true as const } : {}),
    ...(typeof n === 'number' && Number.isInteger(n) && n > 0 ? { cannotOpen: n } : {}),
  }
}

/** The file links' paths a record answer shows (what `POST /viewers { linked }` asks about). */
export function linkedPaths(links: ReadonlyArray<{ path?: string; direction?: string }>): string[] {
  return [...new Set(links.flatMap(l => (l.path !== undefined && l.direction !== 'in' ? [l.path] : [])))].slice(0, 200)
}

/** What `recordLinks:remove` needs to take one link off (and `tasks:undo` to put it back). */
export interface RemovableLink { source: string; sourceVersion: number; link: string; target: string }

/** The record-to-record link of `l` that may be removed, seen from record `self`. */
export function removableOf(self: Pick<RecordSummary, 'id' | 'version'>, l: { name: string; direction: 'in' | 'out'; record?: Pick<RecordSummary, 'id' | 'version'>; fixed?: true }): RemovableLink | undefined {
  if (!l.record || l.fixed) return undefined
  return l.direction === 'out'
    ? { source: self.id, sourceVersion: self.version, link: l.name, target: l.record.id }
    : { source: l.record.id, sourceVersion: l.record.version, link: l.name, target: self.id }
}
export interface RecordCardView {
  record: RecordViewSummary
  /**
   * 「見るだけ」 (records.md "Features on and off"): the company turned this record's feature off —
   * the card says `FEATURE_OFF_NOTE` and offers nothing to press (the server refuses any change).
   */
  featureOff?: true
  /**
   * With `featureOff`: a migration keeps the record's type 「見るだけ」, and why (records.md "Retired types") — the
   * card says `TYPE_RETIREMENT_WORDS[retired]` instead of the feature's words.
   */
  retired?: TypeRetirementReason
  /** The record's version now (what a link change sends as `expectedVersion`). */
  version?: number
  /** A meeting's, a 来た連絡's or a bundle's own parts (`record-details.ts`); absent for other kinds. */
  detail?: RecordDetailView
  /** 見られる人 (who can see it, `POST …/viewers`); absent when the server did not say. */
  viewers?: ViewersLabel
  /** The AI on this record (plan I.4): working on it now, or what it last did after the last person's change. */
  ai?: { working: boolean; done: { at: string; text: string } | null }
  /** A 非公開 案件・プロジェクト: the private folder that is its 見える範囲 (its 参加者 are that folder's readers). */
  privateFolder?: { scopeId: string; path: string }
  /**
   * Who takes part in it (its private folder's readers): names of those named on the folder and how many
   * owners / admins see it anyway; `members` (the full list) only when the server answered it — to those
   * who may change it (owners / admins, the department's managers).
   */
  participants?: { names: string[]; admins: number; members: PrivateFolderMember[] | null }
  /**
   * 「非公開にする」 (records.md "Making a 案件・プロジェクト private"): a public 案件・プロジェクト this member may
   * make private (the server's `GET …/make-private` answered); absent everywhere else.
   */
  makePrivate?: MakePrivateOffer
  fields: RecordCardField[]
  /** The connected service that owns some of its fields (the server's `outside`): what ［<service>に保存］ sends to. */
  outside?: { service: string; pluginId: string; update: string | null; unreadable?: true }
  history: RecordCardHistoryLine[]
  links: RecordCardLink[]
  /** Google Drive files linked to it (records.md "Drive and PC file links"): the name only for who linked it. */
  driveFiles?: LinkedDriveFile[]
  /**
   * A 案件・プロジェクト whose type has one file link (the core プロジェクト's `files`), its feature on:
   * ［Google Drive のファイルをつなぐ］ is offered (owner decision 2026-11-13; the server decides each link).
   */
  driveLink?: true
}
/** What 「非公開にする」 would do (the server's plan), with the people it names. */
export interface MakePrivateOffer {
  /** The department folder the private folder is made in ('' = the company root). */
  parent: string
  /** Its やること (that the member reads) that will be seen by the participants only. */
  tasks: number
  /** Those the 案件 and its やること name, made participants with the member (owners / admins aside). */
  people: Array<{ id: string; name: string }>
  /** Something linked cannot be changed by this member (or a participant would gain it): the server would refuse. */
  blocked: boolean
  /** The 案件's version when the plan was made (the move's `expectedVersion`). */
  version: number
}

export type MakePrivatePlanResult =
  | { success: true; offer: MakePrivateOffer }
  | { success: false; offline: boolean; error: string }

/** The server's plan as the card may show it; null for anything malformed (an older server sends none). */
export function makePrivateOfferOf(data: unknown, names: Record<string, string>): MakePrivateOffer | null {
  const d = data as { parent?: unknown; tasks?: unknown; people?: unknown; blocked?: unknown; version?: unknown } | null
  if (typeof d !== 'object' || d === null) return null
  if (typeof d.parent !== 'string' || (d.parent !== '' && fileLinkPath(d.parent) !== d.parent)) return null
  if (!Number.isInteger(d.tasks) || (d.tasks as number) < 0 || typeof d.blocked !== 'boolean') return null
  if (!Array.isArray(d.people) || !d.people.every(p => typeof p === 'string' && p !== '')) return null
  if (!Number.isInteger(d.version) || (d.version as number) < 0) return null
  return { parent: d.parent, tasks: d.tasks as number, blocked: d.blocked, version: d.version as number, people: (d.people as string[]).map(id => ({ id, name: names[id] ?? 'メンバー' })) }
}

export type RecordCardResult =
  | { success: true; card: RecordCardView }
  | { success: false; offline: boolean; notFound?: boolean; error: string }

/**
 * The kind a type is shown as: the core types by name, any type implementing `bundle`
 * (a 案件, a 企画, a 取り組み) as a 「まとまり」 — the core never names a business type.
 */
export function recordKindOf(type: string, def?: Pick<TypeDefinition, 'implements'>): RecordKind {
  if (type === 'task' || type === 'approval') return 'task'
  if (type === 'decision') return 'decision'
  if (type === 'interaction' || type === 'meeting' || type === 'outbound_message') return 'interaction'
  if (implementsInterface(def, 'bundle')) return 'bundle'
  return 'other'
}

/** States in members' words, per type: its own `state_labels`, else `thing-words.ts`; a state no one names: null (no chip). */
export const stateLabel = (state: string | null, type?: string, def?: Pick<TypeDefinition, 'stateLabels'>): string | null => stateWord(state, type, def?.stateLabels)

/**
 * Fields kept for the machinery (hashes, outside ids and versions, pointers): never shown to a member, on the card or
 * in the records table (staging 2026-11-29: the table's 「議事録の版」 read `notes:7,transcript:7`, the minutes documents'
 * Google versions the server compares to read them again).
 */
export const MACHINERY_FIELDS: ReadonlySet<string> = new Set(['source_ref', 'source_key', 'payload_hash', 'payload_version', 'result_operation_id', 'provider_message_id', 'doc_version', 'operation'])
/** Also off the card: shown in the card's own parts (attendees, whose turn) or only the approval card's words. */
const HIDDEN_FIELDS = new Set([...MACHINERY_FIELDS, 'next_actor', 'attendees', 'approver_rule', 'approver_role'])

export function summaryView(r: RecordSummary, def: TypeDefinition | undefined): RecordViewSummary {
  return {
    id: r.id, type: r.type, typeLabel: thingName({ type: r.type, typeLabel: def?.label, implements: def?.implements, state: r.state }), kind: recordKindOf(r.type, def),
    title: r.title || '（名前なし）', summary: r.summary, stateLabel: stateLabel(r.state, r.type, def), updatedAt: r.updatedAt,
    ...(r.personal ? { personal: true as const } : {}),
    ...(r.membersOnly ? { membersOnly: true as const } : {}),
    ...(r.exceptionNotice ? { exception: true as const } : {}),
    thing: thingKindOf({ type: r.type, implements: def?.implements, state: r.state }),
    ...(def && implementsInterface(def, 'work') && r.state !== null && def.final.includes(r.state) ? { finished: true as const } : {}),
    ...(r.fields.task_kind === 'minutes_review' ? { minutesReview: true as const } : {}),
  }
}

const BOOL: Record<string, string> = { true: 'はい', false: 'いいえ' }

/** A field's value in members' words: people by name, choices by their label, tags joined. */
export function fieldText(def: TypeDefinition['fields'][string] | undefined, value: RecordFieldValue, people: Record<string, string>): string | null {
  if (value === null || value === '') return null
  if (!def) return String(value)
  switch (def.kind) {
    case 'person': return typeof value === 'string' ? (people[value] ?? 'メンバー') : null
    case 'choice': return typeof value === 'string' ? (def.optionLabels?.[value] ?? value) : String(value)
    case 'boolean': return BOOL[String(value)] ?? String(value)
    case 'tags': { const tags = parseTagsValue(value); return tags.length > 0 ? tags.join('・') : null }
    case 'date': case 'datetime': return String(value).replace('T', ' ').slice(0, 16)
    default: return String(value)
  }
}

const EDITABLE_KINDS = new Set(['text', 'number', 'date', 'datetime', 'choice'])

/** A service-owned field as the card offers it (null when the service does not own it). */
function outsideEditOf(def: TypeDefinition | undefined, name: string, raw: RecordFieldValue | undefined, outside: OutsideOwned | undefined): OutsideFieldEdit | null {
  const rule = outside?.fields[name]
  if (!rule) return null
  const f = def?.fields[name]
  const kind = f && EDITABLE_KINDS.has(f.kind) ? f.kind as OutsideFieldEdit['kind'] : 'other'
  const options = f?.kind === 'choice' ? (f.options ?? []).map(o => ({ value: o, label: f.optionLabels?.[o] ?? o })) : undefined
  return { name, rule, raw: raw ?? null, kind, ...(options ? { options } : {}) }
}

/**
 * The card's 「ほかの項目」. A field its connected service owns carries `outside` (`outside` given): one the person can
 * save there is listed even while empty, so it can be filled.
 */
export function cardFields(r: RecordSummary, def: TypeDefinition | undefined, people: Record<string, string>, outside?: OutsideOwned): RecordCardField[] {
  const out: RecordCardField[] = []
  const names = def ? Object.keys(def.fields) : Object.keys(r.fields)
  for (const name of names) {
    if (HIDDEN_FIELDS.has(name)) continue
    const edit = outsideEditOf(def, name, r.fields[name], outside)
    if (!(name in r.fields) && edit?.rule !== 'writable') continue
    const text = name in r.fields ? fieldText(def?.fields[name], r.fields[name], people) : null
    if (text !== null) out.push({ label: fieldLabel(def, name), value: text, ...(edit ? { outside: edit } : {}) })
    else if (edit?.rule === 'writable') out.push({ label: fieldLabel(def, name), value: '', outside: edit })
  }
  return out
}

const ENGINE_ACTIONS: Record<string, string> = {
  create: '作りました', undo: '取り消しました',
  // 「非公開にする」 (records.md "Making a 案件・プロジェクト private"): the 案件 and each of its narrowed やること.
  make_private: '参加者だけに見えるようにしました', link_file: 'ファイルをつなぎました', unlink_file: 'ファイルを外しました',
  // The server clock (notifications.md "The server clock").
  [WAIT_OVER_ACTION]: '見込みの日時が過ぎたので、追いかけの番にしました',
  // The startup carry-over of a meeting's outside time (records.md "Outside time").
  [OUTSIDE_TIME_ACTION]: '外で起きた日時を共通の欄に写しました',
  // Meeting version 4 (minutes.md "A まとまり chosen later"): the まとまり's part is no more.
  [BUNDLE_PART_ENDED_ACTION]: 'まとまりの分を終わりにして「読んだ」に戻しました',
  // The operator's move out of a state the company had added to a core type (server/src/cli/type-extensions.ts).
  [CORE_STATE_ACTION]: '使われなくなった状態から、本体の状態に移しました',
  // Version 3's actions, still in older meetings' 経緯.
  start_bundle_work: 'まとまりの分を始めました', finish_bundle_work: 'まとまりの分を終えました', fail_bundle_work: 'まとまりの分をできませんでした',
  retry_bundle_work: 'まとまりの分をやり直しにしました', skip_bundle_work: 'まとまりの分をしないことにしました',
}

/**
 * An entry that only set organising labels (an action whose every argument is a `tags` field and
 * that moves no state and sets no link: the task's `set_tags`). Tags are not work, so 経緯 does not
 * show them (owner 2026-11-02); the ledger keeps the entry (undo, audit, replay).
 */
export function labelOnlyEntry(e: LedgerEntry, def: TypeDefinition | undefined): boolean {
  const a = def?.actions[e.action]
  if (!a || a.to !== null || (a.links?.length ?? 0) > 0) return false
  const kinds = Object.values(a.args)
  return kinds.length > 0 && kinds.every(k => k === 'tags')
}

/** The entries 経緯 shows, newest first (`labelOnlyEntry` left out). */
export function historyEntries(entries: readonly LedgerEntry[], def: TypeDefinition | undefined): LedgerEntry[] {
  return entries.filter(e => !labelOnlyEntry(e, def)).sort((a, b) => b.version - a.version)
}

/** 経緯's words for a change of the record's own title (task version 16), before 「（前）→（後）」. */
export const RETITLED_WORDS = '件名を直しました'

/** One line of 経緯 per ledger entry shown (`historyEntries`), newest first. */
export function historyLines(entries: LedgerEntry[], def: TypeDefinition | undefined, people: Record<string, string>): RecordCardHistoryLine[] {
  return historyEntries(entries, def).map(e => {
    const who = e.actorKind === 'ai' ? 'AI' : e.actorKind === 'external' ? (e.actorSource ?? '外のサービス') : (people[e.actorId] ?? 'メンバー')
    // 「件名を直しました（「前」→「後」）」 (task version 16): the record's own title, before and after.
    const retitled = e.changes.find(c => c.field === RECORD_TITLE_CHANGE)
    const titleWords = retitled ? `${e.action === 'undo' ? '件名：' : ''}「${String(retitled.before ?? '')}」→「${String(retitled.after ?? '')}」` : null
    const what = titleWords && e.action !== 'undo' ? RETITLED_WORDS : def?.actions[e.action]?.label ?? ENGINE_ACTIONS[e.action] ?? e.action
    const tail = [titleWords, e.note || null].filter(Boolean).map(x => `（${x}）`).join('')
    // The clock's note already says why (「返事の見込み（11/6）を過ぎました」): one line, not two.
    if (e.action === WAIT_OVER_ACTION && e.note) return { at: e.at, text: `${who}：${e.note}`, ai: false, version: e.version, who }
    // The AI at the member's request (records.md "The AI at the member's request"): said as such.
    if (e.actorKind === 'ai' && e.askedBy) return { at: e.at, text: `${aiAskedHistoryText(def?.actions[e.action]?.label ?? e.action)}${tail}`, ai: true, version: e.version, who }
    return { at: e.at, text: `${who}：${what}${tail}`, ai: e.actorKind === 'ai', version: e.version, who }
  })
}

/**
 * A 非公開 案件's 参加者 from the server's answers (records.md "Private 案件・プロジェクト"): the folder's full list
 * when the member may change it (`GET /private-folders/:scopeId`), else the names every reader is shown
 * (`GET /me/private-folders`). Owners / admins see it anyway: counted, not named.
 */
export function participantsOf(scopeId: string, full: PrivateFolderMember[] | null, mine: readonly MyPrivateFolder[] | null): NonNullable<RecordCardView['participants']> {
  const isAdmin = (role: string) => role === 'owner' || role === 'admin'
  if (full) {
    const named = full.filter(m => m.via === 'rule')
    return { names: named.map(m => m.name || m.email || 'メンバー'), admins: full.length - named.length, members: full }
  }
  const own = mine?.find(f => f.scopeId === scopeId)
  const named = own ? own.viewers.filter(v => !isAdmin(v.role)) : []
  return { names: named.map(v => v.name || 'メンバー'), admins: own ? own.viewers.length - named.length : 0, members: null }
}

/**
 * The server's `outside` of a record detail, read defensively (an older or newer server may send another shape): only a
 * well-formed one counts, so the card never offers a save it cannot send.
 */
export function outsideOf(raw: unknown): OutsideOwned | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined
  const o = raw as Record<string, unknown>
  if (typeof o.service !== 'string' || typeof o.pluginId !== 'string' || !(o.update === null || typeof o.update === 'string')) return undefined
  if (typeof o.fields !== 'object' || o.fields === null || !Array.isArray(o.links)) return undefined
  const fields: OutsideOwned['fields'] = {}
  for (const [k, v] of Object.entries(o.fields as Record<string, unknown>)) if (v === 'writable' || v === 'read-only') fields[k] = v
  return {
    service: o.service, pluginId: o.pluginId, update: o.update as string | null, fields, links: o.links.filter((l): l is string => typeof l === 'string'),
    ...(o.unreadable === true ? { unreadable: true as const } : {}),
  }
}

/** The card's `outside`: where ［<service>に保存］ sends. */
export function outsideCardOf(o: OutsideOwned): NonNullable<RecordCardView['outside']> {
  return { service: o.service, pluginId: o.pluginId, update: o.update, ...(o.unreadable ? { unreadable: true as const } : {}) }
}

/** What the person typed for a service-owned field, as the value ［<service>に保存］ sends (empty → null). */
export function outsideInputValue(edit: Pick<OutsideFieldEdit, 'kind' | 'options'>, text: string): { ok: true; value: string | number | null } | { ok: false; error: string } {
  const t = text.normalize('NFC').trim()
  if (t === '') return { ok: true, value: null }
  switch (edit.kind) {
    case 'number': {
      const n = Number(t.replace(/[,，]/g, '').replace(/[０-９．]/g, c => String.fromCharCode(c.charCodeAt(0) - 0xFEE0)))
      return Number.isFinite(n) ? { ok: true, value: n } : { ok: false, error: '数字で入れてください。' }
    }
    case 'choice':
      return edit.options?.some(o => o.value === t) ? { ok: true, value: t } : { ok: false, error: '選べるものから選んでください。' }
    case 'date':
      return /^\d{4}-\d{2}-\d{2}$/.test(t) ? { ok: true, value: t } : { ok: false, error: '日付を選んでください。' }
    case 'datetime':
      return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(t) ? { ok: true, value: t } : { ok: false, error: '日時を選んでください。' }
    case 'text':
      return { ok: true, value: t }
    default:
      return { ok: false, error: 'ここでは直せない項目です。' }
  }
}
