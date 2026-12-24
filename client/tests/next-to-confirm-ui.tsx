/* eslint-disable react-refresh/only-export-components -- standalone preview page entry, never hot-reloaded as a module */
// Preview page for 「次に確かめるもの」 of a meeting (src/app/preparedNext.ts, NextToConfirm.tsx): the real やること list and
// the real meeting card, wired as AppShell does, with the real mail card. `?prepared=no|sent|unlinked`: no mail, one sent
// already, one waiting that is about something else. `?open=1`: the meeting's card is open (the notice's way in);
// `?inbox=1`: the question under the meeting's row of 受け箱.
// `?others=1`: another 案件 is near too (no ［つないで、お礼を送る］). `?send=fail|unknown|lost|lostunsent|slow`, `?marks=1`: how the mail goes, or
// stands. `?link=fail|taken|elsewhere`: the link refused, or made on another PC to this 案件 or another.
// `?file=1`: a PDF goes with it, its pages there once the spec says so (`window.givePages`: none, they cannot be shown).
// `?slowmail=1`: the mail's text is read only when the spec says so (`__next.mailRead`).
// `?review=1`: read by the AI, a long summary, 決めたことの案 and やることの案 on the card (as the real one opens).
// Fictional data only. `#log` lists what reached main; `?before=1` draws the card without it.
import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import '../src/i18n'
import '../src/index.css'
import { MeetingQuestion } from '../src/app/MeetingQuestion'
import { usePreparedNext } from '../src/app/preparedNext'
import { renderMeetingPanel } from '../src/app/meetingCard'
import { renderRecordBundleField } from '../src/app/recordBundleField'
import { PreparedMailCard } from '../src/features/chat/components/PreparedMailCard'
import { useMinutesSlots } from '../src/features/minutes/hooks/useMinutesSlots'
import { useNotices } from '../src/features/notifications/hooks/useNotices'
import { RecordCard } from '../src/features/records/components/RecordCard'
import { TaskListPanel } from '../src/features/tasks/components/TaskListPanel'
import { useAppStore } from '../src/stores/appStore'
import { coreTypeDefinitions } from '../../shared/core/core-types'
import type { RecordSummary } from '../../shared/types/records'
import type { OutboundMailView } from '../../shared/types/outbound-mail'
import type { NoticesState } from '../shared/notifications-app'
import { DEFAULT_FEATURES } from '../../shared/core/features'
import { recordDetailOf } from '../shared/record-details'
import { summaryView, waitsToBeSent, type RecordCardLink } from '../shared/record-views'
import type { TaskListItem } from '../shared/tasks'
import { emitter, installElectronAPI } from './ui/fixtures/electron-api'

const params = new URLSearchParams(location.search)
const CO = 'co-preview'
if (params.get('theme') === 'dark') document.documentElement.classList.add('dark')
useAppStore.setState({ currentCompany: { id: CO, name: 'プレビュー株式会社', rootPath: '/preview', departments: [], createdAt: new Date() } })
const defs = new Map(coreTypeDefinitions().map(d => [d.name, d]))
const MEETING = 'meeting-00cc31'
const DEAL = { id: 'deal-e00001', title: 'E社 研修導入' }
const MAIL = 'outbound_message-0123456789abcdef'
const rec = (id: string, type: string, title: string, state: string, fields: RecordSummary['fields'] = {}): RecordSummary =>
  ({ id, type, typeVersion: 1, title, summary: '', path: null, state, fields, version: 3, updatedAt: '2026-12-22T06:00:00.000Z' })
