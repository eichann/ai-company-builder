/**
 * Consulting the AI is ACB's own chat (とまり, the consultation panel), never a panel of the plugin's screen (owner
 * 12/21). The screen only tells ACB what it shows (`screen.context`: names, never values) and draws the consult AI's tool
 * results (`consult.events`). check warns about a screen that builds its own chat; a demo's consult `does:` is checked.
 */
import { strict as assert } from 'node:assert'
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { after, test } from 'node:test'
import { createFakeBridge } from '../src/fake-bridge'
import { createConsultChannel } from '../src/demo-consult'
import { loadPlugin } from '../src/load'
import { checkFolder, uiFindings } from '../src/checker'
import { DemoRefused, buildDemo, demoScriptFor } from '../src/demo/export'
import { runEventsProblems } from '../src/contract'

const KIT = resolve(import.meta.dirname, '..')
const DIR = join(KIT, 'sample-show', 'sample-show-making@0.1.0')
const DATA = join(KIT, 'sample-show', 'sample-show-making.sample.json')

function setup(withChannel = true) {
  const { world } = loadPlugin(DIR, DATA)
  const channel = createConsultChannel({ now: () => Date.parse('2026-12-21T09:00:00Z') })
  const bridge = createFakeBridge(world, withChannel ? { consult: channel } : {})
  let id = 0
  const call = async (op: string, args: Record<string, unknown>) => (await bridge.onFrameMessage({ id: ++id, op, args }))!
  const code = (r: Awaited<ReturnType<typeof call>>) => (r.ok ? 'ok' : r.error.code)
  return { channel, bridge, call, code }
}

test('アプリと同じく、相談の受け口が無い橋は screen.context / consult.events を「知らない操作」で断る', async () => {
  const { call, code } = setup(false)
  assert.equal(code(await call('screen.context', { recordId: 'episode-000001' })), 'UNKNOWN_OP')
  assert.equal(code(await call('consult.events', { after: 0, version: 2 })), 'UNKNOWN_OP')
})

test('画面が ACB に渡すのは、読める記録と、画面に渡している欄の名前だけ。アプリと同じく、形の違う呼び出しは断り、読めない物は黙って落とす', async () => {
  const { call, code, channel } = setup()
  assert.equal(code(await call('screen.context', { recordId: 'episode-000001', fields: ['topic', 'angle'] })), 'ok')
  assert.deepEqual(channel.context, { recordId: 'episode-000001', fields: ['topic', 'angle'] })
  // The shape is the app's to read (parseScreenContext): values or fields without a record are refused, nothing kept.
  assert.equal(code(await call('screen.context', { recordId: 'episode-000001', values: { topic: '本文' } })), 'BAD_REQUEST')
  assert.equal(code(await call('screen.context', { fields: ['topic'] })), 'BAD_REQUEST')
  assert.deepEqual(channel.context, { recordId: 'episode-000001', fields: ['topic', 'angle'] })
  // What the person cannot read is dropped without telling the screen (the same answer either way).
  assert.equal(code(await call('screen.context', { recordId: 'episode-000001', fields: ['topic', 'no_such_field'] })), 'ok')
  assert.deepEqual(channel.context, { recordId: 'episode-000001', fields: ['topic'] })
  assert.equal(code(await call('screen.context', { recordId: 'episode-999999', fields: ['topic'] })), 'ok')
  assert.deepEqual(channel.context, {})
})

test('画面が読めるのは相談の道具の結果だけ。問いと答えの文は ACB の側にしか無い', async () => {
  const { call, channel } = setup()
  channel.emit({ kind: 'consult_asked', consultId: 'c1', text: '秘密の問い' }, 'u-hoshino')
  channel.emit({ kind: 'consult_show', consultId: 'c1', shape: 'acb_marks', data: { recordId: 'episode-000001', fields: ['topic'], mark: 'look' } }, 'u-hoshino')
  channel.emit({ kind: 'consult_changed', consultId: 'c1', recordIds: ['episode-000001'] }, 'u-hoshino')
  channel.emit({ kind: 'consult_answered', consultId: 'c1', text: '秘密の答え' }, 'u-hoshino')
  assert.deepEqual(runEventsProblems(channel.all()), [])
  const r = await call('consult.events', { after: 0, version: 2 })
  assert.ok(r.ok)
  const events = (r.data as { events: Array<{ kind: string }> }).events
  assert.deepEqual(events.map(e => e.kind), ['consult_show', 'consult_changed'])
  assert.doesNotMatch(JSON.stringify(events), /秘密/)
  // A screen of version 1 gets nothing of it.
  const old = await call('consult.events', { after: 0, version: 1 })
  assert.ok(old.ok)
  assert.deepEqual((old.data as { events: unknown[] }).events, [])
})

