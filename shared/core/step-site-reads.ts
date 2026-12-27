/**
 * What a run with no person there may read on a site (`site_reads` of a business plugin's step started by `when:`): which
 * company Skill reads, for which type of record, and which of the record's fields go in and come back. All of it is written
 * by the plugin and accepted by the responsible person; the run's AI names one of these Skills and a record's id, nothing
 * else — no site, no address, no words, no field — so what leaves for the site is only the fields named here.
 *
 * Reading only: it lets nothing be written on a site, and it is not `browser_skills` (a person's step), which says what a
 * step depends on and grants nothing.
 */
import { isValidSkillName } from './names'
import { ONTOLOGY_NAME_RE } from './record-types'
import { RECORD_ID_RE } from './records'

export interface StepSiteRead {
  skill: string
  /** The type of the record it reads for. */
  record: string
  /** The record's field of each of the Skill's items that has another name there. Written only when there is one. */
  with?: Record<string, string>
}

export const MAX_STEP_SITE_READS = 5
const WITH_MAX = 20

/** One entry in its exact form, or null. The one reader: the declaration's, the stored definition's and the turn's. */
function readOne(v: unknown): StepSiteRead | null {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return null
  const o = v as Record<string, unknown>
  if (Object.keys(o).some(k => k !== 'skill' && k !== 'record' && k !== 'with')) return null
  if (typeof o.skill !== 'string' || !isValidSkillName(o.skill) || o.skill.length > 64) return null
  if (typeof o.record !== 'string' || !ONTOLOGY_NAME_RE.test(o.record)) return null
  if (o.with === undefined) return { skill: o.skill, record: o.record }
  if (typeof o.with !== 'object' || o.with === null || Array.isArray(o.with)) return null
  const names = Object.entries(o.with as Record<string, unknown>)
  if (names.length === 0 || names.length > WITH_MAX) return null
  if (!names.every(([item, field]) => ONTOLOGY_NAME_RE.test(item) && typeof field === 'string' && ONTOLOGY_NAME_RE.test(field))) return null
  if (new Set(names.map(([, field]) => field)).size !== names.length) return null
  return { skill: o.skill, record: o.record, with: Object.fromEntries(names) as Record<string, string> }
}

/** The list in its exact form; null: not one. One entry per Skill, so a Skill's name says the whole entry. */
export function readStepSiteReads(v: unknown): StepSiteRead[] | null {
  if (!Array.isArray(v) || v.length === 0 || v.length > MAX_STEP_SITE_READS) return null
  const out: StepSiteRead[] = []
  for (const item of v) {
    const one = readOne(item)
    if (!one || out.some(o => o.skill === one.skill)) return null
    out.push(one)
  }
  return out
}

const same = (a: StepSiteRead, b: StepSiteRead): boolean => {
  const [x, y] = [Object.entries(a.with ?? {}), Object.entries(b.with ?? {})]
  return a.skill === b.skill && a.record === b.record && x.length === y.length && x.every(([k, f]) => b.with?.[k] === f)
}

/** What both lists say alike: the installed step's, narrowed by what the person accepted. */
export const commonSiteReads = (a: readonly StepSiteRead[] | undefined, b: readonly StepSiteRead[] | undefined): StepSiteRead[] =>
  (a ?? []).filter(x => (b ?? []).some(y => same(x, y)))

/**
 * What the run's AI asked to read, in the only form it has: one of the step's Skills and a record of the type written for
 * it. Anything more (a site, words, a field of its choosing) is not in that form: null, and nothing is opened. The record's
 * type is asked of the record itself where it is read; its id's own type is refused here already.
 */
export function siteReadAsked(reads: readonly StepSiteRead[], args: unknown): { read: StepSiteRead; recordId: string } | null {
  if (typeof args !== 'object' || args === null || Array.isArray(args)) return null
  const a = args as Record<string, unknown>
  if (Object.keys(a).some(k => k !== 'skill' && k !== 'record') || typeof a.record !== 'string' || !RECORD_ID_RE.test(a.record)) return null
  const read = reads.find(r => r.skill === a.skill)
  return read && a.record.slice(0, a.record.lastIndexOf('-')) === read.record ? { read, recordId: a.record } : null
}
