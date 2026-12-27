/**
 * What a run with no person there may read on a site (`site_reads` of a business plugin's step started by `when:`): which
 * company Skill reads, on which site, for which type of record, and which of the record's fields leave for the site and take
 * what comes back. All of it is written by the plugin and accepted by the responsible person; the run's AI names one of these
 * Skills and a record's id, nothing else — no site, no address, no words, no field.
 *
 * The Skill's own text may be mended without asking the person again; what they accepted is held against the Skill as it is
 * now at each read (`siteReadHolds`): another site, or one more thing handed to it, reads nothing until the plugin says so
 * here and the person accepts that.
 *
 * Reading only: it lets nothing be written on a site, and it is not `browser_skills` (a person's step), which says what a
 * step depends on and grants nothing.
 */
import { normalizeBrowserHost } from './browser-operation'
import { isValidSkillName } from './names'
import { ONTOLOGY_NAME_RE } from './record-types'
import { RECORD_ID_RE } from './records'

/** The record's field of each of the Skill's items, by the item's name. */
type Fields = Record<string, string>
export interface StepSiteRead {
  skill: string
  /** The one site it opens. */
  site: string
  /** The type of the record it reads for. */
  record: string
  /** Every item handed to the site, and the field its value is taken from: all that leaves. */
  takes: Fields
  /** The items that come back into a field of another name. Written only when there is one. */
  gives?: Fields
}

/** Loose on purpose: an app or a server that knows less refuses the whole plugin, so it can not be raised later. */
export const MAX_STEP_SITE_READS = 20
const FIELDS_MAX = 20
const KEYS = ['skill', 'site', 'record', 'takes', 'gives']

function fieldsOf(v: unknown): Fields | null {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return null
  const names = Object.entries(v as Record<string, unknown>)
  if (names.length === 0 || names.length > FIELDS_MAX) return null
  if (!names.every(([item, field]) => ONTOLOGY_NAME_RE.test(item) && typeof field === 'string' && ONTOLOGY_NAME_RE.test(field))) return null
  return Object.fromEntries(names) as Fields
}

/** One entry in its exact form, or null. The one reader: the declaration's, the stored definition's and the turn's. */
function readOne(v: unknown): StepSiteRead | null {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return null
  const o = v as Record<string, unknown>
  if (Object.keys(o).some(k => !KEYS.includes(k))) return null
  if (typeof o.skill !== 'string' || !isValidSkillName(o.skill) || o.skill.length > 64) return null
  if (typeof o.site !== 'string' || normalizeBrowserHost(o.site) !== o.site) return null
  if (typeof o.record !== 'string' || !ONTOLOGY_NAME_RE.test(o.record)) return null
  const takes = fieldsOf(o.takes)
  const gives = o.gives === undefined ? undefined : fieldsOf(o.gives)
  if (!takes || gives === null) return null
  // One item, one field: a name in both lists, or a field twice, would not say which value is meant.
  const items = [...Object.keys(takes), ...Object.keys(gives ?? {})]
  const fields = [...Object.values(takes), ...Object.values(gives ?? {})]
  if (new Set(items).size !== items.length || new Set(fields).size !== fields.length) return null
  return { skill: o.skill, site: o.site, record: o.record, takes, ...(gives ? { gives } : {}) }
}

/** The list in its exact form; null: not one. One entry per Skill and type of record: the two the AI names say the whole entry. */
export function readStepSiteReads(v: unknown): StepSiteRead[] | null {
  if (!Array.isArray(v) || v.length === 0 || v.length > MAX_STEP_SITE_READS) return null
  const out: StepSiteRead[] = []
  for (const item of v) {
    const one = readOne(item)
    if (!one || out.some(o => o.skill === one.skill && o.record === one.record)) return null
    out.push(one)
  }
  return out
}

const sameFields = (a: Fields = {}, b: Fields = {}): boolean =>
  Object.keys(a).length === Object.keys(b).length && Object.entries(a).every(([k, f]) => b[k] === f)
const same = (a: StepSiteRead, b: StepSiteRead): boolean =>
  a.skill === b.skill && a.site === b.site && a.record === b.record && sameFields(a.takes, b.takes) && sameFields(a.gives, b.gives)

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
  const type = a.record.slice(0, a.record.lastIndexOf('-'))
  const read = reads.find(r => r.skill === a.skill && r.record === type)
  return read ? { read, recordId: a.record } : null
}

/**
 * Whether the Skill as it is now still reads what was accepted. `site`: it opens another one now; `takes`: it wants an item
 * nobody accepted (one the person may leave out included: it would be handed the field of its own name). Else the fields to
 * read by, one name for each item: an item the Skill no longer has is left out.
 */
export function siteReadHolds(read: StepSiteRead, now: { site: string | null; takes: Readonly<Record<string, unknown>>; gives: Readonly<Record<string, unknown>> }):
  { ok: true; fields: Fields } | { ok: false; changed: 'site' | 'takes' } {
  if (now.site !== read.site) return { ok: false, changed: 'site' }
  const has = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k)
  if (Object.keys(now.takes).some(item => !has(read.takes, item))) return { ok: false, changed: 'takes' }
  const kept = [...Object.entries(read.takes).filter(([item]) => has(now.takes, item)), ...Object.entries(read.gives ?? {}).filter(([item]) => has(now.gives, item))]
  return { ok: true, fields: Object.fromEntries(kept) }
}
