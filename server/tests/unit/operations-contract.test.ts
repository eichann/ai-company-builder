/**
 * The contract released apps and plugins read (shared/types/operations-contract.json, and the bridge's op list in
 * shared/types/plugin-bridge.ts that the app checks a frame's call against) is the operations list's: written from it,
 * and compared with the base commit's in CI (shared/guardrails/operations-contract.mjs) so it only grows in ways the
 * released readers ignore.
 */
import { describe, expect, it } from 'vitest'
import { PLUGIN_BRIDGE_OPS, PLUGIN_BRIDGE_VERSION, bridgeSpeaks, bridgeVersionOf } from '../../shared/types/plugin-bridge'
import { PLUGIN_BRIDGE_VERSIONS } from '../../shared/core/plugin-flow-declaration'
import { OPERATIONS } from '../../src/services/operations/registry'
import { committedText, contractNow, contractText } from '../helpers/operations-contract'
// @ts-expect-error -- a plain .mjs module (no types): the same check CI runs against the base commit
import { contractBreaks } from '../../shared/guardrails/operations-contract.mjs'

type Contract = ReturnType<typeof contractNow>
const copy = (): Contract => JSON.parse(contractText())
const breaksOf = (change: (c: Contract) => void): string[] => { const c = copy(); change(c); return contractBreaks(copy(), c) }
const named = (c: Contract, name: string) => c.operations.find(o => o.name === name)!
const input = (c: Contract, name: string) => named(c, name).input as { properties: Record<string, unknown>; required: string[]; additionalProperties?: unknown }

