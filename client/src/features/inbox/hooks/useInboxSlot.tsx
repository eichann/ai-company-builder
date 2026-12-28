// The inbox's slot: the chips, the list worked through and the card it opens, and 「知らせの設定」 — the destination frame's
// two places with the card as a tab. Over
// ~300 lines on purpose: what opening a row does (read, kept in place, the card, the next after a card's press) is one
// sequence that reads the same state, and splitting it would pass that state around.
import { useCallback, useMemo, useState, type ReactNode } from 'react'
import { flushSync } from 'react-dom'
import { NOTICES_OFFLINE_TEXT, type MeetingNewsRow, type NoticesState } from '../../../../shared/notifications-app'
import { DEFAULT_FEATURES, type CompanyFeatures } from '../../../../../shared/core/features'
import { getNoticeSettings, markNoticesRead, refreshNotices, setNoticeSetting, undoNoticedAiChange, undoNoticedChange } from '../../notifications/api'
import { InboxChips, InboxList, KindChips, type InboxRowButton } from '../components/InboxList'
import { InboxButton, InboxCounts, NoticesDot } from '../components/InboxButton'
import { CONTACT_DESTINATION, CONTACT_RECORDS, INBOX_DESTINATION } from '../destinations'
import type { RecordSwitch } from '../../../../shared/record-switches'
import type { Destination } from '../../../shared/frame/destinations'
import { NoticeSettingsDialog } from '../components/NoticeSettingsDialog'
import { hasFullAccessIn, readContact, type ContactReads, type ContactWrites } from '../api'
import { useInboxBrowserPlans, type InboxBrowserPlanList, type InboxPlanStates } from './useInboxBrowserPlans'
import { pressableAnywhere, type BrowserWaitingCard } from '../../../../shared/browser-waiting-cards'
import { useContacts } from './useContacts'
import { ContactCard } from '../components/ContactCard'
import { CONTACT_ROW_READS, createContactStore, rowContact } from '../contactStore'
import { contactsToRead, inboxView, noticedRecordIds, settingsAfterSwitch, type InboxFilter, type InboxItem, type NoticeSettingsState } from '../model'
import { CONTACT_NAME, THING_NAMES } from '../../../../shared/thing-words'
import { besideCardOf, INBOX_PAGE, kindCounts, limitShowing, narrowed, orderOf, paged, sectionsOf, showsKindChips, type BesideCard, type InboxKind } from '../workModel'
import { useWorkThrough } from '../../../shared/hooks/useWorkThrough'
import { WorkThroughBar, WorkThroughNotice } from '../../../shared/ui/WorkThrough'
import { commandArea, useCommandHandler } from '../../../shared/commands/commands'
import type { WorkUndoAnswer } from '../../../shared/lib/workThrough'
import { finishBeside, INBOX_WORK_KEY, openBeside, type Beside } from '../besideDone'
import { useLatestRef } from '../../../shared/hooks/useLatestRef'
import { currentCompanyEra, inEra } from '../../../shared/lib/companyEra'
import { BROWSER_ACCESS_WORDS } from '../../../../shared/browser-access'
import { RUN_QUESTION_WORDS } from '../../../../shared/run-questions'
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
  /** The question a meeting row carries, with its answers (`MeetingNews.asks`). */
  meetingQuestion?: (meetingId: string) => ReactNode
  /** The company's 「使う機能」: 「知らせの設定」 lists no kind of a feature that is off. */
  features?: CompanyFeatures
  onOpenRecord: (recordId: string) => void
  /** A business plugin's screen at a record; false when this app has none for it (the record's card opens instead). */
  onOpenPluginScreen?: (pluginId: string, recordId: string) => boolean
  onOpenTasks: () => void
  onOpenJobs: () => void
  /**
   * The app's own cards (features/chat), composed by AppShell: the inbox only shows them beside its list. `onDone`: a
   * press on the card finished it there (approved, sent…), so the inbox goes on to the next row.
   */
  renderApprovalCard: (approvalId: string, onDone: () => void) => ReactNode
  /**
   * The member's jobs waiting for their 「受け取る」 (jobs feature, handed in like the approval card): the card stays open
   * after a press (several may wait), the member closes it.
   */
  renderJobAccept: (readKey: string) => ReactNode
  /** 「OK を省いている決まり」 (a digest's or a stop's row opens it); absent: the row opens nothing. */
  renderOkWaivers?: (onClose: () => void) => ReactNode
  renderMailDraft: (messageId: string, onDone: () => void) => ReactNode
  /** A 「サイトを使えるようにする」 request's card (features/browser-access), composed by AppShell. */
  renderBrowserAccess: (requestId: string, onDone: () => void) => ReactNode
  /** A question asked of the member (features/run-questions), composed by AppShell. */
  renderQuestion: (questionId: string) => ReactNode
  /** The member's own such request, decided: shows the consultation it was asked from; false = not known on this PC. */
  onOpenAskedBrowserAccess: (requestId: string) => Promise<boolean>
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
   * off on this PC (agent-browser.md "This PC's registration"). Absent = no plan row and nothing read. A row opens the plan's own card (`browser-plans`); only the card acts.
   */
  browserPlans?: {
    list: InboxBrowserPlanList; renderCard: (planId: string, onDone: () => void) => ReactNode; planStates: InboxPlanStates
    /** The write run cards on this PC that wait for the member now (main's memory, read live by AppShell): rows that open them. */
    waiting?: readonly BrowserWaitingCard[]
  }
  /** The first day (`INBOX_NEWS_SINCE`); only a preview on a fixed clock before it hands another. */
  newsSince?: string
  /** A member's name for 「連絡」1枚's 「田中さんが返します」 (the task list's names, through AppShell); absent = 「ほかの人」. */
  memberName?: (memberId: string) => string | null
  /** 「連絡」1枚's ports (a preview hands fakes); absent = the main process. */
  contactPorts?: { reads?: ContactReads; writes?: ContactWrites }
  /**
   * The destination frame (UX stage 5 S2): the inbox is two places of the strip (受け箱 and 連絡, `destinations.ts`) and a
   * row's card opens as one tab in the middle.
   */
  destinations: InboxDestinations
  /**
   * Drawn at the top of 受け箱's list (気づき, composed by AppShell): told the id of the card shown now (a
   * draft, an approval, a 連絡), whose matter is being dealt with. Absent = nothing above the list.
   */
  top?: (shownCardId: string | null) => ReactNode
  /**
   * Records another list on screen already shows (the new 受け箱's 決めること, handed in by AppShell): their rows are left out
   * of this list and its counts (`inboxView`'s `shownElsewhere`). Absent: every row, as before.
   */
  shownElsewhere?: ReadonlySet<string>
  /**
   * 受け箱's list is drawn as the 「お知らせ」 of a wider 受け箱 (the new 受け箱, handed in by AppShell while it is on): no heading of its own, no あなた待ち heading or 案2 line (what waits for a decision is the other
   * list's), 新着 ⇄ 確認したもの and 知らせの設定 only, no kind chips, and `top` handed out apart (`InboxPlace.top`) so the wider
   * list draws it once above its tabs. 連絡 stays as it is. Absent: today's 受け箱.
   */
  asNotices?: boolean
  /**
   * With `asNotices`: the wider 受け箱's one count (決めること's, memo 60) — the title bar's ［受け箱］ shows it instead of 新着
   * and あなた待ち, so the title bar, the strip and the 決めること tab say the same number; 「お知らせ」 has a dot only.
   */
  decideCount?: number
  /** What the member sees of each kind of record (「画面に出す物」, the screen's answer): 連絡 has no tab while it shows none of its kinds. */
  shows?: (which: RecordSwitch) => boolean
}

