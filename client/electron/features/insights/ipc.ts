// 気づき, the watch (notifications.md "気づき in the app"): what main read for the company on screen.
//   insights:state    the company's watch as main last read it (no session, ever; another company: nothing)
//   insights:refresh  the panel asks: read now when the answer is older than a minute, then answer it
//   insights:mark     a card's press — 後回し / 要らない / which button opened something — sent with the session
// Everything goes with the member's session, which stays in main; the input is checked in `watch.ts` before any call.

import type { IpcRegistrar } from '../../ipc/registrar'
import type { InsightsWatch } from './watch'
import { NO_INSIGHTS } from '../../../shared/insights'

const str = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= 200

export function registerInsightsIpc(ipc: IpcRegistrar, watch: InsightsWatch): void {
  ipc.handle('insights:state', (_event, companyId) => (str(companyId) ? watch.state(companyId) : NO_INSIGHTS))
  ipc.handle('insights:refresh', (_event, companyId) => (str(companyId) ? watch.refreshNow(companyId) : NO_INSIGHTS))
  ipc.handle('insights:mark', (_event, companyId, key, input) => watch.mark(companyId, key, input))
}
