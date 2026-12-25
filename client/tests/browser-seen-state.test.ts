/**
 * What a site shows of a record's thing (shared/browser-seen-state.ts, shared/core/seen-on-site.ts): a declared choice read by
 * the app where the AI pointed, only when it is said of the thing with the record's number; else nothing to record.
 * Two unlike businesses go through by their declarations alone.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseTypeFile } from '../../shared/core/record-types'
import { pointPage } from '../shared/browser-point'
import { readSeen, seenItem, type Seen } from '../shared/browser-seen-state'

/** An application waiting for its approvers, a parcel on its way: nothing in the code knows either. */
const TYPES = {
  request: {
    field: 'site_state', key: 'R-2041', options: '[waiting, approved, returned]',
    words: '{ waiting: [承認待ち, 審査中], approved: [承認済み], returned: [差し戻し] }',
    said: [['承認待ち', 'waiting'], ['審査中', 'waiting'], ['承認済み', 'approved'], ['差し戻し', 'returned']], unknown: '保留',
  },
  parcel: {
    field: 'whereabouts', key: '4417-0093', options: '[moving, arrived]',
    words: '{ moving: [配送中, In transit], arrived: [お届け済み] }',
    said: [['配送中', 'moving'], ['Ｉｎ　ｔｒａｎｓｉｔ', 'moving'], ['お届け済み', 'arrived']], unknown: '持ち出し中',
  },
} as const

function itemOf(name: keyof typeof TYPES) {
  const t = TYPES[name]
  const r = parseTypeFile(name, `---
label: 見本
version: 1
storage: server
fields:
  title: { label: 件名, kind: text, source: file }
  no: { label: 番号, kind: text, source: server }
  url: { label: ページ, kind: text, source: server }
  looked_at: { label: 見た日時, kind: datetime, source: server, on_create: refuse }
  ${t.field}:
    label: サイトでの様子
    kind: choice
    source: server
    on_create: refuse
    options: ${t.options}
    seen_on_site: { key: no, page: url, at: looked_at, action: looked, words: ${t.words} }
states: [open]
actions:
  looked: { label: 見た, who: [ai], args: { ${t.field}: choice, looked_at: datetime } }
---
`)
  assert.ok(r.ok, JSON.stringify(r))
  const f = r.definition.fields[t.field]
  return seenItem(f, f.seenOnSite!)
}

