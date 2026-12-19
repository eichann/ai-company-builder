// The server address from an invitation's 「アプリを開く」 link (管理画面の見直し 2-2: the member
// never types it). The shell (main.ts) hands every link it receives to `offer`; nothing is
// used until the member has seen the address and pressed 「つなぐ」:
//   - only https server addresses (http on this computer) pass link.ts;
//   - only while the app has no server yet — a link never switches a configured app to
//     another server (that stays a deliberate change in 設定);
//   - the renderer never names the address it accepts: `appLink:acceptServer` saves the
//     one main holds, after that server answered as an ACB server. The renderer passes the
//     address it showed only as a confirmation: a different (or missing) one is refused, so a
//     newer link that arrived between the screen's last look and the press is never used
//     (the press also signs in: the password goes to that address right after);
//   - main also asks the member in its own dialog naming the address before it is saved
//     (audit 2026-12-05 High #3: a renderer call alone never sets the server), and the check is
//     services/server-address.ts's (public host, no redirect, short timeout).
//   appLink:serverOffer, appLink:acceptServer, appLink:dismissServer

import type { IpcRegistrar } from '../../ipc/registrar'
import { serverFromAppLink } from './link'
import { checkServerAddress, type ConfirmServerChange } from '../../services/server-address'
import type { SafeLog } from '../../app-log'

export interface AppLinkDeps {
  /** The configured server ('' when none). */
  currentServer: () => string
  /** Make `origin` the app's server (config.json). */
  saveServer: (origin: string) => void
  /** Whether `origin` answers as an ACB server (default: services/server-address.ts checkServerAddress). */
  checkServer?: (origin: string) => Promise<boolean>
  /** The member's answer in main's own dialog naming the address (services/server-address.ts). */
  confirm: ConfirmServerChange
  log?: Pick<SafeLog, 'warn'>
}

export interface AppLinks {
  /** A link the app was opened with (open-url, a second instance's or the first launch's arguments). */
  offer(raw: unknown): void
}

export const APP_LINK_NO_OFFER = '招待のリンクの情報がありません。招待のページの［アプリを開く］をもう一度押してください。'
export const APP_LINK_ALREADY_SET = 'このアプリには、すでにサーバーが設定されています。'
export const APP_LINK_CHANGED = '招待のリンクが新しくなりました。画面のつなぎ先を確かめて、もう一度押してください。'
export const APP_LINK_DECLINED = 'つなぎ先は変えていません。'
export const APP_LINK_NOT_ACB = 'このアドレスにつながらないか、AI Company Builder のサーバーではありません。インターネットにつながっているか確かめて、もう一度押してください。'

async function answersAsAcb(origin: string): Promise<boolean> {
  return (await checkServerAddress(origin)).valid
}

export function registerAppLinkIpc(ipc: IpcRegistrar, deps: AppLinkDeps): AppLinks {
  const { currentServer, saveServer, checkServer = answersAsAcb, confirm, log = { warn: () => {} } } = deps
  let pending: string | null = null

  ipc.handle('appLink:serverOffer', () => {
    if (currentServer()) pending = null
    return pending ? { server: pending } : null
  })

  ipc.handle('appLink:acceptServer', async (_event, shown?: unknown) => {
    const origin = pending
    if (!origin) return { success: false, error: APP_LINK_NO_OFFER }
    // Only the address the member saw: the renderer says which one it showed, main never uses it.
    if (shown !== origin) return { success: false, error: APP_LINK_CHANGED }
    if (currentServer()) {
      pending = null
      return { success: false, error: APP_LINK_ALREADY_SET }
    }
    if (!(await checkServer(origin))) return { success: false, error: APP_LINK_NOT_ACB }
    // A newer link may have replaced the offer while the check ran: use only what was shown and checked.
    if (pending !== origin || currentServer()) return { success: false, error: APP_LINK_NO_OFFER }
    // Main's own question, naming the address: the renderer's press alone never saves it.
    if (!(await confirm(origin, ''))) return { success: false, error: APP_LINK_DECLINED }
    if (pending !== origin || currentServer()) return { success: false, error: APP_LINK_NO_OFFER }
    saveServer(origin)
    pending = null
    return { success: true }
  })

  ipc.handle('appLink:dismissServer', () => { pending = null })

  return {
    offer(raw) {
      const server = serverFromAppLink(raw)
      if (!server) {
        log.warn('App link: refused (not an https server address)')
        return
      }
      const current = currentServer()
      if (current) {
        if (current.replace(/\/+$/, '') !== server) log.warn('App link: a server is already set; the link was ignored')
        return
      }
      pending = server
    },
  }
}
