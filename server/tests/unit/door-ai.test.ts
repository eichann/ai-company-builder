/**
 * The member's AI at the one door (design 「共通の口」 12/22, PR ②): the guards every operation open to the AI gets,
 * whichever content it reads, before any entrance calls it. The operations here are the test's own, handed to the door
 * in place of the registry: what is tested is the door.
 */
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { createOperationsDoor, type AiWho } from '../../src/services/operations/door'
import { operation, type AnyOperation } from '../../src/services/operations/operation'
import type { Member } from '../../src/services/access'
import type { SafeLog } from '../../src/lib/error-log'
import { notInStep } from '../../src/services/not-in-step'

const member = { companyId: 'c1', userId: 'u1', role: 'member' } as Member
const who: AiWho = { kind: 'ai', agent: 'claude', conversationId: 'conv-1', runId: 'run-1' }

/** An operation open to the AI that reads with `mail.read` (through the works' list: the tool the door hands it as the member). */
const aiRead = operation({
  name: 'test.read', source: 'works', kind: 'read', surfaces: ['ai'], role: 'mail.read',
  input: z.object({}).strict(), output: { status: 200, shape: 'X' },
  run: tools => tools.list('mine'),
})
// @ts-expect-error -- an operation open to the AI must name its role (the type says so; the door refuses one that does not, too)
const noRole = operation({
  name: 'test.no-role', source: 'works', kind: 'read', surfaces: ['ai'],
  input: z.object({}).strict(), output: { status: 200, shape: 'X' },
  run: tools => tools.list('mine'),
})
const aiWrite = operation({
  name: 'test.write', source: 'works', kind: 'declared-action', surfaces: ['ai'], role: 'mail.read',
  input: z.object({}).strict(), output: { status: 200, shape: 'X' },
  run: tools => tools.stop('w1'),
})
const OPS = [aiRead, noRole, aiWrite] as unknown as AnyOperation[]

function world(opts: { gate?: boolean; now?: () => Member | null } = {}) {
  const asked: string[] = []
  const lines: Array<{ what: string; fields: Record<string, unknown> }> = []
  const log: SafeLog = {
    info: (_t, what, fields) => { lines.push({ what, fields: { ...(fields ?? {}) } }) },
    warn: (_t, what, fields) => { lines.push({ what, fields: { ...(fields ?? {}) } }) },
  }
  const deps = {
    runRoleRefusal: async (m: Member, runId: string | null, role: string, conversationId: string | null) => {
      asked.push(`gate ${m.userId} ${runId} ${role} ${conversationId}`)
      return (opts.gate ?? true) ? null : notInStep()
    },
    works: {
      list: (m: Member) => { asked.push(`list ${m.role}`); return { ok: true, value: { works: [], as: m.role } } },
      stop: () => { asked.push('stop'); return { ok: true, value: {} } },
    },
    log,
  }
  const guarded = new Proxy(deps, { get: (t, k) => (k in t ? t[k as keyof typeof t] : () => { throw new Error(`asked ${String(k)}`) }) })
  const door = createOperationsDoor(guarded as unknown as Parameters<typeof createOperationsDoor>[0], OPS)
  const now = opts.now ?? (() => member)
  return { door, asked, lines, call: (op: string) => door.ai(member, { who, now, op, args: {} }) }
}

describe('AI の呼び出しは、口の1か所で守られる（どの中身の操作にも同じく）', () => {
  it('手順の宣言に無い役目では読めない：手順の門が断れば NOT_IN_STEP で、中身には届かない', async () => {
    const w = world({ gate: false })
    expect(await w.call('test.read')).toMatchObject({ ok: false, body: { code: 'NOT_IN_STEP' } })
    expect(w.asked).toEqual(['gate u1 run-1 mail.read conv-1'])
  })

  it('門が通せば、今の本人として読む（待つ間に役割が下がれば、下がった後の本人で）', async () => {
    const demoted = { ...member, role: 'viewer' } as unknown as Member
    const w = world({ now: () => demoted })
    expect(await w.call('test.read')).toMatchObject({ ok: true, value: { status: 200, value: { as: 'viewer' } } })
    expect(w.asked).toEqual(['gate u1 run-1 mail.read conv-1', 'list viewer'])
  })

  it('門を待つ間に鍵が取り消されたら、何も読まない', async () => {
    const w = world({ now: () => null })
    expect(await w.call('test.read')).toMatchObject({ ok: false, body: { code: 'PLUGIN_BRIDGE_REFUSED' } })
    expect(w.asked).toEqual(['gate u1 run-1 mail.read conv-1'])
  })

  it('鍵を読み直したら別の人・別の会社だった、は通さない（待つ前も、答える直前も）', async () => {
    const other = { ...member, userId: 'u2' } as Member
    const before = world({ now: () => other })
    expect(await before.call('test.read')).toMatchObject({ ok: false, body: { code: 'PLUGIN_BRIDGE_REFUSED' } })
    expect(before.asked).toEqual(['gate u1 run-1 mail.read conv-1'])
    let calls = 0
    const after = world({ now: () => (++calls > 1 ? { ...member, companyId: 'c2' } as Member : member) })
    expect(await after.call('test.read')).toMatchObject({ ok: false, body: { code: 'PLUGIN_BRIDGE_REFUSED' } })
  })

  it('読み終えた後、答える直前に鍵が取り消されていたら、答えは出ていかない', async () => {
    let calls = 0
    const w = world({ now: () => (++calls > 1 ? null : member) })
    expect(await w.call('test.read')).toMatchObject({ ok: false, body: { code: 'PLUGIN_BRIDGE_REFUSED' } })
  })

  it('AI に開くのは、役目を名乗る読む操作だけ：書く操作・役目の無い操作は、何も聞かずに断る', async () => {
    const w = world()
    expect(await w.call('test.write')).toMatchObject({ ok: false, body: { code: 'PLUGIN_BRIDGE_REFUSED' } })
    expect(await w.call('test.no-role')).toMatchObject({ ok: false, body: { code: 'PLUGIN_BRIDGE_REFUSED' } })
    expect(w.asked).toEqual([])
  })

  it('プラグインの名前で来た呼び出しに開くのは、その業務の計算だけ（役目を名乗る読む操作も、この道からは開かない）', async () => {
    const w = world()
    expect(await w.door.ai(member, { who, now: () => member, op: 'test.read', args: {}, pluginId: 'sample' })).toMatchObject({ ok: false, body: { code: 'PLUGIN_BRIDGE_REFUSED' } })
    expect(w.asked).toEqual([])
  })

  it('どの呼び出しも、結果にかかわらず跡を1行残す（だれ・どの AI・どの回・どの操作・結果。引数も答えも残さない）', async () => {
    const w = world({ gate: false })
    await w.call('test.read')
    const ok = world()
    await ok.call('test.read')
    expect([...w.lines, ...ok.lines].map(l => l.what)).toEqual(['ai call', 'ai call'])
    expect(w.lines[0].fields).toEqual({ op: 'test.read', company: 'c1', user: 'u1', agent: 'claude', conversation: 'conv-1', run: 'run-1', outcome: 'NOT_IN_STEP' })
    expect(ok.lines[0].fields.outcome).toBe('ok')
  })

  it('一覧に無い名前は、AI が送った文字のまま跡に残さない', async () => {
    const w = world()
    await w.call('Secret-folder-name')
    expect(w.lines.map(l => l.fields.op)).toEqual(['unlisted'])
  })
})
