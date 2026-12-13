/**
 * What leans on each interface (型の型) in the real companies, and — given a proposal — what changing them
 * would break (design 「型の型の影響一覧」 2026-12-12 §2-3, records.md "Interface inventory"): a read for the
 * server's operator, run before a PR that changes an interface's promise. **Changes nothing**: the database
 * is opened read-only (no migration runs, nothing is written), the plugin shelf only read.
 *
 *   node --import tsx src/cli/interface-usage.ts [--proposal <file.json>] [<companyId>]
 *
 * `<file.json>`: the interfaces after the change, in `INTERFACES`' shape (`{ <name>: { label, fields: {
 * <field>: <kind> }, options?: { <field>: [..] }, finishes?: true } }`). Uses DATA_DIR and PLUGINS_DIR as
 * the server does. Prints internal names (interfaces, types, links, actions, fields, plugins and versions)
 * and counts only — never a title, a person, a place or a definition's text:
 *
 *   company <companyId>
 *     <interface> claimed-by <type> records <n>
 *     <interface> linked-by <type>.<link>
 *     <interface> who <field> <type>.<action>
 *     <interface> peek <plugin>@<version>
 *     impact broken <interface> <type> records <n>     (with --proposal)
 *     impact link <interface> <type>.<link>
 *     impact who <interface>.<field> <type>.<action>
 *     impact peek <interface> <plugin>@<version>
 *
 * The counts are read through each company's own handle (`typeCounts`), never counted across companies
 * and split afterwards. Not a permission of a company's admin: the operator's tool, like
 * `identity-domain-rejudge.ts`, whose guards it copies.
 */
import Database from 'better-sqlite3'
import { readFileSync } from 'fs'
import { interfaceImpact, interfaceUsage, type InterfacePeekUse } from '../../shared/core/interface-usage'
import { parsePluginManifest } from '../../shared/core/plugins'
import { canonicalInterface, FIELD_KINDS, type FieldKind, type InterfaceDef } from '../../shared/core/record-types'
import { diskPluginShelf } from '../adapters/plugin-shelf'
import { sqliteCompanyData } from '../adapters/sqlite/company-data'
import type { PluginShelfScan } from '../ports/plugins'
import { currentTypes } from '../services/record-index'

const NAME_RE = /^[a-z][a-z0-9_]{0,39}$/

/**
 * A proposal's JSON read strictly into interfaces, keyed by their current names (`request` read as `work`…), or null
 * (the reason is never echoed: it may hold anything).
 */
export function readProposal(text: string): Record<string, InterfaceDef> | null {
  let raw: unknown
  try { raw = JSON.parse(text) } catch { return null }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const out: Record<string, InterfaceDef> = {}
  for (const [name, v] of Object.entries(raw as Record<string, unknown>)) {
    if (!NAME_RE.test(name) || !v || typeof v !== 'object' || Array.isArray(v)) return null
    const d = v as Record<string, unknown>
    if (Object.keys(d).some(k => !['label', 'fields', 'options', 'finishes'].includes(k))) return null
    if (typeof d.label !== 'string' || !d.fields || typeof d.fields !== 'object' || Array.isArray(d.fields)) return null
    const fields: Record<string, FieldKind> = {}
    for (const [f, kind] of Object.entries(d.fields as Record<string, unknown>)) {
      if (!NAME_RE.test(f) || typeof kind !== 'string' || !(FIELD_KINDS as readonly string[]).includes(kind)) return null
      fields[f] = kind as FieldKind
    }
    let options: Record<string, string[]> | undefined
    if (d.options !== undefined) {
      if (!d.options || typeof d.options !== 'object' || Array.isArray(d.options)) return null
      options = {}
      for (const [f, list] of Object.entries(d.options as Record<string, unknown>)) {
        if (fields[f] !== 'choice' || !Array.isArray(list) || !list.every(o => typeof o === 'string' && NAME_RE.test(o))) return null
        options[f] = list as string[]
      }
    }
    if (d.finishes !== undefined && d.finishes !== true) return null
    // Keyed by the name every check asks (an old name read as its new one); one interface written twice is refused.
    const key = canonicalInterface(name)
    if (Object.prototype.hasOwnProperty.call(out, key)) return null
    out[key] = { label: d.label, fields, ...(options ? { options } : {}), ...(d.finishes ? { finishes: true as const } : {}) }
  }
  return out
}