const meeting = rec(MEETING, 'meeting', 'E社 打ち合わせ', 'read', {
  meeting_at: '2026-12-22T14:00', attendees: '["u-abe","u-suzuki"]', assignee: 'u-abe',
  summary_text: `研修は2月から3回に分けて行う方向で合意。次回までに日程の候補と見積りを出す。${params.get('review') === '1' ? '対象は人事部と営業部の40名で、オンラインで1回2時間。講師はこちらの担当が務める。3月の第1週に始めたい希望だが、日程はまだ決まっていない。予算は確保済みで、決裁は部長が1月22日の部長会で行う。提案書と見積りは1月8日までに送り、お礼のメールも送る。先方は部長と人材開発の担当の2人が出席し、昨年の研修の感想と、今年の受講者から出ている要望も聞いた。' : ''}`,
  source_ref: JSON.stringify({ conference: 'c1', event: 'e1', docs: [{ kind: 'notes', id: 'notesDoc12345' }] }),
})
const OTHER = { id: 'deal-e00002', title: 'F社 新人研修' }
let linked: typeof DEAL | null = params.get('linked') === '1' ? DEAL : null
type MailState = 'draft' | 'sent' | 'unknown'
let mail: MailState | null = params.get('prepared') === 'no' ? null : (['sent', 'unknown'] as const).find(s => s === params.get('prepared')) ?? 'draft'
/** Rewritten by the AI meanwhile. */
let rewritten = false
const draft = (): OutboundMailView => ({
  ...(params.get('file') === '1' ? { attachments: [{ name: '研修のご案内.pdf', size: 51_000, sha256: 'c'.repeat(64), bytesDeleted: false }] } : {}),
  id: MAIL, state: mail ?? 'draft', version: 2, hash: `sha256:${(rewritten ? 'b2' : 'a1').repeat(32)}`, channel: 'email', interactionId: null, from: 'abe@acb.example', byMe: true,
  to: [{ ref: `r${'1'.repeat(24)}`, email: 'tamura@e-sha.example', name: '田村', source: 'calendar', firstTime: false }], cc: [],
  subject: '本日のお打ち合わせのお礼', body: `E社 田村様\n\n本日はお時間をいただき、ありがとうございました。\n研修の日程の候補とお見積りを、${rewritten ? '来週の月曜' : '今週中'}にお送りします。\n${params.get('marks') === '1' ? '（要確認：次回の日時）\n' : ''}\nよろしくお願いいたします。\n`,
  bodyDeleted: false, linkCount: 0, meetingId: MEETING, bundleId: null, sentAt: mail === 'sent' ? '2026-12-22T07:00:00Z' : null, providerMessageId: null,
  lastChangedBy: 'ai', updatedAt: '2026-12-22T06:30:00Z', awaitReply: { expected: false, defaultUntil: '2099-01-07', chosenUntil: null },
})
const mailRecord = () => rec(MAIL, 'outbound_message', '本日のお打ち合わせのお礼', mail ?? 'draft', { assignee: 'u-abe' })
/** What becomes of each send, the first first; then they go. */
const sends = [params.get('send')]
const log: string[] = []
let letMailBeRead = () => {}
const mailRead = new Promise<void>(resolve => { letMailBeRead = resolve })
const say = (line: string) => { log.push(line); document.getElementById('log')!.textContent = log.join('\n') }
const notices = emitter<{ companyId: string }>()
const waiting = (): NoticesState => ({
  available: true, notices: { available: true, unread: 0, items: [] },
  // As the server answers: a message is no `work`, so a prepared mail is never in あなたの番 (trial 12/24).
  myTurn: { total: 0, items: [] },
})
const row: TaskListItem = {
  id: MEETING, type: 'meeting', typeLabel: '会議', title: 'E社 打ち合わせ', turn: 'mine', state: 'read', stateLabel: null, version: 3, due: null, tags: [], personal: false, own: false,
  actingFor: null, bundle: null, finishedAt: null, waitingFor: `『${DEAL.title}』の会議ですか？`, needsBundle: true, suggestedBundle: DEAL,
}
const ITEMS = [row]
const NO_ITEMS: TaskListItem[] = []
const INBOX = params.get('inbox') === '1'

