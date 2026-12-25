import assert from 'node:assert/strict'
import { createServer } from 'node:net'
import { test } from 'node:test'
import { claimPort, FIRST, PAIRS } from '../src/real/port-claim'

test('テスト会社の番号は、使っている間はほかの会社に渡らない（サーバーが止まっている間も）', async () => {
  // All look at the same pair first, together and one after another; no server listens on any of them.
  const claims = await Promise.all(Array.from({ length: 6 }, () => claimPort(7)))
  for (let i = 0; i < 6; i++) claims.push(await claimPort(7))
  try {
    assert.equal(new Set(claims.map(c => c.port)).size, 12)
  } finally { await Promise.all(claims.map(c => c.release())) }
})

test('ほかのプログラムが開いている番号は選ばない', async () => {
  const first = await claimPort(40)
  await first.release()
  const other = createServer()
  await new Promise<void>(r => other.listen(first.port, () => r()))
  try {
    const next = await claimPort((first.port - 1 - FIRST) / 2)
    await next.release()
    assert.notEqual(next.port, first.port)
  } finally { other.close() }
})

test('番号は、OS が自分で配る範囲（32768 から）に入らない', () => {
  assert.ok(FIRST + PAIRS * 2 <= 32_768)
})
