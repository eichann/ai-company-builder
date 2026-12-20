/**
 * The areas of server/src/services, and what crosses between them (the structure survey of 12/18 §1,
 * plus 共通の土台 for what every area uses).
 *
 * An area is one owner's part of the services: what is inside it is used only inside it, and the
 * other areas — and routes, composition, cli, lib — use it through a small entry. Grouping the 194
 * files this way is what makes a change to one area provably not reach the others.
 *
 * AREAS below is the one table. A file under services/<area>/ belongs to <area> by its folder; a
 * file still flat in services/ belongs to the area that lists it (a name ending in "/" lists a folder).
 * A service file in no area fails the test (tests/unit/service-areas.test.ts).
 *
 *   pnpm tsx tests/helpers/service-areas.ts            # print the summary
 *   pnpm tsx tests/helpers/service-areas.ts --update   # write the baseline (only lower)
 */
import ts from 'typescript'
import { readdirSync, readFileSync, statSync, existsSync, writeFileSync } from 'fs'
import { dirname, join, relative, resolve } from 'path'
import { fileURLToPath } from 'url'

const HERE = dirname(fileURLToPath(import.meta.url))
export const SRC = resolve(HERE, '../../src')
export const SERVICES = join(SRC, 'services')
export const BASELINE_FILE = resolve(HERE, '../unit/service-areas-baseline.json')

export const AREAS = {
  foundation: {
    label: '共通の土台',
    files: ['access', 'outcome', 'record-access', 'readable-row'],
  },
  company: {
    label: '会社と人',
    files: ['companies', 'departments', 'invitations', 'identities', 'affiliation', 'absences', 'people-names',
      'client-activity', 'features', 'company-creation-policy', 'company-folder', 'admin-home', 'task-settings',
      'task-acceptance', 'work-switches', 'tomari-counts', 'insights', 'server-clock', 'restore-pause'],
  },
  permissions: {
    label: '権限と非公開フォルダ',
    files: ['company-scopes', 'permission-editor', 'permission-views', 'viewers', 'groups', 'private-folders',
      'private-holding', 'holding-review', 'holding-tickets', 'push-channel', 'push-limits', 'push-rejections',
      'security-alerts'],
  },
  records: {
    label: '記録',
    files: ['records', 'record-engine', 'record-engine/', 'record-contents', 'record-find', 'record-index',
      'record-signal', 'record-switch-notices', 'record-switch-work', 'record-switches', 'record-use',
      'record-ai-tokens', 'run-refs', 'run-subjects', 'source-fields', 'source-slot-candidates', 'source-slots',
      'bundle-kinds', 'decide-list', 'decisions', 'own-ai-makes', 'skill-uses', 'closed-type-gate',
      'type-migration', 'type-migration-check', 'type-migration-package', 'type-migration-report',
      'type-retirement'],
  },
  mail: {
    label: 'メール・受信・返事',
    files: ['inbox', 'mail-reading', 'mail-visibility', 'outbound-mail', 'reply-context', 'reply-schedules',
      'threads', 'contact-threads', 'message-work', 'acb-sends', 'writing-samples'],
  },
  approvals: {
    label: '承認',
    files: ['approvals', 'approval-access', 'approved-content', 'fixed-payloads'],
  },
  notices: {
    label: '知らせ',
    files: ['notifications', 'slack-notices'],
  },
  jobs: {
    label: '定期の仕事とAIの実行',
    files: ['jobs', 'job-events', 'job-occurrences', 'job-proposals', 'job-retry', 'job-runs', 'job-set-watch',
      'ai-runs', 'agent-events', 'agent-policy', 'agent-stops', 'agent-sandbox', 'second-opinion-setting'],
  },
  meetings: {
    label: '会議と予定',
    files: ['minutes', 'minutes-review', 'meeting-outputs', 'meeting-people', 'google-meetings', 'calendar',
      'google-calendar'],
  },
  connectors: {
    label: '外のサービスとのつなぎ',
    files: ['google-client', 'google-connector', 'google-docs-text', 'google-drive-view', 'google-drive',
      'google-mail', 'google-relay', 'google-writing', 'slack-chat', 'slack-client', 'slack-connector',
      'slack-events', 'slack-names', 'slack-writing', 'core-connectors', 'connector-role-providers',
      'connector-roles', 'member-oauth', 'outside-polls', 'outside-words', 'outside-works', 'outside-work-counts',
      'webhooks'],
  },
  broker: {
    label: 'APIキーの預かり',
    files: ['key-broker', 'broker-key-check', 'broker-relay', 'broker-tokens', 'broker-vault', 'own-broker-keys'],
  },
  plugins: {
    label: 'プラグイン',
    files: ['plugins', 'plugin-ai-tools', 'plugin-audience', 'plugin-bridge', 'plugin-calls', 'plugin-connector',
      'plugin-distribution', 'plugin-evaluation', 'plugin-import', 'plugin-mapping-check',
      'plugin-operation-approvals', 'plugin-operation-checks', 'plugin-operation-common', 'plugin-operation-inputs',
      'plugin-operation-records', 'plugin-operation-sending', 'plugin-operation-similar', 'plugin-operation-undo',
      'plugin-operations', 'plugin-relay-scope', 'plugin-roles', 'plugin-service-common', 'plugin-shelf',
      'plugin-steps', 'plugin-trust', 'plugin-users', 'plugin-views', 'skill-shelf',
      'not-in-step', 'procedure-refusals'],
  },
  browser: {
    label: 'ブラウザ操作',
    files: ['agent-browser', 'browser-devices', 'browser-frames', 'browser-line-steps', 'browser-lines',
      'browser-plans', 'browser-recordings', 'browser-runs', 'browser-site-grants', 'browser-skill-drafts',
      'browser-skills'],
  },
} as const satisfies Record<string, { label: string; files: readonly string[] }>

