// The places on sites where a person confirmed that the app reads the right thing (seen.ts), so the next thing of the same
// business is kept without a press. Per account on this PC (`ownerFolderName`, electron/account-scope.ts): on another PC the
// person confirms once more. The place is a digest: no number and no word of a page is in the file, only which records were
// kept from it: a person who takes one of those back says the place was wrong, whichever record the next look is for. A file
// that cannot be read or written is nothing confirmed, so it costs a press and never skips one.
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

/** A record's entry that kept what was seen. */
export interface KeptAt { recordId: string; version: number }
export interface ConfirmedPlaces {
  /** What was kept from a confirmed place (the press first, then the latest without one), or null: nobody confirmed it. The caller asks whether any was taken back. */
  kept(companyId: string, place: string): readonly KeptAt[] | null
  /** Kept from the place. `pressed`: the person looked at it now, so what was kept before says nothing more of it. */
  add(companyId: string, place: string, at: KeptAt, pressed: boolean): void
}

/** The oldest go first. */
export const CONFIRMED_PLACES_MAX = 500
/** Of one place: the press and this many of the latest records after it (each is read again at every look). */
export const KEPT_AFTER_PRESS = 10

/** `by`, `at`: who pressed for it last, and when. */
interface Confirmed { place: string; by: string; at: string; kept: KeptAt[] }

/** `account`: whose file it is (`folder`) and the signed-in person's id. */
export function createConfirmedPlaces(dir: () => string, account: () => { folder: string; userId: string } | null, now: () => number = Date.now): ConfirmedPlaces {
  const fileOf = (folder: string) => path.join(dir(), `${folder}.json`)
  const digest = (companyId: string, place: string) => createHash('sha256').update(JSON.stringify([companyId, place])).digest('hex')
  const isKept = (x: unknown): x is KeptAt => typeof (x as KeptAt | null)?.recordId === 'string' && Number.isSafeInteger((x as KeptAt).version)
  const whole = (x: unknown): x is Confirmed => {
    const c = x as Confirmed | null
    return typeof c?.place === 'string' && Array.isArray(c.kept) && c.kept.length > 0 && c.kept.every(isKept)
  }
  const read = (file: string): Confirmed[] => {
    try {
      const v: unknown = JSON.parse(fs.readFileSync(file, 'utf8'))
      return Array.isArray(v) ? v.filter(whole) : []
    } catch { return [] }
  }
  return {
    kept(companyId, place) {
      const who = account(), d = digest(companyId, place)
      return (who && read(fileOf(who.folder)).find(c => c.place === d)?.kept) ?? null
    },
    add(companyId, place, at, pressed) {
      const who = account()
      if (!who) return
      const file = fileOf(who.folder), d = digest(companyId, place)
      const all = read(file), before = all.find(c => c.place === d)
      if (!before && !pressed) return
      const [press, ...after] = before?.kept ?? []
      const mine: Confirmed = pressed || !before
        ? { place: d, by: who.userId, at: new Date(now()).toISOString(), kept: [at] }
        : { ...before, kept: [press, ...[...after.filter(k => k.recordId !== at.recordId), at].slice(-KEPT_AFTER_PRESS)] }
      const next = [...all.filter(c => c.place !== d), mine]
      try {
        fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
        const tmp = `${file}.${process.pid}.tmp`
        fs.writeFileSync(tmp, JSON.stringify(next.slice(-CONFIRMED_PLACES_MAX)), { mode: 0o600 })
        fs.renameSync(tmp, file)
      } catch { /* asked once more next time */ }
    },
  }
}
