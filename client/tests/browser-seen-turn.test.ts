/**
 * Whose turn a site's page says it is (shared/browser-seen-turn.ts), read from HTML as sites write it through the page's own
 * reader (BROWSER_POINT_SCRIPT): the name of the step in the thing's own row of a list, or everyone its page names; that it is
 * nobody's; or unsure with its reason. Never another thing's, never a part of the people, never a step's name for a person's.
 * Two unlike businesses go through by their declarations alone. jsdom draws nothing: a block is a line of its own there.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { JSDOM } from 'jsdom'
import { BROWSER_POINT_SCRIPT, pointPage, readBrowserPageWords, type PointPage } from '../shared/browser-point'
import { readSeenAndTurn, type Turn, type TurnOnSite } from '../shared/browser-seen-turn'

/** An application going round its approvers, a manuscript its proofreaders: nothing in the code knows either. */
const TYPES = {
  application: { KEY: 'R-2041', OTHER: 'PUR-0012', NO: '申請番号', WHO: '現在の承認者', STEP: 'いまの段', NONE: 'なし', WHOLE: '状況', '<O>': '承認待ち', '<C>': '承認済み' },
  manuscript: { KEY: '88120417', OTHER: '9', NO: '原稿 No', WHO: '持ち主', STEP: '工程', NONE: '-', WHOLE: '全体の様子', '<O>': '回っています', '<C>': '校了' },
} as const
type Name = keyof typeof TYPES
const NAMES = Object.keys(TYPES) as Name[]
/** In capitals the type's own headings, number and words; <O> waits for somebody, <C> is over. */
const fill = (name: Name, html: string) => Object.entries(TYPES[name]).sort(([a], [b]) => b.length - a.length).reduce((s, [from, to]) => s.replaceAll(from, to), html)

function pageOf(name: Name, html: string): PointPage {
  const { window } = new JSDOM(`<!doctype html><style>a, span, button { display: inline }</style><body>${fill(name, html)}`, { runScripts: 'outside-only' })
  window.Range.prototype.getBoundingClientRect = () => ({ top: 0, bottom: 0, height: 0 }) as DOMRect
  const words = readBrowserPageWords(window.eval(BROWSER_POINT_SCRIPT))
  assert.ok(words)
  return pointPage(words)
}
type Asks = 'who' | 'step' | 'both'
function declared(name: Name, asks: Asks): TurnOnSite {
  const t = TYPES[name]
  const all = { keyHeading: [t.NO], while: ['open'], after: ['申請日', '件名'], none: [t.NONE] }
  return asks === 'step' ? { ...all, step: [t.STEP] } : { ...all, who: [t.WHO], ...(asks === 'both' ? { step: [t.STEP] } : {}) }
}
/** The AI points at the thing's own state: in its row of a list, else on its page. */
function read(name: Name, html: string, asks: Asks, change = (p: PointPage) => p): Turn | string {
  const t = TYPES[name]
  const page = change(pageOf(name, html))
  const says = (l: PointPage['lines'][number]) => l.text.includes(t['<O>']) || l.text.includes(t['<C>'])
  const at = Math.max(page.lines.findIndex(says), page.lines.findIndex(l => says(l) && l.text.includes(t.KEY)))
  const words = [t['<O>'], t['<C>']].find(w => page.lines[at]?.text.includes(w)) ?? ''
  const both = readSeenAndTurn(JSON.stringify({ answers: [{ item: 1, line: at + 1, words }] }), { words: { open: [t['<O>']], closed: [t['<C>']] }, stateHeading: [t.WHOLE], keyHeading: [t.NO] }, declared(name, asks), page, t.KEY)
  return both.turn ?? `state: ${both.state?.kind === 'seen' ? both.state.value : both.state?.why}`
}
const brief = (t: Turn | string) => (typeof t === 'string' ? t : t.kind === 'turn' ? t.now.map(n => `${n.step ?? '?'}: ${n.people?.join(' + ') ?? 'nobody named'}`).join(' / ') : t.kind === 'nobody' ? `nobody: ${t.why}` : t.why)
type Case = readonly [what: string, html: string, expected: string]
const each = (asks: Asks, cases: readonly Case[]) => {
  for (const name of NAMES) for (const [what, html, expected] of cases) assert.equal(brief(read(name, html, asks)), expected, `${name}: ${what}`)
}

