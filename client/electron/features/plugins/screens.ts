// A business plugin's screens for the app's four slots (stage 4b, plan A6, plugin-frame.md
// "The four slots"):
//   plugins:screens   the screens of the plugins a company lists now and this app keeps, verified
//
// Read from each kept package's own `plugin.yaml`, handed over by the same check as every file the frame
// is served (protocol.ts: listed for this company now, the folder equal to its fingerprint), so a
// plugin turned off, a version the operator stopped (no longer listed) or a folder that does not
// match shows no slot. Only the `current` version of each plugin has screens; a `pinned` one is
// kept for the steps of older work only. Only the main window may ask.

import { BROWSER_KEY } from '../../../../shared/core/plugin-browser-declaration'
import { COMPANY_ID_RE, isStr } from '../../../../shared/core/plugin-declaration-rules'
import { PLUGIN_CONTRACT_V2 } from '../../../../shared/core/plugin-declaration'
import { PLUGIN_PEEK_STATE_GROUPS, UI_ENTRY_RE } from '../../../../shared/core/plugin-flow-declaration'
import { PLUGIN_FILE_KINDS } from '../../../../shared/core/plugin-file-kinds'
import { isYamlMap, parseYamlLite, type YamlValue } from '../../../../shared/core/yaml-lite'
import type { DistributedPlugin } from '../../../../shared/types/plugins'
import type { PluginPackageRef } from '../../../shared/plugin-bridge'
import { APP_UI_VERSION } from '../../../shared/plugin-bridge-ops'
import type { PluginScreens, PluginScreensResult } from '../../../shared/plugin-screens'
import type { IpcRegistrar } from '../../ipc/registrar'

/**
 * The screens of one kept package, from its verified declaration and file list. Only a business plugin of contract 2 or
 * later whose declaration names this package (same id and version), declares `ui`, and whose every readable frame entry
 * is a file of the verified package has any; anything else answers null (no slot).
 *
 * The declaration's places are read leniently: the server read it all when it took the plugin, and the package is
 * proved to be that one, so a word this app does not know elsewhere is passed over and hides nothing. A place this app
 * cannot show (it needs a later app, `ui.app`, or is not written as this app reads it) is kept with `entry: null`: its
 * frame is not run, and the person reads that the app needs an update. Never a frame outside the package's `ui/`.
 */
export function screensOfPackage(ref: PluginPackageRef, manifestText: string, files: ReadonlySet<string>): PluginScreens | null {
  const yaml = parseYamlLite(manifestText)
  if (!yaml.ok || !isYamlMap(yaml.value)) return null
  const m = yaml.value
  if (m.service !== undefined || m[BROWSER_KEY] !== undefined || typeof m.contract !== 'number' || m.contract < PLUGIN_CONTRACT_V2) return null
  if (m.id !== ref.id || m.version !== ref.version || m.ui === undefined) return null
  const label = isStr(m.label) ? m.label : ref.id
  const ui = isYamlMap(m.ui) ? m.ui : null
  const needs = ui?.app ?? 1
  const later = typeof needs !== 'number' || needs > APP_UI_VERSION
  const entry = (v: YamlValue | undefined): string | null => (typeof v === 'string' && UI_ENTRY_RE.test(v) ? v : null)

  const listOf = (v: YamlValue | undefined): Array<{ [k: string]: YamlValue } | null> => (v === undefined || v === null ? [] : Array.isArray(v) ? v.map(x => (isYamlMap(x) ? x : null)) : [null])
  const sections = listOf(ui?.record_sections).map(s => (s && isStr(s.type) ? { type: s.type, label: isStr(s.label) ? s.label : label, entry: entry(s.entry) } : null))
  const actions = listOf(ui?.file_actions).map(a => (a && isStr(a.label) && Array.isArray(a.kinds) && a.kinds.some(k => (PLUGIN_FILE_KINDS as readonly unknown[]).includes(k)) ? { label: a.label, entry: entry(a.entry), kinds: a.kinds.filter(isStr) } : null))
  const t = ui && isYamlMap(ui.tab) ? ui.tab : null
  const peek = ui && isYamlMap(ui.peek) && isStr(ui.peek.implements) && isStr(ui.peek.state_group) && PLUGIN_PEEK_STATE_GROUPS.includes(ui.peek.state_group)
    ? { implements: ui.peek.implements, stateGroup: ui.peek.state_group } : null
  // With no tab, a place this app cannot name, or a later app's declaration with none it knows, is said on a tab under the
  // plugin's name. (A new kind of place comes with a later `ui.app`, so a declared tab says it then.)
  const unplaced = !ui || [...sections, ...actions].includes(null) || (later && sections.length + actions.length === 0)
  const tab = t || (ui && ui.tab !== undefined) || unplaced ? { label: isStr(t?.label) ? t.label : label, icon: isStr(t?.icon) ? t.icon : 'PuzzlePiece', entry: t ? entry(t.entry) : null } : null

  const all = [...(tab ? [tab] : []), ...sections, ...actions].filter(p => p !== null)
  // The shelf checked this already; a kept folder that lacks one is not the package the company chose.
  if (all.length === 0 || all.some(p => p.entry !== null && !files.has(p.entry))) return null
  const shown = <P extends { entry: string | null }>(p: P): P => (later ? { ...p, entry: null } : p)
  return {
    plugin: { id: ref.id, version: ref.version }, label, uiApp: typeof needs === 'number' ? needs : 1, tab: tab && shown(tab), peek,
    recordSections: sections.filter(s => s !== null).map(shown), fileActions: actions.filter(a => a !== null).map(shown),
  }
}

export interface PluginScreensDeps {
  /** What the company's agent policy lists now (asked of the server when nothing is known yet); null = unknown. */
  listed: (companyId: string) => Promise<DistributedPlugin[] | null>
  /** Settles when the packages being fetched are kept (or not). */
  settled: () => Promise<void>
  /** A kept package's verified declaration and files for this company, or null (protocol.ts `declaration`). */
  declaration: (companyId: string, ref: PluginPackageRef) => Promise<{ manifest: string; files: Set<string> } | null>
  isMainWindow: (senderId: number) => boolean
  settleTimeoutMs?: number
}

export function createPluginScreens(deps: PluginScreensDeps) {
  return {
    async list(companyId: unknown): Promise<PluginScreensResult> {
      if (typeof companyId !== 'string' || !COMPANY_ID_RE.test(companyId)) return { success: false, error: '入力が正しくありません。' }
      const listed = (await deps.listed(companyId))?.filter(p => p.use === 'current') ?? []
      if (listed.length === 0) return { success: true, screens: [] }
      let timer: ReturnType<typeof setTimeout> | undefined
      await Promise.race([deps.settled(), new Promise<void>(resolve => { timer = setTimeout(resolve, deps.settleTimeoutMs ?? 10_000) })])
      clearTimeout(timer)
      const screens: PluginScreens[] = []
      for (const p of listed) {
        const ref = { id: p.id, version: p.version }
        const kept = await deps.declaration(companyId, ref)
        const s = kept ? screensOfPackage(ref, kept.manifest, kept.files) : null
        if (s) screens.push(s)
      }
      return { success: true, screens }
    },
  }
}

export function registerPluginScreensIpc(ipc: IpcRegistrar, deps: PluginScreensDeps) {
  const screens = createPluginScreens(deps)
  ipc.handle('plugins:screens', (event, companyId) => {
    if (!deps.isMainWindow(event.sender.id)) return { success: true, screens: [] }
    return screens.list(companyId)
  })
}
