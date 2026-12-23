// What a meeting's or a 来た連絡's own screen shows beyond the common card (新しい画面のデモ F, J):
// built by main from the record's fields, which hold pointers only — never the minutes or the
// message body. Links out go to Google / Slack, where the member's own permission decides. Pure.
import type { RecordSummary } from '../../shared/types/records'
import type { AiRunView } from '../../shared/types/ai-runs'
import { actionWho, mayLeaveOut, reaches, type FieldKind, type TypeDefinition } from '../../shared/core/record-types'
import { connectorAppLinkFor } from '../../shared/core/builtin-connectors'
import type { ViewersLabel } from '../../shared/types/viewers'
import { personInWhoOrFallback, recordActionChoices } from './record-actions'

export interface OpenLink {
  label: string
  /** The web page: always there, and what opens when the app link cannot. */
  url: string
  /**
   * The service's own desktop app for the same thing (`BuiltinConnector.appLink`, owner FB 2026-12-02): tried first;
   * when no app takes it, `url` opens instead. Absent when the connector has no app link or the workspace is unknown.
   */
  appUrl?: string
  kind: 'transcript' | 'notes' | 'calendar' | 'gmail' | 'slack'
}

/** 会議の記録: the summary as the body, the people on one thin line, the documents to open. */
export interface MeetingDetailView {
  kind: 'meeting'
  /** `YYYY-MM-DDTHH:MM…` */
  at: string | null
  assignee: string | null
  /** Members who attended, by name. */
  attendees: string[]
  externalCount: number
  summary: string | null
  opens: OpenLink[]
}

/** 来た連絡: ACB keeps no body — the summary, where it came from, and a way to open the original. */
export interface IncomingDetailView {
  kind: 'incoming'
  channel: 'email' | 'slack' | 'other'
  at: string | null
  /** The sender as written (「鈴木様（A社）」), when known. */
  from: string | null
  summary: string
  needsReply: boolean
  open: OpenLink | null
  /**
   * What the member does with it here (owner FB #20, interaction version 6): `settle` — a 確認待ち
   * message that is theirs (assignee): ［済んだ］ (`settle`) as the main button, ［取り込まない］
   * (`drop`) in 「…」; `settled` — one they closed with ［済んだ］ (`settled_by`): 「済んだ」 and
   * ［元に戻す］ (the generic undo). null: nothing (the AI's turn, the department's, judged, someone
   * else's). The server still decides each press.
   */
  close: 'settle' | 'settled' | null
  /**
   * A 届いた message (the AI's turn) that is the member's own — owner-only, theirs as assignee: ［対応済みにする］
   * (`handle`) may end it unless the AI works on it now (`incomingHandle`; owner reports 2026-12-04 and 12-10, messages
   * that sat in 「AI の番」 with nothing to press). Absent otherwise.
   */
  handle?: true
}

/** One of a bundle's やること, by whose turn it is (「みんなのやること」). */
export interface BundleTaskRow {
  id: string
  title: string
  /** 「あなたの番」「田中さんの番」「AI の番」「田中さんが返事待ち」…; null when finished. */
  turn: string | null
  due: string | null
}

/** A 案件・プロジェクト: what for, who is responsible, how far, everyone's やること by turn. */
export interface BundleDetailView {
  kind: 'bundle'
  purpose: string | null
  owner: string | null
  /** Its `due` field (`YYYY-MM-DD` or with a time); null when none. */
  due?: string | null
  groups: Array<{ title: string; tasks: BundleTaskRow[] }>
  done: number
  total: number
  /** Approval requests of it still waiting (drawn by the screen with the approval card). */
  pendingApprovals: string[]
  /**
   * What the member may press on it (owner FB #30, `bundleActionsOf`): the main button beside the
   * title (［終える］, or ［もう一度始める］ once it is finished) and the rest in 「…」. Absent = nothing.
   */
  actions?: BundleActions
}

/** One argument a bundle action asks for, with the record's value now (prefilled). */
export interface BundleActionArg {
  name: string
  label: string
  kind: 'person' | 'date' | 'datetime' | 'text' | 'number' | 'choice' | 'boolean'
  /** The record's value now, as its stored text (a number or yes / no too). */
  value: string | null
  /** A choice's options, by the type's own labels. */
  options?: Array<{ value: string; label: string }>
  /** The type lets it be left out: empty or as it was, it is not sent and the field stays. */
  optional?: true
}

