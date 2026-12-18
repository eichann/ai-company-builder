// 気づき, the watch (notifications.md "気づき in the app"): what main read for the company on screen.
//   insights:state      the company's watch as main last read it (no session, ever; another company: nothing)
//   insights:refresh    the panel asks: read now when the answer is older than a minute, then answer it
//   insights:mark       a card's press — 後回し / 要らない / which button opened something — sent with the session
//   insights:tuning     the member's own tuning of this company on this PC (`tuning.ts`; the defaults when none)
//   insights:setTuning  keep a tuning (only what `readInsightTuning` takes; else nothing kept), then read again with it
// Everything goes with the member's session, which stays in main; the input is checked in `watch.ts` / `tuning.ts`
// before any call.

import type { IpcRegistrar } from '../../ipc/registrar'
import type { InsightsWatch } from './watch'
import type { InsightTuningStore } from './tuning'
import { NO_INSIGHTS } from '../../../shared/insights'

const str = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= 200

export function registerInsightsIpc(ipc: IpcRegistrar, watch: InsightsWatch, tuning: InsightTuningStore): void {
  ipc.handle('insights:state', (_event, companyId) => (str(companyId) ? watch.state(companyId) : NO_INSIGHTS))
  ipc.handle('insights:refresh', (_event, companyId) => (str(companyId) ? watch.refreshNow(companyId) : NO_INSIGHTS))
  ipc.handle('insights:mark', (_event, companyId, key, input) => watch.mark(companyId, key, input))
  ipc.handle('insights:tuning', (_event, companyId) => tuning.get(companyId))
  ipc.handle('insights:setTuning', async (_event, companyId, next) => {
    const kept = tuning.set(companyId, next)
    if (kept && typeof companyId === 'string') await watch.tuningChanged(companyId)
    return kept
  })
}
