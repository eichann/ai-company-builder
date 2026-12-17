/* eslint-disable react-refresh/only-export-components -- standalone demo page entry, never hot-reloaded as a module */
// DEMO ONLY (「ACB開発の地図」プラグインの見本, owner 2026-12-17). Not a -ui.html preview: no spec, not in the UI build.
// Built like the roadmap demo: the real plugin declaration parser (screensOfPackage), the sandboxed frame and the bridge
// host (createBridgeHost via ../roadmap/demo-bridge.ts), the destination strip, the design tokens. Fake: the server
// (demo/devmap/fake-server.ts), the records (world.ts). PROPOSED bridge ops are answered on the demo path only
// (demo/devmap/proposed-ops.ts). Real ACB development of 12/13〜12/17; people other than the owner are fictional.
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
import { useAppStore } from '../src/stores/appStore'
import { Button } from '../src/shared/ui/primitives'
import { installElectronAPI } from './ui/fixtures/electron-api'
import { createWorld, type World } from './demo/devmap/world'
import { createFakeServer } from './demo/devmap/fake-server'
import { DEVMAP_PROPOSED_OP_NAMES } from './demo/devmap/proposed-ops'
import { DemoPluginFrame } from './demo/roadmap/DemoPluginFrame'
import { CoreSide, type SideContent } from './demo/devmap/CoreSide'

const COMPANY = 'co-demo'
const ROOT = '/Users/demo/見本の会社'
const REF = { id: 'dev-map', version: '0.1.0' }
const FILES = new Set(['plugin.yaml', 'ui/index.html'])
const params = new URLSearchParams(location.search)
if (params.get('theme') === 'dark') document.documentElement.classList.add('dark')

let openSide: (s: SideContent) => void = () => {}
const world: World = createWorld()
const server = createFakeServer(world, (path, label) => openSide({ kind: 'code', path, label }))
for (let i = 0; i < Number(params.get('step') ?? 0); i++) world.advance()

installElectronAPI({
  callPluginBridge: async (_companyId, _plugin, op, args) => server.today(op, args as Record<string, unknown>),
})
useAppStore.setState({ currentCompany: { id: COMPANY, name: '見本の会社', rootPath: ROOT } as never })

const STORY = ['作業台', '決めること', '答えた', '機能の地図', '日程の返事', '経緯と今の動き', 'アイデアを足す', '探す', '最近変わったこと'] as const

function Demo({ manifest }: { manifest: string }) {
  const screens = useMemo(() => screensOfPackage(REF, manifest, FILES), [manifest])
  const [tab, setTab] = useState('plugin')
  const [side, setSide] = useState<SideContent | null>(null)
  const [step, setStep] = useState(world.step)
  useEffect(() => {
    openSide = setSide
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
    if (target.target === 'file') setSide({ kind: 'file', path: target.path })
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
          ? <DemoPluginFrame companyId={COMPANY} plugin={REF} src={src} title={screens.tab.label} context={{ slot: 'tab' }} className="h-full w-full flex-1 border-0" onOpen={onOpen} proposed={server.proposed} proposedOps={DEVMAP_PROPOSED_OP_NAMES} />
          : <p className="p-6 text-text-muted">見本では「ACB開発の地図」の画面だけを動かしています。</p>}
        {side && <CoreSide content={side} onClose={() => setSide(null)} />}
        <StoryPill step={step} />
      </section>
    </main>
  )
}

/** The demo's only control: a small pill that plays the next part of the story. */
function StoryPill({ step }: { step: number }) {
  const last = step >= STORY.length - 1
  return (
    <div role="group" aria-label="見本の進め方" style={{ left: '50%', transform: 'translateX(-50%)' }} className="absolute bottom-4 flex items-center gap-3 rounded-full border border-border bg-surface-raised px-3 py-1.5 text-small shadow-md">
      <span className="text-text-muted">見本 {step + 1}/{STORY.length}</span>
      <span className="font-medium">{STORY[step]}</span>
      <span className="text-text-muted">（阿部さんの画面）</span>
      {!last && <Button size="sm" variant="primary" onClick={() => world.advance()}>次へ：{STORY[step + 1]}</Button>}
    </div>
  )
}

void fetch('/__fixture/dev-map-demo/plugin.yaml').then(r => r.text()).then(manifest => {
  createRoot(document.getElementById('root')!).render(<Demo manifest={manifest} />)
})
