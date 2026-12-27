// Preview of 「会議のあと」 (4b-4 PR6-A) as AppShell composes it under a job's やること (entry only). The preload API is faked:
// `readAfterMeeting` answers the run's files from the data below, `noteAfterMeeting` keeps the mark here (refusing an item
// already handed on, as main does), and every press is listed in window.__acbAfterMeeting.
// /tests/after-meeting-ui.html (&off=1: the company's switch off; &weekly=1: the Friday report's やること; &result=approval:
// a result waiting for 田中さん's approval; &closedate=1: a 受注予定日 item too; &deals=1: the AI named 「新規:株式会社サンプル」
// and two 案件 of that company exist; &result=written: 確度 and 金額 written by ONE operation, 受注予定日 by another (with
// &closedate=1), taken back by the person;
// &result=made (with &deals=1): the 取引 made by one operation, 確度 written to it later by another; &undo=unknown: the server cannot say the write back arrived; &theme=dark)
import { createRoot } from 'react-dom/client'
import '../src/i18n'
import '../src/index.css'
import { AfterMeetingPart } from '../src/features/after-meeting/entry'
import { commands } from '../src/shared/commands/commands'
import { EMPTY_MARK, itemKey, refusedKeys, type AfterMeetingMark, type AfterMeetingRead, type ResultItem } from '../shared/after-meeting'
import { installElectronAPI } from './ui/fixtures/electron-api'

const params = new URLSearchParams(location.search)
if (params.get('theme') === 'dark') document.documentElement.classList.add('dark')
const HEX = 'b'.repeat(32)
const asked: unknown[] = []
;(window as unknown as { __acbAfterMeeting: unknown[] }).__acbAfterMeeting = asked

let mark: AfterMeetingMark = { ...EMPTY_MARK, applies: [], undone: [] }
const results: ResultItem[] = params.get('result') === 'approval'
  ? [{ 回: 'a-0000000000000001', 書き先: 'hubspot', 取引: '1001', 項目: '金額', 状態: '承認待ち', 承認: 'approval-abc123', 承認する人: '田中' }]
  : params.get('result') === 'written'
    ? (['確度', '金額', '受注予定日'] as const).map(i => ({ 回: 'a-0000000000000001', 書き先: 'hubspot' as const, 取引: '1001', 項目: i, 状態: '済み' as const, プラグイン: 'sample', 操作: i === '受注予定日' ? 'op-2' : 'op-1' }))
    : params.get('result') === 'made'
      ? (['取引を作る', '確度'] as const).map((i, n) => ({ 回: 'a-0000000000000001', 書き先: 'hubspot' as const, 取引: '新規:株式会社サンプル', 項目: i, 状態: '済み' as const, プラグイン: 'sample', 操作: `op-${n + 1}`, 案件: 'deal-sample01' }))
      : []
if (results.length > 0) mark = { ...mark, applies: [{ id: 'a-0000000000000001', at: new Date().toISOString(), kind: 'apply', keys: results.map(itemKey) }] }

const deals = params.get('deals') === '1'
const DEAL = deals ? '新規:株式会社サンプル' : '1001'
const read = (): AfterMeetingRead => ({
  success: true, mark, results, meetingId: 'meeting-abc123', problem: null, stages: ['A（高）', 'B（中）', 'C（低）'],
  deals: deals
    ? [
      { id: 'deal-sample01', title: 'サンプル/研修導入', assignee: '高橋', confidence: 'B（中）', amount: 300000, why: 'name' },
      { id: 'deal-sample02', title: 'サンプル/追加研修', assignee: '高橋', confidence: 'C（低）', amount: null, why: 'customer' },
    ]
    : null,
  meetingBundle: null,
  run: { folder: '営業/.personal/提案書/2026-11-24_サンプル社', decision: 'proceed', confidence: 0.9, minutesDocVersion: 'notes:7', at: new Date().toISOString() },
  proposals: [
    { 書き先: 'hubspot', 取引: DEAL, 項目: '確度', 値: 'B（中）', 根拠: '来月から始めたいと先方が話した', 理由: '導入時期が決まった' },
    { 書き先: 'hubspot', 取引: DEAL, 項目: '金額', 値: 300000 },
    { 書き先: '係数表', 取引: '1001', 項目: '計上月', 値: [{ 月: '2026-12', 金額: 300000 }], 理由: '月はカードで選び直してください' },
    ...(deals ? [{ 書き先: 'hubspot' as const, 取引: DEAL, 項目: '取引を作る', 値: '株式会社サンプル/山田様' }] : []),
    ...(params.get('closedate') === '1' ? [{ 書き先: 'hubspot' as const, 取引: '1001', 項目: '受注予定日', 値: '2026-12-15' }] : []),
  ],
})

installElectronAPI({
  readAfterMeeting: async () => { asked.push({ read: true }); return read() },
  noteAfterMeeting: async (_c, _r, _o, change) => {
    asked.push({ note: change })
    if (change.kind === 'apply' || change.kind === 'undo') {
      if (refusedKeys(change, mark, results, Date.now()).length > 0) return { success: false, code: 'ALREADY', error: 'この項目は、もう反映しているか、反映の途中です。画面を読み直しました。' }
      mark = { ...mark, applies: [...mark.applies, { id: change.id, at: new Date().toISOString(), kind: change.kind, keys: change.keys, ...(change.kind === 'apply' ? { items: change.items, ...(change.deals ? { deals: change.deals } : {}) } : {}) }] }
    } else if (change.kind === 'draft-dismissed') mark = { ...mark, draftDismissed: true }
    else if (change.kind === 'undone') mark = { ...mark, undone: [...mark.undone, change.key] }
    else if (change.kind === 'cancel') mark = { ...mark, applies: mark.applies.filter(a => a.id !== change.id) }
    return { success: true, mark }
  },
  undoPluginOperation: async (_c, pluginId, operationId) => {
    asked.push({ undo: `${pluginId}|${operationId}` })
    const state = params.get('undo') === 'unknown' ? 'sent-unknown' as const : 'applied' as const
    return { success: true, operation: {
      id: 'op-9', operation: 'undo', recordId: 'deal-sample01', kind: 'undo', recordTitle: 'サンプル/研修導入', state, fields: {}, changes: null, valueLabels: {}, actorKind: 'human', reason: null,
      undoable: false, undoLabel: '', undoNotice: '', undoOf: operationId, approvedBy: null, recordVersion: null, undoneBy: null, replacedBy: null, recreatable: false, createdAt: '2026-11-27T00:05:00.000Z',
    } }
  },
})
// `&nostart=1`: the chat pane does not take it (no consultation starts): the card takes its press back.
commands.register('chat.consultAbout', args => { asked.push({ consult: args }); return params.get('nostart') === '1' ? undefined : true }, { target: 'chat' })
commands.register('record.open', args => { asked.push({ open: args }) })

const weekly = params.get('weekly') === '1'
createRoot(document.getElementById('root')!).render(
  <div className="max-w-3xl bg-bg p-4">
    <AfterMeetingPart enabled={params.get('off') !== '1'} companyId="co1" rootPath="/Users/demo/会社" busy={false}
      onComplete={async () => { asked.push({ complete: true }); return null }}
      task={{ id: `task-${HEX}`, title: weekly ? '今週の定例レポートを作る' : '11月24日の会議のたたき台を確かめる', madeAt: '2026-11-27T00:05:00.000Z', open: true }} />
  </div>,
)
