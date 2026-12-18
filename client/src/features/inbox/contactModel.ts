// 「連絡」1枚 (inbox.md "One contact", owner decision 2026-11-28 「5番」): a 来た連絡 and its 返事のお願い shown as one card. Pure:
// what the card says and which buttons it shows, from the server's view alone — a button is shown only when the server's
// `may` says the member may press it now (the server decides again when it is pressed); where the contact goes in the
// inbox; the words after a press or a refusal. The two records stay two on the server; nothing here is stored.
import { OPEN_TASK_STATES } from '../../../shared/tasks'
import { shortDue } from '../../../shared/notifications-app'
import { NEXT_STEP, SET_ASIDE_WORDS, stateWord } from '../../../shared/thing-words'
import type {
  ContactFinishRequest, ContactFinishResult, ContactRefusal, ContactReplyEnd, ContactReplyView, ContactUndoRequest, ContactUndoResult, ContactView,
} from '../../../shared/contact-card'

const FINAL_REPLY = new Set(['closed', 'dropped'])
const OPEN_TASK = new Set<string>(OPEN_TASK_STATES)

export const isOpenReply = (r: Pick<ContactReplyView, 'state'>) => !!r.state && !FINAL_REPLY.has(r.state)
/** A やること still to do (a proposal the member has not taken up is not work yet). */
export const isOpenTask = (t: Pick<ContactView['tasks'][number], 'state'>) => !!t.state && OPEN_TASK.has(t.state)
/** Any finishing action the member may press on it now: it is theirs to answer. */
const mayAny = (r: ContactReplyView) => r.may.replied_elsewhere || r.may.close || r.may.drop

/** The badge of the card and of its inbox row. */
export type ContactTone = 'info' | 'ai' | 'neutral' | 'success'

/**
 * The note ［返事は要らなくなった］ sends on its own (small-fix memo 52 / records critique #17: 「返事は要らない」 is one press,
 * no reason asked). The type's `drop` requires a note — the server keeps that rule — so the app supplies these words;
 * someone who wants to say why uses ［わけを書いて返事をしない］.
 */
export const NO_REPLY_NOTE = '返事は要らない'

/**
 * A button of the card. `finish` ends the 返事のお願い (and the 連絡's 「済んだ」 where the server adds it) in one press;
 * `note`: the words the app sends with it, `asksReason`: the member writes them first (the optional path only).
 */
export type ContactButton =
  | { kind: 'finish'; replyId: string; end: ContactReplyEnd; label: string; hint?: string; note?: string; asksReason?: true }
  | { kind: 'checkDraft'; draftId: string; label: string; hint?: string }
  /**
   * The 来た連絡's own action (its type's `settle` / `drop` from 確認待ち), sent as the record page's ［済んだ］ /
   * ［取り込まない］ are (`tasks:act` at the version read; ［取り消す］ undoes that one entry).
   */
  | { kind: 'act'; action: ContactOwnAction; label: string; hint?: string }

/** What the card itself does to a 確認待ち 来た連絡 with no 返事のお願い of the member's. */
export type ContactOwnAction = 'settle' | 'drop'

export interface ContactLook {
  status: { word: string; tone: ContactTone }
  /** The 返事のお願い the buttons act on (the first open one the member may finish), its lines. */
  reply: { id: string; lines: string[] } | null
  /** Open 返事のお願い of someone else: who answers and by when, read only (no button). */
  others: string[]
  main: ContactButton | null
  /**
   * With the reply drawn in the card (`draftsInline`) and the member's 返事のお願い still to answer (返事が要る / AI が下書き中):
   * the reply box under the message — the first draft as the editable box, or an empty box the member writes in when
   * there is none (the AI preparing, failed or never asked; owner 2026-12-02). Its own ［送る］ is the main press, so
   * `main` is null and ［ほかで返した］ stays beside it as `aside`. Null otherwise.
   */
  replyBox: { draftId: string | null; preparing: boolean } | null
  /** A second one-press button shown beside the main one (with a draft: ［ほかで返した］), not hidden in 「…」. */
  aside: ContactButton | null
  menu: ContactButton[]
  tasks: Array<{ id: string; title: string; state: string; open: boolean }>
  openTasks: number
  /** Every 返事のお願い it had is over (at least one), and a やること is still open: the line under the title. */
  leftWork: string | null
  truncated: boolean
  /**
   * One flow, one card (inbox.md): the reply box's draft — a person touched it — is out of date since the flow went on
   * (「古いかも」, the server's mark): the line under the box. Null otherwise.
   */
  staleLine: string | null
  /** The member's own drafts the flow put away as out of date, each with ［戻す］ (at its version). */
  tidied: Array<{ id: string; version: number }>
}

