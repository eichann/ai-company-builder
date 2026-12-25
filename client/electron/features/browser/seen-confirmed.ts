// The places on sites where a person confirmed that the app reads the right thing (seen.ts), so the next thing of the same
// business is kept without a press. Per account on this PC (`ownerFolderName`, electron/account-scope.ts): on another PC the
// person confirms once more. The place is a digest: no number and no word of a page is in the file. A file that cannot be
// read or written is nothing confirmed, so it costs a press and never skips one.
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

export interface ConfirmedPlaces {
  has(companyId: string, place: string): boolean
  add(companyId: string, place: string): void
}

/** The oldest go first. */
export const CONFIRMED_PLACES_MAX = 500

/** `by`, `at`: who confirmed it first, and when. */
interface Confirmed { place: string; by: string; at: string }

/** `account`: whose file it is (`folder`) and the signed-in person's id. */
export function createConfirmedPlaces(dir: () => string, account: () => { folder: string; userId: string } | null, now: () => number = Date.now): ConfirmedPlaces {
  const fileOf = (folder: string) => path.join(dir(), `${folder}.json`)
  const digest = (companyId: string, place: string) => createHash('sha256').update(JSON.stringify([companyId, place])).digest('hex')
  const read = (file: string): Confirmed[] => {
    try {
      const v: unknown = JSON.parse(fs.readFileSync(file, 'utf8'))
      return Array.isArray(v) ? v.filter((x): x is Confirmed => typeof (x as Confirmed | null)?.place === 'string') : []
    } catch { return [] }
  }
  return {
    has(companyId, place) {
      const who = account(), d = digest(companyId, place)
      return who !== null && read(fileOf(who.folder)).some(c => c.place === d && c.by === who.userId)
    },
    add(companyId, place) {
      const who = account()
      if (!who || this.has(companyId, place)) return
      const file = fileOf(who.folder)
      const next: Confirmed[] = [...read(file), { place: digest(companyId, place), by: who.userId, at: new Date(now()).toISOString() }]
      try {
        fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
        const tmp = `${file}.${process.pid}.tmp`
        fs.writeFileSync(tmp, JSON.stringify(next.slice(-CONFIRMED_PLACES_MAX)), { mode: 0o600 })
        fs.renameSync(tmp, file)
      } catch { /* asked once more next time */ }
    },
  }
}
