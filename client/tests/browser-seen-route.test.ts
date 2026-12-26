/**
 * The steps and people a site shows before an application is sent (shared/browser-seen-route.ts), from HTML through the page's
 * own reader: all of them, in their order, or `unread`. Two unlike businesses by their declarations alone.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { pointPage } from '../shared/browser-point'
import { readSeenRoute, type RouteOnSite } from '../shared/browser-seen-route'
import { readHtml } from './site-page'

const TYPES = {
  application: { NUM: '番号', STEP: '段', WHO: '承認する人', HOW: '進み方', UNSET: '未選択', ALL: '全員', ANY: 'だれか1人', LOOK: '確認だけ' },
  manuscript: { NUM: '順', STEP: '工程', WHO: '校閲担当', HOW: '決め方', UNSET: 'あとで決めます', ALL: 'そろって', ANY: 'どなたか', LOOK: '写しのみ' },
} as const
type Name = keyof typeof TYPES
const NAMES = Object.keys(TYPES) as Name[]
const fill = (name: Name, html: string) => Object.entries(TYPES[name]).reduce((s, [from, to]) => s.replaceAll(from, to), html)

function read(name: Name, html: string, more: Partial<RouteOnSite> = {}, truncated = false): string {
  const words = readHtml(fill(name, html))
  assert.ok(words)
  const t = TYPES[name]
  const route = { step: [t.STEP], who: [t.WHO], none: [t.UNSET], how: { words: { all: [t.ALL], any: [t.ANY], look: [t.LOOK] } }, ...more }
  const got = readSeenRoute(route, pointPage({ ...words, truncated }))
  return got.is !== 'read' ? got.is : got.steps.map(s => `${s.number} ${s.step}: ${s.people.join(' + ') || 'nobody'}${s.together ? ` ${s.together}` : ''}${s.acts ? ` ${s.acts}` : ''}`).join(' / ')
}
const tr = (r: string) => `<tr>${r.split('|').map(c => {
  const [, th, text, down, across] = /^(!?)(.*?)(?:~(\d+))?(?:>(\d+))?$/.exec(c)!
  const tag = th ? 'th' : 'td'
  return `<${tag}${down ? ` rowspan="${down}"` : ''}${across ? ` colspan="${across}"` : ''}>${text}</${tag}>`
}).join('')}</tr>`
const table = (...rows: string[]) => `<table>${rows.map(tr).join('')}</table>`
const HEAD = '!NUM|!STEP|!WHO|!状態|!コメント'
const numbered = (name: Name): Partial<RouteOnSite> => ({ number: [TYPES[name].NUM] })

test('a page read whole with neither heading has no such table; one of them alone, anywhere, or a page not read whole is not read', () => {
  for (const name of NAMES) {
    const other = table('!件名|!金額', '見本|1,200')
    assert.equal(read(name, `<p>送る前の確かめ</p>${other}`), 'none')
    assert.equal(read(name, `<p>送る前の確かめ</p>${other}`, {}, true), 'unread')
    // The site gave the other heading other words, or shows it beside a field.
    assert.equal(read(name, table('!STEP|!だれ', '1次|見本 花子')), 'unread')
    assert.equal(read(name, table('!何番目|!WHO', '1次|見本 花子')), 'unread')
    assert.equal(read(name, `${other}<p>WHO</p><p>見本 花子</p>`), 'unread')
    // Drawn without cells, its headings run together in one line.
    for (const line of ['STEP WHO', 'NUM STEP 状態 WHO', 'STEPWHO']) assert.equal(read(name, `${other}<p>${line}</p><p>1次 見本 花子</p>`), 'unread', line)
    // A page that only speaks of one of them, or of both in a sentence, has no table all the same.
    for (const line of ['WHO に送ります', '次の STEP へ進みます', '送ると、WHOに知らせが届きます。次のSTEPはその後です。']) assert.equal(read(name, `${other}<p>${line}</p>`), 'none', line)
  }
})

test('every step in its order with all of its people, and nothing of the other columns', () => {
  for (const name of NAMES) {
    const more = numbered(name)
    for (const [what, html, expected] of [
      ['one each', table(HEAD, '1|課長承認|佐倉　花（課長）||', '2|部長承認|木村　直（部長,購買担当,第二営業部）||'), '1 課長承認: 佐倉 花 / 2 部長承認: 木村 直'],
      ['two in one step, over two rows', table(HEAD, '1~2|課長承認~2|佐倉　花（課長）||', '木村　直||', '2|部長承認|森下　葵||'), '1 課長承認: 佐倉 花 + 木村 直 / 2 部長承認: 森下 葵'],
      ['two in one cell', table(HEAD, '1|課長承認|佐倉 花<br>木村 直||'), '1 課長承認: 佐倉 花 + 木村 直'],
      ['nobody in a step, or not chosen yet: it is still counted', table(HEAD, '1|上長|||', '2|課長承認|佐倉 花||', '3|社長|UNSET||'), '1 上長: nobody / 2 課長承認: 佐倉 花 / 3 社長: nobody'],
      ['all steps of one name', table(HEAD, '1|承認|佐倉 花||', '2|承認|木村 直||'), '1 承認: 佐倉 花 / 2 承認: 木村 直'],
      ['another\'s name in the remarks', table(HEAD, '1|課長承認|佐倉 花|済|原　望：木村　直 さんから担当を変えました 2026/12/24 10:15'), '1 課長承認: 佐倉 花'],
      ['how it is decided, in the step\'s cell with a button', table(HEAD, '1|<div>課長承認</div><div>ANY</div><button>変更</button>|佐倉 花<br>木村 直||', '2|<div>総務</div><div>LOOK</div>|森下 葵||'), '1 課長承認: 佐倉 花 + 木村 直 any approve / 2 総務: 森下 葵 look'],
      ['on the step\'s own line', table(HEAD, '1|課長承認 ANY|佐倉 花<br>木村 直||', '2|総務（LOOK）|森下 葵||'), '1 課長承認: 佐倉 花 + 木村 直 any approve / 2 総務: 森下 葵 look'],
      ['a name that ends in such a word', table(HEAD, '1|経理 LOOK|森下 葵||'), `1 経理 ${TYPES[name].LOOK}: 森下 葵`],
      ['a number that skips', table(HEAD, '1|課長承認|佐倉 花||', '3|部長承認|木村 直||'), 'unread'],
      ['a number that is none', table(HEAD, '－|課長承認|佐倉 花||'), 'unread'],
      ['others that are not written', table(HEAD, '1|課長承認|佐倉 花 ほか2名||'), 'unread'],
      ['others behind a button', table(HEAD, '1|課長承認|佐倉 花<button>ほか</button>||'), 'unread'],
      ['two names in a step\'s cell', table(HEAD, '1|<div>課長</div><div>部長</div>|佐倉 花||'), 'unread'],
      ['decided in two ways', table(HEAD, '1|<div>課長</div><div>ANY</div><div>ALL</div>|佐倉 花||'), 'unread'],
      ['a step without a name', table(HEAD, '1||佐倉 花||'), 'unread'],
      ['a remark from side to side', table(HEAD, '1|課長承認|佐倉 花||', 'ここから本社>5'), 'unread'],
      ['two such tables (an earlier round)', table(HEAD, '1|課長承認|佐倉 花||') + table(HEAD, '1|課長承認|木村 直||'), 'unread'],
      ['two, one of which is not whole', table(HEAD, '1|課長承認|佐倉 花||') + table(HEAD, '1|課長承認|木村 直'), 'unread'],
      ['a row a cell short', table(HEAD, '1|課長承認|佐倉 花|'), 'unread'],
      ['only its headings', table(HEAD), 'unread'],
      ['no such table', table('!NUM|!STEP', '1|課長承認'), 'unread'],
      ['two columns of people', table('!NUM|!STEP|!WHO|!WHO', '1|課長承認|佐倉 花|木村 直'), 'unread'],
      ['no numbers though it should have them', table('!STEP|!WHO', '課長承認|佐倉 花'), 'unread'],
    ] as const) assert.equal(read(name, html, more), expected, `${name}: ${what}`)
    assert.equal(read(name, table(HEAD, '1|課長承認|佐倉 花||'), more, true), 'unread')
    assert.equal(read(name, table('!STEP|!WHO', '課長承認|佐倉 花', '課長承認|木村 直')), '1 課長承認: 佐倉 花 / 2 課長承認: 木村 直')
    const how = { how: { heading: [TYPES[name].HOW], words: { all: [TYPES[name].ALL], any: [TYPES[name].ANY] } } }
    assert.equal(read(name, table('!STEP|!WHO|!HOW', '課長承認|佐倉 花|', '部長承認|木村 直、森下 葵|ALL'), how), '1 課長承認: 佐倉 花 / 2 部長承認: 木村 直 + 森下 葵 all approve')
    assert.equal(read(name, table('!STEP|!WHO', '課長承認|佐倉 花'), how), 'unread')
  }
})
