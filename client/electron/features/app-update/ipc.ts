// The server refused this build as older than its minimum (server.md "The minimum app version"): main keeps the
// refusal (client-identity.ts hands every one here, with the server it came from) and the renderer shows
// 「アプリを新しくしてください」 from it — `appUpdate:required` (main.ts sends it) and `appUpdate:state` for a window that
// loaded after. It belongs to that server: once the member points the app at another one it is not shown, and a late
// answer from the earlier server is not taken.
//   appUpdate:state

import type { IpcRegistrar } from '../../ipc/registrar'
import type { AppUpdateRequired } from '../../../shared/app-update'

export interface AppUpdateNotice {
  /** A refusal met by a call to `origin`; `changed` (main.ts: the window event) runs once per server, and only for this computer's server now. */
  required(info: AppUpdateRequired, origin: string, changed: (info: AppUpdateRequired) => void): void
}

function originOf(url: string): string | null {
  try { return new URL(url).origin } catch { return null }
}

export function registerAppUpdateIpc(ipc: IpcRegistrar, getServerUrl: () => string): AppUpdateNotice {
  let current: { origin: string; info: AppUpdateRequired } | null = null
  const ofThisServer = () => (current && current.origin === originOf(getServerUrl()) ? current.info : null)
  ipc.handle('appUpdate:state', () => ofThisServer())
  return {
    required(info, origin, changed) {
      if (origin !== originOf(getServerUrl())) return
      if (current?.origin === origin) return
      current = { origin, info }
      changed(info)
    },
  }
}