/** Under the reply box when its draft is marked out of date. */
export const STALE_DRAFT_LINE = 'この下書きは古いかもしれません（あとから新しいやりとりがありました）。送る前に読み直してください'
/** A draft the flow put away. */
export const TIDIED_DRAFT_LINE = '古くなった下書きを片付けました'

const dueLine = (r: ContactReplyView): string | null =>
  r.due ? `${r.guidelineDue && r.guidelineDue === r.due ? '目安' : '期限'} ${shortDue(r.due)}` : null

/** 「田中さんが返します（期限 12/2）」, or 「ほかの人が返します」 without a name (the list did not name them). */
function othersLine(r: ContactReplyView, nameOf: (id: string) => string | null): string {
  const name = r.assignee ? nameOf(r.assignee) : null
  const due = dueLine(r)
  return `${name ? `${name}さん` : 'ほかの人'}が返します${due ? `（${due}）` : ''}`
}

export function leftWorkLine(openTasks: number): string {
  return `返事は済みました・やることが ${openTasks} 件残っています`
}

function statusOf(view: ContactView, mine: ContactReplyView | null, others: ContactReplyView[], openTasks: number, nameOf: (id: string) => string | null): ContactLook['status'] {
  if (mine) {
    const due = dueLine(mine)
    const paren = due ? `（${due}）` : ''
    if (mine.drafts.length > 0 && (mine.state === 'open' || mine.state === 'preparing')) return { word: `下書きがあります${paren}`, tone: 'info' }
    switch (mine.state) {
      case 'preparing': return { word: 'AI が下書きしています', tone: 'ai' }
      case 'open': return { word: `返事が要る${paren}`, tone: 'info' }
      case 'waiting_reply': return { word: `返事待ち${mine.waitUntil ? `（${shortDue(mine.waitUntil)} に追いかけ）` : ''}`, tone: 'neutral' }
      case 'checking': return { word: '返事が来ました・確かめています', tone: 'ai' }
    }
    return { word: stateWord(mine.state, 'reply_request') ?? '返事のお願い', tone: 'neutral' }
  }
  if (others.length > 0) return { word: othersLine(others[0], nameOf), tone: 'neutral' }
  if (view.replyRequests.length > 0) return openTasks > 0 ? { word: leftWorkLine(openTasks), tone: 'success' } : { word: '済んだ', tone: 'success' }
  return { word: stateWord(view.interaction.state, 'interaction') ?? '来た連絡', tone: 'neutral' }
}

function buttonsOf(r: ContactReplyView, draftsInline: boolean): { main: ContactButton | null; aside: ContactButton | null; menu: ContactButton[] } {
  const finish = (end: ContactReplyEnd, label: string, hint?: string): ContactButton => ({ kind: 'finish', replyId: r.id, end, label, ...(hint ? { hint } : {}) })
  // 「返事は要らない」 is one press (the app's note); writing a reason is offered beside it, never required.
  const drop: ContactButton[] = r.may.drop
    ? [
        { kind: 'finish', replyId: r.id, end: 'drop', label: NEXT_STEP.noReplyNeeded, hint: '返事はしないことにします（取り消すと戻ります）', note: NO_REPLY_NOTE },
        { kind: 'finish', replyId: r.id, end: 'drop', label: NEXT_STEP.noReplyNeededWithReason, hint: '経緯にわけを残したいとき', asksReason: true },
      ]
    : []
  const candidates: ContactButton[] = []
  const drafting = r.state === 'open' || r.state === 'preparing'
  if (drafting && draftsInline) {
    // No draft yet (an empty box): there is no draft to leave unsent, so the hint says only what the press does.
    const hint = r.drafts.length > 0 ? '電話やチャットなどで、もう返したとき。下書きは送らずに片づけます（取り消すと戻ります）' : '電話やチャットなどで、もう返したとき。連絡も済んだにします（取り消すと戻ります）'
    const elsewhere = r.may.replied_elsewhere ? finish('replied_elsewhere', NEXT_STEP.repliedWithoutDraft, hint) : null
    return { main: null, aside: elsewhere, menu: drop }
  } else if (drafting && r.drafts.length > 0) {
    candidates.push({ kind: 'checkDraft', draftId: r.drafts[0].id, label: NEXT_STEP.checkDraftAndSend, hint: '宛先と中身を確かめてから送ります' })
    if (r.may.replied_elsewhere) candidates.push(finish('replied_elsewhere', NEXT_STEP.repliedWithoutDraft, '電話やチャットなどで、もう返したとき。下書きは送らずに片づけます（取り消すと戻ります）'))
  } else if (drafting) {
    if (r.may.replied_elsewhere) candidates.push(finish('replied_elsewhere', NEXT_STEP.replied, '電話やほかの経路で返したとき。連絡も済んだにします'))
  } else if (r.state === 'waiting_reply') {
    if (r.may.close) candidates.push(finish('close', NEXT_STEP.doneWaiting, 'もう相手の返事を待ちません'))
  } else if (r.state === 'checking') {
    if (r.may.close) candidates.push(finish('close', NEXT_STEP.doneChecking, 'AI が確かめている途中でも終えられます'))
  }
  const [main = null, aside = null] = candidates
  return { main, aside, menu: drop }
}

