/**
 * Every entrance reaches the company's records through the one door (services/operations/door.ts), and an operation
 * exists only as a file in the operations list (design 「業務の操作の口をひとつに」 12/20, PR 1).
 *
 * - each file in services/operations/ other than the door's own is one operation, listed in registry.ts, and each
 *   listed operation is a file named after it (`records.query` ↔ records-query.ts);
 * - an operation file imports only the door's tool types (./operation), zod and shared/ — never a service, so it
 *   cannot reach a write, an approval or a send the door did not hand it;
 * - an entrance (ENTRANCES: the route an entrance's calls arrive at, and who calls through it) does nothing but call
 *   the door for its own surface, and nothing else in the server calls the door or handles a listed operation by
 *   its name. A new entrance (the phone page, the official AI's MCP) joins ENTRANCES with its surface.
 */
import { describe, expect, it } from 'vitest'
import { readdirSync, readFileSync, statSync } from 'fs'
import { join, relative, resolve } from 'path'
import ts from 'typescript'

const SRC = resolve(__dirname, '../../src')
const OPS = join(SRC, 'services/operations')
/** The door's own files; every other file in the folder is one operation. */
const DOOR_FILES = ['door.ts', 'operation.ts', 'registry.ts', 'index.ts', 'handed.ts', 'compute-tools.ts', 'records-tools.ts', 'mail-tools.ts', 'runs-tools.ts']
/** Each entrance: the route file its calls arrive at, its surface, and whether people (人) or an AI call through it. */
const ENTRANCES: Record<string, { surface: string; who: '人' | 'AI' }> = {
  'routes/plugin-bridge.ts': { surface: 'bridge', who: '人' },
  // The phone page (routes/phone.ts): the member's own browser session; 任せた仕事 only, never an approval or a send.
  'routes/phone.ts': { surface: 'phone', who: '人' },
  // The member's AI, by its record token (routes/records-ai-ops.ts): a plugin's 業務の関数 only (door-ai.test.ts).
  'routes/records-ai-ops.ts': { surface: 'ai', who: 'AI' },
}
/**
 * Each entrance called inside the server, with no route of its own: the one wiring file that calls it, its surface, the
 * one operation it opens, for whom, and why it is needed. Held as strictly as the routes (two tests below).
 */
const INSIDE: Array<{ file: string; surface: string; opens: string; who: '人' | 'AI'; why: string }> = [
  { file: 'composition.ts', surface: 'outboundMail', opens: 'compute.document', who: '人', why: "a mail's record document is made again as the member at the send, so a mail never leaves with an old amount" },
  { file: 'composition.ts', surface: 'aiRecords', opens: 'compute.into', who: 'AI', why: "the server puts a 業務の関数's answer into the record the member's AI writes, so the AI never copies it" },
]

function filesUnder(dir: string): string[] {
  return readdirSync(dir).flatMap(name => {
    const p = join(dir, name)
    return statSync(p).isDirectory() ? filesUnder(p) : p.endsWith('.ts') ? [p] : []
  })
}
const strip = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1')
const sources = filesUnder(SRC).map(f => ({ file: relative(SRC, f), text: strip(readFileSync(f, 'utf8')) }))
const importsOf = (text: string) => [...text.matchAll(/\bfrom\s+['"]([^'"]+)['"]|\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)|^\s*import\s+['"]([^'"]+)['"]/gm)]
  .map(m => m[1] ?? m[2] ?? m[3])
/** Every file under services/operations/ (subfolders too) but the door's own: each must be one listed operation. */
const opFiles = () => filesUnder(OPS).map(f => relative(OPS, f)).filter(f => !DOOR_FILES.includes(f)).sort()

