/* eslint-disable react-refresh/only-export-components -- standalone preview page entry, never hot-reloaded as a module */
// Preview page for the chat's approval card (承認のお願い, client/shared/approvals.ts): a reply
// holding a `data-approval` reference; the card reads the request through the fake preload API.
// `?viewer=approver` (default) may approve; `?viewer=requester` asked for it and may not.
// `?kind=create`: a new deal with similar existing ones (plugins.md "Similar records").
// `&join=link|not-yours|fails`: prepared from a meeting (what it is joined to; `fails`: the meeting could not be linked after).
// What 「承認する」 / 「同じ」 sent is shown in `#sent` for the spec (every approve's hash in `#hashes`).
// `?change=1`: the server's content moves to a second version when the page calls `window.__acbChangeContent()` (the card
// still shows the first until it reads again); an approve with another hash than the server's newest is refused as the
// server does (409 CONTENT_CHANGED). `?direct=1`: the card alone with `onDone` (as the inbox shows it), counted in `#done`.
// `?openLarge=1`: something opens a record's tab (［大きく開く（タブ）］), the ids asked for in `#opened`.
// `?kind=skill`: 「管理する人に頼む」 — a Skill to share in 営業部; 「承認して置く」 / 「断る」 shown in `#sent` (`&place=fail`: approved, placing failed;
// `&opened=unplaced`: the card opened afresh on one approved and not placed).
// `?kind=ok`: an OK asked for an action on a record (a rule): the rule's field, money and the state on top with the rule's
// words, a field the rule speaks of that does not change, and the other changes folded (`&ruleChanged=1`: a rule written
// otherwise since the request).
import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import type { UIMessage } from 'ai'
import '../src/i18n'
import '../src/index.css'
import { AssistantMessageParts } from '../src/features/chat/components/MessageParts'
import { APPROVAL_PART_TYPE, type ApprovalCardRef } from '../shared/approvals'
import { CONTENT_CHANGED_TEXT, type ApprovalJoin, type ApprovalView } from '../../shared/types/approvals'
import { ApprovalCard } from '../src/features/chat/components/ApprovalCard'
import { useCommandHandler } from '../src/shared/commands/commands'
import { installElectronAPI } from './ui/fixtures/electron-api'
import { JOB_PROPOSAL_PART_TYPE } from '../shared/job-proposals'
import { MANUAL_JOB_DEFINITION, MANUAL_JOB_FINGERPRINT } from './ui/fixtures/manual-job'
import { useAppStore } from '../src/stores/appStore'

const params = new URLSearchParams(location.search)
// `?theme=dark` for dark mode (the status-colours spec reads the card's awaiting frame in both themes).
if (params.get('theme') === 'dark') document.documentElement.classList.add('dark')
const approver = params.get('viewer') !== 'requester'
const HASH = `sha256:${'9c1e'.repeat(16)}`

