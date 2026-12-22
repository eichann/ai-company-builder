/* eslint-disable react-refresh/only-export-components -- standalone demo page entry, never hot-reloaded as a module */
// DEMO ONLY (法人営業の画面の見本, owner 2026-12-17). Not a -ui.html preview: no spec, not in the UI build.
// Tailwind builds only the classes src/ uses: layout this page alone needs is an inline style.
// Served by `npx vite -c tests/demo/corporate-sales/vite.config.ts` (that config serves the plugin's ui/ files
// under /__plugin/ with the frame's real CSP). Fictional companies, people and minutes only.
//
// What is real: the plugin declaration read by the app's parser (screensOfPackage), the sandboxed frame and the
// bridge host (createBridgeHost: one port, parseBridgeMessage, ui.open), the destination strip, the core's approval
// card and record card, the design tokens. What is fake: the server (fake-server.ts, in place of B6 and the
// approvals API), the CRM and the 係数表 (world.ts), the AI (world.advance plays what the plugin's step does).
// PROPOSED bridge ops are answered on the demo path only (tests/demo/corporate-sales/proposed-ops.ts).
import { useEffect, useMemo, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { FolderSimple, ListChecks } from '@phosphor-icons/react'
import '../src/i18n'
import '../src/index.css'
import { DestinationStrip } from '../src/features/workspace/components/DestinationStrip'
import type { LeftPanel } from '../src/features/workspace/leftPanels'
import { pluginIcon } from '../src/features/plugins/pluginIcons'
import { screensOfPackage } from '../electron/features/plugins/screens'
import { pluginFrameUrl } from '../shared/plugin-bridge'
import type { BridgeUiOpenArgs, PluginBridgeAnswer } from '../shared/plugin-bridge-ops'
import type { ApprovalView } from '../../shared/types/approvals'
import { useAppStore } from '../src/stores/appStore'
import { Button } from '../src/shared/ui/primitives'
import { installElectronAPI } from './ui/fixtures/electron-api'
import { createWorld, MINUTES, PEOPLE, APPROVER, VIEWER, APPROVAL_AMOUNT, shownYen, type ApprovalState, type World } from './demo/corporate-sales/world'
import { createFakeServer } from './demo/corporate-sales/fake-server'
import { isLocalProposedOp } from './demo/corporate-sales/proposed-ops'
import { DemoPluginFrame } from './demo/corporate-sales/DemoPluginFrame'
import { CoreSide, type SideContent } from './demo/corporate-sales/CoreSide'

const COMPANY = 'co-demo'
const ROOT = '/Users/demo/見本商事'
const REF = { id: 'corporate-sales', version: '0.5.0' }
const FILES = new Set(['plugin.yaml', 'ui/index.html'])
const params = new URLSearchParams(location.search)
if (params.get('theme') === 'dark') document.documentElement.classList.add('dark')

const world: World = createWorld()
const server = createFakeServer(world)
// `?step=N`: start N steps into the story (for screenshots).
for (let i = 0; i < Number(params.get('step') ?? 0); i++) world.advance()

/** The approvals API's answer for the core's card (server: GET /approvals/:id), from the fake world. */
function approvalView(a: ApprovalState): ApprovalView {
  const deal = world.deal(a.dealId)!
  const decided = a.state !== 'pending'
  return {
    id: a.id, state: a.state, recordVersion: 1, pluginId: 'corporate-sales', operation: 'update_deal', operationLabel: '案件の欄を HubSpot に書き戻す', systemLabel: 'HubSpot',
    recordId: deal.id, recordTitle: deal.title,
    changes: [{ field: a.field, label: a.label, before: a.before, after: a.after, beforeShown: a.beforeShown, afterShown: a.afterShown, changePercent: a.field === 'amount' ? Math.round(((a.after as number) - (a.before as number)) / (a.before as number) * 100) : null }],
    create: null, similar: null,
    basis: { meetingId: MINUTES.id, meetingTitle: MINUTES.title, quote: a.quote },
    precedents: { total: 0, items: [] },
    materials: [{ kind: 'record', recordId: deal.id, title: deal.title, version: deal.version }, { kind: 'meeting', recordId: MINUTES.id, title: MINUTES.title, version: null }],
    proposedReason: a.reason, requestedBy: VIEWER, requestedByAi: true, approver: APPROVER, approverRule: 'role', approverRole: 'sales_manager',
    approverRuleLabel: a.field === 'amount' ? `承認する人（営業）・${shownYen(APPROVAL_AMOUNT)}以上` : '承認する人（営業）',
    hash: `sha256:${(a.field === 'amount' ? 'a1' : 'b2').repeat(32)}`, version: 1, createdAt: a.createdAt,
    viewerMayApprove: !decided, viewerIsRequester: false,
    outcome: decided ? { at: a.decidedAt!, by: APPROVER, onBehalfOf: null, note: a.note, resultOperationId: a.state === 'approved' ? 'op-demo' : null } : null,
  } as ApprovalView
}

/** The record card's answer (records:card) for the linked core records, from the fake world. */
function recordCard(recordId: string) {
  const deal = world.deals().find(d => world.linked(d.id).some(r => r.id === recordId))
  const r = deal ? world.linked(deal.id).find(x => x.id === recordId)! : null
  if (!r || !deal) return { success: false, error: '記録が見つかりません' }
  const typeLabel = { meeting: '会議', mail: '送るもの', task: 'やること', decision: '決めたこと' }[r.kind]
  const fields = r.id === MINUTES.id
    ? [{ label: '参加', value: MINUTES.people }, { label: '議事録', value: MINUTES.lines.join('\n') }]
    : [{ label: '内容', value: r.summary || '—' }]
  return {
    success: true,
    card: {
      record: { id: r.id, type: r.kind, typeLabel, kind: r.kind, thing: r.kind, title: r.title, summary: r.id === MINUTES.id ? MINUTES.lines.join('\n') : r.summary, stateLabel: r.stateLabel, updatedAt: r.at },
      fields: [...fields, { label: '案件', value: deal.title }], history: [], links: [],
    },
  }
}

installElectronAPI({
  // Today's bridge ops: main → POST /plugin-bridge in the app; the fake server here.
  callPluginBridge: async (_companyId, _plugin, op, args) => server.today(op, args as Record<string, unknown>),
  getApproval: async (_c, id) => {
    const a = world.approval(id)
    return a ? { success: true, approval: approvalView(a), names: PEOPLE } : { success: false, offline: false, code: 'NOT_FOUND', error: '見つかりません' }
  },
  approveApproval: async (_c, id, _hash, reason) => {
    const a = world.decide(id, true, reason)
    return a ? { success: true, approval: approvalView(a), names: PEOPLE } : { success: false, offline: false, code: 'NOT_FOUND', error: '見つかりません' }
  },
  sendBackApproval: async (_c, id, reason) => {
    const a = world.decide(id, false, reason)
    return a ? { success: true, approval: approvalView(a), names: PEOPLE } : { success: false, offline: false, code: 'NOT_FOUND', error: '見つかりません' }
  },
  getRecordCard: async (_c, recordId) => recordCard(recordId) as never,
})
useAppStore.setState({ currentCompany: { id: COMPANY, name: '見本商事', rootPath: ROOT } as never })

const STORY = ['朝の案件一覧', '議事録が届く', 'AI が読んで書く', '森さんが金額を承認'] as const

function Demo({ manifest }: { manifest: string }) {
  const screens = useMemo(() => screensOfPackage(REF, manifest, FILES), [manifest])
  const [tab, setTab] = useState('plugin')
  const [side, setSide] = useState<SideContent | null>(null)
  const [step, setStep] = useState(world.step)
  const [taskCount, setTaskCount] = useState(0)
  useEffect(() => {
    let live = true
    let seq = 0
    void (async () => {
      while (live) {
        seq = await world.waitForChange(seq)
        setStep(world.step)
        setTaskCount(world.step >= 2 ? 1 : 0)
      }
    })()
    return () => { live = false }
  }, [])

  if (!screens?.tab) return <p className="p-6">プラグインの宣言を読めませんでした。</p>
  const src = pluginFrameUrl(REF, screens.tab.entry)!.replace('acb-plugin://', '/__plugin/')

  const onOpen = (target: BridgeUiOpenArgs): PluginBridgeAnswer => {
    if (target.target === 'record') setSide(target.recordId.startsWith('approval-') ? { kind: 'approval', approvalId: target.recordId } : { kind: 'record', recordId: target.recordId })
    else if (target.target === 'file') setSide({ kind: 'file', path: target.path })
    return { ok: true, data: null }
  }
  // PROPOSED ops: consult.open is the core screen's (like ui.open); the rest go to the fake server.
  const proposed = async (op: string, args: Record<string, unknown>): Promise<PluginBridgeAnswer> => {
    if (isLocalProposedOp(op)) {
      const deal = typeof args.recordId === 'string' ? world.deal(args.recordId) : null
      if (!deal) return { ok: false, error: { code: 'PLUGIN_BRIDGE_REFUSED', message: 'この画面からはできない操作です' } }
      setSide({ kind: 'consult', recordId: deal.id, title: deal.title, ask: typeof args.ask === 'string' ? args.ask.slice(0, 2000) : '' })
      return { ok: true, data: null }
    }
    return server.proposed(op, args)
  }

  const panels: LeftPanel[] = [
    { id: 'tasks', title: 'やること', icon: ListChecks, kind: 'list', mount: 'always', badgeCount: taskCount, render: () => null } as unknown as LeftPanel,
    { id: 'files', title: 'ファイル', icon: FolderSimple, kind: 'list', mount: 'always', render: () => null } as unknown as LeftPanel,
    { id: 'plugin', title: screens.tab.label, icon: pluginIcon(screens.tab.icon), kind: 'wide', mount: 'always', render: () => null } as unknown as LeftPanel,
  ]

  return (
    <main className="flex h-screen bg-bg text-text">
      <DestinationStrip panels={panels} activeId={tab} onSelect={setTab} />
      <section className="relative flex min-w-0 flex-1">
        {tab === 'plugin'
          ? <DemoPluginFrame companyId={COMPANY} plugin={REF} src={src} title={screens.tab.label} context={{ slot: 'tab' }} className="h-full w-full flex-1 border-0" onOpen={onOpen} proposed={proposed} />
          : <p className="p-6 text-text-muted">見本では「案件」の画面だけを動かしています。</p>}
        {side && <CoreSide companyId={COMPANY} rootPath={ROOT} content={side} onClose={() => setSide(null)} />}
        <StoryPill step={step} />
      </section>
    </main>
  )
}

/** The demo's only control: a small pill that plays the next part of the day (no option blocks on top). */
function StoryPill({ step }: { step: number }) {
  const last = step >= STORY.length - 1
  return (
    <div role="group" aria-label="見本の進め方" style={{ left: '50%', transform: 'translateX(-50%)' }} className="absolute bottom-4 flex items-center gap-3 rounded-full border border-border bg-surface-raised px-3 py-1.5 text-small shadow-md">
      <span className="text-text-muted">見本 {step + 1}/{STORY.length}</span>
      <span className="font-medium">{STORY[step]}</span>
      {!last && <Button size="sm" variant="primary" onClick={() => world.advance()}>次へ：{STORY[step + 1]}</Button>}
    </div>
  )
}

// The declaration as the package holds it (served by the demo's vite config), read by the app's own parser.
void fetch('/__fixture/corporate-sales-demo/plugin.yaml').then(r => r.text()).then(manifest => {
  createRoot(document.getElementById('root')!).render(<Demo manifest={manifest} />)
})
