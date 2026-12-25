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
 *    again after the write (src/services/operations/records-tools.ts `stillNow`).
 * 5. **A write done, its answer refused** (Codex round 1): the refusal carries `effect` apart from the
 *    body, so a run's idempotency key is settled and the write never goes out twice.
 * 9. **A check made before an await, used after it** (authorization review follow-up round 3): each kind is asked again
 *    after the last await by one shared re-check, and the places that must call it are listed below —
 *    - the caller's standing after the body is read (guards.ts `standingAfterAwait`, the body guards' one copy: a session member's role, the AI's token);
 *    - the AI's token deep in a service, after its outside awaits (`aiActor(c, h).held` → `actorGone`);
 *    - the installs a plugin request was prepared on, connection and key included (`installsAsPrepared`);
 *    - the approver, before an approved operation is sent (`asApproved` / `approverNow`);
 *    - a page of an import before it is written (`stillWrites`);
 *    - a mail's recipients and its writer, before a draft is written or a mail leaves (`draftAfterAwait`,
 *      `recipientsStill` in `beforeSend`);
 *    - the bridge's answer: the card read again for the person now, link lines naming only records they read;
 *    - the calendar's own permission behind the attendees offered (`calendarGrantNow`);
 *    - a plugin package after its files are read (`listedNow` and the membership).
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
  'services/plugins/plugin-operation-approvals.ts': 'builds that payload `basis` from the request',
  'adapters/sqlite/outbound-mail.ts': 'outbound_sends.source_key: a send\'s internal key, never answered',
  'db/schema/outbound-mail.ts': 'that column',
  // 「返事の下調べ」 (owner decision 2026-12-18): a draft's `basis` is the AI's own list of what it looked up — not the task field.
  'services/mail/reply-context.ts': 'a draft\'s basis: sources kept only when its look-up answered them for the member; shown to the author alone, each read again through the reader (basisView)',
  'services/mail/outbound-mail.ts': 'hands the AI\'s basis to reply-context.ts\'s checkDraft / basisView; the view carries it for the draft\'s author only',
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
  'services/sheet-copies.ts': 'createSheetCopyReach: the actor and every member asked again right before the write leaves (copyInto holds())',
  'services/plugins/plugin-import.ts': 'refreshRecord: before each request (precheck) and after each await',
  'services/plugins/plugin-operation-records.ts': 'answerFor: every operation answer after its sends; refusalNow: a refusal built from the outside system',
  'services/plugins/plugin-operation-similar.ts': 'similar records found around an outside search: each read again before it is listed',
  'services/approvals.ts': 'approve: the operation answered only while the approver reads its record after the send',
}

/** Outside reads that hand back the right they were made with (`still`), and who asks it after the last await. */
const RIGHTS_ASKED_LATER: Record<string, string> = {
  'services/plugins/plugin-import.ts': 'recordContacts hands back mayStill (the connector\'s read scope and the record)',
  'services/mail/outbound-mail.ts': 'collect asks every source\'s still after the last await; the calendar\'s is minutes.ts attendsNow',
  'services/plugins/plugin-pages.ts': 'outsidePage hands back still (the plugin, its connection and account, the record\'s link) as the URL was built',
  'services/operations/records-tools.ts': 'page asks the page\'s still and the caller (stillNow) after the build\'s await, before the URL leaves',
  'services/operations/mail-tools.ts': 'messages / thread ask the record\'s counterparts right (still) and the caller (stillNow) after the reader\'s last await, before anything leaves',
  'services/google-drive.ts': 'pdfForMail: attachCopyOf asks the caller\'s still after Google\'s last answer, before the bytes are handed over',
  'services/mail/linked-files.ts': 'attachLinkedFile asks still (the token, the member, the draft, the link) after its last await, right before the file is put on (linked-files.test.ts)',
}

/**
 * Where a write already done is kept apart from a refused answer (`Refusal.effect`, Codex round 1): made, read by the
 * run's key, and passed on by the route. A new kind of write answered as missing after the fact must be listed here, so
 * its run key never frees a write that happened (a second send).
 */