describe('業務の操作は、ひとつの口と一覧だけを通る（口を通らない受け口や、一覧に無い操作を足すと落ちる）', () => {
  it('操作のフォルダのファイルはどれも一覧に載り、一覧の操作はどれも自分の名前のファイルにある', async () => {
    const { OPERATIONS } = await import('../../src/services/operations/registry')
    const { OPERATION_KINDS } = await import('../../src/services/operations/operation')
    const registry = strip(readFileSync(join(OPS, 'registry.ts'), 'utf8'))
    const listed = importsOf(registry).filter(s => s.startsWith('./') && s !== './operation').map(s => `${s.slice(2)}.ts`).sort()
    expect(listed, 'registry.ts imports each operation file once').toEqual(opFiles())
    const names = OPERATIONS.map(o => o.name)
    expect(new Set(names).size, 'an operation name is listed once').toBe(names.length)
    expect(names.map(n => `${n.replace(/\./g, '-')}.ts`).sort(), 'each operation lives in the file named after it').toEqual(opFiles())
    for (const o of OPERATIONS) {
      expect(OPERATION_KINDS, `${o.name}: one kind of the list`).toContain(o.kind)
      expect(o.surfaces.length, `${o.name}: at least one entrance`).toBeGreaterThan(0)
      const file = `${o.name.replace(/\./g, '-')}.ts`
      expect((await import(join(OPS, file))).default, `${o.name} is the default export of ${file}`).toBe(o)
      expect([...strip(readFileSync(join(OPS, file), 'utf8')).matchAll(/\boperation\(/g)].length, `${file}: one operation`).toBe(1)
    }
  })

  it('操作のファイルが読み込めるのは、口の道具の型・zod・shared だけ（記録・承認・送信のサービスには届かない）', () => {
    const offenders = opFiles().flatMap(f => importsOf(strip(readFileSync(join(OPS, f), 'utf8')))
      .filter(s => s !== './operation' && s !== 'zod' && !/^(\.\.\/)+shared\/(types|core)\//.test(s))
      .map(s => `${f} → ${s}`))
    expect(offenders).toEqual([])
    // The tools a kind hands an operation never run an operation that needs approval, approve, or send.
    const tools = strip(readFileSync(join(OPS, 'operation.ts'), 'utf8'))
    expect(tools).not.toMatch(/runOrRequest|\bapprove\w*\(|\bsend\w*\(/)
  })

  it('操作は入口を知らない：入口の名前は開く先の一覧（surfaces）にだけ書き、どこから頼んだかは口が入れる', async () => {
    const { SURFACES } = await import('../../src/services/operations/operation')
    const { WORK_SOURCES } = await import('../../shared/core/works')
    const names = [...new Set<string>([...SURFACES, ...WORK_SOURCES])]
    const offenders = opFiles().flatMap(f => {
      const body = strip(readFileSync(join(OPS, f), 'utf8')).replace(/\bsurfaces:\s*\[[^\]]*\]/g, '')
      return names.filter(n => ['\'', '"', '`'].some(q => body.includes(`${q}${n}${q}`))).map(n => `${f}: ${n}`)
    })
    expect(offenders, 'an operation names an entrance only in `surfaces`; the door sets where a call came from').toEqual([])
  })

  it('口の入口は「だれが・どの入口から・何として来たか」を渡すだけで、道具も範囲も作らない', async () => {
    const { SURFACES } = await import('../../src/services/operations/operation')
    const file = ts.createSourceFile('door.ts', readFileSync(join(OPS, 'door.ts'), 'utf8'), ts.ScriptTarget.Latest, true)
    const door = file.statements.find((s): s is ts.FunctionDeclaration => ts.isFunctionDeclaration(s) && s.name?.text === 'createOperationsDoor')
    const returned = door?.body?.statements.at(-1)
    expect(returned && ts.isReturnStatement(returned) && returned.expression && ts.isObjectLiteralExpression(returned.expression), 'the door ends by returning its entrances').toBe(true)
    const entrances = ((returned as ts.ReturnStatement).expression as ts.ObjectLiteralExpression).properties
    const names = entrances.map(p => (p.name && ts.isIdentifier(p.name) ? p.name.text : '?'))
    expect([...names].sort(), 'one entrance per surface, nothing else').toEqual([...SURFACES].sort())
    for (const p of entrances) {
      const name = names[entrances.indexOf(p)]
      const body = ts.isMethodDeclaration(p) ? p.body?.statements : undefined
      const only = body?.length === 1 && ts.isReturnStatement(body[0]) ? body[0].expression : undefined
      // One statement: `return call({ surface: '<its own>', member, who, … }, …)`.
      expect(only && ts.isCallExpression(only) && ts.isIdentifier(only.expression) && only.expression.text === 'call', `${name}: hands who came to \`call\`, nothing more`).toBe(true)
      const caller = (only as ts.CallExpression).arguments[0]
      const props = caller && ts.isObjectLiteralExpression(caller) ? Object.fromEntries(caller.properties.flatMap(q => (ts.isPropertyAssignment(q) && ts.isIdentifier(q.name) ? [[q.name.text, q.initializer]] : []))) : {}
      expect(props.surface && ts.isStringLiteral(props.surface) ? props.surface.text : null, `${name}: its own surface`).toBe(name)
      expect(['member', 'who'].filter(k => !(k in props)), `${name}: says who came`).toEqual([])
      // Nothing computed on the way in: no call but \`call\` itself (no scope, no tool, no check of its own).
      const calls: string[] = []
      const visit = (n: ts.Node) => { if (ts.isCallExpression(n) && n !== only) calls.push(n.getText(file)); ts.forEachChild(n, visit) }
      visit(p)
      expect(calls, `${name}: computes nothing of its own`).toEqual([])
    }
  })

  it('受け口は、自分の入口の口を呼ぶ以外に何もしない', () => {
    for (const [file, { surface }] of Object.entries(ENTRANCES)) {
      const text = sources.find(s => s.file === file)?.text
      expect(text, file).toBeDefined()
      expect([...text!.matchAll(/\bservices\b/g)].length, `${file}: names the services only to import them and take the door`).toBe(2)
      expect([...text!.matchAll(/\bservices\.(\w+)|\{\s*([\w\s,]+)\}\s*=\s*services\b/g)].flatMap(m => (m[1] ?? m[2]).split(',').map(s => s.trim())).filter(Boolean),
        `${file}: takes only the door from the services`).toEqual(['operationsDoor'])
      expect([...text!.matchAll(/\boperationsDoor\.(\w+)\(/g)].map(m => m[1]), `${file}: calls the door once, for its own surface`).toEqual([surface])
      expect(importsOf(text!).filter(s => /services\//.test(s)), `${file}: no service imported around the door`).toEqual([])
    }
  })

  it('サーバーの中の入口は、登録した配線の1か所だけが、自分の入口だけを呼び、開く操作はちょうど1つ', async () => {
    const { OPERATIONS } = await import('../../src/services/operations/registry')
    for (const { file, surface, opens } of INSIDE) {
      const text = sources.find(s => s.file === file)?.text
      expect(text, file).toBeDefined()
      expect([...text!.matchAll(/\boperationsDoor\b(?:\.(\w+))?/g)].map(m => m[1] ?? 'the door itself'), `${file}: takes the door once for each surface it wires`).toEqual(INSIDE.filter(i => i.file === file).map(i => i.surface))
      expect(OPERATIONS.filter(o => (o.surfaces as readonly string[]).includes(surface)).map(o => o.name), `${surface}: opens one operation`).toEqual([opens])
      expect(Object.values(ENTRANCES).map(e => e.surface), `${surface}: no route calls through it`).not.toContain(surface)
    }
  })

  it('口を呼ぶのも、操作をその名前で扱うのも、登録した受け口と操作の一覧の中だけ', async () => {
    const { OPERATIONS } = await import('../../src/services/operations/registry')
    const outside = sources.filter(s => !s.file.startsWith('services/operations/'))
    const callers = outside.filter(s => /\boperationsDoor\.\w+/.test(s.text)).map(s => s.file)
    expect(callers.filter(f => !(f in ENTRANCES) && !INSIDE.some(i => i.file === f)), 'a new entrance: add it to ENTRANCES (and, for an AI, to the stop paths)').toEqual([])
    const named = outside.flatMap(s => OPERATIONS.filter(o => ['\'', '"', '`'].some(q => s.text.includes(`${q}${o.name}${q}`))).map(o => `${s.file}: ${o.name}`))
    expect(named, 'an operation is handled only by its file in services/operations/').toEqual([])
    const bridgeRoutes = outside.filter(s => /PLUGIN_BRIDGE_OPS|'\/plugin-bridge'/.test(s.text)).map(s => s.file)
    expect(bridgeRoutes.filter(f => !(f in ENTRANCES)), 'the bridge is reached only through its registered entrance').toEqual([])
  })

  it('人が押したことになる操作（［任せる］［やめる］［止める］［続けて頼む］）は、本人のセッションの入口（スマホ）にだけ開く：プラグインの画面や AI には出ない', async () => {
    const { OPERATIONS } = await import('../../src/services/operations/registry')
    const { PRESS_SURFACES } = await import('../../src/services/operations/operation')
    const press = OPERATIONS.filter(o => o.press === 'person')
    // The person's own moves of a work (shared/core/works.ts WORK_MOVES and the follow-up): taking `press` off one fails.
    expect(press.map(o => o.name).sort()).toEqual(['works.confirm', 'works.continue', 'works.drop', 'works.stop'])
    // Every change to a 任せた仕事 is a press unless it says why not here: a new move written without `press` fails.
    const NOT_PRESS: Record<string, string> = { 'works.request': 'a draft only: nothing runs until the person presses ［任せる］ (works.confirm)' }
    const unmarked = OPERATIONS.filter(o => o.source === 'works' && o.kind !== 'read' && o.press !== 'person').map(o => o.name).sort()
    expect(unmarked).toEqual(Object.keys(NOT_PRESS).sort())
    for (const o of press) expect((o.surfaces as readonly string[]).filter(s => !(PRESS_SURFACES as readonly string[]).includes(s)), o.name).toEqual([])
  })

  it('口は、その入口に開いていない操作を、何も読まずに断る（引数の形は bridge-args.test.ts）', async () => {
    const { createOperationsDoor } = await import('../../src/services/operations/door')
    const touched: string[] = []
    const deps = new Proxy({}, { get: (_, k) => { touched.push(String(k)); return () => { throw new Error(`asked ${String(k)}`) } } })
    const door = createOperationsDoor(deps as Parameters<typeof createOperationsDoor>[0])
    const member = { companyId: 'c', userId: 'u', role: 'owner' } as Parameters<typeof door.bridge>[0]
    const refusal = { ok: false, kind: 'forbidden', body: { error: 'この画面からはできない操作です', code: 'PLUGIN_BRIDGE_REFUSED' } }
    // Well formed, but not open to that entrance (its `surfaces`): every source's tools are handed to every entrance,
    // so this is the only thing keeping 任せた仕事 off the bridge and the records off the phone.
    expect(await door.bridge(member, { pluginId: 'p', version: '1.0.0', op: 'works.list', args: {} })).toMatchObject({ ok: false, body: { code: 'UNKNOWN_OP' } })
    expect(await door.phone(member, { op: 'records.query', args: { type: 't' } })).toEqual(refusal)
    expect(touched, 'refused before the grant, the member or a record is asked').toEqual([])
  })
})
