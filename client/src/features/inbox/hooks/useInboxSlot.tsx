// The inbox's slot: the chips, the list worked through and the card it opens, and 「知らせの設定」 — for either frame (the
// classic bottom panel with the card beside the list; the destination frame's two places with the card as a tab). Over
// ~300 lines on purpose: what opening a row does (read, kept in place, the card, the next after a card's press) is one
// sequence that reads the same state, and splitting it would pass that state around.
import { useCallback, useMemo, useState, type ReactNode } from 'react'
import { flushSync } from 'react-dom'
import { NOTICES_OFFLINE_TEXT, type MeetingNewsRow, type NoticesState } from '../../../../shared/notifications-app'
import { DEFAULT_FEATURES, type CompanyFeatures } from '../../../../../shared/core/features'
import { getNoticeSettings, markNoticesRead, refreshNotices, setNoticeSetting, undoNoticedAiChange, undoNoticedChange } from '../../notifications/api'
import { InboxChips, InboxList, KindChips, type InboxRowButton } from '../components/InboxList'
import { InboxButton, InboxCounts, NoticesDot } from '../components/InboxButton'
import { CONTACT_DESTINATION, INBOX_DESTINATION } from '../destinations'
import type { Destination } from '../../../shared/frame/destinations'
import { NoticeSettingsDialog } from '../components/NoticeSettingsDialog'
import { hasFullAccessIn, readContact, type ContactReads, type ContactWrites } from '../api'
import { useInboxBrowserPlans, type InboxBrowserPlanList, type InboxPlanStates } from './useInboxBrowserPlans'
import { useContacts } from './useContacts'
import { ContactCard } from '../components/ContactCard'
import { CONTACT_ROW_READS, createContactStore, rowContact } from '../contactStore'
import { contactsToRead, inboxView, noticedRecordIds, settingsAfterSwitch, type InboxFilter, type InboxItem, type NoticeSettingsState } from '../model'
import { CONTACT_NAME } from '../../../../shared/thing-words'
import { besideCardOf, INBOX_PAGE, kindCounts, limitShowing, narrowed, orderOf, paged, sectionsOf, showsKindChips, type BesideCard, type InboxKind } from '../workModel'
import { useWorkThrough } from '../../../shared/hooks/useWorkThrough'
import { WorkThroughBar, WorkThroughNotice } from '../../../shared/ui/WorkThrough'
import { commandArea, useCommandHandler } from '../../../shared/commands/commands'
import type { WorkUndoAnswer } from '../../../shared/lib/workThrough'
import { finishBeside, INBOX_WORK_KEY, openBeside, type Beside } from '../besideDone'
import { useLatestRef } from '../../../shared/hooks/useLatestRef'
import { useEventListener } from '../../../shared/hooks/useEventListener'

