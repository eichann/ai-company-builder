/* eslint-disable react-refresh/only-export-components -- standalone demo page entry, never hot-reloaded as a module */
// DEMO ONLY (「開発の決定」プラグインの見本, owner 2026-12-17). Not a -ui.html preview: no spec, not in the UI build.
// Built like the corporate-sales demo: the real plugin declaration parser (screensOfPackage), the sandboxed frame and
// the bridge host (createBridgeHost: one port, parseBridgeMessage, ui.open), the destination strip, the core's
// approval card, the design tokens. Fake: the server (fake-server.ts), the topic files and records (world.ts), the AI
// (world.advance plays what the plugin's step and the weekly check do). PROPOSED bridge ops are answered on the demo
// path only (tests/demo/dev-decisions/proposed-ops.ts). Fictional people; test names are examples.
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
import { createWorld, PEOPLE, DECIDER, type ApprovalState, type World } from './demo/dev-decisions/world'
import { createFakeServer } from './demo/dev-decisions/fake-server'
import { isLocalProposedOp } from './demo/dev-decisions/proposed-ops'
import { DemoPluginFrame } from './demo/dev-decisions/DemoPluginFrame'
import { CoreSide, type SideContent } from './demo/dev-decisions/CoreSide'

const COMPANY = 'co-demo'
const ROOT = '/Users/demo/見本の会社'
const REF = { id: 'engineering-decisions', version: '0.1.0' }
const FILES = new Set(['plugin.yaml', 'ui/index.html'])
const params = new URLSearchParams(location.search)
if (params.get('theme') === 'dark') document.documentElement.classList.add('dark')

const world: World = createWorld()
const server = createFakeServer(world)
for (let i = 0; i < Number(params.get('step') ?? 0); i++) world.advance()

/** The approvals API's answer for the core's card. PROPOSED: today a card exists only for an outside system's write. */
function approvalView(a: ApprovalState): ApprovalView {
  const c = world.change(a.changeId)!
  const decided = a.state !== 'pending'
  return {
    id: a.id, state: a.state, recordVersion: 1, pluginId: 'engineering-decisions', operation: 'apply_topic_change', operationLabel: '話題のファイルの決まりを変える', systemLabel: '話題のファイル',
    recordId: c.id, recordTitle: `${c.no} ${c.title}（決定/プラグインとFDE.md・元の版 ${c.baseVersion}）`,
    changes: [
      { field: 'rule', label: '今の決まり', before: null, after: 'D-0062', beforeShown: '（なし）', afterShown: 'D-0062 Windows でも開発モードは開ける。AI の番は動かさない。判定は「囲えるか」1か所', changePercent: null },
      { field: 'plan', label: 'これから', before: null, after: 'test', beforeShown: '（なし）', afterShown: 'テスト「囲えない環境ではAIの番を始めない」を書く', changePercent: null },
      { field: 'dropped', label: '捨てた案', before: null, after: 'os', beforeShown: '（なし）', afterShown: 'OS の名前で分ける — 判定が散る', changePercent: null },
    ],
    create: null, similar: null,
    basis: { meetingId: null, meetingTitle: null, quote: '高橋：B で。OS の名前で分けると判定が散るので、「囲えるか」1か所にする。' },
    precedents: { total: 0, items: [] },
    materials: [{ kind: 'record', recordId: c.source!.recordId, title: c.source!.title, version: null }, { kind: 'record', recordId: c.id, title: `変更届 ${c.no}`, version: c.version }],
    proposedReason: 'Windows で止めるのは AI の番だけで範囲が狭い。判定が1か所なので、Mac で囲えない時にも同じ道で止まる。',
    requestedBy: 'u-kobayashi', requestedByAi: true, approver: DECIDER, approverRule: 'role', approverRole: 'decider',
    approverRuleLabel: '決める人（開発の決定）',
    hash: `sha256:${'c1'.repeat(32)}`, version: 1, createdAt: a.createdAt,
    viewerMayApprove: !decided, viewerIsRequester: false,
    outcome: decided ? { at: a.decidedAt!, by: DECIDER, onBehalfOf: null, note: a.note, resultOperationId: null } : null,
  } as ApprovalView
}

