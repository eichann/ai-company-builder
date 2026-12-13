/**
 * Inventory for the second authorization review (2026-12-13): the path kinds it found, each listed
 * with why it holds, so a new one fails here until it is checked the same way.
 *
 * 1. **A record summary** (`recordSummaries`, the engine's `summaryOf`) carries a source's values
 *    (`basis`, `similar_to`; `source_key` never: services/source-fields.ts). Each call either passes the
 *    caller's reader — the source's readers decide — or none, and then every source value is hidden.
 *    A new call is listed with which it is.
 * 2. **A source field named in code** (`basis`, `similar_to`, `source_key`): a file that names one may
 *    hand it out some other way than a summary. Listed with why it does not.
 * 3. **A run's references handed back** (keyed replay, 「もう一度」): only through `runRefReader`
 *    (services/run-refs.ts), which reads each ref by the one read rule now.
 * 4. **An answer after awaiting the outside** for a record: the record is read again by the one read
 *    rule after the await (`readsRecordNow`, or the record service's second read).
 * 6. **A precheck before an outside request** (`precheckFor`): built with `withNow`, so its synchronous part is
 *    asked again after the host lookup, right before the request leaves (plugin-connector.ts `Precheck`).
 * 7. **Several outside reads in a row** (a mail's recipient sources): each read hands back the right it was made
 *    with (`still`), asked again after the last await, so a right lost while another source was read offers nothing.
 * 8. **A write awaited, then answered** through the plugin bridge: the grant, the membership and the record are asked
 *    again after the write (plugin-bridge.ts `stillNow`).
 * 5. **A write done, its answer refused** (Codex round 1): the refusal carries `effect` apart from the
 *    body, so a run's idempotency key is settled and the write never goes out twice.
 */
import { describe, expect, it } from 'vitest'
import { readdirSync, readFileSync, statSync } from 'fs'
import { join, relative, resolve } from 'path'

const SRC = resolve(__dirname, '../../src')

function tsFiles(dir: string): string[] {
  return readdirSync(dir).flatMap(name => {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) return tsFiles(p)
    return p.endsWith('.ts') ? [p] : []
  })
}
const files = () => tsFiles(SRC).map(f => relative(SRC, f).split('\\').join('/')).sort()
const text = (f: string) => readFileSync(join(SRC, f), 'utf8')

/** Summary calls without a reader (every source value hidden), per file: how many and why. */
const SUMMARIES_WITHOUT_READER: Record<string, { count: number; why: string }> = {
  'services/record-engine/service-writer.ts': { count: 2, why: 'answers a service, not a member; source values hidden' },
}

/** Files naming a source field, and why that never hands one out past its readers. */
const NAMES_SOURCE_FIELDS: Record<string, string> = {
  'services/source-fields.ts': 'the one rule',
  'services/decisions.ts': 'writes source_key (internal dedup key); answers through recordSummaries with the reader',
  'services/approvals.ts': 'the approval\'s own fixed payload `basis` (the requester\'s quote, approvals.md): not the task field; the meeting\'s title only to its readers',
  'services/plugin-operation-approvals.ts': 'builds that payload `basis` from the request',
  'adapters/sqlite/outbound-mail.ts': 'outbound_sends.source_key: a send\'s internal key, never answered',
  'db/schema/outbound-mail.ts': 'that column',
}

/** Files handing back a run's references; each reads them through runRefReader. */
const RUN_REFS: Record<string, string> = {
  'services/run-refs.ts': 'the one reader',
  'services/ai-runs.ts': 'keyed replay: runRefReader',
  'services/job-runs.ts': 'madeBefore: runRefReader',
  'services/job-occurrences.ts': 'madeBefore: only whether anything was made (a count), no ref',
  'services/job-retry.ts': 'madeBefore: kinds and counts only in the view; refs go out through job-runs',
}

/** Services that answer about a record after awaiting the outside, and their read after the await. */
const READ_AFTER_AWAIT: Record<string, string> = {
  'services/record-access.ts': 'readsRecordNow: the role and the record read again, recordReader decides',
  'services/plugin-import.ts': 'refreshRecord: before each request (precheck) and after each await',
  'services/plugin-operation-records.ts': 'answerFor: every operation answer after its sends; refusalNow: a refusal built from the outside system',
  'services/plugin-operation-similar.ts': 'similar records found around an outside search: each read again before it is listed',
  'services/approvals.ts': 'approve: the operation answered only while the approver reads its record after the send',
}

/** Outside reads that hand back the right they were made with (`still`), and who asks it after the last await. */
const RIGHTS_ASKED_LATER: Record<string, string> = {
  'services/plugin-import.ts': 'recordContacts hands back mayStill (the connector\'s read scope and the record)',
  'services/outbound-mail.ts': 'collect asks every source\'s still after the last await; the calendar\'s is minutes.ts attendsNow',
}

/**
 * Where a write already done is kept apart from a refused answer (`Refusal.effect`, Codex round 1): made, read by the
 * run's key, and passed on by the route. A new kind of write answered as missing after the fact must be listed here, so
 * its run key never frees a write that happened (a second send).
 */
const EFFECTS: Record<string, string> = {
  'services/plugin-operation-records.ts': 'answerFor: a sent operation whose record the caller no longer reads; refusalNow keeps it',
  'services/record-engine/act.ts': 'an action written, then no longer readable by its writer',
  'services/ai-runs.ts': 'keyed: the effect settles the key (done / unknown), never freed',
  'routes/record-ai-auth.ts': 'noteEffect → keyedWrite hands it to keyed',
  'routes/records-ai.ts': 'the plugin operation route notes its outcome\'s effect',
}