/** One action of a 案件・プロジェクト's type the member may run from its state now. */
export interface BundleAction {
  action: string
  /** The type's own label (「終える」「やめる」「責任者を替える」…). */
  title: string
  /** Moves it into a final state of its type (終える, やめる): it leaves the lists, its tab closes. */
  ends: boolean
  noteRequired: boolean
  /** `note: optional` on an action that ends it: a reason may be given (「やめる理由（なくてもかまいません）」). */
  noteOffered: boolean
  args: BundleActionArg[]
  /** It only sets fields (no state change): with every argument left out there is nothing to press for. */
  onlySets: boolean
  /** What it asks for that this card has no input for (by label): shown, not pressable, with the reason — never dropped silently. */
  cannotAsk?: string[]
}

/** An argument's value now as its input shows it: a day, a local time, else the text. */
export function bundleArgShown(arg: BundleActionArg): string {
  const v = arg.value ?? ''
  if (arg.kind === 'date') return v.slice(0, 10)
  if (arg.kind !== 'datetime' || Number.isNaN(Date.parse(v))) return v
  const at = new Date(v)
  return new Date(at.getTime() - at.getTimezoneOffset() * 60_000).toISOString().slice(0, 16)
}

/**
 * What a press sends from the inputs: every required argument, and of the ones that may be left out only those filled
 * with something else than what they hold now. Null: not to be pressed yet (a required one is empty, or nothing would change).
 */
export function bundleArgsToSend(action: Pick<BundleAction, 'args' | 'onlySets'>, values: Readonly<Record<string, string>>): Record<string, string | number | boolean> | null {
  const args: Record<string, string | number | boolean> = {}
  for (const x of action.args) {
    const v = (values[x.name] ?? '').trim()
    if (v === '') {
      if (!x.optional) return null
      continue
    }
    if (x.kind === 'number' && !Number.isFinite(Number(v))) return null
    // Untouched: what is stored goes, not the shorter form the input shows (a time's seconds, a day's time).
    const untouched = x.value !== null && (v === bundleArgShown(x).trim() || (x.kind === 'number' && Number(v) === Number(x.value)))
    if (untouched && x.optional) continue
    if (untouched && (x.kind === 'date' || x.kind === 'datetime')) { args[x.name] = x.value as string; continue }
    args[x.name] = x.kind === 'number' ? Number(v) : x.kind === 'boolean' ? v === 'true' : x.kind === 'datetime' ? new Date(v).toISOString() : v
  }
  return action.onlySets && action.args.length > 0 && Object.keys(args).length === 0 ? null : args
}

/** Why an action of the card is shown but not pressable (`cannotAsk`). */
export const bundleCannotAskHint = (labels: readonly string[]): string => `「${labels.join('」「')}」は、この画面では入れられません`

export interface BundleActions {
  main: BundleAction | null
  more: BundleAction[]
  /** The company's members (for a person argument: 責任者を替える), the member first as 「自分」. */
  people: Array<{ id: string; name: string }>
}

/** What ending it does, said in 「…」 and in its window (records are never deleted). */
export const BUNDLE_ENDS_HINT = '一覧から外れ、このタブは閉じます。消しません（経緯は残ります）'

const BUNDLE_DONE: Record<string, string> = {
  finish: '終えました', cancel: 'やめました', reopen: 'もう一度始めました',
  set_owner: '責任者を替えました', set_purpose: 'なんのためを書きました', set_due: '期限を変えました',
}

/** The fields a 案件・プロジェクト's card shows in tiles and corrects where they are shown (owner 2026-11-27: 「その場で直す」). */
export const BUNDLE_TILE_FIELDS = ['purpose', 'owner', 'due'] as const
export type BundleTileField = typeof BUNDLE_TILE_FIELDS[number]
const TILE_KIND: Record<BundleTileField, BundleActionArg['kind']> = { purpose: 'text', owner: 'person', due: 'date' }

/**
 * The action that sets exactly one tile's field, when the member may run it and it asks nothing else (no reason
 * required, ends nothing): pressed, the tile turns into its editor in place. Anything else stays in 「…」.
 */
export function bundleTileAction(actions: BundleActions | undefined, field: BundleTileField): BundleAction | null {
  return actions?.more.find(a => !a.ends && !a.noteRequired && !a.cannotAsk && a.args.length === 1 && a.args[0].name === field && a.args[0].kind === TILE_KIND[field]) ?? null
}

