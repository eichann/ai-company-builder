/**
 * Whose turn it is by the table of a thing's steps on its own page (shared/browser-seen-turn.ts, `steps`), read from HTML as
 * sites write it through the page's own reader: of two people in one step only the one who still waits, by the name that stands
 * there now; every step counted, one without people too; and `unsure` with its reason wherever the states do not add up.
 * Two unlike businesses go through by their declarations alone.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { pointPage } from '../shared/browser-point'
import { readTurnOfSteps, type StepsTurnOnSite, type Turn } from '../shared/browser-seen-turn'
import { readHtml } from './site-page'

/** Requests for goods, and a book's proofs: nothing in the code knows either. The second one's states are pictures alone. */
const icon = (alt: string) => `<img src="/i.png" alt="${alt}">`
const SITES = {
  goods: {
    KEY: 'R-2041', NUMBER: '受付番号', NO: '番号', STEP: '段', WHO: '承認する人', STATE: '状況', NOTE: 'ひとこと',
    WAITS: '承認待ち', DONE: '承認済み', BACK: '差し戻し', PASSED: '省略', S1: '課長', S2: '部長', S3: '経理',
    P1: '佐倉　花（課長,購買担当）', P2: '森下　葵（部長）', P3: '柏木　みのり（部長、技術本部東日本第二設計室の室長）', P4: '林　ゆう（担当）', ALL: '全員', ANY: 'だれか1人',
  },
  proofs: {
    KEY: '88120417', NUMBER: '原稿 No', NO: '順', STEP: '工程', WHO: '校正者', STATE: '印', NOTE: 'メモ',
    WAITS: icon('作業中'), DONE: icon('済'), BACK: '<span title="戻し"><svg></svg></span>', PASSED: icon('なし'), S1: '初校', S2: '再校', S3: '念校',
    P1: 'Ann Lee', P2: '木村 直', P3: '小田 実', P4: '原 ひろ', ALL: icon('みんな'), ANY: icon('早い者'),
  },
} as const
type Site = keyof typeof SITES
const NAMES = Object.keys(SITES) as Site[]
const TURNS: Record<Site, StepsTurnOnSite> = {
  goods: { keyHeading: ['受付番号'], while: ['open'], step: ['段'], who: ['承認する人'], number: ['番号'], state: ['状況'], says: { waiting: ['承認待ち'], done: ['承認済み'], skipped: ['省略'], returned: ['差し戻し'] }, empty: 'later', latest: 'bottom', how: { words: { all: ['全員'], any: ['だれか1人'] } } },
  proofs: { keyHeading: ['原稿 No'], while: ['open'], step: ['工程'], who: ['校正者'], number: ['順'], state: ['印'], says: { waiting: ['作業中'], done: ['済'], skipped: ['なし'], returned: ['戻し'] }, empty: 'later', latest: 'bottom', how: { words: { all: ['みんな'], any: ['早い者'] } } },
}
const fill = (site: Site, html: string) => Object.entries(SITES[site]).sort(([a], [b]) => b.length - a.length).reduce((s, [from, to]) => s.replaceAll(from, to), html)
const tr = (r: string) => `<tr>${r.split('|').map(c => {
  const [, th, text, down, across] = /^(!?)(.*?)(?:~(\d+))?(?:>(\d+))?$/.exec(c)!
  return `<${th ? 'th' : 'td'}${down ? ` rowspan="${down}"` : ''}${across ? ` colspan="${across}"` : ''}>${text}</${th ? 'th' : 'td'}>`
}).join('')}</tr>`
const table = (...rows: string[]) => `<table>${rows.map(tr).join('')}</table>`
const HEAD = '!NO|!STEP|!WHO|!STATE|!NOTE'
const OWN_GOODS = '<table><tr><th>受付番号</th><td>R-2041</td></tr></table>'
const OWN = '<table><tr><th>NUMBER</th><td>KEY</td></tr></table>'

