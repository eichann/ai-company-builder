// とまり's settings on this PC (features/tomari/settings.ts, piece T14): Settings → 「AI に任せること」's とまり part.
//   tomari:settings             the member's own settings, the agent in use and its last answer (null = nobody signed in)
//   tomari:setSettings(change)  「とまりを使う」, a step or a key; anything else is refused (null), never stored
import type { IpcRegistrar } from '../../ipc/registrar'
import type { TomariSettingsStore } from './settings'

export function registerTomariIpc(ipc: IpcRegistrar, settings: TomariSettingsStore, deps: {
  /** 「とまりを使う」 was turned off and kept: main closes とまり's conversation (session.ts `closeAll`). */
  switchedOff?: () => void
} = {}): void {
  ipc.handle('tomari:settings', () => settings.view())
  ipc.handle('tomari:setSettings', (_event, change) => {
    const view = settings.change(change)
    if (view && !view.settings.enabled) deps.switchedOff?.()
    return view
  })
}
