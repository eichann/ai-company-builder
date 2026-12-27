/**
 * Which record a run works on is asked in one place (services/run-record.ts), whose table the compiler keeps whole: a rule
 * about who may see what a run makes that looks at a record's runs alone leaves out, in silence, those something else began
 * on a record. So a comparison with the kind 'record' is listed here with why the other kinds are rightly left out; a new
 * one asks `recordOfRun`, or says its reason. Not seen: a kind taken out into a name of another kind first.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync, readdirSync } from 'fs'
import { join, relative } from 'path'
import { AI_RUN_SUBJECT_KINDS } from '../../../shared/core/ai-runs'
import { recordOfRun } from '../../src/services/run-record'

const SRC = join(__dirname, '../../src')
const ALLOWED: Record<string, { count: number; why: string }> = {
  'services/run-subjects.ts': { count: 6, why: 'the resolver of record runs itself; every other kind has its own' },
  'services/ai-runs.ts': { count: 6, why: 'the contract\'s `recordId`, the correction and the list are a record run\'s own; the rest refuses or asks the subject' },
  'services/prepared-press.ts': { count: 4, why: 'a set to press is made by record runs only: nothing is shown or hidden for another' },
  'services/job-set-watch.ts': { count: 1, why: 'the reading of a meeting, a record run by its step' },
  'services/plugins/plugin-steps.ts': { count: 2, why: 'a person\'s step goes on from a record run; a press brings only a record run' },
}
const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap(e => (e.isDirectory() ? files(join(dir, e.name)) : e.name.endsWith('.ts') ? [join(dir, e.name)] : []))

describe('the record a run works on', () => {
  it('is told by one table', () => {
    const kept = { stepArrivals: { byId: (id: string) => (id === 'a-1' ? { recordId: 'deal-1' } as never : null) } }
    expect(AI_RUN_SUBJECT_KINDS.map(kind => [kind, recordOfRun(kept, { subject: { kind, id: 'a-1' } })]))
      .toEqual([['record', 'a-1'], ['occurrence', null], ['outside-work', null], ['work', null], ['step-arrival', 'deal-1']])
    // A row of a newer build, read by this one: no record, and no error on every list it is in.
    expect(recordOfRun(kept, { subject: { kind: 'later' as never, id: 'x' } })).toBeNull()
  })

  it('no rule of its own by the kind \'record\' outside the listed ones', () => {
    const found = Object.fromEntries(files(SRC).flatMap(f => {
      const n = readFileSync(f, 'utf8').match(/subject\??\.kind\s*(?:!==?|===?)\s*['"`]record['"`]/g)?.length ?? 0
      return n > 0 ? [[relative(SRC, f), n]] : []
    }))
    expect(found).toEqual(Object.fromEntries(Object.entries(ALLOWED).map(([f, a]) => [f, a.count])))
  })
})
