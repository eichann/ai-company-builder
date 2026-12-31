// A list of the same input, carried through (owner decision 2026-12-24, 案2): its first rows each pressed on their own, the
// rest by one press, one row at a time. A row is one ordinary run of the Skill (work.ts): the operator goes about the page as
// it likes, and right before its write would leave, `letGo` here says whether it is the row the member pressed for.
//
// What always holds:
// - A row leaves only once the disk says it is on its way (`save` before the server lets it in); not kept, nothing leaves.
// - What leaves is what was pressed: a first row, the very write its card showed; one of the rest, the row's own values in
//   the places the first rows showed (browser-list-places.ts), compared here and by the server (digests under a key made
//   anew for every press, never on the disk).
// - Every row goes to the one account of the site the first row left under, where the Skill lets the app see it.
// - One row of one list at a time, and none while one is in doubt (browser-list-run.ts holds the states).
// - Only the member's own presses reach `act`; the AI hears that the card is up, and never a value or a result.
//
// No subject, site or service is known here. Removing the feature: this file, list-store.ts, list-ipc.ts, the card and
// shared/browser-list*.ts, and the `row` of work.ts / `application` of frame-writes.ts.
import crypto from 'node:crypto'
import { BROWSER_REQUEST_LIST, BROWSER_REQUEST_PRESSES, browserRequestPartText } from '../../../../shared/core/browser-request'
import type { BrowserFrameRunStart, BrowserFrameWriteView } from '../../../../shared/types/browser-frames'
import type { BrowserRequestView } from '../../../../shared/types/browser-requests'
import { LIST_WORDS as W, listAlone, listEdited, listRowCounted, listTableProblem, type ListEdits, type ListPerson, type ListRowNow, type ListStop, type ListTable } from '../../../shared/browser-list'
import { aside, accountUnchecked, again, answered, editedBy, goOn, itemOf, leftOutBefore, markThere, moved, nextRow, pressRest, putBack, putRight, rowEnded, seenIn, sending, skipped, startList, stopped, takeBefore, toSee, waits, type ListRun } from '../../../shared/browser-list-run'
import { listBeside, listDiffers, listExpected, listHolds, listLacks, type ListLacks, listPart, listUnplaced, listSame, listSent, listShown, type ListPlace, type ListSeen, type ListSent } from '../../../shared/browser-list-places'
import { listRespelled } from '../../../shared/browser-list-spelling'
import { BROWSER_LIST_TOOL_WORDS as T, LIST_VERB, type BrowserListAction, type BrowserListResult, type BrowserListView, type ListColumn } from '../../../shared/browser-list-card'
import type { ChoiceMatch } from '../../../shared/browser-choice-match'
import { choiceValue, sameWords, type FieldChoices, type PageChoices } from '../../../shared/browser-choices'
import { BROWSER_WORK_LIMITS as L, BROWSER_WORK_WORDS, WORK_WRITE_WHY_WORDS, pressValueShowable, type WorkAnswered } from '../../../shared/browser-frame-writes'
import { doubtNow, type WorkOutcome, type WorkStopReason } from '../../../shared/browser-work-outcome'
import type { BrowserWaitingCard } from '../../../shared/browser-waiting-cards'
import { logErrorKind, safeLog, type SafeLog } from '../../app-log'
import type { FrameWriteRecord, WriterApplication } from './frame-writes'
import { BROWSER_CONFIRM_BUTTON_DEFAULT } from '../../../../shared/core/browser-skill'
import { rowsWrittenBy } from '../../../shared/own-rows'
import type { MemberRows } from './member-given'
import { sameSpelling } from '../../../shared/written-values'
import { STOP_RESULTS } from '../../../shared/browser-result-of'
import type { BrowserResult, BrowserWait } from '../../../../shared/core/browser-result'
import { ALREADY_THERE_WORDS, type ListLook, type LookedThere } from '../../../shared/browser-already-there'
import { rowsAlikeBefore, rowsSeenAfter } from '../../../shared/browser-seen-after'
import type { AlreadyThereAsk } from './already-there'
import type { BrowserForRecord } from './for-record'
import type { BrowserListStore, ListKept, ListOwner } from './list-store'
import type { BrowserFramesApi, BrowserLinesAnswer, BrowserRequestsApi } from './lines-api'
import type { BrowserWorkInput } from './work'

/** What the list is of: fixed at its start. */
interface ListTask {
  conversationId: string | null
  companyRoot: string | null
  site: string
  skill: string
  task: string
  said: readonly string[]
  columns: readonly ListColumn[]
  leftOut: readonly string[]
  file?: BrowserListView['file']
  /** Rows whose values were not found together in the member's own request (own-rows.ts). */
  foreign?: readonly number[]
  /** Of those, the one cell that differs from the table they gave. */
  changed?: ListPerson['changed']
  /** The app has the copy of the table they gave; an AI made it; or why there is no copy. */
  copied?: true
  byAi?: true
  noCopy?: ListPerson['noCopy']
  /** The record of a business step the list is for. */
  record?: string
}
export interface KeptList extends ListKept {
  task: ListTask
  /** The first rows as they went, by row (since the Skill last changed). */
  seen: Readonly<Record<number, ListSeen>>
  /** What the site's fields one chooses from offered then, by place; `label`: the Skill's heading for it. Absent: none (or an older app's list). */
  choices?: Readonly<Record<string, { label: string | null; of: FieldChoices }>>
  /** What the site was sent for the words chosen there, by row and the Skill's heading: another page may offer other things under them. */
  went?: Readonly<Record<number, Readonly<Record<string, string>>>>
  /** The table's words the AI took for a choice of the site's, by column; the table's cells are then those (`edits`). */
  chosen?: Readonly<Record<number, ReadonlyArray<{ from: string; to: string }>>>
  /** Fields that did not offer the first rows the same (one field's choice decides another's), by the Skill's heading. */
  varies?: readonly string[]
  /**
   * The run whose write nobody knows the end of. `recorded`: it ended here, and every write it may have made is one the
   * server has. Without it (a write may have left with no record, the app closed meanwhile, an older app's list) the
   * server's 「送っていない」 is not the whole of it, and never overrules the member who saw the row in.
   */
  doubt: { row: number; runId: string; recorded?: true } | null
  since: string
  /**
   * The site's account the list's first row left under, where the Skill has a marker (`account_marker`): every other row
   * leaves under the same one. Digested under this list's own name, so it says whose it is to nobody. Absent: not known.
   */
  account?: string
  /** Columns rewritten the way the site writes them, by column: one cell before and after. */
  respelled?: Readonly<Record<number, { from: string; to: string }>>
  /** The look at the site before the first row; `looking` until it is over, also when the app was closed meanwhile. */
  look?: ListLook
}

export interface BrowserListsDeps {
  server: () => string
  userId: () => string | null
  work(input: BrowserWorkInput): Promise<{ words: string }>
  /** Which of a field's choices the table's words mean, word by word (choice-match.ts); null: no answer. */
  match(input: ChoiceMatch & { companyId: string; signal: AbortSignal }): Promise<Array<string | null> | null>
  /** Which rows are at the site already (already-there.ts); null: it could not see. */
  look(input: AlreadyThereAsk): Promise<LookedThere | null>
  api: BrowserRequestsApi & Pick<BrowserFramesApi, 'frameGet' | 'frameConfirm'>
  store: BrowserListStore<KeptList>
  forRecord?: Pick<BrowserForRecord, 'row' | 'lineOfList' | 'listEnded'>
  /** A list of the company moved, began or stopped waiting for the member. */
  changed?(companyId: string): void
  now?: () => number
  log?: Pick<SafeLog, 'warn'>
}

export interface BrowserListStart {
  companyId: string
  conversationId: string | null
  companyRoot: string | null
  site: string
  skill: string
  task: string
  said: readonly string[]
  table: ListTable
  columns: readonly ListColumn[]
  record?: string | null
  /** The file the table was read from, for the card. */
  file?: BrowserListView['file']
  /** What the member gave by their own hand (member-given.ts; none: nothing of the table is taken for theirs). */
  given?: MemberRows
  /** `asker()` as taken when the AI asked, before anything was read: a list is only begun for the member who is still there. */
  still(): boolean
  onCard(cardId: string): void
}

/** The kind of application a list's row is to the server. */
const CAPABILITY = 'list-row'
/** A press is sent this often when no answer came (the server answers the same press the same). */
const PRESS_TRIES = 3
/** After this many rows in a row waited for in vain, the site does not show them at that place: the rest are looked for once each. */
const IN_VAIN_ROWS = 2
/** Rows a list may have: the first ones, and as many as one press covers. */
export const LIST_ROWS_MAX = BROWSER_REQUEST_LIST.firstDone + BROWSER_REQUEST_PRESSES.list.max

interface Ref { id: string; version: number }
interface Live {
  owner: ListOwner
  kept: KeptList
  leaving: boolean
  driving: Promise<void> | null
  /** The row on its way: `let` once it may leave (from then on its end is waited for, never cut). */
  going: { row: number; let: boolean; cut: AbortController } | null
  /** The look on its way: the member's stop ends it. */
  looking: AbortController | null
  /** The look after the rows went: anything the member asks for ends it. */
  checking: AbortController | null
  /** What the site showed before the rows of `went` left. In memory alone: other people's things are in it. */
  before: LookedThere | null
  /** What each row held as it left, since that look. */
  went: Map<number, ListSent>
  /** The Skill's account marker, as its last run said it. */
  marker: string | null
  /** This press's key, and what the server holds of each row it covers. */
  key: Buffer
  pressed: Map<number, { id: string; sent: ListSent }>
  /** A first row's write, held until the member presses. */
  ask: { row: number; sent: ListSent; answer(pressed: boolean | 'skip'): void } | null
  message: string | null
  acting: boolean
  /** What was put beside the site's choices and answered, once each: a column for every row, or for one row where its field does not offer all the same. */
  matched: Set<string>
  /** Fields whose choices a row's own page told anew, once a row (by its name to the server). */
  learnt: Set<string>
  /** Rows one after another whose write was waited for to the end and not seen. */
  inVain: number
}

const flat = (s: string) => s.normalize('NFKC').replace(/\s+/g, ' ').trim()
/** The fact of a sentence said to the AI, without what it should tell the member. */
const fact = (words: string) => words.replace(/^(止まりました|始めませんでした)：/, '').split('。')[0]
// eslint-disable-next-line no-control-regex
const HIDDEN_RE = /[\x00-\x08\x0b-\x1f\x7f-\x9f]/
/** A value as the member's cards can show it and a write task takes it. */
const valueOk = (v: string) => v.length <= L.personValue && !HIDDEN_RE.test(v.replace(/\r\n?/g, '\n')) && pressValueShowable(v)
const rowOk = (values: Readonly<Record<string, string>>) => Object.values(values).every(valueOk) && Object.values(values).reduce((n, v) => n + v.length, 0) <= L.personValuesChars