const EFFECTS: Record<string, string> = {
  'services/plugins/plugin-operation-records.ts': 'answerFor: a sent operation whose record the caller no longer reads; refusalNow keeps it',
  'services/record-engine/act.ts': 'an action written, then no longer readable by its writer',
  'services/ai-runs.ts': 'keyed: the effect settles the key (done / unknown), never freed',
  'routes/record-ai-auth.ts': 'noteEffect → keyedWrite hands it to keyed',
  'services/google-drive.ts': 'put: the same file still being put by another request (`sending`) may be in Drive',
  'routes/google-drive.ts': 'the put route notes its outcome\'s effect',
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
    const USES = /WriteEffect\.|outcome\.effect|answer\.effect|noteEffect/
    const using = files().filter(f => USES.test(text(f)))
    expect(using.filter(f => !(f in EFFECTS)), 'a write answered as missing must keep its key: list it with how').toEqual([])
    expect(Object.keys(EFFECTS).filter(f => !using.includes(f))).toEqual([])
  })

  it('every typed connector call gets a precheck with a synchronous part, or is listed with why', () => {
    const CALLERS: Record<string, string> = {
      'services/plugins/plugin-import.ts': 'precheckFor (withNow) and checks built on it',
      'services/plugin-mapping-check.ts': 'withNow: the role asked again after the host lookup',
      'services/plugins/plugin-operation-sending.ts': 'the caller\'s precheckFor; the read-back after a write (`async () => null`) reads what was just written for the server itself',
      'services/plugins/plugin-operation-similar.ts': 'the caller\'s precheckFor',
      'services/plugins/plugin-operation-undo.ts': 'the caller\'s precheckFor',
    }
    const using = files().filter(f => f !== 'services/plugins/plugin-connector.ts' && /connector\.call\(/.test(text(f)))
    expect(using.filter(f => !(f in CALLERS)), 'pass a Precheck built with withNow, then list it').toEqual([])
    expect(Object.keys(CALLERS).filter(f => !using.includes(f))).toEqual([])
    expect(text('services/plugin-mapping-check.ts')).toMatch(/withNow\(/)
  })

  it('every declared (contract-3) call that acts for a person passes a Precheck built with withNow (Codex follow-up round 2)', () => {
    const src = text('services/plugins/plugin-calls.ts')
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

  it('the operations door asks the bridge grant again after every write it awaits, and after the build of an outside page or a document', () => {
    const bridge = text('services/operations/records-tools.ts')
    const awaited = [...bridge.matchAll(/await (?:deps\.(act|requestApproval|checkPlace|runUpdate|undoLast|requestActionApproval|planAction|outsidePage)|compute\.now)\(/g)].length
    expect(awaited).toBeGreaterThan(0)
    expect([...bridge.matchAll(/await stillNow\(/g)].length, 'each awaited write (or page) is followed by stillNow').toBe(awaited)
    // A 業務の関数's run in the sandbox is awaited too: the grant and the membership asked again right after it.
    expect(text('services/operations/compute-tools.ts')).toMatch(/await runCompute\([^\n]*\n\s*if \(!\(await scope\.stillNow\(\)\)\) return refused\(\)[\s\S]{0,200}scope\.holdsNow\(\)/)
    expect(bridge).toMatch(/stillNow: \(\) => stillNow\(null\),\n\s*holdsNow: \(\) => holdsNow\(null\)/)
  })

  it('every record answer after an outside await reads the record again', () => {
    const using = files().filter(f => /\breadsRecordNow\b/.test(text(f)))
    expect(using.filter(f => !(f in READ_AFTER_AWAIT))).toEqual([])
    expect(Object.keys(READ_AFTER_AWAIT).filter(f => !using.includes(f))).toEqual([])
  })
})

/** The lines after the first match of `at` in `src` (to the next `limit` lines). */
function after(src: string, at: number, limit: number): string {
  return src.slice(at).split('\n').slice(0, limit).join('\n')
}
/** Each match of `call` (its index), definitions left out. */
function callsOf(src: string, call: RegExp): number[] {
  return [...src.matchAll(call)].filter(m => !/function\s+$/.test(src.slice(Math.max(0, (m.index ?? 0) - 30), m.index))).map(m => m.index ?? 0)
}

describe('a check made before an await is asked again after it (authorization review follow-up round 3)', () => {
  it('the body guards ask the AI\'s token again after reading the body, and no records-ai route reads a body itself', () => {
    const guards = text('routes/guards.ts')
    const reads = callsOf(guards, /await jsonOrNull\(/g)
    expect(reads.length).toBeGreaterThan(0)
    expect(reads.filter(i => !/standingAfterAwait\(c\)/.test(after(guards, i, 3))), 'call standingAfterAwait(c) right after the await').toEqual([])
    // One re-read of a token after an await (`holderAgain`): `recordTokenNow` is called only at the door and inside it.
    const readers = files().flatMap(f => [...text(f).matchAll(/\brecordTokenNow\(/g)].filter(m => !/function\s+$/.test(text(f).slice(Math.max(0, (m.index ?? 0) - 30), m.index))).map(() => f))
    expect(readers.sort(), 'read a token again with holderAgain(c, h, needs)').toEqual(['routes/guards.ts', 'routes/record-ai-auth.ts'])
    // The answer gate: every record-token request's answer leaves only while the same token holds (Codex round 1); every
    // guard's gate is listed in tests/security/auth-guards.test.ts.
    expect(guards).toMatch(/const tokenNow = \(\): RecordTokenHolder \| Response => \{\n\s*const now = holderAgain\(c, holder, needs\)/)
    expect(guards).toMatch(/await answerGate\(c, \(\) => \{ const now = tokenNow\(\)/)
    const tokenRoutes = files().filter(f => f.startsWith('routes/') && f !== 'routes/guards.ts' && /\b(aiReads|aiActs|recordToken\()/.test(text(f)))
    expect(tokenRoutes.length).toBeGreaterThan(0)
    expect(tokenRoutes.filter(f => /c\.req\.(json|text|arrayBuffer|parseBody|formData)\(/.test(text(f))), 'read the body through body() / serviceBody').toEqual([])
  })

  it('every AI actor carries the token read again (aiActor(c, h)), and the places deep in a service ask it', () => {
    const oneArg = files().flatMap(f => [...text(f).matchAll(/\baiActor\((?!c, )[^)]*\)/g)].filter(m => !/function aiActor|const aiActor = /.test(text(f).slice(Math.max(0, (m.index ?? 0) - 20), (m.index ?? 0) + 10))).map(() => f))
    expect(oneArg, 'pass the context: aiActor(c, h)').toEqual([])
    expect(text('routes/record-ai-auth.ts')).toMatch(/held: \(\) => tokenHeld\(c, h\)/)
    const ASKS: Record<string, RegExp> = {
      'services/plugin-operation-checks.ts': /function precheckFor\([\s\S]*?actorGone\(actor\)/,
      'services/google-drive.ts': /const runStillHolds = \(\) => \{[\s\S]{0,700}actorGone\(actor\)/,
      'services/record-engine/act.ts': /write: \(\) => \{[\s\S]{0,400}actorGone\(actor\)/,
      'services/plugins/plugin-import.ts': /const readsNow = \(\) => !actorGone\(actor\)/,
      'services/mail/outbound-mail.ts': /function draftAfterAwait\([\s\S]{0,200}actorGone\(actor\)/,
      'services/approvals.ts': /deps\.transactions\.run\(\(\) => \{[\s\S]{0,400}actorGone\(actor\)/,
    }
    for (const [f, re] of Object.entries(ASKS)) expect(text(f), f).toMatch(re)
    const users = files().filter(f => f.startsWith('services/') && /\bactorGone\(/.test(text(f)) && f !== 'services/record-engine/types.ts')
    expect(users.sort()).toEqual(Object.keys(ASKS).sort())
    // Every outside write of a Drive put asks runStillHolds right before it leaves.
    const drive = text('services/google-drive.ts')
    expect([...drive.matchAll(/beforeSend: (\w+)/g)].map(m => m[1]).filter(n => n !== 'runStillHolds')).toEqual([])
  })

  it('every precheck\'s synchronous part compares the installs with the ones it was prepared on (installsAsPrepared)', () => {
    const builders = files().filter(f => f !== 'services/plugins/plugin-connector.ts' && /function precheckFor\(|withNow\(/.test(text(f)) && f.startsWith('services/'))
    const WITHOUT: Record<string, string> = {
      'services/plugins/plugin-calls.ts': 'contract-3 calls: built on plugin-operation-checks precheckFor (installsAsPrepared there)',
      'services/plugins/plugin-operation-approvals.ts': 'asApproved wraps the precheckFor of plugin-operation-checks',
    }
    expect(builders.filter(f => !(f in WITHOUT) && !/installsAsPrepared\(/.test(text(f))), 'ask installsAsPrepared in its now').toEqual([])
    expect(Object.keys(WITHOUT).filter(f => !builders.includes(f))).toEqual([])
    expect(text('services/plugins/plugin-import.ts')).toMatch(/const mayStill = \(\) => installsAsPrepared\(/)
  })

  it('an approved operation asks the approver again before it is sent', () => {
    const src = text('services/plugins/plugin-operation-approvals.ts')
    const start = src.indexOf('async executeApproved(')
    expect(start).toBeGreaterThan(0)
    const body = src.slice(start)
    const calls = [...body.matchAll(/precheckFor\(/g)].map(m => body.slice(Math.max(0, (m.index ?? 0) - 11), m.index))
    expect(calls.length).toBeGreaterThan(0)
    expect(calls.filter(l => l !== 'asApproved('), 'wrap it: asApproved(precheckFor(…))').toEqual([])
    expect(text('services/approvals.ts')).toMatch(/executeApproved\([^\n]*approverNow[,)]/)
  })

  it('an import writes an object only after asking its run\'s right again (stillWrites)', () => {
    const src = text('services/plugins/plugin-import.ts')
    const writes = callsOf(src, /applyOne\(/g).filter(i => !/function applyOne\($/.test(src.slice(i - 9, i + 9)))
    expect(writes.length).toBeGreaterThan(0)
    const before = (i: number) => src.slice(0, i).split('\n').slice(-3).join('\n') + src.slice(i, src.indexOf('\n', i))
    expect(writes.filter(i => !/stillWrites\(/.test(before(i))), 'ask stillWrites(precheck) right before applyOne').toEqual([])
  })

  it('a mail is drafted or sent only after its recipients\' rights and its writer are asked again', () => {
    const src = text('services/mail/outbound-mail.ts')
    const resolved = callsOf(src, /await resolveRefs\(/g)
    expect(resolved.length).toBeGreaterThan(0)
    expect(resolved.filter(i => !/draftAfterAwait\(/.test(after(src, i, 12))), 'call draftAfterAwait after resolving the recipients').toEqual([])
    const sends = callsOf(src, /deps\.mail\.send\(/g)
    expect(sends.length).toBeGreaterThan(0)
    expect(sends.filter(i => !/options\)/.test(after(src, i, 1)))).toEqual([])
    expect(src).toMatch(/const stillSending = \(\) => \{[\s\S]{0,300}fresh\.still\(all\)/)
    expect(src).toMatch(/function sentDomainsFor\([\s\S]{0,400}deps\.roleOf\(/)
    // Members and typed addresses are read after the last await of collect.
    const collect = src.slice(src.indexOf('async function collect('), src.indexOf('function recipientsStill('))
    const awaits = [...collect.matchAll(/= await \w/g)].map(m => m.index ?? 0)
    expect(awaits.length).toBeGreaterThan(0)
    expect(Math.max(...awaits)).toBeLessThan(collect.indexOf('deps.members('))
    expect(text('composition/outbound-mail.ts')).toMatch(/const still = \(\) => \{[\s\S]{0,300}calendarGrantNow\(/)
  })

  it('the bridge answers an approval with the card read for the person now, and link lines only of records they read', () => {
    const bridge = text('services/operations/records-tools.ts')
    const cards = callsOf(bridge, /await deps\.approvalCard\(/g)
    expect(cards.length).toBeGreaterThan(0)
    expect(cards.filter(i => !/holdsNow\(/.test(after(bridge, i, 2)))).toEqual([])
    expect(bridge).toMatch(/changes\.filter\(shownLine\)/)
  })

  it('a plugin package is handed out only while still listed and the caller still a member, after its files are read', () => {
    const src = text('services/plugins/plugin-distribution.ts')
    const reads = callsOf(src, /await shelf\.files\(/g)
    expect(reads.length).toBeGreaterThan(0)
    expect(reads.filter(i => !(/listedNow\(/.test(after(src, i, 5)) && /deps\.isMember\(/.test(after(src, i, 6))))).toEqual([])
  })

  /**
   * Writes and sends after an await (the answer gate covers answers, not these): each site asks its kind's re-check in the
   * synchronous stretch right before it writes. A new site of these kinds is listed here with its re-check.
   */
  it('every write after an outside await asks its re-check right before it (the answer gate\'s other half)', () => {
    const before = (src: string, call: RegExp, check: RegExp, lines: number) => callsOf(src, call)
      .filter(i => !check.test(src.slice(0, i).split('\n').slice(-lines).join('\n')))
    // Drive: a confirmation (the content kept for the member's press) only while the run and the token hold.
    const drive = text('services/google-drive.ts')
    expect(callsOf(drive, /askBeforeOverwrite\(h\./g).length).toBe(2)
    expect(before(drive, /askBeforeOverwrite\(h\./g, /if \(!runStillHolds\(\)\) return fence\.refused/, 2)).toEqual([])
    // An import: the account's first bind and the run's types only after `stillWrites`.
    const imp = text('services/plugins/plugin-import.ts')
    expect(before(imp, /repo\.bindAccount\(/g, /stillWrites\(precheck\)/, 6)).toEqual([])
    expect(before(imp, /storeBusinessTypes\(companyData/g, /const stop = account\.ok \? stillWrites\(precheck\)/, 12)).toEqual([])
    // An approval request: the requester asked in the creating transaction — the token, the operation's own precheck
    const approvals = text('services/approvals.ts')
    // (the operation's own precheck: role, `who`, record), and the approver chosen again for the people as they are now.
    expect(approvals).toMatch(/actorGone\(actor\)[\s\S]{0,120}if \(r\.gone\(\)\)[\s\S]{0,200}resolveApprover\(member, r\.rule, r\.place, [^\n]*\) !== approver[\s\S]{0,1800}writer\.create\(member\.companyId, \{\n\s*type: TYPE/)
    expect(text('services/plugins/plugin-operation-approvals.ts').match(/folder: place, still: \(\) => precheck\.now\?\.\(\) \?\? null/g)).toHaveLength(3)
    // 「同じ」: the person's standing asked again after the plugin's await, the record read and the meeting linked as they are now.
    expect(approvals).toMatch(/async sameAs\([\s\S]{0,3000}await deps\.plugin\([\s\S]{0,900}standing\(now, again\)[\s\S]{0,600}recordReader\(now,/)
    expect(approvals).toMatch(/meetings \? await meetings\.link\(now, a\.meeting/)
    // A declared call's first account bind: its precheck asked again first.
    expect(before(text('services/plugins/plugin-calls.ts'), /repo\.bindAccount\(/g, /if \(precheck\.now\?\.\(\)\)/, 4)).toEqual([])
    // A Drive read: what lets the member's AI read the file asked again after the last Google call, on both answers.
    const reads = callsOf(drive, /renewFilePick\(member, fileId\)\n\s*return ok\(\{/g)
    expect(reads.length).toBe(2)
    expect(before(drive, /renewFilePick\(member, fileId\)\n\s*return ok\(\{/g, /if \(!mayRead\(\)\) return notPicked\(\)/, 2)).toEqual([])
    // A pressed overwrite: the pressing member as they are now, asked by the put before the upload and before the trust.
    expect(text('routes/google-drive.ts')).toMatch(/decideOverwrite\(member, c\.req\.param\('confirmationId'\), c\.var\.body, \(\) => stillStanding\(c\)\)/)
    expect(drive).toMatch(/runId: null, held \}/)
    // A typed operation: a refresh asks the operation's own `who` (its precheck); an update writes the outside read only
    // while its precheck still holds.
    const ops = text('services/plugins/plugin-operations.ts')
    expect(ops).toMatch(/importer\.refreshRecord\(member, pluginId, recordId, precheckFor\(member, actor, plugin, op\.who/)
    expect(before(ops, /importer\.applyOne\(/g, /const stop = precheck\.now\?\.\(\)\n\s*if \(stop\) return conflict\(/, 4)).toEqual([])
    // A Drive put's link to its record: for the member read again after the upload.
    const driveRoutes = text('routes/google-drive.ts')
    const links = callsOf(driveRoutes, /linkPutToRecord\((?!member: Member)/g)
    expect(links.length).toBe(2)
    expect(links.filter(i => !/^linkPutToRecord\((await sessionMemberNow\(c, member\)|after instanceof Response \? null : after\.member),/.test(driveRoutes.slice(i)))).toEqual([])
    // A route that reads its own body (the size limit first): the body guards' one re-read right after it.
    expect(text('routes/agent-events.ts')).toMatch(/await c\.req\.text\(\)\n[^\n]*\n\s*const gone = await standingAfterAwait\(c\)/)
    // A declared call: its checks asked again after the outside answered.
    expect(text('services/plugins/plugin-calls.ts')).toMatch(/\}, precheck\)\n(\s*\/\/[^\n]*\n)*\s*if \(!stopped && !permit\) nowCheck\(\)/)
    // A mail: placed by its context read again; a reply's thread recipients carry the mail-read right.
    const mail = text('services/mail/outbound-mail.ts')
    expect(mail).toMatch(/const again = contextOf\(member, body\)[\s\S]{0,2500}draftPlace\(member, again\)/)
    expect(mail).toMatch(/rights\.push\(\{ source: 'thread', still: \(\) => deps\.mailReadNow/)
  })
})