installElectronAPI({
  getNotificationsState: async () => waiting(),
  // `?slow=1`: the answer comes after the member may have gone elsewhere.
  refreshNotifications: async () => { if (params.get('slow') === '1') await new Promise(r => setTimeout(r, 600)); return waiting() },
  onNotificationsChanged: notices.subscribe,
  getMeetingCardState: async () => params.get('review') !== '1' ? { success: false, error: '' } : {
    success: true,
    meeting: { recordId: MEETING, title: meeting.title, version: 3, meetingAt: '2026-12-22T14:00', status: 'read', attendeeCount: 2, by: { memberId: 'u-abe', displayName: '阿部' }, byYou: true, series: false, autoSeries: false, made: { decisions: 2, proposals: 2 } },
    review: { meetingId: MEETING, meetingTitle: meeting.title, summary: null, decisions: ['研修は3回に分けて行う', '研修はオンラインで行う'].map((title, i) => ({ id: `decision-dec0000${i}`, title, state: 'unconfirmed', version: 1, may: { confirm: true, reject: true }, cannotRead: [] })) },
  },
  getMeetingFindings: async () => ({ success: true, findings: null }),
  getTaskProposals: async () => ({ success: true, readerId: 'u-abe', readerName: '阿部', proposals: ['日程の候補を出す', '見積りを送る'].map((title, i) => ({ id: `task-prop000${i}`, kind: 'task' as const, title, state: 'proposed' as const, version: 1, assignee: 'u-abe', assigneeName: '阿部', due: null, basis: null, addedBy: 'u-abe', addedByName: '阿部', similarTo: null, may: { adopt: true, dismiss: true, proposeAgain: false, keepApart: false } })) }),
  getMeetingBundleQuestion: async () => ({ success: true, title: meeting.title, canChoose: !linked, noBundle: false, suggested: linked ? null : { ...DEAL, ...(params.get('others') === '1' ? { others: true as const } : {}) }, ...(!linked && params.get('near') === '1' ? { likely: [DEAL, OTHER].map(d => ({ ...d, typeLabel: '案件' })) } : {}) }),
  getViewers: async () => ({ success: true, answer: { records: { [DEAL.id]: { kind: 'department', text: '営業部のみんな', count: 6 } }, files: {} } }),
  getBundleChoices: async () => ({ success: true, bundles: [DEAL, OTHER].map(d => ({ ...d, typeLabel: '案件' })) }),
  linkMinutesBundle: async (_c, id, bundleId, opts) => {
    say(`link ${id}=${bundleId}`)
    if (params.get('link') === 'fail') return { success: false, error: 'つなげませんでした。もう一度お試しください。' }
    if (params.get('link') === 'taken') { linked = DEAL; return { success: false, error: 'この会議は、もうつながっています。' } }
    if (params.get('link') === 'elsewhere' && opts?.onlyWhileUnlinked) { linked = OTHER; return { success: false, error: 'この会議は、もうつながっています。' } }
    linked = [DEAL, OTHER].find(d => d.id === bundleId) ?? DEAL
    return { success: true }
  },
  declineMinutesBundle: async (_c, id) => { say(`nobundle ${id}`); return { success: true } },
  getRecordCard: async (_c, id) => {
    // `?slowcard=1`: once linked, what is prepared is known only a moment later.
    if (linked && params.get('slowcard') === '1') await new Promise(r => setTimeout(r, 500))
    if (id !== MEETING) return { success: false, offline: false, error: '見られません' }
    const links: RecordCardLink[] = [
      ...(linked ? [{ label: 'まとまり', bundle: true as const, record: summaryView(rec(linked.id, 'deal', linked.title, 'open'), undefined) }] : []),
      ...(mail && params.get('prepared') !== 'unlinked' && (linked || params.get('slowcard') !== '1') ? [{ label: '会議', record: { ...summaryView(mailRecord(), defs.get('outbound_message')), ...(waitsToBeSent(mailRecord(), 'u-abe') ? { toSend: true as const } : {}) } }] : []),
    ]
    return { success: true, card: { record: summaryView(meeting, defs.get('meeting')), version: 3, detail: recordDetailOf(meeting, { 'u-abe': '阿部', 'u-suzuki': '鈴木' }, 'u-abe') ?? undefined,
      fields: [], links, history: [], viewers: { kind: 'people' as const, text: '2人が見られます', count: 2 } } }
  },
  readOutboundMailAttachmentPages: () => new Promise(resolve => { (window as unknown as { givePages: () => void }).givePages = () => resolve({ success: true, pages: null }) }),
  getOutboundMail: async () => { if (params.get('slowmail') === '1') await mailRead; return { success: true, draft: draft() } },
  sendOutboundMail: (async (_c: string, _id: string, hash: string) => {
    say(hash === draft().hash ? 'SEND' : 'SEND of another text')
    const how = sends.shift()
    if (how === 'slow') await new Promise(r => setTimeout(r, 1500))
    if (hash !== draft().hash) return { success: false, offline: false, code: 'CONTENT_CHANGED', error: '下書きが変わったので、送っていません。', draft: draft() }
    if (how === 'already') return { success: false, offline: false, code: 'ALREADY_SENT_FOR_SOURCE', error: 'この会議のお礼メールは鈴木さんが 12/22 15:30 に送りました。それでも送るときは、アプリを新しくしてから、理由をひとこと書いて送ってください。何も送っていません。',
      alreadySent: { messageId: 'outbound_message-other01', by: 'u-suzuki', byName: '鈴木', at: '2026-12-22T06:30:00.000Z', kind: 'meeting', message: 'この会議のお礼メールは鈴木さんが 12/22 15:30 に送りました' } }
    if (how === 'fail') return { success: false, offline: false, code: 'SEND_FAILED', error: 'Google が混み合っていて、送れませんでした。' }
    if (how === 'lost' || how === 'lostunsent') { if (how === 'lost') mail = 'sent'; return { success: false, offline: true, code: null, error: '会社のサーバーにつながりません。' } }
    mail = how === 'unknown' ? 'unknown' : 'sent'
    return { success: true, draft: draft(), ...(how === 'unknown' ? { outcome: 'unknown' } : {}) }
  }) as never,
})
;(window as unknown as { __next: unknown }).__next = {
  mailRead: () => letMailBeRead(),
  // The AI finishes the mail while the member is there; the server's あなた待ち says so.
  ready: () => { mail = 'draft'; notices.emit({ companyId: CO }) },
  sentElsewhere: () => { mail = 'sent' },
  rewrite: (told: boolean) => { rewritten = true; if (told) notices.emit({ companyId: CO }) },
}

