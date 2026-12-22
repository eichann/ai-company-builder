/**
 * The screen's end of the bridge (ui-parts/acb-bridge.js), run as a screen runs it: an op of the app's own other than
 * ui.open is sent only when the hello lists it in `appOps`, so an older app (or an older fake bridge) is never asked
 * for what it does not have.
 */
import { strict as assert } from 'node:assert'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { runInNewContext } from 'node:vm'
import { MessageChannel, type MessagePort } from 'node:worker_threads'

const SOURCE = readFileSync(resolve(fileURLToPath(import.meta.url), '..', '..', 'ui-parts', 'acb-bridge.js'), 'utf8')

/** Every port a test opened, closed after it whether it passed or not (an open port keeps the run going). */
const open: MessagePort[] = []
afterEach(() => { for (const p of open.splice(0)) p.close() })

/** A frame with the bridge script, greeted with `hello`; answers every call `{ ok: true }` and keeps what was sent. */
function frame(hello: Record<string, unknown>) {
  let onMessage: ((e: unknown) => void) | undefined
  const window: Record<string, unknown> = { addEventListener: (type: string, f: (e: unknown) => void) => { if (type === 'message') onMessage = f } }
  runInNewContext(SOURCE, { window, document: {}, Node: class {} })
  const sent: string[] = []
  const { port1, port2 } = new MessageChannel()
  port1.on('message', (m: { id: number; op: string }) => { sent.push(m.op); port1.postMessage({ id: m.id, ok: true, data: {} }) })
  // The worker_threads port speaks onmessage with { data }, as a browser's does.
  const browserPort = { set onmessage(f: (e: { data: unknown }) => void) { port2.on('message', data => f({ data })) }, postMessage: (m: unknown) => port2.postMessage(m) }
  onMessage!({ data: { type: 'acb-bridge', bridge: 1, context: { slot: 'tab' }, ...hello }, ports: [browserPort] })
  open.push(port1, port2)
  const acb = window.acb as { call: (op: string, args?: unknown) => Promise<{ ok: boolean; error?: { code: string } }>; can: (op: string) => boolean }
  return { acb, sent }
}

test('アプリが「できる」と言っていない操作（screen.context・consult.*・documents.*）は、送らずに「まだ使えません」と答える（古いアプリ・古い偽の橋）', async () => {
  for (const hello of [{}, { appOps: ['ui.open'] }, { appOps: 'screen.context' }]) {
    const f = frame(hello)
    for (const op of ['screen.context', 'consult.events', 'consult.open', 'documents.read', 'ui.later']) {
      const answer = await f.acb.call(op, { recordId: 'report-000001' })
      assert.equal(answer.error?.code, 'UNKNOWN_OP', `${JSON.stringify(hello)} ${op}`)
      assert.equal(f.acb.can(op), false)
    }
    assert.deepEqual(f.sent, [], JSON.stringify(hello))
  }
})

test('あいさつの appOps にある操作は送る。サーバーの操作と ui.open は、あいさつに関係なく送る', async () => {
  const f = frame({ appOps: ['ui.open', 'screen.context'] })
  assert.equal((await f.acb.call('screen.context', { recordId: 'report-000001' })).ok, true)
  assert.equal((await f.acb.call('consult.events', {})).error?.code, 'UNKNOWN_OP')
  const old = frame({})
  for (const op of ['records.get', 'ui.open']) assert.equal((await old.acb.call(op, {})).ok, true, op)
  assert.deepEqual([f.sent, old.sent], [['screen.context'], ['records.get', 'ui.open']])
})
