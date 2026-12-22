import type { ElectronPort } from '../../shared/ipc/electron-api'
import type { PluginPackageRef } from '../../../shared/plugin-bridge'

/** One call of a plugin screen's bridge, sent by main with the member's session (plugin-frame.md). */
/** A screen's bridge: its server calls, and its ［外で開く］ (main opens the page). */
export type PluginBridgePort = ElectronPort<'callPluginBridge' | 'openPluginOutside'>

export function callPluginBridge(companyId: string, plugin: PluginPackageRef, op: string, args: unknown, port: PluginBridgePort = window.electronAPI) {
  return port.callPluginBridge(companyId, plugin, op, args)
}

/** A screen's ［外で開く］: main asks for the record's page on its outside service and opens it (the URL never comes here). */
export function openPluginOutside(companyId: string, plugin: PluginPackageRef, recordId: string, port: PluginBridgePort = window.electronAPI) {
  return port.openPluginOutside(companyId, plugin, recordId)
}

/** Which screens the company's plugins put in the four slots (read on this computer: verified kept packages). */
export type PluginScreensPort = ElectronPort<'getPluginScreens' | 'onPluginsChanged'>

export function getPluginScreens(companyId: string, port: PluginScreensPort = window.electronAPI) {
  return port.getPluginScreens(companyId)
}

export function onPluginsChanged(callback: (change: { companyId: string }) => void, port: PluginScreensPort = window.electronAPI) {
  return port.onPluginsChanged(callback)
}
