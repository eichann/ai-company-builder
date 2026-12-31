/**
 * No new way in outside the one door (design 「共通の口」 12/22, PR ①; owner decision 2026-12-22).
 *
 * The goal: every caller — a plugin's screen, its AI steps, a scheduled job, the consultation AI, a program outside —
 * reaches the company's business through the one door (services/operations/door.ts), its guards in one place, and new
 * contents (mail, a chat thread, a Drive file…) are added behind the door, never as a door of their own.
 *
 * 1. Every endpoint of the server is listed (entrances.known.ts) by who reaches it: the door's entrances, ACB's own
 *    screens with a person's session, the member's AI with a record token, a machine with its own credential, the
 *    public ones with a proof of their own (an outside service's signed events among them). An endpoint not listed
 *    fails: a new business call goes into the door's registry (one operation file), not a new route; a new core screen
 *    is listed on purpose. An endpoint listed but gone, or reached by another guard than its kind, fails too: the list
 *    only shrinks, like KNOWN_FOLDER_CYCLES.
 * 2. The ports that read, write or send outside (mail, chat, calendar, meetings, Drive, the outside systems' wire) are
 *    used only by the services listed here today and by the door's tools (services/operations/): a new user elsewhere
 *    fails, so a new content is reached through an operation; a listed user that stops using one fails until removed.
 *
 * Endpoints are found at run time, as tests/security/auth-guards.test.ts finds them (the guard each names first).
 */
import { describe, it, expect, vi, beforeAll } from 'vitest'
import { readdirSync, readFileSync, statSync } from 'fs'
import { dirname, join, relative, resolve } from 'path'

vi.mock('../../src/lib/auth', () => ({
  getUserFromRequest: vi.fn().mockResolvedValue(null),
  getUsersByIds: vi.fn().mockReturnValue(new Map()),
  auth: {
    handler: vi.fn().mockResolvedValue(new Response('', { status: 200 })),
    api: { getSession: vi.fn().mockResolvedValue(null) },
  },
}))

import { Hono } from 'hono'
import ts from 'typescript'
import { importsIn } from '../../../shared/testing/module-imports'
import { guardKind, type GuardKind } from '../../src/routes/guard-tags'
import { KNOWN_ENTRANCES, type EntranceKind } from './entrances.known'

const SRC = join(__dirname, '../../src')
const ROUTES_DIR = join(SRC, 'routes')

/** Why each kind of way in may stand apart from the door (the entries of `door`, `doorAi`, `ai`, `machine`, `public` give their own too). */
const KIND_WHY: Record<EntranceKind, string> = {
  door: 'the door itself: each entrance only says who came (door-paths.test.ts)',
  doorAi: 'the door itself, for the member\'s AI: by its record token only, never a person\'s session',
  session: 'ACB\'s own screens (the app, the admin console), with the person\'s own session: a plugin\'s screen has no network and reaches the server only through the bridge',
  ai: 'an older door of the member\'s AI (a record token), with its own checks: to be moved onto the door, one group at a time',
  machine: 'a machine with its own credential (git, the key relay, a runner, a one-time report secret)',
  public: 'reached without a session, with a proof of its own (tests/security/auth-guards.test.ts PUBLIC_ENDPOINTS)',
}
/** The guards each kind is reached by. */
const GUARDS_OF: Record<EntranceKind, readonly GuardKind[]> = {
  door: ['company'],
  doorAi: ['record-token'],
  session: ['company', 'signed-in', 'full-access-somewhere'],
  ai: ['record-token'],
  machine: ['own-credential'],
  public: ['public'],
}

/**
 * The ports that reach outside contents, and who uses them today besides the adapters behind them and the door's
 * tools (services/operations/). The list only shrinks; a new user outside services/operations/ fails.
 */
