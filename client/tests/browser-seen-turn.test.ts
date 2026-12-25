/**
 * Whose turn a site's page says it is (shared/browser-seen-turn.ts): everyone the step that waits still waits for, that it is
 * nobody's, or unsure with its reason. Never a step that is done, passed over or to come, never another thing's table, never
 * a part of the people. Only while the thing's own state says that it waits.
 * Two unlike businesses go through by their declarations alone.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { JSDOM } from 'jsdom'
import { BROWSER_POINT_SCRIPT, pointPage, readBrowserPageWords, type PointPage } from '../shared/browser-point'
import { readSeenAndTurn, type Turn, type TurnOnSite } from '../shared/browser-seen-turn'

/** An application going round its approvers, a manuscript its proofreaders: nothing in the code knows either. */
const TYPES = {
  application: {
    key: 'R-2041', other: 'R-2040', number: '申請番号', who: '承認者', state: '状況', step: '段', now: '現在の承認者', none: 'なし',
    words: { waiting: ['承認待ち'], done: ['承認済み', '申請'], later: ['未到達'], skipped: ['省略'], returned: ['差し戻し'] },
  },
  manuscript: {
    key: '88120417', other: '88120399', number: '原稿 No', who: '校閲担当', state: '進み具合', step: '回', now: 'いまの持ち主', none: '-',
    words: { waiting: ['確認中', 'In review'], done: ['校了'], later: ['これから'], skipped: ['不要'], returned: ['著者へ戻し'] },
  },
} as const
type Name = keyof typeof TYPES
const NAMES = Object.keys(TYPES) as Name[]

type How = Partial<NonNullable<TurnOnSite['steps']>>
const declared = (name: Name, steps: How | null): TurnOnSite => {
  const t = TYPES[name]
  const both = { keyHeading: [t.number], step: [t.step], while: ['open'], after: ['件名', '申請日', 'コメント', '前の物'] }
  return steps ? { ...both, who: [t.who], steps: { state: [t.state], words: t.words, ...steps } } : { ...both, who: [t.now], none: [t.none] }
}
/** The thing's own state on the same page. */
const SEEN = (name: Name) => ({ words: { open: ['回っています'], closed: ['終わりました'] }, stateHeading: ['全体の様子'], keyHeading: [TYPES[name].number] })
/** The AI points at the thing's own state, in its row of a list or beside the heading. */
function turnOn(name: Name, turn: TurnOnSite, page: PointPage): Turn | string {
  const says = (l: PointPage['lines'][number]) => /回っています|終わりました/.test(l.text)
  const at = Math.max(page.lines.findIndex(says), page.lines.findIndex(l => says(l) && l.text.includes(TYPES[name].key)))
  const both = readSeenAndTurn(JSON.stringify({ answers: [{ item: 1, line: at + 1, words: /回っています|終わりました/.exec(page.lines[at]?.text ?? '')?.[0] ?? '' }] }), SEEN(name), turn, page, TYPES[name].key)
  return both.turn ?? `state: ${both.state?.kind === 'seen' ? both.state.value : both.state?.why}`
}
/**
 * `|` between places; a line beginning with `#` is a table's row. In capitals the type's own headings, numbers and words: NO,
 * KEY, OTHER, WHO, STATE, STEP, NOW, NONE; <W> waits, <D> done, <L> to come, <S> passed over, <R> sent back; the thing's own
 * state is WHOLE, <O> while it waits for anybody. Where the page does not say it, it stands first.
 */