/** Rows of cells apart by `|`: `!` before a cell: a heading (`th`); `~2` after it: over two rows, `>2`: over two columns. */
const tr = (r: string) => `<tr>${r.split('|').map(c => {
  const [, th, text, down, across] = /^(!?)(.*?)(?:~(\d+))?(?:>(\d+))?$/.exec(c)!
  const tag = th ? 'th' : 'td'
  return `<${tag}${down ? ` rowspan="${down}"` : ''}${across ? ` colspan="${across}"` : ''}>${text}</${tag}>`
}).join('')}</tr>`
const table = (...rows: string[]) => `<table>${rows.map(tr).join('')}</table>`
const dl = (...items: string[]) => `<dl>${items.map(i => { const [dt, ...dd] = i.split('|'); return `<dt>${dt}</dt>${dd.map(d => `<dd>${d}</dd>`).join('')}` }).join('')}</dl>`
const LIST = '!NO|!件名|!WHOLE|!STEP'
const ROWS = ['OTHER|机|<O>|部長確認', 'KEY|いす|<O>|課長確認', 'X-1|棚|<C>|']
const OWN = table('!NO|KEY', '!WHOLE|<O>')

test('a list that names only the step: the step of the thing\'s own row, and that no person is named', () => {
  each('step', [
    ['with headings', table(LIST, ...ROWS), '課長確認: nobody named'],
    ['headings in plain cells', table(LIST.replaceAll('!', ''), ...ROWS), '課長確認: nobody named'],
    ['numbers in links, a heading to sort by', table(LIST.replace('STEP', '<button>STEP</button>'), ...ROWS.map(r => r.replace(/^[^|]+/, '<a href="/x">$&</a>'))), '課長確認: nobody named'],
    ['a search above it with the same headings', `<form><div>STEP</div><input value="x"></form>${table(LIST, ...ROWS)}`, '課長確認: nobody named'],
    ['another table right below it, as wide', table(LIST, ...ROWS) + table('!STEP|!件名|!WHOLE|!NO', '社長確認|KEY|<C>|Z-9'), '課長確認: nobody named'],
    ['when it came there, below the step', table(LIST, ROWS[0], 'KEY|いす|<O>|<div>課長確認</div><div>2026/12/24 10:15</div>'), '課長確認: nobody named'],
    ['its row says that it is over', table(LIST, 'KEY|いす|<C>|課長確認'), 'state: closed'],
    ['nobody\'s', table(LIST, 'KEY|いす|<O>|NONE'), 'nobody: said-none'],
    ['empty', table(LIST, ROWS[0], 'KEY|いす|<O>|'), 'no-name'],
    ['a mark that is no name', table(LIST, 'KEY|いす|<O>|…'), 'no-name'],
    ['two steps', table(LIST, 'KEY|いす|<O>|<div>課長確認</div><div>経理確認</div>'), 'several'],
    ['something in it that is not given', table(LIST, 'KEY|いす|<O>|課長確認<button>ほか1</button>'), 'torn'],
    ['a typed field in it', table(LIST, 'KEY|いす|<O>|課長確認<input value="部長確認">'), 'torn'],
    ['it goes on in a row below', table(LIST, 'KEY|いす|<O>|課長確認', '|||経理確認', ROWS[0]), 'torn'],
    ['a second row with nothing of it', table(LIST, 'KEY|いす|<O>|課長確認', '|至急||', ROWS[0]), '課長確認: nobody named'],
    ['two columns of it', table('!NO|!WHOLE|!STEP|!STEP', 'KEY|<O>|課長確認|部長確認'), 'several'],
    ['no such heading', table('!NO|!WHOLE|!段', 'KEY|<O>|課長確認'), 'not-its-own'],
    ['the headings in a table of their own', table(LIST) + table(...ROWS), 'not-its-own'],
  ])
  const NOT_BY_ITSELF: Case[] = [
    ['groups between the rows', table('!NO|!件名|!STEP', '10月の分>3', 'OTHER|机|部長確認', '総務>3', 'KEY|いす|課長確認'), '課長確認: nobody named'],
    ['it is in two tables', table('!NO|!件名|!STEP', 'KEY|いす|部長確認') + table('!NO|!件名|!STEP', 'KEY|いす|課長確認'), 'several'],
    ['other headings within the table', table('!NO|!件名|!STEP', 'OTHER|机|部長確認', '!番号|!件名|!作成部署', 'KEY|いす|総務課'), 'torn'],
    ['a step drawn over two rows of the list', table('!NO|!件名|!STEP', 'OTHER|机|課長確認~2', 'KEY|いす'), '課長確認: nobody named'],
    ['a row a cell short: which is which is not said', table('!NO|!件名|!STEP', 'OTHER|机', 'KEY|いす|課長確認'), 'torn'],
    ['its number under another heading', table('!NO|!前の物|!STEP', 'OTHER|KEY|部長確認'), 'no-heading'],
  ]
  each('step', NOT_BY_ITSELF.map(([what, html, expected]) => [what, OWN + html, expected] as const))
})

