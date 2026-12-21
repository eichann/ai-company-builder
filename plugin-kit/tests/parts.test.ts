/**
 * The kit's screen parts in a plugin's ui/ (src/parts.ts): what the plugin's writer changed is never written over
 * unasked, and a plugin that uses no part gets none.
 */
import { strict as assert } from 'node:assert'
import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { ACB_ONLY_DIR } from '../src/create'
import { isChanged, partNames, readHeader, stamped, syncParts } from '../src/parts'

const KIT = resolve(fileURLToPath(import.meta.url), '..', '..')
const made: string[] = []
afterEach(() => { for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true }) })
function plugin(): { dir: string; read: (f: string) => string; write: (f: string, t: string) => void; has: (f: string) => boolean } {
  const root = mkdtempSync(join(tmpdir(), 'acb-kit-parts-'))
  made.push(root)
  const dir = join(root, 'sample-team-requests@0.1.0')
  cpSync(ACB_ONLY_DIR, dir, { recursive: true })
  const at = (f: string) => join(dir, 'ui', f)
  return { dir, read: f => readFileSync(at(f), 'utf8'), write: (f, t) => writeFileSync(at(f), t), has: f => existsSync(at(f)) }
}
const all = (p: ReturnType<typeof plugin>) => Object.fromEntries((readdirSync(join(p.dir, 'ui'), { recursive: true }) as string[]).filter(f => /\.\w+$/.test(f)).map(f => [f, p.read(f)]))

test('部品を使わないプラグインには、前からの3ファイルのほかは何も入らない', () => {
  const p = plugin()
  const r = syncParts(p.dir)
  assert.deepEqual(r, { written: [], changed: [], problems: [] })
  assert.equal(p.has('acb'), false)
  assert.equal(p.has('acb-look.css'), false)
})

test('部品を足すと、要る物と値のファイルも入る。値のファイルは二度と上書きしない', () => {
  const p = plugin()
  assert.deepEqual(syncParts(p.dir, { add: ['table'] }).written, ['ui/acb-look.css', 'ui/acb/base.js', 'ui/acb/parts.css', 'ui/acb/table.js'])
  p.write('acb-look.css', ':root { --acb-text: 20px; }\n')
  assert.deepEqual(syncParts(p.dir).written, [])
  assert.equal(p.read('acb-look.css'), ':root { --acb-text: 20px; }\n')
})

test('書き換えた部品があると、ほかも含めて何も書かず、名前を言う', () => {
  const p = plugin()
  syncParts(p.dir, { add: ['table'] })
  p.write('acb/table.js', p.read('acb/table.js').replace('まだありません。', 'なし'))
  // An older copy of the kit's, unchanged by its writer: it would be renewed on its own.
  const old = 'body { margin: 0; }\n'
  p.write('acb-parts.css', `/* acb-kit part: acb-parts.css sha256:${createHash('sha256').update(old).digest('hex')} */\n${old}`)
  assert.equal(isChanged('acb-parts.css', p.read('acb-parts.css')), false)
  const before = all(p)
  assert.deepEqual(syncParts(p.dir), { written: [], changed: ['ui/acb/table.js'], problems: [] })
  assert.deepEqual(all(p), before)
  // Asked to go on around it, the others are renewed and the changed one stays.
  assert.deepEqual(syncParts(p.dir, { rest: true }), { written: ['ui/acb-parts.css'], changed: ['ui/acb/table.js'], problems: [] })
  assert.equal(p.read('acb/table.js'), before['acb/table.js'])
  // Named, it goes back to the kit's.
  assert.deepEqual(syncParts(p.dir, { replace: ['table'] }).written, ['ui/acb/table.js'])
  assert.equal(p.read('acb/table.js'), stamped('acb/table.js'))
})

test('目印のなかった頃のファイルは、キットが出した中身なら新しくし、違えば書き換えとして残す', () => {
  const p = plugin()
  const bridge = stamped('acb-bridge.js').replace(/^.*\n/, '')
  p.write('acb-bridge.js', bridge)
  assert.deepEqual(syncParts(p.dir).written, ['ui/acb-bridge.js'])
  p.write('acb-bridge.js', `${bridge}// mine\n`)
  assert.deepEqual(syncParts(p.dir), { written: [], changed: ['ui/acb-bridge.js'], problems: [] })
})

test('書き換えて残した古い base の上に、それでは動かない部品は入れない', () => {
  const p = plugin()
  syncParts(p.dir, { add: ['table'] })
  rmSync(join(p.dir, 'ui', 'acb', 'table.js'))
  p.write('acb/base.js', `${p.read('acb/base.js').replace('base 1.0.0', 'base 0.9.0')}// mine\n`)
  const r = syncParts(p.dir, { add: ['table'], rest: true })
  assert.deepEqual(r.written, [])
  assert.match(r.problems.join(), /table には base 1\.0 以上/)
  assert.equal(p.has('acb/table.js'), false)
})

test('ない部品の名前は、ある名前を言って断る。コマンドは書き換えを残した時に 1 で終わる', () => {
  const p = plugin()
  assert.match(syncParts(p.dir, { add: ['chart'] }).problems.join(), /「chart」という部品はありません（.*table/)
  const run = (...args: string[]) => spawnSync(process.execPath, [join(KIT, 'bin', 'acb-kit.mjs'), 'sync-parts', p.dir, ...args], { encoding: 'utf8' })
  assert.equal(run('table').status, 0)
  p.write('acb/table.js', `${p.read('acb/table.js')}// mine\n`)
  const held = run()
  assert.equal(held.status, 1)
  assert.match(held.stdout, /書き換えてあるので、そのままにしました: ui\/acb\/table\.js[\s\S]*--rest[\s\S]*--replace/)
  assert.equal(run('--replace', 'table').status, 0)
})

test('部品の中身を変えたら、版も上げる（同じ版の名前で違う中身を出さない）', () => {
  // On a change: raise the version in the part's first line, then write the new pair here.
  const RELEASED: Record<string, string> = {
    'acb/base.js': '1.0.0 891d4d2ccdbf',
    'acb/parts.css': '1.0.0 28a470838a34',
    'acb/table.js': '1.0.0 d1adb4037ff4',
  }
  const now = Object.fromEntries(['acb/base.js', 'acb/parts.css', ...partNames().map(n => `acb/${n}.js`)].map(f => { const h = readHeader(stamped(f))!; return [f, `${h.version} ${h.sha!.slice(0, 12)}`] }))
  assert.deepEqual(now, RELEASED)
})

test('部品は橋を呼ばない（呼び出しは画面のファイルにあり、check が読める）', () => {
  for (const f of ['base', ...partNames()]) assert.doesNotMatch(readHeader(stamped(`acb/${f}.js`))!.body.replace(/\/\/.*$/gm, ''), /\bacb\s*\.\s*call\b/, f)
})

test('見本の中の部品は、いまのキットの写し（色の表は本体に合わせて動くので、ここでは見ない）', () => {
  for (const s of ['sample/sample-corporate-sales@0.1.0', 'sample/sample-team-requests@0.1.0', 'sample-acb-only/sample-time-sheet@0.1.0', 'sample-mentor/sample-mentor-match@0.1.0', 'sample-approval/sample-buying@0.1.0']) {
    const ui = join(KIT, s, 'ui')
    for (const f of (readdirSync(ui, { recursive: true }) as string[]).filter(x => /^acb(-bridge\.js|-parts\.css|\/.*\..*)$/.test(x))) assert.equal(readFileSync(join(ui, f), 'utf8') === stamped(f), true, `${s}/ui/${f}: acb-kit sync-parts で新しくしてください`)
  }
})
