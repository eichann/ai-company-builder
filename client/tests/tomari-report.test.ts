/**
 * How a handed consultation ended, as the app reads it (owner decision 2026-12-17 B; chat-and-agents.md "とまり hands
 * work to a consultation" → "How it ended"). Guards:
 * - said only once the turn is over (never while it works or waits);
 * - a finish that still holds an approval or a card is 「あなたが要る」, never 「終わった」;
 * - needs and outputs come from the app's facts (cards by kind, the made record), counted, never named.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { tomariReportOf, type TomariReportFacts } from '../shared/tomari-report'
import { tomariReportLine } from '../shared/tomari-report-words'

const facts = (over: Partial<TomariReportFacts>): TomariReportFacts => ({ state: 'result', asks: null, cards: null, made: null, ...over })

test('nothing is said while the handed consultation still works, waits or cannot be told, nor once the member is done with it', () => {
  for (const state of ['working', 'waiting', 'unknown', 'done'] as const) assert.equal(tomariReportOf(facts({ state, asks: 'approval', cards: { waiting: 1 } })), null)
})

test('the three ends: finished, stopped, needs you', () => {
  assert.equal(tomariReportOf(facts({ state: 'result' }))?.state, 'finished')
  assert.equal(tomariReportOf(facts({ state: 'stopped' }))?.state, 'stopped')
  assert.equal(tomariReportOf(facts({ state: 'yourTurn', asks: 'check' }))?.state, 'needsYou')
})

test('a finish whose last reply still holds a card waiting for an answer needs the member', () => {
  const r = tomariReportOf(facts({ state: 'result', cards: { waiting: 2 } }))
  assert.equal(r?.state, 'needsYou')
  assert.deepEqual(r?.needs, [{ kind: 'card', count: 2 }])
  assert.equal(tomariReportOf(facts({ state: 'result', cards: { waiting: 0 } }))?.state, 'finished')
})

test('what waits on the member is named by its status: an approval, a question, a check', () => {
  assert.deepEqual(tomariReportOf(facts({ state: 'yourTurn', asks: 'approval' }))?.needs, [{ kind: 'approval', count: 1 }])
  assert.deepEqual(tomariReportOf(facts({ state: 'yourTurn', asks: 'check' }))?.needs, [{ kind: 'check', count: 1 }])
})

test('what it made is counted from the app\'s record, hidden ones too, never named', () => {
  const r = tomariReportOf(facts({ made: { shown: 2, hidden: 1, more: true } }))!
  assert.deepEqual(r.outputs, { count: 3, more: true })
  assert.equal(tomariReportLine(r), '終わった・作ったもの3件以上')
  assert.equal(tomariReportLine(tomariReportOf(facts({ state: 'yourTurn', asks: 'question', cards: { waiting: 1 } }))!), 'あなたが要る・質問・カード1件')
})
