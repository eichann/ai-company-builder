// Where a consultation's AI works, decided by main (security review 2026-12-14, after audit 2026-12-05 #2). The
// chat server took `workingDirectory`, `companyRootPath` and `companyId` from the page's request as they were: a
// script in the page could start a turn in any folder of the computer, or name no company so that 「AI の囲い」
// (looked up by company) never applied. Now a request only picks among the places main knows, and is refused
// otherwise:
//   - the company folder is exactly one of the registered roots (AllowedRoots, by name and by real location),
//   - that folder is this account's folder of that company (`companyRootRefusal`, features/fs/company-roots.ts — the
//     same rule that opens a remembered company folder),
//   - the working folder lies inside that company folder (and in no other registered root nested in it).
// The chat server asks this before anything of the turn starts and uses only what it answers; the sandbox, the write
// guard and the tools are all looked up from it. Tests: tests/chat-place.test.ts.
import fs from 'node:fs'
import type { PathGuard } from '../ports'
import type { ChatPlace, ChatPlaceRequest } from '../../chat-server'

export interface ChatPlaceDeps {
  paths: Pick<PathGuard, 'validate' | 'rootOf'>
  /** null: `folder` is this account's folder of `companyId` (features/fs/company-roots.ts `companyRootRefusal`). */
  companyFolderRefusal: (companyId: string, folder: string) => Promise<string | null>
  /** The sign-in's generation: a company folder confirmed under one sign-in is asked again under another. */
  generation: () => number
}

/** The sentence a refused turn shows (the screen shows the chat server's error as it is). */
export const CHAT_PLACE_REFUSED = 'この相談の会社フォルダを確かめられなかったため、AI を動かしていません。会社を開き直してから、もう一度送ってください。'

export function createChatPlaces(deps: ChatPlaceDeps): (request: ChatPlaceRequest) => Promise<ChatPlace | null> {
  // A company folder confirmed in this sign-in (a company without the shared folder asks the server each time otherwise).
  const confirmed = new Set<string>()
  return async request => {
    const { companyId, companyRootPath, workingDirectory } = request
    if (typeof companyId !== 'string' || typeof companyRootPath !== 'string' || typeof workingDirectory !== 'string') return null
    let companyRoot: string
    let working: string
    try {
      companyRoot = deps.paths.validate(companyRootPath)
      working = deps.paths.validate(workingDirectory)
    } catch {
      return null
    }
    // Exactly a registered root, and the working folder under that same root (never a root nested inside it).
    if (deps.paths.rootOf(companyRoot) !== companyRoot || deps.paths.rootOf(working) !== companyRoot) return null
    // A folder that is there (the check above also passes a file, or a name not made yet).
    try { if (!fs.statSync(working).isDirectory()) return null } catch { return null }
    const at = deps.generation()
    const key = `${at}\0${companyId}\0${companyRoot}`
    if (!confirmed.has(key)) {
      if ((await deps.companyFolderRefusal(companyId, companyRoot).catch(() => 'refused')) !== null) return null
      if (deps.generation() !== at) return null
      confirmed.add(key)
    }
    return { companyId, companyRoot, workingDirectory: working }
  }
}