describe('出したアプリが読む操作の契約は、操作の一覧と同じで、読めない形には変わらない', () => {
  it('契約の写しは、操作の一覧から作った物と同じ（変えたら写しも書き直す）', () => {
    expect(committedText(), 'run `pnpm tsx tests/helpers/operations-contract.ts --update` in server/').toBe(contractText())
  })

  it('橋から呼べる操作は、出したアプリが確かめる名前の一覧（PLUGIN_BRIDGE_OPS）と同じ', () => {
    // The app learns an op first (design 2-8: it ships first); once the server answers it, the two lists are one.
    expect(OPERATIONS.filter(o => o.surfaces.includes('bridge')).map(o => o.name)).toEqual([...PLUGIN_BRIDGE_OPS])
  })

  it('画面は、自分の橋の版までの操作だけを呼べる。どの版の一覧にも無い操作は、いちばん新しい版の画面でも呼べない', () => {
    expect([bridgeSpeaks(1, 'records.act'), bridgeSpeaks(1, 'records.count'), bridgeSpeaks(2, 'compute.run'), bridgeSpeaks(3, 'compute.run')]).toEqual([true, false, false, true])
    for (const op of ['records.delete', 'works.list', 'ui.open', 'toString']) expect([op, bridgeSpeaks(PLUGIN_BRIDGE_VERSION, op)]).toEqual([op, false])
    // Listed for a version nobody can declare yet = an op no screen can call: raise the version with the list.
    expect(PLUGIN_BRIDGE_OPS.filter(op => !bridgeSpeaks(PLUGIN_BRIDGE_VERSION, op))).toEqual([])
  })

  it('橋の版は1か所の数え方とそろう：宣言で書ける版・いちばん新しい版・操作の一覧の版（4原則の点検 2回目 #5）', () => {
    expect([...PLUGIN_BRIDGE_VERSIONS]).toEqual(Array.from({ length: PLUGIN_BRIDGE_VERSION }, (_, i) => i + 1))
    expect(Math.max(...PLUGIN_BRIDGE_OPS.map(op => bridgeVersionOf(op) ?? 0))).toBe(PLUGIN_BRIDGE_VERSION)
  })

  it('消す・種類や答えを変える・入口や断りを減らす・引数を必須にする／消す／型を変えると、変更元の版と比べて落ちる', () => {
    expect(contractBreaks(copy(), copy())).toEqual([])
    expect(breaksOf(c => { c.operations = c.operations.filter(o => o.name !== 'records.get') })).toEqual(['records.get: removed'])
    expect(breaksOf(c => { named(c, 'records.query').kind = 'declared-action' })).toEqual(['records.query: kind read → declared-action'])
    expect(breaksOf(c => { named(c, 'records.query').surfaces = [] })).toEqual(['records.query: entrance bridge dropped'])
    expect(breaksOf(c => { named(c, 'approvals.request').output = { status: 200, shape: 'x' } })).toEqual(['approvals.request: answer changed'])
    expect(breaksOf(c => { named(c, 'records.query').refusals = [] })).toEqual(['records.query: refusal PLUGIN_BRIDGE_REFUSED dropped'])
    expect(breaksOf(c => { input(c, 'records.query').required.push('state') })).toEqual(['records.query: input state now required'])
    expect(breaksOf(c => { delete input(c, 'records.query').properties.text })).toEqual(['records.query: input text removed'])
    // Removed even when unknown keys are then ignored: the released caller's `text` would silently stop counting.
    expect(breaksOf(c => { delete input(c, 'records.query').properties.text; delete input(c, 'records.query').additionalProperties }))
      .toEqual(['records.query: input text removed'])
    expect(breaksOf(c => { input(c, 'records.get').properties.recordId = { type: 'number' } })).toEqual(['records.get: input recordId changed'])
  })

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const answer = (c: Contract, name: string) => named(c, name).answer as any

  it('答えの項目が消える・無いことがあるようになる・別の種類の値になると落ちる（型の名前が同じでも）', () => {
    // What the phone page's buttons read.
    expect(breaksOf(c => { delete answer(c, 'works.stop').properties.can.properties.confirm })).toEqual(['works.stop: answer can.confirm removed'])
    expect(breaksOf(c => { delete answer(c, 'works.list').properties.works.items.properties.line })).toEqual(['works.list: answer works[].line removed'])
    expect(breaksOf(c => { answer(c, 'works.stop').required = answer(c, 'works.stop').required.filter((k: string) => k !== 'title') })).toEqual(['works.stop: answer title may now be absent'])
    expect(breaksOf(c => { answer(c, 'works.stop').properties.title = { anyOf: [{ type: 'null' }, { type: 'string' }] } })).toEqual(['works.stop: answer title may now be null'])
    expect(breaksOf(c => { answer(c, 'works.stop').properties.version = {} })).toEqual(['works.stop: answer version may now be anything'])
    // The mark that tells the two forms of a count apart.
    expect(breaksOf(c => { for (const f of answer(c, 'records.count').anyOf) if (f.properties.tooMany) f.properties.tooMany.only = false })).toContain('records.count: answer tooMany may now be false')
    // One of two forms of an answer: a field gone from either, or a form gone.
    expect(breaksOf(c => { for (const f of answer(c, 'records.count').anyOf) delete f.properties.total })).toEqual(['records.count: answer total removed'])
    expect(breaksOf(c => { answer(c, 'records.count').anyOf = answer(c, 'records.count').anyOf.filter((f: { properties: object }) => 'total' in f.properties) })).not.toEqual([])
    expect(breaksOf(c => { for (const f of answer(c, 'approvals.request').properties.approval.anyOf) delete f.properties.changes })).toEqual(['approvals.request: answer approval.changes removed'])
    expect(breaksOf(c => { delete (named(c, 'works.stop') as Partial<Contract['operations'][number]>).answer })).toEqual(['works.stop: answer its fields are not listed'])
  })

  it('答えの項目は、操作のコードの型から読む（「何でも」の答えは無い）', () => {
    for (const o of contractNow().operations) expect(Object.keys(o.answer), `${o.name}: answers with its real type`).not.toEqual([])
    expect(answer(copy(), 'works.stop').properties.can).toEqual({ type: 'object', properties: { confirm: { type: 'boolean' }, drop: { type: 'boolean' }, stop: { type: 'boolean' }, toCloud: { type: 'boolean' }, followUp: { type: 'boolean' } }, required: ['confirm', 'drop', 'followUp', 'stop', 'toCloud'] })
  })

  it('答えに項目を足す・null だった物が必ず入るようになるのは読める形（落ちない）', () => {
    expect(breaksOf(c => { answer(c, 'works.stop').properties.extra = { type: 'string' }; answer(c, 'works.stop').required.push('extra') })).toEqual([])
    expect(breaksOf(c => { answer(c, 'works.stop').properties.due = { type: 'string' } })).toEqual([])
    // A base from before the fields were listed is compared as before.
    const before = copy() as { operations: Array<Partial<Contract['operations'][number]>> }
    for (const o of before.operations) delete o.answer
    expect(contractBreaks(before, copy())).toEqual([])
  })

  it('答えを変えずに、省いてよい引数を足すのは読める形（落ちない）', () => {
    expect(breaksOf(c => { input(c, 'records.query').properties.extra = {} })).toEqual([])
  })
})
