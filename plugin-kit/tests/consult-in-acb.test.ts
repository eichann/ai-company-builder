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
import { createConsultChannel } from '../src/consult-channel'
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
  return { channel, call, code }
}

test('アプリと同じく、相談の受け口が無い橋は screen.context / consult.events を「知らない操作」で断る', async () => {
  const { call, code } = setup(false)
  assert.equal(code(await call('screen.context', { recordId: 'episode-000001' })), 'UNKNOWN_OP')
  assert.equal(code(await call('consult.events', { after: 0, version: 2 })), 'UNKNOWN_OP')
})

test('画面が ACB に渡すのは、読める記録と、画面に渡している欄の名前だけ（値・知らない欄・読めない記録は断る）', async () => {
  const { call, code, channel } = setup()
  assert.equal(code(await call('screen.context', { recordId: 'episode-000001', fields: ['topic', 'angle'] })), 'ok')
  assert.deepEqual(channel.context, { recordId: 'episode-000001', fields: ['topic', 'angle'] })
  assert.equal(code(await call('screen.context', { recordId: 'episode-000001', values: { topic: '本文' } })), 'PLUGIN_BRIDGE_REFUSED')
  assert.equal(code(await call('screen.context', { recordId: 'episode-000001', fields: ['no_such_field'] })), 'PLUGIN_BRIDGE_REFUSED')
  assert.equal(code(await call('screen.context', { fields: ['topic'] })), 'PLUGIN_BRIDGE_REFUSED')
  assert.equal(code(await call('screen.context', { recordId: 'episode-999999' })), 'PLUGIN_BRIDGE_REFUSED')
  // A refused call leaves what ACB knew as it was.
  assert.deepEqual(channel.context, { recordId: 'episode-000001', fields: ['topic', 'angle'] })
})

test('画面が読めるのは相談の道具の結果だけ。問いと答えの文は ACB の側にしか無い', async () => {
  const { call, channel } = setup()
  channel.emit({ kind: 'consult_asked', consultId: 'c1', text: '秘密の問い' })
  channel.emit({ kind: 'consult_show', consultId: 'c1', shape: 'guest_cards', data: [{ name: '見本 三郎' }] })
  channel.emit({ kind: 'consult_changed', consultId: 'c1', recordIds: ['episode-000001'] })
  channel.emit({ kind: 'consult_answered', consultId: 'c1', text: '秘密の答え' })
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
  assert.ok((await problems(variant(t => t.replace('shape: guest_cards, title: ほかの候補', 'shape: Guest-Cards, title: ほかの候補')))).some(p => /show は \{ shape/.test(p)))
  assert.ok((await problems(variant(t => t.replace('act: { record: episode-000001, action: set_angle', 'act: { action: set_angle')))).some(p => /変える記録（record）を書きます/.test(p)))
  assert.ok((await problems(variant(t => t.replace('action: set_angle, args: { angle: 借りる側と貸す側の両方から（続いたお店の例を入れる） }', 'action: back_to_topic')))).some(p => /AI ができる操作ではありません/.test(p)))
})

test('書き出したデモは本物の ACB の画面で、相談はその「AIへの相談」が受け、プラグインの画面の中には無い', async () => {
  const html = await buildDemo({ dir: DIR, data: DATA, script: demoScriptFor(DIR, existsSync)! })
  // The app's own chat and its words are in the page's script (the real renderer, not a kit page).
  assert.match(html, /AIに相談する/)
  assert.match(html, /mcp__acb__/, 'the scripted consult turn uses the real chat\'s tool rows')
  const data = JSON.parse(/<script type="application\/json" id="acb-demo-data">([\s\S]*?)<\/script>/.exec(html)![1].replace(/\\u003c/g, '<'))
  for (const frame of Object.values(data.frames) as string[]) assert.doesNotMatch(frame, /id="consult"|consult-log/)
  assert.equal(data.consult[1].does[0].show.shape, 'guest_cards')
})
