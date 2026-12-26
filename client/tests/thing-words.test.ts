import { test } from 'node:test'
import assert from 'node:assert/strict'
import { CORE_TYPE_FILES } from '../../shared/core/core-types'
import { parseTypeFile, type TypeDefinition } from '../../shared/core/record-types'
import { bundleWords, CALM, stateWord, thingKindOf, thingName } from '../shared/thing-words'
import { summaryView } from '../shared/record-views'
import { slashed } from '../../shared/testing/paths'

// 言葉の決まり 1.: no 「型」, no category word, no machine name on a member's screen.
const NEVER = ['タスク', 'やりとり', 'まとまり', '送るもの', '型']
function def(type: string): TypeDefinition {
  const r = parseTypeFile(type, CORE_TYPE_FILES[type])
  assert.ok(r.ok)
  return r.definition
}

test('every core type is named in members\' words, never its definition label, a category or its id', () => {
  for (const type of Object.keys(CORE_TYPE_FILES)) {
    const d = def(type)
    for (const state of [...d.states, null]) {
      const name = thingName({ type, typeLabel: d.label, implements: d.implements, state })
      assert.ok(!NEVER.includes(name), `${type}/${state}: ${name}`)
      assert.notEqual(name, type)
    }
  }
  assert.equal(thingName({ type: 'task' }), 'やること')
  assert.equal(thingName({ type: 'task', minutesCheck: true }), '議事録を確認する')
  assert.equal(thingName({ type: 'interaction', typeLabel: 'やりとり' }), '来た連絡')
  assert.equal(thingName({ type: 'meeting', typeLabel: '会議' }), '会議の記録')
})

test('a plugin\'s bundle type shows its own label; a type without one never shows its id', () => {
  assert.equal(thingKindOf({ type: 'deal', typeLabel: '案件', implements: ['bundle'] }), 'bundle')
  assert.equal(thingName({ type: 'deal', typeLabel: '案件', implements: ['bundle'] }), '案件')
  assert.equal(thingName({ type: 'x_custom_type', typeLabel: '' }), '記録')
})

test('a message to send reads by the way its type says it is sent, and names none when that is not known; then what was sent', () => {
  const type = def('outbound_message')
  const draft = (channel: string | null) => ({ id: 'outbound_message-0123456789abcdef', type: 'outbound_message', typeVersion: 5, title: 'x', summary: '', path: null, state: 'draft', fields: { channel }, version: 1, updatedAt: '2026-12-25T00:00:00.000Z' })
  // The page's heading and the row under its やること (`summaryView`), from the definition's own option label.
  assert.equal(summaryView(draft('email'), type).typeLabel, '送るメールの下書き')
  assert.equal(summaryView(draft('slack'), type).typeLabel, '送る Slack の下書き')
  // A way added later needs only its label in the declaration; one without a label is never named by its code.
  const more = { ...type, fields: { ...type.fields, channel: { ...type.fields.channel, optionLabels: { fax: 'ファクス' } } } }
  assert.equal(summaryView(draft('fax'), more).typeLabel, '送るファクスの下書き')
  for (const channel of ['slack', 'constructor', null]) assert.equal(summaryView(draft(channel), more).typeLabel, '送る文の下書き')
  assert.equal(thingName({ type: 'outbound_message', state: 'draft' }), '送る文の下書き')
  assert.equal(thingName({ type: 'outbound_message', state: 'sent' }), '送ったもの')
})

test('the same state word reads per type: a task in review is not an approval waiting', () => {
  assert.equal(stateWord('review', 'task'), '確かめてもらっている')
  assert.equal(stateWord('pending', 'approval'), '承認待ち')
  assert.equal(stateWord('cancelled', 'task'), 'アーカイブ済み')
  assert.equal(stateWord('read', 'meeting'), 'AI が読み終えた')
  // A state no one names is not shown at all, rather than as its machine name (staging 2026-11-29: a 案件 read 「open」).
  assert.equal(stateWord('custom_state', 'deal'), null)
  assert.equal(stateWord('open', 'deal'), '進めている')
  assert.equal(stateWord('open', 'deal', { open: '商談中' }), '商談中')
  assert.equal(stateWord('open', 'reply_request'), '返事をする')
  assert.equal(stateWord(null), null)
})