const CONTENT_PORTS: Record<string, readonly string[]> = {
  mail: ['services/connector-role-providers.ts', 'services/google-mail.ts', 'services/google-writing.ts', 'services/mail/inbox-polling.ts', 'services/mail/outbound-mail.ts', 'services/mail/threads.ts'],
  chat: ['services/approved-content.ts', 'services/connector-role-providers.ts', 'services/mail/outbound-mail.ts', 'services/mail/threads.ts', 'services/slack-chat.ts'],
  calendar: ['composition/inbox.ts', 'services/calendar.ts', 'services/connector-role-providers.ts', 'services/google-calendar.ts', 'services/mail/reply-schedules.ts'],
  'meeting-records': ['services/connector-role-providers.ts', 'services/google-meetings.ts', 'services/minutes.ts'],
  'google-drive': ['services/google-drive.ts'],
  'sent-samples': ['services/google-writing.ts', 'services/mail/acb-sends.ts', 'services/mail/threads.ts', 'services/mail/writing-samples.ts', 'services/slack-writing.ts'],
  'connector-wire': ['services/plugin-mapping-check.ts', 'services/plugins/plugin-import.ts', 'services/plugins/plugin-operation-common.ts', 'services/plugins/plugin-operation-similar.ts'],
  upstream: ['composition.ts', 'composition/connectors.ts', 'composition/google.ts', 'services/broker-key-check.ts', 'services/broker-relay.ts', 'services/google-client.ts', 'services/plugins/plugin-connector.ts', 'services/slack-client.ts'],
}

/**
 * Everything app.ts registers itself, in order (what `app.route` mounts is listed by the first test). A new line
 * here answers requests without a route file, so without a sign-in guard the list above would see.
 */
const APP_DIRECT_ALLOWED = [
  "use '*' requestLog()",
  "use '*' cors()",
  "use '/api/*' (inline)",
  "use '/api/*' clientActivityMiddleware",
  "use '/api/*' appVersionGate",
  'onError',
  'notFound',
  "get '/'",
  "get '/api/config'",
  "on ['GET','POST'] '/api/auth/**'",
  "use '/api/slack/events/*' addressLimit()",
  "use '/api/webhooks/*' addressLimit()",
]

/** app.ts read as code: what it registers itself, what it mounts, and every use of `app` that is neither. */
function appCalls(source: string): { direct: string[]; mounted: string[]; other: string[] } {
  const file = ts.createSourceFile('app.ts', source, ts.ScriptTarget.Latest, true)
  const out = { direct: [] as string[], mounted: [] as string[], other: [] as string[] }
  const written = (node: ts.Node | undefined): string | undefined => {
    if (node && ts.isStringLiteral(node)) return `'${node.text}'`
    if (node && ts.isArrayLiteralExpression(node) && node.elements.every(ts.isStringLiteral)) return `[${node.elements.map(written).join(',')}]`
    return undefined
  }
  const handler = (node: ts.Expression | undefined) => !node ? '' : ts.isIdentifier(node) ? node.text
    : ts.isCallExpression(node) && ts.isIdentifier(node.expression) ? `${node.expression.text}()` : '(inline)'
  const read = (name: string, args: ts.NodeArray<ts.Expression>): boolean => {
    if (name === 'onError' || name === 'notFound') return out.direct.push(name) > 0
    if (name === 'on') {
      const [method, path] = [written(args[0]), written(args[1])]
      return !!method && !!path && out.direct.push(`on ${method} ${path}`) > 0
    }
    const path = written(args[0])
    if (!path) return false
    if (name === 'route') return args.length === 2 && ts.isIdentifier(args[1]) && out.mounted.push(args[1].text) > 0
    if (name === 'use') return args.length === 2 && out.direct.push(`use ${path} ${handler(args[1])}`) > 0
    return /^(get|post|put|patch|delete)$/.test(name) && out.direct.push(`${name} ${path}`) > 0
  }
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node) && node.text === 'app' && !(ts.isPropertyAccessExpression(node.parent) && node.parent.name === node)) {
      const access = node.parent
      const call = access.parent
      const declared = ts.isVariableDeclaration(access) && access.name === node
      const registered = ts.isPropertyAccessExpression(access) && ts.isCallExpression(call) && call.expression === access
        && ts.isExpressionStatement(call.parent) && ts.isSourceFile(call.parent.parent) && read(access.name.text, call.arguments)
      if (!declared && !registered) out.other.push(access.getText().slice(0, 80))
    }
    ts.forEachChild(node, visit)
  }
  visit(file)
  return out
}

const found: Array<{ entry: string; endpoint: string; guard: GuardKind | null }> = []
/** Registrations of a router in routes/ that answer every method (`.use`, `.mount`, `.all`): the list cannot name them. */
const wildcards: string[] = []

