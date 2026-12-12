// The working folders each account chose on this computer, for companies without the shared company folder (`none`):
// such a folder has no repository saying whose it is, so `fs:openCompanyFolder` opens one again only when this account
// chose it for that company before (features/fs/company-roots.ts; Codex review 2026-12-13 #2). Kept per account
// (`ownerFolderName`, electron/account-scope.ts) in `<userData>/account-folders/<owner>.json` = { companyId: folder }.
// Written only by main after companySetup:openWorkingFolder (a folder the member picked in the dialog).
//
// The update (Codex review 2026-12-13 round 2 #4 #6): before it, no list was kept and the app keeps no sign-in on disk
// (services/session.ts). The first account to sign in after the update is taken as the one who used this computer
// before it (`<dir>/upgrade.json`, written once): its remembered working folders open again (and are remembered), and
// the history from before the update is its own. Any other account gets the rules above.

import fs from 'node:fs'
import path from 'node:path'

export interface AccountFolders {
  remember(owner: string, companyId: string, folder: string): void
  /** Whether `owner` chose `folder` (by name or by real location) as `companyId`'s working folder. */
  chose(owner: string, companyId: string, folder: string): boolean
  /** At a confirmed sign-in: the first account after the update becomes the one who used the computer before it (once). */
  claimUpdate(owner: string): void
  /** Whether `owner` is the account the computer was used by before the update. */
  usedBeforeUpdate(owner: string): boolean
  /** Whether an account other than `owner` chose `folder` (for any company). */
  chosenByAnother(owner: string, folder: string): boolean
}

const OWNER = /^u-[0-9a-f]{32}$/
/** Who used the computer before the update: `{ owner }` (or `{ owner: null }`: nobody inherits). */
export const UPDATE_FILE = 'upgrade.json'

function sameFolder(a: string, b: string): boolean {
  const keys = (folder: string) => {
    const resolved = path.resolve(folder).replace(/[\\/]+$/, '')
    const out = [resolved.normalize('NFC')]
    try { out.push(fs.realpathSync.native(resolved).normalize('NFC')) } catch { /* not on disk */ }
    return out
  }
  const left = keys(a)
  return keys(b).some(k => left.includes(k))
}

export function createAccountFolders(dir: () => string): AccountFolders {
  const fileOf = (owner: string) => (OWNER.test(owner) ? path.join(dir(), `${owner}.json`) : null)
  const read = (owner: string): Record<string, string> => {
    const file = fileOf(owner)
    if (!file) return {}
    try {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as unknown
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, string> : {}
    } catch {
      return {}
    }
  }
  return {
    remember(owner, companyId, folder) {
      const file = fileOf(owner)
      if (!file) return
      const next = { ...read(owner), [companyId]: path.resolve(folder) }
      fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
      const tmp = `${file}.${process.pid}.tmp`
      fs.writeFileSync(tmp, JSON.stringify(next))
      fs.renameSync(tmp, file)
    },
    chose(owner, companyId, folder) {
      const known = read(owner)[companyId]
      return typeof known === 'string' && sameFolder(known, folder)
    },
    claimUpdate(owner) {
      if (!OWNER.test(owner)) return
      const file = path.join(dir(), UPDATE_FILE)
      if (fs.existsSync(file)) return
      fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
      try {
        fs.writeFileSync(file, JSON.stringify({ owner }), { flag: 'wx' })
      } catch { /* written meanwhile: the first one stays */ }
    },
    usedBeforeUpdate(owner) {
      try {
        const parsed = JSON.parse(fs.readFileSync(path.join(dir(), UPDATE_FILE), 'utf8')) as { owner?: unknown }
        return OWNER.test(owner) && parsed.owner === owner
      } catch {
        return false
      }
    },
    chosenByAnother(owner, folder) {
      let names: string[] = []
      try { names = fs.readdirSync(dir()) } catch { return false }
      return names.some(name => {
        const other = name.replace(/\.json$/, '')
        if (other === owner || !OWNER.test(other)) return false
        return Object.values(read(other)).some(known => typeof known === 'string' && sameFolder(known, folder))
      })
    },
  }
}