/** What the destination frame tells the inbox and lets it do. */
export interface InboxDestinations {
  /**
   * The place on screen (any destination's id), told whether each of the inbox's places has a tab now: a remembered place
   * that has none (やること turned off, 連絡 with nothing to show) opens the first that has, which may be 受け箱.
   */
  chosen: (inboxPlaces: ReadonlyArray<{ destination: Destination; visible: boolean }>) => string | null
  /** The list column is on screen (the member did not hide it). */
  listShown: boolean
  /** Choose a place (the title bar's ［受け箱］, ⌘J). */
  select: (id: string) => void
  /** The member opened that place themselves (⌘J, the title bar's button), not a card that comes with it. */
  open: (id: string) => void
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
  /** Whether it has a tab (連絡: while the member sees any of its kinds). */
  visible: boolean
  /** The list column; nothing while another place is chosen (one list on screen publishes the order ↑ ↓ go over). */
  render: () => ReactNode
  /** With `asNotices`: what is drawn at the top of 受け箱 (気づき, とまり), for the wider list to draw once. */
  top?: () => ReactNode
}

/** What the slot hands AppShell: the destination frame's parts, from one look. */
export interface InboxSlot {
  dialog: ReactNode
  titleBarButton: ReactNode
  /** The two places, the list column of the one chosen, and the card for the middle's tab. */
  places: InboxPlace[]
  list: ReactNode
  content: ReactNode
  /** The card's kind (承認のお願い, 連絡…): the tab's name. */
  contentTitle: string
  /** The card's tab was closed from outside the inbox (its ×): the card goes. */
  closeContent: () => void
  /** Show the inbox: choose its place. */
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
  mail: { title: THING_NAMES.outbound, note: '一覧からは送れません。宛先と中身を確かめてから送ってください。' },
  job: { title: '自動の仕事を引き受けてください', note: '内容を確かめて［引き受ける］を押してください。引き受けるまで動きません。' },
  browserAccess: { title: BROWSER_ACCESS_WORDS.label, note: '一覧からは決められません。どのサイトを何に使うかを、カードで確かめてから押してください。' },
  question: { title: RUN_QUESTION_WORDS.label, note: RUN_QUESTION_WORDS.besideNote },
}

