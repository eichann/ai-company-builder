import { test } from 'node:test'
import assert from 'node:assert/strict'
import { consultAboutLabel, consultationLinks } from './consultationLinks'

test('「このやることから外す」 is offered only for a consultation whose main topic is the card, never for one that only links it', () => {
  const { rows } = consultationLinks([
    { sessionId: 'topic', title: 'a', updatedAt: '2026-11-01', main: true },
    { sessionId: 'linked', title: 'b', updatedAt: '2026-11-01', main: false },
  ], undefined, () => {})
  // Taking 'linked' off here would patch its topic away: the topic of another record.
  assert.deepEqual(rows.map(r => [r.key, !!r.menu?.length]), [['consultation:topic', true], ['consultation:linked', false]])
})

// ［この件を相談する］ (UX stage 5 S7, decision 8): it says when it continues one, and is there only where 「相談する」 is.
test('［この件を相談する］ says 「続きから」 only while a consultation is linked, and is absent without 「相談する」', () => {
  assert.equal(consultAboutLabel(0), 'この件を相談する')
  assert.equal(consultAboutLabel(2), 'この件を相談する・続きから')
  assert.equal(consultationLinks([], undefined).ask, null)
  assert.notEqual(consultationLinks([], () => {}).ask, null)
})