beforeAll(async () => {
  (await import('../../src/db')).initDatabase()
  for (const file of readdirSync(ROUTES_DIR).filter(f => f.endsWith('.ts')).sort()) {
    const mod = await import(join(ROUTES_DIR, file)) as Record<string, unknown>
    for (const [exported, value] of Object.entries(mod)) {
      if (!(value instanceof Hono)) continue
      // Per export: a session route and an AI route of one file may share a path.
      const seen = new Set<string>()
      for (const r of value.routes) {
        // `.all` / `.use` / `.mount`: a handler for every method would slip past, so none may be: below.
        if (r.method === 'ALL') {
          wildcards.push(`${file} ${exported} ${r.path}`)
          continue
        }
        // `get(path, guard, …, handler)` lists one entry per handler: the first is the guard.
        const endpoint = `${r.method} ${r.path}`
        if (seen.has(endpoint)) continue
        seen.add(endpoint)
        found.push({ entry: `${file} ${exported}`, endpoint, guard: guardKind(r.handler) })
      }
    }
  }
}, 60_000)

function filesUnder(dir: string): string[] {
  return readdirSync(dir).flatMap(name => {
    const p = join(dir, name)
    return statSync(p).isDirectory() ? filesUnder(p) : p.endsWith('.ts') ? [p] : []
  })
}
const strip = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1')

