// Folding groups of the 「AIへの相談」 list must never hide what the member is looking for or
// what waits for them: a bad stored value opens everything, 「あなたの番」 never folds, and a
// search shows its matches in every group.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseCollapsedGroups, shownCollapsedGroups, storedCollapsedGroups } from './conversationGroups'

test('an unreadable or foreign stored value folds nothing but 「AI が自動で進めた相談」', () => {
  for (const raw of [null, '', '{', '"done"', '{"done":true}', '[1, null, "nonsense"]']) {
    assert.deepEqual([...parseCollapsedGroups(raw)], ['automatic'], raw ?? 'null')
  }
  assert.deepEqual([...parseCollapsedGroups('["done","pinned"]')].sort(), ['automatic', 'done', 'pinned'])
})

test('「AI が自動で進めた相談」 is folded at first, also under a value an earlier version stored, and stays open once opened (FB #54)', () => {
  assert.ok(parseCollapsedGroups('[]').has('automatic'))
  const opened = storedCollapsedGroups(new Set(['done']))
  assert.deepEqual(opened, ['done', 'automatic:open'])
  assert.deepEqual([...parseCollapsedGroups(JSON.stringify(opened))], ['done'])
  const foldedAgain = storedCollapsedGroups(new Set(['automatic', 'done']))
  assert.deepEqual(foldedAgain, ['done'])
  assert.deepEqual([...parseCollapsedGroups(JSON.stringify(foldedAgain))].sort(), ['automatic', 'done'])
})

test('「あなたの番」 stays open even if the stored value says it was folded', () => {
  assert.deepEqual([...parseCollapsedGroups('["needs-you","open"]')].sort(), ['automatic', 'open'])
})

test('while searching every group is open, so a match in a folded group is shown', () => {
  const folded = parseCollapsedGroups('["open","done"]')
  assert.deepEqual([...shownCollapsedGroups(folded, '見積')], [])
  assert.deepEqual([...shownCollapsedGroups(folded, '  ')].sort(), ['automatic', 'done', 'open'])
})
