/* eslint-disable react-refresh/only-export-components -- standalone preview page entry, never hot-reloaded as a module */
// Preview page for 「確かめて送る」 (src/features/chat/components/PreparedSetCard.tsx): what an AI run prepared while nobody
// was there — a change to a deal in HubSpot and a thank-you mail — and the one press. The fake main answers as the server
// does and writes what each press carried into `#pressed` (one JSON line per press), so the spec checks what was sent.
// `?case=…`:
//   (none)     the press sends both: each slot reads back 送りました
//   drift      the mail's own hash is not the one the set holds (it changed after the set was read): never pressable
//   changed    the server answers `changed` to the first press: read again, not pressed again by itself
//   lost       the press's answer never arrives: 届いたか分かりません, read again; the second read says what went
//   waiting    the change waits for someone else's OK; the mail waits for it (nothing goes)
//   many       the change has many fields: all of them shown, none folded
//   refused    the mail is refused at its send (its document changed): the press stops; read back, the mail is ready again
//              and still says why it did not go
//   consent    the mail is a Slack reply whose permission is missing
//   off        … whose permission the member turned off
//   marked     the mail still holds 「（要確認：日程）」: not pressable here, sent to the mail's own card
//   chatstart  the mail is a first Slack message to one colleague: sent with the set, naming them; `chatnoone`: nobody
//              readable in it, so not pressable
//   similar    the change would make a new record like existing ones: not pressable here, sent to the request's own card
//   allwait    both slots wait for someone else's OK: no button that would do nothing
//   awaitpast  … for a day already past: sent from the mail's own card, after what is above it
//   await      the AI marked the mail to await a reply: said on the card, and the press carries the day
//   unknown    the mail's outcome is not known; ［届いていなかった］ reads the set again
//   writefail  the outside refused the change: it did not go (read back as unknown here, as an older server would), the
//              mail after it is held — nothing left to press
//   overtaken  the member changed the same fields themselves since: not sent, nothing left to do; the slot is empty after
//   leftover   … but some of the change's fields are still to be decided: named, never done
//   (any)      `window.__recordsChanged()` sends the app's records:changed signal; `#mail-reads` counts the mail's reads
//   noanswer   the set's read fails on the way (the call rejects): nothing is shown, and nothing breaks
//   pressing   a press is out elsewhere when the card opens; it ends, and ［読み直す］ shows what went
//   over       everything of it went before the card opened: nothing is shown
//   broken     the request was taken back and the mail sent by hand (the set no longer whole): nothing is shown
//   file       a proposal is attached: its pages (three) are shown in the card; the press waits for them (`window.givePages()`)
//   nofile     … its pages cannot be shown: ［開いて確かめる］ only, as before
//   otherfile  … what was read is not that file: nothing shown, no press; ［読み直す］ reads it again, and it is
//   homework   … and 案 of the meeting are offered beside it; the press adds the ticked ones, one of them refused
//   nomail     the run prepared no mail (an optional slot left empty): said plainly, only the change is pressed
//   (any)      ［…のカードを開く］ writes the card it opened into `#opened` (`card.open`)
//   correct    ［AI に直してもらう］: `window.server` is the runner and the server — `start()` answers the runner's claim,
//              `end(left)` ends the correction, `break()` leaves it halfway, `givenBack()` started on the server and could
//              not go on here, `refuse(words)` refuses the start; `halted`: one left halfway elsewhere (no words here)
//   `about=1`  (with `points`) the record's look is known and its meeting is read (`nomeeting`: it is not; `two`: the mail
//              names another meeting): what the card says it is of
// `?theme=dark` for dark mode. Fictional data only.
import { createRoot } from 'react-dom/client'
import '../src/i18n'
import '../src/index.css'
import { PreparedSetCard } from '../src/features/chat/components/PreparedSetCard'
import { publishConsultationStatus } from '../src/features/chat/consultationStatusStore'
import { correctionAsks, correctionClaimed, correctionEnded } from '../src/features/chat/correctionAsks'
import { useAppStore } from '../src/stores/appStore'
import type { ApprovalView } from '../../shared/types/approvals'
import type { OutboundMailView } from '../../shared/types/outbound-mail'
import type { PreparedSetView } from '../../shared/types/prepared-press'
import type { PreparedPressInput, PreparedPressResult } from '../shared/tasks'
import { installElectronAPI } from './ui/fixtures/electron-api'
import type { RecordCardResult } from '../shared/record-views'
import type { StepDeliverablesView } from '../shared/step-deliverables'
import { RecordPrepared } from '../src/app/RecordPrepared'
import { commands } from '../src/shared/commands/commands'

