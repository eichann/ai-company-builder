/** A screen that asks a lot at once meets the app's turns in the preview too (client/shared/bridge-turns.ts, the same file). */
import { expect, test } from '../fixtures'

test('一度に多く読む画面: 順番待ちで全部答えが返る。待てる数を超えた分は断られ、画面の試験が落ちる', async ({ kit, page }) => {
  const { type } = kit.server.world.data.records[0]
  await kit.open(kit.slots[0].label)
  await kit.settle()
  const ask = (n: number) => page.frames().find(f => f.url().includes('/__plugin/'))!.evaluate(async ([count, t]) => {
    const acb = (window as unknown as { acb: { ready: Promise<unknown>; call(op: string, args: unknown): Promise<{ ok: boolean; error?: { code: string } }> } }).acb
    await acb.ready
    const answers = await Promise.all(Array.from({ length: count as number }, () => acb.call('records.query', { type: t, limit: 1 })))
    return { ok: answers.filter(a => a.ok).length, busy: answers.filter(a => a.error?.code === 'BUSY').length }
  }, [n, type] as const)
  expect(await ask(40)).toEqual({ ok: 40, busy: 0 })
  expect(kit.problems()).toEqual([])
  const many = await ask(200)
  expect(many.busy).toBeGreaterThan(0)
  expect(many.ok + many.busy).toBe(200)
  await expect.poll(() => kit.problems()).toContain('橋が断った呼び出し: records.query（BUSY）')
})
