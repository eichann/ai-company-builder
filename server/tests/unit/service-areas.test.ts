/**
 * The services are grouped into areas (tests/helpers/service-areas.ts, one table), and what crosses
 * between areas only shrinks: so a change inside an area is a change nobody else sees.
 *
 * - every service file is in exactly one area, and the table names no file that is gone;
 * - the import statements from one area into another, counted per pair, never grow; and fewer fails
 *   until service-areas-baseline.json is lowered in the same change (`pnpm tsx
 *   tests/helpers/service-areas.ts --update`), so the next change cannot quietly use up the room;
 * - the names another area (or routes, composition, cli, lib, adapters) takes from an area — its entry —
 *   never grow: a new cross-area import of a name that is not already taken fails;
 * - an area moved into services/<area>/ is imported from outside it only through its index.ts, and the
 *   index exports only names someone outside actually takes.
 */
import { describe, expect, it } from 'vitest'
import { existsSync } from 'fs'
import { join } from 'path'
import { AREAS, FOLDER_AREAS, SERVICES, readBaseline, summarize, survey, type Area } from '../helpers/service-areas'

const s = survey()
const now = summarize(s)
const base = readBaseline()
const UPDATE = 'run `pnpm tsx tests/helpers/service-areas.ts --update` in server/ and commit the lower baseline'

describe('service areas', () => {
  it('puts every service file in one area, and lists no file that is gone', () => {
    expect(s.files.filter(f => f.area === null).map(f => f.path),
      'a new service file: add it to an area in tests/helpers/service-areas.ts').toEqual([])
    const gone = Object.values(AREAS).flatMap(a => a.files)
      .filter(f => !existsSync(join(SERVICES, f.endsWith('/') ? f : f + '.ts')))
    expect(gone, 'listed in AREAS but not in services/').toEqual([])
  })

  it('imports from one area into another never grow (and a drop lowers the baseline)', () => {
    const grown = Object.entries(now.edges).filter(([k, v]) => v > (base.edges[k] ?? 0))
      .map(([k, v]) => `${k}: ${base.edges[k] ?? 0} → ${v}`)
    expect(grown, 'a new import across areas: use what the area already gives, or move the code into the area').toEqual([])
    const shrunk = Object.entries(base.edges).filter(([k, v]) => (now.edges[k] ?? 0) < v)
      .map(([k, v]) => `${k}: ${v} → ${now.edges[k] ?? 0}`)
    expect(shrunk, `fewer imports across areas — ${UPDATE}`).toEqual([])
  })

  for (const [label, key] of [['other areas', 'usedByAreas'], ['routes, composition, cli, lib', 'usedByOutside']] as const) {
    it(`takes from an area only names ${label} already take (its entry), and a drop lowers the baseline`, () => {
      for (const area of Object.keys(AREAS) as Area[]) {
        const was = new Set(base[key][area] ?? [])
        const is = new Set(now[key][area])
        const added = [...is].filter(n => !was.has(n))
        const offenders = s.uses
          .filter(u => u.toArea === area && u.fromArea !== area && (key === 'usedByOutside') === (u.fromArea === 'outside'))
          .filter(u => u.names.some(n => added.some(a => a === n || a.endsWith(`#${n}`))))
          .map(u => `${u.from} → services/${u.target}`)
        expect(added, `${area}: a name taken from outside the area that is not in its entry (${offenders.join(', ')})`).toEqual([])
        expect([...was].filter(n => !is.has(n)), `${area}: no longer taken from outside — ${UPDATE}`).toEqual([])
      }
    })
  }

  it('reaches an area that has its own folder only through its index', () => {
    for (const area of FOLDER_AREAS) {
      const deep = s.uses.filter(u => u.toArea === area && u.fromArea !== area && u.target !== `${area}/index`)
        .map(u => `${u.from} → services/${u.target}`)
      expect(deep, `import ${area} through services/${area}/index.ts`).toEqual([])
      const index = s.files.find(f => f.path === `${area}/index`)
      expect(index, `services/${area}/index.ts`).toBeDefined()
      const taken = new Set([...now.usedByAreas[area], ...now.usedByOutside[area]])
      expect(index!.exported.filter(n => !taken.has(n)),
        `services/${area}/index.ts exports a name nobody outside ${area} takes: drop it from the entry`).toEqual([])
    }
  })
})