const fill = (name: Name, drawn: string) => {
  const t = TYPES[name]
  const w = t.words
  return [['WHOLE', '全体の様子'], ['<O>', '回っています'], ['NOW', t.now], ['NONE', t.none], ['NO', t.number], ['KEY', t.key], ['OTHER', t.other], ['WHO', t.who], ['STATE', t.state], ['STEP', t.step],
    ['<W>', w.waiting[0]], ['<D>', w.done[0]], ['<L>', w.later[0]], ['<S>', w.skipped[0]], ['<R>', w.returned[0]]].reduce((s, [from, to]) => s.replaceAll(from, to), drawn)
}
function read(name: Name, drawn: string, how: How | null = {}, truncated = false): Turn | string {
  const filled = fill(name, drawn.includes('WHOLE') ? drawn : `WHOLE|<O>\n${drawn}`)
  return turnOn(name, declared(name, how), pointPage({ lines: filled.split('\n').map(l => ({ row: l.startsWith('#'), places: l.replace(/^#/, '').split('|') })), truncated }))
}
const brief = (t: Turn | string) => (typeof t === 'string' ? t : t.kind === 'turn' ? t.now.map(n => `${n.step ?? '-'} ${n.name}`).join(' + ') : t.kind === 'nobody' ? `nobody: ${t.why}` : t.why)
type Case = readonly [what: string, drawn: string, expected: string, how?: How]
function each(cases: readonly Case[], field = false) {
  for (const name of NAMES) for (const [what, drawn, expected, how] of cases) assert.equal(brief(read(name, drawn, field ? null : how ?? {})), expected, `${name}: ${what}`)
}

const OWN = 'NO|KEY\n件名|机の購入\n'
const HEAD = '#STEP|WHO|STATE\n'
/** The thing's own page with the table of its steps. */
const table = (...rows: string[]) => `${OWN}${HEAD}${rows.map(r => `#${r}`).join('\n')}`

test('the turn moves from step to step to the last, and is then nobody\'s', () => each([
  ['the first', table('1次|佐倉 花|<W>', '2次|木村 直|<L>', '3次|森下 葵|<L>'), '1次 佐倉 花'],
  ['the second', table('1次|佐倉 花|<D> 2026/12/24', '2次|木村 直|<W>', '3次|森下 葵|<L>'), '2次 木村 直'],
  ['the third', table('1次|佐倉 花|<D>', '2次|木村 直|<D>', '3次|森下 葵|<W>'), '3次 森下 葵'],
  ['all done', table('1次|佐倉 花|<D>', '2次|木村 直|<D>', '3次|森下 葵|<D>'), 'nobody: finished'],
  ['steps to come say nothing', table('1次|佐倉 花|<D>', '2次|木村 直|<W>', '3次|森下 葵|'), '2次 木村 直'],
  ['drawn from the last step up', table('3次|森下 葵|<L>', '2次|木村 直|<W>', '1次|佐倉 花|<D>'), '2次 木村 直', { order: 'up' }],
  ['drawn from the last step up, and nobody said so', table('3次|森下 葵|<L>', '2次|木村 直|<W>', '1次|佐倉 花|<D>'), 'out-of-order'],
  ['a step passed over before and after', table('1次|佐倉 花|<S>', '2次|木村 直|<W>', '3次|森下 葵|<S>'), '2次 木村 直'],
  ['the rest passed over', table('1次|佐倉 花|<D>', '2次|木村 直|<S>'), 'nobody: finished'],
  ['the step is a number alone', table('1|佐倉 花|<D>', '2|木村 直|<W>'), '2 木村 直'],
  ['the names are links', table('1次|‹佐倉 花›|<D>', '2次|‹木村 直›|<W>'), '2次 木村 直'],
]))

test('every step with its people, for the person to look over beforehand; the skipped are left out', () => {
  for (const name of NAMES) {
    const t = read(name, table('3次|森下 葵|<L>', '2次|木村 直、佐倉 圭|<W>', '1次|佐倉 花|<S>', '0次|原 望|<D>'), { order: 'up' })
    assert.ok(typeof t !== 'string' && t.kind === 'turn')
    assert.deepEqual(t.route, [{ name: '0次', people: ['原 望'] }, { name: '2次', people: ['木村 直', '佐倉 圭'] }, { name: '3次', people: ['森下 葵'] }])
    // A step to come whose people are not written: the turn is read, the whole route is not.
    const part = read(name, table('1次|佐倉 花|<W>', '2次||<L>'))
    assert.ok(typeof part !== 'string' && part.kind === 'turn' && part.route === null)
  }
})

test('sent back is nobody\'s turn; another round of the steps is not guessed at', () => each([
  ['sent back', table('1次|佐倉 花|<D>', '2次|木村 直|<R>', '3次|森下 葵|<L>'), 'nobody: returned'],
  ['sent back at the last', table('1次|佐倉 花|<D>', '2次|木村 直|<R>'), 'nobody: returned'],
  ['sent back while another waits', table('1次|佐倉 花|<R>', '2次|木村 直|<W>'), 'several'],
  ['a second round below', table('1次|佐倉 花|<D>', '2次|木村 直|<R>', '1次|佐倉 花|<W>', '2次|木村 直|<L>'), 'several'],
  ['a second round within a step', table('1次|佐倉 花|<R>', '1次|佐倉 花|<W>'), 'several'],
  ['a second round of finished steps', table('1次|佐倉 花|<D>', '2次|木村 直|<D>', '1次|佐倉 花|<D>'), 'several'],
]))

test('several people in one step: everyone it still waits for, and what "done" takes is the declaration\'s', () => {
  const both = table('1次|佐倉 花|<D>', '2次|木村 直|<W>', '2次|佐倉 圭|<W>', '3次|森下 葵|<L>')
  const one = table('1次|佐倉 花|<D>', '2次|木村 直|<D>', '2次|佐倉 圭|<W>', '3次|森下 葵|<L>')
  const passed = table('1次|佐倉 花|<D>', '2次|木村 直|<D>', '2次|佐倉 圭|<W>', '3次|森下 葵|<W>')
  each([
    ['both wait', both, '2次 木村 直 + 2次 佐倉 圭'],
    ['both wait, any one is enough', both, '2次 木村 直 + 2次 佐倉 圭', { together: 'any' }],
    ['one done, all needed', one, '2次 佐倉 圭', { together: 'all' }],
    ['one done, nobody said what it takes', one, 'several'],
    ['one done and enough: the next step\'s', passed, '3次 森下 葵', { together: 'any' }],
    ['one done and enough, and nothing after waits yet', one, 'no-turn', { together: 'any' }],
    ['one done, all needed, yet the next waits too', passed, 'several', { together: 'all' }],
    ['in one cell', table('1次|佐倉 花、木村 直|<W>'), '1次 佐倉 花 + 1次 木村 直'],
    ['the same name twice stays two', table('1次|佐倉|<W>', '1次|佐倉|<W>'), '1次 佐倉 + 1次 佐倉'],
    ['the same family name', table('1次|佐倉 花|<W>', '1次|佐倉 圭|<W>'), '1次 佐倉 花 + 1次 佐倉 圭'],
    ['one of them not written', table('1次|佐倉 花|<W>', '1次||<W>'), 'no-name'],
  ])
})

test('two different steps that wait: only by the declaration is the first the turn, never by a number in a name', () => {
  const two = table('1次|佐倉 花|<D>', '2次|木村 直|<W>', '3次|森下 葵|<W>')
  each([
    ['nobody said which', two, 'several'],
    ['in order', two, '2次 木村 直', { allWait: true }],
    ['the table goes up', table('3次|森下 葵|<W>', '2次|木村 直|<W>', '1次|佐倉 花|<D>'), '2次 木村 直', { allWait: true, order: 'up' }],
    ['the table goes up, and nobody said so', table('3次|森下 葵|<W>', '2次|木村 直|<W>', '1次|佐倉 花|<D>'), 'out-of-order', { allWait: true }],
    ['steps named after a place, with a number in it', table('営業3課長|佐倉 花|<W>', '第1本部長|木村 直|<W>'), '営業3課長 佐倉 花', { allWait: true }],
    ['steps without a number', table('課長|佐倉 花|<D>', '部長|木村 直|<W>', '社長|森下 葵|<W>'), '部長 木村 直', { allWait: true }],
    ['steps in other numerals', table('一次|佐倉 花|<W>', '二次|木村 直|<W>'), '一次 佐倉 花', { allWait: true }],
  ])
})

test('steps that do not follow each other are not explained', () => each([
  ['done after the one that waits', table('課長|佐倉 花|<W>', '部長|木村 直|<D>'), 'out-of-order'],
  ['to come before the one that waits', table('課長|佐倉 花|<L>', '部長|木村 直|<W>'), 'out-of-order'],
  ['nothing said before the one that waits', table('1次|佐倉 花|', '2次|木村 直|<W>'), 'out-of-order'],
  ['done after one sent back', table('課長|佐倉 花|<R>', '部長|木村 直|<D>'), 'out-of-order'],
  ['none waits, and not all are done', table('1次|佐倉 花|<D>', '2次|木村 直|<L>'), 'no-turn'],
  ['nothing said of the last', table('1次|佐倉 花|<D>', '2次|木村 直|'), 'no-turn'],
  ['all passed over', table('1次|佐倉 花|<S>'), 'no-turn'],
  ['a word nobody declared', table('1次|佐倉 花|<D>', '2次|木村 直|<W>', '3次|森下 葵|保留'), 'other-words'],
  ['a declared word taken back', table('1次|佐倉 花|<W>（取り消し）'), 'other-words'],
  ['a step without its name', table('1次|佐倉 花|<D>', '|木村 直|<W>'), 'other-words'],
]))

test('whose turn is not written, or not all of them: never a part', () => each([
  ['empty', table('1次|佐倉 花|<D>', '2次||<W>'), 'no-name'],
  ['a dash', table('1次|-|<W>'), 'no-name'],
  ['a state in its place', table('1次|<W>|<W>'), 'no-name'],
  ['and others', table('1次|佐倉 花 ほか2名|<W>'), 'no-name'],
  ['and others after a mark', table('1次|佐倉 花、他1名|<W>'), 'no-name'],
  ['a mark with nobody after it', table('1次|佐倉 花、|<W>'), 'no-name'],
  // Not one person's name: handed on whole, so it is nobody's in the company.
  ['with a delegate', table('1次|佐倉 花（代理：森下 葵）|<W>'), '1次 佐倉 花(代理:森下 葵)'],
]))

test('another thing\'s table is never this one\'s', () => each([
  ['two tables', `${table('1次|佐倉 花|<W>')}\n関連\n${HEAD}#1次|森下 葵|<W>`, 'several'],
  ['two tables, this one\'s not drawn as a table', `${OWN}STEP|WHO|STATE\n1次|佐倉 花|<W>\n関連\n${HEAD}#1次|森下 葵|<W>`, 'several'],
  ['another number over it', `${OWN}関連 OTHER\n${HEAD}#1次|森下 葵|<W>`, 'not-its-own'],
  ['another number over it, in a link', `${OWN}‹OTHER›|いすの購入\n${HEAD}#1次|森下 葵|<W>`, 'not-its-own'],
  ['another number in it', table('1次|森下 葵|<W>', 'OTHER|森下 葵|<L>'), 'not-its-own'],
  ['the page is another thing\'s', `NO|OTHER\n前の物|KEY\n${HEAD}#1次|森下 葵|<W>`, 'state: not-its-own'],
  ['the page is another thing\'s, with this one in a list on it', `#NO|件名|WHOLE\n#KEY|机|<O>\nNO|OTHER\n${HEAD}#1次|森下 葵|<W>`, 'not-its-own'],
  ['the page is of both, with this one in a list on it', `#NO|件名|WHOLE\n#KEY|机|<O>\nNO|OTHER\nNO|KEY\n${HEAD}#1次|森下 葵|<W>`, 'not-its-own'],
  ['the page is of two', `NO|KEY\nNO|OTHER\n${HEAD}#1次|森下 葵|<W>`, 'state: not-its-own'],
  ['the page is of two, this one the nearer', `NO|OTHER\nNO|KEY\n${HEAD}#1次|森下 葵|<W>`, 'state: not-its-own'],
  ['its number only below', `${HEAD}#1次|森下 葵|<W>\nNO|KEY`, 'not-its-own'],
  ['its number without the heading', `KEY\n${HEAD}#1次|森下 葵|<W>`, 'state: not-its-own'],
  ['its number nowhere', `NO|OTHER\n${HEAD}#1次|森下 葵|<W>`, 'state: not-there'],
  ['a list of others below', `${table('1次|佐倉 花|<W>')}\n前の物\n#NO|件名\n#OTHER|いす`, '1次 佐倉 花'],
]))

test('a table that cannot be read whole says nothing, not even that all is done', () => {
  each([
    ['a cell over several rows', `${table('1次|佐倉 花|<D>')}\n2次|木村 直|<W>\n#佐倉 圭|<W>`, 'torn'],
    ['the same from the first row', `${OWN}${HEAD}1次|佐倉 花|<D>\n#木村 直|<W>`, 'torn'],
    ['a remark across it, more steps below', `${table('1次|佐倉 花|<D>')}\n#確かめました\n#2次|木村 直|<W>`, 'torn'],
    ['not drawn as a table', `${OWN}STEP|WHO|STATE\n1次|佐倉 花|<W>`, 'torn'],
    ['no rows', `${OWN}${HEAD}ほかに何もない`, 'torn'],
    ['two columns of people', `${OWN}#STEP|WHO|WHO|STATE\n#1次|佐倉 花|木村 直|<W>`, 'several'],
    ['no heading of the step', `${OWN}#WHO|STATE\n#佐倉 花|<W>`, 'no-heading'],
    ['no table', OWN.trim(), 'no-heading'],
    ['a row after done ones whose word nobody declared, fallen out', `${table('1次|佐倉 花|<D>')}\n2次|木村 直|確認する人\n#森下 葵|確認する人`, 'torn'],
    ['a remark nobody declared below it', `${table('1次|佐倉 花|<D>', '2次|木村 直|<W>')}\n#確かめました`, 'torn'],
    ['a declared heading below it', `${table('1次|佐倉 花|<D>', '2次|木村 直|<W>')}\n#コメント：確かめました`, '2次 木村 直'],
    ['a declared remark across it, more steps below', `${table('1次|佐倉 花|<D>')}\n#コメント：確かめました\n#2次|木村 直|<W>`, 'torn'],
  ])
  for (const name of NAMES) for (const how of [{}, null]) assert.equal(brief(read(name, table('1次|佐倉 花|<W>'), how, true)), 'state: cut-short')
})

test('a year is no number of another thing, however short the thing\'s own', () => {
  for (const name of NAMES) {
    const page = (day: string) => {
      const lines = fill(name, `WHOLE|<O>\nNO|2041\n申請日|${day}\n${HEAD}#1次|佐倉 花|<W>`).split('\n').map(l => ({ row: l.startsWith('#'), places: l.replace(/^#/, '').split('|') }))
      return pointPage({ lines, truncated: false })
    }
    const read = (day: string) => readSeenAndTurn('{"answers":[{"item":1,"line":1,"words":"回っています"}]}', SEEN(name), declared(name, {}), page(day), '2041').turn
    assert.equal(brief(read('2026年12月24日')!), '1次 佐倉 花')
    assert.equal(brief(read('2040')!), 'not-its-own')
  }
})

test('a table whose steps have no heading of their own: each row is a step, without a name', () => {
  for (const name of NAMES) {
    const turn = { ...declared(name, {}), step: undefined }
    const t = TYPES[name]
    const page = (...rows: string[][]) => pointPage({ lines: [['全体の様子', '回っています'], [t.number, t.key], [t.who, t.state], ...rows].map(places => ({ row: true, places })), truncated: false })
    const got = turnOn(name, turn, page(['佐倉 花', t.words.done[0]], ['木村 直', t.words.waiting[0]]))
    assert.ok(typeof got !== 'string' && got.kind === 'turn')
    assert.deepEqual(got.now, [{ step: null, name: '木村 直' }])
    assert.equal(brief(turnOn(name, turn, page(['佐倉 花', t.words.waiting[0]], ['木村 直', t.words.waiting[0]]))), 'several')
  }
})

test('a site that only says who has it now: beside its heading, or in the thing\'s own row of a list', () => each([
  ['on its page', 'NO|KEY\nNOW|佐倉 花', '- 佐倉 花'],
  ['with the step', 'NO|KEY\nSTEP|2次\n#NOW|佐倉 花|申請日|2026/12/20', '2次 佐倉 花'],
  ['two people', 'NO|KEY\nNOW|佐倉 花、木村 直', '- 佐倉 花 + - 木村 直'],
  ['nobody', 'NO|KEY\nNOW|NONE', 'nobody: said-none'],
  ['not written', '#NO|KEY\n#NOW|', 'no-name'],
  ['twice, two people', 'NO|KEY\nNOW|佐倉 花\nNOW|木村 直', 'several'],
  ['two steps', 'NO|KEY\nSTEP|1次\nSTEP|2次\nNOW|佐倉 花', 'several'],
  ['three people side by side, the second in a heading\'s place', 'NO|KEY\nNOW|佐倉 花|木村 直|森下 葵', 'torn'],
  ['people side by side in links', 'NO|KEY\nNOW|‹佐倉 花›|‹木村 直›', 'torn'],
  ['a second name on a line of its own', 'NO|KEY\nNOW|佐倉 花\n木村 直', 'torn'],
  ['a second name after a time', 'NO|KEY\nNOW|佐倉 花|2026/12/24\n2026/12/24\n木村 直', 'torn'],
  ['a second name under the row of another heading', 'NO|KEY\nNOW|佐倉 花|申請日|2026/12/20\n木村 直', 'torn'],
  ['a heading nobody declared beside it', 'NO|KEY\nNOW|佐倉 花|起票部署|総務', 'torn'],
  ['a declared heading beside it and below', 'NO|KEY\nNOW|佐倉 花|申請日|2026/12/20\nコメント', '- 佐倉 花'],
  ['nothing written, so the next heading moved up', 'NO|KEY\nNOW|申請日|件名|机', 'no-name'],
  ['below its heading', 'NO|KEY\nNOW\n佐倉 花\n件名|机', '- 佐倉 花'],
  ['two below its heading', 'NO|KEY\nNOW\n佐倉 花\n木村 直', 'torn'],
  ['two side by side below its heading', 'NO|KEY\nNOW\n佐倉 花|木村 直\n件名|机', 'torn'],
  ['nothing below its heading but the next', 'NO|KEY\nNOW\n申請日\n件名', 'no-name'],
  ['its heading in a value\'s place', 'NO|KEY\n前回|NOW|佐倉 花|件名', 'torn'],
  ['a list, and another table right below it', '#NO|件名|NOW\n#OTHER|机|森下 葵\n#番号|件名|作成者\n#KEY|いす|原 望\nNO|KEY', 'torn'],
  ['no heading', 'NO|KEY\n課長|佐倉 花', 'no-heading'],
  ['a remark that writes it like the heading', 'NO|KEY\nNOW：佐倉 花', 'no-heading'],
  ['such a remark against the page', 'NO|KEY\nNOW|佐倉 花\nNOW：木村 直', 'several'],
  ['each heading and value in one text', 'NO：KEY\nNOW：佐倉 花', '- 佐倉 花'],
  ['the same, and a second name below', 'NO：KEY\nNOW：佐倉 花\n木村 直', 'torn'],
  ['another thing\'s page', 'NO|OTHER\nNOW|佐倉 花\n前の物|KEY', 'state: not-its-own'],
  ['a page of two things', 'NO|KEY\nNO|OTHER\nNOW|佐倉 花', 'state: not-its-own'],
  ['its row of a list', '#NO|WHOLE|NOW\n#OTHER|<O>|森下 葵\n#KEY|<O>|佐倉 花', '- 佐倉 花'],
  ['its row, with the step', '#NO|STEP|NOW|WHOLE\n#KEY|3次|佐倉 花|<O>\n#OTHER|1次|森下 葵|<O>', '3次 佐倉 花'],
  ['its row, nobody', '#NO|WHOLE|NOW\n#OTHER|<O>|森下 葵\n#KEY|<O>|NONE', 'nobody: said-none'],
  ['its row, not written', '#NO|WHOLE|NOW\n#OTHER|<O>|森下 葵\n#KEY|<O>|', 'no-name'],
  ['two rows of it', 'NO|KEY\n#NO|件名|NOW\n#KEY|机|森下 葵\n#KEY|いす|佐倉 花', 'several'],
  ['its number in another column', 'NO|KEY\n#NO|前の物|NOW\n#OTHER|KEY|森下 葵', 'torn'],
  ['two columns of it', '#NO|NOW|NOW|WHOLE\n#KEY|森下 葵|佐倉 花|<O>', 'several'],
], true))

test('how it was read is the same for two things on pages made alike, and holds no name and no number', () => {
  for (const name of NAMES) {
    const t = TYPES[name]
    const how = (drawn: string, steps: null | object = {}) => { const r = read(name, drawn, steps); assert.ok(typeof r !== 'string' && r.kind !== 'unsure', brief(r)); return r.read }
    const steps = how(table('1次|佐倉 花|<W>'))
    assert.deepEqual(steps, { where: 'steps', headings: { turn: t.who, state: t.state, step: t.step, number: t.number }, layout: [t.step, t.who, t.state] })
    assert.deepEqual(how(table('1次|木村 直|<D>', '2次|森下 葵|<R>')), steps)
    assert.deepEqual(how('#NO|WHOLE|NOW\n#KEY|<O>|佐倉 花', null), { where: 'list', headings: { turn: t.now, state: null, step: null, number: t.number }, layout: [t.number, '全体の様子', t.now] })
    assert.deepEqual(how('NO|KEY\nNOW|佐倉 花', null), { where: 'page', headings: { turn: t.now, state: null, step: null, number: t.number }, layout: ['text'] })
  }
})

test('only while the thing\'s own state says that it waits; the lines it was read from come with it', () => {
  for (const name of NAMES) {
    // All is done, and the site leaves the last one standing there.
    assert.equal(brief(read(name, 'WHOLE|終わりました\nNO|KEY\nNOW|佐倉 花', null)), 'state: closed')
    assert.equal(brief(read(name, 'WHOLE|止まっています\nNO|KEY\nNOW|佐倉 花', null)), 'state: not-pointed')
    const at = (drawn: string, how: How | null) => { const t = read(name, drawn, how); return typeof t !== 'string' && t.kind === 'turn' ? t.at : null }
    assert.deepEqual(at('NO|KEY\nNOW\n佐倉 花', null), [2, 3])
    assert.deepEqual(at('#NO|WHOLE|NOW\n#OTHER|<O>|森下 葵\n#KEY|<O>|佐倉 花', null), [2])
    assert.deepEqual(at(table('1次|佐倉 花|<D>', '2次|木村 直|<W>', '2次|森下 葵|<W>'), {}), [5, 6])
  }
})

/**
 * The same through the page's own reader (BROWSER_POINT_SCRIPT), from HTML as sites write it. jsdom draws nothing: what stands
 * side by side says so by `data-y`, the line it is on; without it a block is a line of its own.
 */
function drawn(name: Name, html: string, how: How | null = null): string {
  const { window } = new JSDOM(`<!doctype html><style>a, span { display: inline }</style><body>${fill(name, html)}`, { runScripts: 'outside-only' })
  window.Range.prototype.getBoundingClientRect = function (this: Range) {
    const at = this.startContainer
    const y = Number((at.nodeType === 3 ? at.parentElement : at as Element)?.closest('[data-y]')?.getAttribute('data-y') ?? 0) * 20
    return { top: y, bottom: y === 0 ? 0 : y + 10, height: y === 0 ? 0 : 10 } as DOMRect
  }
  const words = readBrowserPageWords(window.eval(BROWSER_POINT_SCRIPT))
  assert.ok(words)
  return brief(turnOn(name, declared(name, how), pointPage(words)))
}
const side = (y: number, ...cells: string[]) => `<div style="display:flex">${cells.map(c => `<div data-y="${y}">${c}</div>`).join('')}</div>`
const TOP = side(1, 'WHOLE', '<O>') + side(2, 'NO', 'KEY')
const rows = (...r: string[]) => `<table>${r.map(l => `<tr>${l.split('|').map(c => `<td>${c}</td>`).join('')}</tr>`).join('')}</table>`

test('as sites draw a field: everyone or nothing', () => {
  for (const name of NAMES) for (const [what, html, expected] of [
    ['one person', side(3, 'NOW', '佐倉 花'), '- 佐倉 花'],
    ['one person, a link', side(3, 'NOW', '<a href="/a">佐倉 花</a>'), '- 佐倉 花'],
    ['a block for each', `<div style="display:flex"><div data-y="3">NOW</div><div><div data-y="3">佐倉 花</div><div data-y="4">木村 直</div></div></div>`, 'torn'],
    ['a line break', `<div style="display:flex"><div data-y="3">NOW</div><div><span data-y="3">佐倉 花</span><br><span data-y="4">ほか2名</span></div></div>`, 'torn'],
    ['links side by side', side(3, 'NOW', '<a href="/a">佐倉 花</a>', '<a href="/b">木村 直</a>'), 'torn'],
    ['four side by side', side(3, 'NOW', '佐倉 花', '木村 直', '森下 葵', '原 望'), 'torn'],
    ['a list of them', `<dl><dt>NOW</dt><dd><ul><li>佐倉 花</li><li>木村 直</li></ul></dd></dl>`, 'torn'],
    ['below its heading', `<dl><dt>NOW</dt><dd>佐倉 花</dd><dt>申請日</dt><dd>2026/12/20</dd></dl>`, '- 佐倉 花'],
    ['a table', rows('NOW|佐倉 花', '申請日|2026/12/20'), '- 佐倉 花'],
    ['a table, two headings a row', rows('NOW|佐倉 花|申請日|2026/12/20'), '- 佐倉 花'],
    // Not one person's name, so it is nobody's in the company.
    ['a table, a block for each', rows('NOW|<div>佐倉 花</div><div>木村 直</div>'), '- 佐倉 花 木村 直'],
    ['a table, and others', rows('NOW|<div>佐倉 花</div><div>ほか2名</div>'), 'no-name'],
    ['links in one line', side(3, 'NOW', '<a href="/a">佐倉 花</a>、<a href="/b">木村 直</a>'), '- 佐倉 花 + - 木村 直'],
  ] as const) assert.equal(drawn(name, TOP + html), expected, `${name}: ${what}`)
})

test('as sites draw a list or the steps: another table right below, a cell over two rows', () => {
  for (const name of NAMES) {
    const list = rows('NO|WHOLE|NOW', 'OTHER|<O>|森下 葵', 'KEY|<O>|佐倉 花')
    assert.equal(drawn(name, list), '- 佐倉 花')
    assert.equal(drawn(name, TOP + rows('NO|件名|NOW', 'OTHER|机|森下 葵') + rows('番号|件名|作成者', 'KEY|いす|原 望')), 'torn')
    const step = (...r: string[]) => TOP + rows('STEP|WHO|STATE', ...r)
    assert.equal(drawn(name, step('1次|佐倉 花|<D>', '2次|木村 直|<W>'), {}), '2次 木村 直')
    const over = (word: string) => `<table><tr><td>STEP</td><td>WHO</td><td>STATE</td></tr><tr><td>1次</td><td>佐倉 花</td><td><D></td></tr><tr><td rowspan="2">2次</td><td>木村 直</td><td>${word}</td></tr><tr><td>森下 葵</td><td>${word}</td></tr></table>`
    for (const word of ['<W>', '確認する人', '']) assert.equal(drawn(name, TOP + over(word), {}), 'torn', word)
  }
})