/** Ends that say nothing of the row: the list stands still at once, and the row waits as it was. */
const NOT_THE_ROW: readonly WorkStopReason[] = ['network', 'stop-button', 'ai-stopped', 'window-closed', 'context-changed', 'server-refused', 'earlier-done', 'earlier-unknown', 'steps-unsealed', 'steps-too-large', 'steps-missing', 'steps-changed']

/** What a stop needs of a person, in the shared words. */
const waitOf = (why: WorkStopReason): { wait?: BrowserWait } => { const { wait }: BrowserResult = STOP_RESULTS[why]; return wait ? { wait } : {} }
/** The same for a list's stop: where the server's own reason says it, none. */
const listWaitOf = (why: WorkStopReason) => (why === 'server-refused' ? {} : waitOf(why))

/** The server's word about a press or a row it does not let in. */
function stopOf(a: Exclude<BrowserLinesAnswer, { kind: 'ok' }>): ListStop {
  if (a.kind === 'no-answer') return { kind: 'could-not', why: fact(BROWSER_WORK_WORDS.stoppedBy.network) }
  switch (a.code) {
    case 'BROWSER_REQUEST_LIST_STOPPED': return { kind: 'could-not', why: T.siteRefuses }
    case 'BROWSER_REQUEST_PRESS_LATE':
    case 'BROWSER_REQUEST_CARD_LATE': return { kind: 'could-not', why: T.late }
    case 'BROWSER_REQUEST_LIST_OTHER_SKILL':
    case 'BROWSER_REQUEST_LIST_FIRST': return { kind: 'could-not', why: T.skillChanged, firsts: true }
    case 'BROWSER_REQUEST_LIST_NOT_AHEAD': return { kind: 'each', why: T.notAhead }
    case 'BROWSER_REQUEST_LIST_ONE_BY_ONE': return { kind: 'each', why: T.personSends }
    case 'BROWSER_AI_STOPPED': return { kind: 'could-not', why: fact(BROWSER_WORK_WORDS.stoppedBy['ai-stopped']), ...waitOf('ai-stopped') }
    case 'BROWSER_REQUEST_IN_DOUBT': return { kind: 'could-not', why: T.inDoubt, ...waitOf('earlier-unknown') }
    case 'BROWSER_REQUEST_RESTARTED': return { kind: 'could-not', why: T.restarted }
    default: return { kind: 'could-not', why: T.refused }
  }
}

/** A list kept before a stop said what it needs of a person: that an earlier write is in doubt is still so. */
const doubtSaid = (kept: KeptList): KeptList => {
  const { stop } = kept.run
  return stop?.kind === 'could-not' && !stop.wait && stop.why === T.inDoubt ? { ...kept, run: { ...kept.run, stop: { ...stop, ...waitOf('earlier-unknown') } } } : kept
}

/** Why this Skill cannot be used for a list, in words, or null. */
function unfitOf(task: ListTask, run: BrowserFrameRunStart): string | null {
  if (run.frames.some(f => f.confirm === 'person' && f.files !== undefined)) return T.sendsFile
  if (run.frames.some(f => f.confirm === 'person' && f.listed !== true)) return T.personSends
  if (run.needsApproval) return T.notAhead
  if (run.frames.length !== 1 || run.frames[0].max !== 1) return T.manyWrites
  const [{ method, fields, bind = {}, showAll }] = run.frames
  // The card's words are of entering: a list that takes things away is another thing, with its own words and care.
  if ([method, ...Object.entries(fields).flatMap(([k, v]) => (k.toLowerCase() === '_method' ? [v] : []))].some(m => m.toUpperCase() === 'DELETE')) return T.deletes
  // Its fields have no headings of the Skill's: the first rows' writes say where each value went (`listUnplaced`).
  if (showAll) return null
  const labels = Object.values(bind)
  const missing = labels.find(label => !task.columns.some(c => c.label === label))
  if (missing !== undefined) return T.noPlace(missing)
  // The table would say it goes in, and the site would never get it.
  const unbound = task.columns.find(c => !labels.includes(c.label))
  return unbound === undefined ? null : T.notBound(unbound.column)
}

/** What the list keeps of a write that is the person's own to send; undefined: it is not. */
function personOf(task: ListTask, run: BrowserFrameRunStart, before: ListPerson | undefined): ListPerson | undefined {
  const [frame] = run.frames
  if (frame.confirm !== 'person') return undefined
  const money = (frame.money ?? []).map(field => task.columns.findIndex(c => c.label === frame.bind?.[field]))
  return { foreign: task.foreign ?? [...Array(LIST_ROWS_MAX).keys()], ...(task.changed ? { changed: task.changed } : {}), ...(task.copied ? { copied: task.copied } : {}), ...(task.byAi ? { byAi: task.byAi } : {}), ...(task.noCopy ? { noCopy: task.noCopy } : {}), firsts: before?.firsts ?? [], money, verb: frame.button ?? BROWSER_CONFIRM_BUTTON_DEFAULT }
}

/** How far a row's run got. */
interface RowRun {
  row: number
  /** It was let go: it may have left. */
  let: boolean
  /** The member left this row out on its own card. */
  skip?: true
  /** The member stopped the list meanwhile. */
  halted: boolean
  stop: ListStop | null
  /** The place that held another value than the table. */
  differs: string | null
  /** A cell the site's own field does not offer, and what it offers. */
  lacks: string | null
  /** What became of its run, as it was judged once for every write run (browser-work-outcome.ts). */
  ended: WorkOutcome<FrameWriteRecord> | null
  words: string
}

/**
 * What a run's outcome means for its row and for the list (whether the write was done, was not or is in doubt is read off
 * the outcome, never judged here); `now` null: nothing was let go, so the row waits as before.
 */
function rowAfter(g: RowRun): { now: ListRowNow | null; stop: ListStop | null } {
  const end = g.ended?.end ?? null
  // Let go, and nobody says how it ended: in doubt too.
  const standing = g.ended?.standing ?? (g.let ? 'in-doubt' : 'not-done')
  if (standing === 'in-doubt') return { now: { state: 'unknown' }, stop: null }
  const bySite = g.ended?.notDone.find(r => r.outcome === 'site-refused')
  // The row's own answer never hides why its run ended: a reason that is the list's stops it, whatever became of the row.
  const ofEnd: ListStop | null = end?.kind !== 'stopped' ? null
    // 「まだ送っていません」 is said of this row only when it has no answer of its own.
    : end.why === 'need-login' ? { kind: 'login', ...(standing === 'done' || bySite ? {} : { row: g.row }) }
      : end.why === 'other-account' || end.why === 'account-unread' ? { kind: 'could-not', why: end.why === 'other-account' ? T.accountChanged : T.accountUnread, openSite: true, ...listWaitOf(end.why) }
      : NOT_THE_ROW.includes(end.why) ? { kind: 'could-not', why: end.why === 'earlier-unknown' ? T.inDoubt : fact(BROWSER_WORK_WORDS.stoppedBy[end.why]), ...listWaitOf(end.why) } : null
  if (standing === 'done') return { now: { state: 'done', ...(end?.kind === 'done' && g.ended?.readBack === 'matched' ? {} : { unseen: true as const }), ...(end?.kind === 'done' && end.business === 'differs' ? { read: 'differs' as const } : {}) }, stop: end?.kind === 'done' && (end.business === 'differs' || end.business === 'still-before') ? { kind: 'could-not', why: end.business === 'differs' ? T.differs(g.row) : T.stillBefore(g.row) } : g.stop ?? ofEnd }
  if (bySite) return { now: { state: 'refused', why: T.siteRefused(bySite.status) }, stop: ofEnd }
  const stop = g.stop ?? ofEnd ?? (g.ended ? null : { kind: 'could-not', why: fact(g.words || BROWSER_WORK_WORDS.failed) })
  // Let in once, the server never takes this row under this name again.
  // Said on the row too: the last row of a list leaves it through, with no stop to say why.
  if (g.let) return { now: { state: 'not-sent', why: end?.kind === 'stopped' && (end.why === 'other-account' || end.why === 'account-unread') ? WORK_WRITE_WHY_WORDS[end.why] : g.ended?.notDone.some(r => r.why === 'choices-differ') ? WORK_WRITE_WHY_WORDS['choices-differ'] : T.notLeft, ...(end?.kind === 'stopped' && (end.why === 'other-account' || end.why === 'account-unread') ? waitOf(end.why) : {}) }, stop }
  if (stop || g.halted) return { now: null, stop: g.halted ? null : stop }
  const refused = g.ended?.notDone.filter(r => r.why !== null).at(-1)
  const why = g.lacks !== null ? g.lacks : g.differs !== null ? W.heldOther(g.differs) : refused?.why ? WORK_WRITE_WHY_WORDS[refused.why] : end?.kind === 'stopped' ? fact(BROWSER_WORK_WORDS.stoppedBy[end.why]) : T.noWrite
  return { now: { state: 'not-sent', why }, stop: null }
}