test('people under a heading are everyone or nobody, and a step beside them is kept apart', () => {
  each('both', [
    ['a list', table('!NO|!WHOLE|!STEP|!WHO', 'KEY|<O>|課長確認|佐倉 花'), '課長確認: 佐倉 花'],
    ['a list, two people', table('!NO|!WHOLE|!STEP|!WHO', 'KEY|<O>|課長確認|<div>佐倉 花</div><div>木村 直</div>'), '課長確認: 佐倉 花 + 木村 直'],
    ['the people are not there: the step alone is no answer', table('!NO|!WHOLE|!STEP|!WHO', 'KEY|<O>|課長確認|'), 'no-name'],
    ['the step is not there', table('!NO|!WHOLE|!STEP|!WHO', 'KEY|<O>||佐倉 花'), 'no-name'],
    ['no heading for the people', table('!NO|!WHOLE|!STEP', 'KEY|<O>|課長確認'), 'no-heading'],
    ['its page', OWN + dl('STEP|課長確認', 'WHO|佐倉 花'), '課長確認: 佐倉 花'],
  ])
})

test('its own page names who has it: everyone that stands beside the heading', () => each('who', [
  ['a dl', OWN + dl('WHO|佐倉 花', '件名|机'), '?: 佐倉 花'],
  ['a dl, two of them', OWN + dl('WHO|佐倉 花|木村 直'), '?: 佐倉 花 + 木村 直'],
  ['a dl, a list in it', OWN + dl('WHO|<ul><li>佐倉 花</li><li>木村 直</li></ul>'), '?: 佐倉 花 + 木村 直'],
  ['a dl, the next heading empty', OWN + dl('WHO|佐倉 花', '|木村 直'), 'torn'],
  ['a dl, two headings of one value', OWN + dl('WHO', '前の担当|佐倉 花'), 'torn'],
  ['a dl, nothing said of it', OWN + dl('件名|机', 'WHO|', '申請日|12/20'), 'no-name'],
  ['a table', OWN + table('!WHO|佐倉 花', '!件名|机'), '?: 佐倉 花'],
  ['a table, its number in the same row', OWN + table('!NO|KEY|!WHO|佐倉 花'), '?: 佐倉 花'],
  ['a table, headings in plain cells', OWN + table('WHO|佐倉 花', '件名|机'), '?: 佐倉 花'],
  ['a table, two blocks and when', OWN + table('!WHO|<div>佐倉 花</div><div>2026/12/24 10:15</div><div>木村 直</div>'), '?: 佐倉 花 + 木村 直'],
  ['a table, with their titles', OWN + table('!WHO|<div>佐倉　花（部長,購買担当）</div><div>木村　直（課長）</div>'), '?: 佐倉 花 + 木村 直'],
  ['a table, others in brackets', OWN + table('!WHO|佐倉 花（ほか2名）'), 'no-name'],
  ['a table, a bracket that does not close', OWN + table('!WHO|佐倉 花（部長'), 'no-name'],
  ['a table, a break', OWN + table('!WHO|佐倉 花<br>木村 直'), '?: 佐倉 花 + 木村 直'],
  ['a table, links with a mark between', OWN + table('!WHO|<a href="/a">佐倉 花</a>、<a href="/b">木村 直</a>'), '?: 佐倉 花 + 木村 直'],
  ['a table, and others', OWN + table('!WHO|<div>佐倉 花</div><div>ほか2名</div>'), 'no-name'],
  ['a table, and more', OWN + table('!WHO|<div>佐倉 花</div><div>+2</div>'), 'no-name'],
  ['a table, more behind a button', OWN + table('!WHO|佐倉 花<button>全員を見る</button>'), 'torn'],
  ['on the right of two', OWN + table('!申請日|12/20|!WHO|佐倉 花', '!件名|机|!部署|総務'), '?: 佐倉 花'],
  ['on the right, plain cells', OWN + table('申請日|12/20|WHO|佐倉 花', '件名|机|部署|総務'), '?: 佐倉 花'],
  ['on the right, a second person in the next row', OWN + table('申請日|12/20|WHO|佐倉 花', '件名|机||木村 直'), 'torn'],
  ['on the right, its heading over both rows', OWN + table('!申請日|12/20|!WHO~2|佐倉 花', '!件名|机|木村 直'), 'torn'],
  ['one person over both rows', OWN + table('!WHO~2|佐倉 花~2|!申請日|12/20', '!件名|机'), '?: 佐倉 花'],
  ['a cell beside the people', OWN + table('!WHO|佐倉 花|木村 直'), 'torn'],
  ['plain cells, a known heading after them', OWN + table('WHO|佐倉 花|申請日|12/20'), '?: 佐倉 花'],
  ['plain cells, what follows is not known', OWN + table('WHO|佐倉 花|木村 直|総務'), 'torn'],
  ['plain cells, nothing written and the next heading moved up', OWN + table('WHO|申請日'), 'no-name'],
  ['plain cells, its heading in a value\'s place', OWN + table('前回|WHO|佐倉 花|申請日'), 'torn'],
  ['its heading over a column of a table without numbers', OWN + table('!段|!WHO|!印', '1次|佐倉 花|済'), 'torn'],
  ['the same twice', OWN + dl('WHO|佐倉 花') + table('!WHO|佐倉 花'), '?: 佐倉 花'],
  ['two that differ', OWN + dl('WHO|佐倉 花') + table('!WHO|木村 直'), 'several'],
  ['blocks side by side: where it ends nobody says', `${OWN}<div>WHO</div><div>佐倉 花</div>`, 'torn'],
  ['once well, once in blocks', `${OWN}${dl('WHO|佐倉 花')}<div>WHO</div><div>木村 直</div>`, 'torn'],
  ['in a table that cannot be laid out', OWN + table('!WHO|佐倉 花', '!件名'), 'torn'],
  ['nobody\'s', OWN + dl('WHO|NONE'), 'nobody: said-none'],
  ['no heading', OWN + dl('課長|佐倉 花'), 'no-heading'],
  ['a list of other things on it', OWN + dl('WHO|佐倉 花') + table('!NO|!WHO', 'OTHER|木村 直'), '?: 佐倉 花'],
  ['only a list of other things on it', OWN + table('!NO|!WHO', 'OTHER|木村 直'), 'no-heading'],
  ['its row of a list, and another thing\'s page beside it', table('!NO|!WHOLE', 'KEY|<O>') + table('!NO|OTHER', '!WHO|佐倉 花'), 'not-its-own'],
  ['all done, and the last one left standing there', table('!NO|KEY', '!WHOLE|<C>', '!WHO|佐倉 花'), 'state: closed'],
]))

