/**
 * Which records of the companies would not meet the rules (`rules`, shared/core/type-rules.ts) of a business plugin's
 * version, and which share the values of one of its `unique` keys (shared/core/type-create.ts: such a version is not
 * taken while they do; records that came to share one while an older server ran are listed the same way) — for the server's operator, run **before** that version is chosen for a company: the rules then hold every
 * write, and a record that does not meet them can still be changed elsewhere but not into another breaking value.
 *
 *   node --import tsx src/cli/rule-check.ts <folder of the package: …/<id>@<version>> [<companyId>]
 *
 * Run it inside the server's container: never open the running database from the host.
 *
 * **Changes nothing** (the database is opened read-only). Prints internal names, counts and record ids only — never a
 * value, a title, a person, a label or a rule's words:
 *   company <companyId>
 *     <type> rule <name> records <n>
 *       <record id>                       (each, up to ID_LINES; then "… <n> more")
 *     <type> unique <key> records <n>     (the records sharing values with another)
 * A company without records of the plugin's types prints its line alone; one without the plugin says so (a type of the
 * same name there is not the plugin's). Uses DATA_DIR as the server does.
 */
import Database from 'better-sqlite3'
import { basename, dirname } from 'path'
import { validatePluginPackage } from '../../shared/core/plugin-package'
import type { TypeDefinition } from '../../shared/core/record-types'
import { unmetRules } from '../../shared/core/type-rules'
import { uniqueKeysOf } from '../../shared/core/type-create'
import { sqliteCompanyData } from '../adapters/sqlite/company-data'
import { diskPluginShelf } from '../adapters/plugin-shelf'
import type { RecordRepository } from '../ports/records'

/** Ids printed per rule: the count says the rest. */
export const ID_LINES = 200

/** The types with rules in the package folder, or why it cannot be read. */
async function ruledTypes(folder: string): Promise<{ pluginId: string; types: TypeDefinition[] } | string> {
  const scan = await diskPluginShelf(dirname(folder)).scan()
  const files = scan.packages.find(p => p.dir === basename(folder))
  if (!files) return scan.problems.some(p => p.dir === basename(folder)) ? 'the folder is not a readable package' : 'no package in that folder'
  const checked = validatePluginPackage({ manifest: files.manifest, types: files.types, mapping: files.mapping, steps: files.steps, ui: files.ui, functions: files.functions, pages: files.pages, typeRules: true })
  // Counted, not quoted: a problem may quote the package's own words.
  if (!checked.ok) return `${checked.errors.length} problem(s) in the package (check it with the plugin kit)`
  return { pluginId: checked.value.manifest.id, types: Object.values(checked.value.types).filter(t => t.rules || t.unique).sort((a, b) => (a.name < b.name ? -1 : 1)) }
}

function companyLines(companyId: string, records: RecordRepository, types: TypeDefinition[]): string[] {
  const lines = [`company ${companyId}`]
  for (const def of types) {
    const unmet = new Map(Object.keys(def.rules ?? {}).sort().map(r => [r, [] as string[]]))
    const shared = new Map<string, Map<string, string[]>>(Object.keys(def.unique ?? {}).sort().map(k => [k, new Map()]))
    for (let after: string | null = null; ;) {
      const page = records.candidatePage({ types: [def.name] }, after, 500)
      if (page.length === 0) break
      for (const s of records.states(page.map(r => r.id))) {
        let values: Record<string, unknown> = {}
        try { values = JSON.parse(s.fields) as Record<string, unknown> } catch { values = {} }
        for (const b of unmetRules(def, values)) unmet.get(b.rule)?.push(s.recordId)
        for (const k of uniqueKeysOf(def.unique, values)) {
          const byValue = shared.get(k.name) as Map<string, string[]>
          byValue.set(k.value, [...(byValue.get(k.value) ?? []), s.recordId])
        }
      }
      after = page[page.length - 1].id
    }
    for (const [rule, ids] of unmet) {
      if (ids.length === 0) continue
      lines.push(`  ${def.name} rule ${rule} records ${ids.length}`)
      for (const id of ids.slice(0, ID_LINES)) lines.push(`    ${id}`)
      if (ids.length > ID_LINES) lines.push(`    … ${ids.length - ID_LINES} more`)
    }
    for (const [key, byValue] of shared) {
      const ids = [...byValue.values()].filter(g => g.length > 1).flat()
      if (ids.length === 0) continue
      lines.push(`  ${def.name} unique ${key} records ${ids.length}`)
      for (const id of ids.slice(0, ID_LINES)) lines.push(`    ${id}`)
      if (ids.length > ID_LINES) lines.push(`    … ${ids.length - ID_LINES} more`)
    }
  }
  return lines
}

/** Exit code: 0 done, 1 refused, 2 usage. */
export async function runRuleCheckCommand(argv: string[], deps: { dbPath: string; out: (line: string) => void }): Promise<number> {
  if (argv.length < 1 || argv.length > 2 || argv.some(a => a.startsWith('--'))) {
    deps.out('Usage: rule-check.ts <folder of the package: <id>@<version>> [<companyId>]')
    return 2
  }
  const pkg = await ruledTypes(argv[0])
  if (typeof pkg === 'string') { deps.out(`The package cannot be read: ${pkg}.`); return 1 }
  const { pluginId, types } = pkg
  if (types.length === 0) { deps.out('No type of this package has rules or unique keys.'); return 0 }
  const conn = new Database(deps.dbPath, { readonly: true, fileMustExist: true })
  try {
    const companies = (conn.prepare('SELECT id FROM companies ORDER BY id').all() as Array<{ id: string }>).map(r => r.id)
    const only = argv[1]
    if (only !== undefined && !companies.includes(only)) { deps.out('No such company.'); return 1 }
    const source = sqliteCompanyData(conn)
    // One snapshot: a record changed while the pages are read is counted as it was.
    conn.exec('BEGIN')
    try {
      for (const id of only !== undefined ? [only] : companies) {
        const company = source.forCompany(id)
        // Only where the plugin is installed: elsewhere a type of the same name is another's.
        if (!company.plugins.install(pluginId)) { deps.out(`company ${id} (the plugin is not installed)`); continue }
        for (const l of companyLines(id, company.records, types)) deps.out(l)
      }
    } finally { conn.exec('COMMIT') }
    return 0
  } finally {
    conn.close()
  }
}

if (process.argv[1]?.endsWith('rule-check.ts')) {
  import('../lib/config')
    .then(({ APP_DB_PATH }) => runRuleCheckCommand(process.argv.slice(2), { dbPath: APP_DB_PATH, out: line => console.log(line) }))
    .then(code => process.exit(code))
    .catch(() => { console.error('Could not read the database or the package.'); process.exit(1) })
}