export function wireBrowserLists(deps: BrowserListsDeps) {
  const now = deps.now ?? Date.now
  const lists = new Map<string, Live>()
  /** Whose lists were read from the disk: server, account and company. */
  const read = new Set<string>()
  /** Bumped by `clear()` (sign-out), as this PC's registration keeps it (device.ts). */
  let generation = 0

  const live = (owner: ListOwner, kept: KeptList, leaving: boolean): Live => {
    const l: Live = { owner, kept, leaving, driving: null, going: null, looking: null, checking: null, before: null, went: new Map(), marker: null, key: crypto.randomBytes(32), pressed: new Map(), ask: null, message: null, acting: false, inVain: 0, matched: new Set(), learnt: new Set() }
    lists.set(owner.cardId, l)
    return l
  }
  const tell = (l: Live) => deps.changed?.(l.owner.companyId)

  /** As it is, on the disk: a row not let go yet is a row not sent (the app closing then leaves nothing in doubt). */
  function save(l: Live): boolean {
    const g = l.going
    return deps.store.save(l.owner, g && !g.let ? { ...l.kept, run: putBack(l.kept.run, g.row) } : l.kept)
  }
  function set(l: Live, run: ListRun, more: Partial<KeptList> = {}): boolean {
    l.kept = { ...l.kept, ...more, run }
    const kept = save(l)
    tell(l)
    return kept
  }

  /** The member's lists of a company: those of this app run, and those left on the disk before it. */
  function mine(companyId: string): Live[] {
    const userId = deps.userId()
    if (!userId) return []
    const who = { server: deps.server(), userId, companyId }
    const place = JSON.stringify(who)
    if (!read.has(place)) {
      read.add(place)
      deps.store.tidy()
      for (const k of deps.store.all(who)) if (!lists.has(k.cardId)) live({ ...who, cardId: k.cardId }, doubtSaid(k.kept), k.leaving)
    }
    return [...lists.values()].filter(l => l.owner.userId === userId && l.owner.companyId === companyId && l.owner.server === who.server)
  }
  const find = (companyId: string, cardId: string) => mine(companyId).find(l => l.owner.cardId === cardId) ?? null

  const digest = (l: Live, sent: ListSent) => `hmac:${crypto.createHmac('sha256', l.key).update(browserRequestPartText(listPart(sent)), 'utf8').digest('hex')}`

  const accountOf = (l: Live, mark: string) => crypto.createHmac('sha256', l.kept.run.origin).update(mark, 'utf8').digest('hex')

  /** A row's values by the site's heading, with what the member put right. */
  function rowOf(l: Live, row: number): Record<string, string> {
    const table = listEdited(l.kept.run.table, l.kept.run.edits)
    return Object.fromEntries(l.kept.task.columns.map((c, i) => [c.label, table.rows[row][i]]))
  }

  /** What the site is sent for the row's own words, by the Skill's fields. */
  const sentFor = (l: Live, values: Readonly<Record<string, string>>): Record<string, string> => Object.fromEntries(Object.entries(l.kept.choices ?? {}).flatMap(([key, { label, of }]) => {
    const v = label === null || values[label] === undefined ? null : choiceValue(of, values[label])
    return v && 'value' in v ? [[key.replace(/^field:/, ''), v.value]] : []
  }))
  /** The write's places known of a row: this app run's latest one first; a first row kept with the list where this run has none. */
  const sentEntriesOf = (l: Live, row: number): Array<[string, ListPlace]> => Object.entries((l.went.get(row) ?? l.kept.seen[row]?.sent ?? {}) as ListSent)
  /** Every heading a place of a row's write may have held, where the Skill names none. */
  const heldLabelsOfPlace = (l: Live, row: number, key: string, p: ListPlace): readonly string[] => {
    if (p.label !== null) return [p.label]
    const firsts = Object.values(l.kept.seen)
    const places = firsts.map(s => s.sent[key])
    if (firsts.length > 0 && places.every(x => x !== undefined)) {
      return l.kept.task.columns.flatMap((c) => {
        const every = firsts.every((s, i) => {
          const [at, v] = [places[i], s.row[c.label]]
          return at !== undefined && v !== undefined && v !== '' && listHolds(at, v)
        })
        return every ? [c.label] : []
      })
    }
    // An older list has no first rows to read it by: only this row's exact explanations.
    const values = l.kept.seen[row]?.row ?? rowOf(l, row)
    return l.kept.task.columns.flatMap((c) => {
      const v = values[c.label]
      return v !== undefined && v !== '' && listHolds(p, v) ? [c.label] : []
    })
  }
  /** The heading a place of a row's write held, where the Skill names none: the one column it held in every first row, never a guess of two. */
  const labelsOfPlace = (l: Live, row: number, key: string, p: ListPlace): readonly string[] => {
    const held = heldLabelsOfPlace(l, row, key, p)
    return held.length === 1 ? held : []
  }
  /** The heading a choice field's place is known to have held; a null one that cannot be told is no heading's. */
  const labelsOfChoice = (l: Live, key: string): readonly string[] => {
    const c = l.kept.choices?.[key]
    if (!c) return []
    if (c.label !== null) return [c.label]
    const held = new Set<string>()
    for (const row of l.kept.run.table.rows.keys()) for (const [k, p] of sentEntriesOf(l, row)) if (k === key) for (const label of labelsOfPlace(l, row, k, p)) held.add(label)
    return held.size === 1 ? [...held] : []
  }
  /** What the site was sent for a row, by heading; two places that disagree for one heading say nothing of it. */
  const sentValuesOf = (l: Live, row: number): Readonly<Record<string, string>> => {
    const byLabel = new Map<string, string | null>()
    const put = (label: string, value: string) => {
      if (!byLabel.has(label)) byLabel.set(label, value)
      else if (byLabel.get(label) !== value) byLabel.set(label, null)
    }
    for (const [label, value] of Object.entries(l.kept.went?.[row] ?? {})) put(label, value)
    for (const [key, p] of sentEntriesOf(l, row)) if (p.values.length === 1) for (const label of labelsOfPlace(l, row, key, p)) put(label, p.values[0])
    return Object.fromEntries([...byLabel].flatMap(([label, value]) => (value === null ? [] : [[label, value] as const])))
  }
  /**
   * Rows of `table` this list has too (`all`), those it sent or may have sent, and of them those it knew to be in (`known`: by the values that went, never by the file's from before the member's fix): by every value the site got, as the file
   * or the member's fix has it. Headings only one of the two has (the Skill changed between them) are not compared.
   */
  function sharedWith(l: Live, table: ListTable, columns: readonly ListColumn[]): { all: number[]; sent: number[]; known: number[] } {
    const { run, task } = l.kept
    const both = columns.map(c => c.label).filter(label => task.columns.some(c => c.label === label)).sort()
    const choiceLabels = new Set([
      ...Object.keys(l.kept.choices ?? {}).flatMap(key => labelsOfChoice(l, key)),
      ...Object.values(l.kept.went ?? {}).flatMap(wentRow => Object.keys(wentRow)),
    ])
    // A value itself may name the row only where no choice of its page reads as that value; what the Skill's headings were sent is kept over a restart.
    const directValues = new Map<string, string[]>()
    const putDirect = (label: string, value: string) => { if (!directValues.get(label)?.includes(value)) directValues.set(label, [...(directValues.get(label) ?? []), value]) }
    run.table.rows.forEach((_, row) => {
      if (!['done', 'unknown', 'sending'].includes(run.states[row]?.state ?? 'todo')) return
      for (const [label, value] of Object.entries(l.kept.went?.[row] ?? {})) putDirect(label, value)
      for (const [key, p] of sentEntriesOf(l, row)) {
        if (p.values.length !== 1 || (p.words !== undefined && p.byValue !== true)) continue
        for (const label of labelsOfPlace(l, row, key, p)) putDirect(label, p.values[0])
      }
    })
    // A choice place whose column cannot be told: its value may belong to any column it held, and never says a row is in.
    const unclearValues = new Map<string, readonly string[]>()
    const unclearValuesByRow = new Map<number, Map<string, readonly string[]>>()
    const putUnclear = (into: Map<string, readonly string[]>, label: string, value: string) => { if (!into.get(label)?.includes(value)) into.set(label, [...(into.get(label) ?? []), value]) }
    run.table.rows.forEach((_, row) => {
      if (!['done', 'unknown', 'sending'].includes(run.states[row]?.state ?? 'todo')) return
      for (const [key, p] of sentEntriesOf(l, row)) {
        const held = p.values.length === 1 && p.words !== undefined ? heldLabelsOfPlace(l, row, key, p) : []
        if (held.length <= 1) continue
        const ofRow = unclearValuesByRow.get(row) ?? new Map<string, readonly string[]>()
        unclearValuesByRow.set(row, ofRow)
        for (const label of held) {
          putUnclear(unclearValues, label, p.values[0])
          putUnclear(ofRow, label, p.values[0])
        }
      }
    })
    const noUnclear: ReadonlyMap<string, readonly string[]> = new Map<string, readonly string[]>()
    const offersOf = (label: string) => Object.entries(l.kept.choices ?? {}).flatMap(([key, c]) => (labelsOfChoice(l, key).includes(label) ? [c.of] : []))
    const directValue = (label: string, v: string) => {
      if (offersOf(label).some(of => of.some(c => sameWords(c[0], v)))) return undefined
      return directValues.get(label)?.find(x => listSame([x], [v]))
    }
    const sentChoice = (label: string, v: string) => {
      for (const of of offersOf(label)) {
        const x = choiceValue(of, v)
        if ('value' in x) return x.value
      }
      return undefined
    }
    // By its words, or by what the site is sent for them (a row that went: what it was sent): 「初級」 and the number it stands for there are one row.
    // `keys` keeps apart what may only be alike; `sure` is only what may count a row as known to be in.
    const keys = (row: readonly string[], cols: readonly ListColumn[], went: Readonly<Record<string, string>> = {}, unclearOf: ReadonlyMap<string, readonly string[]> = unclearValues, unclearSent = false): { keys: string[]; sure: string[] } => {
      const cell = (label: string) => row[cols.findIndex(c => c.label === label)] ?? ''
      const said = both.map(cell)
      // Words are compared with words, values sent to the site with values: the same string in the other kind is another thing.
      const read = said.map((v, i): { sent: unknown; sure: string | undefined } => {
        const label = both[i]
        if (!choiceLabels.has(label)) {
          const x = sameSpelling(v)
          return { sent: x, sure: x }
        }
        const direct = went[label] ?? directValue(label, v)
        // Where the field's choices depend on its row, no one set of them says what this word meant. A value itself still means itself.
        if ((l.kept.varies ?? []).includes(label)) return { sent: { unclearChoice: label }, sure: direct }
        const sent = direct ?? sentChoice(label, v)
        return { sent: sent ?? { unresolved: sameSpelling(v) }, sure: sent }
      })
      const words = JSON.stringify(['words', said.map(sameSpelling)])
      const values = JSON.stringify(['values', read.map(x => x.sent)])
      // One more key for every column the value may have gone through; never one `sure` counts by.
      const possible = both.flatMap((label, i) => (unclearOf.get(label) ?? []).flatMap((value) => {
        if (!unclearSent && !listSame([cell(label)], [value])) return []
        return [JSON.stringify(['possible-choice-value', read.map((x, k) => (k === i ? value : x.sent))])]
      }))
      return {
        keys: [words, values, ...possible],
        sure: [words, ...(read.every(x => x.sure !== undefined) ? [JSON.stringify(['values', read.map(x => x.sure!)])] : [])],
      }
    }
    const rows = [run.table, listEdited(run.table, run.edits)].flatMap(t => t.rows.map((r, i) => ({ keys: keys(r, task.columns, sentValuesOf(l, i), unclearValuesByRow.get(i) ?? noUnclear, true).keys, sent: ['done', 'unknown', 'sending'].includes(run.states[i]?.state ?? 'todo') })))
    const among = (of: Set<string>) => table.rows.flatMap((r, i) => (keys(r, columns).keys.some(k => of.has(k)) ? [i] : []))
    // Two rows alike and one of them in: one is known to be.
    const known = (of: string[][]) => table.rows.flatMap((r, i) => { const mine = keys(r, columns).sure; const at = of.findIndex(o => o.some(k => mine.includes(k))); return at < 0 ? [] : (of.splice(at, 1), [i]) })
    const went = listEdited(run.table, run.edits)
    // Known only where every column went: what the other list never sent is not known to be in.
    const whole = both.length === columns.length && both.length === task.columns.length
    // Nor what the page or the task put in beside the table (another month): it may be another thing this time.
    const seen = Object.values(l.kept.seen)
    const beside = seen.length === 0 || listBeside(seen, seen[0].sent).some(b => 'value' in b.from)
    const inThere = !whole || beside ? [] : went.rows.flatMap((r, i) => (run.states[i]?.state === 'done' && ['done', 'already'].includes(listRowCounted(run.states[i], false).is) ? [keys(r, task.columns, sentValuesOf(l, i)).sure] : []))
    return both.length === 0 ? { all: [], sent: [], known: [] } : { all: among(new Set(rows.flatMap(r => r.keys))), sent: among(new Set(rows.flatMap(r => (r.sent ? r.keys : [])))), known: known(inThere) }
  }
  /** May it still send a row without the member asking for another list? One they stopped themselves may not. */
  const goesOn = ({ kept: { run } }: Live) => run.phase !== 'finished' && run.stop?.kind !== 'each' && run.stop?.kind !== 'person' && !(run.stop?.kind === 'could-not' && run.stop.account)
    && run.table.rows.some((_, row) => waits(run, row) || run.states[row]?.state === 'unknown' || run.states[row]?.state === 'sending')

  async function draft(l: Live, row: number, sent: ListSent): Promise<{ ref: Ref } | { stop: ListStop }> {
    const part = digest(l, sent)
    const a = await deps.api.requestDraft(l.owner.companyId, { origin: l.kept.run.origin, capability: CAPABILITY, item: itemOf(l.kept.run, row), host: l.kept.task.site, pages: 1, payload: part, parts: [part] })
    if (a.kind !== 'ok') return { stop: stopOf(a) }
    const r = a.value as BrowserRequestView | null
    return r && typeof r.id === 'string' && Number.isSafeInteger(r.version) ? { ref: { id: r.id, version: r.version } } : { stop: { kind: 'could-not', why: T.refused } }
  }
  async function register(l: Live, requests: Ref[], list: boolean): Promise<{ token: string; until: number } | { stop: ListStop }> {
    const a = await deps.api.requestPressRegister(l.owner.companyId, { requests, ...(list ? { list: true as const } : {}) })
    if (a.kind !== 'ok') return { stop: stopOf(a) }
    const r = a.value as { pressToken?: unknown; expiresAt?: unknown } | null
    const until = typeof r?.expiresAt === 'string' ? Date.parse(r.expiresAt) : Number.NaN
    return typeof r?.pressToken === 'string' && Number.isFinite(until) ? { token: r.pressToken, until } : { stop: { kind: 'could-not', why: T.refused } }
  }
  /** The member's press, told to the server. Null: taken. */
  async function press(l: Live, token: string, requests: Ref[]): Promise<ListStop | null> {
    let a: BrowserLinesAnswer = { kind: 'no-answer' }
    for (let i = 0; i < PRESS_TRIES && a.kind === 'no-answer'; i++) a = await deps.api.requestPress(l.owner.companyId, { pressToken: token, requests })
    return a.kind === 'ok' ? null : stopOf(a)
  }

  /** What the fields one chooses from offer, by place, beside what was known of the others. */
  function choicesOf(l: Live, sent: ListSent, choices: PageChoices | undefined): NonNullable<KeptList['choices']> {
    const of = Object.entries(sent).flatMap(([key, p]) => { const now = p.words === undefined ? undefined : choices?.get(key.replace(/^field:/, '')); return now ? [[key, { label: p.label, of: now }] as const] : [] })
    return { ...l.kept.choices, ...Object.fromEntries(of) }
  }
  const offered = (l: Live) => Object.fromEntries(Object.entries(l.kept.choices ?? {}).map(([key, c]) => [key, c.of]))
  const expected = (l: Live, row: number) => listExpected(Object.values(l.kept.seen), rowOf(l, row), offered(l))
  /** A field whose value stands for no one choice: nobody can say what goes in, or two of them read the same on the card. */
  const unclear = (sent: ListSent, choices: PageChoices | undefined): ListStop | null => {
    const p = Object.entries(sent).find(([key, x]) => {
      const of = x.words === undefined ? undefined : choices?.get(key.replace(/^field:/, ''))
      return of !== undefined && (typeof x.words === 'string' ? 'why' in choiceValue(of, x.words) : x.label !== null)
    })?.[1]
    return p ? { kind: 'each', why: W.choiceTwice(p.name) } : null
  }

  /** A first row's write on the card, held until the member presses for it. */
  async function askFirst(l: Live, row: number, sent: ListSent, signal: AbortSignal): Promise<{ id: string } | { stop: ListStop } | { skip: true }> {
    if (!Object.values(sent).every(p => pressValueShowable(p.name) && [...p.values, p.words ?? ''].every(pressValueShowable))) return { stop: { kind: 'each', why: `${W.badValue}。` } }
    const drafted = await draft(l, row, sent)
    if ('stop' in drafted) return drafted
    const card = await register(l, [drafted.ref], false)
    if ('stop' in card) return card
    let late = false
    const pressed = await new Promise<boolean | 'skip'>((resolve) => {
      const timer = setTimeout(() => { late = true; resolve(false) }, Math.max(0, card.until - now()))
      const done = (yes: boolean | 'skip') => { clearTimeout(timer); resolve(yes) }
      signal.addEventListener('abort', () => done(false), { once: true })
      l.ask = { row, sent, answer: done }
      if (signal.aborted) done(false)
      else tell(l)
    })
    l.ask = null
    if (pressed === 'skip') return { skip: true }
    if (!pressed) return { stop: late ? { kind: 'could-not', why: T.cardLate } : { kind: 'person' } }
    const refused = await press(l, card.token, [drafted.ref])
    return refused ? { stop: refused } : { id: drafted.ref.id }
  }

  const varies = (l: Live, label: string) => l.kept.varies?.includes(label) === true
  /** A row's words are put beside its own page's choices alone after the press, and where the rows are not offered the same. */
  const matchKey = (l: Live, column: number, row: number) => (l.kept.run.phase === 'first' && !varies(l, l.kept.task.columns[column].label) ? `${column}` : `${column}:${itemOf(l.kept.run, row)}`)
  const sameOffers = (a: FieldChoices, b: FieldChoices) => JSON.stringify(a) === JSON.stringify(b)

  /**
   * A first row's page offers something else in a field than the page of the first row before it: from now on each row is
   * looked at by its own page, and what a word of another row was taken for on another page counts no more.
   */
  function noteVarying(l: Live, bind: Readonly<Record<string, string>>, choices: PageChoices | undefined): void {
    if (l.kept.run.phase !== 'first') return
    for (const [field, label] of Object.entries(bind)) {
      const [was, is] = [l.kept.choices?.[`field:${field}`]?.of, choices?.get(field)]
      if (varies(l, label) || !was?.some(([, v]) => v !== '') || !is?.some(([, v]) => v !== '') || sameOffers(was, is)) continue
      const { run, chosen = {}, varies: before = [] } = l.kept
      const column = l.kept.task.columns.findIndex(c => c.label === label)
      const done = (row: number) => run.states[row]?.state === 'done'
      const taken = (row: number, to: string) => (chosen[column] ?? []).some(p => p.to === to && p.from === run.table.rows[row]?.[column])
      const cells = Object.fromEntries(Object.entries(run.edits.cells).map(([r, c]) => [r, done(Number(r)) ? c : Object.fromEntries(Object.entries(c).filter(([k, to]) => Number(k) !== column || !taken(Number(r), to)))]))
      const pairs = (chosen[column] ?? []).filter(p => run.table.rows.some((r, row) => done(row) && r[column] === p.from))
      set(l, { ...run, edits: { ...run.edits, cells } }, { varies: [...before, label], ...(column in chosen ? { chosen: { ...chosen, [column]: pairs } } : {}) })
    }
  }

  /**
   * The words of the rows to come that are no choice of their field, taken for the choice they mean: the AI says which, once
   * a column (`matchKey`), and the table then reads as the site's choice, for the member to see on this row's card. False:
   * not known, no answer came.
   */
  async function matchWords(l: Live, row: number, bind: Readonly<Record<string, string>>, choices: PageChoices | undefined, signal: AbortSignal): Promise<boolean> {
    let known = true
    for (const [field, label] of Object.entries(bind)) {
      const of = choices?.get(field)
      const column = l.kept.task.columns.findIndex(c => c.label === label)
      if (!of || column < 0) continue
      const key = matchKey(l, column, row)
      if (l.matched.has(key)) continue
      const { rows } = listEdited(l.kept.run.table, l.kept.run.edits)
      // A row an earlier list sent stays as it went: other words there would read as the member's own change.
      const open = [...rows.keys()].filter(i => (key.includes(':') ? i === row : l.kept.run.states[i]?.state !== 'done' && !l.kept.run.states[i]?.before) && flat(rows[i][column]) !== '')
      const lacks = [...new Set(open.map(i => rows[i][column]))].flatMap((word) => { const x = listLacks(label, word, of); return x?.why === 'none' ? [x] : [] })
      if (lacks.length === 0) continue
      const words = lacks.map(x => x.cell)
      const offers = lacks[0].offers.filter(o => 'value' in choiceValue(of, o))
      const picks = offers.length === 0 ? [] : await deps.match({ companyId: l.owner.companyId, request: [l.kept.task.task, ...l.kept.task.said].join('\n'), field: label, words, choices: offers, signal }).catch(() => null)
      if (signal.aborted) return false
      if (picks === null) { known = false; continue }
      l.matched.add(key)
      const pairs = words.flatMap((from, i) => { const to = picks[i]; return typeof to === 'string' && offers.includes(to) ? [{ from, to }] : [] })
      if (pairs.length === 0) continue
      const { run } = l.kept
      const cells: Record<number, Record<number, string>> = Object.fromEntries(Object.entries(run.edits.cells).map(([r, c]) => [r, { ...c }]))
      for (const i of open) { const to = pairs.find(p => p.from === rows[i][column])?.to; if (to !== undefined) (cells[i] ??= {})[column] = to }
      // Beside those of before: asked again after the app was opened anew, or for a row of its own.
      const before = l.kept.chosen?.[column] ?? []
      set(l, { ...run, edits: { ...run.edits, cells } }, { chosen: { ...l.kept.chosen, [column]: [...before, ...pairs.filter(p => !before.some(b => b.from === p.from && b.to === p.to))] } })
    }
    return known
  }

  /**
   * A first row's write refused for its values: the edits that write the table the site's way (browser-list-spelling.ts),
   * and what its choices are sent as, when those alone explain every value that differs. Once a column, and once a choice,
   * so that a row is not tried again and again.
   */
  function respell(l: Live, row: number, sent: ListSent, choices: PageChoices | undefined): Pick<KeptList, 'respelled' | 'choices'> & { edits: ListEdits } | null {
    const { run, task, respelled = {} } = l.kept
    const table = listEdited(run.table, run.edits)
    const open = [...table.rows.keys()].filter(r => run.states[r]?.state !== 'done')
    const cells: Record<number, Record<number, string>> = Object.fromEntries(Object.entries(run.edits.cells).map(([r, c]) => [r, { ...c }]))
    const now: Record<number, { from: string; to: string }> = {}
    const known = sentFor(l, rowOf(l, row))
    let learnt = false
    for (const [key, p] of Object.entries(sent)) {
      const column = task.columns.findIndex(c => c.label === p.label)
      const from = table.rows[row][column]
      if (column < 0) continue
      if (typeof p.words === 'string') {
        if (!listHolds(p, from)) return null
        if (listSame(p.values, [known[key.slice('field:'.length)] ?? from])) continue
        // Learnt from this row's page before, and another value again: a page that numbers them anew each time is not followed.
        const once = `${itemOf(run, row)}:${key}`
        if (l.learnt.has(once)) return null
        l.learnt.add(once)
        learnt = true
        continue
      }
      if (listSame(p.values, [from])) continue
      const to = run.phase === 'first' && p.values.length === 1 && !(column in respelled) && !(column in now) ? listRespelled(open.map(r => table.rows[r][column]), from, p.values[0]) : null
      if (!to) return null
      open.forEach((r, i) => { if (to[i] !== table.rows[r][column]) (cells[r] ??= {})[column] = to[i] })
      now[column] = { from, to: p.values[0] }
    }
    if (Object.keys(now).length === 0 && !learnt) return null
    return { edits: { ...run.edits, cells }, ...(Object.keys(now).length > 0 ? { respelled: { ...respelled, ...now } } : {}), ...(learnt ? { choices: choicesOf(l, sent, choices) } : {}) }
  }

  /** One row, as one run of the Skill. */
  async function sendRow(l: Live, row: number): Promise<ReturnType<typeof rowAfter> & { respell?: ReturnType<typeof respell>; skip?: true; aside?: string; recorded?: true; notThere?: NonNullable<KeptList['choices']> }> {
    const { task } = l.kept
    const values = rowOf(l, row)
    if (!rowOk(values)) return { now: { state: 'not-sent', why: W.badValue }, stop: null }
    const going = { row, let: false, cut: new AbortController() }
    l.going = going
    const { phase } = l.kept.run
    const first = phase === 'first' || phase === 'each'
    let skip = false
    if (first) l.key = crypto.randomBytes(32)
    let runId = ''
    const got: Pick<RowRun, 'stop' | 'differs' | 'lacks' | 'ended'> = { stop: null, differs: null, lacks: null, ended: null }
    // Stopped by the member, or signed out.
    const halted = () => l.kept.run.phase === 'stopped' || going.cut.signal.aborted
    let respelling: ReturnType<typeof respell> = null
    let bind: Readonly<Record<string, string>> = {}
    /** What the page offered; `asks`: another word than the row's stood in the write, for one the site does not offer. */
    let offered: PageChoices | undefined
    let asks = false
    const lacksOf = (choices: PageChoices | undefined) => Object.entries(bind).flatMap(([field, label]) => {
      const of = choices?.get(field)
      const lacks = of && values[label] ? listLacks(label, values[label], of) : null
      return lacks && lacks.offers.length > 0 ? [{ ...lacks, column: task.columns.findIndex(c => c.label === label) }] : []
    })
    /** The row reads otherwise now than when this run of it began. */
    const retold = () => JSON.stringify(rowOf(l, row)) !== JSON.stringify(values)
    /** This run of the row is over, nothing of it sent: it begins again with what its words mean here. */
    const askAnew = (choices: PageChoices | undefined): { why: 'outside-promise' } => { offered = choices; asks = true; going.cut.abort(); return { why: 'outside-promise' } }
    /** Which choice it means is asked before the row goes on. */
    const mustAsk = (choices: PageChoices | undefined): boolean => {
      if (!first) return false
      noteVarying(l, bind, choices)
      // What this row was taken to say on another page is taken back too: it starts again as its table has it.
      if (!retold() && !lacksOf(choices).some(x => x.why === 'none' && !l.matched.has(matchKey(l, x.column, row)))) return false
      askAnew(choices)
      return true
    }
    /** The site's account as it was right before the write was let go. */
    let account: string | null = null
    const sameAccount = (mark: string): boolean => {
      account = accountOf(l, mark)
      if (l.kept.account === undefined || l.kept.account === account) return true
      got.stop = { kind: 'could-not', why: T.otherAccount, account: true }
      return false
    }

    /** One of the row's values was in no place of what left: the table would say it went in. */
    let missed = false
    const letGo: WriterApplication['let'] = async ({ frame, shape, headings, choices }) => {
      if (going.let || got.stop || skip || halted()) return { why: 'run-over' }
      const sent = listSent(frame, shape, headings, choices)
      got.stop = unclear(sent, choices)
      if (got.stop) return { why: 'outside-promise' }
      let id: string
      let { seen, choices: offers } = l.kept
      if (first) {
        // What the field is sent for reads as other words than the row's: the operator may put it right.
        got.differs = Object.values(sent).find(p => p.label !== null && typeof p.words === 'string' && !listHolds(p, values[p.label] ?? ''))?.name ?? null
        if (got.differs !== null) { mustAsk(choices); return { why: 'outside-promise' } }
        // The other rows' words too: every one taken for another is on the card of this row.
        if (phase === 'first') { noteVarying(l, bind, choices); await matchWords(l, row, bind, choices, going.cut.signal) }
        if (halted()) return { why: 'run-over' }
        // This row's own words mean another choice on this page: what is held is not of its table any more.
        if (retold()) return askAnew(choices)
        const held = await askFirst(l, row, sent, going.cut.signal)
        if ('skip' in held) { skip = true; going.cut.abort(); return { why: 'not-pressed' } }
        if ('stop' in held) { got.stop = held.stop; return { why: 'not-pressed' } }
        id = held.id
        // A row out of the ordinary says nothing of where the others' values come from.
        if (phase === 'first') { seen = { ...seen, [row]: { sent, row: values } }; offers = choicesOf(l, sent, choices) }
      } else {
        const ours = l.pressed.get(row)
        if (!ours) { got.stop = { kind: 'could-not', why: T.refused }; return { why: 'no-permit' } }
        got.differs = listDiffers(ours.sent, sent)
        // The operator may put it right and try again: nothing left.
        if (got.differs !== null) return { why: 'outside-promise' }
        id = ours.id
      }
      if (halted()) return { why: 'run-over' }
      // On the disk first: a row that leaves is one this PC knows was on its way.
      going.let = true
      missed = listUnplaced([{ sent, row: values }], Object.keys(values).filter(label => values[label] !== '')) !== null
      const chose = Object.fromEntries(Object.values(sent).flatMap(p => (p.label !== null && p.words !== undefined ? [[p.label, p.values[0]] as const] : [])))
      const went = Object.keys(chose).length > 0 ? { went: { ...l.kept.went, [row]: chose } } : {}
      if (!set(l, l.kept.run, { seen, ...went, ...(offers && Object.keys(offers).length > 0 ? { choices: offers } : {}), doubt: { row, runId }, ...(account === null ? {} : { account }) })) {
        going.let = false
        got.stop = { kind: 'could-not', why: T.notKept }
        return { why: 'no-permit' }
      }
      l.went.set(row, sent)
      const a = await deps.api.requestAdmit(l.owner.companyId, runId, id)
      if (a.kind === 'ok') return { id, part: digest(l, sent) }
      // Refused: not let in. No answer: let in perhaps, and nothing leaves without the permit, which is not asked for.
      if (a.kind === 'refused') going.let = false
      got.stop = stopOf(a)
      return { why: 'no-permit' }
    }

    let words = ''
    try {
      words = (await deps.work({
        companyId: l.owner.companyId, conversationId: task.conversationId, companyRoot: task.companyRoot, site: task.site, skill: task.skill, task: task.task, said: task.said,
        values: Object.entries(values).map(([label, value]) => ({ label, value })), items: [], signal: going.cut.signal, onCard: () => {}, forRecord: deps.forRecord?.row(l.owner, task.record, row),
        row: {
          let: letGo,
          sentFor: sentFor(l, values),
          sameAccount,
          broke: ({ frame, shape, choices }) => {
            if (!first || going.let || got.stop || halted()) return
            const sent = listSent(frame, shape, null, choices)
            got.stop = unclear(sent, choices)
            if (got.stop || mustAsk(choices)) return
            respelling = respell(l, row, sent, choices)
            // Nothing left: the row starts again with the values the card will show.
            if (respelling) going.cut.abort()
          },
          // Something the approved Skill does not name: every row would ask for it.
          ask: async () => { got.stop = { kind: 'each', why: T.outside }; return 'denied' },
          unfit: (run) => {
            runId = run.runId
            bind = run.frames[0]?.bind ?? {}
            l.marker = run.accountMarker || null
            const why = unfitOf(task, run)
            if (why !== null) got.stop = { kind: 'each', why }
            else {
              const { person, ...rest } = l.kept.run
              const now = personOf(task, run, person)
              // Marked or unmarked since the press: the rows of the press are looked at again before any goes.
              if (JSON.stringify(now) !== JSON.stringify(person)) {
                if (phase !== 'first') { got.stop = { kind: 'could-not', why: T.skillChanged, firsts: true }; return T.skillChanged }
                set(l, { ...rest, ...(now ? { person: now } : {}) })
              }
            }
            return why
          },
          waits: l.inVain < IN_VAIN_ROWS,
          ended: (e, inVain = false, choices) => {
            got.ended = e
            // Choices read where the run ended are never this row's when its end stops the list.
            if (rowAfter({ row, let: going.let, halted: halted(), ...got, words }).stop === null) offered ??= choices
            if (e.reached) l.inVain = inVain ? l.inVain + 1 : 0
          },
        },
      })).words
    } catch (e) {
      ;(deps.log ?? safeLog).warn('[browser] a row of a list ended without its end', { error: logErrorKind(e) })
    }
    if (skip) return { now: null, stop: null, skip: true }
    if (!first && !going.let && !got.stop && !halted()) {
      const other = Object.entries(bind).find(([field]) => { const [was, is] = [l.kept.choices?.[`field:${field}`]?.of, offered?.get(field)]; return was && is?.some(([, v]) => v !== '') && !sameOffers(was, is) })?.[1]
      // What ended the run for the whole list (a login) ends it here too.
      if (other !== undefined && rowAfter({ row, let: false, halted: false, ...got, words }).stop === null) return { now: null, stop: null, aside: W.ownOffers(other) }
    }
    // Once the row's end stops the whole list, what the ending page offered is used neither for matching nor for what is kept.
    const stopsList = rowAfter({ row, let: going.let, halted: halted(), ...got, words }).stop !== null
    const usable = stopsList ? undefined : offered
    const lacks = going.let ? [] : lacksOf(usable)
    /** The site's choices were seen on the row's own page, and it is known that none is meant. */
    let notThere = false
    if (!stopsList && (lacks.length > 0 || (asks && retold())) && !got.stop && first && l.kept.run.phase === phase && (asks || !halted())) {
      // The member's stop ends this too.
      going.cut = new AbortController()
      noteVarying(l, bind, usable)
      const known = await matchWords(l, row, bind, usable, going.cut.signal)
      // It is known now what the row's word means: the row starts again with it. Not known: the row says what can be chosen.
      if (!halted() && retold()) return { now: null, stop: null, respell: { edits: l.kept.run.edits } }
      notThere = lacks.length > 0 && known && !halted()
    }
    if (lacks.length > 0) got.lacks = W.noChoice(lacks[0])
    // Ended here to ask: how its run ended says nothing.
    const after = lacks.length > 0 && asks && !got.stop && !halted() ? { now: { state: 'not-sent' as const, why: W.noChoice(lacks[0]) }, stop: null } : rowAfter({ row, let: going.let, halted: halted(), ...got, words })
    if (missed && after.now?.state === 'done') after.now = { ...after.now, unseen: true }
    if (notThere && after.now?.state === 'not-sent' && !after.stop) return { ...after, notThere: Object.fromEntries(Object.entries(bind).flatMap(([field, label]) => { const of = usable?.get(field); return of ? [[`field:${field}`, { label, of }]] : [] })) }
    return { ...after, respell: respelling, ...(got.ended?.onRecord ? { recorded: true as const } : {}) }
  }

  /** Why one press cannot stand for the rows left, as the first rows' writes show it, or null. */
  function openPlace(l: Live): string | null {
    const { run } = l.kept
    const seen = Object.values(l.kept.seen)
    const nowhere = listUnplaced(seen, l.kept.task.columns.map(c => c.label))
    if (nowhere !== null) return T.notBound(l.kept.task.columns.find(c => c.label === nowhere)?.column ?? nowhere)
    const alone = run.person ? listAlone(listEdited(run.table, run.edits), run.person) : null
    const own = unseen(l)
    for (const row of run.table.rows.keys()) {
      if (run.states[row] !== undefined || alone?.has(row) || own[row]?.own) continue
      const e = expected(l, row)
      if ('lacks' in e) continue
      if ('open' in e) return W.openPlace(e.open)
    }
    return null
  }

  /** What of a row is no choice of what the pages so far offered under the Skill's headings, or null. */
  function lacksIn(l: Live, row: number): ListLacks | null {
    const cells = rowOf(l, row)
    for (const { label, of } of Object.values(l.kept.choices ?? {})) {
      const lacks = label === null || cells[label] === undefined || varies(l, label) ? null : listLacks(label, cells[label], of)
      if (lacks) return lacks
    }
    return null
  }

  /** The rows still to go that the pages seen so far say too little of: each goes on its own card, by its own page; a cell that means two choices goes on none. */
  function unseen(l: Live): Record<number, { why: string; own?: true }> {
    const { run } = l.kept
    if (run.phase === 'first' || run.phase === 'each' || !l.kept.choices) return {}
    const [vary] = l.kept.varies ?? []
    return Object.fromEntries([...run.table.rows.keys()].flatMap((row) => {
      if ((run.states[row]?.state ?? 'todo') !== 'todo') return []
      if (vary !== undefined) return [[row, { why: W.ownOffers(vary), own: true as const }] as const]
      const e = expected(l, row)
      const lacks = 'lacks' in e ? e.lacks : Object.keys(l.kept.seen).length === 0 ? lacksIn(l, row) : null
      if (!lacks) return []
      return [[row, lacks.why === 'twice' ? { why: W.noChoice(lacks) } : { why: run.edits.go[row] === false ? W.noChoice(lacks) : W.ownPage(lacks), own: true as const }] as const]
    }))
  }
  /** Each row's state with what `unseen` says of it: for the card and for its press alike. */
  const statesOf = (l: Live): ListRun['states'] => ({ ...l.kept.run.states, ...Object.fromEntries(Object.entries(unseen(l)).map(([r, u]) => [r, { ...l.kept.run.states[Number(r)], state: 'todo' as const, ...u }])) })
  /** In front of the table a cell that means two choices is left out; put right, the member may choose it. */
  function leaveUnclear(l: Live): ListRun {
    const { run } = l.kept
    const rows = Object.entries(unseen(l)).filter(([, u]) => !u.own).map(([row]) => row)
    if (rows.length > 0) set(l, { ...run, edits: { ...run.edits, go: { ...run.edits.go, ...Object.fromEntries(rows.map(row => [row, false])) } } })
    return l.kept.run
  }

  /** What the one press sends beside the table's own cells, for the card. */
  function besideOf(l: Live): NonNullable<BrowserListView['beside']> {
    const { run, task } = l.kept
    const alone = run.person ? listAlone(listEdited(run.table, run.edits), run.person) : null
    const seen = Object.values(l.kept.seen)
    if (run.phase === 'first' || seen.length === 0) return []
    const own = unseen(l)
    // Of the first row that says it: one the site has no choice for does not go.
    let sent: ListSent | null = null
    for (const [row] of run.table.rows.entries()) {
      if (run.states[row]?.state === 'done' || run.states[row]?.there || alone?.has(row) || own[row]?.own) continue
      const e = expected(l, row)
      if ('lacks' in e) continue
      if ('sent' in e) sent = e.sent
      break
    }
    return sent === null ? [] : listBeside(seen, sent).map(({ name, from }) => ('label' in from ? { name, column: task.columns.find(c => c.label === from.label)?.column ?? from.label } : { name, value: from.value }))
  }

  /** What was seen on another day says nothing of today. */
  const stale = (l: Live) => l.kept.look?.state === 'seen' && l.kept.run.phase !== 'finished' && new Date(l.kept.look.at).toDateString() !== new Date(now()).toDateString()

  /** Before a row goes: what is at the site already stays out. Seen or not, the list goes on; stopped meanwhile, it is looked at anew. */
  async function lookFirst(l: Live): Promise<void> {
    const { task, run } = l.kept
    const table = listEdited(run.table, run.edits)
    const cut = new AbortController()
    l.looking = cut
    tell(l)
    const got = await deps.look({ companyId: l.owner.companyId, conversationId: task.conversationId, site: task.site, task: task.task, table, signal: cut.signal }).catch(() => null)
    l.looking = null
    const after = l.kept.run
    if (cut.signal.aborted || after.phase === 'stopped' || lists.get(l.owner.cardId) !== l) return
    // What was seen on an earlier day is not what was there before today's rows.
    if (!got) { l.before = null; set(l, after, { look: { state: 'not-seen' } }); return }
    const { there, pages, all, upTo } = got.seen
    l.before = got
    l.went.clear()
    // Seen another day and not now: what was put right of it stays so.
    const past = l.kept.look?.state === 'seen' ? Object.entries(l.kept.look.changed).filter(([row]) => after.states[Number(row)]?.there && !(row in there)) : []
    const changed = putRight({}, table, listEdited(after.table, after.edits))
    set(l, markThere(after, there, row => row in changed), { look: { state: 'seen', at: new Date(now()).toISOString(), pages, all, upTo, changed: { ...Object.fromEntries(past), ...changed } } })
  }

  /** A row's values as they left, by column; not sent in this app run, as the table has them. A choice's is the words the person read, and its column is told to `chosen`. */
  function sentCells(l: Live, row: number, cells: readonly string[], chosen: Set<number>): (string | null)[] {
    const places = Object.values(l.went.get(row) ?? {})
    if (places.length === 0) return [...cells]
    const said = (p: (typeof places)[number]): string => (typeof p.words === 'string' ? p.words : p.values[0])
    return l.kept.task.columns.map((c, i) => {
      const named = places.filter(p => p.label === c.label)
      const own = named.length > 0 ? named : places.filter(p => listHolds(p, cells[i]))
      if (own.some(p => typeof p.words === 'string')) chosen.add(i)
      return own.length > 0 && own.every(p => p.values.length === 1 && listSame([said(p)], [said(own[0])])) && (said(own[0]).trim() !== '' || cells[i].trim() === '') ? said(own[0]) : null
    })
  }

  /**
   * Through, or standing still: rows the site took and nobody saw in are looked for on its own list, all at once. Never after
   * the member's own stop or at a login. What it does not find stays as it was said.
   */
  async function lookAfter(l: Live): Promise<void> {
    const { run, task, account } = l.kept
    const { before } = l
    if (!before?.seen.all || run.ended || (run.phase !== 'finished' && (run.phase !== 'stopped' || run.stop?.kind === 'person' || run.stop?.kind === 'login'))) return
    const targets = Object.keys(run.states).map(Number).filter(row => toSee(run.states[row]) && l.went.has(row))
    if (targets.length === 0) return
    const table = listEdited(run.table, run.edits)
    const { marker } = l
    const cut = new AbortController()
    l.checking = cut
    tell(l)
    const after = await deps.look({
      companyId: l.owner.companyId, conversationId: task.conversationId, site: task.site, task: task.task, table, signal: cut.signal, after: true,
      ...(marker === null ? {} : { account: { marker, same: mark => account !== undefined && accountOf(l, mark) === account } }),
    }).catch(() => null)
    l.checking = null
    if (cut.signal.aborted || lists.get(l.owner.cardId) !== l) return
    if (!after) return
    const chosen = new Set<number>()
    const rows = table.rows.map((cells, row) => sentCells(l, row, cells, chosen))
    const asked = { columns: table.columns, labels: task.columns.map(c => c.label), rows, chosen, targets, before, after }
    set(l, seenIn(l.kept.run, rowsSeenAfter(asked), rowsAlikeBefore(asked)))
  }

  /** Row after row until it is through, stands still, or waits for the member. */
  function drive(l: Live): void {
    if (l.driving) return
    l.driving = (async () => {
      if (l.kept.look?.state === 'looking' || stale(l)) await lookFirst(l)
      await sendRows(l)
      await lookAfter(l)
    })().finally(() => { l.driving = null; tell(l); void deps.forRecord?.listEnded(l.owner, l.kept) })
  }

  async function sendRows(l: Live): Promise<void> {
    for (let row = nextRow(l.kept.run); row !== null && lists.get(l.owner.cardId) === l; row = nextRow(l.kept.run)) {
      l.kept = { ...l.kept, run: sending(l.kept.run, row) }
      tell(l)
      const { account } = l.kept
      const got = await sendRow(l, row)
      l.going = null
      l.ask = null
      // The first row of a table may be one the site offers nothing for: left out, and the rows it does offer go first.
      const leaves = got.notThere && l.kept.run.phase === 'first'
      if (got.notThere) l.kept = { ...l.kept, choices: { ...l.kept.choices, ...got.notThere } }
      let run = got.skip || leaves ? { ...skipped(l.kept.run, row), ...(leaves ? { later: [...l.kept.run.table.rows.keys()].filter(r => lacksIn(l, r) !== null) } : {}) } : got.aside !== undefined ? aside(l.kept.run, row, got.aside) : got.now === null ? putBack(l.kept.run, row) : rowEnded(l.kept.run, row, got.now as Parameters<typeof rowEnded>[2], !got.notThere)
      // A row in doubt is asked about first, whatever else stopped it; the member's own stop stays theirs.
      if (got.stop && got.now?.state !== 'unknown' && run.phase !== 'finished' && run.phase !== 'stopped') run = stopped(run, got.stop)
      // Written another way only before anything of this row left.
      const site = got.now === null ? got.respell : null
      if (site) run = { ...run, edits: site.edits }
      // Surely nothing of this row left: the account it brought is not the list's, and the member may still change it.
      const none = got.now === null || got.now.state === 'not-sent'
      set(l, run, { ...(none ? { account } : {}), ...(got.now?.state !== 'unknown' ? { doubt: null } : got.recorded && l.kept.doubt ? { doubt: { ...l.kept.doubt, recorded: true as const } } : {}), ...(site?.respelled ? { respelled: site.respelled } : {}), ...(site?.choices ? { choices: site.choices } : {}) })
      if (run.phase === 'rest') run = leaveUnclear(l)
      const open = run.phase === 'rest' ? openPlace(l) : null
      if (open !== null) set(l, stopped(run, { kind: 'each', why: open }))
    }
  }

  /** The one press for the rest. */
  async function pressAll(l: Live): Promise<string | null> {
    if (stale(l)) {
      const { run } = l.kept
      const out = () => l.kept.run.table.rows.filter((_, row) => !waits(l.kept.run, row)).length
      const were = out()
      await lookFirst(l)
      if (l.kept.run.phase === 'stopped' || lists.get(l.owner.cardId) !== l) return null
      // The press stands for what was in front of the member: sent on only when that is still so.
      if (l.kept.look?.state !== 'seen' || out() !== were || l.kept.run.phase !== 'rest' || l.kept.run.edits !== run.edits) return ALREADY_THERE_WORDS.lookedAnew
    }
    const before = l.kept.run
    const next = pressRest({ ...before, states: statesOf(l) })
    if (next.phase === before.phase || next.pressed.length > BROWSER_REQUEST_PRESSES.list.max) return T.notNow
    if (!next.pressed.every(row => rowOk(rowOf(l, row)))) return `${W.badValue}。`
    for (const row of next.pressed) { const e = expected(l, row); if ('lacks' in e) return `${W.rowName(row)}：${W.noChoice(e.lacks)}` }
    if (next.phase === 'each') { set(l, next); drive(l); return null }
    // A PC that cannot keep the list now would send none of it: said before the server hears of the press.
    if (!save(l)) { set(l, stopped(before, { kind: 'could-not', why: T.notKept })); return null }
    const told = async (): Promise<ListStop | null> => {
      l.key = crypto.randomBytes(32)
      l.pressed = new Map()
      const refs: Ref[] = []
      for (const row of next.pressed) {
        const e = expected(l, row)
        if ('lacks' in e) return { kind: 'could-not', why: fact(W.noChoice(e.lacks)) }
        if ('open' in e) return { kind: 'each', why: W.openPlace(e.open) }
        const d = await draft(l, row, e.sent)
        if ('stop' in d) return d.stop
        refs.push(d.ref)
        l.pressed.set(row, { id: d.ref.id, sent: e.sent })
      }
      const card = await register(l, refs, true)
      return 'stop' in card ? card.stop : press(l, card.token, refs)
    }
    const stop = await told()
    set(l, stop ? stopped(before, stop) : next)
    if (!stop) drive(l)
    return null
  }

  /** The member looked at the site. The server is told about the very write, so nothing else of theirs stays held back. */
  async function answer(l: Live, row: number, was: boolean): Promise<string | null> {
    const { run, doubt } = l.kept
    if (run.stop?.kind !== 'unknown' || run.stop.row !== row) return T.notNow
    let is: boolean | 'taken' = was
    // Their own earlier answer, kept though its reply was lost, when this one is another.
    let saidBefore = false
    if (doubt && doubt.row === row) {
      const got = await deps.api.frameGet(l.owner.companyId, doubt.runId).catch((): BrowserLinesAnswer => ({ kind: 'no-answer' }))
      const writes = got.kind === 'ok' ? (got.value as { writes?: unknown } | null)?.writes : null
      if (!Array.isArray(writes)) return T.offline
      // None: the app closed before the site could have got anything of this run.
      const w = (writes as BrowserFrameWriteView[])[0]
      const now = w ? doubtNow({ ...w }) : null
      saidBefore = (now?.is === 'done' || now?.is === 'not_done') && now.by === 'person' && (now.is === 'done') !== was
      // The site took it, and neither the app nor the member saw it there: in, and said so.
      if (now?.is === 'done') is = was || now.by !== 'site' || 'taken'
      // This write is not there; one nobody recorded may be, and then what the member saw stands. So does what they see now
      // against their own earlier 「入っていなかった」: a row seen in is never one to send again.
      else if (now?.is === 'not_done') is = was && (now.by === 'person' || doubt.recorded !== true)
      else if (w) {
        const a = await deps.api.frameConfirm(l.owner.companyId, doubt.runId, { write: w.write, answer: was ? 'done' : 'not_done' }).catch((): BrowserLinesAnswer => ({ kind: 'no-answer' }))
        if (a.kind !== 'ok') return a.kind === 'refused' && a.code === 'BROWSER_TOO_EARLY' ? T.tooEarly : T.offline
      }
    }
    set(l, answered(l.kept.run, row, is), { doubt: null })
    drive(l)
    // What is on the record goes before what was seen by eye: said, never quietly put otherwise.
    if (saidBefore) return (was ? W.saidNotIn : W.saidIn)(W.rowName(row))
    return is === was ? null : (is === 'taken' ? W.wasTaken : is ? W.wasIn : W.wasNotIn)(W.rowName(row))
  }

  /** Cells and choices put right on the card, before a press. */
  function edit(l: Live, edits: ListEdits): string | null {
    const { run } = l.kept
    // While the site is looked at nothing is sent yet: values may be put right, and no row is chosen before what is seen is said.
    const looking = l.looking !== null
    if (run.ended || (run.phase !== 'rest' && run.phase !== 'finished' && !(looking && run.phase === 'first')) || (looking && Object.entries(edits.go).some(([row, go]) => go && run.edits.go[Number(row)] !== true))) return T.notNow
    for (const [r, cells] of Object.entries(edits.cells)) {
      const at = Number(r)
      for (const [c, v] of Object.entries(cells)) {
        // A row that is in keeps the values it went with.
        if (run.table.rows[at]?.[Number(c)] === undefined || (run.states[at]?.state === 'done' && v !== run.edits.cells[at]?.[Number(c)])) return T.notNow
        if (!valueOk(v)) return `${W.badValue}。`
      }
    }
    // …also one left out here: what was sent must stay known (`sharedWith`).
    for (const [r, cells] of Object.entries(run.edits.cells)) if (run.states[Number(r)]?.state === 'done' && Object.entries(cells).some(([c, v]) => edits.cells[Number(r)]?.[Number(c)] !== v)) return T.notNow
    if (Object.keys(edits.go).some(r => run.table.rows[Number(r)] === undefined)) return T.notNow
    const { look } = l.kept
    const [was, is] = [listEdited(run.table, run.edits), listEdited(run.table, edits)]
    // Seen before and not when looked at anew: what is put right stays so.
    const changed = look?.state === 'seen' ? putRight(look.changed, was, is) : { ...Object.fromEntries(Object.entries(run.states).filter(([, s]) => s.there?.fixed).map(([row]) => [row, []])), ...putRight({}, was, is) }
    set(l, editedBy(run, edits, changed), look?.state === 'seen' ? { look: { ...look, changed } } : {})
    return null
  }

  function viewOf(l: Live): BrowserListView {
    const { task, run } = l.kept
    const row = run.phase === 'first' || run.phase === 'each' ? Object.keys(run.states).map(Number).find(r => run.states[r].state === 'sending') : undefined
    const places = l.ask && l.ask.row === row
      ? Object.entries(l.ask.sent).map(([key, p]) => ({ column: task.columns.find(c => c.label === p.label)?.column ?? null, name: p.name, value: listShown(key, p) })) : null
    const beside = besideOf(l)
    const states = statesOf(l)
    const about = deps.forRecord?.lineOfList(l.owner.cardId, task.record, run)
    return {
      ...(about ? { about } : {}),
      ...(accountUnchecked(run, l.kept.account) ? { accountUnchecked: true as const } : {}),
      ...(beside.length > 0 ? { beside } : {}), ...(task.file ? { file: task.file } : {}),
      title: task.task, siteLabel: task.site, verb: run.person?.verb ?? LIST_VERB, table: run.table, edits: run.edits, states, phase: run.phase, ...(l.looking ? { look: { state: 'looking' as const } } : l.kept.look ? { look: l.kept.look } : {}), ...(run.person ? { person: run.person } : {}), ...(run.ended ? { ended: true as const } : {}), busy: l.acting, ...(l.checking ? { checking: true as const } : {}), leftOut: [...task.leftOut],
      ...(run.stop ? { stop: run.stop } : {}), ...(l.message ? { message: l.message } : {}), ...(l.leaving ? { leaving: true as const } : {}),
      ...(l.kept.respelled ? { respelled: Object.entries(l.kept.respelled).map(([c, r]) => ({ column: run.table.columns[Number(c)], ...r })) } : {}),
      ...(l.kept.chosen ? { chosen: Object.entries(l.kept.chosen).flatMap(([c, pairs]) => pairs.map(p => ({ column: run.table.columns[Number(c)], ...p }))) } : {}),
      ...(row === undefined ? {} : { first: { row, ...(run.phase === 'each' ? { nth: (run.each ?? []).filter(r => !waits(run, r)).length, of: run.each?.length ?? 0 } : { nth: run.firstDone + 1 }), places, ...(run.states[row].why ? { why: run.states[row].why } : {}) } }),
    }
  }

  return {
    /** Who asks, taken now: whether that member is still signed in here, without a sign-out between, and still wants it. */
    asker(signal: AbortSignal): () => boolean {
      const [user, server, at] = [deps.userId(), deps.server(), generation]
      return () => user !== null && deps.userId() === user && deps.server() === server && generation === at && !signal.aborted
    },

    /** The AI's request: the card goes up and the first row starts. Its words never hold a value. */
    start(input: BrowserListStart): WorkAnswered {
      const no = (words: string) => ({ words, notStarted: true as const })
      const userId = deps.userId()
      if (!userId || !input.still()) return no(BROWSER_WORK_WORDS.failed)
      const problem = listTableProblem(input.table)
      if (problem) return no(T.badTable(problem))
      if (input.table.rows.length > LIST_ROWS_MAX) return no(T.tooManyRows(input.table.rows.length, LIST_ROWS_MAX))
      const headings = input.table.columns.map(flat)
      const lost = input.columns.find(c => !headings.includes(flat(c.column)))
      if (lost) return no(T.noColumn(lost.column))
      // In the file's order; only the columns that go somewhere, so that the table shows what is entered.
      const columns = input.columns.map(c => ({ at: headings.indexOf(flat(c.column)), label: c.label.trim() })).sort((a, b) => a.at - b.at)
      if (columns.length === 0 || columns.length > L.listColumns || new Set(columns.map(c => c.label)).size !== columns.length || new Set(columns.map(c => c.at)).size !== columns.length
        || columns.some(c => c.label === '' || c.label.length > L.personLabel || !valueOk(c.label))) return no(T.badColumns)
      const table: ListTable = { columns: columns.map(c => input.table.columns[c.at]), rows: input.table.rows.map(r => columns.map(c => r[c.at])) }
      const placed = columns.map(c => ({ column: input.table.columns[c.at], label: c.label }))
      // Asked again with the table put in, as the waiting card said: that card, not pressed, stops as by the member's own stop.
      const giveWay = mine(input.companyId).filter(l => input.given?.own && !l.kept.task.copied && l.kept.task.conversationId === input.conversationId && l.kept.task.site === input.site
        && l.ask !== null && l.going !== null && !l.going.let && !l.acting && sharedWith(l, table, placed).all.length > 0)
      if (mine(input.companyId).some(l => (l.driving || l.acting) && !l.checking && l.kept.task.site === input.site && !giveWay.includes(l))) return no(T.otherList)
      const checks = mine(input.companyId).filter(l => l.checking && l.kept.task.site === input.site)
      for (const l of checks) l.checking!.abort()
      for (const l of giveWay) {
        set(l, stopped(putBack(l.kept.run, l.going!.row), { kind: 'person' }))
        l.going!.cut.abort()
      }
      // The same rows asked for again. A list that goes on by itself goes on from its own card, never as a second one; one that
      // does not (through, stopped by the member) ends here, and the rows it sent stay out until the member chooses them.
      const name = (skill: string) => skill.split('/').at(-1)
      const earlier = mine(input.companyId).filter(l => l.kept.task.site === input.site && name(l.kept.task.skill) === name(input.skill))
        .map(l => ({ l, ...sharedWith(l, table, placed) })).filter(e => e.all.length > 0)
      if (earlier.some(e => e.sent.length > 0 && goesOn(e.l))) return no(T.unfinished)
      const before = [...new Set(earlier.flatMap(e => e.sent))]
      const written = rowsWrittenBy(table.rows, input.given?.texts ?? [])
      const foreign = [...table.rows.keys()].filter(i => !input.given?.own?.has(i) && !written.has(i))
      const changed = Object.fromEntries([...(input.given?.changed ?? [])].filter(([row]) => foreign.includes(row)))
      const owner = { server: deps.server(), userId, companyId: input.companyId, cardId: `bq_${crypto.randomBytes(16).toString('hex')}` }
      const kept: KeptList = {
        task: {
          conversationId: input.conversationId, companyRoot: input.companyRoot, site: input.site, skill: input.skill, task: input.task, said: [...input.said],
          columns: placed, foreign, changed, ...(input.given?.own ? { copied: true as const } : {}), ...(input.given?.byAi ? { byAi: true as const } : {}), ...(input.given?.why ? { noCopy: input.given.why } : {}), ...(input.file ? { file: input.file } : {}), ...(input.record ? { record: input.record } : {}), leftOut: input.table.columns.filter((_, i) => !columns.some(c => c.at === i)),
        },
        run: leftOutBefore(startList(table, () => crypto.randomUUID()), before, earlier.flatMap(e => e.known)), seen: {}, doubt: null, since: new Date(now()).toISOString(), look: { state: 'looking' },
      }
      // What cannot be kept (no OS keychain) is not begun: one by one, the member presses for each and nothing is to be remembered.
      if (!deps.store.save(owner, kept)) return no(T.oneByOne)
      // Only one of them may send a row; not kept so on this PC, the new one is not begun.
      const olds = earlier.filter(e => !e.l.kept.run.ended).map(e => set(e.l, moved(e.l.kept.run)))
      if (olds.includes(false)) { deps.store.save(owner, { ...kept, run: moved(kept.run) }); return no(T.oneByOne) }
      const l = live(owner, kept, false)
      input.onCard(owner.cardId)
      // The window of the one that gave way closes first.
      const ending = [...giveWay, ...checks]
      if (ending.length > 0) void Promise.all(ending.map(g => g.driving)).then(() => drive(l))
      else drive(l)
      return { words: T.started(table.rows.length) }
    },

    view(companyId: string, cardId: string): BrowserListResult {
      const l = find(companyId, cardId)
      if (!l) return { ok: false, message: T.gone }
      if (l.leaving) deps.store.shown(l.owner)
      return { ok: true, view: viewOf(l) }
    },

    placeOf(companyId: string, cardId: string): { conversationId: string | null } | null {
      const l = find(companyId, cardId)
      return l ? { conversationId: l.kept.task.conversationId } : null
    },

    /** The member's own act on the card, one at a time (a stop always goes through). */
    async act(companyId: string, cardId: string, action: Exclude<BrowserListAction, { do: 'open-site' }>): Promise<BrowserListResult> {
      const l = find(companyId, cardId)
      if (!l) return { ok: false, message: T.gone }
      if (action.do === 'pause') {
        if (l.looking || ['running', 'first', 'each'].includes(l.kept.run.phase)) {
          set(l, stopped(l.kept.run, { kind: 'person' }))
          // What was let go is waited for; a row still being entered is put back.
          if (l.going && !l.going.let) l.going.cut.abort()
          l.looking?.abort()
        }
        l.checking?.abort()
        return { ok: true, view: viewOf(l) }
      }
      if (l.acting) return { ok: true, view: viewOf(l) }
      l.acting = true
      l.message = null
      try {
        if (l.checking && action.do !== 'edit') {
          l.checking.abort()
          await l.driving
        }
        const { run } = l.kept
        switch (action.do) {
          case 'first':
            // The write the card showed, never another one that took its place.
            if (l.ask?.row === action.row) l.ask.answer(action.pressed)
            else l.message = T.notNow
            break
          case 'skip':
            if (l.ask?.row === action.row) l.ask.answer('skip')
            else l.message = T.notNow
            break
          case 'take-before':
            set(l, takeBefore(run))
            drive(l)
            break
          case 'edit': l.message = edit(l, action.edits); break
          case 'press': l.message = JSON.stringify(run.edits) === JSON.stringify(action.edits) ? await pressAll(l) : T.changed; break
          case 'cancel': if (run.phase === 'rest') set(l, stopped(run, { kind: 'person' })); break
          case 'answer': l.message = await answer(l, action.row, action.was); break
          case 'go-on': {
            // Pressed again, or by a window that had not heard: the list goes on already, and nothing waits here for it.
            if (l.kept.run.phase !== 'stopped' && l.kept.run.phase !== 'finished') break
            // A row still ending has its end first.
            await l.driving
            const { stop } = l.kept.run
            if (stop?.kind === 'each') break
            // Coming back from the site alone says nothing of the account: a row under another one cannot be taken back.
            if (accountUnchecked(l.kept.run, l.kept.account) && !action.sameAccount) break
            if (stop?.kind === 'person' || stop?.kind === 'login') set(l, goOn(l.kept.run))
            else set(l, again(l.kept.run), stop?.kind === 'could-not' && stop.firsts ? { seen: {} } : {})
            // Not seen, and nothing has gone in: looked at again.
            if (l.kept.look?.state === 'not-seen' && !Object.values(l.kept.run.states).some(s => s.state !== 'todo')) set(l, l.kept.run, { look: { state: 'looking' } })
            drive(l)
          }
        }
      } finally {
        l.acting = false
        tell(l)
      }
      return { ok: true, view: viewOf(l) }
    },

    /** The lists that wait for the member: a press, or a stop they can do something about. */
    waiting(companyId: string): BrowserWaitingCard[] {
      return mine(companyId).flatMap((l) => {
        const { run, task, since } = l.kept
        const waits = l.ask !== null || run.phase === 'rest' || (run.phase === 'stopped' && run.stop !== null && run.stop.kind !== 'person' && run.stop.kind !== 'each')
        return waits ? [{ cardId: l.owner.cardId, kind: 'list' as const, host: task.site, verb: null, until: null, since }] : []
      })
    },

    /** Sign-out: nothing of the previous account goes on or stays in memory (the disk keeps it, for them alone). */
    clear(): void {
      generation++
      for (const l of lists.values()) { if (l.going && !l.going.let) l.going.cut.abort(); l.looking?.abort(); l.checking?.abort() }
      lists.clear()
      read.clear()
    },
  }
}
export type BrowserLists = ReturnType<typeof wireBrowserLists>
