/* eslint-disable react-refresh/only-export-components -- standalone preview page entry, never hot-reloaded as a module */
// Preview page for a business plugin's four slots (plugin-frame.md "The four slots"): the real
// composition (app/pluginSlots.tsx) with the real left tabs, record card and file menu. The
// screens come from the test package's own plugin.yaml (tests/fixtures/plugins/slots-sample),
// read with the app's parser; its ui/ files are answered by the spec under /__plugin/ with the
// CSP acb-plugin:// gives. `window.__acbPlugins.turnOff()` = the company turned it off.
// `?manual=1`: the user manual's story (client/tests/manual/scenes.ts, chapter 31; fictional data only): a 法人営業 package
// written here (its tab 「案件」 and a file action, no screen of its own is opened), 山田さん's 案件 「A社 研修導入」 with the
// step button 「提案書を用意する」 as AppShell draws it above the card; `&prepared=1`: the company started that step by
// itself and the AI prepared it — ［続きをする］ and 「AI が用意したもの」 (確かめる点 and the files).
import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { FolderSimple } from '@phosphor-icons/react'
import i18n from '../src/i18n'
import '../src/index.css'
import { pluginSlots, type FileActionOpen, type PluginTabAt } from '../src/app/pluginSlots'
import { DestinationStrip } from '../src/features/workspace/components/DestinationStrip'
import { LeftPanelScreens } from '../src/features/workspace/components/LeftPanelScreens'
import { resolveLeftPanel } from '../src/features/workspace/leftPanels'
import { RecordCard } from '../src/features/records/components/RecordCard'
import { treeMenuItems } from '../src/features/files/contextMenuItems'
import { ContextMenu } from '../src/shared/ui/ContextMenu'
import { PluginFileActionDialog } from '../src/features/plugins/components/PluginSlots'
import { usePluginScreens } from '../src/features/plugins/hooks/usePluginScreens'
import { useCommandHandler } from '../src/shared/commands/commands'
import type { PluginScreens } from '../shared/plugin-screens'
import { screensOfPackage } from '../electron/features/plugins/screens'
import type { TaskListItem } from '../shared/tasks'
import { emitter, installElectronAPI } from './ui/fixtures/electron-api'
import { screenPath } from '../shared/pc-path'
import { PersonStepButtons } from '../src/features/plugin-steps/components/PersonStepButtons'
import { ContinueStepButton } from '../src/features/plugin-steps/components/ContinueStepButton'
import { RecordPrepared } from '../src/app/RecordPrepared'
import { FileLinkRow } from '../src/features/records/components/RecordRows'

const COMPANY = 'co-preview'
const ROOT = '/Users/me/会社'
const TODAY = '営業部/.personal/inbox/日付別/2026/20261224'
const REF = { id: 'slots-sample', version: '0.1.0' }
const params = new URLSearchParams(location.search)
const MANUAL = params.get('manual') === '1'
const PREPARED = params.get('prepared') === '1'
const DEAL = 'deal-manual00001'
/** `&made=1`: the step's files are in the member's `.personal/` (the server calls each broken): one here, one gone, one nobody could look for. */
const MADE = params.get('made') === '1'
const MADE_FOLDER = '営業部/.personal/提案書'
const STEP_TASK = 'task-manual000p1'
// The manual's 法人営業 (labels from plugins.md's contract-2 example; the real package lives outside this repository).
const MANUAL_MANIFEST = [
  'id: corporate-sales', 'label: 法人営業', 'version: 0.1.0', 'kind: official', 'contract: 2', 'description: 取説の見本', 'types: [deal]', '',
  'ui:', '  bridge: 1', '  tab: { label: 案件, icon: Briefcase, entry: ui/index.html }', '  peek: { implements: work, state_group: mine }',
  '  file_actions:', '    - { label: 案件の資料にする, entry: ui/attach.html, kinds: [pdf, markdown] }', '',
].join('\n')
const PACKAGE_FILES = new Set(['plugin.yaml', 'ui/index.html', 'ui/plan.html', 'ui/attach.html', 'ui/app.js', 'ui/app.css'])

