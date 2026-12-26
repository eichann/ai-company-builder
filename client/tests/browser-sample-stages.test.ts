/** The list of the sample's stages is held to what a run of it saw, both ways (browser-window-harness/sample-stages.ts). */
import test from 'node:test'
import assert from 'node:assert/strict'
import { SAMPLE_STAGES, stageProblems, stageTable, type Stage } from './browser-window-harness/sample-stages'

const STAGES: Stage[] = [{ id: 'a', what: '通る段' }, { id: 'b', what: 'まだの段', missing: { for: '部品' } }, { id: 'c', what: '入り口の無い段', missing: { for: '別の部品', noEntry: true } }]
const yes = { ok: true, saw: '' }
const no = { ok: false, saw: '2件' }

test('a stage that no longer works is a problem, and so is one that works by now and is still written as missing', () => {
  assert.deepEqual(stageProblems(STAGES, { a: yes, b: no }), [])
  assert.match(stageProblems(STAGES, { a: no, b: no }).join(), /^a: 通らなくなった（2件）$/)
  assert.match(stageProblems(STAGES, { a: yes, b: yes }).join(), /^b: もう通る/)
})

test('a stage nobody ran, one the list does not know, one said to have no way in and yet run, and a number used twice are problems', () => {
  assert.deepEqual(stageProblems(STAGES, {}).map(p => p[0]), ['a', 'b'])
  assert.match(stageProblems(STAGES, { a: yes, b: no, z: yes }).join(), /^z: /)
  assert.match(stageProblems(STAGES, { a: yes, b: no, c: no }).join(), /^c: 入り口が無い/)
  assert.match(stageProblems([...STAGES, { id: 'a', what: 'もう1つ' }], { a: yes, b: no }).join(), /^a: 同じ番号/)
})

test('the table says of a missing stage what it waits for, and never that it works; the whole stops at the first missing one', () => {
  const table = stageTable(SAMPLE_STAGES, Object.fromEntries(SAMPLE_STAGES.filter(s => !s.missing?.noEntry).map(s => [s.id, s.missing ? no : yes])))
  const rows = table.split('\n').filter(l => /^\| \d/.test(l))
  assert.equal(rows.length, SAMPLE_STAGES.length)
  for (const [i, s] of SAMPLE_STAGES.entries()) assert.equal(/\| 通る \|/.test(rows[i]), !s.missing, s.id)
  for (const s of SAMPLE_STAGES.filter(x => x.missing)) assert.ok(rows.find(r => r.startsWith(`| ${s.id} |`))!.includes(s.missing!.for))
  assert.match(table, /最初に止まる段＝1）/)
})