/**
 * A 確認待ち 来た連絡 (the AI could not tell whether it needs a reply) that is the member's to decide and has no 返事のお願い
 * of theirs: ［済んだ］ and, beside it, ［やることにしない］ (owner decision 2026-12-04: both shown). The server's `maySettle`
 * (its `whoMay`: the 担当, 確認待ち) gates both — the type's `drop` has the same `from` and `who` — and the server decides
 * again when one is pressed.
 */
function unsureButtons(view: ContactView): { main: ContactButton | null; aside: ContactButton | null; menu: ContactButton[] } {
  if (view.interaction.state !== 'unsure' || !view.interaction.maySettle) return { main: null, aside: null, menu: [] }
  return {
    main: { kind: 'act', action: 'settle', label: NEXT_STEP.settle, hint: '返事も作業も要らない、または済んでいるとき（取り消すと戻ります）' },
    aside: { kind: 'act', action: 'drop', label: NEXT_STEP.setAside, hint: `${SET_ASIDE_WORDS.hint}（取り消すと戻ります）` },
    menu: [],
  }
}

/** The words after the card's own ［済んだ］ / ［やることにしない］ (the record page's). */
export const ACTED_WORDS: Record<ContactOwnAction, string> = {
  settle: '済んだにしました',
  drop: SET_ASIDE_WORDS.done,
}

/**
 * The card from the server's view. `nameOf`: a member's name (the task list's), null when not known. `draftsInline`: the
 * card draws the reply box itself (small-fix memo 51) instead of a button that opens the draft's own card.
 */
export function contactLook(view: ContactView, nameOf: (id: string) => string | null = () => null, draftsInline = false): ContactLook {
  const open = view.replyRequests.filter(isOpenReply)
  const mine = open.find(mayAny) ?? null
  const others = open.filter(r => r !== mine && !mayAny(r))
  const tasks = view.tasks.map(t => ({ id: t.id, title: t.title, state: stateWord(t.state, 'task') ?? '', open: isOpenTask(t) }))
  const openTasks = tasks.filter(t => t.open).length
  const { main, aside, menu } = mine ? buttonsOf(mine, draftsInline) : unsureButtons(view)
  const drafting = !!mine && (mine.state === 'open' || mine.state === 'preparing')
  const replyBox = draftsInline && drafting ? { draftId: mine.drafts[0]?.id ?? null, preparing: mine.state === 'preparing' } : null
  const draft = replyBox?.draftId ?? null
  const lines = mine ? [
    dueLine(mine),
    mine.state === 'waiting_reply' && mine.waitUntil ? `追いかけの日 ${shortDue(mine.waitUntil)}` : null,
    // Shown as the reply box: only more than the one shown is worth a line.
    mine.drafts.length > (draft ? 1 : 0) ? (draft ? `ほかにも下書きが ${mine.drafts.length - 1} 件あります` : `AI の下書き ${mine.drafts.length} 件`) : null,
  ].filter((l): l is string => l !== null) : []
  return {
    status: statusOf(view, mine, others, openTasks, nameOf),
    reply: mine ? { id: mine.id, lines } : null,
    others: others.map(r => othersLine(r, nameOf)),
    main, replyBox, aside, menu, tasks, openTasks,
    leftWork: open.length === 0 && view.replyRequests.length > 0 && openTasks > 0 ? leftWorkLine(openTasks) : null,
    truncated: view.truncated === true,
    staleLine: draft && mine?.drafts.find(d => d.id === draft)?.stale === true ? STALE_DRAFT_LINE : null,
    tidied: view.tidiedDrafts ?? [],
  }
}