/** Each installed plugin's peek (`ui.peek`), read from its package on the shelf; null when its package is not there. */
function installedPeeks(installs: ReadonlyArray<{ pluginId: string; version: string }>, shelf: PluginShelfScan): { peeks: InterfacePeekUse[]; unread: string[] } {
  const peeks: InterfacePeekUse[] = []
  const unread: string[] = []
  for (const i of installs) {
    const pkg = shelf.packages.find(p => p.dir === `${i.pluginId}@${i.version}`)
    const m = pkg ? parsePluginManifest(pkg.manifest) : null
    if (!m || !m.ok) { unread.push(`${i.pluginId}@${i.version}`); continue }
    const peek = m.value.ui?.peek
    if (peek) peeks.push({ plugin: i.pluginId, version: i.version, interface: peek.implements })
  }
  return { peeks, unread }
}

/**
 * The report for every company (or the one named) of the database at `dbPath`. Only this read-only
 * connection is opened, read through each company's handle; `db/index.ts` is never imported (it would open
 * the server's database for writing and run migrations). Null when the company named is not there.
 */
export function interfaceUsageReport(dbPath: string, shelf: PluginShelfScan, options: { company?: string; proposal?: Record<string, InterfaceDef> } = {}): string[] | null {
  const conn = new Database(dbPath, { readonly: true, fileMustExist: true })
  try {
    const companies = (conn.prepare('SELECT id FROM companies ORDER BY id').all() as Array<{ id: string }>).map(r => r.id)
    if (options.company !== undefined && !companies.includes(options.company)) return null
    const source = sqliteCompanyData(conn)
    return (options.company !== undefined ? [options.company] : companies).flatMap(id => {
      const handle = source.forCompany(id)
      const types = [...currentTypes(handle.records).values()].map(t => t.definition)
      const counts = new Map(handle.records.typeCounts().map(r => [r.type, r.count]))
      const n = (type: string) => counts.get(type) ?? 0
      const { peeks, unread } = installedPeeks(handle.plugins.installs(), shelf)
      const lines = [`company ${id}`]
      for (const [name, u] of Object.entries(interfaceUsage(types)).sort(([a], [b]) => (a < b ? -1 : 1))) {
        for (const t of u.claimedBy) lines.push(`  ${name} claimed-by ${t} records ${n(t)}`)
        for (const l of u.links) lines.push(`  ${name} linked-by ${l.type}.${l.link}`)
        for (const w of u.who) lines.push(`  ${name} who ${w.field} ${w.type}.${w.action}`)
        for (const p of peeks.filter(x => canonicalInterface(x.interface) === name)) lines.push(`  ${name} peek ${p.plugin}@${p.version}`)
      }
      for (const p of unread) lines.push(`  plugin ${p} not on the shelf: its peek is unknown`)
      if (options.proposal) {
        const impact = interfaceImpact(types, options.proposal, peeks)
        for (const b of impact.broken) lines.push(`  impact broken ${b.interface} ${b.type} records ${n(b.type)}`)
        for (const l of impact.links) lines.push(`  impact link ${l.interface} ${l.type}.${l.link}`)
        for (const w of impact.who) lines.push(`  impact who ${w.interface}.${w.field} ${w.type}.${w.action}`)
        for (const p of impact.peeks) lines.push(`  impact peek ${p.interface} ${p.plugin}@${p.version}`)
      }
      return lines
    })
  } finally {
    conn.close()
  }
}

async function main(argv: string[]): Promise<number> {
  const usage = 'Usage: interface-usage.ts [--proposal <file.json>] [<companyId>]'
  const args = [...argv]
  let proposal: Record<string, InterfaceDef> | undefined
  const at = args.indexOf('--proposal')
  if (at >= 0) {
    const file = args[at + 1]
    if (!file) { console.error(usage); return 2 }
    args.splice(at, 2)
    let text: string
    try { text = readFileSync(file, 'utf-8') } catch { console.error('Could not read the proposal file.'); return 1 }
    const read = readProposal(text)
    if (!read) { console.error('The proposal is not in the shape of INTERFACES.'); return 1 }
    proposal = read
  }
  if (args.length > 1) { console.error(usage); return 2 }
  const { APP_DB_PATH, PLUGINS_DIR } = await import('../lib/config')
  const shelf = await diskPluginShelf(PLUGINS_DIR).scan()
  const lines = interfaceUsageReport(APP_DB_PATH, shelf, { ...(args[0] !== undefined ? { company: args[0] } : {}), ...(proposal ? { proposal } : {}) })
  if (lines === null) { console.error('No such company.'); return 1 }
  for (const line of lines) console.log(line)
  return 0
}

if (process.argv[1]?.endsWith('interface-usage.ts')) {
  main(process.argv.slice(2)).then(code => process.exit(code), () => { console.error('Could not read the database.'); process.exit(1) })
}