test('a number that waits is never read off a page that was not marked', () => {
  for (const name of NAMES) assert.equal(brief(read(name, table(LIST, ...ROWS), 'step', ({ lines, truncated }) => ({ lines, truncated }))), 'torn')
})

test('how it was read is the same for two things on pages made alike, without a name or a number; the lines come with it', () => {
  for (const name of NAMES) {
    const t = TYPES[name]
    const how = (html: string, asks: Asks) => { const r = read(name, html, asks); assert.ok(typeof r !== 'string' && r.kind === 'turn', brief(r)); return r }
    const listed = how(table(LIST, ...ROWS), 'step')
    assert.deepEqual(listed.now, [{ number: null, step: '課長確認', people: null }])
    assert.deepEqual(listed.at, [2])
    assert.deepEqual(listed.read, { where: 'list', headings: { who: null, step: t.STEP, number: t.NO }, layout: [t.NO, '件名', t.WHOLE, t.STEP] })
    const page = how(`<p>題</p>${OWN}${dl('件名|机', 'WHO|佐倉 花|木村 直')}`, 'who')
    assert.deepEqual(page.read, { where: 'page', headings: { who: t.WHO, step: null, number: t.NO }, layout: ['dl'] })
    assert.deepEqual(page.at.map(i => how(`<p>題</p>${OWN}${dl('件名|机', 'WHO|佐倉 花|木村 直')}`, 'who') && pageOf(name, `<p>題</p>${OWN}${dl('件名|机', 'WHO|佐倉 花|木村 直')}`).lines[i].text), [t.WHO, '佐倉 花', '木村 直'])
  }
})
