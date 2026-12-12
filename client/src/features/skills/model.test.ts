import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chosenSkillOf, skillCommands, skillIdIn, skillLabels, type Skill } from './model'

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

const skill = (id: string, name: string, group: string, path: string): Skill =>
  ({ id, name, description: '', departmentId: id.split('-')[0], group, skillPath: path }) as Skill

// The Skill tab lists 全社 and the member's departments at once (§3-4): two of one name must be told apart by their place,
// and the chat's /command keeps the first (全社), which is the one typed /quote runs.
test('Skills sharing a name or a folder name carry their place; the slash command is the first one only', () => {
  const skills = [
    skill('c-全社-quote', '見積書', '全社', '/co/.claude/skills/quote'),
    skill('s-営業部-quote', '見積書', '営業部', '/co/営業部/.claude/skills/quote'),
    skill('s-営業部-memo', 'メモ', '営業部', '/co/営業部/.claude/skills/memo'),
    skill('d-開発部-notes', '議事録', '開発部', '/co/開発部/.claude/skills/memo'),
  ]
  const labels = skillLabels(skills)
  assert.equal(labels.get('c-全社-quote'), '見積書（全社）')
  assert.equal(labels.get('s-営業部-quote'), '見積書（営業部）')
  assert.equal(labels.get('s-営業部-memo'), 'メモ（営業部）')
  assert.equal(labels.get('d-開発部-notes'), '議事録（開発部）')
  assert.equal(skillLabels([skills[2]]).get('s-営業部-memo'), 'メモ')
  const commands = skillCommands(skills, [])
  assert.deepEqual(commands.map(c => [c.command, c.name]), [['quote', '見積書（全社）'], ['memo', 'メモ（営業部）']])
})

test('a Skill made in a place gets the id the list gives it there', () => {
  assert.equal(skillIdIn({ id: 'd-sales', folder: '営業部', name: '営業部' }, 'pricing'), 'd-sales-営業部-pricing')
  assert.equal(skillIdIn({ id: 'x', folder: '営業部/顧客A', name: '営業部 / 顧客A' }, 'p'), 'x-営業部-顧客a-p')
})


// Codex review P2: with 所属 unknown the wizard offered every department while the list read 全社 only, so a Skill made
// there showed nowhere and could not run. Both come from one answer: the list is 全社 plus every place it may be made in.
import { skillPlacesOf } from './model'

test('the Skill list holds every place a Skill may be made in, whatever 所属 says', () => {
  const sales = { id: 's', folder: '営業部', name: '営業部' }
  const ga = { id: 'g', folder: '総務', name: '総務' }
  const COMPANY = { id: '__company__', folder: '', name: '全社' }
  const asked = skillPlacesOf({ state: 'known', choices: [sales, ga] })
  assert.deepEqual(asked.create, { choices: [sales, ga] })
  assert.deepEqual(asked.list, [COMPANY, sales, ga])
  const home = skillPlacesOf({ state: 'known', choices: [sales, ga], home: sales })
  assert.deepEqual(home.create, { choices: [sales, ga], defaultFolder: '営業部' })
  assert.deepEqual(skillPlacesOf({ state: 'loading' }), { list: [COMPANY], create: { choices: [], waiting: true } })
  assert.deepEqual(skillPlacesOf({ state: 'company' }), { list: [COMPANY], create: { choices: [] } })
})
