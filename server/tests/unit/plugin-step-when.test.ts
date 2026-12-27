/**
 * A business plugin's step started by a time of day (`when:`, design memo 「きっかけで動く手順」, first PR: the time only),
 * and the scheduled job it becomes (schema 7). Guards (each mutation-checked):
 * - `when` is read in a job's time words (day / week / month, 5-minute `at`), the optional words defaulted; an event kind is
 *   refused until it is opened; `for` and `when` never together; `when` on `start: ai_turn` only;
 * - `missed` defaults to the latest within two hours, `skip` or `{ expires_after }` (5m–7d) otherwise, and only beside `when`;
 * - a `when` step takes nothing that goes outside or uses a key (web research, the plugin's operations, connector roles), and
 *   says what it may change and make when it has the records tool;
 * - schema 7 holds exactly a triggered step: a time, its `plugin_step` check, a `plugin_step` run on the PC, the empty grant —
 *   and none of those is any other schema's; the consent changes with the time and the run's ceiling, not with its name or
 *   missed policy; the check is never one a released app names on its claim;
 * - a `when` step is never a record's step (the state-driven parts see only `for` steps).
 */
import { readFileSync, readdirSync } from 'fs'
import { join } from 'path'
import { describe, expect, it } from 'vitest'
import { combineUse, isArrivalStep, isStateStep, isTriggeredStep, parsePluginManifest, validatePluginPackage, type PluginPackage } from '../../../shared/core/plugins'
import {
  JOB_EVENT_CHECK_KINDS, JOB_PC_CHECK_KINDS, JOB_SET_CHECK_KIND, JOB_STEP_CHECK_KIND, jobConsentCanonical, parseJobDefinition, type JobDefinition,
} from '../../../shared/core/jobs'
import { jobStepLines } from '../../../shared/core/job-words'
import { jobStepCeiling, triggeredStepJob } from '../../../shared/core/plugin-step-jobs'
import { readStepSiteReads, siteReadAsked, siteReadHolds } from '../../../shared/core/step-site-reads'
import { stepMayCompute, stepRunMayWrite } from '../../../shared/core/plugin-step-runs'

const DIR = join(__dirname, '../fixtures/plugins/sample-flow')
const FLOW = {
  manifest: readFileSync(join(DIR, 'plugin.yaml'), 'utf8'),
  types: Object.fromEntries(readdirSync(join(DIR, 'types')).map(f => [f.replace(/\.md$/, ''), readFileSync(join(DIR, 'types', f), 'utf8')])),
  steps: Object.fromEntries(readdirSync(join(DIR, 'steps')).map(f => [`steps/${f}`, readFileSync(join(DIR, 'steps', f), 'utf8')])),
  mapping: null, ui: ['ui/deal.html', 'ui/index.html'],
}

/** sample-flow with one more step, written as the lines under its name. */
function withStep(lines: string): { ok: true; value: PluginPackage } | { ok: false; errors: string[] } {
  const manifest = FLOW.manifest.replace('\nui:', `  morning_follow_up:\n${lines.split('\n').map(l => `    ${l}`).join('\n')}\n\nui:`)
  return validatePluginPackage({ ...FLOW, manifest })
}
const MORNING = [
  'label: 返事待ちを洗う',
  'when: { every: day, at: "08:00", business_days_only: true }',
  'start: ai_turn',
  'procedure: { default: steps/proposal.md }',
  'tools: [records, outbound_draft]',
  'actions: []',
  'creates: [task]',
].join('\n')
function stepOf(lines: string) {
  const r = withStep(lines)
  if (!r.ok) throw new Error(r.errors.join('\n'))
  return r.value.manifest.steps.morning_follow_up
}
function errorsOf(lines: string): string {
  const r = withStep(lines)
  return r.ok ? '' : r.errors.join('\n')
}
const swap = (from: string, to: string) => {
  if (!MORNING.includes(from)) throw new Error(`not in MORNING: ${from}`)
  return MORNING.replace(from, to)
}