/** 「…」's actions: those not corrected in a tile. */
export function bundleMenuActions(actions: BundleActions): BundleAction[] {
  const inTiles = new Set(BUNDLE_TILE_FIELDS.map(f => bundleTileAction(actions, f)).filter(Boolean))
  return actions.more.filter(a => !inTiles.has(a))
}

/** The card's line after a press (with ［取り消す］): the core プロジェクト's own words, else the type's label. */
export function bundleDoneWords(a: Pick<BundleAction, 'action' | 'title'>, type: string): string {
  return (type === 'project' ? BUNDLE_DONE[a.action] : undefined) ?? `「${a.title}」にしました`
}

/** The kinds the card has an input for; an argument of another one (a record, tags) is said, not hidden (`cannotAsk`). */
const BUNDLE_ARG_KINDS: Partial<Record<FieldKind, BundleActionArg['kind']>> = {
  person: 'person', date: 'date', datetime: 'datetime', text: 'text', long_text: 'text', number: 'number', choice: 'choice', boolean: 'boolean',
}

/**
 * The actions of a 案件・プロジェクト the member may press (owner FB #30): any type implementing
 * `bundle` — the core's プロジェクト and a business plugin's 案件 alike, read from its definition.
 * Offered only from the record's state (`recordActionChoices`) and only where `who` names the member
 * the way the task card decides (`personInWho`: the 責任者 `owner`, a person field, `anyone`); roles
 * (admin, 部署の管理役) are not known to the app, so nothing the server would refuse is offered. Never
 * the AI's own steps, actions setting record links, or arguments the card has no editor for. The main
 * button is the first action that ends it (into a final state); on a finished one, the first that
 * brings it back. The server decides every press. Pure.
 */
export function bundleActionsOf(def: Pick<TypeDefinition, 'actions' | 'fields' | 'final'> | undefined, state: string | null, fields: RecordSummary['fields'], me: string | null, people: Record<string, string> = {}): BundleActions | null {
  if (!def || !me) return null
  const finished = state !== null && def.final.includes(state)
  const offered: BundleAction[] = recordActionChoices(def as TypeDefinition, state).flatMap(c => {
    const a = def.actions[c.action]
    if (c.links.length > 0 || (a.who.length === 1 && a.who[0] === 'ai')) return []
    // Only from the plugin's own screen (`via` without `screen`): the server refuses it here.
    if (!reaches(a, { from: 'core', by: 'person' })) return []
    // The type's `who_fallback` too (project v2: 責任者を替える on one without a 責任者, owner FB #34).
    if (!personInWhoOrFallback(a, actionWho(a, fields), def, fields, me)) return []
    const args: BundleActionArg[] = []
    const cannotAsk: string[] = []
    const leftOut: string[] = []
    for (const [name, kind] of Object.entries(a.args)) {
      const shown = BUNDLE_ARG_KINDS[kind]
      const label = def.fields[name]?.label ?? name
      const optional = mayLeaveOut(a, name)
      // One that may be left out simply is; the rest of the action still works.
      if (!shown) { (optional ? leftOut : cannotAsk).push(label); continue }
      const now = fields[name]
      const value = typeof now === 'string' && now ? now : typeof now === 'number' || typeof now === 'boolean' ? String(now) : null
      const f = def.fields[name]
      args.push({
        name, label, kind: shown, value,
        ...(shown === 'choice' ? { options: (f?.options ?? []).map(o => ({ value: o, label: f?.optionLabels?.[o] ?? o })) } : {}),
        ...(optional ? { optional: true as const } : {}),
      })
    }
    // Nothing left to fill in, and it does nothing else.
    if (args.length === 0 && a.to === null) cannotAsk.push(...leftOut)
    const ends = !finished && a.to !== null && def.final.includes(a.to)
    return [{ action: c.action, title: c.title, ends, noteRequired: c.noteRequired, noteOffered: ends && a.note === 'optional', args, onlySets: a.to === null, ...(cannotAsk.length > 0 ? { cannotAsk } : {}) }]
  })
  if (offered.length === 0) return null
  // One press, no window: an action with nothing to fill in.
  const plain = (a: BundleAction) => a.args.length === 0 && !a.noteRequired && !a.cannotAsk
  const bringsBack = (a: BundleAction) => { const to = def.actions[a.action].to; return to !== null && !def.final.includes(to) }
  const main = offered.find(a => plain(a) && (finished ? bringsBack(a) : a.ends)) ?? null
  const needsPeople = offered.some(a => a.args.some(x => x.kind === 'person'))
  return {
    // The main button is one press (owner FB #30: ［終える］ asks nothing); an optional reason is offered in 「…」 only.
    main: main && { ...main, noteOffered: false },
    more: offered.filter(a => a !== main),
    people: needsPeople
      ? [{ id: me, name: people[me] ? `自分（${people[me]}）` : '自分' }, ...Object.entries(people).filter(([id]) => id !== me).map(([id, name]) => ({ id, name: `${name}さん` })).sort((x, y) => x.name.localeCompare(y.name, 'ja'))]
      : [],
  }
}

