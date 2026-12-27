// A rich reply kept as a page (chat-ui-and-history.md "Rich replies: ［大きく見る］［ページとして残す］［コードとして見る］").
//   replyPage:save — the chat hands over what the page holds and which consultation it is from; main alone decides
//   where it goes: the member's 今日のフォルダ's `ページ/` (`replyPageFolderOf`: only a path the app could build for it,
//   inside a department's `.personal/` with no link on the way, so never a shared folder), named after the consultation's
//   title, created with `wx` (「名前 (2).html」 when taken: nothing is replaced). Checked like any write of the app
//   (files-and-editor.md): the allowed roots by name and real location (before and after the folder is made), a folder
//   not downloaded here, a reserved name. What it holds is the AI's HTML as written: the HTML viewer opens it in its
//   own isolated view (doc-frame.md), never the app's page.
import fs from 'fs'
import path from 'path'
import type { PathGuard } from '../ports'
import { logError } from '../../app-log'
import type { IpcRegistrar } from '../../ipc/registrar'
import { linkOnTheWay, notDownloadedRefusal } from '../../file-guards'
import { REPLY_PAGE_FOLDER, replyPageFolderOf } from '../../../shared/reply-style'
import { screenPath } from '../../../shared/pc-path'
import {
  REPLY_PAGE_MAX_CHARS, REPLY_PAGE_MAX_TRIES, replyPageBaseName, replyPageFileName,
  type ReplyPageConsultation, type ReplyPageSaveResult,
} from '../../../shared/reply-pages'

export interface ReplyPagesDeps {
  paths: PathGuard
  /** A folder name the member may not use (a private folder they cannot read); null to allow. */
  writeRefusal: (absPath: string) => Promise<string | null>
  /** The consultation's title as stored on this computer, or null. */
  consultationTitle: (companyId: string, sessionId: string) => string | null
}

const NO_PLACE = 'ページを置く今日のフォルダが見つかりません。設定で今日のフォルダの部署を確かめてください。'
const NOT_SAVED = 'ページを保存できませんでした。もう一度試してください。'
const PLAIN_ID = /^[\w-]{1,128}$/

const consultationOf = (value: unknown): ReplyPageConsultation | null => {
  if (!value || typeof value !== 'object') return null
  const { companyId, sessionId } = value as Record<string, unknown>
  return typeof companyId === 'string' && typeof sessionId === 'string' && PLAIN_ID.test(companyId) && PLAIN_ID.test(sessionId)
    ? { companyId, sessionId } : null
}

/** Keeps a page in the member's 今日のフォルダ under a title of the app's (a consultation's, a plugin's document's). */
export function createPageSaver(deps: Pick<ReplyPagesDeps, 'paths' | 'writeRefusal'>) {
  const { paths } = deps
  return async (rootPath: unknown, todayFolder: unknown, title: () => string | null, html: unknown): Promise<ReplyPageSaveResult> => {
    try {
      if (typeof html !== 'string' || !html.trim() || html.length > REPLY_PAGE_MAX_CHARS) return { success: false, error: NOT_SAVED }
      if (typeof rootPath !== 'string' || typeof todayFolder !== 'string') return { success: false, error: NO_PLACE }
      const root = paths.validate(rootPath)
      const folder = replyPageFolderOf(root, todayFolder)
      if (!folder) return { success: false, error: NO_PLACE }
      // The department holding the today folder must be here (a department not downloaded, or none at all, is refused).
      const department = path.join(root, todayFolder.split('/')[0])
      if (!fs.existsSync(department) || !fs.statSync(department).isDirectory()) return { success: false, error: NO_PLACE }
      const refused = notDownloadedRefusal(folder) ?? await deps.writeRefusal(folder)
      if (refused) return { success: false, error: refused }
      // No link on the way down from the company folder (Codex review): one to a shared folder inside the company folder
      // passes the root check, and the page would be synced while the member is told it is theirs alone. Checked before
      // anything is made (mkdir would follow it) and again once the folder is there.
      const below = `${todayFolder}/${REPLY_PAGE_FOLDER}`
      if (await linkOnTheWay(root, below)) return { success: false, error: NO_PLACE }
      // By real location before anything is made (a link on the way out is refused), and again once it is there.
      paths.validate(folder)
      await fs.promises.mkdir(folder, { recursive: true })
      const madeFolder = paths.validate(folder)
      if (await linkOnTheWay(root, below)) return { success: false, error: NO_PLACE }
      const base = replyPageBaseName(title())
      for (let n = 1; n <= REPLY_PAGE_MAX_TRIES; n++) {
        const name = replyPageFileName(base, n)
        const file = paths.validate(path.join(madeFolder, name))
        const nameRefused = await deps.writeRefusal(file)
        if (nameRefused) return { success: false, error: nameRefused }
        try {
          await fs.promises.writeFile(file, html, { encoding: 'utf-8', flag: 'wx' })
          return { success: true, path: screenPath(file), name }
        } catch (error) {
          if (!(error && typeof error === 'object' && 'code' in error && error.code === 'EEXIST')) throw error
        }
      }
      return { success: false, error: NOT_SAVED }
    } catch (error) {
      logError('reply-pages', 'a reply page was not saved', error)
      return { success: false, error: NOT_SAVED }
    }
  }
}

export function registerReplyPagesIpc(ipc: IpcRegistrar, deps: ReplyPagesDeps): void {
  const save = createPageSaver(deps)
  ipc.handle('replyPage:save', async (_, rootPath: string, todayFolder: string, consultation: ReplyPageConsultation, html: string): Promise<ReplyPageSaveResult> => {
    const who = consultationOf(consultation)
    return save(rootPath, todayFolder, () => (who ? deps.consultationTitle(who.companyId, who.sessionId) : null), html)
  })
}