describe('a step started by when: (the time)', () => {
  it('reads the time in a job\'s words, the optional words defaulted, and missed defaulting to the latest within two hours', () => {
    expect(stepOf(MORNING)).toMatchObject({
      when: { kind: 'time', time: { every: 'day', at: '08:00', businessDaysOnly: true } },
      missed: { policy: 'latest_only', expiresAfterMinutes: 120 },
    })
    expect(stepOf(MORNING).for).toBeUndefined()
    expect(stepOf(swap('when: { every: day, at: "08:00", business_days_only: true }', 'when: { every: day, at: "08:00" }')).when)
      .toEqual({ kind: 'time', time: { every: 'day', at: '08:00', businessDaysOnly: false } })
    expect(stepOf(swap('when: { every: day, at: "08:00", business_days_only: true }', 'when: { every: week, weekday: mon, at: "09:30" }')).when)
      .toEqual({ kind: 'time', time: { every: 'week', weekday: 'mon', at: '09:30', businessDaysBefore: 0 } })
    expect(stepOf(swap('when: { every: day, at: "08:00", business_days_only: true }', 'when: { every: month, day: last, at: "17:00", if_holiday: before }')).when)
      .toEqual({ kind: 'time', time: { every: 'month', day: 'last', at: '17:00', ifHoliday: 'before' } })
  })

  it('reads missed: skip, or expires_after within 5m–7d, and only beside when', () => {
    expect(stepOf(`${MORNING}\nmissed: skip`).missed).toEqual({ policy: 'skip', expiresAfterMinutes: 120 })
    expect(stepOf(`${MORNING}\nmissed: { expires_after: 6h }`).missed).toEqual({ policy: 'latest_only', expiresAfterMinutes: 360 })
    expect(stepOf(`${MORNING}\nmissed: { expires_after: 2d }`).missed).toEqual({ policy: 'latest_only', expiresAfterMinutes: 2880 })
    for (const bad of ['missed: { expires_after: 4m }', 'missed: { expires_after: 8d }', 'missed: { expires_after: soon }', 'missed: always']) {
      expect(errorsOf(`${MORNING}\n${bad}`), bad).toMatch(/missed は skip か/)
    }
    const byState = 'label: x\nfor: { type: deal, state: open }\nstart: ai_turn\nprocedure: { default: steps/proposal.md }\ntools: [records]'
    expect(stepOf(byState).missed).toBeUndefined()
    expect(errorsOf(`${byState}\nmissed: skip`)).toMatch(/missed は when を書いた手順だけ/)
  })

  it('refuses a wrong time, an event not opened yet, for and when together, and when on a person\'s step', () => {
    const when = 'when: { every: day, at: "08:00", business_days_only: true }'
    expect(errorsOf(swap(when, 'when: { every: day, at: "08:03" }'))).toMatch(/at は 5 分きざみ/)
    expect(errorsOf(swap(when, 'when: { every: hour, at: "08:00" }'))).toMatch(/every は day \/ week \/ month/)
    expect(errorsOf(swap(when, 'when: { every: week, weekday: someday, at: "08:00" }'))).toMatch(/weekday は mon/)
    expect(errorsOf(swap(when, 'when: { every: day, at: "08:00", weekday: mon }'))).toMatch(/知らない項目「weekday」/)
    expect(errorsOf(swap(when, 'when: "0 8 * * *"'))).toMatch(/when は \{ every: day/)
    expect(errorsOf(swap(when, 'when: { mail_from_counterpart: {} }'))).toMatch(/このきっかけはまだ使えません/)
    expect(errorsOf(`${MORNING}\nfor: { type: deal, state: open }`)).toMatch(/for と when のどちらか一方/)
    expect(errorsOf(swap('start: ai_turn', 'start: person'))).toMatch(/when は start: ai_turn の手順だけ/)
  })

  it('takes nothing that goes outside or uses a key, and says what it may change and make', () => {
    expect(errorsOf(swap('tools: [records, outbound_draft]', 'tools: [records, web_research]'))).toMatch(/「web_research」: when の手順には書けません/)
    expect(errorsOf(swap('tools: [records, outbound_draft]', 'tools: [records, plugin_operations]'))).toMatch(/「plugin_operations」: when の手順には書けません/)
    expect(errorsOf(`${MORNING}\nconnector_roles: [mail.read]`)).toMatch(/connector_roles: when の手順には書けません/)
    // The PC's run is given no file tool: declared, they would pass here and then do nothing.
    expect(errorsOf(swap('tools: [records, outbound_draft]', 'tools: [records, files_read]'))).toMatch(/「files_read」: when の手順には書けません/)
    expect(errorsOf(swap('tools: [records, outbound_draft]', 'tools: [records, files_write]'))).toMatch(/「files_write」: when の手順には書けません/)
    expect(errorsOf(swap('actions: []\n', ''))).toMatch(/actions）と作ってよい型（creates）を書いてください/)
    expect(errorsOf(swap('creates: [task]', ''))).toMatch(/actions）と作ってよい型（creates）を書いてください/)
    // Without records there is nothing to say.
    expect(stepOf(swap('tools: [records, outbound_draft]', 'tools: [outbound_draft]').replace('actions: []\ncreates: [task]', '')).tools).toEqual(['outbound_draft'])
  })

  it('is never a record\'s step: the state-driven parts see only for steps, and it writes only what it says', () => {
    const step = stepOf(MORNING)
    expect(isStateStep(step)).toBe(false)
    // No own type to fall back on: an action it did not declare is refused.
    expect(stepRunMayWrite(step, { kind: 'action', type: 'deal', action: 'close' })).toBe(false)
    expect(stepRunMayWrite(step, { kind: 'create', type: 'task' })).toBe(true)
    expect(stepRunMayWrite(step, { kind: 'create', type: 'deal' })).toBe(false)
  })
})

describe('a step started by a meeting\'s minutes (when: { minutes_read: { about } }, 2c)', () => {
  const when = 'when: { every: day, at: "08:00", business_days_only: true }'
  it('takes one of the plugin\'s own types, defaults to 24 hours, and becomes a step_event job', () => {
    const step = stepOf(swap(when, 'when: { minutes_read: { about: deal } }'))
    expect(step.when).toEqual({ kind: 'event', event: 'minutes_read', about: 'deal' })
    expect(step.missed).toEqual({ policy: 'latest_only', expiresAfterMinutes: 1440 })
    const r = triggeredStepJob({ pluginId: 'sample-flow', stepName: 'morning_follow_up', step, procedure: { source: 'plugin', fingerprint: 'b'.repeat(64) }, actingUser: 'u-sales' })
    expect(r.ok && r.definition.trigger).toEqual({ kind: 'step_event', event: 'minutes_read', about: 'deal' })
  })
  it('refuses a type not the plugin\'s, another key, or the event beside a time', () => {
    // A core type (or a typo) would make every meeting "unclear": only the plugin's own types.
    expect(errorsOf(swap(when, 'when: { minutes_read: { about: project } }'))).toMatch(/about は、このプラグインの型（types）の1つ/)
    expect(errorsOf(swap(when, 'when: { minutes_read: { about: deal, state: open } }'))).toMatch(/知らない項目「state」/)
    expect(errorsOf(swap(when, 'when: { minutes_read: { about: deal }, every: day }'))).toMatch(/知らない項目「every」/)
    expect(errorsOf(swap(when, 'when: { minutes_read: deal }'))).toMatch(/minutes_read: \{ about: 型 \}/)
  })
})

describe('the job a when step becomes (schema 7)', () => {
  const PROC = { source: 'plugin' as const, fingerprint: 'b'.repeat(64) }
  const job = (lines = MORNING): JobDefinition => {
    const r = triggeredStepJob({ pluginId: 'sample-flow', stepName: 'morning_follow_up', step: stepOf(lines), procedure: PROC, actingUser: 'u-sales' })
    if (!r.ok) throw new Error(r.problems.join())
    return r.definition
  }
  const problems = (edit: (d: Record<string, unknown>) => void): string[] => {
    const d = JSON.parse(JSON.stringify(job())) as Record<string, unknown>
    edit(d)
    const r = parseJobDefinition(d)
    return r.ok ? [] : r.problems
  }

  it('is the step at its time on the responsible person\'s PC, its ceiling in the run, the empty grant, 20 a day', () => {
    expect(job()).toEqual({
      schema: 7, name: '返事待ちを洗う', actingUser: 'u-sales',
      trigger: { every: 'day', at: '08:00', businessDaysOnly: true },
      check: { kind: 'plugin_step' },
      run: { kind: 'plugin_step', plugin: 'sample-flow', step: 'morning_follow_up', procedure: PROC, tools: ['records', 'outbound_draft'], actions: [], creates: ['task'] },
      placement: 'a',
      missed: { policy: 'latest_only', expiresAfterMinutes: 120 },
      grant: { tools: [], creates: [], routes: [], reads: { paths: [], calls: [] }, writes: { area: 'none' }, outbound: 'none', limits: { minutes: 30, runsPerDay: 20 } },
    })
    const readMinutes = (withStep(MORNING) as { value: PluginPackage }).value.manifest.steps.read_minutes
    expect(triggeredStepJob({ pluginId: 'sample-flow', stepName: 'read_minutes', step: readMinutes, procedure: PROC, actingUser: 'u' }))
      .toEqual({ ok: false, problems: ['step.NOT_TRIGGERED'] })
  })

  it('holds each of its pieces alone, and no other schema holds them', () => {
    expect(problems(d => { (d.grant as { tools: string[] }).tools = ['records'] })).toContain('grant.STEP_GRANTS_NOTHING')
    expect(problems(d => { d.placement = 'e' })).toContain('placement.STEP_RUNS_ON_PC')
    expect(problems(d => { d.check = { kind: 'new_files', path: 'x' } })).toContain('check.STEP_SCHEMA_NEEDS_PLUGIN_STEP')
    expect(problems(d => { d.run = { kind: 'procedure', procedure: { source: 'company_skill', skill: 'x', fingerprint: 'a'.repeat(40) } } })).toContain('run.STEP_SCHEMA_RUNS_A_STEP')
    expect(problems(d => { d.trigger = { kind: 'record', type: 'task', event: 'state', to: 'done', assignee: 'responsible', startRecord: 'task-x', followMadeTask: false } })).not.toEqual([])
    expect(problems(d => { d.schema = 1 })).toEqual(expect.arrayContaining(['run.PLUGIN_STEP_STEP_SCHEMA_ONLY', 'check.PLUGIN_STEP_STEP_SCHEMA_ONLY']))
    expect(problems(d => { (d.run as { tools: string[] }).tools = ['records', 'web_research'] })).toContain('run.tools.BAD')
    expect(problems(d => { (d.run as { tools: string[] }).tools = ['records', 'plugin_operations'] })).toContain('run.tools.BAD')
    expect(problems(d => { (d.run as { tools: string[] }).tools = ['outbound_draft'] })).toContain('run.NEEDS_RECORDS')
    expect(problems(d => { (d.run as { procedure: unknown }).procedure = { source: 'plugin', fingerprint: 'b'.repeat(64), version: '0.2.0' } })).toContain('run.procedure.UNKNOWN_KEY')
    expect(problems(d => { (d.run as { extra?: number }).extra = 1 })).toContain('run.UNKNOWN_KEY')
  })

  it('asks a new acceptance when its time or ceiling changes, not its name or missed policy', () => {
    const base = jobConsentCanonical(job())
    expect(jobConsentCanonical({ ...job(), name: '別の名前' })).toBe(base)
    expect(jobConsentCanonical(job(`${MORNING}\nmissed: skip`))).toBe(base)
    expect(jobConsentCanonical(job(swap('at: "08:00"', 'at: "09:00"')))).not.toBe(base)
    expect(jobConsentCanonical(job(swap('creates: [task]', 'creates: [task, deal]')))).not.toBe(base)
    expect(jobConsentCanonical({ ...job(), run: { ...job().run, procedure: { source: 'plugin', fingerprint: 'c'.repeat(64) } } as JobDefinition['run'] })).not.toBe(base)
  })

  it('is checked by a kind no released app names on its claim', () => {
    const named: readonly string[] = [...JOB_PC_CHECK_KINDS, ...JOB_EVENT_CHECK_KINDS, JOB_SET_CHECK_KIND]
    expect(named).not.toContain(JOB_STEP_CHECK_KIND)
  })
})

describe('the 業務の関数 a step\'s AI may ask (computes)', () => {
  const COMPUTE = '\ncompute:\n  discount_approval:\n    label: 値引きの承認の要否\n    input:\n      rate: { kind: number }\n    output:\n      needs: { kind: boolean }\n    table:\n      rows:\n        - when: { rate: { gt: 15 } }\n          then: { needs: true }\n      otherwise: { needs: false }\n'
  const read = (lines: string) => validatePluginPackage({
    ...FLOW, manifest: FLOW.manifest.replace('\nui:\n  bridge: 1', `  morning_follow_up:\n${lines.split('\n').map(l => `    ${l}`).join('\n')}\n${COMPUTE}\nui:\n  bridge: 3`),
  })
  const step = (lines: string) => {
    const r = read(lines)
    if (!r.ok) throw new Error(r.errors.join('\n'))
    return r.value.manifest.steps.morning_follow_up
  }
  const errors = (lines: string) => { const r = read(lines); return r.ok ? '' : r.errors.join('\n') }
  const NAMED = `${MORNING}\ncomputes: [discount_approval]`
  const jobOf = (lines: string) => {
    const r = triggeredStepJob({ pluginId: 'sample-flow', stepName: 'morning_follow_up', step: step(lines), procedure: { source: 'plugin', fingerprint: 'b'.repeat(64) }, actingUser: 'u-sales' })
    if (!r.ok) throw new Error(r.problems.join())
    return r.definition
  }

  it('are the ones it names and the plugin has, with the records tool; none named is none', () => {
    expect(stepMayCompute(step(NAMED), 'discount_approval')).toBe(true)
    expect(stepMayCompute(step(NAMED), 'other')).toBe(false)
    expect(stepMayCompute(step(MORNING), 'discount_approval')).toBe(false)
    expect(stepMayCompute({ tools: ['outbound_draft'], computes: ['discount_approval'] }, 'discount_approval')).toBe(false)
    expect(errors(`${MORNING}\ncomputes: [nothing_here]`)).toMatch(/「nothing_here」は、compute にない業務の関数/)
    expect(errors(`${MORNING}\ncomputes: discount_approval`)).toMatch(/computes/)
    expect(errors(NAMED.replace('tools: [records, outbound_draft]', 'tools: [outbound_draft]').replace('creates: [task]\n', ''))).toMatch(/computes/)
  })

  it('go into its job only when it names one, are said to the person who accepts, and need a new acceptance', () => {
    expect((jobOf(MORNING).run as object)).not.toHaveProperty('computes')
    const named = jobOf(NAMED)
    expect(named.run).toMatchObject({ computes: ['discount_approval'] })
    expect(parseJobDefinition(JSON.parse(JSON.stringify(named)))).toMatchObject({ ok: true })
    expect(jobConsentCanonical(named)).not.toBe(jobConsentCanonical(jobOf(MORNING)))
    const bad = (computes: unknown) => { const r = parseJobDefinition({ ...named, run: { ...named.run, computes } }); return r.ok ? [] : r.problems }
    for (const v of [[], null, 'discount_approval', ['A b'], ['x', 'x']]) expect(bad(v), JSON.stringify(v)).toContain('run.computes.BAD')
    if (named.run.kind !== 'plugin_step') throw new Error('not a step')
    expect(jobStepLines(named.run, named.grant.limits).join('\n')).toContain('計算：1種類')
    expect(jobStepLines({ ...named.run, computes: undefined }, named.grant.limits).join('\n')).not.toContain('計算')
  })

  it('of a timed run are what the installed step and the accepted run both name', () => {
    const at = step(NAMED)
    expect(jobStepCeiling(at, { tools: ['records'], actions: [], creates: [], computes: ['discount_approval', 'gone'] }).computes).toEqual(['discount_approval'])
    expect(jobStepCeiling(at, { tools: ['records'], actions: [], creates: [] }).computes).toEqual([])
  })
})

describe('what a run with nobody there reads on a site (site_reads)', () => {
  // Two made-up businesses, by the same words: a supplier's delivery dates, a course's applicants.
  const READS = 'site_reads:\n  - { skill: delivery-check, site: supplier.example.com, record: deal, takes: { code: order_no }, gives: { arrives_on: delivery_on } }\n  - { skill: applicants-count, site: courses.example.com, record: deal, takes: { course: course_no } }'
  const NAMED = `${MORNING}\n${READS}`
  const jobOf = (lines: string) => {
    const r = triggeredStepJob({ pluginId: 'sample-flow', stepName: 'morning_follow_up', step: stepOf(lines), procedure: { source: 'plugin', fingerprint: 'b'.repeat(64) }, actingUser: 'u-sales' })
    if (!r.ok || r.definition.run.kind !== 'plugin_step') throw new Error('not a step job')
    return { definition: r.definition, run: r.definition.run }
  }

  it('is written on a step started by `when` only, for a type of the plugin, with the records tool', () => {
    expect(stepOf(NAMED).siteReads).toEqual([
      { skill: 'delivery-check', site: 'supplier.example.com', record: 'deal', takes: { code: 'order_no' }, gives: { arrives_on: 'delivery_on' } },
      { skill: 'applicants-count', site: 'courses.example.com', record: 'deal', takes: { course: 'course_no' } },
    ])
    expect(stepOf(MORNING)).not.toHaveProperty('siteReads')
    const other = (start: string) => errorsOf(`${NAMED.replace(/when: .*/, 'for: { type: deal, state: proposing }').replace('start: ai_turn', `start: ${start}`)}`)
    expect(other('person')).toMatch(/site_reads は、時刻か議事録で始まる手順/)
    expect(other('ai_turn')).toMatch(/site_reads は、時刻か議事録で始まる手順/)
    expect(errorsOf(NAMED.replaceAll('record: deal', 'record: nothing_here'))).toMatch(/「nothing_here」という型は/)
    expect(errorsOf(NAMED.replace('tools: [records, outbound_draft]', 'tools: [outbound_draft]').replace('creates: [task]', 'creates: []'))).toMatch(/site_reads を書くときは、tools に records も/)
    expect(errorsOf(`${MORNING}\nbrowser_skills: [delivery-check]`)).toMatch(/browser_skills は、start: person の手順だけ/)
  })

  it('names one site and all that leaves for it, and takes no words or address, no Skill twice for a type and no field twice', () => {
    for (const bad of [
      '- { skill: a-b, record: deal, takes: { code: phone } }', '- { skill: a-b, site: https://a.example.com/x, record: deal, takes: { code: phone } }',
      '- { skill: a-b, site: a.example.com, record: deal }', '- { skill: a-b, site: a.example.com, record: deal, takes: { code: phone }, task: 全部読む }', '- { skill: ../x, site: a.example.com, record: deal, takes: { code: phone } }',
      '- { skill: a-b, site: a.example.com, record: deal, takes: { code: phone } }\n  - { skill: a-b, site: a.example.com, record: deal, takes: { code: order_no } }',
      '- { skill: a-b, site: a.example.com, record: deal, takes: { code: phone, name: phone } }', '- { skill: a-b, site: a.example.com, record: deal, takes: { code: phone }, gives: { state: phone } }',
      '- { skill: a-b, site: a.example.com, record: deal, takes: { code: phone }, gives: { code: order_no } }',
    ]) expect(errorsOf(`${MORNING}\nsite_reads:\n  ${bad}`), bad).toMatch(/site_reads は、サイトを読む会社の Skill/)
    expect(errorsOf(`${MORNING}\nsite_reads: []`)).toMatch(/site_reads は、サイトを読む会社の Skill/)
  })

  it('goes into its job only when written, is said to the person who accepts, and a change asks them again', () => {
    expect(jobOf(MORNING).run).not.toHaveProperty('siteReads')
    const { definition, run } = jobOf(NAMED)
    expect(parseJobDefinition(JSON.parse(JSON.stringify(definition)))).toEqual({ ok: true, definition })
    expect(jobStepLines(run, definition.grant.limits).filter(l => l.startsWith('サイト'))).toEqual(['supplier', 'courses'].map(s => `サイトを見る（読むだけ）：${s}.example.com（会社の Skill「${s === 'supplier' ? 'delivery-check' : 'applicants-count'}」の調べ方で、あなたのログインを使います）`))
    expect(jobStepLines(jobOf(MORNING).run, definition.grant.limits).join('\n')).not.toMatch(/サイト/)
    const consents = [MORNING, NAMED, NAMED.replace('code: order_no', 'code: phone'), NAMED.replace('supplier.', 'other.'), NAMED.replace('code: order_no', 'code: order_no, name: customer')].map(l => jobConsentCanonical(jobOf(l).definition))
    expect(new Set(consents).size).toBe(5)
    for (const siteReads of [[], null, [{ skill: 'a-b' }], [{ skill: 'a-b', site: 'a.example.com', record: 'deal' }], [{ skill: 'a-b', record: 'deal', takes: { code: 'x' } }]]) {
      const r = parseJobDefinition({ ...definition, run: { ...run, siteReads } })
      expect(r.ok ? [] : r.problems).toContain('run.siteReads.BAD')
    }
  })

  it('of a run is what the installed step and the accepted run say alike, its fields too', () => {
    const at = stepOf(NAMED)
    const accepted = (code: string, site = 'supplier.example.com', arrives_on = 'delivery_on') => [{ skill: 'delivery-check', site, record: 'deal', takes: { code }, gives: { arrives_on } }]
    const run = { tools: ['records'], actions: [], creates: [] }
    expect(jobStepCeiling(at, { ...run, siteReads: accepted('order_no') }).siteReads).toEqual(accepted('order_no'))
    for (const other of [accepted('phone'), accepted('order_no', 'other.example.com'), accepted('order_no', undefined, 'due')]) expect(jobStepCeiling(at, { ...run, siteReads: other }).siteReads).toEqual([])
    expect(jobStepCeiling(at, run).siteReads).toEqual([])
  })

  it('is held against the Skill as it is now: another site or one more thing handed over reads nothing, mended words ask nobody', () => {
    const [read] = stepOf(NAMED).siteReads ?? []
    const skill = { site: 'supplier.example.com', takes: { code: {} }, gives: { arrives_on: {}, state: {} } }
    const fields = { code: 'order_no', arrives_on: 'delivery_on' }
    expect(siteReadHolds(read, skill)).toEqual({ ok: true, fields })
    // What comes back more goes into the record's own field, and what is gone is left out: neither leaves for the site.
    expect(siteReadHolds(read, { ...skill, gives: { ...skill.gives, note: {} } })).toEqual({ ok: true, fields })
    expect(siteReadHolds(read, { ...skill, gives: {} })).toEqual({ ok: true, fields: { code: 'order_no' } })
    for (const site of ['other.example.com', null]) expect(siteReadHolds(read, { ...skill, site })).toEqual({ ok: false, changed: 'site' })
    expect(siteReadHolds(read, { ...skill, takes: { code: {}, phone: { required: false } } })).toEqual({ ok: false, changed: 'takes' })
    // What was accepted to come back is no leave to hand it over.
    expect(siteReadHolds(read, { ...skill, takes: { code: {}, arrives_on: {} }, gives: {} })).toEqual({ ok: false, changed: 'takes' })
  })

  it('is asked for by a Skill and a record alone: any other word, Skill or type of record opens nothing', () => {
    const reads = stepOf(NAMED).siteReads ?? []
    const record = 'deal-3f2a9c0b'
    expect(siteReadAsked(reads, { skill: 'delivery-check', record })).toEqual({ read: reads[0], recordId: record })
    for (const bad of [
      { skill: 'delivery-check', record, takes: { code: 'phone' } }, { skill: 'delivery-check', record, site: 'shop.example.com' }, { skill: 'delivery-check', record, task: '電話番号で探して' },
      { skill: 'other', record }, { skill: 'delivery-check', record: 'customer-3f2a9c0b' }, { skill: 'delivery-check' }, null, 'delivery-check',
    ]) expect(siteReadAsked(reads, bad), JSON.stringify(bad)).toBeNull()
  })

  it('may use one Skill for two types of record: the record says which, and each hands over its own fields', () => {
    const reads = readStepSiteReads([
      { skill: 'address-check', site: 'post.example.com', record: 'deal', takes: { code: 'zip' } }, { skill: 'address-check', site: 'post.example.com', record: 'customer', takes: { code: 'home_zip' } },
    ])!
    expect(siteReadAsked(reads, { skill: 'address-check', record: 'customer-3f2a9c0b' })?.read).toEqual(reads[1])
    expect(siteReadAsked(reads, { skill: 'address-check', record: 'deal-3f2a9c0b' })?.read).toEqual(reads[0])
    expect(siteReadAsked(reads, { skill: 'address-check', record: 'task-3f2a9c0b' })).toBeNull()
  })
})

describe('the ceiling of a timed step\'s run (jobStepCeiling)', () => {
  const installed = {
    label: '朝', start: 'ai_turn' as const, procedure: { default: 'steps/a.md', overridable: false }, tools: ['records', 'outbound_draft'],
    connectorRoles: ['mail.read'], actions: ['task.set_due', 'task.close'], creates: ['task', 'decision'],
    when: { kind: 'time' as const, time: { every: 'day' as const, at: '08:00', businessDaysOnly: false } }, missed: { policy: 'latest_only' as const, expiresAfterMinutes: 120 },
  }
  it('is what both the installed step and the accepted run allow, with no connector role', () => {
    const c = jobStepCeiling(installed, { tools: ['records'], actions: ['task.set_due'], creates: ['task'] })
    expect(c).toMatchObject({ tools: ['records'], actions: ['task.set_due'], creates: ['task'], connectorRoles: [] })
    expect(jobStepCeiling(installed, { tools: ['records'], actions: [], creates: [] })).toMatchObject({ actions: [], creates: [] })
  })
})

describe('a step started by an outside signal (when: { outside: { event, about, match } })', () => {
  const when = 'when: { every: day, at: "08:00", business_days_only: true }'
  const outside = (words: string) => swap(when, `when: { outside: { ${words} } }`)
  const SIGNAL = outside('event: mail_arrived, about: deal, match: thread_ref')
  /** sample-flow whose deal keeps the outside's number, as the step needs it. */
  const DEAL = FLOW.types.deal
  const withNumber = DEAL.replace('fields:\n', 'fields:\n  thread_ref: { kind: text, label: 問い合わせの番号 }\n')
  const typesWith = (deal: string, lines: string) => validatePluginPackage({ ...FLOW, types: { ...FLOW.types, deal },
    manifest: FLOW.manifest.replace('connector: sample-hub >= 0.1.0', 'connector: sample-inbox >= 1.0.0')
      .replace('\nui:', `  morning_follow_up:\n${lines.split('\n').map(l => `    ${l}`).join('\n')}\n\nui:`) })
  const wrong = (r: ReturnType<typeof typesWith>) => (r.ok ? '' : r.errors.join('\n'))
  const connector = (() => {
    const r = parsePluginManifest(readFileSync(join(DIR, '../sample-inbox/plugin.yaml'), 'utf8'))
    if (!r.ok) throw new Error(r.errors.join('\n'))
    return r.value
  })()

  it('is its own kind: no job is made of it, and it is no record\'s step', () => {
    const r = typesWith(withNumber, SIGNAL)
    if (!r.ok) throw new Error(r.errors.join('\n'))
    const step = r.value.manifest.steps.morning_follow_up
    expect(step.when).toEqual({ kind: 'outside', event: 'mail_arrived', about: 'deal', match: 'thread_ref' })
    expect([isArrivalStep(step), isTriggeredStep(step), isStateStep(step)]).toEqual([true, false, false])
    expect('missed' in step).toBe(false)
    expect(triggeredStepJob({ pluginId: 'sample-flow', stepName: 'morning_follow_up', step, procedure: { source: 'plugin', fingerprint: 'b'.repeat(64) }, actingUser: 'u-sales' }))
      .toEqual({ ok: false, problems: ['step.NOT_TRIGGERED'] })
  })

  it('needs its record to be somebody\'s and to keep the number in a text field', () => {
    expect(wrong(typesWith(DEAL, SIGNAL))).toMatch(/文字の欄「thread_ref」（kind: text, source: server）がありません/)
    expect(wrong(typesWith(withNumber.replace('thread_ref: { kind: text,', 'thread_ref: { kind: number,'), SIGNAL))).toMatch(/文字の欄「thread_ref」/)
    // A text kept in the record's file is not where the server looks it up.
    expect(wrong(typesWith(withNumber.replace('thread_ref: { kind: text,', 'thread_ref: { kind: text, source: file,'), SIGNAL))).toMatch(/文字の欄「thread_ref」/)
    expect(errorsOf(outside('event: mail_arrived, about: project, match: thread_ref'))).toMatch(/about は、このプラグインの型（types）の1つ/)
  })

  it('is a use of the connector by itself: nothing else of it has to be named; naming one for nothing is refused', () => {
    const dir = join(DIR, '../../plugins-arrivals/arrivals-shipping')
    const manifest = readFileSync(join(dir, 'plugin.yaml'), 'utf8')
    expect(parsePluginManifest(manifest)).toMatchObject({ ok: true, value: { uses: { operations: {}, objects: {} } } })
    const unused = parsePluginManifest(manifest.replace('when: { outside: { event: order_placed, about: parcel, match: order_no } }', 'when: { every: day, at: "08:00" }'))
    expect(unused.ok ? '' : unused.errors.join('\n')).toMatch(/connector を書いたら/)
  })

  it('says neither who runs it nor how long it waits, takes no other word, and nothing that goes outside', () => {
    expect(errorsOf(`${SIGNAL}\nmissed: skip`)).toMatch(/missed は、外の合図で始まる手順には書けません/)
    expect(errorsOf(`${SIGNAL}\nruns_as: { from: assignee }`)).toMatch(/runs_as は、外の合図で始まる手順には書けません/)
    expect(errorsOf(outside('event: mail_arrived, about: deal, match: thread_ref, state: open'))).toMatch(/知らない項目「state」/)
    expect(errorsOf(outside('event: mail_arrived, about: deal'))).toMatch(/match は、相手の番号を入れておく欄/)
    expect(errorsOf(swap(when, 'when: { outside: mail_arrived }'))).toMatch(/outside: \{ event: つなぎ先の知らせ/)
    expect(errorsOf(SIGNAL.replace('tools: [records, outbound_draft]', 'tools: [records, plugin_operations]'))).toMatch(/「plugin_operations」: when の手順には書けません/)
  })

  it('the connector has to say that event, always with the number as an id', () => {
    const said = (words: string) => {
      const r = typesWith(withNumber.replace('  thread_ref:', '  queue: { kind: text, label: 窓口 }\n  message_ref: { kind: text, label: 番号 }\n  thread_ref:'), outside(words))
      if (!r.ok) throw new Error(r.errors.join('\n'))
      const used = combineUse(r.value, connector)
      return used.ok ? '' : used.errors.filter(e => e.includes('outside')).join('\n')
    }
    expect(said('event: mail_arrived, about: deal, match: thread_ref')).toBe('')
    expect(said('event: never_said, about: deal, match: thread_ref')).toMatch(/知らせ「never_said」は「見本の受信箱」1\.0\.0 にありません/)
    // Not always there, and not a number at all.
    expect(said('event: mail_arrived, about: deal, match: message_ref')).toMatch(/必須の番号の項目/)
    expect(said('event: mail_arrived, about: deal, match: queue')).toMatch(/必須の番号の項目/)
  })
})