export type Area = keyof typeof AREAS
const AREA_NAMES = Object.keys(AREAS) as Area[]

/**
 * Areas moved into services/<area>/ with an entry services/<area>/index.ts. Code outside such an area
 * imports it only through that index (the test fails on a deeper import).
 */
export const FOLDER_AREAS: readonly Area[] = []

/** The area of a service file (path relative to services/, without .ts), or null if no area lists it. */
export function areaOf(servicePath: string): Area | null {
  const top = servicePath.split('/')[0]
  if (servicePath.includes('/') && (AREA_NAMES as string[]).includes(top)) return top as Area
  for (const area of AREA_NAMES) {
    for (const f of AREAS[area].files) {
      if (f.endsWith('/') ? servicePath.startsWith(f) : servicePath === f) return area
    }
  }
  return null
}

function tsFiles(dir: string): string[] {
  return readdirSync(dir).flatMap(name => {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) return tsFiles(p)
    return p.endsWith('.ts') && !p.endsWith('.d.ts') ? [p] : []
  })
}

/** services/x/y.ts → 'x/y'; null outside services/. */
function servicePathOf(file: string): string | null {
  const rel = relative(SERVICES, file)
  if (rel.startsWith('..')) return null
  return rel.replace(/\.ts$/, '')
}

function resolveImport(fromFile: string, spec: string): string | null {
  if (!spec.startsWith('.')) return null
  const base = resolve(dirname(fromFile), spec)
  for (const cand of [base + '.ts', join(base, 'index.ts'), base]) {
    if (cand.endsWith('.ts') && existsSync(cand)) return cand
  }
  return null
}

export interface ImportUse {
  /** The importing file, relative to src/. */
  from: string
  /** The importing file's area, or 'outside' for routes, composition, cli, lib, adapters. */
  fromArea: Area | 'outside'
  /** The imported service file, relative to services/ (no .ts). */
  target: string
  toArea: Area
  /** The names taken ('default', or '*' for a whole module). */
  names: string[]
}

export interface ServiceFile {
  path: string
  area: Area | null
  exported: string[]
}

function hasExport(node: ts.Node): boolean {
  return (ts.canHaveModifiers(node) && ts.getModifiers(node)?.some(m => m.kind === ts.SyntaxKind.ExportKeyword)) ?? false
}