interface InboxSlotInput {
  companyId: string | undefined
  /** What main read for the company on screen (AppShell's `useNotices`): the inbox reads nothing else. */
  notices: NoticesState
  /** The meetings of the last days as rows, with their buttons (the minutes feature's `inboxMeetings`). */
  meetings?: readonly MeetingNewsRow[]
  /** A finished meeting's 「読み終わりました」 was looked at here (the minutes feature keeps it on this PC). */
  onMeetingSeen?: (meetingId: string) => void
  /** Said above 新着 while there are meetings (the minutes feature's 「自動で読む」 suggestion). */
  meetingNote?: ReactNode
  /** The company's 「使う機能」: 「知らせの設定」 lists no kind of a feature that is off. */
  features?: CompanyFeatures
  /** The bottom panel is on screen now. */
  open: boolean
  /** The title bar's ［受け箱］ (the same as ⌘J). */
  onToggle: () => void
  onOpenRecord: (recordId: string) => void
  onOpenTasks: () => void
  onOpenJobs: () => void
  /**
   * The app's own cards (features/chat), composed by AppShell: the inbox only shows them beside its list. `onDone`: a
   * press on the card finished it there (approved, sent…), so the inbox goes on to the next row.
   */
  renderApprovalCard: (approvalId: string, onDone: () => void) => ReactNode
  renderMailDraft: (messageId: string, onDone: () => void) => ReactNode
  /**
   * 「連絡」1枚's top and its reply box (small-fix memo 51), composed by AppShell: the message that came, read now and never
   * kept (features/threads), and the reply box (features/chat) — the draft as an editable box whose ［送る］ sends it, or an
   * empty box the member writes in when there is no draft. Absent: the card draws neither and ［下書きを確かめて送る］ opens
   * the draft's card beside the list, as before.
   */
  renderContactMessage?: (interactionId: string) => ReactNode
  renderContactReply?: (interactionId: string, box: { draftId: string | null; preparing: boolean; title: string }, onSent: () => void) => ReactNode
  /**
   * 「ブラウザ操作」's plans, composed by AppShell with a company open; main's list answers empty while the switch is
   * off on this PC (agent-browser.md "This PC's opt-in"). Absent = no plan row and nothing read. A row opens the plan's own card (`browser-plans`); only the card acts.
   */
  browserPlans?: { list: InboxBrowserPlanList; renderCard: (planId: string, onDone: () => void) => ReactNode; planStates: InboxPlanStates }
  /** The first day (`INBOX_NEWS_SINCE`); only a preview on a fixed clock before it hands another. */
  newsSince?: string
  /** A member's name for 「連絡」1枚's 「田中さんが返します」 (the task list's names, through AppShell); absent = 「ほかの人」. */
  memberName?: (memberId: string) => string | null
  /** 「連絡」1枚's ports (a preview hands fakes); absent = the main process. */
  contactPorts?: { reads?: ContactReads; writes?: ContactWrites }
  /**
   * The destination frame (UX stage 5 S2): the inbox is two places of the strip (受け箱 and 連絡, `destinations.ts`) and a
   * row's card opens as one tab in the middle. Absent: the classic frame (`open`, the bottom panel, the card beside the list).
   */
  destinations?: InboxDestinations
  /**
   * Drawn at the top of 受け箱's list in either frame (気づき, composed by AppShell): told the id of the card shown now (a
   * draft, an approval, a 連絡), whose matter is being dealt with. Absent = nothing above the list.
   */
  top?: (shownCardId: string | null) => ReactNode
  /**
   * Records another list on screen already shows (the new 受け箱's 決めること, handed in by AppShell): their rows are left out
   * of this list and its counts (`inboxView`'s `shownElsewhere`). Absent: every row, as before.
   */
  shownElsewhere?: ReadonlySet<string>
  /**
   * 受け箱's list is drawn as the 「お知らせ」 of a wider 受け箱 (the new 受け箱, handed in by AppShell while it is on; the
   * destination frame only): no heading of its own, no あなた待ち heading or 案2 line (what waits for a decision is the other
   * list's), 新着 ⇄ 確認したもの and 知らせの設定 only, no kind chips, and `top` handed out apart (`InboxPlace.top`) so the wider
   * list draws it once above its tabs. 連絡 and the classic frame stay as they are. Absent: today's 受け箱.
   */
  asNotices?: boolean
  /**
   * With `asNotices`: the wider 受け箱's one count (決めること's, memo 60) — the title bar's ［受け箱］ shows it instead of 新着
   * and あなた待ち, so the title bar, the strip and the 決めること tab say the same number; 「お知らせ」 has a dot only.
   */
  decideCount?: number
}

/** What the destination frame tells the inbox and lets it do. */
export interface InboxDestinations {
  /** The place chosen in the strip now (any destination's id). */
  selectedId: string
  /** The list column is on screen (the member did not hide it). */
  listShown: boolean
  /** Choose a place (the title bar's ［受け箱］, ⌘J). */
  select: (id: string) => void
  /**
   * The middle's one tab that shows the card: whether it is open now, whether it is the tab selected (open and shown —
   * the member may have moved to another tab), open (and select) it, close it.
   */
  cardTab: { open: boolean; shown: boolean; show: () => void; close: () => void }
}

