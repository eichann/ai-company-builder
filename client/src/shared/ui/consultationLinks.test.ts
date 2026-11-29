import { test } from 'node:test'
import assert from 'node:assert/strict'
import { consultationLinks } from './consultationLinks'

test('「このやることから外す」 is offered only for a consultation whose main topic is the card, never for one that only links it', () => {
  const { rows } = consultationLinks([
    { sessionId: 'topic', title: 'a', updatedAt: '2026-11-01', main: true },
    { sessionId: 'linked', title: 'b', updatedAt: '2026-11-01', main: false },
  ], undefined, () => {})
  // Taking 'linked' off here would patch its topic away: the topic of another record.
  assert.deepEqual(rows.map(r => [r.key, !!r.menu?.length]), [['consultation:topic', true], ['consultation:linked', false]])
})