describe('共通の口の外に、新しい入口は作れない（一覧は減るだけ）', () => {
  it('サーバーの入口はどれも一覧に載っている：一覧に無い入口を足すと落ちる、消えた入口が一覧に残っていても落ちる', () => {
    expect(found.length).toBeGreaterThan(400)
    const listed = Object.values(KNOWN_ENTRANCES).flatMap(entries => Object.entries(entries).flatMap(([entry, e]) => e.endpoints.map(ep => `${entry} ${ep}`)))
    expect(new Set(listed).size, 'an endpoint is listed once').toBe(listed.length)
    const now = found.map(f => `${f.entry} ${f.endpoint}`)
    expect(now.filter(k => !listed.includes(k)), 'a new endpoint: put the business call into the door (an operation), or list it here with why').toEqual([])
    expect(listed.filter(k => !now.includes(k)), 'gone or moved onto the door: take it off the list').toEqual([])
  })

  it('入口は一覧の種類の守り（セッション・AI の鍵・自前の証明・公開）で守られ、種類を黙って変えられない', () => {
    const wrong: string[] = []
    for (const [kind, entries] of Object.entries(KNOWN_ENTRANCES) as Array<[EntranceKind, Record<string, { endpoints: readonly string[] }>]>) {
      for (const [entry, e] of Object.entries(entries)) {
        for (const ep of e.endpoints) {
          const f = found.find(x => x.entry === entry && x.endpoint === ep)
          if (f && !(f.guard && GUARDS_OF[kind].includes(f.guard))) wrong.push(`${entry} ${ep}: ${f.guard} is not a ${kind} guard`)
        }
      }
    }
    expect(wrong).toEqual([])
  })

  it('口の外に立つ入口には理由が書いてある（本体の画面は種類の理由、口・AI・機械・公開は1つずつ）', () => {
    expect(Object.values(KIND_WHY).every(w => w.length > 0)).toBe(true)
    const missing = (['door', 'doorAi', 'ai', 'machine', 'public'] as const).flatMap(kind =>
      Object.entries(KNOWN_ENTRANCES[kind]).filter(([, e]) => !e.why).map(([entry]) => `${kind}: ${entry}`))
    expect(missing).toEqual([])
  })

  it('どのメソッドでも受ける入口（.all）は無い：一覧が数えられない入口は作れない', () => {
    const offenders = filesUnder(ROUTES_DIR).map(f => ({ file: relative(SRC, f), text: strip(readFileSync(f, 'utf8')) }))
      .filter(s => /\.all\(/.test(s.text)).map(s => s.file)
    expect(offenders).toEqual([])
  })

  it('routes/ の外の入口も数える：app.ts に書けるのは文字で書いた住所の呼び出しだけで、直の物は一覧どおり、つなぐ部品は routes/ の物だけ、routes/ に下のフォルダは無い', () => {
    const app = readFileSync(join(SRC, 'app.ts'), 'utf8')
    const { direct, mounted, other } = appCalls(app)
    expect(other, 'app.ts uses `app` only as `app.<route|use|get|on|onError|notFound>(…)` statements of the file itself, with written paths').toEqual([])
    expect(direct).toEqual(APP_DIRECT_ALLOWED)
    // Every app.route mounts a route imported from routes/ (the ones the first test reads), never one made elsewhere.
    const fromRoutes = new Set([...app.matchAll(/import\s*\{([^}]*)\}\s*from\s*'\.\/routes\/[^']+'/g)].flatMap(m => m[1].split(',').map(x => x.trim().split(/\s+as\s+/).pop()!)))
    expect(mounted.length).toBeGreaterThan(10)
    expect(mounted.filter(n => !fromRoutes.has(n))).toEqual([])
    // The first test reads routes/*.ts only: a file in a folder below would not be read.
    expect(readdirSync(ROUTES_DIR).filter(f => statSync(join(ROUTES_DIR, f)).isDirectory())).toEqual([])
  })

  it('app を受け取るのは index.ts だけで、index.ts は app.fetch を渡すだけ', () => {
    const importers = filesUnder(SRC).filter(f => importsIn(readFileSync(f, 'utf8'), f)
      .some(i => !i.typeOnly && i.spec.startsWith('.') && resolve(dirname(f), i.spec).replace(/\.ts$/, '') === join(SRC, 'app')))
      .map(f => relative(SRC, f))
    expect(importers).toEqual(['index.ts'])
    const uses: string[] = []
    const visit = (node: ts.Node): void => {
      const isName = ts.isPropertyAccessExpression(node.parent ?? node) && (node.parent as ts.PropertyAccessExpression).name === node
      if (ts.isIdentifier(node) && node.text === 'app' && !isName) uses.push(ts.isImportSpecifier(node.parent) ? 'import' : node.parent.getText())
      ts.forEachChild(node, visit)
    }
    visit(ts.createSourceFile('index.ts', readFileSync(join(SRC, 'index.ts'), 'utf8'), ts.ScriptTarget.Latest, true))
    expect(uses).toEqual(['import', 'app.fetch'])
  })

  it('routes/ の中に、住所の下を丸ごと受ける部品（.use・.mount・.all）は無い：一覧が数えない答え方は作れない', () => {
    expect(wildcards).toEqual([])
  })

  it('app.ts の読み方は、変数の住所・別名・くり返し・条件つきの登録を通さない（自分の確かめ）', () => {
    for (const code of [
      "app.get(PATH, h)", "app.use(`/api/${x}/*`, h)", "const a = app", "register(app)", "if (x) app.get('/a', h)",
      "for (const p of ps) app.get(p, h)", "app['get']('/a', h)", "app.get('/a', h).post('/b', h)", "app.mount('/a', h)",
      "app.all('/a', h)", "export default app", "app.route(prefix, meRoute)",
    ]) expect(appCalls(`export const app = new Hono()\n${code}\n`).other, code).not.toEqual([])
    expect(appCalls("export const app = new Hono()\napp.use('/api/*', async c => c.json({}))\n").direct).toEqual(["use '/api/*' (inline)"])
  })

  it('外の中身（メール・チャット・予定・会議・Drive・外の仕組み）に届く port を使うのは、一覧のサービスと口の道具だけ', () => {
    const importsOf = (text: string) => [...text.matchAll(/\bfrom\s+['"]([^'"]+)['"]|\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g)].map(m => m[1] ?? m[2])
    const users: Record<string, string[]> = Object.fromEntries(Object.keys(CONTENT_PORTS).map(p => [p, []]))
    for (const f of filesUnder(SRC)) {
      const file = relative(SRC, f)
      // The adapters implement the ports; the ports name each other; the door's tools are where new contents go.
      if (file.startsWith('adapters/') || file.startsWith('ports/') || file.startsWith('services/operations/')) continue
      for (const spec of importsOf(readFileSync(f, 'utf8'))) {
        const port = spec.match(/(?:^|\/)ports\/([a-z0-9-]+)$/)?.[1]
        if (port && port in users && !users[port].includes(file)) users[port].push(file)
      }
    }
    for (const p of Object.keys(users)) users[p].sort()
    expect(users, 'a new content is reached through an operation of the door (services/operations/), not a service of its own').toEqual(
      Object.fromEntries(Object.entries(CONTENT_PORTS).map(([p, files]) => [p, [...files].sort()])))
  })
})
