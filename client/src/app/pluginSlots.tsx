// The four plugin slots composed into the screen (stage 4b, plan A6, plugin-frame.md "The four
// slots"): ① left tabs with ② their peek, ③ record card sections, ④ file menu items. The plugins
// feature draws the frames; the workspace, records, tasks and files features only offer a slot.
import { Suspense, type ReactNode } from 'react'
import type { BridgeFrameOpen, PluginBridgeAnswer } from '../../shared/plugin-bridge-ops'
import type { TaskListItem } from '../../shared/tasks'
import { runCommand } from '../shared/commands/commands'
import type { Destination } from '../shared/frame/destinations'
import { leftPanel, type LeftPanel } from '../features/workspace/leftPanels'
import type { FileMenuExtraItem } from '../features/files/contextMenuItems'
import type { PluginScreensState } from '../features/plugins/hooks/usePluginScreens'
import { fileActionsFor, peekItems, pluginTabId, pluginTabs, recordSectionsFor, type FileActionSlot } from '../features/plugins/model'
import { pluginIcon } from '../features/plugins/pluginIcons'
import type { DemoStandIns } from '../features/plugins/bridge-host'
import { LazyPluginPeek as PluginPeek, LazyPluginRecordSections as PluginRecordSections, LazyPluginTabPanel as PluginTabPanel } from '../features/plugins/components/LazyPluginSlots'
import { companyPathOf } from '../features/tasks/model'
import { consultationCommand } from '../features/plugins/consultationCommand'
import { makePluginDocument } from '../features/plugins/api'

/** A file action the member chose: shown in a dialog with the plugin's frame. */
export interface FileActionOpen {
  action: FileActionSlot
  companyPath: string
  isFolder: boolean
}

interface Args {
  companyId: string | undefined
  rootPath: string | null | undefined
  /** The member's 今日のフォルダ, where a document a screen makes is kept; null: no department on this PC to hold it. */
  todayFolder: () => string | null
  plugins: PluginScreensState
  /** The member's task list (the peek lists from it). */
  taskItems: readonly TaskListItem[]
  onFileAction: (open: FileActionOpen) => void
  /** Preview pages only: where `acb-plugin://` is served (Chromium there cannot load the scheme). */
  frameUrl?: (src: string) => string
  /** Preview pages only: ops the app does not have yet, answered by the page (bridge-host.ts `demoStandIns`). */
  demoStandIns?: DemoStandIns
  /** Preview pages only: makes and shows a screen's document itself, where there is no folder to keep it in. */
  previewDocument?: (args: { recordId: string; document: string }) => Promise<PluginBridgeAnswer>
  /** The plugin tab last opened at a record, told to its frame — only in the company it was opened in. */
  at?: PluginTabAt | null
  /** What the core draws above every plugin's screen (the 「ブラウザ操作」 cards waiting for the member); absent: nothing. */
  above?: () => ReactNode
}

/** A plugin's tab opened at a record (an inbox row of the AI's changes); `visit` is one per opening. */
export interface PluginTabAt { companyId: string; pluginId: string; recordId: string; visit: number }

const OK: PluginBridgeAnswer = { ok: true, data: null }
const refuse = (message: string): PluginBridgeAnswer => ({ ok: false, error: { code: 'NOT_AVAILABLE', message } })

export function pluginSlots({ companyId, rootPath, todayFolder, plugins, taskItems, onFileAction, frameUrl, demoStandIns, previewDocument, at, above }: Args) {
  // `ui.open` from a frame: the core opens it where it would open it anyway, with the member's own rights.
  const makeDocument = async ({ plugin, recordId, document }: Extract<BridgeFrameOpen, { target: 'new_document' }>): Promise<PluginBridgeAnswer> => {
    if (previewDocument) return previewDocument({ recordId, document })
    const folder = todayFolder()
    if (!companyId || !rootPath || !folder) return refuse('このPCにダウンロードしている部署がないため、資料を置けません。設定でダウンロードしてください。')
    const made = await makePluginDocument(companyId, plugin, { recordId, document }, rootPath, folder)
    if (!made.ok) return made
    void runCommand('file.open', { path: made.data.path }).catch(() => {})
    return { ok: true, data: { name: made.data.name } }
  }
  const openFromPlugin = (target: BridgeFrameOpen): PluginBridgeAnswer | Promise<PluginBridgeAnswer> => {
    if (target.target === 'new_document') return makeDocument(target)
    if (target.target === 'record') {
      void runCommand('record.open', { recordId: target.recordId }).catch(() => {})
      return OK
    }
    if (target.target === 'consultation') {
      const command = consultationCommand(target, taskItems.find(i => i.id === target.recordId)?.title)
      void runCommand(command.id, command.args).catch(() => {})
      return OK
    }
    if (!rootPath) return refuse('いまは開けません。')
    void runCommand('file.open', { path: `${rootPath}/${target.path}` }).catch(() => {})
    return OK
  }

  const tabs: LeftPanel[] = !companyId ? [] : pluginTabs(plugins.screens).map(screen => {
    const peeked = screen.peek ? peekItems(screen.peek, taskItems) : null
    // A business plugin's screen takes the whole left side, like Skill; its manifest declares the rest.
    const destination: Destination = { id: pluginTabId(screen.plugin), title: () => screen.tab.label, icon: pluginIcon(screen.tab.icon), kind: 'wide', mount: 'once-opened' }
    return leftPanel(destination, {
      className: 'flex',
      badgeCount: peeked && screen.peek?.stateGroup === 'mine' ? peeked.length : null,
      render: () => <Suspense fallback={null}><PluginTabPanel companyId={companyId} screen={screen} failed={plugins.failed} onOpen={openFromPlugin} frameUrl={frameUrl} demoStandIns={demoStandIns}
        at={at?.companyId === companyId && at.pluginId === screen.plugin.id ? { recordId: at.recordId, visit: at.visit } : undefined} above={above?.()} /></Suspense>,
      peek: peeked ? () => <Suspense fallback={null}><PluginPeek screen={screen} items={peeked} onOpenRecord={recordId => { void runCommand('record.open', { recordId }).catch(() => {}) }} /></Suspense> : undefined,
    })
  })

  const renderSections = (record: { id: string; type: string }): ReactNode => {
    if (!companyId) return null
    const sections = recordSectionsFor(plugins.screens, record.type)
    return sections.length > 0 ? <Suspense fallback={null}><PluginRecordSections companyId={companyId} recordId={record.id} sections={sections} onOpen={openFromPlugin} frameUrl={frameUrl} demoStandIns={demoStandIns} /></Suspense> : null
  }

  const fileMenuItems = (entry: { path: string; isDirectory: boolean; notDownloaded?: boolean }): FileMenuExtraItem[] => {
    const companyPath = rootPath ? companyPathOf(entry.path, rootPath) : null
    if (!companyPath) return []
    return fileActionsFor(plugins.screens, { companyPath, isDirectory: entry.isDirectory, notDownloaded: entry.notDownloaded })
      .map(action => ({ label: action.label, run: () => onFileAction({ action, companyPath, isFolder: entry.isDirectory }) }))
  }

  /** The left tab of a plugin's screen, or null when this app shows none for it. */
  const tabIdOf = (pluginId: string): string | null => {
    const screen = companyId ? pluginTabs(plugins.screens).find(s => s.plugin.id === pluginId) : undefined
    return screen ? pluginTabId(screen.plugin) : null
  }

  return { tabs, renderSections, fileMenuItems, openFromPlugin, tabIdOf }
}
