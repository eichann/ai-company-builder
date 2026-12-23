import type { ElectronPort } from '../../shared/ipc/electron-api'
import type { PluginPackageRef } from '../../../shared/plugin-bridge'
import type { BridgeDocumentsMakeArgs } from '../../../shared/plugin-bridge-ops'

/** A screen's bridge: its server calls, sent by main with the member's session, and its ［外で開く］ (main opens the page). */
export type PluginBridgePort = ElectronPort<'callPluginBridge' | 'openPluginOutside'>

/** `pressed`: the call arrived with the person's press, on a screen of `ui.app` 3 on (bridge-host.ts); only then is it sent. */
export function callPluginBridge(companyId: string, plugin: PluginPackageRef, op: string, args: unknown, port: PluginBridgePort = window.electronAPI, pressed = false) {
  return port.callPluginBridge(companyId, plugin, op, args, pressed ? true : undefined)
}

/** A screen's ［外で開く］: main asks for the record's page on its outside service and opens it (the URL never comes here). */
export function openPluginOutside(companyId: string, plugin: PluginPackageRef, recordId: string, port: PluginBridgePort = window.electronAPI) {
  return port.openPluginOutside(companyId, plugin, recordId)
}

/** Makes one of the plugin's documents from a record (main asks the server) and keeps it in the member's 今日のフォルダ. */
export function makePluginDocument(companyId: string, plugin: PluginPackageRef, args: BridgeDocumentsMakeArgs, rootPath: string, todayFolder: string, port: ElectronPort<'makePluginDocument'> = window.electronAPI) {
  return port.makePluginDocument(companyId, plugin, args, rootPath, todayFolder)
}

/** Which screens the company's plugins put in the four slots (read on this computer: verified kept packages). */
export type PluginScreensPort = ElectronPort<'getPluginScreens' | 'onPluginsChanged'>

export function getPluginScreens(companyId: string, port: PluginScreensPort = window.electronAPI) {
  return port.getPluginScreens(companyId)
}

export function onPluginsChanged(callback: (change: { companyId: string }) => void, port: PluginScreensPort = window.electronAPI) {
  return port.onPluginsChanged(callback)
}
