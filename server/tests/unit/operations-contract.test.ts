/**
 * The contract released apps and plugins read (shared/types/operations-contract.json, and the bridge's op list in
 * shared/types/plugin-bridge.ts that the app checks a frame's call against) is the operations list's: written from it,
 * and compared with the base commit's in CI (shared/guardrails/operations-contract.mjs) so it only grows in ways the
 * released readers ignore.
 */
import { describe, expect, it } from 'vitest'
import { PLUGIN_BRIDGE_OPS } from '../../shared/types/plugin-bridge'
import { OPERATIONS } from '../../src/services/operations/registry'
import { committedText, contractNow, contractText } from '../helpers/operations-contract'
// @ts-expect-error -- a plain .mjs module (no types): the same check CI runs against the base commit
import { contractBreaks } from '../../shared/guardrails/operations-contract.mjs'

type Contract = ReturnType<typeof contractNow>
const copy = (): Contract => JSON.parse(contractText())
const breaksOf = (change: (c: Contract) => void): string[] => { const c = copy(); change(c); return contractBreaks(copy(), c) }

describe('出したアプリが読む操作の契約は、操作の一覧と同じで、読めない形には変わらない', () => {
  it('契約の写しは、操作の一覧から作った物と同じ（変えたら写しも書き直す）', () => {
    expect(committedText(), 'run `pnpm tsx tests/helpers/operations-contract.ts --update` in server/').toBe(contractText())
  })

  it('橋の操作の一覧（出したアプリが確かめる名前）は、橋から呼べる操作と同じ', () => {
    expect(OPERATIONS.filter(o => o.surfaces.includes('bridge')).map(o => o.name)).toEqual([...PLUGIN_BRIDGE_OPS])
  })

  it('消す・種類や答えを変える・入口や断りを減らす・引数を必須にする／消す／型を変えると、変更元の版と比べて落ちる', () => {
    expect(contractBreaks(copy(), copy())).toEqual([])
    expect(breaksOf(c => { c.operations.pop() })).toEqual(['approvals.request: removed'])
    expect(breaksOf(c => { c.operations[0].kind = 'declared-action' })).toEqual(['records.query: kind read → declared-action'])
    expect(breaksOf(c => { c.operations[0].surfaces = [] })).toEqual(['records.query: entrance bridge dropped'])
    expect(breaksOf(c => { c.operations[3].output = { status: 200, shape: 'x' } })).toEqual(['approvals.request: answer changed'])
    expect(breaksOf(c => { c.operations[0].refusals = [] })).toEqual(['records.query: refusal PLUGIN_BRIDGE_REFUSED dropped'])
    const input = (c: Contract, i: number) => c.operations[i].input as { properties: Record<string, unknown>; required: string[] }
    expect(breaksOf(c => { input(c, 0).required.push('state') })).toEqual(['records.query: input state now required'])
    expect(breaksOf(c => { delete input(c, 0).properties.text })).toEqual(['records.query: input text removed'])
    expect(breaksOf(c => { input(c, 1).properties.recordId = { type: 'number' } })).toEqual(['records.get: input recordId changed'])
  })

  it('答えを変えずに、省いてよい引数を足すのは読める形（落ちない）', () => {
    expect(breaksOf(c => { (c.operations[0].input as { properties: Record<string, unknown> }).properties.extra = {} })).toEqual([])
  })
})