const updateView: ApprovalView = {
  id: 'approval-preview0001', state: 'pending', recordVersion: 1, pluginId: 'hubspot', operation: 'update_deal',
  operationLabel: '案件の欄を HubSpot に書き戻す', systemLabel: 'HubSpot', recordId: 'deal-preview01', recordTitle: '研修導入（検証A社）',
  changes: [{ field: 'amount', label: '金額', before: 1200000, after: 1500000, beforeShown: '1,200,000', afterShown: '1,500,000', changePercent: 25 }],
  create: null, similar: null,
  basis: { meetingId: 'meeting-preview01', meetingTitle: '11/5 商談', quote: 'チャット窓口も最初から入れたい' },
  precedents: { total: 1, items: [{ approvalId: 'approval-preview0000', at: '2026-09-02T10:00:00.000Z', state: 'approved', fields: [{ label: '金額', beforeShown: '800,000', afterShown: '1,000,000' }], reason: '対象部署が増えたため', nowShown: [{ label: '金額', shown: '1,000,000' }] }] },
  materials: [{ kind: 'record', recordId: 'deal-preview01', title: '研修導入（検証A社）', version: 9 }, { kind: 'meeting', recordId: 'meeting-preview01', title: '11/5 商談', version: null }],
  proposedReason: '先方が対象を広げたいと言ったため', requestedBy: 'u-sato', requestedByAi: true, approver: 'u-abe', approverRule: 'dept_manager', approverRuleLabel: '部署の管理役',
  hash: HASH, version: 1, createdAt: '2026-11-05T06:41:00.000Z', viewerMayApprove: approver, viewerIsRequester: !approver, outcome: null,
}
const join = params.get('join')
const joinView: ApprovalJoin | null = join === null ? null : {
  meetingId: 'meeting-preview01', meetingTitle: '11/5 商談', meeting: join === 'not-yours' ? 'not-yours' : 'link', typeLabel: '案件',
  viewers: join === 'not-yours' ? null : { kind: 'department', text: '営業部のみんな', count: 8 }, counterpart: { label: '取引先', title: '検証A社' }, digest: `sha256:${'7'.repeat(64)}`,
}
const createView: ApprovalView = {
  ...updateView, join: joinView, operation: 'create_deal', operationLabel: '取引を新しく作る', recordId: null, recordTitle: null, changes: [],
  create: { title: '生成AI研修（検証A社）', fields: [{ label: '次のアクション', shown: '提案書を送る' }] },
  similar: {
    typeLabel: '案件', outside: 'checked',
    items: [
      { recordId: 'deal-preview02', title: '研修導入（検証A社）', status: '提案', assignee: 'u-sato', updatedAt: '2026-10-30T01:00:00.000Z', matchedBy: 'counterpart' },
      { recordId: 'deal-preview03', title: '生成AI研修 2期（見本商事）', status: '初回面談', assignee: null, updatedAt: '2026-10-01T01:00:00.000Z', matchedBy: 'name' },
    ],
  },
  precedents: { total: 0, items: [] }, materials: [],
}
// `?kind=attached`: something added to a record (a meeting's note) with a long text (`&body=0`: as a server that names only its title answers).
const attachedView: ApprovalView = {
  ...updateView, operation: 'log_meeting', operationLabel: '商談の記録を残す', changes: [],
  create: {
    title: '見本商事との打ち合わせ',
    fields: params.get('body') === '0' ? [] : [
      { label: '日時', shown: '2026年12月1日 10:00' },
      { label: '本文', shown: ['導入は来月から。対象は営業部の 20 人。', '値引きは 30% で合意。', '次回は見積書を持っていく。', ...Array.from({ length: 12 }, (_, i) => `確かめること ${i + 1}：研修の日程と会場、参加する人の名簿をいつまでにもらうか。`)].join('\n') },
    ],
  },
  precedents: { total: 0, items: [] }, proposedReason: '商談で決まったため',
}
const skillView: ApprovalView = {
  ...updateView, pluginId: '', operation: 'skill.share', operationLabel: 'Skill をみんなで使う', systemLabel: '', recordId: null, recordTitle: null,
  changes: [], basis: { meetingId: null, meetingTitle: null, quote: null }, precedents: { total: 0, items: [] }, materials: [],
  proposedReason: null, requestedByAi: false, approverRuleLabel: '部署の管理役',
  skill: {
    place: '営業部', name: 'visit-report', version: 'f'.repeat(64), placed: false, superseded: false, viewerMayPlace: false,
    files: [
      { path: 'templates/report.md', size: 60, text: '# 訪問報告\n\n- 会った人：\n- 次にすること：\n' },
      { path: 'SKILL.md', size: 180, text: `---\nname: visit-report\ndescription: 訪問のあとに報告をまとめる\n---\n\n# 訪問報告\n\n1. 会った人と話したことを聞く\n2. 次にすることを書く\n${'補足の行。\n'.repeat(5000)}最後の行：報告は templates/report.md の形で。\n` },
    ],
  },
}
const okView: ApprovalView = {
  ...updateView, pluginId: 'sales-flow', operation: 'win', operationLabel: '受注にする', systemLabel: '法人営業', recordTitle: '研修導入（見本商事）',
  changes: [
    // `&long=1`: a long text first; the names after it still stand on the card.
    ...(params.get('long') === '1' ? [{ field: 'note', label: '経緯', before: '', after: '長い経緯。'.repeat(60), beforeShown: '（空）', afterShown: '長い経緯。'.repeat(60), changePercent: null, mark: null }] : []),
    { field: 'next_step', label: '次のアクション', before: '見積を送る', after: '契約書を送る', beforeShown: '見積を送る', afterShown: '契約書を送る', changePercent: null, mark: null },
    { field: 'state', label: '状態', before: 'open', after: 'won', beforeShown: '（名前のない状態）', afterShown: '受注', changePercent: null, mark: 'state' },
    { field: 'discount', label: '割引', before: 10, after: 18, beforeShown: '10', afterShown: '18', changePercent: 80, mark: 'rule' },
    { field: 'amount', label: '金額', before: 1500000, after: 1350000, beforeShown: '1,500,000円', afterShown: '1,350,000円', changePercent: -10, mark: 'money', diffShown: '−150,000円' },
    { field: 'memo', label: 'メモ', before: '', after: '先方の稟議は来週', beforeShown: '（空）', afterShown: '先方の稟議は来週', changePercent: null, mark: null },
  ],
  basis: { meetingId: null, meetingTitle: null, quote: null }, precedents: { total: 0, items: [] },
  okRequest: { says: params.get('ruleChanged') === '1' ? [] : ['割引が 15% を超えるので、営業の責任者の OK が要ります'] },
  glance: params.get('ruleChanged') === '1'
    ? { reasons: [], rulesChanged: true, steady: [] }
    : { reasons: ['割引が 15% を超えるので、営業の責任者の OK が要ります'], rulesChanged: false, steady: [{ field: 'segment', label: '区分', shown: '大企業' }] },
}
// `?kind=hidden`: the viewer does not read the request's record now — the server leaves its content out.
const hiddenView: ApprovalView = {
  ...updateView, contentHidden: true, recordId: null, recordTitle: null, changes: [],
  basis: { meetingId: null, meetingTitle: null, quote: null }, precedents: { total: 0, items: [] }, materials: [], proposedReason: null,
}
// `?manual=1`: the user manual's picture (manual/README.md): a fictional system name, nothing real.
const manualView: ApprovalView = { ...updateView, pluginId: 'customer-ledger', operationLabel: '案件の金額を顧客台帳に書き戻す', systemLabel: '顧客台帳' }
/** Approved, as the server now says, placed or not (`viewerMayPlace` is the server's: shown whenever the card opens). */
const skillAfter = (v: ApprovalView, placed: boolean): ApprovalView => (v.skill ? { ...v, skill: { ...v.skill, placed, viewerMayPlace: !placed } } : v)
const firstView = params.get('kind') === 'skill'
  ? (params.get('opened') === 'unplaced' ? skillAfter({ ...skillView, state: 'approved', viewerMayApprove: false, outcome: { at: '2026-11-05T07:05:00.000Z', by: 'u-abe', onBehalfOf: null, note: 'よい', resultOperationId: null } }, false) : skillView) : params.get('kind') === 'create' ? createView : params.get('kind') === 'attached' ? attachedView : params.get('kind') === 'ok' ? okView : params.get('kind') === 'hidden' ? hiddenView : params.get('manual') === '1' ? manualView : updateView