/** A place the inbox declares, with what the frame draws there. */
export interface InboxPlace {
  destination: Destination
  /** Beside the name in the strip (受け箱: the title bar's two counts; 連絡: none, owner decision 2026-11-29). */
  mark?: ReactNode
  /** The list column; nothing while another place is chosen (one list on screen publishes the order ↑ ↓ go over). */
  render: () => ReactNode
  /** With `asNotices`: what is drawn at the top of 受け箱 (気づき, とまり), for the wider list to draw once. */
  top?: () => ReactNode
}

/** What the slot hands AppShell: the classic panel's parts and the destination frame's, from one look. */
export interface InboxSlot {
  /** The classic bottom panel: its name, the chips, the list with the card beside it. */
  title: string
  heading: ReactNode
  body: ReactNode
  dialog: ReactNode
  titleBarButton: ReactNode
  /** The destination frame: the two places, the list column of the one chosen, and the card for the middle's tab. */
  places: InboxPlace[]
  list: ReactNode
  content: ReactNode
  /** The card's kind (承認のお願い, 連絡…): the tab's name. */
  contentTitle: string
  /** The card's tab was closed from outside the inbox (its ×, the frame switched): the card goes. */
  closeContent: () => void
  /** Show the inbox: the destination frame chooses its place (the classic frame opens its panel itself). */
  show: () => void
  /**
   * A record was opened from another list (the new 受け箱's 決めること): its row's unread notices are read, as opening the row
   * here would (a stop's are not: looking is not dealing with it), so they never come back as 新着 later.
   */
  seeRecord: (recordId: string) => void
}

const BESIDE_WORDS: Record<BesideCard['kind'], { title: string; note: string }> = {
  approval: { title: '承認のお願い', note: '一覧からは承認できません。中身・相手・いつ反映されるかを確かめてから押してください。' },
  browser: { title: '承認のお願い（ブラウザ操作）', note: '一覧からは任せられません。サイトから読み取った中身と届く時を、カードで確かめてから押してください。' },
  contact: { title: CONTACT_NAME, note: '来た連絡と、その返事・生まれたやることを一緒に見られます。' },
  mail: { title: '送るメールの下書き', note: '一覧からは送れません。宛先と中身を確かめてから送ってください。' },
}

const NO_MEETINGS: readonly MeetingNewsRow[] = []
/** The chips of 受け箱 as the new 受け箱's 「お知らせ」 (`asNotices`). */
const NOTICE_FILTERS: readonly InboxFilter[] = ['new', 'seen']

/**
 * The inbox (受け箱) as the bottom panel's content — its name, the chips, the list worked through (↑ ↓ Enter Esc, 15 rows
 * first) with the card a row opens beside it, 「知らせの設定」 — and the title bar's ［受け箱］. Nothing while the company's
 * records are off and it has no notices (no panel, no button, ⌘J declined: never an empty frame). The chosen chip lives
 * here, so moving the panel keeps it.
 */
