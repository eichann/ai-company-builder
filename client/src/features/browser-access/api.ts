// 「サイトを使えるようにする」's access to the main process (src/shared/ipc/electron-api.ts; client/shared/browser-access.ts): small
// ports, each function taking its port last.
import type { ElectronPort } from '../../shared/ipc/electron-api'
import type { BrowserAccessAskCall } from '../../../shared/browser-access'

/** The asker's own presses, from the window showing the consultation. */
export function myBrowserAccess(companyId: string, conversationId: string | null, call: BrowserAccessAskCall, port: ElectronPort<'myBrowserAccess'> = window.electronAPI) {
  return port.myBrowserAccess(companyId, conversationId, call)
}

type DecidePort = ElectronPort<'decideBrowserAccess'>
/** An owner / admin's card: read, or pressed on what they read. */
export function decideBrowserAccess(companyId: string, requestId: string, press: Parameters<DecidePort['decideBrowserAccess']>[2], port: DecidePort = window.electronAPI) {
  return port.decideBrowserAccess(companyId, requestId, press)
}

/** The consultation a request was asked from on this PC; null: not known here. */
export async function browserAccessConsultation(companyId: string, requestId: string, port: ElectronPort<'browserAccessConsultation'> = window.electronAPI): Promise<string | null> {
  try { return (await port.browserAccessConsultation(companyId, requestId)) ?? null } catch { return null }
}

/** The member's notices may have changed (a request asked, taken back or decided is one). */
export function onNoticesChanged(listener: (change: { companyId: string }) => void, port: ElectronPort<'onNotificationsChanged'> = window.electronAPI) {
  return port.onNotificationsChanged(listener)
}
