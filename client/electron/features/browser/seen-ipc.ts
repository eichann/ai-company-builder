// ［状況を見る］ on a record's card and the press that confirms the place (seen.ts): the member's own, from the app's main
// window only. The renderer names a record and a field; the page, the number and the words are main's.
import type { IpcInvokeEvent, IpcMessageEvent, IpcRegistrar } from '../../ipc/registrar'
import type { SeenOutcome } from '../../../shared/seen-on-site'
import type { BrowserLookWhy } from '../../../shared/browser-look'
import type { createSeenOnSite } from './seen'

export interface SeenOnSiteIpcDeps<E> {
  seen: ReturnType<typeof createSeenOnSite<BrowserLookWhy>>
  fromMainWindow: (event: E) => boolean
  /** The company's policy (which sites, which guards) read now, before anything is opened. */
  refresh: (companyId: string) => Promise<unknown>
}

const id = (v: unknown): v is string => typeof v === 'string' && /^[A-Za-z0-9_-]{1,100}$/.test(v)

export function registerSeenOnSiteIpc<E extends IpcInvokeEvent>(ipc: IpcRegistrar<E, IpcMessageEvent>, { seen, fromMainWindow, refresh }: SeenOnSiteIpcDeps<E>): void {
  const refused: SeenOutcome = { kind: 'not-looked', why: 'no-record' }
  ipc.handle('seenOnSite:look', async (event, companyId, recordId, field) => {
    if (!fromMainWindow(event) || !id(companyId) || !id(recordId) || typeof field !== 'string' || field.length > 100) return refused
    await refresh(companyId).catch(() => undefined)
    return seen.look({ companyId, recordId, field, person: true })
  })
  ipc.handle('seenOnSite:keep', (event, companyId, heldId) =>
    fromMainWindow(event) && id(companyId) && id(heldId) ? seen.keep(companyId, heldId) : { kind: 'not-kept' as const, why: 'gone' as const })
}
