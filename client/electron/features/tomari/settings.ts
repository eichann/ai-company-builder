// とまり's settings on this PC, per account (client/shared/tomari-settings.ts, piece T14): kept in config.json under
// `tomariSettings[<userId>]`, so another member signed in on this PC has their own. Nobody signed in: nothing read
// or written. The agent's last answer about the setting (T3's report) is kept for this app run only.
//
// For later wiring (T10, とまり's session): `forTurn(agentId)` is what a turn passes as `contextCompaction` — the step
// and an `onSetting` bound to the account and step of that turn, so an answer that arrives after a sign-in switch or a
// change of step is never shown as another account's, nor as confirming the new step.
import type { AgentId } from '../../../shared/agents/registry'
import type { TurnContextCompaction } from '../../../shared/agents/context-compaction'
import {
  applyTomariSettingsChange, DEFAULT_TOMARI_COMPACTION, readTomariSettings, type TomariCompactionHeard, type TomariSettings, type TomariSettingsView,
} from '../../../shared/tomari-settings'
import type { ConfigStore } from '../../services/config-store'

export interface TomariSettingsDeps {
  config: ConfigStore
  /** The signed-in member (services/session.ts); null = nobody. */
  userId: () => string | null
}

export interface TomariSettingsStore {
  /** The signed-in member's 「とまりを使う」 (main's gate); false when nobody is signed in. */
  enabled(): boolean
  /** The screen's view; null when nobody is signed in. */
  view(): TomariSettingsView | null
  /** A change from the screen; null when refused (not a step / key) or nobody is signed in. */
  change(change: unknown): TomariSettingsView | null
  /**
   * What とまり's turn with `agentId` hands the agent: the member's step (the default when nobody is signed in or nothing
   * was chosen), and where the agent's answer about it goes (shown beside the setting, for that account and step).
   */
  forTurn(agentId: AgentId): Pick<TurnContextCompaction, 'length' | 'onSetting'>
}

export function createTomariSettings(deps: TomariSettingsDeps): TomariSettingsStore {
  const heardBy = new Map<string, TomariCompactionHeard>()

  const stored = (userId: string): TomariSettings => {
    const all = deps.config.load().tomariSettings
    return readTomariSettings(all && typeof all === 'object' && Object.prototype.hasOwnProperty.call(all, userId) ? all[userId] : undefined)
  }
  const viewOf = (userId: string): TomariSettingsView => ({
    settings: stored(userId), agentId: deps.config.authMode(), heard: heardBy.get(userId) ?? null,
  })

  return {
    enabled() {
      const userId = deps.userId()
      return userId ? stored(userId).enabled : false
    },
    view() {
      const userId = deps.userId()
      return userId ? viewOf(userId) : null
    },
    change(change) {
      const userId = deps.userId()
      if (!userId) return null
      const next = applyTomariSettingsChange(stored(userId), change)
      if (!next) return null
      const config = deps.config.load()
      const all = config.tomariSettings && typeof config.tomariSettings === 'object' ? config.tomariSettings : {}
      config.tomariSettings = { ...all, [userId]: next }
      deps.config.save(config)
      return viewOf(userId)
    },
    forTurn(agentId) {
      const userId = deps.userId()
      const length = userId ? stored(userId).compaction : DEFAULT_TOMARI_COMPACTION
      return {
        length,
        onSetting: report => { if (userId) heardBy.set(userId, { agentId, length, report }) },
      }
    },
  }
}
