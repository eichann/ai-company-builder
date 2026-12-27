/**
 * The same input for many rows (README 「同じ入力を何件もする」, sample-browser/roster): what the kit tells an author holds in the
 * app. The sample is one the app's list takes, the numbers told are the app's, and the go-live list names the admin's choice
 * for the Skills that can go so, and for no other.
 */
import { strict as assert } from 'node:assert'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { BROWSER_REQUEST_LIST, BROWSER_REQUEST_PRESSES } from '../../shared/core/browser-request'
import { browserSendMarkable, parseBrowserSkillDeclaration } from '../../shared/core/browser-skill'
import { rowsWrittenBy } from '../../client/shared/own-rows'
import { goLiveList } from '../src/go-live'

const KIT = join(import.meta.dirname, '..')
const read = (...p: string[]) => readFileSync(join(KIT, ...p), 'utf8')
const ROSTER = read('sample-browser', 'roster', 'browser.yaml')

test('the sample goes as a table: one write a row, the person sends it, and every heading it asks for is a column', () => {
  const d = parseBrowserSkillDeclaration(ROSTER)
  assert.ok(d.ok)
  const [write, ...more] = d.declaration.writes
  assert.deepEqual([more.length, write.max, browserSendMarkable(write)], [0, 1, true])
  const [headings, ...rows] = read('sample-browser', 'roster', 'roster.sample.csv').trim().split('\n').map(l => l.split(','))
  assert.deepEqual(Object.values(write.bind!), headings)
  assert.ok(rows.length > BROWSER_REQUEST_LIST.firstDone && rows.every(r => r.length === headings.length))
})

test('the numbers the README tells are the app\'s', () => {
  const at = read('README.md').split('## 同じ入力を何件もする')[1].split('\n## ')[0]
  const { firstDone } = BROWSER_REQUEST_LIST
  assert.match(at, new RegExp(`最初の${firstDone}件を1件ずつ`))
  assert.match(at, new RegExp(`24件なら24回が${firstDone + 1}回`))
  assert.match(at, new RegExp(`1回に渡せるのは${firstDone + BROWSER_REQUEST_PRESSES.list.max}行まで`))
})

test('the sample\'s rows, pasted into the consultation, are the member\'s own; a row the AI changed, or gave a value they did not paste, is not', () => {
  const [headings, ...rows] = read('sample-browser', 'roster', 'roster.sample.csv').trim().split('\n').map(l => l.split(','))
  const pasted = [`この人たちを登録して\n${[headings, ...rows].map(r => r.join('\t')).join('\n')}`]
  assert.equal(rowsWrittenBy(rows, pasted).size, rows.length)
  assert.deepEqual([...rowsWrittenBy([[...rows[0].slice(0, 2), 'other@example.com', rows[0][3]], ...rows.slice(1)], pasted)].sort(), rows.slice(1).map((_, i) => i + 1))
  assert.equal(rowsWrittenBy(rows, [rows.map(r => r.slice(0, 3).join('\t')).join('\n')]).size, 0)
})

test('go-live names 「まとめて押せるようにする」 only for a Skill that can go as a table', () => {
  const plugin = read('sample-outside-request', 'sample-goods-apply@0.1.0', 'plugin.yaml')
  const real = ROSTER.replace('learners.acb-twin.test', 'learners.acme-corp.co.jp')
  const told = (text: string): boolean => {
    const r = goLiveList(plugin, [{ name: 'goods-apply-form', text }])
    assert.ok(r.ok, r.ok ? '' : r.problems.join())
    return r.items.some(i => i.who === 'オーナーか管理者' && /［前もって承認］.*「まとめて押せるようにする」/.test(i.what))
  }
  assert.equal(told(real), true)
  const but = (from: string, to: string) => { assert.ok(real.includes(from), from); return real.replace(from, to) }
  assert.equal(told(but('    confirm: person\n    button: 登録する\n', '')), false)
  assert.equal(told(but('max: 1', 'max: 2')), false)
  assert.equal(told(but('method: POST', 'method: DELETE')), false)
  assert.equal(told(real.replace(/bind: \{[^}]*\}/, m => m.replace('bind', 'show'))), false)
  assert.equal(told(`${real}  - { method: POST, path: /learners/courses, max: 1 }\n`), false)
})
