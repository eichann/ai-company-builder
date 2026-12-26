// How far each list went (shared/browser-list-run.ts), kept on this PC so that closing the app loses nothing: the table with
// what the member put right, each row's state and the list's own name. The values are the member's work, so they lie only
// encrypted by the OS keychain (`SecretBox`, handed in; features never import Electron), in `<userData>/browser-lists`.
//
// - One file per card, named by the server, the account, the company and the card; the sealed text names them too, so a
//   file copied or renamed opens for nobody else.
// - `save` answers only once it is on the disk. What runs the list saves a row as `sending` BEFORE it is sent, and sends
//   nothing when it could not: a row on its way when the app closed is then always found, and is in doubt.
// - A list read back is one the app was closed on (`reopened`): it never goes on by itself.
// - No keychain: nothing is written, and `save` says so.
// - A list not touched for `KEEP_DAYS` goes — but one holding a row nobody can say about stays until its card was shown once
//   after that time (`shown`): it goes `KEEP_DAYS` later. The server keeps its own record of every row (digests only).
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { reopened, type ListRun } from '../../../shared/browser-list-run'
import type { SecretBox } from '../../services/api-key-store'

export interface ListOwner { server: string; userId: string; companyId: string; cardId: string }

/** What is kept of a list: how far it went, and what its driver needs beside it (list-work.ts). */
export interface ListKept { run: ListRun; /** The site's account its rows went to (list-work.ts), where the Skill can tell. */ account?: string }

export interface BrowserListStore<K extends ListKept> {
  /** True once the list as it stands is on the disk. */
  save(owner: ListOwner, kept: K): boolean
  /** This member's lists of the company as they were left (never another's, nor one this PC cannot read). */
  all(owner: Omit<ListOwner, 'cardId'>): Array<{ cardId: string; kept: K; /** Past its days: it goes once shown. */ leaving: boolean }>
  /** The member was shown this card: one past its days may go, `KEEP_DAYS` from now. */
  shown(owner: ListOwner): void
  /** Removes the lists nobody touched for a while (at the app's start). */
  tidy(): void
}

const VERSION = 1
const KEEP_DAYS = 14
const MAX_BYTES = 16 * 1024 * 1024
const FILE_RE = /^[0-9a-f]{64}\.sealed$/
const TMP_RE = /^[0-9a-f]{64}\.sealed\.[0-9a-f]{16}\.tmp$/

const idOf = (o: ListOwner) => JSON.stringify([o.server, o.userId, o.companyId, o.cardId])

/** What an older or a broken file would lack; its values came from this app, sealed. */
const isRun = (v: unknown): v is ListRun => {
  const r = v as Partial<ListRun> | null
  return !!r && typeof r === 'object' && typeof r.origin === 'string' && Array.isArray(r.table?.columns) && Array.isArray(r.table?.rows) &&
    !!r.edits?.cells && !!r.edits.go && !!r.states && !!r.tries && typeof r.missed === 'number' && Array.isArray(r.pressed) && typeof r.firstDone === 'number' && typeof r.phase === 'string'
}

const inDoubt = (run: ListRun) => Object.values(run.states).some(s => s.state === 'unknown' || s.state === 'sending')

export function createBrowserListStore<K extends ListKept>(deps: { box: SecretBox; dir: () => string; now?: () => number }): BrowserListStore<K> {
  const now = deps.now ?? Date.now
  const fileOf = (o: ListOwner) => path.join(deps.dir(), `${crypto.createHash('sha256').update(idOf(o)).digest('hex')}.sealed`)
  const able = () => { try { return deps.box.available() } catch { return false } }
  const past = (file: string) => now() - fs.lstatSync(file).mtimeMs > KEEP_DAYS * 86_400_000
  const names = () => { try { return fs.readdirSync(deps.dir()) } catch { return [] } }

  /** `shown`: the member saw the card past its days. */
  function write(owner: ListOwner, kept: K, shown: boolean): boolean {
    const file = fileOf(owner)
    const tmp = `${file}.${crypto.randomBytes(8).toString('hex')}.tmp`
    try {
      if (!able()) return false
      const sealed = deps.box.encrypt(JSON.stringify({ v: VERSION, id: idOf(owner), kept, ...(shown ? { shown } : {}) }))
      if (sealed.length > MAX_BYTES) return false
      fs.mkdirSync(deps.dir(), { recursive: true, mode: 0o700 })
      // A fresh name, never an existing file or a link, on the disk before it takes the old one's place.
      const fd = fs.openSync(tmp, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600)
      try { fs.writeFileSync(fd, sealed); fs.fsyncSync(fd) } finally { fs.closeSync(fd) }
      fs.renameSync(tmp, file)
      return true
    } catch {
      try { fs.rmSync(tmp, { force: true }) } catch { /* `tidy` takes it */ }
      return false
    }
  }

  /** What lies in a file, whoever's: only under the name its own owner gives it. */
  function read(file: string): { owner: ListOwner; kept: K; shown: boolean } | null {
    try {
      const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK)
      let sealed: Buffer
      try {
        const st = fs.fstatSync(fd)
        if (!st.isFile() || st.size > MAX_BYTES) return null
        sealed = fs.readFileSync(fd)
      } finally { fs.closeSync(fd) }
      const got = JSON.parse(deps.box.decrypt(sealed)) as { v?: unknown; id?: unknown; kept?: K; shown?: unknown }
      const id = typeof got.id === 'string' ? JSON.parse(got.id) as unknown[] : []
      if (got.v !== VERSION || id.length !== 4 || !id.every(x => typeof x === 'string') || !got.kept || !isRun(got.kept.run)) return null
      const [server, userId, companyId, cardId] = id as string[]
      const owner = { server, userId, companyId, cardId }
      return fileOf(owner) === file ? { owner, kept: got.kept, shown: got.shown === true } : null
    } catch { return null }
  }

  return {
    save: (owner, kept) => write(owner, kept, false),

    all(mine) {
      if (!able()) return []
      return names().filter(n => FILE_RE.test(n)).flatMap((n) => {
        const file = path.join(deps.dir(), n)
        const got = read(file)
        if (!got || got.owner.server !== mine.server || got.owner.userId !== mine.userId || got.owner.companyId !== mine.companyId) return []
        return [{ cardId: got.owner.cardId, kept: { ...got.kept, run: reopened(got.kept.run, got.kept.account) }, leaving: got.shown || past(file) }]
      })
    },

    shown(owner) {
      const file = fileOf(owner)
      try {
        const got = past(file) ? read(file) : null
        if (got) write(owner, got.kept, true)
      } catch { /* none, or gone */ }
    },

    tidy() {
      for (const name of names()) {
        const file = path.join(deps.dir(), name)
        try {
          if (TMP_RE.test(name)) { fs.rmSync(file, { force: true }); continue }
          // Without the keychain nobody can say what a file holds: it stays.
          if (!FILE_RE.test(name) || !past(file) || !able()) continue
          const got = read(file)
          if (!got || got.shown || !inDoubt(got.kept.run)) fs.rmSync(file, { force: true })
        } catch { /* the next start */ }
      }
    },
  }
}
