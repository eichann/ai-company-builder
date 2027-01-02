// これを外すと起きる事故：区画をまたぐ import の基準値を PR の中で書き上げれば通り、またぐ import が 3 日で 21 増えた（#1337・#1349・#1361）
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
 * The baseline (service-areas-baseline.json) only goes down. Until 12/21 a change could raise it in its own PR
 * (`--table-changed`, or by hand): the test compared the tree with the committed numbers, so a raised number passed.
 * Now a raise against the base branch's baseline needs an allowance line in service-areas-allowances.txt with
 * `理由: … 期限: YYYY-MM-DD 承認: <who>`; CI (`--base`) counts only approved ones (承認: 未 fails) not past their
 * date. What is raised:
 * - `edge <from>→<to> +N`: import statements from one area into another (into 共通の土台 is free: every area uses it);
 * - `entry <area> <name>`: a name another area, or routes / composition / cli / lib, newly takes from an area;
 * - `entrance <area> +N`: how many names an area gives, beyond what its new `entry` names already say (they need no
 *   second line). Only an area with its own index.ts can grow so: an export nobody new takes.
 * A line that could never count (an edge into 共通の土台, the entrance of a flat area) fails (`idleLines`).
 *
 *   pnpm tsx tests/helpers/service-areas.ts                 # print the summary
 *   pnpm tsx tests/helpers/service-areas.ts --update        # write the baseline (lower; a raise only with its allowance line)
 *   pnpm tsx tests/helpers/service-areas.ts --base <ref>    # CI: every raise against <ref>'s baseline has an approved allowance
 */
import ts from 'typescript'
import { execFileSync } from 'child_process'
import { readdirSync, readFileSync, statSync, existsSync, writeFileSync } from 'fs'
import { dirname, join, relative, resolve } from 'path'
import { fileURLToPath } from 'url'

const HERE = dirname(fileURLToPath(import.meta.url))
export const SRC = resolve(HERE, '../../src')
export const SERVICES = join(SRC, 'services')
export const BASELINE_FILE = resolve(HERE, '../unit/service-areas-baseline.json')
export const ALLOWANCES_FILE = resolve(HERE, '../unit/service-areas-allowances.txt')
const ROOT = resolve(HERE, '../../..')
const BASELINE_REL = 'server/tests/unit/service-areas-baseline.json'
const ALLOWANCES_REL = 'server/tests/unit/service-areas-allowances.txt'

export const AREAS = {
  foundation: {
    label: '共通の土台',
    files: ['access', 'outcome', 'record-access', 'readable-row', 'not-in-step'],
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
    files: ['records', 'record-engine', 'record-engine/', 'record-contents', 'ok-waivers', 'record-find', 'record-index',
      'record-signal', 'record-switch-notices', 'record-switch-work', 'record-switches', 'record-use',
      'record-ai-tokens', 'run-refs', 'run-subjects', 'source-fields', 'source-slot-candidates', 'source-slots',
      'bundle-kinds', 'decide-list', 'decisions', 'own-ai-makes', 'skill-uses', 'closed-type-gate',
      'type-migration', 'type-migration-check', 'type-migration-package', 'type-migration-report',
      'type-retirement', 'work-stories'],
  },
  mail: {
    label: 'メール・受信・返事',
    files: [], // its own folder, services/mail/
  },
  approvals: {
    label: '承認',
    files: ['approvals', 'approval-access', 'approval-batches', 'approved-content', 'create-join', 'fixed-payloads', 'prepared-press'],
  },
  notices: {
    label: '知らせ',
    files: ['notifications', 'notice-marks', 'slack-notices', 'stuck-turns', 'type-waits', 'site-watches'],
  },
  jobs: {
    label: '自動の仕事とAIの実行',
    files: ['jobs', 'job-automations', 'job-events', 'job-occurrences', 'job-proposals', 'job-retry', 'job-runs', 'job-set-watch', 'job-step-events',
      'ai-runs', 'run-waits', 'run-questions', 'agent-events', 'agent-policy', 'agent-stops', 'agent-sandbox', 'second-opinion-setting'],
  },
  meetings: {
    label: '会議と予定',
    files: ['minutes', 'minutes-review', 'meeting-outputs', 'meeting-names', 'meeting-people', 'google-meetings', 'calendar',
      'google-calendar'],
  },
  connectors: {
    label: '外のサービスとのつなぎ',
    files: ['google-client', 'google-connector', 'google-docs-text', 'google-drive-view', 'google-drive',
      'google-mail', 'google-relay', 'google-writing', 'slack-chat', 'slack-client', 'slack-connector',
      'slack-events', 'slack-names', 'slack-writing', 'core-connectors', 'connector-role-providers',
      'connector-roles', 'member-oauth', 'outside-polls', 'outside-words', 'outside-works', 'outside-work-counts',
      'webhooks', 'sheet-copies'],
  },
  broker: {
    label: 'APIキーの預かり',
    files: ['key-broker', 'broker-key-check', 'broker-relay', 'broker-tokens', 'broker-vault', 'own-broker-keys'],
  },
  plugins: {
    label: 'プラグイン',
    files: ['plugin-mapping-check', 'plugin-operation-checks'], // the rest in its own folder, services/plugins/
  },
  works: {
    label: '任せた仕事',
    files: [], // its own folder, services/works/
  },
  browser: {
    label: 'ブラウザ操作',
    files: ['agent-browser', 'browser-blocked-hosts', 'browser-read-sends', 'browser-devices', 'browser-frames', 'browser-requests', 'browser-line-steps', 'browser-lines',
      'browser-access-requests', 'browser-plans', 'browser-recordings', 'browser-runs', 'browser-site-grants', 'browser-skill-drafts', 'browser-skill-requests',
      'browser-skills'],
  },
  operations: {
    label: '業務の操作の口',
    files: [], // its own folder, services/operations/
  },
} as const satisfies Record<string, { label: string; files: readonly string[] }>

