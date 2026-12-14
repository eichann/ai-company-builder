// The server refused this build as older than its minimum (server.md "The minimum app version"): main keeps the
// refusal from the first server answer that carried it (client-identity.ts hands every one here) and the renderer
// shows 「アプリを新しくしてください」 from it — `appUpdate:required` (main.ts sends it) and `appUpdate:state` for a
// window that loaded after. Kept until the app quits: a build does not get newer while it runs.
//   appUpdate:state

import type { IpcRegistrar } from '../../ipc/registrar'
import type { AppUpdateRequired } from '../../../shared/app-update'

export interface AppUpdateNotice {
  /** A refusal met by any server call; `changed` (main.ts: the window event) runs only for the first one. */
  required(info: AppUpdateRequired, changed: (info: AppUpdateRequired) => void): void
}

export function registerAppUpdateIpc(ipc: IpcRegistrar): AppUpdateNotice {
  let current: AppUpdateRequired | null = null
  ipc.handle('appUpdate:state', () => current)
  return {
    required(info, changed) {
      if (current) return
      current = info
      changed(info)
    },
  }
}