function Preview() {
  const state = useNotices(CO)
  const [middle, setMiddle] = useState<string | null>(params.get('open') === '1' ? MEETING : null)
  const [answered, setAnswered] = useState(false)
  const next = usePreparedNext({ companyId: CO, notices: state, middle, openRecord: setMiddle })
  const items = answered ? NO_ITEMS : ITEMS
  const reload = () => setAnswered(linked !== null)
  const slots = useMinutesSlots({ companyId: CO, features: DEFAULT_FEATURES, taskItems: items, reloadTasks: reload, aiTurnItems: null, tasksShown: !INBOX, bundleWord: '案件',
    openRecord: setMiddle, recordsOn: true, showMeetingTable: () => {} })
  const rowQuestion = (id: string) => <MeetingQuestion key={id} companyId={CO} meetingId={id} word="案件" thanks={{ waiting: next.waiting, ...(middle === id ? {} : { openCard: () => setMiddle(id) }) }}
    onAnswered={title => { slots.questionAnswered(id, title); if (title !== null) next.show(id) }} />
  const data = { available: true, me: 'u-abe', members: [], items, dismissed: [] }
  return (
    <main className="flex h-screen bg-bg text-text">
      <aside style={{ width: 420 }} className="flex h-screen shrink-0 flex-col overflow-y-auto border-r border-border">
        {INBOX
          ? slots.inboxMeetings.map(m => <div key={m.id} data-testid="inbox-row">{m.title}{rowQuestion(m.id)}</div>)
          : <TaskListPanel companyId={CO} rootPath="/preview" list={{ data, reload } as never} aiTurns={null} activeRecordId={middle} onOpen={setMiddle} renderMeetingQuestion={rowQuestion} showCalendar={false} />}
        <button type="button" onClick={() => setMiddle('other')} className="mt-auto p-2 text-left text-caption">別のものを開く</button>
        <pre id="log" className="p-2 text-caption" />
      </aside>
      <section data-testid="middle" className="min-w-0 flex-1 overflow-y-auto">
        {middle === MEETING && <RecordCard key={slots.cardKey(middle)} companyId={CO} rootPath="/preview" recordId={middle}
          renderBundleField={f => renderRecordBundleField(CO, f, { type: 'deal', name: '案件', source: 'plugin' }, '営業部', reload, undefined,
            params.get('before') === '1' ? undefined : { waiting: next.waiting, reveal: next.reveal, renderPrepared: r => <PreparedMailCard key={r.id} companyId={CO} messageId={r.id} /> })}
          renderMeeting={(r, parts) => renderMeetingPanel(CO, r.id, { parts, members: [], onConsult: () => {}, onChanged: () => {} })} />}
        {middle !== null && middle !== MEETING && <p className="p-4">別のもの</p>}
      </section>
    </main>
  )
}

createRoot(document.getElementById('root')!).render(<Preview />)