installElectronAPI({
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
})
useAppStore.setState({ currentCompany: { id: COMPANY, name: '見本の会社', rootPath: ROOT } as never })

const STORY = ['朝の一覧', '相談で決まる', 'AI が変更届を書いた', '承認された', '反映した', '週の点検', '指摘が直った'] as const

function Demo({ manifest }: { manifest: string }) {
  const screens = useMemo(() => screensOfPackage(REF, manifest, FILES), [manifest])
  const [tab, setTab] = useState('plugin')
  const [side, setSide] = useState<SideContent | null>(null)
  const [step, setStep] = useState(world.step)
  useEffect(() => {
    let live = true
    let seq = 0
    void (async () => {
      while (live) {
        seq = await world.waitForChange(seq)
        setStep(world.step)
      }
    })()
    return () => { live = false }
  }, [])

  if (!screens?.tab) return <p className="p-6">プラグインの宣言を読めませんでした。</p>
  const src = pluginFrameUrl(REF, screens.tab.entry)!.replace('acb-plugin://', '/__plugin/')

  const onOpen = (target: BridgeUiOpenArgs): PluginBridgeAnswer => {
    if (target.target === 'record' && target.recordId.startsWith('approval-')) setSide({ kind: 'approval', approvalId: target.recordId })
    else if (target.target === 'consultation') setSide({ kind: 'consultation', recordId: target.recordId })
    else if (target.target === 'file') setSide({ kind: 'file', path: target.path })
    return { ok: true, data: null }
  }
  // PROPOSED ops: consult.open is the core screen's (like ui.open); the rest go to the fake server.
  const proposed = async (op: string, args: Record<string, unknown>): Promise<PluginBridgeAnswer> => {
    if (isLocalProposedOp(op)) {
      const f = typeof args.recordId === 'string' ? world.finding(args.recordId) : null
      if (!f) return { ok: false, error: { code: 'PLUGIN_BRIDGE_REFUSED', message: 'この画面からはできない操作です' } }
      setSide({ kind: 'consult', title: `${f.no} ${f.text}`, ask: typeof args.ask === 'string' ? args.ask.slice(0, 2000) : '' })
      return { ok: true, data: null }
    }
    return server.proposed(op, args)
  }

  const panels: LeftPanel[] = [
    { id: 'tasks', title: 'やること', icon: ListChecks, kind: 'list', mount: 'always', render: () => null } as unknown as LeftPanel,
    { id: 'files', title: 'ファイル', icon: FolderSimple, kind: 'list', mount: 'always', render: () => null } as unknown as LeftPanel,
    { id: 'plugin', title: screens.tab.label, icon: pluginIcon(screens.tab.icon), kind: 'wide', mount: 'always', render: () => null } as unknown as LeftPanel,
  ]

  return (
    <main className="flex h-screen bg-bg text-text">
      <DestinationStrip panels={panels} activeId={tab} onSelect={setTab} />
      <section className="relative flex min-w-0 flex-1">
        {tab === 'plugin'
          ? <DemoPluginFrame companyId={COMPANY} plugin={REF} src={src} title={screens.tab.label} context={{ slot: 'tab' }} className="h-full w-full flex-1 border-0" onOpen={onOpen} proposed={proposed} />
          : <p className="p-6 text-text-muted">見本では「開発の決定」の画面だけを動かしています。</p>}
        {side && <CoreSide companyId={COMPANY} content={side} onClose={() => setSide(null)} />}
        <StoryPill step={step} />
      </section>
    </main>
  )
}

/** The demo's only control: a small pill that plays the next part of the day. */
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

void fetch('/__fixture/dev-decisions-demo/plugin.yaml').then(r => r.text()).then(manifest => {
  createRoot(document.getElementById('root')!).render(<Demo manifest={manifest} />)
})