/** `|` between places; a line beginning with `#` is a table's row. The AI points at line `at` (from 1) and all its words. */
function look(name: keyof typeof TYPES, drawn: string, at: number, opts: { truncated?: boolean; words?: string } = {}): Seen | null {
  const page = pointPage({ lines: drawn.split('\n').map(l => ({ row: l.startsWith('#'), places: l.replace(/^#/, '').split('|') })), truncated: opts.truncated === true })
  return readSeen(JSON.stringify({ answers: [{ item: 1, line: at, words: opts.words ?? page.lines[at - 1].text }] }), itemOf(name), page, TYPES[name].key)
}
const brief = (s: Seen | null) => (s?.kind === 'seen' ? s.value : s?.why ?? null)
const NAMES = Object.keys(TYPES) as Array<keyof typeof TYPES>

test('each declared word is read as its choice on the thing\'s own page, however the site draws it; the line is for the person', () => {
  for (const name of NAMES) {
    const { key, said } = TYPES[name]
    for (const [word, value] of said) {
      for (const [drawn, at] of [
        [`番号|${key}\n今の様子|${word}`, 2], [`番号: ${key}\n今の様子：${word}`, 2], [`#番号|${key}\n#今の様子|${word}`, 2], [`${key} の詳細\n【${word}】 12/24 10:12`, 2],
        [`いすの購入 ${key}|${word}`, 1], [`‹${key}›\n● ${word}`, 2],
      ] as const) assert.equal(brief(look(name, drawn, at)), value, `${name}: ${drawn}`)
      assert.equal(brief(look(name, `#番号|件名|様子\n#1-1|机|${said.at(-1)![0]}\n#${key}|いす|${word}`, 3, { words: word })), value, `${name}: a list`)
      assert.equal(brief(look(name, `#件名|番号|日|様子\n#いす|${key}|12/24|${word}`, 2, { words: word })), value, `${name}: a list whose number is not first`)
    }
    const seen = look(name, `番号|${key}\n今の様子|${said[0][0]}`, 2)
    assert.ok(seen?.kind === 'seen' && seen.line.startsWith('今の様子'))
  }
})

test('words that are no declared choice are never the nearest one: nothing to record, and the person is shown the line', () => {
  for (const name of NAMES) {
    const { key, said, unknown } = TYPES[name]
    const word = said[0][0]
    for (const state of [unknown, `未${word}`, `${word}ではありません`, `${word}（取り消し）`, `‹${word}›`]) {
      const got = look(name, `番号|${key}\n今の様子|${state}`, 2)
      assert.equal(brief(got), 'other-words', state)
      assert.ok(got?.kind === 'unsure' && got.line?.includes('今の様子'), state)
      assert.equal(brief(look(name, `#番号|件名|様子\n#${key}|いす|${state}`, 2)), 'other-words', `${state} (a list)`)
    }
  }
})

test('another thing\'s state is never taken for this one\'s', () => {
  for (const name of NAMES) {
    const { key, said } = TYPES[name]
    const [[a], ] = said
    const b = said.at(-1)![0]
    const cases: Array<[string, string, number, string, string?]> = [
      ['the number is not on the page', `番号|X-1\n今の様子|${a}`, 2, 'not-there'],
      ['the number is only a part of a longer one', `番号|${key}7\n今の様子|${a}`, 2, 'not-there'],
      ['the number is only within another', `番号|9${key}\n今の様子|${a}`, 2, 'not-there'],
      ['another row of the list', `#番号|件名|様子\n#1-1|机|${a}\n#${key}|いす|${b}`, 2, 'not-its-own', a],
      ['another row of a list of two columns', `#番号|様子\n#1-1|${a}\n#${key}|${b}`, 2, 'not-its-own', a],
      ['another number\'s line on a page that names this one', `関連 ${key}\n1-1|${a}`, 2, 'not-its-own'],
      ['another thing named with letters beside its state', `関連 ${key}\nXB-1机|${a}`, 2, 'not-its-own'],
      ['a state elsewhere, while the number\'s own row says something unknown', `#番号|件名|様子\n#${key}|いす|？\n今の様子|${a}`, 3, 'not-its-own'],
      ['a state elsewhere, while the number\'s row of four cells says something unknown', `#いす|${key}|12/24|？\n今の様子|${a}`, 2, 'not-its-own'],
      ['two choices side by side', `番号|${key}\n${b}|${a}`, 2, 'not-its-own'],
      ['two rows with the number', `#${key}|いす|${a}\n#${key}|いす|${b}`, 1, 'several', a],
      ['one row that says two things', `#${key}|${a}|${b}`, 1, 'other-words', a],
      ['one step of a route, with who and when', `番号|${key}\n課長|佐倉|${a}|12/24`, 2, 'not-its-own'],
      ['the page says two things', `番号|${key}\n今の様子|${a}\n課長|${b}`, 2, 'several'],
    ]
    for (const [what, drawn, at, why, words] of cases) assert.equal(brief(look(name, drawn, at, { words })), why, `${name}: ${what}`)
    // The steps beside it, each with who did it, take nothing from the thing's own.
    assert.equal(brief(look(name, `番号|${key}\n今の様子|${a}\n課長|佐倉|${b}|12/24`, 2)), said[0][1])
  }
})

test('a page cut short, a place not on the page and an answer off its form give nothing', () => {
  for (const name of NAMES) {
    const drawn = `番号|${TYPES[name].key}\n今の様子|${TYPES[name].said[0][0]}`
    assert.equal(brief(look(name, drawn, 2, { truncated: true })), 'cut-short')
    assert.equal(brief(look(name, drawn, 2, { words: TYPES[name].said.at(-1)![0] })), 'not-pointed')
    const page = pointPage({ lines: drawn.split('\n').map(l => ({ row: false, places: l.split('|') })), truncated: false })
    const read = (answer: string) => brief(readSeen(answer, itemOf(name), page, TYPES[name].key))
    assert.equal(read('{"answers":[{"item":1,"line":null}]}'), 'not-pointed')
    assert.equal(read('{"answers":[{"item":1,"line":2,"words":"x"},{"item":1,"line":1,"words":"x"}]}'), 'not-pointed')
    assert.equal(read(`{"state":"${TYPES[name].said[0][1]}"}`), null)
  }
})