test('相談の道具の結果は、頼んだ人の、いま開いている画面にだけ届く（ほかの人にも、開き直した画面にも出さない）', async () => {
  const { call, channel, bridge } = setup()
  const kinds = async () => { const r = await call('consult.events', { after: 0, version: 2 }); assert.ok(r.ok); return (r.data as { events: Array<{ kind: string }> }).events.map(e => e.kind) }
  channel.emit({ kind: 'consult_asked', consultId: 'c1', text: '?' }, 'u-hoshino')
  channel.emit({ kind: 'consult_show', consultId: 'c1', shape: 'acb_marks', data: { recordId: 'episode-000001', fields: ['topic'], mark: 'check' } }, 'u-hoshino')
  // A record that is not there for this person is not named to the screen.
  channel.emit({ kind: 'consult_changed', consultId: 'c1', recordIds: ['episode-999999'] }, 'u-hoshino')
  assert.deepEqual(await kinds(), ['consult_show'])
  bridge.viewAs('u-kawai')
  assert.deepEqual(await kinds(), [])
  bridge.viewAs('u-hoshino')
  channel.openScreen()
  assert.deepEqual(await kinds(), [])
  assert.equal(channel.context, null)
})

test('相談の AI が画面に出せるのは、アプリと同じ形（acb_marks：記録・欄・印の種類）の印だけ。ほかの形はこの橋でも作れない', async () => {
  const { call, channel } = setup()
  channel.emit({ kind: 'consult_asked', consultId: 'c1', text: '?' }, 'u-hoshino')
  // A plugin's own shape, or a mark with text, never reaches a screen in the app (client/shared/screen-events.ts).
  assert.throws(() => channel.emit({ kind: 'consult_show', consultId: 'c1', shape: 'mark', data: { recordId: 'episode-000001', field: 'topic', note: '見て' } }, 'u-hoshino'), /acb_marks/)
  assert.throws(() => channel.emit({ kind: 'consult_show', consultId: 'c1', shape: 'acb_marks', data: { recordId: 'episode-000001', fields: ['topic'], mark: 'look', note: '見て' } }, 'u-hoshino'), /acb_marks/)
  channel.emit({ kind: 'consult_show', consultId: 'c1', shape: 'acb_marks', data: { recordId: 'episode-000001', fields: ['topic', 'angle'], mark: 'changed' } }, 'u-hoshino')
  const r = await call('consult.events', { after: 0, version: 2 })
  assert.ok(r.ok)
  assert.deepEqual((r.data as { events: Array<{ kind: string; shape?: string; data?: unknown }> }).events.map(e => [e.kind, e.shape, e.data]),
    [['consult_show', 'acb_marks', { recordId: 'episode-000001', fields: ['topic', 'angle'], mark: 'changed' }]])
})

test('相談の AI は手順の実行ではない: 相談から呼べる操作（via に screen）だけを使える', async () => {
  const { world } = loadPlugin(DIR, DATA)
  const def = world.types.get('episode')!
  const only = (via: string[]) => { def.actions.set_angle = { ...def.actions.set_angle, via: via as never } }
  const act = async (consult: boolean) => (await world.act(world.memberOf('u-hoshino')!, { kind: 'ai', ...(consult ? { consult: true as const } : {}) }, 'episode-000001', 'set_angle', { expectedVersion: (world.get(world.memberOf('u-hoshino')!, 'episode-000001') as { value: { record: { version: number } } }).value.record.version, args: { angle: 'x' } })).ok
  only(['run'])
  assert.equal(await act(true), false)
  assert.equal(await act(false), true)
  only(['screen'])
  assert.equal(await act(true), true)
  assert.equal(await act(false), false)
})