let report: (line: string) => void = () => {}
let listed = true
const changed = emitter<{ companyId: string }>()
installElectronAPI({
  getPluginScreens: async () => {
    if (!listed) return { success: true, screens: [] }
    const manifest = MANUAL ? MANUAL_MANIFEST : await (await fetch('/__fixture/slots-sample/plugin.yaml')).text()
    const s = screensOfPackage(MANUAL ? { id: 'corporate-sales', version: '0.1.0' } : REF, manifest, PACKAGE_FILES)
    return { success: true, screens: s ? [s] : [] as PluginScreens[] }
  },
  onPluginsChanged: changed.subscribe,
  callPluginBridge: async (companyId, plugin, op, args) => {
    report(`main ${companyId} ${plugin.id}@${plugin.version} ${op} ${JSON.stringify(args)}`)
    if (op === 'records.get') return { ok: true, data: { record: { id: 'program_plan-abc123', title: '春の特番' } } }
    return { ok: true, data: { total: 3, records: [] } }
  },
  makePluginDocument: async (companyId, plugin, args, rootPath, todayFolder) => {
    report(`make ${companyId} ${plugin.id}@${plugin.version} ${JSON.stringify(args)}`)
    return { ok: true, data: { path: screenPath(`${rootPath}/${todayFolder}/ページ/見積書_春の特番.html`), name: '見積書_春の特番.html' } }
  },
  getRecordCard: async (_companyId, recordId) => (MANUAL ? {
    success: true,
    card: {
      record: { id: recordId, type: 'deal', typeLabel: '案件', kind: 'bundle', thing: 'bundle', title: 'A社 研修導入', summary: '', stateLabel: '提案の準備', updatedAt: '2026-11-20T00:30:00.000Z' },
      fields: [{ label: '金額', value: '1,500,000円' }, { label: '次のアクション', value: '提案書を出す' }, { label: '担当', value: '山田' }], history: [], links: [],
    },
  } : {
    success: true,
    card: {
      record: { id: recordId, type: 'program_plan', typeLabel: '企画', kind: 'bundle', thing: 'bundle', title: '春の特番', summary: '', stateLabel: '作成中', updatedAt: '2026-11-02T00:00:00.000Z' },
      fields: [{ label: '放送日', value: '4月1日' }], history: [], links: [],
    },
  }),
  ...(MANUAL ? {
    listPersonSteps: async () => [{ pluginId: 'corporate-sales', step: 'prepare_proposal', label: '提案書を用意する' }],
    readStepContinuation: async () => (PREPARED ? { recordId: DEAL, pluginId: 'corporate-sales', step: 'prepare_proposal', label: '提案書を用意する', taskId: STEP_TASK } : null),
    exists: async path => {
      if (path === `${ROOT}/${MADE_FOLDER}/見られない.html`) throw new Error('could not look')
      return path === `${ROOT}/${MADE_FOLDER}/ある.html`
    },
    readStepDeliverables: async () => (PREPARED ? {
      taskId: STEP_TASK, title: '提案書の下書きを確かめる（A社 研修導入）', prepared: [],
      questions: '・研修の人数は、打ち合わせのメモの「30名」で作りました。合っているか確かめてください。\n・PDF にするには［続きをする］を押してください（自動では作れません）。',
      files: MADE ? ['ある.html', 'ない.html', '見られない.html'].map(n => ({ path: `${MADE_FOLDER}/${n}`, broken: true })).concat({ path: '営業部/消した.md', broken: true })
        : [{ path: '営業部/提案書/A社_研修のご提案_下書き.html' }, { path: '営業部/提案書/A社_見積の案.md' }],
    } : null),
  } : {}),
})
;(window as unknown as { __acbPlugins: { turnOff(): void } }).__acbPlugins = {
  turnOff() { listed = false; changed.emit({ companyId: COMPANY }) },
}

const item = (id: string, title: string, turn: TaskListItem['turn'], impl?: string[]): TaskListItem => ({
  id, type: 'task', typeLabel: 'タスク', title, state: 'todo', stateLabel: null, version: 1, due: null, tags: [],
  turn, waitingFor: null, personal: false, own: false, actingFor: null, bundle: null, finishedAt: null, ...(impl ? { implements: impl } : {}),
})
const TASKS = MANUAL ? [
  item('task-aaa111', 'A社に見積を出す', 'mine', ['work']),
] : [
  item('task-aaa111', '台本を確認する', 'mine', ['work']),
  item('task-bbb222', '出演者に連絡', 'others', ['work']),
  item('meeting-ccc333', '定例会議', 'mine', ['outside_event']),
]
const ENTRIES = MANUAL ? [
  { name: '提案書_A社向け.pdf', path: `${ROOT}/営業部/提案書_A社向け.pdf`, isDirectory: false },
  { name: '訪問メモ_1123.md', path: `${ROOT}/営業部/訪問メモ_1123.md`, isDirectory: false },
] : [
  { name: '台本.pdf', path: `${ROOT}/企画/台本.pdf`, isDirectory: false },
  { name: '予算.xlsx', path: `${ROOT}/企画/予算.xlsx`, isDirectory: false },
]

