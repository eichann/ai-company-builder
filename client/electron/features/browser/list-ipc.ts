// The list's card in the window (list-work.ts holds the list): read and pressed only from a window that shows the
// consultation it was asked in, as a write run's card. And the table the AI names: read here from the company folder, so
// that no value goes through the AI.
import type { WorkAnswered } from '../../../shared/browser-frame-writes'
import { BROWSER_COMPANY_ID_RE } from '../../../shared/browser-plans'
import { BROWSER_LIST_REF_RE, BROWSER_LIST_TOOL_WORDS as T, readBrowserListAction, type BrowserListResult } from '../../../shared/browser-list-card'
import type { ListTable } from '../../../shared/browser-list'
import type { BrowserActionResult } from '../../../shared/browser-operation'
import type { IpcInvokeEvent, IpcMessageEvent, IpcRegistrar } from '../../ipc/registrar'
import type { RunAttachments } from './attach-files'
import type { BrowserLists, BrowserListStart } from './list-work'
import type { MemberGiven } from './member-given'

interface BrowserListIpcDeps<E> {
  lists: Pick<BrowserLists, 'view' | 'act' | 'placeOf'>
  showsConsultation: (event: E, companyId: string, conversationId: string | null) => boolean
  openSite: (companyId: string, host: string) => BrowserActionResult
}

export function registerBrowserListIpc<E extends IpcInvokeEvent>(ipc: IpcRegistrar<E, IpcMessageEvent>, deps: BrowserListIpcDeps<E>): void {
  const why = (event: E, companyId: unknown, cardId: unknown): { companyId: string; cardId: string } | string => {
    if (typeof companyId !== 'string' || !BROWSER_COMPANY_ID_RE.test(companyId) || typeof cardId !== 'string' || !BROWSER_LIST_REF_RE.test(cardId)) return T.gone
    const place = deps.lists.placeOf(companyId, cardId)
    if (!place) return T.gone
    return deps.showsConsultation(event, companyId, place.conversationId) ? { companyId, cardId } : T.notMainWindow
  }
  ipc.handle('browserLists:card', async (event, companyId, cardId): Promise<BrowserListResult> => {
    const card = why(event, companyId, cardId)
    return typeof card === 'string' ? { ok: false, message: card } : deps.lists.view(card.companyId, card.cardId)
  })
  ipc.handle('browserLists:act', async (event, companyId, cardId, action): Promise<BrowserListResult> => {
    const card = why(event, companyId, cardId)
    if (typeof card === 'string') return { ok: false, message: card }
    const act = readBrowserListAction(action)
    if (!act) return { ok: false, message: T.notNow }
    if (act.do !== 'open-site') return deps.lists.act(card.companyId, card.cardId, act)
    const now = deps.lists.view(card.companyId, card.cardId)
    const opened = now.ok ? deps.openSite(card.companyId, now.view.siteLabel) : now
    return opened.ok ? now : opened
  })
}

/** Bytes of a table to its rows, or why not. */
export type ReadTable = (bytes: Uint8Array) => { ok: true; table: ListTable } | { ok: false; why: 'too-large' | 'letters' | 'not-a-table' }

const WHY = { 'too-large': T.fileTooLarge, letters: T.fileLetters, 'not-a-table': T.fileNotTable } as const

/** The AI's `list` (browser_work): its file read as an attachment's is — the same places, links and limits refused. */
export function startListFromFile(deps: {
  lists: Pick<BrowserLists, 'start' | 'asker'>
  files: (companyId: string, companyRoot: string | null) => Pick<RunAttachments, 'prepare' | 'dispose'>
  readTable: ReadTable
  /** The consultation whose AI made this file (a company path), as far as this app run knows. */
  makerOf: (companyId: string, companyPath: string) => string | null
  /** What the member gave in the consultation by their own hand. */
  given?: Pick<MemberGiven, 'of'>
}) {
  return async ({ file, signal, ...input }: Omit<BrowserListStart, 'table' | 'file' | 'given' | 'still'> & { file: string; signal: AbortSignal }): Promise<WorkAnswered> => {
    const still = deps.lists.asker(signal)
    const files = deps.files(input.companyId, input.companyRoot)
    try {
      const got = await files.prepare(file)
      if (!got.ok) return { words: got.why === 'too-large' ? T.fileTooLarge : T.badFile, notStarted: true }
      const read = deps.readTable(got.prepared.file.bytes)
      if (!read.ok) return { words: WHY[read.why], notStarted: true }
      const { folder, name } = got.prepared.file
      const at = folder === '' ? name : `${folder}/${name}`
      const maker = deps.makerOf(input.companyId, at)
      return deps.lists.start({
        ...input, still, table: read.table, file: { path: at, byAi: maker !== null && maker === input.conversationId },
        ...(deps.given ? { given: await deps.given.of(input.companyId, input.conversationId, { path: at, modified: got.prepared.file.modified, changed: got.prepared.file.changed, table: read.table }) } : {}),
      })
    } finally {
      await files.dispose()
    }
  }
}