// `?change=1`: the second version the server holds after `__acbChangeContent()` — another amount, another hash.
const changedView: ApprovalView = {
  ...firstView, version: 2, hash: `sha256:${'7d2a'.repeat(16)}`,
  changes: firstView.changes.map(c => ({ ...c, after: 1800000, afterShown: '1,800,000', changePercent: 50 })),
}
let view = firstView
;(window as unknown as { __acbChangeContent: () => void }).__acbChangeContent = () => { view = changedView }
// `?manual=1&viewer=requester` (or `&approver=sato`, the approver's side): the manual's chapter 23 — 山田さん asked, 佐藤さん
// decides (the same ids, other names). `?manual=1` alone keeps chapter 8's names.
const swapped = params.get('manual') === '1' && (!approver || params.get('approver') === 'sato')
const names = swapped ? { 'u-sato': '山田', 'u-abe': '佐藤' } : { 'u-sato': '佐藤', 'u-abe': '山田' }

// `?offline=1`: the first 「承認」 (and 「これで管理者に出す」 with `?card=job`) gets no answer — the connection drops, and every
// read fails until the page calls `window.__acbOnline()` (`&recover=auto`: by itself a second later). `&landed=1`: the press
// had reached the server (the read then shows it done); else it had not, and the next press goes through. `#presses` counts
// the presses that reached the fake server.
const OFFLINE = params.get('offline') === '1'
const LANDED = params.get('landed') === '1'
const OFFLINE_ANSWER = { success: false as const, offline: true, code: null, error: 'サーバーに接続できませんでした。' }
const net = { online: true, dropped: false, landed: false, presses: 0 }
const showPresses = () => { document.getElementById('presses')!.textContent = String(net.presses) }
;(window as unknown as { __acbOnline: () => void }).__acbOnline = () => { net.online = true }
/** One press over the fake network: the first one under `?offline=1` drops the connection (reaching the server or not). */
const press = (): 'answered' | 'dropped' => {
  if (OFFLINE && !net.dropped) {
    net.dropped = true
    net.online = false
    if (params.get('recover') === 'auto') setTimeout(() => { net.online = true }, 1000)
    if (LANDED) { net.landed = true; net.presses += 1; showPresses() }
    // `&late=1`: it reached the server, which is still working on it (an approval's outside write): done 3 s later.
    if (params.get('late') === '1') setTimeout(() => { net.landed = true; net.presses += 1; showPresses() }, 3000)
    return 'dropped'
  }
  net.landed = true
  net.presses += 1
  showPresses()
  return 'answered'
}
const approvedView = (reason: string): ApprovalView => ({
  ...view, ...(view.join ? { join: { ...view.join, meeting: join === 'link' ? 'linked' as const : view.join.meeting, viewers: null, counterpart: null, digest: null } } : {}), state: 'approved', viewerMayApprove: false, outcome: { at: '2026-11-05T07:05:00.000Z', by: 'u-abe', onBehalfOf: null, note: reason, resultOperationId: 'op-1' } })