function read(site: Site, html: string, turn: Partial<StepsTurnOnSite> = {}, over: readonly string[] = []): Turn {
  const words = readHtml(fill(site, html))
  assert.ok(words)
  return readTurnOfSteps({ ...TURNS[site], ...turn }, over, pointPage(words), SITES[site].KEY)
}
/** Names without their titles, spaces as one; the steps' names as they stand. */
const brief = (t: Turn) => (t.kind === 'turn' ? `${t.now.map(n => `${n.number} ${n.step}: ${n.people?.join(' + ')}`).join(' / ')} of ${t.route?.map(s => `${s.number} ${s.step}`).join(' ')}` : `${t.kind}: ${t.why}`)
const NAME: Record<Site, Record<string, string>> = { goods: { P1: '佐倉 花', P2: '森下 葵', P3: '柏木 みのり', P4: '林 ゆう' }, proofs: { P1: 'Ann Lee', P2: '木村 直', P3: '小田 実', P4: '原 ひろ' } }
type Case = readonly [what: string, html: string, expected: string, turn?: Partial<StepsTurnOnSite>]
function each(cases: readonly Case[]) {
  for (const site of NAMES) for (const [what, html, expected, turn] of cases) {
    const want = Object.entries({ ...SITES[site], ...NAME[site] }).filter(([k]) => /^[SP]\d$/.test(k)).reduce((s, [from, to]) => s.replaceAll(from, to), expected)
    assert.equal(brief(read(site, OWN + html, turn)), want, `${site}: ${what}`)
  }
}

const TWO = (first: string, second: string, note = '') => table(HEAD, '1|S1|P1|DONE|', `2~2|S2 ALL~2|P2|${first}|${note}`, `P3|${second}|`, '3|S3|P4||')
const ALL_STEPS = 'of 1 S1 2 S2 3 S3'

test('of two people in one step, only those who still wait, by the name that stands there now', () => each([
  ['both wait', TWO('WAITS', 'WAITS'), `2 S2: P2 + P3 ${ALL_STEPS}`],
  ['the first is done', TWO('DONE', 'WAITS'), `2 S2: P3 ${ALL_STEPS}`],
  ['the second is done', TWO('WAITS', 'DONE'), `2 S2: P2 ${ALL_STEPS}`],
  ['another person stands there now', TWO('DONE', 'WAITS').replace('P3', 'P4'), `2 S2: P4 ${ALL_STEPS}`],
  ['one of them has a state nobody declared', TWO('?', 'WAITS'), 'unsure: other-words'],
  ['one of them has two', TWO('WAITS DONE', 'WAITS'), 'unsure: other-words'],
  ['something beside the state that is not given', TWO('DONE', 'WAITS<button>開く</button>'), 'unsure: other-words'],
  ['one of them has no name', TWO('WAITS', 'WAITS').replace('P3', ''), 'unsure: no-name'],
  ['only when it was, and no state', TWO('2026/12/24 10:15', 'WAITS'), 'unsure: other-words'],
  ['when it was, below the state', TWO('DONE<div>2026/12/24 10:15</div>', 'WAITS'), `2 S2: P3 ${ALL_STEPS}`],
  ['both in one cell with one state: who is done is not told', table(HEAD, '1|S1|P1|DONE|', '2|S2|<div>P2</div><div>P3</div>|WAITS|', '3|S3|P4||'), 'unsure: several'],
  ['one state over the two of them', table(HEAD, '1~2|S1~2|P1|WAITS~2|', 'P2|'), 'unsure: several'],
  ['the same person twice, done and not', table(HEAD, '1~2|S1~2|P1|DONE|', 'P1|WAITS|'), 'unsure: several'],
  ['another person in the brackets', TWO('DONE', 'WAITS').replace('P3', 'P3（代理：高梨）'), 'unsure: no-name'],
  ['more people, in brackets', TWO('DONE', 'WAITS').replace('P3', 'P3（+2）'), 'unsure: no-name'],
  ['more people than are written', TWO('DONE', 'WAITS').replace('P3', 'P3 ほか2名'), 'unsure: no-name'],
  ['anyone was enough, and one is done: the next step waits', table(HEAD, '1~2|S1 ANY~2|P1|DONE|', 'P2|WAITS|', '2|S2|P3|WAITS|'), '2 S2: P3 of 1 S1 2 S2'],
]))

test('names, times and changes in the remarks are never read, and a remark hides no step', () => each([
  ['many lines of another', TWO('DONE', 'WAITS', '<div>P4 2026/12/24 10:15</div><div>WHO: P1 → P2</div>'), `2 S2: P3 ${ALL_STEPS}`],
  ['a remark goes on in rows of its own', table(HEAD, '1|S1|P1|DONE|P4', '||||P3 WAITS', '2|S2|P2|WAITS|'), '2 S2: P2 of 1 S1 2 S2'],
  ['from side to side between two steps', table(HEAD, '1|S1|P1|DONE|', 'P4 2026/12/24 WAITS>5', '2|S2|P2|WAITS|'), '2 S2: P2 of 1 S1 2 S2'],
  ['a merged cell within a step may be another person', table('!NO|!STEP|!WHO|!STATE', '1~2|S1~2|P1|WAITS', 'P2 WAITS>2'), 'unsure: other-words'],
  ['more people behind a row', table(HEAD, '1|S1|P1|WAITS|', 'ほか1名を表示>5'), 'unsure: torn'],
  ['a row with something not given', table(HEAD, '1|S1|P1|WAITS|', '<button>表示</button>>5'), 'unsure: torn'],
  ['the remark has a button', TWO('DONE', 'WAITS', '<button>開く</button>'), `2 S2: P3 ${ALL_STEPS}`],
  ['a button to change who it is, beside the step', TWO('DONE', 'WAITS').replace('ALL', 'ALL <button>担当の変更</button>'), `2 S2: P3 ${ALL_STEPS}`],
  ['a way back to the list right below', `${TWO('DONE', 'WAITS')}<a href="/list">一覧へ戻る</a>`, `2 S2: P3 ${ALL_STEPS}`],
]))

