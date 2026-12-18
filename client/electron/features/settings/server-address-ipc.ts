// This computer's server address, changed only by main (audit 2026-12-05 High #3). The renderer
// proposes an address; main checks it (services/server-address.ts: the origin alone, https or
// this computer's own http, a public host, an ACB answer without a redirect), asks the member in
// a native dialog that names it, and only then leaves the old server (sign-out, everything kept
// for the old session) and saves the new one. A renderer call alone never changes it.
// ipc-and-main-process.md "This computer's server address".
//   config:setServerUrl, config:validateServerUrl

import type { IpcRegistrar } from '../../ipc/registrar'
import { checkServerAddress, sameServer, type ConfirmServerChange, type ServerCheck } from '../../services/server-address'

export interface ServerAddressDeps {
  /** The configured server ('' when none). */
  currentServer: () => string
  /** Make `origin` this computer's server (config.json). */
  saveServer: (origin: string) => void
  /** The member's answer in main's own dialog (services/server-address.ts createServerChangeConfirm). */
  confirm: ConfirmServerChange
  /**
   * Before another server is saved: sign out of `previous` and drop everything kept for its
   * session (cookies, tokens, per-server state). The new server is saved only after this ran.
   */
  leaveServer: (previous: string) => Promise<void>
  /** Default: services/server-address.ts checkServerAddress. */
  check?: (raw: unknown) => Promise<ServerCheck>
}

export const SERVER_CHANGE_CANCELLED = 'つなぎ先は変えていません。'
export const SERVER_CHANGE_BUSY = 'つなぎ先を確かめているところです。終わってから、もう一度押してください。'
export const SERVER_CHANGED_MEANWHILE = 'つなぎ先が別の操作で変わったため、変えませんでした。画面のつなぎ先を確かめて、もう一度押してください。'

export function registerServerAddressIpc(ipc: IpcRegistrar, deps: ServerAddressDeps): void {
  const check = deps.check ?? (raw => checkServerAddress(raw))
  // One change at a time: a second call while the member is still being asked is refused.
  let changing = false

  // The screen's check before it proposes an address: never a fetch main would not make itself
  // (the same check as the change; no private host, no redirect, a short timeout).
  ipc.handle('config:validateServerUrl', async (_, url: string) => {
    const result = await check(url)
    return result.valid
      ? { valid: true, serverName: result.serverName, ...(result.version ? { version: result.version } : {}) }
      : { valid: false, error: result.error }
  })

  ipc.handle('config:setServerUrl', async (_, url: string) => {
    if (changing) return { success: false, error: SERVER_CHANGE_BUSY }
    changing = true
    try {
      const result = await check(url)
      if (!result.valid) return { success: false, error: result.error }
      const previous = deps.currentServer()
      if (sameServer(result.origin, previous)) return { success: true }
      if (!(await deps.confirm(result.origin, previous))) return { success: false, error: SERVER_CHANGE_CANCELLED }
      // Another step (an invitation link) saved a server while the member was asked: not over it.
      if (deps.currentServer() !== previous) return { success: false, error: SERVER_CHANGED_MEANWHILE }
      if (previous) await deps.leaveServer(previous)
      deps.saveServer(result.origin)
      return { success: true }
    } finally {
      changing = false
    }
  })
}
