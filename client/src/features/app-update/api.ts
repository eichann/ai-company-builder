import type { AppUpdateRequired } from '../../../shared/app-update'
import type { ElectronPort } from '../../shared/ipc/electron-api'

export type { AppUpdateRequired }

export type AppUpdateReads = ElectronPort<'getAppUpdateRequired' | 'onAppUpdateRequired'>
export type AppUpdateOutbound = ElectronPort<'openExternal'>

/**
 * Hears the server's refusal of this build: the one main already met (a window that loaded after it) and the next.
 * Returns the function that stops listening.
 */
export function onAppUpdateRequired(listener: (info: AppUpdateRequired) => void, reads: AppUpdateReads = window.electronAPI): () => void {
  let live = true
  const off = reads.onAppUpdateRequired(info => { if (live) listener(info) })
  void reads.getAppUpdateRequired().then(info => { if (live && info) listener(info) }).catch(() => {})
  return () => { live = false; off() }
}

/** The new app's download page, in the member's browser. */
export function openDownload(url: string, outbound: AppUpdateOutbound = window.electronAPI) {
  return outbound.openExternal(url)
}
