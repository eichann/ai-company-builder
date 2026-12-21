/**
 * The sample company a plugin is checked, previewed and tested against (`<id>.sample.json` beside the
 * version folder): its people, who holds the plugin's roles, the company's setting values, whose eyes the
 * screens are seen through, and a few records. Fictional data only: a plugin repository is shared with the
 * FDE's reviewers and CI logs (never a real customer's name).
 */
import { readFileSync } from 'node:fs'
import { todayProblem } from './sample-clock'
import { RECORD_ID_RE, coreTypeDefinitions, settingValueProblem, type PluginManifest, type TypeDefinition } from './contract'

export interface SamplePerson {
  id: string
  name: string
  /** The company role: owner and admin may do what `admin` allows. */
  role: 'owner' | 'admin' | 'member'
  /** A 部署の管理役 (`dept_manager` in `who`). */
  deptManager?: boolean
}

export interface SampleRecord {
  id: string
  type: string
  title: string
  state: string
  fields?: Record<string, string | number | boolean | null>
  /** Record links: link name → record id (or ids). */
  links?: Record<string, string | string[]>
  /**
   * How many days before the sample company opens it last moved (absent: just now). Counted from the time the screens
   * are opened, so a demo shows the same 「N日動いていない」 on any day. The preview, the screen tests and the demo only:
   * a test company's server stamps its own clock.
   */
  movedDaysAgo?: number
}

export interface SampleData {
  /** Whose eyes the screens and the preview use (a person's id). */
  viewer: string
  /** The company's 「きょう」 (`YYYY-MM-DD`), for its screens too (sample-clock.ts). Absent: the real day. */
  today?: string
  people: SamplePerson[]
  /** Role name (without `role:`) → the people holding it. */
  roles?: Record<string, string[]>
  /** Setting name → the company's value (absent = the declared default). */
  settings?: Record<string, unknown>
  records: SampleRecord[]
}

const PERSON_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$/

export function loadSampleData(path: string): SampleData {
  return JSON.parse(readFileSync(path, 'utf8')) as SampleData
}

/** The plugin's types and the core's, by name (a record of a core type may appear in the sample). */
export function typesWithCore(own: Record<string, TypeDefinition>): Map<string, TypeDefinition> {
  const all = new Map<string, TypeDefinition>(coreTypeDefinitions().map(t => [t.name, t]))
  for (const [n, t] of Object.entries(own)) all.set(n, t)
  return all
}

/** What is wrong with the sample data itself (sentences for the FDE). */
export function sampleDataProblems(data: SampleData, manifest: PluginManifest, types: Map<string, TypeDefinition>): string[] {
  const out: string[] = []
  if (!data || typeof data !== 'object' || !Array.isArray(data.people) || !Array.isArray(data.records)) return ['見本データは { viewer, people, roles, settings, records } の形で書いてください']
  const badDay = todayProblem(data.today)
  if (badDay) out.push(badDay)
  const people = new Set<string>()
  for (const p of data.people) {
    if (typeof p?.id !== 'string' || !PERSON_ID_RE.test(p.id)) { out.push(`人の id「${String(p?.id)}」は英数字で書いてください`); continue }
    if (people.has(p.id)) out.push(`人の id「${p.id}」が二度あります`)
    people.add(p.id)
    if (!['owner', 'admin', 'member'].includes(p.role)) out.push(`${p.id}: role は owner / admin / member のどれかです`)
  }
  if (!people.has(data.viewer)) out.push(`viewer「${data.viewer}」は people にいません`)
  if (data.roles !== undefined && (typeof data.roles !== 'object' || data.roles === null || Array.isArray(data.roles))) out.push('roles は { 役割: [人の id, …] } の形で書いてください')
  else for (const [role, holders] of Object.entries(data.roles ?? {})) {
    if (!Object.prototype.hasOwnProperty.call(manifest.roles, role)) out.push(`roles の「${role}」は plugin.yaml の roles にありません`)
    if (!Array.isArray(holders)) { out.push(`役割「${role}」は人の id の並び（[...]）で書いてください`); continue }
    for (const h of holders) if (!people.has(h)) out.push(`役割「${role}」の「${h}」は people にいません`)
  }
  // Every record section is shown on the sample's records: one without a record of its type is never tested.
  for (const s of manifest.ui?.recordSections ?? []) {
    if (!data.records.some(r => r?.type === s.type)) out.push(`画面「${s.label}」（${s.entry}）は型「${s.type}」の記録に出ますが、見本データにその記録がありません。見本に1件足してください（画面のテストが走りません）`)
  }
  for (const [name, value] of Object.entries(data.settings ?? {})) {
    const s = Object.prototype.hasOwnProperty.call(manifest.settings, name) ? manifest.settings[name] : undefined
    if (!s) { out.push(`settings の「${name}」は plugin.yaml の settings にありません`); continue }
    const p = settingValueProblem(s, value, manifest.roles)
    if (p) out.push(`設定「${name}」: ${p}`)
  }
  const ids = new Set<string>()
  for (const r of data.records) {
    if (typeof r?.id !== 'string' || !RECORD_ID_RE.test(r.id)) { out.push(`記録の id「${String(r?.id)}」は <型>-<英小文字・数字6文字以上>（例: deal-000001）にしてください`); continue }
    if (ids.has(r.id)) out.push(`記録の id「${r.id}」が二度あります`)
    ids.add(r.id)
    const t = types.get(r.type)
    if (!t) { out.push(`${r.id}: 型「${r.type}」はこのプラグインにも本体にもありません`); continue }
    if (r.movedDaysAgo !== undefined && !(Number.isInteger(r.movedDaysAgo) && r.movedDaysAgo >= 0 && r.movedDaysAgo <= 3650)) out.push(`${r.id}: movedDaysAgo は 0〜3650 の整数（日）です`)
    if (!t.states.includes(r.state)) out.push(`${r.id}: 状態「${r.state}」は型「${r.type}」にありません`)
    for (const [f, v] of Object.entries(r.fields ?? {})) {
      const def = Object.prototype.hasOwnProperty.call(t.fields, f) ? t.fields[f] : undefined
      if (!def) { out.push(`${r.id}: 欄「${f}」は型「${r.type}」にありません`); continue }
      if (def.kind === 'person' && v !== null && !people.has(String(v))) out.push(`${r.id}: 欄「${f}」の「${String(v)}」は people にいません`)
    }
  }
  for (const r of data.records) {
    for (const [l, target] of Object.entries(r.links ?? {})) {
      for (const id of Array.isArray(target) ? target : [target]) if (!ids.has(id)) out.push(`${r.id}: つながり「${l}」の「${id}」は records にありません`)
    }
  }
  return out
}

/** A setting's value in the sample company (its own, else the declared default). */
export function settingValue(data: SampleData | null, manifest: PluginManifest, name: string): unknown {
  const own = data?.settings && Object.prototype.hasOwnProperty.call(data.settings, name) ? data.settings[name] : undefined
  return own !== undefined ? own : manifest.settings[name]?.default ?? null
}