/**
 * 返事のお願い (owner report 2026-11-05: one sat in 「AI が確かめている」 after the member's reply, with
 * nothing to press): `close` — its assignee may end it here (［終わりにする］, the type's `close`,
 * in every open state the server's type allows it from, the AI's turn included). The server still
 * decides the press.
 */
export interface ReplyRequestDetailView {
  kind: 'reply'
  close: boolean
  /** ［もう返した］ (`replied_elsewhere`, beside ［終わりにする］): a reply ACB cannot see; its drafts are dropped. */
  repliedElsewhere: boolean
}

export type RecordDetailView = MeetingDetailView | IncomingDetailView | BundleDetailView | ReplyRequestDetailView

/** Fields each screen already shows in its own place (not repeated under 「ほかの項目」). */
export const DETAIL_FIELDS: Record<string, ReadonlySet<string>> = {
  meeting: new Set(['meeting_at', 'occurred_at', 'assignee', 'external_count', 'summary_text']),
  bundle: new Set(['purpose', 'owner', 'due']),
  interaction: new Set(['occurred_at', 'channel', 'counterpart_text', 'needs_reply', 'from_address', 'to_addresses', 'cc_addresses', 'message_id', 'thread_ref', 'source_ref']),
}

const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v : null)
const GOOGLE_ID = /^[A-Za-z0-9_-]{10,200}$/
const SLACK_ID = /^[A-Z0-9]{6,20}$/
const SLACK_TS = /^\d{9,11}\.\d{1,6}$/
const GMAIL_ID = /^[A-Za-z0-9]{8,64}$/

/** A meeting's Google documents from its pointer (`source_ref`: ids only); anything malformed is left out. */
function meetingOpens(sourceRef: unknown, at: string | null): OpenLink[] {
  const out: OpenLink[] = []
  try {
    const ref = typeof sourceRef === 'string' ? JSON.parse(sourceRef) as { docs?: Array<{ kind?: unknown; id?: unknown }> } : null
    for (const kind of ['transcript', 'notes'] as const) {
      const doc = ref?.docs?.find(d => d?.kind === kind && typeof d.id === 'string' && GOOGLE_ID.test(d.id))
      if (doc) out.push({ kind, label: kind === 'transcript' ? '文字起こしを開く' : 'Gemini のメモを開く', url: `https://docs.google.com/document/d/${doc.id as string}/edit` })
    }
  } catch { /* a malformed pointer opens nothing */ }
  // The event's own link needs the organizer's calendar id, which ACB does not keep: the day opens instead.
  const day = at?.match(/^(\d{4})-(\d{2})-(\d{2})/)
  if (day) out.push({ kind: 'calendar', label: 'カレンダーの予定を開く', url: `https://calendar.google.com/calendar/r/day/${day[1]}/${Number(day[2])}/${Number(day[3])}` })
  return out
}

/** The original message: Gmail by its id, Slack by channel and timestamp (`source_ref`). */
function incomingOpen(sourceRef: unknown): OpenLink | null {
  const ref = str(sourceRef)
  const slack = ref?.match(/^slack:([^:]+):([^:]+)$/)
  if (slack && SLACK_ID.test(slack[1]) && SLACK_TS.test(slack[2])) {
    return { kind: 'slack', label: 'Slack で開く', url: `https://slack.com/archives/${slack[1]}/p${slack[2].replace('.', '')}` }
  }
  const gmail = ref?.match(/^gmail:(.+)$/)
  if (gmail && GMAIL_ID.test(gmail[1])) return { kind: 'gmail', label: 'Gmail で開く', url: `https://mail.google.com/mail/u/0/#all/${gmail[1]}` }
  return null
}

