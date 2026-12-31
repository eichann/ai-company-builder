/**
 * What a site shows of a record's thing (shared/browser-seen-state.ts, shared/core/seen-on-site.ts): a declared choice read by
 * the app where the AI pointed, only when it stands under the declared heading and is of the thing with the record's number;
 * else nothing to record.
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
    state: '状態', number: '申請番号',
    said: [['承認待ち', 'waiting'], ['審査中', 'waiting'], ['承認済み', 'approved'], ['差し戻し', 'returned']], unknown: '保留',
  },
  parcel: {
    field: 'whereabouts', key: '4417-0093', options: '[moving, arrived]',
    words: '{ moving: [配送中, In transit], arrived: [お届け済み] }',
    state: '配達状況', number: 'お問い合わせ番号',
    said: [['配送中', 'moving'], ['Ｉｎ　ｔｒａｎｓｉｔ', 'moving'], ['お届け済み', 'arrived']], unknown: '持ち出し中',
  },
} as const

/** `numbered`: the declaration names the number's heading too. */
function seenOf(name: keyof typeof TYPES, numbered: boolean) {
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
    seen_on_site: { key: no, page: url, at: looked_at, action: looked, words: ${t.words}, state_heading: [${t.state}, 今の様子]${numbered ? `, key_heading: [${t.number}]` : ''} }
states: [open]
actions:
  looked: { label: 見た, who: [anyone, ai], args: { ${t.field}: choice, looked_at: datetime } }
---
`)
  assert.ok(r.ok, JSON.stringify(r))
  return r.definition.fields[t.field]
}

/**
 * `|` between places; a line beginning with `#` is a table's row. STATE, NO and KEY are the type's own headings and number.
 * The AI points at line `at` (from 1) and all its words. Read with and without the number's heading declared: both must agree
 * unless `numbered` says which.
 */
const NAMES = Object.keys(TYPES) as Array<keyof typeof TYPES>
const drawnFor = (name: keyof typeof TYPES, drawn: string) => drawn.replaceAll('STATE', TYPES[name].state).replaceAll('NO', TYPES[name].number).replaceAll('KEY', TYPES[name].key)
function look(name: keyof typeof TYPES, drawn: string, at: number, opts: { truncated?: boolean; words?: string; numbered?: boolean } = {}): Seen | null {
  const page = pointPage({ lines: drawnFor(name, drawn).split('\n').map(l => ({ row: l.startsWith('#'), places: l.replace(/^#/, '').split('|') })), truncated: opts.truncated === true })
  const read = (numbered: boolean) => readSeen(JSON.stringify({ answers: [{ item: 1, line: at, words: opts.words ?? page.lines[at - 1].text }] }), seenOf(name, numbered).seenOnSite!, page, TYPES[name].key)
  if (opts.numbered !== undefined) return read(opts.numbered)
  // The same answer; only with the heading is it said which one named the number.
  const [told, untold] = [read(true), read(false)]
  if (told?.kind === 'seen' && untold?.kind === 'seen') {
    assert.equal(untold.read.headings.number, null, drawn)
    assert.deepEqual({ ...untold, read: told.read }, told, drawn)
  } else assert.deepEqual(told, untold, drawn)
  return told
}
const brief = (s: Seen | null) => (s?.kind === 'seen' ? s.value : s?.why ?? null)
/** The same page of both businesses: `A` its first state, `B` its last, `?` one that is not declared. */
function each(cases: ReadonlyArray<readonly [what: string, drawn: string, at: number, expected: string, numbered?: boolean]>) {
  for (const name of NAMES) {
    const { said, unknown } = TYPES[name]
    const [a, b] = [said[0], said.at(-1)!]
    for (const [what, drawn, at, expected, numbered] of cases) {
      const filled = drawn.replaceAll('<A>', a[0]).replaceAll('<B>', b[0]).replaceAll('<?>', unknown)
      assert.equal(brief(look(name, filled, at, { numbered })), expected === 'A' ? a[1] : expected === 'B' ? b[1] : expected, `${name}: ${what}`)
    }
  }
}

test('each declared word is read beside its heading, however the site draws it; the line is for the person', () => {
  for (const name of NAMES) {
    for (const [word, value] of TYPES[name].said) {
      for (const [drawn, at] of [
        [`NO|KEY\nSTATE|${word}`, 2], [`#NO|KEY\n#STATE|${word}`, 2], [`NO|KEY\n■ STATE|【${word}】 12/24 10:12`, 2],
        [`NO|KEY|今の様子|${word}`, 1], [`NO|KEY\nSTATE|${word}|2026/12/24|‹履歴›`, 2],
        // Two headings with their values on one row, as many business sites draw an application.
        [`#STATE|${word}|申請日|2026/12/20\n#NO|KEY|申請者|佐倉`, 1], [`NO|KEY|申請者|佐倉\n申請日|2026/12/20|STATE|${word}`, 2], [`#NO|KEY|備考|\n#申請者|佐倉|STATE|${word}`, 2],
      ] as const) assert.equal(brief(look(name, drawn, at)), value, `${name}: ${drawn}`)
      assert.equal(brief(look(name, `NO: KEY\nSTATE：${word}`, 2, { numbered: true })), value, 'each heading and its value in one text')
      for (const [drawn, at] of [
        [`#‹NO›|件名 ▲|‹STATE› ▼\n#1-1|机|${TYPES[name].said.at(-1)![0]}\n#KEY|いす|${word}`, 3], [`#●|NO ↑↓|STATE▽\n#●|KEY|${word}`, 2],
        [`#NO|件名|STATE\n#1-1|机|${TYPES[name].said.at(-1)![0]}\n#KEY|いす|${word}`, 3], [`#件名|NO|日|STATE\n#いす|‹KEY›|12/24|${word}`, 2],
      ] as const) assert.equal(brief(look(name, drawn, at, { words: word })), value, `${name}: ${drawn}`)
    }
    const seen = look(name, `NO|KEY\nSTATE|${TYPES[name].said[0][0]}`, 2)
    assert.ok(seen?.kind === 'seen' && seen.line.startsWith(TYPES[name].state))
    assert.ok(seenItem(seenOf(name, false), seenOf(name, false).seenOnSite!).label.includes(TYPES[name].state))
  }
})

test('words that are no declared choice are never the nearest one: nothing to record, and the person is shown the line', () => {
  for (const name of NAMES) {
    const { said, unknown, state } = TYPES[name]
    const word = said[0][0]
    for (const now of [unknown, `未${word}`, `${word}ではありません`, `${word}（取り消し）`, `‹${word}›`]) {
      const got = look(name, `NO|KEY\nSTATE|${now}`, 2)
      assert.equal(brief(got), 'other-words', now)
      assert.ok(got?.kind === 'unsure' && got.line?.includes(state), now)
      assert.equal(brief(look(name, `#NO|件名|STATE\n#KEY|いす|${now}`, 2)), 'other-words', `${now} (a list)`)
    }
  }
})

test('one step\'s state is never the whole\'s: only what stands under the heading of the state counts', () => each([
  ['a step pointed at', 'NO|KEY\nSTATE|<A>|申請日|2026/12/20\n課長|<B>|2026/12/24 10:12', 3, 'not-its-own'],
  ['the whole pointed at, with the steps beside it', 'NO|KEY\nSTATE|<A>|申請日|2026/12/20\n課長|<B>|2026/12/24 10:12', 2, 'A'],
  ['a step pointed at while the whole says something unknown', 'NO|KEY\nSTATE|<?>\n課長|<B>', 3, 'other-words'],
  ['the whole says something unknown and another heading of it a declared one', 'NO|KEY\nSTATE|<?>\n今の様子|<B>', 3, 'other-words'],
  ['no heading of the state at all', 'NO|KEY\n課長|<B>', 2, 'not-its-own'],
  ['a badge without a heading', 'NO|KEY\n<B>', 2, 'not-its-own'],
  ['a badge beside the number', 'KEY|<B>', 1, 'not-its-own', false],
  ['a table of the steps under the same heading', 'NO|KEY\nSTATE|<A>\n#段|担当|STATE|日\n#課長|佐倉|<B>|12/24\n#部長|木村|<A>|', 2, 'A'],
  ['a step in that table', 'NO|KEY\nSTATE|<A>\n#段|担当|STATE|日\n#課長|佐倉|<B>|12/24\n#部長|木村|<A>|', 4, 'not-its-own'],
  ['the heading twice, saying two things', 'NO|KEY\nSTATE|<A>\nSTATE|<B>', 2, 'several'],
  ['all the steps drawn beside the heading', 'NO|KEY\nSTATE|<A>|確認|<B>', 2, 'several'],
  ['a badge on the number\'s line that says another', 'NO|KEY|件名|<B>\nSTATE|<A>', 2, 'several'],
  ['taken back right beside it', 'NO|KEY\nSTATE|<A>|取り消し', 2, 'not-its-own'],
  ['taken back where the heading stands again', 'NO|KEY\nSTATE|<A>\nSTATE|<A>|取り消し', 2, 'not-its-own'],
  ['when it was, beside it', 'NO|KEY\nSTATE|<A>|2026/12/24', 2, 'A'],
  ['the number before the heading', 'KEY|STATE|<A>', 1, 'A', false],
  ['the whole unknown in a row over a step\'s', '#NO|KEY|件名|いす\n#申請日|2026/12/20|STATE|<?>\n#課長|2026/12/24|<B>|佐倉\n今の様子|<A>', 4, 'other-words'],
  ['another heading\'s state: a word before it', 'NO|KEY\n前回|STATE|<A>', 2, 'not-its-own'],
  ['a comment that writes it like the heading, pointed at', 'NO|KEY\nSTATE|<A>\nSTATE：<A>', 3, 'not-its-own'],
  ['such a comment alone, the page\'s own state not readable', 'NO|KEY\nSTATE：<A>', 2, 'not-its-own'],
  ['such a comment alone on a page whose number has no heading declared', 'NO：KEY\nSTATE：<A>', 2, 'not-its-own', false],
  ['a comment that writes the number\'s heading too', 'NO|KEY\nNO：KEY\nSTATE：<A>', 3, 'not-its-own'],
  ['such a comment beside who wrote it', 'NO|KEY\nSTATE|<A>\n佐倉|STATE：<B>', 2, 'several'],
  ['such a comment, and the state in a table without the number', 'NO|KEY\n#申請日|STATE\n#2026/12/20|<A>\nSTATE：<B>', 4, 'not-its-own'],
  ['the only row of a table without the number says another', 'NO|KEY\nSTATE|<A>\n#申請日|STATE\n#2026/12/20|<B>', 2, 'several'],
  ['the only row of a table without the number says something unknown', 'NO|KEY\nSTATE|<A>\n#申請日|STATE\n#2026/12/20|<?>', 2, 'several'],
  ['the only row of a table without the number says the same', 'NO|KEY\nSTATE|<A>\n#申請日|STATE\n#2026/12/20|<A>', 2, 'A'],
  ['a comment that writes it like the heading', 'NO|KEY\nSTATE|<A>\nSTATE：<B>', 2, 'several'],
  ['a list: a step\'s column', '#NO|課長|STATE\n#KEY|<B>|<A>', 2, 'A'],
  ['a list: a step\'s column, the whole unknown', '#NO|課長|STATE\n#KEY|<B>|<?>', 2, 'other-words'],
  ['a list without the state\'s heading', '#NO|件名|課長\n#KEY|いす|<B>', 2, 'not-its-own'],
  ['a list whose heading stands twice', '#NO|STATE|今の様子\n#KEY|<A>|<B>', 2, 'several'],
]))

test('a word nobody declared on the thing\'s own row of a list is said, wherever the AI pointed or whether it did', () => {
  for (const name of NAMES) {
    const { said, unknown, state, key } = TYPES[name]
    const read = (drawn: string, line: number | null, opts: { truncated?: boolean; numbered?: boolean } = {}) => {
      const page = pointPage({ lines: drawnFor(name, drawn).split('\n').map(l => ({ row: l.startsWith('#'), places: l.replace(/^#/, '').split('|') })), truncated: opts.truncated === true })
      const answer = { item: 1, line, ...(line === null ? {} : { words: page.lines[line - 1].text }) }
      return brief(readSeen(JSON.stringify({ answers: [answer] }), seenOf(name, opts.numbered ?? true).seenOnSite!, page, key))
    }
    const list = `#NO|件名|STATE\n#1-1|机|${said[0][0]}\n#KEY|いす|${unknown}`
    for (const line of [null, 1, 2, 3]) {
      for (const numbered of [true, false]) assert.equal(read(list, line, { numbered }), 'other-words', `${state} ${line} ${numbered}`)
    }
    assert.equal(read(list, null, { truncated: true }), 'other-words', 'the row is there, whatever is missing')
    // No word of its own row: no state said, a declared one, another's row, and a row that only names it beside its own number.
    assert.equal(read(`#NO|件名|STATE\n#KEY|いす|`, null), 'not-pointed')
    assert.equal(read(`#NO|件名|STATE\n#1-1|机|${said[0][0]}\n#KEY|いす|`, 3), 'not-pointed', 'an empty cell pointed at')
    assert.equal(read(`#NO|件名|STATE\n#KEY|いす|${said[0][0]}`, null), 'not-pointed')
    assert.equal(read(`#NO|件名|STATE\n#1-1|机|${unknown}`, null), 'not-there')
    const other = key.replace(/\d(?=\D*$)/, d => String((Number(d) + 1) % 10))
    assert.equal(read(`#NO|前の番号|STATE\n#${other}|KEY|${unknown}`, null, { numbered: false }), 'not-pointed')
  }
})

test('another thing\'s state is never taken for this one\'s', () => {
  each([
    ['the number is not on the page', 'NO|X-1\nSTATE|<A>', 2, 'not-there'],
    ['only a part of a longer one', 'NO|KEY7\nSTATE|<A>', 2, 'not-there'],
    ['only a part of a longer one, before', 'NO|9KEY\nSTATE|<A>', 2, 'not-there'],
    ['a branch of it', 'NO|KEY/2\nSTATE|<A>', 2, 'not-there'],
    ['a branch of it with a dot', 'NO|KEY.1\nSTATE|<A>', 2, 'not-there'],
    ['a longer one behind a letter nobody sees', 'NO|KEY\u200b7\nSTATE|<A>', 2, 'not-there'],
    ['the sentence ends after it', 'NO|KEY\n件名|KEY. いす/机\nSTATE|<A>', 3, 'A'],
    ['another row of the list', '#NO|件名|STATE\n#1-1|机|<A>\n#KEY|いす|<B>', 2, 'not-its-own'],
    ['two rows with the number', '#NO|件名|STATE\n#KEY|いす|<A>\n#KEY|机|<B>', 2, 'several'],
    ['a filter above the list', 'STATE|<A>\n#NO|件名|STATE\n#KEY|いす|<B>', 1, 'not-its-own'],
    ['a table after the list', '#NO|件名|STATE\n#1-1|机|<A>\n#NO|件名|確認\n#KEY|いす|<B>', 4, 'not-its-own'],
    ['a list whose number has another heading', '#NO|前の番号|STATE\n#1-1|KEY|<A>', 2, 'not-its-own', true],
  ])
  for (const name of NAMES) {
    const word = TYPES[name].said[0][0]
    const other = TYPES[name].key.replace(/\d(?=\D*$)/, d => String((Number(d) + 1) % 10))
    for (const numbered of [true, false]) {
      const read = (drawn: string, at: number) => brief(look(name, drawn, at, { numbered }))
      assert.equal(read(`NO|${other}\nSTATE|${word}\n前回の申請|KEY`, 2), 'not-its-own', 'another\'s page that names this one')
      assert.equal(read(`NO|${other}\nSTATE|${word}\n前回の申請|‹KEY›`, 2), 'not-its-own', 'the same with a link')
      assert.equal(read(`NO|‹${other}›\nSTATE|${word}\n前回の申請|‹KEY›`, 2), 'not-its-own', 'both numbers with links')
      assert.equal(read(`NO|KEY\nSTATE|${word}\n前回の申請|‹${other}›`, 2), TYPES[name].said[0][1], 'its own page with a link to another')
      assert.equal(read(`#NO|前の番号|STATE\n#${other}|KEY|${word}`, 2), 'not-its-own', 'a list\'s row of another')
    }
    assert.equal(brief(look(name, `NO|KEY\nSTATE|${word}\n#番号|STATE\n#‹${other}›|${TYPES[name].said.at(-1)![0]}`, 2)), TYPES[name].said[0][1], 'a table whose only row is another\'s')
    // Its own page, where another number like it is written out: only the number's heading can tell.
    assert.equal(brief(look(name, `NO|KEY\nSTATE|${word}\n前回の申請|${other}`, 2, { numbered: true })), TYPES[name].said[0][1])
    assert.equal(brief(look(name, `NO|KEY\nSTATE|${word}\n前回の申請|${other}`, 2, { numbered: false })), 'not-its-own')
    assert.equal(brief(look(name, `題名 KEY\nSTATE|${word}`, 2, { numbered: true })), 'not-its-own', 'the declared heading is not there')
  }
})

test('a page cut short, a place not on the page and an answer off its form give nothing', () => {
  for (const name of NAMES) {
    const drawn = `NO|KEY\nSTATE|${TYPES[name].said[0][0]}`
    assert.equal(brief(look(name, drawn, 2, { truncated: true })), 'cut-short')
    assert.equal(brief(look(name, drawn, 2, { words: TYPES[name].said.at(-1)![0] })), 'not-pointed')
    const page = pointPage({ lines: drawnFor(name, drawn).split('\n').map(l => ({ row: false, places: l.split('|') })), truncated: false })
    const read = (answer: string) => brief(readSeen(answer, seenOf(name, true).seenOnSite!, page, TYPES[name].key))
    assert.equal(read('{"answers":[{"item":1,"line":null}]}'), 'not-pointed')
    assert.equal(read('{"answers":[{"item":1,"line":2,"words":"x"},{"item":1,"line":1,"words":"x"}]}'), 'not-pointed')
    assert.equal(read(`{"state":"${TYPES[name].said[0][1]}"}`), null)
  }
})
