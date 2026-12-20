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
const named = (c: Contract, name: string) => c.operations.find(o => o.name === name)!
const input = (c: Contract, name: string) => named(c, name).input as { properties: Record<string, unknown>; required: string[]; additionalProperties?: unknown }

describe('出したアプリが読む操作の契約は、操作の一覧と同じで、読めない形には変わらない', () => {
  it('契約の写しは、操作の一覧から作った物と同じ（変えたら写しも書き直す）', () => {
    expect(committedText(), 'run `pnpm tsx tests/helpers/operations-contract.ts --update` in server/').toBe(contractText())
  })

  it('橋から呼べる操作は、どれも出したアプリが確かめる名前の一覧（PLUGIN_BRIDGE_OPS）にある', () => {
    // The app may know an op before the server answers it (it ships first: design 2-8); never the other way round.
    const named = OPERATIONS.filter(o => o.surfaces.includes('bridge')).map(o => o.name)
    expect(named.filter(n => !(PLUGIN_BRIDGE_OPS as readonly string[]).includes(n))).toEqual([])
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

  it('答えを変えずに、省いてよい引数を足すのは読める形（落ちない）', () => {
    expect(breaksOf(c => { input(c, 'records.query').properties.extra = {} })).toEqual([])
  })
})