function withAppLink(open: OpenLink | null, f: RecordSummary['fields'], spaces: Readonly<Record<string, string>>): OpenLink | null {
  const appUrl = open ? connectorAppLinkFor(f, spaces) : null
  return open && appUrl ? { ...open, appUrl } : open
}

/** A field that keeps member ids as a JSON array (a meeting's `attendees`); anything else reads as none. */
export function memberIds(raw: unknown): string[] {
  try {
    const list = typeof raw === 'string' ? JSON.parse(raw) as unknown : null
    return Array.isArray(list) ? list.filter((x): x is string => typeof x === 'string') : []
  } catch {
    return []
  }
}

/** Whose turn a task of a bundle is, in a row's words (the state itself shows only on its own card). */
function taskTurn(t: RecordSummary, me: string | null, people: Record<string, string>): { group: 'mine' | 'ai' | 'others' | 'done'; turn: string | null } {
  const who = (field: string) => { const id = str(t.fields[field]); return id ? { id, name: id === me ? 'あなた' : people[id] ? `${people[id]}さん` : 'メンバー' } : null }
  const assignee = who('assignee')
  switch (t.state) {
    case 'done': case 'cancelled': return { group: 'done', turn: null }
    case 'preparing': return { group: 'ai', turn: 'AI の番' }
    case 'review': { const r = who('reviewer') ?? who('requested_by'); return { group: r?.id === me ? 'mine' : 'others', turn: `${r?.name ?? '確かめる人'}の番` } }
    case 'declined': { const r = who('requested_by'); return { group: r?.id === me ? 'mine' : 'others', turn: `${r?.name ?? '頼んだ人'}の番` } }
    case 'waiting': return { group: 'others', turn: `${assignee?.name ?? '担当'}が返事待ち` }
    case 'awaiting_acceptance': return { group: assignee?.id === me ? 'mine' : 'others', turn: `${assignee?.name ?? '担当'}の引き受け待ち` }
    default: return { group: assignee?.id === me ? 'mine' : 'others', turn: `${assignee?.name ?? '担当'}の番` }
  }
}

const GROUP_TITLES = { mine: 'あなたの番', ai: 'AI の番', others: 'ほかの人の番・返事待ち', done: '終わったこと' } as const

export function bundleDetailOf(r: Pick<RecordSummary, 'fields'>, linked: RecordSummary[], me: string | null, people: Record<string, string>): BundleDetailView {
  const owner = str(r.fields.owner) ?? str(r.fields.assignee)
  const groups: Record<keyof typeof GROUP_TITLES, BundleTaskRow[]> = { mine: [], ai: [], others: [], done: [] }
  for (const t of linked.filter(x => x.type === 'task')) {
    const { group, turn } = taskTurn(t, me, people)
    groups[group].push({ id: t.id, title: t.title || '（名前なし）', turn, due: str(t.fields.due) })
  }
  const total = Object.values(groups).reduce((n, g) => n + g.length, 0)
  return {
    kind: 'bundle', purpose: str(r.fields.purpose), owner: owner ? people[owner] ?? null : null, due: str(r.fields.due),
    groups: (Object.keys(GROUP_TITLES) as Array<keyof typeof GROUP_TITLES>).filter(k => groups[k].length > 0).map(k => ({ title: GROUP_TITLES[k], tasks: groups[k] })),
    done: groups.done.length, total,
    pendingApprovals: linked.filter(x => x.type === 'approval' && x.state === 'pending').map(x => x.id),
  }
}

/** A 来た連絡's ［済んだ］ / ［元に戻す］ for `me` (`IncomingDetailView.close`). */
export function incomingClose(state: string | null, f: RecordSummary['fields'], me: string | null): IncomingDetailView['close'] {
  if (!me) return null
  if (state === 'unsure' && f.assignee === me) return 'settle'
  if (state === 'handled' && f.settled_by === me) return 'settled'
  return null
}

/**
 * `IncomingDetailView.handle`: 届いた, owner-only for the reader (`personal`), theirs as assignee, and no run of the AI's
 * works on it now (a live claim). Not only after a failure the server knows: the runner also stops on this PC alone, and
 * a run cut off stays 「running」 with its claim run out (owner report 2026-12-10: three such rows could not be ended).
 */