/**
 * Where the contact's one row goes in the inbox (decision 5): its reply over but a やること still open → 「確認したもの」 (the
 * やること stays in the task list); otherwise where its notices put it (`null`).
 */
export function contactPlace(view: ContactView): 'seen' | null {
  return contactLook(view).leftWork ? 'seen' : null
}

export function finishRequestOf(view: ContactView, button: Extract<ContactButton, { kind: 'finish' }>, note?: string): ContactFinishRequest | null {
  const reply = view.replyRequests.find(r => r.id === button.replyId)
  if (!reply) return null
  const n = (note ?? button.note)?.trim()
  return {
    interaction: { expectedVersion: view.interaction.version },
    replyRequest: { id: reply.id, expectedVersion: reply.version, action: button.end, ...(n ? { note: n } : {}) },
  }
}

/**
 * What ［取り消す］ sends: each part's entry and the record's version the finish answered — never a version read later,
 * so a change someone made in between (a person, the AI) refuses the undo instead of being taken back with it. Nothing to
 * take back → null.
 */
export function undoRequestOf(r: ContactFinishResult): ContactUndoRequest | null {
  const rr = r.replyRequest
  if (rr.version === null) return null
  const it = r.interaction
  return {
    ...(it.version !== null ? { interaction: { version: it.version, expectedVersion: it.recordVersion } } : {}),
    replyRequest: { id: rr.recordId, version: rr.version, expectedVersion: rr.recordVersion },
  }
}

const ENDED: Record<ContactReplyEnd, string> = {
  replied_elsewhere: '返したことにしました',
  close: '済んだにしました',
  drop: '返事はしないことにしました',
}

export function finishedWords(end: ContactReplyEnd, r: ContactFinishResult, hadDrafts: boolean): string {
  if (r.replyRequest.outcome === 'already' && r.interaction.outcome !== 'done') return 'もう済んでいます'
  const both = r.interaction.outcome === 'done' || r.interaction.outcome === 'already' ? '（連絡も済んだにしました）' : ''
  const drafts = end === 'replied_elsewhere' && hadDrafts ? '下書きは送らずに片づけました。' : ''
  return `${ENDED[end]}${both}。${drafts}取り消すと、まとめて戻ります`
}

export function undoneWords(r: ContactUndoResult): string {
  return r.replyRequest.outcome === 'already' && (r.interaction === null || r.interaction.outcome === 'already') ? 'もう元に戻っています' : '元に戻しました（返事のお願いも連絡も）'
}

/**
 * A refusal in the member's words. The server writes both parts or neither, so every refusal says nothing changed —
 * except offline, where the press may have reached the server: the card reads again and shows what is true.
 */
export function refusalWords(r: ContactRefusal, pressed: 'finish' | 'undo'): string {
  if (r.offline) return `${r.error}（届いたかどうかは、読み直した表示で確かめてください）`
  if (r.gone) return 'この連絡は、もう見られません'
  switch (r.code) {
    case 'VERSION_CONFLICT': return pressed === 'finish'
      ? 'ほかの人か AI が先に変えたため、どちらも変えていません。最新を読み込みました。確かめてから、もう一度押してください'
      : 'ほかの人か AI が先に変えたため、取り消せませんでした（どちらもそのままです）。最新を読み込みました'
    case 'CHANGED_SINCE': return 'そのあとに変わったため、取り消せませんでした（どちらもそのままです）。最新を読み込みました'
    case 'NOT_THIS_CONTACT': return 'この返事のお願いは、この連絡のものではなくなりました。最新を読み込みました'
    case 'NOT_A_FINISH': return 'この変更は、ここからは取り消せません（どちらもそのままです）'
  }
  return `${r.error.replace(/[。.]$/, '')}。${pressed === 'finish' ? 'どちらも変えていません' : 'どちらもそのままです'}`
}