export type Area = keyof typeof AREAS
const AREA_NAMES = Object.keys(AREAS) as Area[]

/**
 * Areas moved into services/<area>/ with an entry services/<area>/index.ts. Code outside such an area
 * imports it only through that index (the test fails on a deeper import).
 */
export const FOLDER_AREAS: readonly Area[] = ['mail', 'plugins', 'operations', 'works']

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
  /**
   * Per area, how many names it gives: its index.ts's exports once it has its own folder, else the distinct names
   * taken from it (by other areas or from outside). Only goes down.
   */
  entrance: Record<Area, number>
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
  const entrance = Object.fromEntries(AREA_NAMES.map(a => {
    const index = (FOLDER_AREAS as readonly string[]).includes(a) ? s.files.find(f => f.path === `${a}/index`) : undefined
    return [a, index ? index.exported.length : new Set([...byAreas[a], ...byOutside[a]]).size]
  })) as Record<Area, number>
  return {
    edges: Object.fromEntries(Object.entries(edges).sort(([a], [b]) => a.localeCompare(b))),
    usedByAreas: sorted(byAreas),
    usedByOutside: sorted(byOutside),
    entrance,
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

/** One thing a baseline gives more room to than the one before it (see the header). */
export interface Raise {
  /** `edge jobs→records`, `entry jobs <name>` or `entrance jobs`. */
  key: string
  /** How much more (1 for a name). */
  by: number
}

/** What `now` allows that `before` did not. Imports into 共通の土台 are free; its entry and entrance are not. */
export function raisesOver(before: Partial<Summary>, now: Summary): Raise[] {
  const out: Raise[] = []
  for (const [k, v] of Object.entries(now.edges)) {
    const was = before.edges?.[k] ?? 0
    if (v > was && !k.endsWith('→foundation')) out.push({ key: `edge ${k}`, by: v - was })
  }
  for (const a of AREA_NAMES) {
    const was = new Set([...(before.usedByAreas?.[a] ?? []), ...(before.usedByOutside?.[a] ?? [])])
    const added = [...new Set([...now.usedByAreas[a], ...now.usedByOutside[a]])].filter(n => !was.has(n))
    for (const n of added) out.push({ key: `entry ${a} ${n}`, by: 1 })
    // Each new name makes the entrance one larger: its entry line says so. What is left is a growth no name explains.
    // `*` of an area with its own index (`import * as`) takes no new export, so it explains none; a flat area counts it.
    // A baseline from before the entrance was counted has nothing to compare with.
    const unexplained = now.entrance[a] - (before.entrance?.[a] ?? now.entrance[a]) - added.filter(n => n !== '*').length
    if (unexplained > 0) out.push({ key: `entrance ${a}`, by: unexplained })
  }
  return out
}

export interface Allowance {
  key: string
  by: number
  /** 承認 names someone (not 未). */
  approved: boolean
  /** 期限, YYYY-MM-DD. */
  until: string
  line: number
}

// `write <file> <table>` and `op <name>` are the concept registry's (tests/helpers/concepts.ts), in the same file.
const ALLOWANCE_LINE = /^(edge \S+|entry \S+ \S+|entrance \S+|write \S+ \S+|op \S+)(?:\s+\+(\d+))?\s+#\s*理由:\s*\S.*?期限:\s*(\d{4}-\d{2}-\d{2})\s+承認:\s*(\S+)/u

/** The allowance lines (`#` lines and blank lines are notes); a line that does not read is returned in `bad`. */
export function parseAllowances(text: string): { allowances: Allowance[]; bad: number[] } {
  const allowances: Allowance[] = []
  const bad: number[] = []
  text.split('\n').forEach((raw, i) => {
    const l = raw.trim()
    if (!l || l.startsWith('#')) return
    const m = l.match(ALLOWANCE_LINE)
    if (!m) { bad.push(i + 1); return }
    allowances.push({ key: m[1], by: m[2] ? Number(m[2]) : 1, approved: m[4] !== '未', until: m[3], line: i + 1 })
  })
  return { allowances, bad }
}

/** The lines that could never count, whatever the change: nothing of theirs is a raise (`raisesOver`). */
export function idleLines(allowances: Allowance[]): number[] {
  const flat = (area: string) => !(FOLDER_AREAS as readonly string[]).includes(area)
  return allowances.filter(({ key }) => key.startsWith('edge ') && key.endsWith('→foundation')
    || key.startsWith('entrance ') && flat(key.slice('entrance '.length))).map(a => a.line)
}

/**
 * The raises no allowance covers. An allowance counts when it names the raise's key, is not past `today` and — unless
 * `anyApproval` (a local `--update`, so the author can prepare the line) — is approved. Its `+N` covers up to N.
 */
export function uncovered(raises: Raise[], allowances: Allowance[], today: string, anyApproval = false): Raise[] {
  return raises.flatMap(r => {
    const room = allowances.filter(a => a.key === r.key && a.until >= today && (anyApproval || a.approved)).reduce((n, a) => n + a.by, 0)
    return r.by > room ? [{ key: r.key, by: r.by - room }] : []
  })
}

/** The message for raises nobody allowed (Japanese, for whoever opened the PR): exactly the lines to add. */
export function allowanceMessage(missing: Raise[], pending: Allowance[]): string {
  const lines = [
    '区画をまたぐ使い方が、基準より増えています。増やすには、オーナーの承認を書いた行が要ります。',
    'まず、その区画がもう出している名前を使えないか、コードをその区画の中へ移せないかを考えてください。',
    `それでも増やすなら、${ALLOWANCES_REL} に次の行を足し、PR でオーナーに承認をお願いしてください。`,
    '承認されたら「承認: 未」を「承認: オーナー」に書き換えます。「未」のままでは CI は通りません。',
    ...missing.map(r => `  ${r.key}${r.key.startsWith('entry ') ? '' : ` +${r.by}`}  # 理由: <なぜ区画をまたぐ必要があるか> 期限: <YYYY-MM-DD、これを外す日> 承認: 未`),
  ]
  if (pending.length) lines.push(`承認を待っている行: ${pending.map(a => `${ALLOWANCES_REL}:${a.line}`).join(', ')}`)
  return lines.join('\n')
}

const today = () => new Date().toISOString().slice(0, 10)

export function readAllowances(): { allowances: Allowance[]; bad: number[] } {
  return parseAllowances(existsSync(ALLOWANCES_FILE) ? readFileSync(ALLOWANCES_FILE, 'utf8') : '')
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const s = survey()
  const sum = summarize(s)
  console.log(printSummary(s, sum))
  const { allowances, bad } = readAllowances()
  if (bad.length) {
    console.error(`::error file=${ALLOWANCES_REL}::読めない行があります（${bad.join(', ')} 行目）。形: "edge a→b +1  # 理由: … 期限: YYYY-MM-DD 承認: …"`)
    process.exit(1)
  }
  const idle = idleLines(allowances)
  if (idle.length) {
    console.error(`::error file=${ALLOWANCES_REL}::書いても効かない行があります（${idle.join(', ')} 行目）。共通の土台への import に許しは要りません。入口の数は entry の行が兼ねます。行を消してください。`)
    process.exit(1)
  }
  const baseAt = process.argv.indexOf('--base')
  if (baseAt >= 0) {
    // CI: the committed baseline against the base branch's (the test already holds the tree to the committed one).
    let baseText: string | undefined
    try {
      baseText = execFileSync('git', ['show', `${process.argv[baseAt + 1]}:${BASELINE_REL}`], { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
    } catch { /* the base has no baseline yet */ }
    if (baseText !== undefined) {
      const missing = uncovered(raisesOver(JSON.parse(baseText) as Partial<Summary>, readBaseline()), allowances, today())
      if (missing.length) {
        const pending = allowances.filter(a => !a.approved && missing.some(m => m.key === a.key))
        for (const l of allowanceMessage(missing, pending).split('\n')) console.error(`::error file=${BASELINE_REL}::${l.trim()}`)
        process.exit(1)
      }
      console.log('\nservice areas: the baseline grew only where an approved allowance says so')
    }
  }
  if (process.argv.includes('--update')) {
    if (existsSync(BASELINE_FILE)) {
      // Lower freely; a raise only with its allowance line written (approved or not yet: CI waits for the approval).
      const missing = uncovered(raisesOver(readBaseline(), sum), allowances, today(), true)
      if (missing.length > 0) {
        console.error(`\n基準は書きませんでした。\n${allowanceMessage(missing, [])}`)
        process.exit(1)
      }
    }
    writeFileSync(BASELINE_FILE, JSON.stringify(sum, null, 2) + '\n')
    console.log(`\nwrote ${relative(process.cwd(), BASELINE_FILE)}`)
  }
}
