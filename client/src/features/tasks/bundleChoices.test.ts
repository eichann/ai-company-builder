import { test } from 'node:test'
import assert from 'node:assert/strict'
import { foundByNameHint, shownBundles } from './bundleChoices'

const b = (id: string, title: string) => ({ id, title, typeLabel: '案件' })

test('a name narrows the list and adds what the server found, each once; nothing typed shows the list alone', () => {
  const listed = [b('p1', 'Ａ社 導入'), b('p2', '社内の整理')]
  const found = [b('p1', 'Ａ社 導入'), b('d1', 'A社 研修')]
  assert.deepEqual(shownBundles(listed, ' a社', found).map(x => x.id), ['p1', 'd1'])
  assert.deepEqual(shownBundles(listed, '', found).map(x => x.id), ['p1', 'p2'])
})

test('kinds that are only found by name are said until something is typed', () => {
  assert.equal(foundByNameHint({ success: true, bundles: [], byName: ['案件'] }, ''), '案件は、名前で探すと出ます')
  assert.equal(foundByNameHint({ success: true, bundles: [], byName: ['案件'] }, 'A'), null)
  assert.equal(foundByNameHint({ success: true, bundles: [] }, ''), null)
})
