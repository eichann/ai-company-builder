/**
 * Whose turn a site's page says it is (shared/browser-seen-turn.ts): everyone the step that waits still waits for, that it is
 * nobody's, or unsure with its reason. Never a step that is done, passed over or to come, never another thing's table, never
 * a part of the people.
 * Two unlike businesses go through by their declarations alone.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { pointPage } from '../shared/browser-point'
import { readTurn, type Turn, type TurnOnSite } from '../shared/browser-seen-turn'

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

const declared = (name: Name, steps: Partial<NonNullable<TurnOnSite['steps']>> | null): TurnOnSite => {
  const t = TYPES[name]
  return steps ? { keyHeading: [t.number], who: [t.who], step: [t.step], steps: { state: [t.state], words: t.words, ...steps } } : { keyHeading: [t.number], who: [t.now], step: [t.step], none: [t.none] }
}
/**
 * `|` between places; a line beginning with `#` is a table's row. In capitals the type's own headings, numbers and words: NO,
 * KEY, OTHER, WHO, STATE, STEP, NOW, NONE; <W> waits, <D> done, <L> to come, <S> passed over, <R> sent back.
 */
function read(name: Name, drawn: string, how: Partial<NonNullable<TurnOnSite['steps']>> | null = {}, truncated = false): Turn {
  const t = TYPES[name]
  const w = t.words
  const filled = [['NOW', t.now], ['NONE', t.none], ['NO', t.number], ['KEY', t.key], ['OTHER', t.other], ['WHO', t.who], ['STATE', t.state], ['STEP', t.step],
    ['<W>', w.waiting[0]], ['<D>', w.done[0]], ['<L>', w.later[0]], ['<S>', w.skipped[0]], ['<R>', w.returned[0]]].reduce((s, [from, to]) => s.replaceAll(from, to), drawn)
  return readTurn(declared(name, how), pointPage({ lines: filled.split('\n').map(l => ({ row: l.startsWith('#'), places: l.replace(/^#/, '').split('|') })), truncated }), t.key)
}
const brief = (t: Turn) => (t.kind === 'turn' ? t.now.map(n => `${n.step ?? '-'} ${n.name}`).join(' + ') : t.kind === 'nobody' ? `nobody: ${t.why}` : t.why)
type Case = readonly [what: string, drawn: string, expected: string, how?: Partial<NonNullable<TurnOnSite['steps']>>]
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
  ['drawn from the last step up', table('3次|森下 葵|<L>', '2次|木村 直|<W>', '1次|佐倉 花|<D>'), '2次 木村 直'],
  ['ten steps are in the order of their numbers', table('10次|森下 葵|<L>', '9次|木村 直|<W>', '8次|佐倉 花|<D>'), '9次 木村 直'],
  ['a step passed over before and after', table('1次|佐倉 花|<S>', '2次|木村 直|<W>', '3次|森下 葵|<S>'), '2次 木村 直'],
  ['the rest passed over', table('1次|佐倉 花|<D>', '2次|木村 直|<S>'), 'nobody: finished'],
  ['the step is a number alone', table('1|佐倉 花|<D>', '2|木村 直|<W>'), '2 木村 直'],
  ['the names are links', table('1次|‹佐倉 花›|<D>', '2次|‹木村 直›|<W>'), '2次 木村 直'],
]))

test('every step with its people, for the person to look over beforehand; the skipped are left out', () => {
  for (const name of NAMES) {
    const t = read(name, table('3次|森下 葵|<L>', '2次|木村 直、佐倉 圭|<W>', '1次|佐倉 花|<S>', '0次|原 望|<D>'))
    assert.ok(t.kind === 'turn')
    assert.deepEqual(t.route, [{ name: '0次', people: ['原 望'] }, { name: '2次', people: ['木村 直', '佐倉 圭'] }, { name: '3次', people: ['森下 葵'] }])
    // A step to come whose people are not written: the turn is read, the whole route is not.
    const part = read(name, table('1次|佐倉 花|<W>', '2次||<L>'))
    assert.ok(part.kind === 'turn' && part.route === null)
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

test('two different steps that wait: only with the declaration and by their numbers is the first the turn', () => {
  const two = table('1次|佐倉 花|<D>', '2次|木村 直|<W>', '3次|森下 葵|<W>')
  each([
    ['nobody said which', two, 'several'],
    ['in order', two, '2次 木村 直', { inOrder: true }],
    ['in order, drawn from the last up', table('3次|森下 葵|<W>', '2次|木村 直|<W>', '1次|佐倉 花|<D>'), '2次 木村 直', { inOrder: true }],
    ['in order, but steps without a number', table('課長|佐倉 花|<W>', '部長|木村 直|<W>'), 'several', { inOrder: true }],
    ['in order, only the first row without one', table('起票|原 望|<D>', '1次|佐倉 花|<W>', '2次|木村 直|<W>'), '1次 佐倉 花', { inOrder: true }],
    ['the same from the last up', table('2次|木村 直|<W>', '1次|佐倉 花|<W>', '起票|原 望|<D>'), 'several', { inOrder: true }],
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
  ['the page is another thing\'s', `NO|OTHER\n前の物|KEY\n${HEAD}#1次|森下 葵|<W>`, 'not-its-own'],
  ['the page is of two', `NO|KEY\nNO|OTHER\n${HEAD}#1次|森下 葵|<W>`, 'not-its-own'],
  ['the page is of two, this one the nearer', `NO|OTHER\nNO|KEY\n${HEAD}#1次|森下 葵|<W>`, 'not-its-own'],
  ['its number only below', `${HEAD}#1次|森下 葵|<W>\nNO|KEY`, 'not-its-own'],
  ['its number without the heading', `KEY\n${HEAD}#1次|森下 葵|<W>`, 'not-its-own'],
  ['its number nowhere', `NO|OTHER\n${HEAD}#1次|森下 葵|<W>`, 'not-there'],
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
    ['a remark below it', `${table('1次|佐倉 花|<D>', '2次|木村 直|<W>')}\n#確かめました`, '2次 木村 直'],
  ])
  for (const name of NAMES) for (const how of [{}, null]) assert.equal(brief(read(name, table('1次|佐倉 花|<W>'), how, true)), 'cut-short')
})

test('a table whose steps have no heading of their own: each row is a step, without a name', () => {
  for (const name of NAMES) {
    const turn = { ...declared(name, {}), step: undefined }
    const t = TYPES[name]
    const page = (...rows: string[][]) => pointPage({ lines: [[t.number, t.key], [t.who, t.state], ...rows].map(places => ({ row: true, places })), truncated: false })
    const got = readTurn(turn, page(['佐倉 花', t.words.done[0]], ['木村 直', t.words.waiting[0]]), t.key)
    assert.ok(got.kind === 'turn')
    assert.deepEqual(got.now, [{ step: null, name: '木村 直' }])
    assert.equal(brief(readTurn(turn, page(['佐倉 花', t.words.waiting[0]], ['木村 直', t.words.waiting[0]]), t.key)), 'several')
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
  ['three people side by side: which are headings nobody can say', 'NO|KEY\nNOW|佐倉 花|木村 直', 'torn'],
  ['no heading', 'NO|KEY\n課長|佐倉 花', 'no-heading'],
  ['a remark that writes it like the heading', 'NO|KEY\nNOW：佐倉 花', 'no-heading'],
  ['such a remark against the page', 'NO|KEY\nNOW|佐倉 花\nNOW：木村 直', 'several'],
  ['each heading and value in one text', 'NO：KEY\nNOW：佐倉 花', '- 佐倉 花'],
  ['another thing\'s page', 'NO|OTHER\nNOW|佐倉 花\n前の物|KEY', 'not-its-own'],
  ['a page of two things', 'NO|KEY\nNO|OTHER\nNOW|佐倉 花', 'not-its-own'],
  ['its row of a list', '#NO|件名|NOW\n#OTHER|机|森下 葵\n#KEY|いす|佐倉 花', '- 佐倉 花'],
  ['its row, with the step', '#NO|STEP|NOW\n#KEY|3次|佐倉 花\n#OTHER|1次|森下 葵', '3次 佐倉 花'],
  ['its row, nobody', '#NO|件名|NOW\n#OTHER|机|森下 葵\n#KEY|いす|NONE', 'nobody: said-none'],
  ['its row, not written', '#NO|件名|NOW\n#OTHER|机|森下 葵\n#KEY|いす|', 'no-name'],
  ['two rows of it', '#NO|件名|NOW\n#KEY|机|森下 葵\n#KEY|いす|佐倉 花', 'several'],
  ['its number in another column', '#NO|前の物|NOW\n#OTHER|KEY|森下 葵', 'not-its-own'],
  ['two columns of it', '#NO|NOW|NOW\n#KEY|森下 葵|佐倉 花', 'several'],
], true))

test('how it was read is the same for two things on pages made alike, and holds no name and no number', () => {
  for (const name of NAMES) {
    const t = TYPES[name]
    const how = (drawn: string, steps: null | object = {}) => { const r = read(name, drawn, steps); assert.ok(r.kind !== 'unsure', brief(r)); return r.read }
    const steps = how(table('1次|佐倉 花|<W>'))
    assert.deepEqual(steps, { where: 'steps', headings: { turn: t.who, state: t.state, step: t.step, number: t.number }, layout: [t.step, t.who, t.state] })
    assert.deepEqual(how(table('1次|木村 直|<D>', '2次|森下 葵|<R>')), steps)
    assert.deepEqual(how('#NO|件名|NOW\n#KEY|いす|佐倉 花', null), { where: 'list', headings: { turn: t.now, state: null, step: null, number: t.number }, layout: [t.number, '件名', t.now] })
    assert.deepEqual(how('NO|KEY\nNOW|佐倉 花', null), { where: 'page', headings: { turn: t.now, state: null, step: null, number: t.number }, layout: ['text'] })
  }
})