describe('the second authorization review\'s path kinds (2026-12-13)', () => {
  it('every summary call passes the reader, or is listed as hiding every source value', () => {
    const CALL = /\b(recordSummaries|summaryOf)\(([^\n]*)/g
    const without: Record<string, number> = {}
    for (const f of files()) {
      for (const m of text(f).matchAll(CALL)) {
        const line = m[0]
        if (/function\s+(recordSummaries|summaryOf)|const summaryOf =/.test(text(f).slice(Math.max(0, (m.index ?? 0) - 20), (m.index ?? 0) + line.length))) continue
        if (/\breader\b|recordReader\(/.test(line)) continue
        without[f] = (without[f] ?? 0) + 1
      }
    }
    expect(without, 'a summary without the reader hides every source value: pass the reader, or list it with why').toEqual(
      Object.fromEntries(Object.entries(SUMMARIES_WITHOUT_READER).map(([f, v]) => [f, v.count])))
  })

  it('every file naming a source field is reviewed', () => {
    const NAMES = /'basis'|'similar_to'|'source_key'|\bbasis:|\bsimilar_to:|\bsource_key:/
    const naming = files().filter(f => NAMES.test(text(f)))
    expect(naming.filter(f => !(f in NAMES_SOURCE_FIELDS)), 'check it hands no source value past its readers, then list it').toEqual([])
    expect(Object.keys(NAMES_SOURCE_FIELDS).filter(f => !naming.includes(f)), 'listed but no longer naming one: remove it').toEqual([])
  })

  it('every file handing back run references reads them through runRefReader', () => {
    const USES = /\brunRefReader\b|\bmadeBefore\b/
    const using = files().filter(f => f.startsWith('services/') && USES.test(text(f)))
    expect(using.filter(f => !(f in RUN_REFS))).toEqual([])
    expect(Object.keys(RUN_REFS).filter(f => !using.includes(f))).toEqual([])
  })

  it('every place that keeps a done write apart from a refused answer is listed', () => {
    const USES = /effect: \{ state|outcome\.effect|answer\.effect|noteEffect/
    const using = files().filter(f => USES.test(text(f)))
    expect(using.filter(f => !(f in EFFECTS)), 'a write answered as missing must keep its key: list it with how').toEqual([])
    expect(Object.keys(EFFECTS).filter(f => !using.includes(f))).toEqual([])
  })

  it('every typed connector call gets a precheck with a synchronous part, or is listed with why', () => {
    const CALLERS: Record<string, string> = {
      'services/plugin-import.ts': 'precheckFor (withNow) and checks built on it',
      'services/plugin-mapping-check.ts': 'withNow: the role asked again after the host lookup',
      'services/plugin-operation-sending.ts': 'the caller\'s precheckFor; the read-back after a write (`async () => null`) reads what was just written for the server itself',
      'services/plugin-operation-similar.ts': 'the caller\'s precheckFor',
      'services/plugin-operation-undo.ts': 'the caller\'s precheckFor',
    }
    const using = files().filter(f => f !== 'services/plugin-connector.ts' && /connector\.call\(/.test(text(f)))
    expect(using.filter(f => !(f in CALLERS)), 'pass a Precheck built with withNow, then list it').toEqual([])
    expect(Object.keys(CALLERS).filter(f => !using.includes(f))).toEqual([])
    expect(text('services/plugin-mapping-check.ts')).toMatch(/withNow\(/)
  })

  it('every declared (contract-3) call that acts for a person passes a Precheck built with withNow (Codex follow-up round 2)', () => {
    const src = text('services/plugin-calls.ts')
    const prechecks = src.match(/const precheck = [^\n]*/g) ?? []
    expect(prechecks.length).toBeGreaterThan(0)
    expect(prechecks.filter(l => !l.includes('withNow(')), 'build it with withNow(awaited, now)').toEqual([])
  })

  it('every precheck builder has a synchronous part asked right before sending', () => {
    const builders = files().filter(f => /function precheckFor\(/.test(text(f)))
    expect(builders.length).toBeGreaterThan(0)
    expect(builders.filter(f => !/withNow\(/.test(text(f))), 'build it with withNow (plugin-connector.ts)').toEqual([])
  })

  it('every outside read handing back its right is asked again after the last await', () => {
    const using = files().filter(f => /\.still\(\)|still: \(\) => boolean|still: mayStill/.test(text(f)))
    expect(using.filter(f => !(f in RIGHTS_ASKED_LATER))).toEqual([])
    expect(Object.keys(RIGHTS_ASKED_LATER).filter(f => !using.includes(f))).toEqual([])
  })

  it('the plugin bridge asks its grant again after every write it awaits', () => {
    const bridge = text('services/plugin-bridge.ts')
    const awaited = [...bridge.matchAll(/await deps\.(act|requestApproval)\(/g)].length
    expect(awaited).toBeGreaterThan(0)
    expect([...bridge.matchAll(/await stillNow\(/g)].length, 'each awaited write is followed by stillNow').toBe(awaited)
  })

  it('every record answer after an outside await reads the record again', () => {
    const using = files().filter(f => /\breadsRecordNow\b/.test(text(f)))
    expect(using.filter(f => !(f in READ_AFTER_AWAIT))).toEqual([])
    expect(Object.keys(READ_AFTER_AWAIT).filter(f => !using.includes(f))).toEqual([])
  })
})