export function useInboxSlot({ companyId, notices, meetings = NO_MEETINGS, onMeetingSeen, meetingNote, features = DEFAULT_FEATURES, open: panelOpen, onToggle, onOpenRecord, onOpenTasks, onOpenJobs, renderApprovalCard, renderMailDraft, renderContactMessage, renderContactReply, browserPlans, newsSince, memberName, contactPorts, destinations, top, shownElsewhere, asNotices = false, decideCount }: InboxSlotInput):
  InboxSlot | undefined {
  // The destination frame: which of the inbox's places is chosen (none: another destination), and whether its list shows.
  const ownPlace = destinations && (destinations.selectedId === INBOX_DESTINATION.id || destinations.selectedId === CONTACT_DESTINATION.id) ? destinations.selectedId : null
  const place: 'inbox' | 'contact' = ownPlace === CONTACT_DESTINATION.id ? 'contact' : 'inbox'
  const shown = destinations ? ownPlace !== null && destinations.listShown : panelOpen
  // 受け箱 drawn as the new 受け箱's 「お知らせ」 (連絡 and the classic frame never are).
  const noticesOnly = !!destinations && asNotices && place === 'inbox'
  // The new 受け箱 is on (either place): no due coming up, and what the server settled is looked at (memo 58–59).
  const noticesLook = !!destinations && asNotices
  const [filter, setFilter] = useState<InboxFilter>('new')
  const [kind, setKind] = useState<InboxKind>('all')
  const [limit, setLimit] = useState(INBOX_PAGE)
  // 新着 opened in this look, kept in their place until the chips change or the panel opens again (decision 11番-3).
  const [lingering, setLingering] = useState<ReadonlySet<string>>(new Set())
  // As 「お知らせ」: rows seen on screen in this look (read on the server already) keep their dot until the next look.
  const [freshHere, setFreshHere] = useState<ReadonlySet<string>>(new Set())
  const [beside, setBeside] = useState<Beside | null>(null)
  // The row opened last (beside or in the middle): where ↑ ↓ go on from.
  const [shownKey, setShownKey] = useState<string | null>(null)
  const [undone, setUndone] = useState<ReadonlySet<string>>(new Set())
  const [error, setError] = useState<string | null>(null)
  const [status, setStatus] = useState<string | null>(null)
  const [settings, setSettings] = useState<NoticeSettingsState | null>(null)
  const [wasShown, setWasShown] = useState(shown)
  const [wasPlace, setWasPlace] = useState(place)
  // The plans are read again when the panel opens and when a card closes (approved or run there, or elsewhere).
  const [planReadKey, setPlanReadKey] = useState(0)
  const plans = useInboxBrowserPlans(companyId, browserPlans?.list, planReadKey, browserPlans?.planStates)
  // 「連絡」1枚: the contacts the notices name, read into one store the rows and the card share (memory only).
  const contactReads = contactPorts?.reads
  // A contact gone (not the member's to read now): the notices on screen were read before that, so main reads them again;
  // what that read still names is the server's to show.
  const [contacts] = useState(() => createContactStore((c, id) => readContact(c, id, contactReads), undefined,
    async c => { const again = await refreshNotices(c); return again.available ? noticedRecordIds(again) : null }))
  // A contact not read (offline) is asked again only when the PC is back online or the panel opens again (never on a timer).
  const [contactsAgain, setContactsAgain] = useState(0)
  useEventListener(window, 'online', () => setContactsAgain(k => k + 1))
  const contactsShown = useContacts(contacts, companyId, useMemo(() => contactsToRead(notices, CONTACT_ROW_READS), [notices]), contactsAgain)
  // Rebuilt from every answer main hands over (nothing of its own is kept but the contacts' last answers).
  const fullView = useMemo(() => inboxView(notices, meetings, plans.inbox, newsSince, id => rowContact(contactsShown.get(id)), undefined, noticesLook),
    [notices, meetings, plans.inbox, newsSince, contactsShown, noticesLook])
  // What another list on screen shows is left out of the rows and counts only: opening it there still reads its notices
  // (`card.open` and `seeRecord` look in every row).
  const view = useMemo(() => (shownElsewhere ? inboxView(notices, meetings, plans.inbox, newsSince, id => rowContact(contactsShown.get(id)), shownElsewhere, noticesLook) : fullView),
    [fullView, notices, meetings, plans.inbox, newsSince, contactsShown, shownElsewhere, noticesLook])
  const available = !!companyId && notices.available

  // What this look shows: the chip's sections with the opened 新着 kept, narrowed to the kind, the first `limit` rows drawn.
  // 連絡 is the same list narrowed to 連絡・メール (the kind chip of that name stays in the whole inbox).
  const lookKind: InboxKind = place === 'contact' ? 'contact' : noticesOnly ? 'all' : kind
  // As 「お知らせ」 there is no あなた待ち chip: a look chosen under 連絡 shows 新着 here.
  const lookFilter: InboxFilter = noticesOnly && filter === 'waiting' ? 'new' : filter
  const sections = sectionsOf(view, lookFilter, lingering)
  const kindCount = kindCounts(sections)
  const rows = narrowed(sections, lookKind)
  const order = orderOf(rows)
  const drawn = paged(rows, limit)
  const totals = { waiting: rows.waiting.length, news: rows.news.filter(i => !i.seenHere).length, seen: rows.seen.length }
  const rowOf = (key: string) => [...rows.waiting, ...rows.news, ...rows.moving, ...rows.seen].find(i => i.key === key)
  // The card on screen: in the destination frame only while its tab is open (closed any way, the card is gone).
  const besideShown = destinations && !destinations.cardTab.open ? null : beside
  // A card row whose card is put away (［閉じる］, its tab closed) is no longer the one shown, in either frame (Codex review
  // of S2; owner 2026-11-29 for the classic frame): Enter on it opens it again, and a press answered after the card closed
  // opens no next card (`finishBeside` → `ended` sees no row shown).
  const shownRow = shownKey ? rowOf(shownKey) : undefined
  const shownNow = shownRow && besideCardOf(shownRow) && !besideShown ? null : shownKey
  // Esc from the card: as a tab it closes that tab (owner decision 2026-11-28, 11番); beside the list it goes back to the row.
  const work = useWorkThrough({ listKey: INBOX_WORK_KEY, shownId: shownNow, open: key => { const item = rowOf(key); if (item) openItem(item) },
    onBack: destinations ? () => closeBeside() : undefined })
  const besideNow = useLatestRef(besideShown)
  // The card's tab is open but the member selected another tab: a late answer must not bring the card's tab back.
  const cardAway = useLatestRef(!!destinations && destinations.cardTab.open && !destinations.cardTab.shown)
  /** The card opened or put away by the inbox itself; in the destination frame its tab opens or closes with it. */
  const putBeside = (next: Beside | null) => {
    setBeside(next)
    if (!destinations) return
    if (next) destinations.cardTab.show()
    else destinations.cardTab.close()
  }
  /** Put away by the inbox (［閉じる］, Esc in a tab): the plans are read again. */
  function closeBeside() { putBeside(null); setPlanReadKey(k => k + 1) }

  /** A new look (another chip or kind, the panel opened again): the opened 新着 go where they belong, 15 rows again. */
  const newLook = () => { setLingering(new Set()); setFreshHere(new Set()); setLimit(INBOX_PAGE) }
  // 「お知らせ」 drawn again (its tab chosen again, 受け箱 opened again): the rows seen last time are in 確認したもの now.
  const noticesShown = useCallback((element: HTMLDivElement | null) => { if (!element) { setLingering(new Set()); setFreshHere(new Set()) } }, [])
  // The undo line is about what was just pressed: gone once the panel closes or opens again.
  // Beside the list the card goes with the panel; as a tab it stays until that tab closes.
  if (wasShown !== shown) { setWasShown(shown); setStatus(null); newLook(); if (!destinations) setBeside(null); if (shown) { setPlanReadKey(k => k + 1); setContactsAgain(k => k + 1) } }
  // 受け箱 ⇄ 連絡 is another look, like another kind.
  if (wasPlace !== place) { setWasPlace(place); newLook() }

  /** Looked at: its notices read on the server (every PC agrees), a finished meeting's news on this PC. */
  const markRead = (ids: string[]) => {
    if (ids.length === 0 || !companyId) return
    void markNoticesRead(companyId, ids).then(r => { if (!r?.success) setError(r?.error || NOTICES_OFFLINE_TEXT) }, () => setError(NOTICES_OFFLINE_TEXT))
  }
  const seeRow = (item: InboxItem) => {
    markRead(item.unreadNoticeIds)
    if (item.meetingNews && item.meetingId) onMeetingSeen?.(item.meetingId)
  }
  /**
   * As 「お知らせ」 (memo 58, no ［確認した］ to press): a 新着 row on screen is seen — read on the server like opening it, kept
   * in its place with its dot until the next look. A stop is never seen by being shown (only ［済んだ］ or the server settling it).
   */
  const shownOnScreen = (item: InboxItem) => {
    if (!noticesOnly || item.stop || item.section !== 'new' || item.seenHere) return
    if (item.unreadNoticeIds.length === 0 && !item.meetingNews) return
    seeRow(item)
    setLingering(m => (m.has(item.key) ? m : new Set(m).add(item.key)))
    setFreshHere(m => (m.has(item.key) ? m : new Set(m).add(item.key)))
  }
  // Opening marks a 新着 row seen (as the bell did) and keeps it where it is; a stop of あなた待ち stays until ［済んだ］ or
  // the server settles it. A card opens beside the list; anything else where it lives (the middle, the settings).
  function openItem(item: InboxItem) {
    setError(null)
    setStatus(null)
    if (!item.stop) seeRow(item)
    if (item.section === 'new' && !item.seenHere) setLingering(m => new Set(m).add(item.key))
    setShownKey(item.key)
    // A row past the drawn ones (↓ from the last): drawn now, so the list can move the focus onto it at once.
    const needed = limitShowing(order, item.key, limit)
    if (needed > limit) flushSync(() => setLimit(needed))
    const card = besideCardOf(item)
    // Each opening reads a contact again (the card shows what is true now before anything is pressed).
    putBeside(card ? openBeside(card, { rowKey: item.key, title: item.title, readKey: `open${Date.now()}`, at: Math.max(0, order.indexOf(item.key)) }) : null)
    const a = item.action
    switch (a.kind) {
      case 'openRecord': onOpenRecord(a.recordId); break
      case 'openTasks': onOpenTasks(); break
      case 'openJobs': onOpenJobs(); break
      // Beside the list (`besideCardOf`): only the card's own buttons act.
      case 'openApprovalCard': case 'openMailDraft': case 'openBrowserPlan': case 'openContact': break
      case 'none': break
      // Every kind is handled here; a new one (never an approve or a send: model.ts) must be added on purpose.
      default: { const unhandled: never = a; return unhandled }
    }
  }

  // `card.open` (気づき's ［下書きを確かめて送る…］): the card where this frame shows the inbox's cards, as a row's would open.
  // A row of it in the list is the one shown, so working through goes on from there; else the card stands alone.
  useCommandHandler('card.open', ({ kind: cardKind, id }) => {
    const row = [...fullView.waiting, ...fullView.news].find(i => { const c = besideCardOf(i); return c?.kind === cardKind && c.id === id })
    if (row) { openItem(row); return }
    setError(null)
    setStatus(null)
    setShownKey(null)
    putBeside(openBeside({ kind: cardKind, id }, { rowKey: null, title: '', readKey: `open${Date.now()}`, at: 0 }))
    if (destinations) destinations.select(INBOX_DESTINATION.id)
  })

  if (!companyId || !available) return undefined

  /**
   * The one way every card beside the list (approval, mail, browser plan, 連絡) tells the list it was finished there
   * (`finishBeside`: the next row, or nothing in another company era than the card's).
   */
  const doneOf = (done: Beside) => (undo?: () => Promise<WorkUndoAnswer>) => finishBeside(done, undo, {
    ended: work.ended, show: work.show, current: () => besideNow.current, close: () => putBeside(null), readPlansAgain: () => setPlanReadKey(k => k + 1),
    away: () => cardAway.current,
  })
  // A row's own button (［AI に読ませる］, ［読まない］…) is the member acting on it: its news is seen too.
  const pressButton = (item: InboxItem, button: InboxRowButton) => {
    setError(null)
    if (!item.stop) markRead(item.unreadNoticeIds)
    button.run()
  }
  const allSeen = () => {
    setError(null)
    markRead(view.newsNoticeIds)
    for (const id of view.newsMeetingIds) onMeetingSeen?.(id)
  }
  const undo = async (item: InboxItem) => {
    if (!item.undo) return
    setError(null)
    setStatus(null)
    const u = item.undo
    const r = u.aiChange ? await undoNoticedAiChange(companyId, u.aiChange.pluginId, u.aiChange.operationId) : await undoNoticedChange(companyId, u.recordId, u.version)
    if (r?.success) {
      setUndone(s => new Set([...s, u.noticeId]))
      // Marked seen, the row goes to 「確認したもの」: this line says it was done (as the bell's row did).
      setStatus(`「${item.title}」を元に戻しました。`)
      markRead([u.noticeId])
    } else setError(r?.error ?? '元に戻せませんでした。そのあとに変わったかもしれません。')
  }
  const openSettings = async () => {
    setSettings({ kinds: null, error: null })
    // The member's role decides whether the owner / admin-only kinds are offered (not known → not offered).
    const [r, fullAccess] = await Promise.all([getNoticeSettings(companyId), hasFullAccessIn(companyId)])
    // Closed meanwhile: the answer must not open it again.
    setSettings(s => s && (r?.success ? { kinds: r.kinds, error: null, fullAccess } : { kinds: null, error: r?.error ?? '知らせの設定を読めませんでした。' }))
  }
  const switchKind = async (noticeKind: string, on: boolean) => {
    const put = (value: boolean, err: string | null) => setSettings(s => settingsAfterSwitch(s, noticeKind, value, err))
    put(on, null)
    const r = await setNoticeSetting(companyId, noticeKind, on)
    if (!r?.success) put(!on, r?.error ?? '変えられませんでした。')
  }
  const meetingButtons = (id: string) => meetings.find(m => m.id === id)?.actions ?? []
  const chooseFilter = (f: InboxFilter) => { setFilter(f); newLook() }
  const chooseKind = (k: InboxKind) => { setKind(k); newLook() }
  const card = besideShown
  const onDone = card && doneOf(card)
  const besideCard = card && onDone && (card.kind === 'approval'
    ? renderApprovalCard(card.id, () => onDone())
    : card.kind === 'browser'
    ? browserPlans?.renderCard(card.id, () => onDone())
    : card.kind === 'contact'
    ? <ContactCard key={card.id} companyId={companyId} contactId={card.id} store={contacts} readKey={card.readKey} writes={contactPorts?.writes} reads={contactPorts?.reads} nameOf={memberName}
        onOpenTask={id => { putBeside(null); onOpenRecord(id) }} onOpenRecord={id => { putBeside(null); onOpenRecord(id) }}
        onCheckDraft={id => setBeside({ ...card, kind: 'mail', id })} renderMessage={renderContactMessage} renderReply={renderContactReply}
        onFinished={u => onDone(u ?? undefined)} />
    : renderMailDraft(card.id, () => onDone()))
  const words = card ? BESIDE_WORDS[card.kind] : null
  // The card (owner decision 2026-11-28, 11番): 「3 / 11」, ［前の件］［次の件］ and ［閉じる］ over it — beside the list in the
  // classic panel, as the middle's tab in the destination frame (the same part either way).
  const besidePane = card && words && (
    <section aria-label={words.title} data-work-card={INBOX_WORK_KEY} data-inbox-beside={card.kind} tabIndex={-1} {...commandArea('list', INBOX_WORK_KEY)}
      className="flex min-h-0 min-w-0 flex-1 flex-col outline-none">
      <WorkThroughBar position={card.rowKey ? work.position : null} onStep={work.step} onClose={closeBeside} escCloses={!!destinations} />
      <p className="flex-shrink-0 px-3 pt-2 text-small text-text-muted">{words.note}</p>
      <div className="min-h-0 flex-1 overflow-auto px-3 pb-3 pt-2">{besideCard}</div>
    </section>
  )

  const dialog = settings && <NoticeSettingsDialog kinds={settings.kinds} error={settings.error} features={features} fullAccess={settings.fullAccess ?? null} onSwitch={(k, on) => { void switchKind(k, on) }} onClose={() => setSettings(null)} />
  const heading = noticesOnly
    // No 「すべて確認した」 (memo 58): what is shown is seen, so there is nothing to clear by hand.
    ? <InboxChips filter={lookFilter} seenCount={view.counts.seen} onFilter={chooseFilter} onSettings={() => { void openSettings() }} only={NOTICE_FILTERS} />
    : <InboxChips filter={filter} seenCount={view.counts.seen} onFilter={chooseFilter} onSettings={() => { void openSettings() }} />
  // The list itself, one copy for both frames: the kind chips (not under 連絡, which is one kind) and the rows.
  const listPane = <>
    {place === 'inbox' && !noticesOnly && showsKindChips(kind, sections) && <div className="flex-shrink-0 border-b border-[color:var(--color-border)] bg-bg"><KindChips kind={kind} counts={kindCount} onKind={chooseKind} /></div>}
    <div className="min-h-0 flex-1 overflow-auto">
      {place === 'inbox' && !noticesOnly && top?.(besideShown?.id ?? null)}
      <InboxList sections={drawn.sections} totals={totals} redCount={lookKind === 'all'} filter={lookFilter} plain={noticesOnly} elsewhere={view.counts.elsewhere} onOpenTasks={onOpenTasks}
        turnNotListed={view.turnNotListed} unreadNotListed={view.unreadNotListed}
        more={{ left: drawn.left, onMore: () => setLimit(l => l + INBOX_PAGE) }}
        work={{ listKey: INBOX_WORK_KEY, order, currentKey: card?.rowKey ?? null }} notice={<WorkThroughNotice listKey={INBOX_WORK_KEY} />}
        meetingButtons={meetingButtons} onOpen={item => work.show(item.key)} onSeen={item => { setError(null); seeRow(item) }} onButton={pressButton}
        onUndo={item => { void undo(item) }} undone={undone} onAllSeen={allSeen} meetingNote={meetingNote} error={error} status={status}
        empty={place === 'inbox' && !noticesOnly && !showsKindChips(kind, sections)}
        {...(noticesOnly ? { onShown: shownOnScreen, freshKeys: freshHere } : {})} />
    </div>
  </>
  const placeTitle = (place === 'contact' ? CONTACT_DESTINATION : INBOX_DESTINATION).title()
  // The destination frame's list column: the place's name, the chips (知らせの設定 with them), the list.
  const list = noticesOnly ? (
    // Inside the wider list's tab, which has the place's name: the chips and the rows only.
    <div ref={noticesShown} data-inbox-notices className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="flex-shrink-0 border-b border-[color:var(--color-border)] bg-bg px-3 py-1.5">{heading}</div>
      {listPane}
    </div>
  ) : (
    <section aria-label={placeTitle} data-inbox-place={place} className="flex h-full min-h-0 min-w-0 flex-1 flex-col">
      <div className="flex-shrink-0 border-b border-[color:var(--color-border)] bg-bg px-3 py-1.5">
        <h2 className="mb-1 text-small font-semibold text-text">{placeTitle}</h2>
        {heading}
      </div>
      {listPane}
    </section>
  )
  const show = () => destinations?.select(INBOX_DESTINATION.id)

  return {
    title: '受け箱',
    heading,
    body: (
      <div className="flex h-full min-h-0">
        <div className={`flex min-h-0 min-w-0 flex-col ${besidePane ? 'w-2/5 flex-shrink-0 border-r border-[color:var(--color-border)]' : 'flex-1'}`}>{listPane}</div>
        {besidePane}
      </div>
    ),
    dialog,
    titleBarButton: <InboxButton news={view.counts.news} waiting={view.counts.waiting} open={destinations ? ownPlace === INBOX_DESTINATION.id : shown} onToggle={destinations ? show : onToggle}
      decide={noticesLook ? decideCount ?? 0 : undefined} />,
    places: [
      // As 「お知らせ」 (the wider 受け箱 draws it beside its tab): a dot, never a number (memo 60).
      { destination: INBOX_DESTINATION, mark: noticesLook ? <NoticesDot news={view.counts.news} waiting={view.counts.waiting} /> : <InboxCounts news={view.counts.news} waiting={view.counts.waiting} />, render: () => (ownPlace === INBOX_DESTINATION.id ? list : null),
        top: destinations && asNotices ? () => top?.(besideShown?.id ?? null) : undefined },
      { destination: CONTACT_DESTINATION, render: () => (ownPlace === CONTACT_DESTINATION.id ? list : null) },
    ],
    list: ownPlace ? list : null,
    content: besidePane || null,
    contentTitle: words?.title ?? INBOX_DESTINATION.title(),
    closeContent: () => { setBeside(null); setPlanReadKey(k => k + 1) },
    seeRecord: recordId => {
      const row = [...fullView.waiting, ...fullView.news].find(i => i.key === `record:${recordId}` || i.key === `contact:${recordId}`)
      if (row && !row.stop) seeRow(row)
    },
    show,
  }
}