function exportedNames(sf: ts.SourceFile): string[] {
  const names: string[] = []
  for (const st of sf.statements) {
    if (ts.isExportDeclaration(st)) {
      if (st.exportClause && ts.isNamedExports(st.exportClause)) names.push(...st.exportClause.elements.map(e => e.name.text))
      else names.push('*')
    } else if (ts.isExportAssignment(st)) {
      names.push('default')
    } else if (hasExport(st)) {
      const isDefault = ts.getModifiers(st as ts.HasModifiers)?.some(m => m.kind === ts.SyntaxKind.DefaultKeyword)
      if (isDefault) names.push('default')
      else if (ts.isVariableStatement(st)) {
        for (const d of st.declarationList.declarations) if (ts.isIdentifier(d.name)) names.push(d.name.text)
      } else if ('name' in st && st.name && ts.isIdentifier(st.name as ts.Node)) {
        names.push((st.name as ts.Identifier).text)
      }
    }
  }
  return names
}

function importsOf(sf: ts.SourceFile): { spec: string; names: string[] }[] {
  const out: { spec: string; names: string[] }[] = []
  for (const st of sf.statements) {
    if (ts.isImportDeclaration(st) && ts.isStringLiteral(st.moduleSpecifier)) {
      const names: string[] = []
      const c = st.importClause
      if (c?.name) names.push('default')
      if (c?.namedBindings) {
        if (ts.isNamespaceImport(c.namedBindings)) names.push('*')
        else names.push(...c.namedBindings.elements.map(e => (e.propertyName ?? e.name).text))
      }
      out.push({ spec: st.moduleSpecifier.text, names })
    } else if (ts.isExportDeclaration(st) && st.moduleSpecifier && ts.isStringLiteral(st.moduleSpecifier)) {
      const names = st.exportClause && ts.isNamedExports(st.exportClause)
        ? st.exportClause.elements.map(e => (e.propertyName ?? e.name).text)
        : ['*']
      out.push({ spec: st.moduleSpecifier.text, names })
    }
  }
  // await import('…'), with `const { a, b } = await import('…')` read as those names.
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword
      && node.arguments[0] && ts.isStringLiteral(node.arguments[0])) {
      let names = ['*']
      let p: ts.Node = node.parent
      if (ts.isAwaitExpression(p)) p = p.parent
      if (ts.isVariableDeclaration(p) && ts.isObjectBindingPattern(p.name)) {
        names = p.name.elements.map(e => ((e.propertyName ?? e.name) as ts.Identifier).text)
      }
      out.push({ spec: node.arguments[0].text, names })
    }
    ts.forEachChild(node, visit)
  }
  visit(sf)
  return out
}

export interface Survey {
  files: ServiceFile[]
  uses: ImportUse[]
}

export function survey(): Survey {
  const files: ServiceFile[] = []
  const uses: ImportUse[] = []
  for (const file of tsFiles(SRC)) {
    const sf = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true)
    const own = servicePathOf(file)
    const ownArea = own === null ? 'outside' : areaOf(own)
    if (own !== null) files.push({ path: own, area: ownArea as Area | null, exported: exportedNames(sf) })
    for (const { spec, names } of importsOf(sf)) {
      const target = resolveImport(file, spec)
      const targetPath = target && servicePathOf(target)
      if (!targetPath) continue
      const toArea = areaOf(targetPath)
      if (!toArea || ownArea === null) continue
      uses.push({ from: relative(SRC, file), fromArea: ownArea as Area | 'outside', target: targetPath, toArea, names })
    }
  }
  return { files, uses }
}

export interface Summary {
  /** "from→to": import statements from one area's files into another's. */
  edges: Record<string, number>
  /** Per area, the names the other areas take from it (its entry today). */
  usedByAreas: Record<Area, string[]>
  /** Per area, the names routes, composition, cli, lib and adapters take from it. */
  usedByOutside: Record<Area, string[]>
}

/** A name as an entry: 'file#name' while the area is flat, plain 'name' once it has an index. */
function entryName(u: ImportUse, name: string): string {
  if ((FOLDER_AREAS as readonly string[]).includes(u.toArea)) return name
  return `${u.target}#${name}`
}

