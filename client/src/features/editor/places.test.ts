// ← → over the middle's tabs (files-and-editor.md "Places, ← → …"): a tab that cannot come back (the inbox's card tab
// after a frame switch, Codex review of UX stage 5) is dropped from the history, the place shown kept.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { canGoBack, EMPTY_PLACES, forgetPlace, stepPlace, visitPlace, type PlaceHistory } from './places'

const visits = (...paths: string[]): PlaceHistory => paths.reduce((h, path) => visitPlace(h, { kind: 'file', path }), EMPTY_PLACES)
const paths = (h: PlaceHistory) => h.entries.map(e => e.path)

test('a forgotten tab is never reached again by ← or →, and the place shown stays the one shown', () => {
  const h = forgetPlace(visits('a.md', 'acb-view:inbox', 'b.md', 'acb-view:inbox', 'c.md'), 'acb-view:inbox')
  assert.deepEqual(paths(h), ['a.md', 'b.md', 'c.md'])
  assert.equal(h.entries[h.index].path, 'c.md')
  // README → card → README: one README is left, nothing to go back to.
  const one = forgetPlace(visits('README.md', 'acb-view:inbox', 'README.md'), 'acb-view:inbox')
  assert.deepEqual(paths(one), ['README.md'])
  assert.equal(canGoBack(one), false)
})

test('the forgotten tab shown now: the place before it is shown; the forward places stay', () => {
  const back = stepPlace(visits('a.md', 'acb-view:inbox', 'b.md'), -1)
  const h = forgetPlace(back, 'acb-view:inbox')
  assert.deepEqual(paths(h), ['a.md', 'b.md'])
  assert.equal(h.entries[h.index].path, 'a.md')
  assert.deepEqual(forgetPlace(visits('acb-view:inbox'), 'acb-view:inbox'), EMPTY_PLACES)
})