const params = new URLSearchParams(location.search)
if (params.get('theme') === 'dark') document.documentElement.classList.add('dark')
const CASE = params.get('case') ?? ''
useAppStore.setState({ currentCompany: { id: 'co-preview', name: 'プレビュー株式会社', rootPath: '/preview', departments: [], createdAt: new Date() } })

const H = (c: string) => `sha256:${c.repeat(64)}`
const SET_HASH = H('5')
const many = CASE === 'many'
/** The record's page part (RecordPrepared) with the AI's preparation: of this set (`own`, `slow`, `none`), of another (`other`), or not read (`unread` once). */
const POINTS = params.get('points')
/** `?page=draft|unknown|sent|others|first`: the message's own page part instead, the message in that state (`others`: someone else's; `first`: something in its set comes before it). */
const PAGE = params.get('page')
let pointsRead = 0
const HOMEWORK = CASE === 'homework' || params.has('homework')
const FILE = ['homework', 'file', 'nofile', 'otherfile'].includes(CASE)
const PROPOSAL = 'e'.repeat(64)
/** A page as main draws it (a picture; here a made-up one). */
const pageOf = (n: number, title: string, lines: string[]) => ({ width: 1280, height: 720, src: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1280 720" font-family="sans-serif"><rect width="1280" height="720" fill="#fff"/><rect width="24" height="720" fill="#1d4f91"/><text x="90" y="150" font-size="54" font-weight="700">${title}</text>${lines.map((l, i) => `<text x="90" y="${260 + i * 70}" font-size="34" fill="#333">${l}</text>`).join('')}<text x="1180" y="680" font-size="24" fill="#777">${n}</text></svg>`)}` })
const PAGES = [
  pageOf(1, '研修のご提案', ['架空商事株式会社 御中', 'みほん株式会社']),
  pageOf(2, '進め方', ['月2回・オンライン（想定）', '全6回、1回90分（想定）', '開始：2月（想定）']),
  pageOf(3, 'お見積り', ['合計 1,500,000円（税別）', '打ち合わせで伺った金額です']),
]
let pagesRead = 0
const given = new Promise<void>(resolve => { (window as unknown as { givePages: () => void }).givePages = resolve })
const approval: ApprovalView = {
  id: 'approval-preview0101', state: 'pending', recordVersion: 1, pluginId: 'sample-crm', operation: 'update_deal',
  operationLabel: '案件の欄を書き換える', systemLabel: 'サンプルCRM', recordId: 'deal-preview01', recordTitle: '研修導入（架空商事）',
  changes: [
    { field: 'amount', label: '金額', before: 1200000, after: 1500000, beforeShown: '1,200,000円', afterShown: '1,500,000円', changePercent: 25, mark: 'money', diffShown: '+300,000円' },
    ...(many ? ['担当', '次の打ち合わせ', 'メモ', '確度', '導入時期', '人数'].map((label, i) => ({ field: `f${i}`, label, before: 'まえ', after: 'あと', beforeShown: 'まえ', afterShown: `あと${i}` })) : []),
  ],
  // `many`: the money first and the rest folded, as the approval card draws it.
  ...(many ? { glance: { reasons: [], rulesChanged: false, steady: [] } } : {}),
  create: null, similar: null, precedents: { total: 0, items: [] }, proposedReason: '商談で金額が決まったため',
  basis: { meetingId: 'meeting-preview01', meetingTitle: '研修導入のお打ち合わせ', quote: params.has('nobasis') ? null : params.has('longquote') ? '金額は 150 万円で進めることになりました。月2回の研修を、半年のあいだ続けることを前提にした金額で、会場の費用は別に見積もることも、その場で確かめています' : '金額は 150 万円で進めることになりました' },
  materials: params.has('nobasis') ? [] : [{ kind: 'meeting', recordId: 'meeting-preview01', title: '研修導入のお打ち合わせ', version: 3 }],
  requestedBy: 'u-sato', requestedByAi: true, approver: 'u-sato', approverRule: 'requester', approverRuleLabel: '頼んだ人',
  ...(CASE === 'similar' ? { create: { title: '架空商事 研修', fields: [] }, similar: { items: [{ recordId: 'deal-preview02', title: '架空商事 研修（昨年）' }], typeLabel: '案件', outside: 'checked' } } : {}),
  // `attached`: a meeting's note with a long text goes with the mail (`&body=0`: as a server that names only its title answers).
  ...(CASE === 'attached' ? { operation: 'log_meeting', operationLabel: '商談の記録を残す', changes: [], create: { title: '見本商事との打ち合わせ', fields: params.get('body') === '0' ? [] : [{ label: '日時', shown: '2026年12月1日 10:00' }, { label: '本文', shown: ['導入は来月から。対象は営業部の 20 人。', '値引きは 30% で合意。', ...Array.from({ length: 12 }, (_, i) => `確かめること ${i + 1}：研修の日程と会場、参加する人の名簿をいつまでにもらうか。`)].join('\n') }] } } : {}),
  hash: H('a'), version: 1, createdAt: '2026-12-24T01:00:00.000Z', viewerMayApprove: true, viewerIsRequester: true, outcome: null,
} as unknown as ApprovalView
const draft: OutboundMailView = {
  id: 'outbound_message-0123456789abcdef', state: 'draft', version: 1, hash: H('b'), channel: CASE.startsWith('chat') ? 'slack' : 'email', interactionId: null, from: 'sato@div.example', byMe: true,
  to: CASE === 'chatnoone' ? [] : [CASE === 'chatstart' ? { ref: `r${'7'.repeat(24)}`, email: 'moriya@div.example', name: '森谷 舞', source: 'member', firstTime: false } : { ref: `r${'1'.repeat(24)}`, email: 'yamada@kakuu.example', name: '山田 太郎', source: 'calendar', firstTime: false }], cc: [],
  subject: CASE.startsWith('chat') ? '' : '本日はありがとうございました', body: CASE.startsWith('chat') ? '架空商事の契約書の申請が、承認待ちになっています。木曜までに確認をお願いできますか。' : `山田様\n\n本日はありがとうございました。\nお見積りは 1,500,000 円で進めます。\n${CASE === 'marked' ? '次回は（要確認：日程）に伺います。\n' : ''}`,
  bodyDeleted: false, linkCount: 0, meetingId: params.has('two') ? 'meeting-preview02' : null, bundleId: null, sentAt: null, providerMessageId: null,
  lastChangedBy: 'ai', updatedAt: '2026-12-24T01:00:00Z', awaitReply: CASE.startsWith('await') ? { expected: true, defaultUntil: CASE === 'awaitpast' ? '2020-01-07' : '2099-01-07', chosenUntil: null } : null,
  basis: { lookedUp: true, sources: [], unconfirmed: POINTS && !params.has('unconfirmed') ? [] : FILE ? ['研修は月2回、オンラインと想定しました', '開始の時期（2月と想定しました）'] : ['次回の日程'], leftOut: [] },
  ...(FILE ? { attachments: [{ name: '提案書（架空商事様）.pdf', size: 1_250_000, sha256: PROPOSAL, bytesDeleted: false }] } : {}),
} as unknown as OutboundMailView

type Slot = PreparedSetView['slots'][number]
let states: { amount: Slot['state']; thanks: Slot['state'] } = CASE === 'over' ? { amount: 'sent', thanks: 'sent' } : CASE === 'broken' ? { amount: 'not-sent', thanks: 'absent' } : CASE === 'allwait' ? { amount: 'waiting', thanks: 'waiting' } : CASE === 'unknown' ? { amount: 'sent', thanks: 'unknown' } : { amount: 'ready', thanks: 'ready' }
const noMail = CASE === 'nomail'
if (noMail) states = { ...states, thanks: 'absent' }
let homework: NonNullable<PreparedSetView['proposals']> = HOMEWORK ? [
  { id: 'task-homework001', version: 2, title: '1/8 までに見積を送る', assignee: 'u-sato', due: '2027-01-08' },
  { id: 'task-homework002', version: 1, title: '研修の会場を仮で押さえる', ...(params.has('unnamed') ? { assignee: 'u-gone', due: '2027-01-08T17:00' } : { assignee: null, due: null }) },
  { id: 'task-homework003', version: 4, title: '受講者の名簿をもらう', assignee: 'u-sato', due: '2027-01-15' },
] : []
/** `correct` / `halted`: the set the record has now. */
let corrected: Partial<PreparedSetView> | null = CASE === 'correct' ? {} : CASE === 'halted' ? halfway(false) : null
function halfway(working: boolean): Partial<PreparedSetView> {
  return { runId: 'run-preview02', readiness: 'preparing', correction: { of: 'run-preview01', working, changes: [], others: [], left: [] } }
}
/** What the next correction makes does not fit the set's slots. */
let lacking = false
const stops: unknown[] = []
const pressedAt = () => correctionAsks('co-preview')[0]?.at ?? 0
const FIX = 'fix:run-preview01'
Object.assign(window, { server: {
  start: () => { corrected = halfway(true); correctionClaimed('co-preview', FIX, pressedAt(), { claimed: true, version: 1, message: '' }, 'conv-fix-1'); publishConsultationStatus('tab-1', { state: 'working', line: 'メールの下書きを直しています' }, 'conv-fix-1') },
  end: (left: string[]) => {
    const before = draft.body ?? ''
    Object.assign(draft, { hash: H('e'), version: 2, subject: '本日のお礼と費用のご案内', body: before.replace('1,500,000 円', '1,300,000 円') })
    Object.assign(approval, { hash: H('f'), changes: [{ ...approval.changes![0], after: 1300000, before: 1200000, beforeShown: '1,200,000円', afterShown: '1,300,000円', changePercent: 8, diffShown: '+100,000円' }] })
    corrected = { runId: 'run-preview02', hash: H('6'), ...(lacking ? { readiness: 'incomplete' } : {}), correction: { of: 'run-preview01', working: false, left, others: [{ title: '架空商事の議事録' }, { title: null }], changes: [
      { slot: 'thanks', kind: 'mail', label: '件名', before: '本日はありがとうございました', after: draft.subject }, { slot: 'thanks', kind: 'mail', label: '本文', before, after: draft.body },
      { slot: 'amount', kind: 'operation', label: '金額', before: '1,500,000円', after: '1,300,000円' },
    ] } }
    correctionEnded('co-preview', FIX, pressedAt(), true)
  },
  lack: () => { lacking = true },
  unreached: () => correctionClaimed('co-preview', FIX, pressedAt(), { claimed: false, reason: 'unavailable' }),
  break: () => { corrected = halfway(false); correctionEnded('co-preview', FIX, pressedAt(), false) },
  givenBack: () => { corrected = halfway(false); correctionClaimed('co-preview', FIX, pressedAt(), { claimed: false, reason: 'taken', said: 'まだ届いていません' }) },
  refuse: (said: string) => correctionClaimed('co-preview', FIX, pressedAt(), { claimed: false, reason: 'taken', said }),
  /** The next correction asks for the change of another record. */
  elsewhere: () => { Object.assign(approval, { recordId: 'deal-preview09', recordTitle: '研修導入（架空製作所）' }) },
  asked: () => correctionAsks('co-preview').filter(a => a.state !== 'over').map(a => ({ of: a.of, correction: a.correction, words: a.words, state: a.state })),
  stops: () => stops,
} })
let reads = 0
let presses = 0
const set = (): PreparedSetView => ({
  runId: 'run-preview01', readiness: CASE === 'broken' ? 'incomplete' : 'ready', hash: SET_HASH, pressing: CASE === 'pressing' && reads === 1 ? { pressAgainAt: '2099-01-01T01:10:00.000Z' } : null,
  ...(HOMEWORK ? { proposals: homework } : {}),
  ...(corrected ? { step: 'sample-crm__prepare' } : {}),
  slots: [
    states.amount === 'absent' ? { slot: 'amount', kind: 'operation', id: null, hash: null, state: 'absent' as const } : { slot: 'amount', kind: 'operation', id: approval.id, hash: approval.hash, state: states.amount, ...(corrected?.correction?.changes.length ? { corrected: true as const } : {}) },
    noMail ? { slot: 'thanks', kind: 'mail', id: null, hash: null, state: 'absent' }
      : { slot: 'thanks', kind: 'mail', id: draft.id, hash: draft.hash, state: states.thanks, ...(CASE === 'gonefile' ? { blocked: { code: 'ATTACHMENT_GONE', error: '付けたファイルが、もうありません。もう一度付けてください。何も送っていません。' } } : {}) },
  ],
  ...corrected,
})
const log = (input: PreparedPressInput) => {
  const el = document.getElementById('pressed')!
  el.textContent = `${el.textContent ?? ''}${JSON.stringify(input)}\n`
}

commands.register('settings.openSlack', () => { document.getElementById('opened')!.textContent += 'slack-settings' })
commands.register('record.open', args => { document.getElementById('opened')!.textContent += `record:${args.recordId}\n` })
commands.register('card.open', args => { const el = document.getElementById('opened')!; el.textContent = `${el.textContent ?? ''}${args.kind}:${args.id}\n` })

let recordsListener: ((c: { companyId: string }) => void) | null = null
;(window as unknown as { __recordsChanged: () => void }).__recordsChanged = () => recordsListener?.({ companyId: 'co-preview' })
let mailReads = 0
installElectronAPI({
  onRecordsChanged: (listener: (c: { companyId: string }) => void) => { recordsListener = listener; return () => { recordsListener = null } },
  getPreparedSet: async () => {
    if (CASE === 'noanswer') throw new Error('no answer')
    reads++
    if (CASE === 'pressing' && reads > 1) states = { amount: 'sent', thanks: 'sent' }
    return { success: true, prepared: set(), names: { 'u-sato': '佐藤 花' } }
  },
  readStepDeliverables: async () => {
    if (PAGE) return null
    pointsRead++
    if (POINTS === 'unread' && pointsRead === 1) return 'unread'
    if (POINTS === 'slow') await given
    return {
      taskId: 'task-preview09', title: 'お礼と金額を確かめる', files: [], questions: POINTS === 'none' ? '確かめる点はありません' : '・人数は30名としました。合っていますか',
      prepared: [{ id: POINTS === 'other' ? 'outbound_message-other' : draft.id, type: 'outbound_message', state: 'draft', title: 'お礼のメール', version: 1, updatedAt: '2026-12-24T01:00:00Z' }],
    } as unknown as StepDeliverablesView
  },
  getRecordCard: async (_c: string, id: string) => (params.has('nomeeting') ? { success: false, offline: false, error: '見つかりません' }
    : { success: true, card: { record: { id }, fields: [], history: [], links: [], detail: { kind: 'meeting', at: '2026-12-22T05:00:00.000Z' } } } as unknown as RecordCardResult),
  stopCorrection: async (...args: unknown[]) => {
    stops.push(args)
    corrected = { runId: 'run-preview02', hash: H('6'), correction: { of: 'run-preview01', working: false, changes: [], others: [], left: ['途中で止めました。全部は直っていないかもしれません'] } }
    return { ok: true }
  },
  getApproval: async () => { const el = document.getElementById('approval-reads')!; el.textContent = String(Number(el.textContent) + 1); return { success: true, approval, names: {} } },
  sendOutboundMail: async (_c: string, id: string, hash: string, ...rest: unknown[]) => {
    document.getElementById('pressed')!.textContent += `${JSON.stringify({ id, hash, recipientsShown: rest[5] })}\n`
    return { success: true, outcome: 'sent', draft: { ...draft, state: 'sent' } as OutboundMailView }
  },
  getOutboundMail: async () => { if (PAGE) return { success: true, draft: { ...draft, ...(PAGE === 'others' ? { byMe: false } : PAGE === 'first' ? { first: { recordId: 'deal-preview01', ...(params.has('waits') ? { waitsFor: params.get('waits') || null } : {}) } } : { state: PAGE }) } as OutboundMailView }; mailReads++; document.getElementById('mail-reads')!.textContent = String(mailReads); return { success: true, draft: CASE === 'drift' ? { ...draft, hash: H('c'), version: 2 } : { ...draft, state: states.thanks === 'unknown' ? 'unknown' : states.thanks === 'sent' ? 'sent' : 'draft' } as OutboundMailView } },
  readOutboundMailAttachmentPages: async (_c: string, _id: string, sha256: string) => {
    if (sha256 !== PROPOSAL) throw new Error('another file')
    pagesRead++
    if (CASE === 'otherfile' && pagesRead === 1) return { success: false, offline: false, error: 'ファイルを開けませんでした。', code: 'ATTACHMENT_NOT_THE_SAME' }
    if (CASE === 'nofile') return { success: true, pages: null }
    if (CASE === 'file') await given
    return { success: true, pages: CASE === 'otherfile' ? PAGES.map((p, i) => (i === 1 ? { ...p, unsure: true as const } : p)) : PAGES }
  },
  resolveOutboundMail: async (_c: string, _id: string, sent: boolean) => {
    states = { ...states, thanks: sent ? 'sent' : 'ready' }
    return { success: true, draft: { ...draft, state: sent ? 'sent' : 'draft' } as OutboundMailView }
  },
  pressPreparedSet: async (_c: string, _r: string, input: PreparedPressInput): Promise<PreparedPressResult> => {
    log(input)
    presses++
    if (CASE === 'changed' && params.has('newtext') && presses === 1) Object.assign(draft, { hash: H('e'), version: 2, body: '山田様\n\n金額を直した新しい本文です。' })
    if (CASE === 'changed' && presses === 1) return { success: true, press: { outcome: 'changed', slots: [] } }
    if (CASE === 'consent' || CASE === 'off') {
      states = { amount: 'sent', thanks: 'ready' }
      return { success: true, press: { outcome: 'stopped', slots: [
        { slot: 'amount', kind: 'operation', id: approval.id, state: 'sent', code: null },
        { slot: 'thanks', kind: 'mail', id: draft.id, state: 'not-sent', ...(CASE === 'off'
          ? { code: 'SLACK_FEATURE_OFF', error: 'Slack の「返事を送る」の許可をオフにしています。アプリの「設定」→「Slack」でオンにしてから、もう一度押してください。何も送っていません。' }
          : { code: 'SLACK_CONSENT_NEEDED', error: 'Slack で送るには、Slack の「返事を送る許可」が要ります（設定 → Slack）。何も送っていません。' }) },
      ] } }
    }
    if (CASE === 'refused') {
      states = { amount: 'sent', thanks: 'ready' }
      return { success: true, press: { outcome: 'stopped', slots: [
        { slot: 'amount', kind: 'operation', id: approval.id, state: 'sent', code: null },
        { slot: 'thanks', kind: 'mail', id: draft.id, state: 'not-sent', code: 'DOCUMENT_CHANGED', error: '資料が変わりました。新しい PDF を確かめてから送ってください。' },
      ] } }
    }
    if (CASE === 'overtaken' || CASE === 'leftover') {
      states = { amount: 'absent', thanks: 'sent' }
      const left = CASE === 'leftover' ? ['確度', '受注予定日', '次の一歩'] : []
      return { success: true, press: { outcome: left.length > 0 ? 'stopped' : 'done', slots: [
        { slot: 'amount', kind: 'operation', id: approval.id, state: 'not-sent', code: 'CHANGED_OUTSIDE', error: 'x', overtaken: { mine: ['金額'], same: [], left } },
        { slot: 'thanks', kind: 'mail', id: draft.id, state: 'sent', code: null },
      ] } }
    }
    if (CASE === 'writefail') {
      states = { amount: 'unknown', thanks: 'held' }
      return { success: true, press: { outcome: 'stopped', slots: [
        { slot: 'amount', kind: 'operation', id: approval.id, state: 'not-sent', code: 'WRITE_FAILED', error: 'サンプルCRM が書き込みを断りました。' },
        { slot: 'thanks', kind: 'mail', id: draft.id, state: 'held', code: null },
      ] } }
    }
    if (CASE === 'lost') { states = { amount: 'sent', thanks: 'unknown' }; return { success: false, offline: true, code: null, error: 'つながりませんでした' } }
    const went = CASE === 'waiting' ? { amount: 'waiting', thanks: 'waiting' } as const : { amount: 'sent', thanks: 'sent' } as const
    states = went
    const adopted = input.adopt?.map(p => (params.has('already') && p.id === 'task-homework002' ? { id: p.id, state: 'already' as const } : p.id === 'task-homework003' ? { id: p.id, state: 'not-added' as const, error: params.has('gone') ? 'この案は、もう足せない状態になっていました。やることの一覧で確かめてください' : 'ほかの人が内容を変えました。' } : { id: p.id, state: 'added' as const }))
    homework = homework.filter(p => !adopted?.some(a => a.id === p.id && (a.state === 'added' || params.has('gone'))))
    return { success: true, press: { outcome: CASE === 'waiting' ? 'waiting' : 'done', ...(adopted ? { adopted } : {}), slots: [
      { slot: 'amount', kind: 'operation', id: approval.id, state: went.amount, code: null },
      { slot: 'thanks', kind: 'mail', id: draft.id, state: went.thanks, code: null },
    ] } }
  },
})

createRoot(document.getElementById('root')!).render(
  <div className="mx-auto max-w-2xl bg-bg pb-5 text-text">
    {PAGE ? <RecordPrepared companyId="co-preview" rootPath="/preview" recordId={draft.id} renderPrepared={() => null} renderFile={() => null}>{({ set, made }) => <>{set}<p>ページの中身</p>{made}</>}</RecordPrepared>
      : POINTS === null ? <PreparedSetCard companyId="co-preview" recordId="task-preview01" />
      : <RecordPrepared companyId="co-preview" rootPath="/preview" recordId="deal-preview01" {...(params.has('about') ? { look: { title: 'かくう運輸 業務の自動化', typeLabel: '案件' } } : {})} renderPrepared={p => <p>{p.title}</p>} renderFile={() => null}>{({ set, made }) => <>{set}{made}</>}</RecordPrepared>}
    <pre id="pressed" aria-label="押した中身" className="hidden" />
    <pre id="approval-reads" aria-label="承認を読んだ回数" className="hidden">0</pre>
    <pre id="opened" aria-label="開いたカード" className="hidden" />
    <pre id="mail-reads" aria-label="メールを読んだ回数" className="hidden">0</pre>
  </div>,
)