test('a step is counted from the first, one without people too, and its name may come again later', () => each([
  ['nobody in the one before', table(HEAD, '1|S1|P1|DONE|', '2|S2|||', '3|S3|P4|WAITS|'), `3 S3: P4 ${ALL_STEPS}`],
  ['passed over', table(HEAD, '1|S1|P1|DONE|', '2|S2|P2|PASSED|', '3|S3|P4|WAITS|'), `3 S3: P4 ${ALL_STEPS}`],
  ['a mark beside the number of now', table(HEAD, '1|S1|P1|DONE|', '▶ 2|S2|P2|WAITS|'), '2 S2: P2 of 1 S1 2 S2'],
  ['its first time', table(HEAD, '1|S1|P1|WAITS|', '2|S2|P2||', '3|S1|P3||'), '1 S1: P1 of 1 S1 2 S2 3 S1'],
  ['its second time', table(HEAD, '1|S1|P1|DONE|', '2|S2|P2|DONE|', '3|S1|P3|WAITS|'), '3 S1: P3 of 1 S1 2 S2 3 S1'],
  ['one name for all, each with its number', table(HEAD, '1|S1|P1|DONE|', '2|S1|P2|WAITS|', '3|S1|P3||'), '2 S1: P2 of 1 S1 2 S1 3 S1'],
  ['a number is left out', table(HEAD, '1|S1|P1|DONE|', '3|S3|P4|WAITS|'), 'unsure: torn'],
]))

test('where nothing on the page joins the rows of one name, the declaration does, or they are steps of their own', () => {
  const rows = table('!STEP|!WHO|!STATE', 'S1|P1|DONE', 'S2|P2|DONE', 'S2|P3|WAITS', 'S3|P4|')
  each([
    ['declared one step', rows, `2 S2: P3 ${ALL_STEPS}`, { number: undefined, sameName: 'one_step' }],
    ['not declared', rows, '3 S2: P3 of 1 S1 2 S2 3 S2 4 S3', { number: undefined }],
    ['both wait, not declared', rows.replace('P2|DONE', '').replace(tr('S2|P2|DONE'), tr('S2|P2|WAITS')), 'unsure: several', { number: undefined }],
  ])
})

test('sent back and sent again: only the table of now', () => {
  const before = table(HEAD, '1|S1|P1|DONE|', '2|S2|P2|BACK|')
  const now = table(HEAD, '1|S1|P1|DONE|', '2|S2|P3|WAITS|')
  each([
    ['the earlier one above', before + now, '2 S2: P3 of 1 S1 2 S2'],
    ['the earlier one below', now + before, '2 S2: P3 of 1 S1 2 S2', { latest: 'top' }],
    ['which is of now is not declared', before + now, 'unsure: several', { latest: undefined }],
    ['one table alone', now, '2 S2: P3 of 1 S1 2 S2', { latest: undefined }],
    ['the one of now cannot be laid out: never the earlier one', now + `<table>${tr(HEAD)}<tr><td rowspan="2">1</td><td colspan="2">S1</td></tr><tr><td colspan="9">P1</td></tr></table>`, 'unsure: torn'],
    ['it was sent back', before, 'nobody: returned'],
  ])
})

