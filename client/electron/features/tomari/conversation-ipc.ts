// とまり's one conversation for the screen (features/tomari/session.ts, piece T10). Main window only: とまり is shown in
// the main window's chat and nowhere else (it never opens in a window of its own).
//   tomari:shown(companyId)                        whether anything of とまり shows (gate.ts: a member with 「とまりを使う」 on)
//   tomari:open(companyId)                         its conversation id, or not offered
//   tomari:getSession / saveSession / flushSession  the conversation in the chat's history shape (flush: on unload)
//   tomari:view(companyId)                         「とまりが覚えていること」 and 「ここで覚え直しました」
//   tomari:setMemoLine / forgetMemoLine / forgetAll  fix a line in place, 忘れて, 全部忘れる (a line already gone: nothing)
//   tomari:continue                                ［続ける］: the next turn is a new AI session with the memo
//   tomari:onScreen(companyId | null)              its conversation is (or is no longer) the one shown in the chat (T15)
import type { IpcRegistrar } from '../../ipc/registrar'
import type { TomariSession } from './session'
import type { TomariGate } from './gate'

const str = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= 200

export function registerTomariConversationIpc(ipc: IpcRegistrar, deps: {
  session: TomariSession
  gate: TomariGate
  isMainWindow: (senderId: number) => boolean
  /** The company whose とまり conversation the main window's chat shows now (null: none): the Mac notification waits (T15). */
  onScreen?: (companyId: string | null) => void
}): void {
  const { session, gate, isMainWindow } = deps
  const main = (event: { sender: { id: number } }) => isMainWindow(event.sender.id)
  // Whether anything of とまり shows for the member in this company (gate.ts): its settings, and later its call key and rows.
  ipc.handle('tomari:shown', (event, companyId) => (main(event) && str(companyId) ? gate.shown(companyId) : false))
  ipc.handle('tomari:open', (event, companyId) =>
    main(event) && str(companyId) ? session.open(companyId) : { offered: false, reason: 'not-allowed' } as const)
  ipc.handle('tomari:getSession', (event, companyId, conversationId) =>
    main(event) && str(companyId) && str(conversationId) ? session.session(companyId, conversationId) : null)
  ipc.handle('tomari:saveSession', (event, companyId, chat) => {
    if (!main(event) || !str(companyId)) throw new Error('とまりの会話ではありません。')
    return session.save(companyId, chat)
  })
  ipc.on('tomari:flushSession', (event, companyId, chat) => {
    try {
      if (!main(event) || !str(companyId)) throw new Error('とまりの会話ではありません。')
      event.returnValue = { result: session.save(companyId, chat) }
    } catch (error) { event.returnValue = { error: error instanceof Error ? error.message : '保存に失敗しました。' } }
  })
  ipc.handle('tomari:view', (event, companyId) => main(event) && str(companyId) ? session.view(companyId) : null)
  ipc.handle('tomari:setMemoLine', (event, companyId, lineId, text) =>
    main(event) && str(companyId) && str(lineId) && typeof text === 'string' ? session.setMemoLine(companyId, lineId, text) : null)
  ipc.handle('tomari:forgetMemoLine', (event, companyId, lineId) =>
    main(event) && str(companyId) && str(lineId) ? session.forgetMemoLine(companyId, lineId) : null)
  ipc.handle('tomari:forgetAll', (event, companyId, conversationId) =>
    main(event) && str(companyId) && str(conversationId) ? session.forgetAll(companyId, conversationId) : null)
  // The main window's only (another window never changes it); anything but a company id reads as 「not shown」.
  ipc.handle('tomari:onScreen', (event, companyId) => { if (main(event)) deps.onScreen?.(str(companyId) ? companyId : null) })
  ipc.handle('tomari:continue', (event, companyId, conversationId) =>
    main(event) && str(companyId) && str(conversationId) ? session.continueFresh(companyId, conversationId) : false)
}