function Preview() {
  const [lines, setLines] = useState<string[]>([])
  report = line => setLines(l => [...l, line])
  const [tab, setTab] = useState('files')
  const [menu, setMenu] = useState<{ entry: typeof ENTRIES[number]; x: number; y: number } | null>(null)
  const [fileAction, setFileAction] = useState<FileActionOpen | null>(null)
  const screens = usePluginScreens(COMPANY)
  // An inbox row of the AI's changes opening the plugin's screen at its record (AppShell `openPluginScreen`).
  const [at, setAt] = useState<PluginTabAt | null>(null)
  useCommandHandler('record.open', ({ recordId }) => report(`open record ${recordId}`))
  useCommandHandler('file.open', ({ path }) => report(`open file ${path}`))
  const plugins = pluginSlots({
    companyId: COMPANY, rootPath: ROOT, todayFolder: () => TODAY, plugins: screens, taskItems: TASKS, onFileAction: setFileAction,
    frameUrl: src => src.replace('acb-plugin://', '/__plugin/'), at,
  })
  const openAt = (recordId: string, companyId = COMPANY) => {
    const id = plugins.tabIdOf(REF.id)
    if (!id) return
    setAt(a => ({ companyId, pluginId: REF.id, recordId, visit: (a?.visit ?? 0) + 1 }))
    setTab(id)
  }
  const panels = [
    {
      id: 'files', title: 'ファイル', icon: FolderSimple, kind: 'list' as const, mount: 'always' as const,
      render: () => (
        <ul aria-label="ファイル" className="p-2 text-sm">
          {ENTRIES.map(e => (
            <li key={e.path}><button type="button" className="px-2 py-1" onContextMenu={ev => { ev.preventDefault(); setMenu({ entry: e, x: ev.clientX, y: ev.clientY }) }}>{e.name}</button></li>
          ))}
        </ul>
      ),
    },
    ...plugins.tabs,
  ]
  return (
    <main className="flex h-screen bg-white text-gray-900">
      <div className="flex w-[420px] border-r">
        <DestinationStrip panels={panels} activeId={resolveLeftPanel(tab, panels)} onSelect={setTab} />
        <div className="flex min-w-0 flex-1 flex-col"><LeftPanelScreens panels={panels} activeId={resolveLeftPanel(tab, panels)} /></div>
      </div>
      <div className="flex-1 overflow-auto">
        {MANUAL && <div data-testid="deal-top">
          <PersonStepButtons companyId={COMPANY} rootPath={ROOT} recordId={DEAL} />
          <ContinueStepButton companyId={COMPANY} rootPath={ROOT} recordId={DEAL} />
          <RecordPrepared companyId={COMPANY} rootPath={ROOT} recordId={DEAL} renderPrepared={() => null} renderFile={f => <FileLinkRow rootPath={ROOT} path={f.path} broken={f.broken} />}>{({ made }) => made}</RecordPrepared>
        </div>}
        <RecordCard companyId={COMPANY} rootPath={ROOT} recordId={MANUAL ? DEAL : 'program_plan-abc123'} renderSections={plugins.renderSections} />
        <button type="button" className="m-4 rounded border px-2 py-1 text-xs" onClick={() => openAt('program_plan-abc123')}>受け箱から記録つきで開く</button>
        <button type="button" className="m-4 rounded border px-2 py-1 text-xs" onClick={() => openAt('program_plan-other999', 'co-other')}>別の会社で記録つきで開いた</button>
        <button type="button" className="m-4 rounded border px-2 py-1 text-xs" onClick={() => setAt(null)}>記録を手放す</button>
        <ul aria-label="本体が受け取ったもの" className="p-4 text-xs">{lines.map((l, i) => <li key={i}>{l}</li>)}</ul>
      </div>
      {menu && (
        <ContextMenu
          position={{ x: menu.x, y: menu.y }}
          onClose={() => setMenu(null)}
          items={treeMenuItems(menu.entry, MANUAL ? `${ROOT}/営業部` : `${ROOT}/企画`, undefined, {
            newFile: () => {}, newFolderIn: () => {}, rename: () => {}, askDelete: () => {}, askDeleteMany: () => {},
            copyPath: () => {}, download: () => {}, closeContextMenu: () => setMenu(null), extraItems: plugins.fileMenuItems,
          }, (MANUAL ? (key: string) => i18n.t(key) : (key: string) => key) as never)}
        />
      )}
      {fileAction && screens.screens.length > 0 && (
        <PluginFileActionDialog
          companyId={COMPANY} action={fileAction.action} companyPath={fileAction.companyPath} isFolder={fileAction.isFolder}
          onOpen={target => { setFileAction(null); return plugins.openFromPlugin(target) }} onClose={() => setFileAction(null)}
          frameUrl={src => src.replace('acb-plugin://', '/__plugin/')}
        />
      )}
    </main>
  )
}

createRoot(document.getElementById('root')!).render(<Preview />)