const JOB_CANDIDATE_ID = 'jc.' + 'a'.repeat(32)
const jobCandidate = { id: JOB_CANDIDATE_ID, definition: MANUAL_JOB_DEFINITION, fingerprint: MANUAL_JOB_FINGERPRINT, expiresAt: '2026-11-21T01:30:00.000Z', timeZone: 'Asia/Tokyo' }
const jobProposal = { id: 'jp.' + 'b'.repeat(32), jobId: 'job.' + '1'.repeat(32), proposerId: 'u-sato', candidateId: JOB_CANDIDATE_ID, submittedVersion: 1, submittedFingerprint: MANUAL_JOB_FINGERPRINT, state: 'submitted' as const, returnReason: null, decidedBy: null, decidedAt: null, createdAt: '2026-11-20T01:30:00.000Z' }

/** Something that opens a record's tab, as AppShell is (only under `?openLarge=1`). */
function RecordTabs({ onOpen }: { onOpen: (recordId: string) => void }) {
  useCommandHandler('record.open', ({ recordId }) => onOpen(recordId))
  return null
}

useAppStore.setState({ currentCompany: { id: 'co-preview', name: '見本商事', rootPath: '/Users/preview/見本商事' } as never })

function Preview() {
  const [sent, setSent] = useState<string>('')
  const [hashes, setHashes] = useState<string[]>([])
  const [done, setDone] = useState(0)
  const [opened, setOpened] = useState<string[]>([])
  installElectronAPI({
    getApproval: async () => (net.online ? { success: true, approval: net.landed ? approvedView('先方が対象を広げたいと言ったため') : view, names } : OFFLINE_ANSWER),
    approveApproval: async (_companyId, _id, hash, reason, join) => {
      setSent(JSON.stringify({ hash, reason, ...(join ? { join } : {}) }))
      setHashes(h => [...h, hash])
      if (hash !== view.hash) return { success: false, offline: false, code: 'CONTENT_CHANGED', error: CONTENT_CHANGED_TEXT }
      if (press() === 'dropped') return OFFLINE_ANSWER
      return { success: true, approval: approvedView(reason), names }
    },
    getJobCandidate: async () => (net.online ? { success: true, candidate: jobCandidate, proposal: net.landed ? jobProposal : null } : OFFLINE_ANSWER),
    submitJobProposal: async () => (press() === 'dropped' ? OFFLINE_ANSWER : { success: true, proposal: jobProposal }),
    placeAskedSkill: async (rootPath, _id, hash, reason) => {
      setSent(JSON.stringify({ rootPath, hash, reason }))
      if (params.get('place') === 'fail') { view = skillAfter(approvedView(reason), false); return { success: false, approved: true, error: 'Skill をフォルダに置けませんでした。' } }
      view = skillAfter(approvedView(reason), true)
      return { success: true }
    },
    sendBackApproval: async (_companyId, _id, reason) => {
      setSent(JSON.stringify({ sendBack: reason }))
      view = { ...view, state: 'sent_back', viewerMayApprove: false, outcome: { at: '2026-11-05T07:05:00.000Z', by: 'u-abe', onBehalfOf: null, note: reason, resultOperationId: null } }
      return { success: true, approval: view, names }
    },
    sameAsApproval: async (_companyId, _id, recordId, linkMeeting) => {
      setSent(JSON.stringify({ recordId, linkMeeting }))
      return { success: true, approval: { ...view, state: 'withdrawn', similar: null, viewerMayApprove: false, outcome: { at: '2026-11-05T07:05:00.000Z', by: 'u-abe', onBehalfOf: null, note: 'すでにある記録と同じため、作りませんでした', resultOperationId: null } }, names, meeting: 'linked' }
    },
  })
  const ref: ApprovalCardRef = { id: 'card-1', companyId: 'co-preview', conversationId: 'conv-1', approvalId: view.id, origin: approver ? 'shown' : 'requested', at: '2026-11-05T06:41:00.000Z' }
  // `?card=job`: a 「自動の仕事の案」 card instead (the same unknown-answer handling).
  const jobRef = { id: 'jp-card-1', companyId: 'co-preview', conversationId: 'conv-1', candidateId: JOB_CANDIDATE_ID, at: '2026-11-20T01:30:00.000Z' }
  const parts = (params.get('card') === 'job'
    ? [{ type: 'text', text: '自動の仕事の案を作りました。' }, { type: JOB_PROPOSAL_PART_TYPE, id: 'job-proposal-card-1', data: jobRef }]
    : [{ type: 'text', text: '承認のお願いを出しました。' }, { type: APPROVAL_PART_TYPE, id: 'approval-card-1', data: ref },
      // `&twice=1`: the same request shown by a second card (the AI showed it again).
      ...(params.get('twice') === '1' ? [{ type: APPROVAL_PART_TYPE, id: 'approval-card-2', data: { ...ref, id: 'card-2' } }] : [])]) as UIMessage['parts']
  return (
    <main className="min-h-screen bg-white p-8 text-gray-900">
      {params.get('openLarge') === '1' && <RecordTabs onOpen={id => setOpened(o => [...o, id])} />}
      <p className="mb-4 text-xs text-gray-500">表示確認用の人工データ。本番の相談には接続しません。</p>
      <section className="mx-auto max-w-xl">
        {params.get('direct') === '1' ? <ApprovalCard card={ref} onDone={() => setDone(n => n + 1)} /> : <AssistantMessageParts parts={parts} isStreaming={false} markdown />}
      </section>
      <pre id="sent">{sent}</pre>
      <pre id="hashes">{hashes.join(',')}</pre>
      <pre id="done">{done}</pre>
      <pre id="opened">{opened.join(',')}</pre>
      <pre id="presses">0</pre>
    </main>
  )
}

createRoot(document.getElementById('root')!).render(<Preview />)