export function incomingHandle(r: Pick<RecordSummary, 'id' | 'type' | 'fields' | 'personal'> & { state?: string | null }, me: string | null,
  runs: ReadonlyArray<Pick<AiRunView, 'recordId' | 'state' | 'claimExpiresAt'>>, now: number): boolean {
  return !!me && r.type === 'interaction' && r.state === 'received' && r.personal === true && r.fields.assignee === me &&
    !runs.some(run => run.recordId === r.id && run.state === 'running' && run.claimExpiresAt !== null && Date.parse(run.claimExpiresAt) > now)
}

/**
 * A 返事のお願い's action `action` for `me`: its assignee, in a state the type's action (who: the
 * assignee) starts from — read from the server's definition, so an older server (`close` only from
 * 返事をする / 返事待ち) shows ［終わりにする］ only there.
 */
export function replyRequestMay(action: 'close' | 'replied_elsewhere', state: string | null, f: RecordSummary['fields'], me: string | null, def?: Pick<TypeDefinition, 'actions'>): boolean {
  const a = def?.actions[action]
  return !!me && !!state && f.assignee === me && !!a && a.who.includes('assignee') && (a.from ?? []).includes(state)
}

/**
 * `me`: the member reading it (a 来た連絡's ［済んだ］ is its assignee's); unknown → nothing to press. `spaces`: the
 * member's workspace id per connector, for a 来た連絡's app link (read by main: record-views `appLinkSpaces`); none → the web link only.
 */
export function recordDetailOf(r: Pick<RecordSummary, 'type' | 'fields' | 'summary'> & { state?: string | null }, people: Record<string, string>, me: string | null = null, def?: Pick<TypeDefinition, 'actions'>, spaces: Readonly<Record<string, string>> = {}): RecordDetailView | null {
  const f = r.fields
  if (r.type === 'reply_request') {
    const may = (action: 'close' | 'replied_elsewhere') => replyRequestMay(action, r.state ?? null, f, me, def)
    return { kind: 'reply', close: may('close'), repliedElsewhere: may('replied_elsewhere') }
  }
  if (r.type === 'meeting') {
    const at = str(f.meeting_at) ?? str(f.occurred_at)
    const assignee = str(f.assignee)
    return {
      kind: 'meeting', at,
      assignee: assignee ? people[assignee] ?? null : null,
      attendees: memberIds(f.attendees).flatMap(id => (people[id] ? [people[id]] : [])),
      externalCount: typeof f.external_count === 'number' ? f.external_count : Number(f.external_count) || 0,
      summary: str(f.summary_text),
      opens: meetingOpens(f.source_ref, at),
    }
  }
  if (r.type === 'interaction') {
    // The inbox keeps a Slack message as channel `chat` with a `slack:` pointer (inbox.md).
    const slack = f.channel === 'slack' || (f.channel === 'chat' && (str(f.source_ref) ?? '').startsWith('slack:'))
    const channel = f.channel === 'email' ? 'email' : slack ? 'slack' : 'other'
    return {
      kind: 'incoming', channel, at: str(f.occurred_at), from: str(f.counterpart_text) ?? (str(f.from_address)?.includes('@') ? str(f.from_address) : null),
      summary: r.summary, needsReply: f.needs_reply === true || f.needs_reply === 'true',
      open: withAppLink(incomingOpen(f.source_ref), f, spaces),
      close: incomingClose(r.state ?? null, f, me),
    }
  }
  return null
}

/**
 * Whether a 来た連絡's card says 「返事が要る」: the AI judged so (`needs_reply`), or an open 返事のお願い the member reads links
 * it — the member's own 「返事が要る」 (inbox.md) makes one without rewriting the AI's judgement on the message.
 */
export function incomingNeedsReply(judged: boolean, linked: ReadonlyArray<{ type: string; finished?: boolean }>): boolean {
  return judged || linked.some(r => r.type === 'reply_request' && !r.finished)
}

/**
 * A members-only meeting's 見られる人 (design §3): the attendees ACB could match to a member — not
 * everyone who attended, so it says so — and who was invited besides (the server's count minus
 * them). A meeting seen another way (one made before 2026-11-04, in a folder; shared to a
 * department) keeps the server's own phrase.
 */
export function meetingSeenWords(attendees: number, label: ViewersLabel): string {
  if (label.kind === 'company' || label.kind === 'department' || label.kind === 'private-folder' || attendees <= 0) return label.text
  const invited = label.count - attendees
  return `参加者のうち ACB の人 ${attendees}人${invited > 0 ? `・招待した人 ${invited}人` : ''}`
}
