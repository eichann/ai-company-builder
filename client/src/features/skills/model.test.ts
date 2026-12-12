import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chosenSkillOf } from './model'

// Two Skills of one name (全社 and a department's, or two departments'): run from the Skill tab, the request names which
// by its place, so the other never runs in its stead (plugins.md "The chosen Skill", design memo 2026-12-11 §3-4).
test('a Skill run from the Skill tab is named by its place inside the company folder; one outside it is not', () => {
  const root = '/Users/me/会社'
  assert.deepEqual(chosenSkillOf(`${root}/.claude/skills/quote`, root), { path: '.claude/skills/quote' })
  assert.deepEqual(chosenSkillOf(`${root}/営業部/.claude/skills/quote/`, `${root}/`), { path: '営業部/.claude/skills/quote' })
  // A Mac's decomposed spelling is sent as the composed one main compares.
  assert.deepEqual(chosenSkillOf(`${root}/営業部/案件A/.claude/skills/quote`.normalize('NFD'), root), { path: '営業部/案件A/.claude/skills/quote' })
  assert.equal(chosenSkillOf(`${root}2/.claude/skills/quote`, root), undefined)
  assert.equal(chosenSkillOf(`${root}/営業部/notes/quote`, root), undefined)
  assert.equal(chosenSkillOf(undefined, root), undefined)
})
