/**
 * Which record a run works on is asked in one place (`recordOf`, adapters/sqlite/ai-runs.ts), whose table the compiler keeps whole: a rule
 * about who may see what a run makes that looks at a record's runs alone leaves out, in silence, those something else began
 * on a record. So a comparison with the kind 'record' is listed here with why the other kinds are rightly left out; a new
 * one asks `recordOf`, or says its reason. Not seen: a kind taken out into a name of another kind first.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync, readdirSync } from 'fs'
import { join, relative } from 'path'
import Database from 'better-sqlite3'
import { AI_RUN_SUBJECT_KINDS } from '../../../shared/core/ai-runs'
import { sqliteCompanyData } from '../../src/adapters/sqlite/company-data'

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
    const conn = new Database(':memory:')
    conn.exec("CREATE TABLE step_arrivals (company_id TEXT, id TEXT, record_id TEXT); INSERT INTO step_arrivals VALUES ('co', 'a-1', 'deal-1'), ('co-2', 'a-2', 'deal-2')")
    const runs = sqliteCompanyData(conn).forCompany('co').aiRuns
    expect(AI_RUN_SUBJECT_KINDS.map(kind => [kind, runs.recordOf({ subject: { kind, id: 'a-1' } })]))
      .toEqual([['record', 'a-1'], ['occurrence', null], ['outside-work', null], ['work', null], ['step-arrival', 'deal-1']])
    expect(runs.recordOf({ subject: { kind: 'step-arrival', id: 'a-2' } })).toBeNull()
    // A row of a newer build, read by this one: no record, and no error on every list it is in.
    expect(runs.recordOf({ subject: { kind: 'later' as never, id: 'x' } })).toBeNull()
  })

  it('no rule of its own by the kind \'record\' outside the listed ones', () => {
    const found = Object.fromEntries(files(SRC).flatMap(f => {
      const n = readFileSync(f, 'utf8').match(/subject\??\.kind\s*(?:!==?|===?)\s*['"`]record['"`]/g)?.length ?? 0
      return n > 0 ? [[relative(SRC, f), n]] : []
    }))
    expect(found).toEqual(Object.fromEntries(Object.entries(ALLOWED).map(([f, a]) => [f, a.count])))
  })
})
