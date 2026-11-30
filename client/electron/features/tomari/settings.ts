// とまり's settings on this PC, per account (client/shared/tomari-settings.ts, piece T14): kept in config.json under
// `tomariSettings[<userId>]`, so another member signed in on this PC has their own. Nobody signed in: nothing read
// or written. The agent's last answer about the setting (T3's report) is kept for this app run only.
//
// For later wiring (T10, とまり's session): `compactionLength()` is what a turn passes as
// `contextCompaction.length`, `heard(agentId, report)` its `onSetting`.
import type { AgentId } from '../../../shared/agents/registry'
import type { CompactionSettingReport, ContextCompactionLength } from '../../../shared/agents/context-compaction'
import {
  applyTomariSettingsChange, readTomariSettings, type TomariCompactionHeard, type TomariSettings, type TomariSettingsView,
} from '../../../shared/tomari-settings'
import type { ConfigStore } from '../../services/config-store'

export interface TomariSettingsDeps {
  config: ConfigStore
  /** The signed-in member (services/session.ts); null = nobody. */
  userId: () => string | null
}

export interface TomariSettingsStore {
  /** The screen's view; null when nobody is signed in. */
  view(): TomariSettingsView | null
  /** A change from the screen; null when refused (not a step / key) or nobody is signed in. */
  change(change: unknown): TomariSettingsView | null
  /** The step とまり's next turn passes (the default when nobody is signed in or nothing was chosen). */
  compactionLength(): ContextCompactionLength
  /** The agent answered how the setting stands (a turn's `onSetting`): shown beside the setting. */
  heard(agentId: AgentId, report: CompactionSettingReport): void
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
    compactionLength() {
      const userId = deps.userId()
      return stored(userId ?? '').compaction
    },
    heard(agentId, report) {
      const userId = deps.userId()
      if (!userId) return
      heardBy.set(userId, { agentId, length: stored(userId).compaction, report })
    },
  }
}