test('check は、画面が自分で AI と話す場所を作っていると知らせる（ACB の相談を使う）', () => {
  const { manifest, types, pkg } = checkFolder(DIR, DATA)
  assert.ok(manifest)
  const files = (text: string) => uiFindings(manifest, types, { ...pkg, files: [{ path: 'ui/x.html', bytes: new TextEncoder().encode(text) }] }).filter(f => f.rule === 'ui-chat')
  assert.equal(files('<aside class="consult-panel"><textarea placeholder="AI に相談する"></textarea></aside>')[0]?.severity, 'warning')
  assert.equal(files('<section id="chat-log"></section>').length, 1)
  assert.equal(files('<h3>AIへの相談から</h3><p>候補</p>').length, 0, 'showing what ACB\'s consult handed is not a chat')
})

const roots: string[] = []
after(() => { for (const r of roots) rmSync(r, { recursive: true, force: true }) })
function variant(change: (text: string) => string) {
  const root = mkdtempSync(join(tmpdir(), 'acb-kit-consult-'))
  roots.push(root)
  const script = demoScriptFor(DIR, existsSync)!
  cpSync(join(script, '..'), join(root, 'demo'), { recursive: true })
  const target = join(root, 'demo', 'script.yaml')
  const before = readFileSync(target, 'utf8')
  const changed = change(before)
  assert.notEqual(changed, before)
  writeFileSync(target, changed)
  return { dir: DIR, data: DATA, script: target }
}
async function problems(opts: { dir: string; data: string; script: string }) {
  try { await buildDemo(opts); return [] } catch (e) { if (e instanceof DemoRefused) return e.problems; throw e }
}

test('相談の台本の道具（does）は、約束どおりの show か、AI ができる操作で記録を決めた act だけ', async () => {
  assert.ok((await problems(variant(t => t.replace('shape: acb_marks, data:', 'shape: Guest-Cards, data:')))).some(p => /show は \{ shape/.test(p)))
  // The app passes only the marks from a consultation to a screen: a plugin's own shape would never arrive.
  assert.ok((await problems(variant(t => t.replace('show: { shape: acb_marks, data: { recordId: episode-000001, fields: [topic, angle], mark: check } }', 'show: { shape: guest_cards, title: ほかの候補, data: [] }')))).some(p => /記録の欄への印だけです/.test(p)))
  assert.ok((await problems(variant(t => t.replace('recordId: episode-000001, fields: [topic, angle]', 'recordId: episode-000099, fields: [topic, angle]')))).some(p => /見本データにありません/.test(p)))
  assert.ok((await problems(variant(t => t.replace('act: { record: episode-000001, action: set_angle', 'act: { action: set_angle')))).some(p => /変える記録（record）を書きます/.test(p)))
  assert.ok((await problems(variant(t => t.replace('action: set_angle, args: { angle: 借りる側と貸す側の両方から（続いたお店の例を入れる） }', 'action: back_to_topic')))).some(p => /AI ができる操作ではありません/.test(p)))
})

test('相談の台本に、同じ問いは2つ書けない（問いの文で答えと道具を選ぶため）', async () => {
  assert.ok((await problems(variant(t => t.replace('  - q: 収録の前日までに、人がやることは？', '  - q: この3案で、いちばん弱いところは？')))).some(p => /同じ問いが2つあります/.test(p)))
})

test('書き出したデモのプラグインの画面には、相談の台本（問いと答え）が入っていない', async () => {
  const html = await buildDemo({ dir: DIR, data: DATA, script: demoScriptFor(DIR, existsSync)! })
  const data = JSON.parse(/<script type="application\/json" id="acb-demo-data">([\s\S]*?)<\/script>/.exec(html)![1].replace(/\\u003c/g, '<'))
  for (const frame of Object.values(data.frames) as string[]) for (const c of data.consult) assert.ok(!frame.includes(c.q) && !frame.includes(c.a))
  assert.equal(data.consult[1].does[0].show.shape, 'acb_marks')
})