const NO_MEETINGS: readonly MeetingNewsRow[] = []
const showsEvery = (): boolean => true
/** The chips of 受け箱 as the new 受け箱's 「お知らせ」 (`asNotices`). */
const NOTICE_FILTERS: readonly InboxFilter[] = ['new', 'seen']

/**
 * The inbox (受け箱・連絡) as two places — the chips, the list worked through (↑ ↓ Enter Esc, 15 rows first), the card a
 * row opens as a tab, 「知らせの設定」 — and the title bar's ［受け箱］. Nothing while the company's records are off and it
 * has no notices (no place, no button, ⌘J declined: never an empty frame). The chosen chip lives here, so moving between
 * the places keeps it.
 */
export function useInboxSlot({ companyId, notices, meetings = NO_MEETINGS, onMeetingSeen, meetingNote, meetingQuestion, features = DEFAULT_FEATURES, onOpenRecord, onOpenPluginScreen, onOpenTasks, onOpenJobs, renderApprovalCard, renderJobAccept, renderOkWaivers, renderMailDraft, renderBrowserAccess, renderQuestion, onOpenAskedBrowserAccess, renderContactMessage, renderContactReply, browserPlans, newsSince, memberName, contactPorts, destinations, top, shownElsewhere, asNotices = false, decideCount, shows = showsEvery }: InboxSlotInput):
  InboxSlot | undefined {
  // Which of the inbox's places is on screen (none: another destination), and whether its list shows.
  const available = !!companyId && notices.available
  const contactShown = available && CONTACT_RECORDS.some(shows)
  const onScreen = destinations.chosen([{ destination: INBOX_DESTINATION, visible: available }, { destination: CONTACT_DESTINATION, visible: contactShown }])
  const ownPlace = onScreen === INBOX_DESTINATION.id || onScreen === CONTACT_DESTINATION.id ? onScreen : null
  const place: 'inbox' | 'contact' = ownPlace === CONTACT_DESTINATION.id ? 'contact' : 'inbox'
  const shown = ownPlace !== null && destinations.listShown
  // 受け箱 drawn as the new 受け箱's 「お知らせ」 (連絡 never is).
  const noticesOnly = asNotices && place === 'inbox'
  // The new 受け箱 is on (either place): no due coming up, and what the server settled is looked at (memo 58–59).
  const noticesLook = asNotices
  const [filter, setFilter] = useState<InboxFilter>('new')
  const [kind, setKind] = useState<InboxKind>('all')
  const [limit, setLimit] = useState(INBOX_PAGE)
  // 新着 opened in this look, kept in their place until the chips change or the place is chosen again (decision 11番-3).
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
  const [okWaiversOpen, setOkWaiversOpen] = useState(false)
  const [wasShown, setWasShown] = useState(shown)
  const [wasPlace, setWasPlace] = useState(place)
  // The plans are read again when the inbox is shown and when a card closes (approved or run there, or elsewhere).
  const [planReadKey, setPlanReadKey] = useState(0)
  const plans = useInboxBrowserPlans(companyId, browserPlans?.list, planReadKey, browserPlans?.planStates)
  const waitingCards = browserPlans?.waiting
  const browserInbox = useMemo(() => {
    const cards = pressableAnywhere(waitingCards ?? [])
    return cards.length > 0 ? { ...plans.inbox, cards } : plans.inbox
  }, [plans.inbox, waitingCards])
  // 「連絡」1枚: the contacts the notices name, read into one store the rows and the card share (memory only).
  const contactReads = contactPorts?.reads
  // A contact gone (not the member's to read now): the notices on screen were read before that, so main reads them again;
  // what that read still names is the server's to show.
  const [contacts] = useState(() => createContactStore((c, id) => readContact(c, id, contactReads), undefined,
    async c => { const again = await refreshNotices(c); return again.available ? noticedRecordIds(again) : null }))
  // A contact not read (offline) is asked again only when the PC is back online or the inbox is shown again (never on a timer).
  const [contactsAgain, setContactsAgain] = useState(0)
  useEventListener(window, 'online', () => setContactsAgain(k => k + 1))
  const contactsShown = useContacts(contacts, companyId, useMemo(() => contactsToRead(notices, CONTACT_ROW_READS), [notices]), contactsAgain)
  // Rebuilt from every answer main hands over (nothing of its own is kept but the contacts' last answers).
  const fullView = useMemo(() => inboxView(notices, meetings, browserInbox, newsSince, id => rowContact(contactsShown.get(id)), undefined, noticesLook),
    [notices, meetings, browserInbox, newsSince, contactsShown, noticesLook])
  // What another list on screen shows is left out of the rows and counts only: opening it there still reads its notices
  // (`card.open` and `seeRecord` look in every row).
  const view = useMemo(() => (shownElsewhere ? inboxView(notices, meetings, browserInbox, newsSince, id => rowContact(contactsShown.get(id)), shownElsewhere, noticesLook) : fullView),
    [fullView, notices, meetings, browserInbox, newsSince, contactsShown, shownElsewhere, noticesLook])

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
  // The card on screen: only while its tab is open (closed any way, the card is gone).
  const besideShown = !destinations.cardTab.open ? null : beside
  // A card row whose card is put away (［閉じる］, its tab closed) is no longer the one shown (Codex review of S2): Enter on it opens it again, and a press answered after the card closed
  // opens no next card (`finishBeside` → `ended` sees no row shown).
  const shownRow = shownKey ? rowOf(shownKey) : undefined
  const shownNow = shownRow && besideCardOf(shownRow) && !besideShown ? null : shownKey
  // Esc from the card closes its tab (owner decision 2026-11-28, 11番).
  const work = useWorkThrough({ listKey: INBOX_WORK_KEY, shownId: shownNow, open: key => { const item = rowOf(key); if (item) openItem(item) },
    onBack: () => closeBeside() })
  const besideNow = useLatestRef(besideShown)
  // The card's tab is open but the member selected another tab: a late answer must not bring the card's tab back.
  const cardAway = useLatestRef(destinations.cardTab.open && !destinations.cardTab.shown)
  /** The card opened or put away by the inbox itself: its tab opens or closes with it. */
  const putBeside = (next: Beside | null) => {
    setBeside(next)
    if (next) destinations.cardTab.show()
    else destinations.cardTab.close()
  }
  /** Put away by the inbox (［閉じる］, Esc in a tab): the plans are read again. */
  function closeBeside() { putBeside(null); setPlanReadKey(k => k + 1) }

  /** A new look (another chip or kind, the inbox shown again): the opened 新着 go where they belong, 15 rows again. */
  const newLook = () => { setLingering(new Set()); setFreshHere(new Set()); setLimit(INBOX_PAGE) }
  // 「お知らせ」 drawn again (its tab chosen again, 受け箱 opened again): the rows seen last time are in 確認したもの now.
  const noticesShown = useCallback((element: HTMLDivElement | null) => { if (!element) { setLingering(new Set()); setFreshHere(new Set()) } }, [])
  // The undo line is about what was just pressed: gone once the inbox is left or shown again.
  // The card is a tab: it stays until that tab closes.
  if (wasShown !== shown) { setWasShown(shown); setStatus(null); newLook(); if (shown) { setPlanReadKey(k => k + 1); setContactsAgain(k => k + 1) } }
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
      case 'openPluginScreen': if (!onOpenPluginScreen?.(a.pluginId, a.recordId)) onOpenRecord(a.recordId); break
      case 'openTasks': onOpenTasks(); break
      case 'openJobs': onOpenJobs(); break
      case 'openOkWaivers': setOkWaiversOpen(true); break
      // Beside the list (`besideCardOf`): only the card's own buttons act.
      case 'openApprovalCard': case 'openMailDraft': case 'openBrowserPlan': case 'openContact': case 'openJobAccept': case 'openBrowserAccess': case 'openQuestion': break
      case 'openAskedBrowserAccess': {
        // Asked on another PC: how it ended, on its card (unless the company on screen changed meanwhile).
        const era = currentCompanyEra()
        void onOpenAskedBrowserAccess(a.requestId).then(opened => {
          if (!opened && inEra(era)) putBeside(openBeside({ kind: 'browserAccess', id: a.requestId }, { rowKey: item.key, title: item.title, readKey: `open${Date.now()}`, at: Math.max(0, order.indexOf(item.key)) }))
        })
        break
      }
      case 'none': break
      // Every kind is handled here; a new one (never an approve or a send: model.ts) must be added on purpose.
      default: { const unhandled: never = a; return unhandled }
    }
  }

  // `card.open` (気づき's ［下書きを確かめて送る…］): the card as the middle's tab, as a row's would open.
  // A row of it in the list is the one shown, so working through goes on from there; else the card stands alone.
  useCommandHandler('card.open', ({ kind: cardKind, id }) => {
    const row = [...fullView.waiting, ...fullView.news].find(i => { const c = besideCardOf(i); return c?.kind === cardKind && c.id === id })
    if (row) { openItem(row); return }
    setError(null)
    setStatus(null)
    setShownKey(null)
    putBeside(openBeside({ kind: cardKind, id }, { rowKey: null, title: '', readKey: `open${Date.now()}`, at: 0 }))
    destinations.select(INBOX_DESTINATION.id)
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
    : card.kind === 'job'
    ? renderJobAccept(card.readKey)
    : card.kind === 'browserAccess'
    ? renderBrowserAccess(card.id, () => onDone())
    : card.kind === 'question'
    ? renderQuestion(card.id)
    : card.kind === 'browser'
    ? browserPlans?.renderCard(card.id, () => onDone())
    : card.kind === 'contact'
    ? <ContactCard key={card.id} companyId={companyId} contactId={card.id} store={contacts} readKey={card.readKey} writes={contactPorts?.writes} reads={contactPorts?.reads} nameOf={memberName}
        onOpenTask={id => { putBeside(null); onOpenRecord(id) }} onOpenRecord={id => { putBeside(null); onOpenRecord(id) }}
        onCheckDraft={id => setBeside({ ...card, kind: 'mail', id })} renderMessage={renderContactMessage} renderReply={renderContactReply}
        onFinished={u => onDone(u ?? undefined)} />
    : renderMailDraft(card.id, () => onDone()))
  const words = card ? BESIDE_WORDS[card.kind] : null
  // The card (owner decision 2026-11-28, 11番): 「3 / 11」, ［前の件］［次の件］ and ［閉じる］ over it, as the middle's tab.
  const besidePane = card && words && (
    <section aria-label={words.title} data-work-card={INBOX_WORK_KEY} data-inbox-beside={card.kind} tabIndex={-1} {...commandArea('list', INBOX_WORK_KEY)}
      className="flex min-h-0 min-w-0 flex-1 flex-col outline-none">
      <WorkThroughBar position={card.rowKey ? work.position : null} onStep={work.step} onClose={closeBeside} escCloses />
      <p className="flex-shrink-0 px-3 pt-2 text-small text-text-muted">{words.note}</p>
      <div className="min-h-0 flex-1 overflow-auto px-3 pb-3 pt-2">{besideCard}</div>
    </section>
  )

  const dialog = okWaiversOpen && renderOkWaivers ? renderOkWaivers(() => setOkWaiversOpen(false)) : settings && <NoticeSettingsDialog kinds={settings.kinds} error={settings.error} features={features} fullAccess={settings.fullAccess ?? null} onSwitch={(k, on) => { void switchKind(k, on) }} onClose={() => setSettings(null)}
    {...(renderOkWaivers ? { onOkWaivers: () => { setSettings(null); setOkWaiversOpen(true) } } : {})} />
  const heading = noticesOnly
    // No 「すべて確認した」 (memo 58): what is shown is seen, so there is nothing to clear by hand.
    ? <InboxChips filter={lookFilter} seenCount={view.counts.seen} onFilter={chooseFilter} onSettings={() => { void openSettings() }} only={NOTICE_FILTERS} />
    : <InboxChips filter={filter} seenCount={view.counts.seen} onFilter={chooseFilter} onSettings={() => { void openSettings() }} />
  // The list itself: the kind chips (not under 連絡, which is one kind) and the rows.
  const listPane = <>
    {place === 'inbox' && !noticesOnly && showsKindChips(kind, sections) && <div className="flex-shrink-0 border-b border-[color:var(--color-border)] bg-bg"><KindChips kind={kind} counts={kindCount} onKind={chooseKind} /></div>}
    <div className="min-h-0 flex-1 overflow-auto">
      {place === 'inbox' && !noticesOnly && top?.(besideShown?.id ?? null)}
      <InboxList sections={drawn.sections} totals={totals} redCount={lookKind === 'all'} filter={lookFilter} plain={noticesOnly} elsewhere={view.counts.elsewhere} onOpenTasks={onOpenTasks}
        turnNotListed={view.turnNotListed} unreadNotListed={view.unreadNotListed}
        more={{ left: drawn.left, onMore: () => setLimit(l => l + INBOX_PAGE) }}
        work={{ listKey: INBOX_WORK_KEY, order, currentKey: card?.rowKey ?? null }} notice={<WorkThroughNotice listKey={INBOX_WORK_KEY} />}
        meetingButtons={meetingButtons} meetingQuestion={meetingQuestion} onOpen={item => work.show(item.key)} onSeen={item => { setError(null); seeRow(item) }} onButton={pressButton}
        onUndo={item => { void undo(item) }} undone={undone} onAllSeen={allSeen} meetingNote={meetingNote} error={error} status={status}
        empty={place === 'inbox' && !noticesOnly && !showsKindChips(kind, sections)}
        {...(noticesOnly ? { onShown: shownOnScreen, freshKeys: freshHere } : {})} />
    </div>
  </>
  const placeTitle = (place === 'contact' ? CONTACT_DESTINATION : INBOX_DESTINATION).title()
  // The list column: the place's name, the chips (知らせの設定 with them), the list.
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
  const show = () => destinations.open(INBOX_DESTINATION.id)

  return {
    dialog,
    titleBarButton: <InboxButton news={view.counts.news} waiting={view.counts.waiting} open={ownPlace === INBOX_DESTINATION.id} onToggle={show}
      decide={noticesLook ? decideCount ?? 0 : undefined} />,
    places: [
      // As 「お知らせ」 (the wider 受け箱 draws it beside its tab): a dot, never a number (memo 60).
      { destination: INBOX_DESTINATION, mark: noticesLook ? <NoticesDot news={view.counts.news} waiting={view.counts.waiting} /> : <InboxCounts news={view.counts.news} waiting={view.counts.waiting} />, visible: true, render: () => (ownPlace === INBOX_DESTINATION.id ? list : null),
        top: asNotices ? () => top?.(besideShown?.id ?? null) : undefined },
      { destination: CONTACT_DESTINATION, visible: contactShown, render: () => (ownPlace === CONTACT_DESTINATION.id ? list : null) },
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