// Owner FB 2026-11-04: a 来た連絡's chip read 「unsure」. Every state of every core type is in members' words.
test('every state of every core type has a Japanese word: no raw state on a chip', () => {
  for (const type of Object.keys(CORE_TYPE_FILES)) {
    for (const state of def(type).states) {
      const word = stateWord(state, type)
      assert.ok(word && word !== state && !/[a-z_]/.test(word), `${type}/${state}: ${word}`)
    }
  }
  assert.equal(stateWord('unsure', 'interaction'), '確認待ち')
  assert.equal(stateWord('unclaimed', 'interaction'), '部署の番')
  assert.equal(stateWord('excluded', 'interaction'), 'やることにしなかった')
})

test('where bundles of several kinds mix, the kinds there are named, each once', () => {
  assert.equal(bundleWords(['案件', '案件']), '案件')
  assert.equal(bundleWords(['案件', 'プロジェクト']), '案件・プロジェクト')
  assert.equal(bundleWords([], '取り組み'), '取り組み')
})

test('search hits and cards carry the plain name and the per-type state', () => {
  const v = summaryView({ id: 'task-1', type: 'task', title: 't', summary: '', state: 'review', fields: {}, links: {}, version: 1, updatedAt: '' } as never, def('task'))
  assert.equal(v.typeLabel, 'やること')
  assert.equal(v.stateLabel, '確かめてもらっている')
})

test('a decision not confirmed yet is 「決めたことの案」 on every screen, apart from a confirmed one (decision version 6)', () => {
  assert.equal(thingName({ type: 'decision', state: 'unconfirmed' }), '決めたことの案')
  assert.equal(thingName({ type: 'decision', state: 'confirmed' }), '決めたこと')
  assert.equal(thingName({ type: 'decision', state: 'retracted' }), '決めたこと')
})

test('the empty やること says what will come there in the inbox\'s words (「動かすもの」, never 「押すもの」; 20番-8)', () => {
  assert.equal(CALM.emptyTasks, 'まだやることはありません。ここに、あなたが動かすものが並びます')
})

// 「自動の仕事」画面の言葉の正 (2026-12-23) §1: one name for work the AI does on a trigger, and one set of site levels —
// the names they replaced appear in no source a screen, a notice or the AI's words are made from (comments included, so
// the old name does not creep back by copy).
test('the retired automation names (定期の仕事, 時刻で動く手順, 入力・保存まで …) are gone from every source', async () => {
  const { readdirSync, readFileSync } = await import('node:fs')
  const { join, relative } = await import('node:path')
  const { RETIRED_AUTOMATION_NAMES } = await import('../shared/thing-words')
  const root = join(import.meta.dirname, '..', '..')
  const dirs = ['client/src', 'client/shared', 'client/electron', 'admin/src', 'shared', 'server/src', 'plugin-kit/src']
  // The list itself, and the start line older apps stored in consultations (still recognized as the app's).
  const KEEPS_OLD = new Set(['client/shared/thing-words.ts', 'client/shared/automatic-start.ts'])
  const found: string[] = []
  const walk = (dir: string): void => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name)
      if (e.isDirectory()) { if (e.name !== 'node_modules' && e.name !== 'dist') walk(p); continue }
      if (!/\.(ts|tsx|json)$/.test(e.name) || /\.test\.tsx?$/.test(e.name) || KEEPS_OLD.has(slashed(relative(root, p)))) continue
      const text = readFileSync(p, 'utf8')
      for (const name of RETIRED_AUTOMATION_NAMES) if (text.includes(name)) found.push(`${slashed(relative(root, p))}: ${name}`)
    }
  }
  for (const d of dirs) walk(join(root, d))
  assert.deepEqual(found, [])
})
