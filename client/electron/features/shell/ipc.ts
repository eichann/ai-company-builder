// Opening a link in the member's browser or mail app (http / https / mailto, and
// a built-in connector's desktop-app link in its declared shape: external-url.ts).
//   shell:openExternal
//
// It lived in features/tools/ipc.ts with the skills' web-app tools (tools:start /
// tools:stop), removed on 2026-12-13; the link opener stays for everything else.

import { EXTERNAL_LINK_REFUSED, isExternalUrlAllowed } from '../../external-url'
import type { IpcRegistrar } from '../../ipc/registrar'
import type { DesktopShell } from '../ports'

export interface ShellDeps {
  shell: Pick<DesktopShell, 'openExternal'>
}

export function registerShellIpc(ipc: IpcRegistrar, { shell }: ShellDeps): void {
  ipc.handle('shell:openExternal', async (_, url: string) => {
    try {
      // Web pages, mail and a built-in connector's desktop-app link in its declared shape only
      // (external-url.ts): file:, javascript: or another app's scheme would open local files or launch other programs.
      if (!isExternalUrlAllowed(url)) return { success: false, error: EXTERNAL_LINK_REFUSED }
      await shell.openExternal(url)
      return { success: true }
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : 'Unknown error' }
    }
  })
}