export function summarize(s: Survey): Summary {
  const edges: Record<string, number> = {}
  const byAreas = Object.fromEntries(AREA_NAMES.map(a => [a, new Set<string>()])) as Record<Area, Set<string>>
  const byOutside = Object.fromEntries(AREA_NAMES.map(a => [a, new Set<string>()])) as Record<Area, Set<string>>
  for (const u of s.uses) {
    if (u.fromArea === u.toArea) continue
    const set = u.fromArea === 'outside' ? byOutside[u.toArea] : byAreas[u.toArea]
    for (const n of u.names) set.add(entryName(u, n))
    if (u.fromArea !== 'outside') {
      const key = `${u.fromArea}→${u.toArea}`
      edges[key] = (edges[key] ?? 0) + 1
    }
  }
  const sorted = (r: Record<Area, Set<string>>) =>
    Object.fromEntries(AREA_NAMES.map(a => [a, [...r[a]].sort()])) as Record<Area, string[]>
  return {
    edges: Object.fromEntries(Object.entries(edges).sort(([a], [b]) => a.localeCompare(b))),
    usedByAreas: sorted(byAreas),
    usedByOutside: sorted(byOutside),
  }
}

export function printSummary(s: Survey, sum: Summary): string {
  const lines: string[] = []
  const serviceUses = s.uses.filter(u => u.fromArea !== 'outside')
  const cross = serviceUses.filter(u => u.fromArea !== u.toArea)
  const exported = s.files.reduce((n, f) => n + f.exported.length, 0)
  lines.push(`service files ${s.files.length}, flat ${s.files.filter(f => !f.path.includes('/')).length}, exported names ${exported}`)
  lines.push(`service→service imports ${serviceUses.length}, across areas ${cross.length} (${Object.keys(sum.edges).length} area pairs)`)
  lines.push('')
  lines.push('area                     files exported  in-area  taken by areas  taken by routes etc.')
  for (const a of AREA_NAMES) {
    const fs = s.files.filter(f => f.area === a)
    const ex = fs.reduce((n, f) => n + f.exported.length, 0)
    const inArea = serviceUses.filter(u => u.fromArea === a && u.toArea === a).length
    lines.push(`${(a + ' ' + AREAS[a].label).padEnd(24)} ${String(fs.length).padStart(5)} ${String(ex).padStart(8)} ${String(inArea).padStart(8)} ${String(sum.usedByAreas[a].length).padStart(15)} ${String(sum.usedByOutside[a].length).padStart(21)}`)
  }
  lines.push('')
  lines.push('area→area import statements (most first):')
  for (const [k, v] of Object.entries(sum.edges).sort((x, y) => y[1] - x[1])) lines.push(`  ${k.padEnd(28)} ${v}`)
  return lines.join('\n')
}

export function readBaseline(): Summary {
  return JSON.parse(readFileSync(BASELINE_FILE, 'utf8')) as Summary
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const s = survey()
  const sum = summarize(s)
  console.log(printSummary(s, sum))
  if (process.argv.includes('--update')) {
    if (existsSync(BASELINE_FILE)) {
      // Only lower: an import pair counted more, or an area's entry taking more names, is not written.
      const base = readBaseline()
      const raised = [
        ...Object.entries(sum.edges).filter(([k, v]) => v > (base.edges[k] ?? 0)).map(([k]) => k),
        ...AREA_NAMES.filter(a => sum.usedByAreas[a].length > (base.usedByAreas[a]?.length ?? 0)
          || sum.usedByOutside[a].length > (base.usedByOutside[a]?.length ?? 0)).map(a => `${a} entry`),
      ]
      if (raised.length > 0) {
        console.error(`\nnot written: the baseline only goes down (${raised.join(', ')})`)
        process.exit(1)
      }
    }
    writeFileSync(BASELINE_FILE, JSON.stringify(sum, null, 2) + '\n')
    console.log(`\nwrote ${relative(process.cwd(), BASELINE_FILE)}`)
  }
}