test('states that do not add up are never a turn, and nobody\'s turn is said only when every step is over', () => each([
  ['all are done', table(HEAD, '1|S1|P1|DONE|', '2|S2|P2|DONE|'), 'nobody: finished'],
  ['nobody is chosen for the last yet', table(HEAD, '1|S1|P1|DONE|', '2|S2|||'), 'unsure: no-turn'],
  ['done, and the next has not begun', table(HEAD, '1|S1|P1|DONE|', '2|S2|P2||'), 'unsure: no-turn'],
  ['two steps wait', table(HEAD, '1|S1|P1|WAITS|', '2|S2|P2|WAITS|'), 'unsure: several'],
  ['one before it is not done', table(HEAD, '1|S1|P1||', '2|S2|P2|WAITS|'), 'unsure: out-of-order'],
  ['one after it is done', table(HEAD, '1|S1|P1|WAITS|', '2|S2|P2|DONE|'), 'unsure: out-of-order'],
  ['one of its people has no state', TWO('', 'WAITS'), 'unsure: out-of-order'],
  ['an empty state, where nothing says what that is', TWO('DONE', 'WAITS'), 'unsure: other-words', { empty: undefined }],
  ['a picture without words is not an empty state', TWO('DONE', 'WAITS').replace('P4</td><td></td>', 'P4</td><td><svg></svg></td>'), 'unsure: other-words'],
  ['nor is one the page\'s style draws', TWO('DONE', 'WAITS').replace('P4</td><td></td>', 'P4</td><td><i style="background-image: url(/x.png)"></i></td>'), 'unsure: other-words'],
  ['one after it was sent back', table(HEAD, '1|S1|P1|WAITS|', '2|S2|P2|BACK|'), 'unsure: out-of-order'],
  ['a person and the state in one cell', table(HEAD, '1|S1|P1|WAITS|', '2|S2|P2 WAITS>2|'), 'unsure: other-words'],
  ['nobody in the one that waits', table(HEAD, '1|S1||WAITS|'), 'unsure: no-name'],
  ['no such table', table('!NO|!STEP|!WHO', '1|S1|P1'), 'unsure: no-heading'],
]))

test('only the thing\'s own page tells it', () => {
  for (const site of NAMES) assert.equal(brief(read(site, `<table><tr><th>NUMBER</th><td>X-1</td></tr></table>${TWO('DONE', 'WAITS')}`)), 'unsure: not-its-own')
})

test('another thing\'s table on the page, named by its number anywhere: unsure', () => {
  const other = table(HEAD, '1|S1|P1|DONE|', '2|S2|P4|WAITS|')
  each([
    ['a heading above it', `${TWO('DONE', 'WAITS')}<h3>前回 NUMBER R-1050</h3>${other}`, 'unsure: not-its-own'],
    ['in brackets', `${TWO('DONE', 'WAITS')}<h3>前回（NUMBER: R-1050）</h3>${other}`, 'unsure: not-its-own'],
    ['a dl', `${TWO('DONE', 'WAITS')}<dl><dt>NUMBER</dt><dd>R-1050</dd></dl>${other}`, 'unsure: not-its-own'],
    ['a list of others', `${TWO('DONE', 'WAITS')}${table('!NUMBER|!件名', 'R-1050|前回')}${other}`, 'unsure: not-its-own'],
    ['a longer number that begins alike', `${TWO('DONE', 'WAITS')}<h3>NUMBER KEY-2</h3>${other}`, 'unsure: not-its-own'],
    ['its own number again', `${other}<h3>今回（NUMBER: KEY）</h3>${TWO('DONE', 'WAITS')}`, `2 S2: P3 ${ALL_STEPS}`],
    ['another kind of number', `<p>購買NUMBER PUR-1</p>${TWO('DONE', 'WAITS')}`, `2 S2: P3 ${ALL_STEPS}`],
  ])
})

test('one of several tables is another place than the only one', () => {
  const now = TWO('DONE', 'WAITS'), of = (html: string) => { const t = read('goods', OWN + html); assert.ok(t.kind === 'turn'); return t.read }
  assert.deepEqual(of(now), of(TWO('WAITS', 'WAITS')))
  assert.notDeepEqual(of(now), of(now + now))
})

test('the page says that the thing waits no more, though a list said so a moment before: unsure', () => {
  const now = TWO('DONE', 'WAITS'), of = (html: string) => brief(read('goods', html + now, {}, ['取り下げ', '承認済み']))
  const own = (state: string) => `<table><tr><th>受付番号</th><td>R-2041</td></tr><tr><th>様子</th><td>${state}</td></tr></table>`
  for (const html of [own('取り下げ'), `${OWN_GOODS}<p>取り下げ</p>`, `${OWN_GOODS}<p>様子：取り下げ</p>`]) assert.equal(of(html), 'unsure: several', html)
  // The steps' own word for done, a link to another list, a sentence with the word in it.
  for (const html of [own('申請中'), `<a href="/done">承認済み</a>${OWN_GOODS}`, `${OWN_GOODS}<p>取り下げはこちらから</p>`]) assert.match(of(html), /^2 部長: 柏木 みのり/, html)
})
