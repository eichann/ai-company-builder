// The new 受け箱's 「決めること」 (notifications.md "The new 受け箱"), additive channels:
//   inbox:decideWatch   the company whose switch is on in the main window (null: off) — read now and on the watcher's moments;
//                       the switch is the main window's alone: another window (a consultation's) neither sets nor clears it;
//                       `handed` asks 頼まれごと too (`?include=handed`: the member turned やること off, 「画面に出す物」)
//   inbox:decide        what main holds for it (DecideState: no session, never another company's)
// and the event inbox:decideChanged (main.ts sends it). The read itself is `decide-watch.ts`.

//   inbox:decideAiDone  「AI が済ませたもの」 of that company read now (GET /me/decide/ai-done; AiDoneState: never a session),
//                       only while its switch is on and 決めること has an answer — anything else, an older server's 404
//                       included, is `none` (the entry stays hidden)

import type { IpcRegistrar } from '../../ipc/registrar'
import type { DecideWatch } from './decide-watch'
import type { DecideReads } from '../../services/decide-reads'
import { AI_DONE_NONE, aiDoneStateOf, DECIDE_NONE } from '../../../shared/decide-inbox'

const str = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= 200

export function registerDecideIpc(ipc: IpcRegistrar, watch: DecideWatch, reads: Pick<DecideReads, 'aiDone'>, deps: { isMainWindow: (senderId: number) => boolean }): void {
  ipc.handle('inbox:decideWatch', async (event, companyId, handed) => {
    if (!deps.isMainWindow(event.sender.id)) return
    if (companyId !== null && !str(companyId)) return
    await watch.watch(companyId, handed === true)
  })
  ipc.handle('inbox:decide', (_event, companyId) => (str(companyId) ? watch.state(companyId) : DECIDE_NONE))
  ipc.handle('inbox:decideAiDone', async (_event, companyId) => {
    if (!str(companyId) || watch.state(companyId).status !== 'ready') return AI_DONE_NONE
    const shared = await reads.aiDone(companyId)
    // The switch turned off or another company since it was asked: nothing of it is shown.
    if (shared.discarded || watch.state(companyId).status !== 'ready') return AI_DONE_NONE
    return aiDoneStateOf(shared.value)
  })
}
