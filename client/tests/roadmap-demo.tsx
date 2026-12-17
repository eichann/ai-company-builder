/* eslint-disable react-refresh/only-export-components -- standalone demo page entry, never hot-reloaded as a module */
// DEMO ONLY (「ACBでできること・これから」プラグインの見本, owner 2026-12-17). Not a -ui.html preview: no spec, not in the UI build.
// Built like the corporate-sales demo: the real plugin declaration parser (screensOfPackage), the sandboxed frame and
// the bridge host (createBridgeHost: one port, parseBridgeMessage, ui.open), the destination strip, the core's
// approval card, the design tokens. Fake: the server (fake-server.ts), the records (world.ts), the AI (world.advance
// plays what the plugin's tidy step does). PROPOSED bridge ops are answered on the demo path only
// (tests/demo/roadmap/proposed-ops.ts). Fictional people; the features are ACB's real ones in plain words.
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
import { createWorld, PEOPLE, DECIDER, type ApprovalState, type World } from './demo/roadmap/world'
import { createFakeServer } from './demo/roadmap/fake-server'
import { DemoPluginFrame } from './demo/roadmap/DemoPluginFrame'
import { CoreSide, type SideContent } from './demo/roadmap/CoreSide'

const COMPANY = 'co-demo'
const ROOT = '/Users/demo/見本の会社'
const REF = { id: 'whats-next', version: '0.1.0' }
const FILES = new Set(['plugin.yaml', 'ui/index.html'])
const params = new URLSearchParams(location.search)
if (params.get('theme') === 'dark') document.documentElement.classList.add('dark')

const world: World = createWorld()
const server = createFakeServer(world)
for (let i = 0; i < Number(params.get('step') ?? 0); i++) world.advance()

const DECISION: Record<ApprovalState['decision'], string> = { do: 'やる', dont: 'やらない', hold: '保留' }

/** The approvals API's answer for the core's card (operation `answer_wish`, approver = the plugin's role 決める人). */
function approvalView(a: ApprovalState): ApprovalView {
  const w = world.wish(a.wishId)!
  const decided = a.state !== 'pending'
  return {
    id: a.id, state: a.state, recordVersion: 1, pluginId: REF.id, operation: 'answer_wish', operationLabel: 'リクエストに答える', systemLabel: 'できること・これから',
    recordId: w.id, recordTitle: `リクエスト「${w.title}」（${PEOPLE[w.by]}さんほか ${w.metoo.length}人）`,
    changes: [
      { field: 'decision', label: '答え', before: null, after: a.decision, beforeShown: '（まだ）', afterShown: DECISION[a.decision], changePercent: null },
      ...(a.when ? [{ field: 'when', label: 'いつごろ', before: null, after: a.when, beforeShown: '（なし）', afterShown: a.when, changePercent: null }] : []),
      { field: 'reason', label: '伝える理由', before: null, after: a.reason, beforeShown: '（なし）', afterShown: a.reason, changePercent: null },
    ],
    create: null, similar: null,
    basis: { meetingId: null, meetingTitle: null, quote: `${PEOPLE[w.by]}：${w.words}` },
    precedents: { total: 0, items: [] },
    materials: [{ kind: 'record', recordId: w.id, title: `リクエスト「${w.title}」`, version: null }],
    proposedReason: a.reason,
    requestedBy: DECIDER, requestedByAi: false, approver: DECIDER, approverRule: 'role', approverRole: 'decider',
    approverRuleLabel: '決める人（ACBの開発）',
    hash: `sha256:${'a7'.repeat(32)}`, version: 1, createdAt: a.createdAt,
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

const STORY = ['できること', 'これから', 'リクエストを書く', 'AI が整理した', '決める人の番', 'これからに入った', '試している（1月）', '入った'] as const

function Demo({ manifest }: { manifest: string }) {
  const screens = useMemo(() => screensOfPackage(REF, manifest, FILES), [manifest])
  const [tab, setTab] = useState('plugin')
  const [side, setSide] = useState<SideContent | null>(null)
  const [step, setStep] = useState(world.step)
  const [viewer, setViewer] = useState(world.viewer)
  useEffect(() => {
    let live = true
    let seq = 0
    void (async () => {
      while (live) {
        seq = await world.waitForChange(seq)
        setStep(world.step)
        setViewer(world.viewer)
      }
    })()
    return () => { live = false }
  }, [])

  if (!screens?.tab) return <p className="p-6">プラグインの宣言を読めませんでした。</p>
  const src = pluginFrameUrl(REF, screens.tab.entry)!.replace('acb-plugin://', '/__plugin/')

  const onOpen = (target: BridgeUiOpenArgs): PluginBridgeAnswer => {
    if (target.target === 'record' && target.recordId.startsWith('approval-')) setSide({ kind: 'approval', approvalId: target.recordId })
    else if (target.target === 'file') setSide({ kind: 'file', path: target.path })
    return { ok: true, data: null }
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
          // The key: a different person is a different session (a fresh frame), as switching accounts would be.
          ? <DemoPluginFrame key={viewer} companyId={COMPANY} plugin={REF} src={src} title={screens.tab.label} context={{ slot: 'tab' }} className="h-full w-full flex-1 border-0" onOpen={onOpen} proposed={server.proposed} />
          : <p className="p-6 text-text-muted">見本では「できること・これから」の画面だけを動かしています。</p>}
        {side && <CoreSide companyId={COMPANY} content={side} onClose={() => setSide(null)} />}
        <StoryPill step={step} viewer={viewer} />
      </section>
    </main>
  )
}

/** The demo's only control: a small pill that plays the next part of the story. */
function StoryPill({ step, viewer }: { step: number; viewer: string }) {
  const last = step >= STORY.length - 1
  return (
    <div role="group" aria-label="見本の進め方" style={{ left: '50%', transform: 'translateX(-50%)' }} className="absolute bottom-4 flex items-center gap-3 rounded-full border border-border bg-surface-raised px-3 py-1.5 text-small shadow-md">
      <span className="text-text-muted">見本 {step + 1}/{STORY.length}</span>
      <span className="font-medium">{STORY[step]}</span>
      <span className="text-text-muted">（{PEOPLE[viewer]}さんの画面）</span>
      {!last && <Button size="sm" variant="primary" onClick={() => world.advance()}>次へ：{STORY[step + 1]}</Button>}
    </div>
  )
}

void fetch('/__fixture/roadmap-demo/plugin.yaml').then(r => r.text()).then(manifest => {
  createRoot(document.getElementById('root')!).render(<Demo manifest={manifest} />)
})
