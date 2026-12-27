// What a plan's card may say it writes to (client/shared/browser-plan-targets.ts): only what the app itself was shown.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { BROWSER_OPERATOR_WORK_PREVIEW_PROMPT } from '../shared/browser-frame-writes'
import { createSeenPlaces, letGo, numberSaysItself, planTargetsOf, shownTargets, TARGET_WORDS, unnamedTargets } from '../shared/browser-plan-targets'

const place = (address: string, title: string, text = '', links: Array<[string, string]> = []) => ({ address, title, text, elements: links.map(([path, name], ref) => ({ ref, role: 'link' as const, name, path, logLabel: '' })) })
const seen = () => {
  const s = createSeenPlaces()
  s.saw(place('/tickets', '問い合わせの一覧', '4 見本商事', [['/tickets/4', '4'], ['/tickets/7', '納品書の再発行']]))
  s.saw(place('/tickets/9', '問い合わせの一覧', '件名：見\u202e積'))
  s.saw(place('/tickets/4#top', '問い合わせの一覧', '件名：人数を\n増やした時の料金'))
  s.saw(place('/rooms/west/edit', '西の部屋'))
  s.saw(place('/rooms', '部屋の一覧'))
  s.saw(place(`/rooms/${'w'.repeat(65)}`, '長い番号の部屋'))
  return s
}
const frame = (path: string, does: 'POST' | 'DELETE' = 'POST') => ({ method: does, path, fields: {} })
const shown = (path: string, name: string, ...frames: string[]) => shownTargets([{ path, name }], seen(), frames.map(p => frame(p))).filter(t => t.id !== '').map(t => [t.id, t.name, t.frame])

/** The rows that name an item by its number (a write of none has its address alone). */
const items = (...of: Parameters<typeof shownTargets>) => shownTargets(...of).filter(t => t.id !== '')

test('an item is named by its own page or by the link to it', () => {
  assert.deepEqual(shown('/tickets/4', '人数を 増やした時の料金', '/notes', '/tickets/{n}/reply'), [['4', '人数を 増やした時の料金', 2]])
  assert.deepEqual(shown('/tickets/7', '納品書の再発行', '/tickets/{n}'), [['7', '納品書の再発行', 1]])
  assert.deepEqual(shown('/rooms/west/edit', '西の部屋', '/rooms/{x}/save'), [['west', '西の部屋', 1]])
  // An address the plan spells out is named too; nothing of it is left to let go.
  assert.deepEqual(shownTargets([{ path: '/tickets/4', name: '人数を 増やした時の料金' }], seen(), [frame('/tickets/4/reply')]).map(t => [t.id, t.open]), [['4', false]])
  assert.deepEqual(shown('/rooms', '部屋の一覧', '/rooms/west/save'), [], 'the list is no item')
})

test('an item is of the one write the operator names it for; where that is not said and two could be meant, none', () => {
  const s = seen(), frames = [frame('/tickets/{n}/reply'), frame('/tickets/{n}', 'DELETE'), frame('/tickets/{n}/close')]
  const four = { path: '/tickets/4', name: '人数を 増やした時の料金' }, seven = { path: '/tickets/7', name: '納品書の再発行' }
  const rows = shownTargets([{ ...four, write: 1 }, { ...seven, write: 2 }, { ...seven, write: 3 }, { ...seven, write: 9 }, four], s, frames)
  assert.deepEqual(rows.map(t => [t.id, t.frame]), [['4', 1], ['7', 2], ['7', 3]])
  // What is done stands beside each, and two that read alike say their addresses.
  assert.deepEqual(TARGET_WORDS.values(rows), ['人数を 増やした時の料金（番号 4。ページの題：問い合わせの一覧）：送る /tickets/4/reply', '納品書の再発行（番号 7）：消す /tickets/7', '納品書の再発行（番号 7）：送る /tickets/7/close'])
  assert.deepEqual(TARGET_WORDS.values(shownTargets([{ path: '/rooms/west/edit', name: '西の部屋' }], s, [frame('/rooms/{x}/save')])), ['西の部屋（west）：送る /rooms/west/save'])
})

test('a name another item has too names neither: a related one on this one\'s page, or a title every page has', () => {
  const s = createSeenPlaces()
  s.saw(place('/tickets/7', '問い合わせ', '件名：納品書の再発行 関連：料金の相談', [['/tickets/4', '料金の相談'], ['/tickets/7/edit', '納品書の再発行を直す'], ['/customers/9', '納品書の再発行']]))
  s.saw(place('/tickets/4', '問い合わせ', '件名：料金の相談'))
  const of = (path: string, name: string) => items([{ path, name }], s, [frame('/tickets/{n}/reply')]).map(t => t.id)
  assert.deepEqual([of('/tickets/7', '料金の相談'), of('/tickets/7', '問い合わせ'), of('/tickets/7', '納品書の再発行'), of('/tickets/4', '料金の相談')], [[], [], ['7'], ['4']])
  // A name read elsewhere is not swapped for another: the write is asked about.
  assert.deepEqual(of('/tickets/7', '一覧で読んだ名前'), [])
})

test('what names an item written to: what the card showed for the frame, what the run made, a value the write does not carry as something else', () => {
  const at = (over: Partial<Parameters<typeof unnamedTargets>[0]>) => unnamedTargets({ pattern: '/tickets/{n}/reply', path: '/tickets/4/reply', digests: [null, 'd4', null], made: new Set(), allowed: undefined, shown: false, values: [{ label: '番号', value: '4' }], used: () => 0, ...over })
  assert.deepEqual([at({}), at({ values: [] }), at({ used: () => 1 }), at({ shown: true })], [[], [1], [1], [1]])
  assert.deepEqual([at({ shown: true, allowed: new Set(['d4']) }), at({ shown: true, made: new Set(['4']) })], [[], []])
})

test('a write with a ? has no sure name: its whole address, the title of the page whose form sends there, and the name as the operator read it', () => {
  const at = (id: string, title: string, more: Array<[string, string]> = []) => ({ address: `/shops/3/edit?id=${id}`, title, text: '会社名 見本商事 例示工業',
    elements: [['/shops/3/update', `id=${id}`], ...more].map(([path, query], ref) => ({ ref, role: 'button' as const, name: '保存', path: null, logLabel: '', sends: { method: 'POST' as const, path, query } })) }) as unknown as Parameters<ReturnType<typeof createSeenPlaces>['saw']>[0]
  const s = createSeenPlaces()
  s.saw(place('/shops/3', '見本商事'))
  s.saw(at('13', '取引先を直す — 例示工業'))
  const of = (query: string, name: string, path = '/shops/3') => TARGET_WORDS.values(shownTargets([{ path, name }], s, [{ ...frame('/shops/3/update'), query }]))
  assert.deepEqual(of('id=13', '見本商事'), ['送る：/shops/3/update?id=13（開いたページの題：取引先を直す — 例示工業。AI の読み：見本商事）'])
  // Words alone after the ? too; a page never shown says nothing.
  assert.deepEqual(of('id=east', '見本商事'), ['送る：/shops/3/update?id=east（AI の読み：見本商事）'])
  assert.deepEqual(of('tab=2', '見\u202e積'), ['送る：/shops/3/update?tab=2'])
  // An open number beside a ? is let go as ever, its name told as the operator's reading; what a page with a ? says names no number in a path.
  s.saw(place('/orders/7?tab=2', '会議用のいす', '会議用のいす'))
  s.saw(place('/orders/8', 'つくえ'))
  const orders = (id: string, name: string, query?: string) => shownTargets([{ path: `/orders/${id}`, name }], s, [{ ...frame('/orders/{n}/update'), ...(query ? { query } : {}) }])
  assert.deepEqual([TARGET_WORDS.values(orders('8', 'つくえ', 'tab=2')), orders('8', 'つくえ', 'tab=2').map(letGo)], [['番号 8（名前は確かめられていません。AI の読み：つくえ）：送る /orders/8/update?tab=2'], [true]])
  assert.deepEqual([TARGET_WORDS.values(orders('7?tab=2', '会議用のいす')), orders('7?tab=2', '会議用のいす').map(letGo)], [['送る：/orders/（番号）/update'], [false]])
})

test('every write says its whole address on the card: what each does the other way round reads otherwise', () => {
  const s = createSeenPlaces(), given = [{ value: '4' }, { value: '7' }]
  const rows = (writes: Array<[string, string?]>, targets: Parameters<typeof shownTargets>[0] = []) => TARGET_WORDS.values(shownTargets(targets, s, writes.map(([path, query]) => ({ ...frame(path), ...(query ? { query } : {}) })), given))
  assert.deepEqual(rows([['/reply.php', 'id=4'], ['/delete.php', 'id=7']]), ['送る：/reply.php?id=4', '送る：/delete.php?id=7'])
  const pairs: Array<[Array<[string, string?]>, Array<[string, string?]>]> = [
    [[['/reply.php', 'id=4'], ['/delete.php', 'id=7']], [['/reply.php', 'id=7'], ['/delete.php', 'id=4']]],
    [[['/tickets/4/reply', 'v=2'], ['/tickets/7/delete', 'v=2']], [['/tickets/7/reply', 'v=2'], ['/tickets/4/delete', 'v=2']]],
    [[['/rooms/west/save'], ['/rooms/east/delete']], [['/rooms/east/save'], ['/rooms/west/delete']]],
  ]
  for (const [one, other] of pairs) assert.notDeepEqual([...rows(one)].sort(), [...rows(other)].sort(), one[0].join('?'))
  const open: Array<[string]> = [['/tickets/{n}/reply'], ['/tickets/{n}/delete']]
  const to = (reply: string, gone: string) => rows(open, [{ path: `/tickets/${reply}`, name: 'x', write: 1 }, { path: `/tickets/${gone}`, name: 'x', write: 2 }])
  assert.notDeepEqual(to('4', '7').sort(), to('7', '4').sort())
})

test('more items than are let go at once: those without a sure name have their row, the rest are counted and asked about', () => {
  const s = createSeenPlaces(), all = Array.from({ length: 10 }, (_, i) => ({ path: `/tickets/${i + 1}`, name: `件名${i + 1}` }))
  for (const t of all.slice(0, 9)) s.saw(place(t.path, t.name))
  const rows = shownTargets(all, s, [frame('/tickets/{n}/reply')], [{ value: '10' }]), said = TARGET_WORDS.values(rows)
  assert.deepEqual([rows.filter(letGo).length, said.length, said.at(-1)], [8, 9, 'ほか 2 件（送る前に、1件ずつ聞きます）'])
  assert.ok(said.includes('番号 10（名前は確かめられていません）：送る /tickets/10/reply'))
})

test('a number the person gave, its name not found, stands on the card with the one act the operator says; it says itself only what one plain write is to', () => {
  const frames = [frame('/tickets/{n}/reply'), frame('/tickets/{n}/delete')]
  const rows = shownTargets([{ path: '/tickets/4', name: 'x', write: 1 }, { path: '/tickets/7', name: 'x', write: 2 }, { path: '/tickets/8', name: 'x', write: 2 }], createSeenPlaces(), frames, [{ value: '4' }, { value: '7' }])
  assert.deepEqual(TARGET_WORDS.values(rows), ['番号 4（名前は確かめられていません）：送る /tickets/4/reply', '番号 7（名前は確かめられていません）：送る /tickets/7/delete'])
  // The number under its heading is no name of it, though the page says it.
  const s = createSeenPlaces()
  s.saw(place('/tickets/4', '問い合わせ', '番号：4 No.4'))
  for (const name of ['番号：4', 'No.4', '4']) assert.deepEqual(items([{ path: '/tickets/4', name, write: 1 }], s, frames, [{ value: '4' }]).map(t => t.name), [''], name)
  const gone = frame('/tickets/{n}', 'DELETE'), over = { ...frame('/tickets/{n}'), fields: { _method: 'DELETE' } }
  assert.deepEqual([numberSaysItself(frames[0], frames), numberSaysItself(gone, [gone]), numberSaysItself(over, [over]), numberSaysItself(frames[0], [frames[0], frame('/notes')]), ...[frame('/tickets/7/delete'), { ...frame('/tickets/delete'), query: 'id=7' }].map(f => numberSaysItself(frames[0], [frames[0], f]))], [false, false, false, true, false, false])
})

test('not a target: a name that does not stand there, a page never shown, the number alone, a character that hides', () => {
  assert.deepEqual([
    shown('/tickets/7', '納品書', '/tickets/{n}/reply'), shown('/tickets/7', '書の再発行', '/tickets/{n}/reply'), shown(`/rooms/${'w'.repeat(65)}`, '長い番号の部屋', '/rooms/{x}/save'),
    shown('/tickets/4', '見本商事の問い合わせ', '/tickets/{n}/reply'), shown('/tickets/5', '人数を増やした時の料金', '/tickets/{n}/reply'), shown('/tickets/4', '4', '/tickets/{n}/reply'),
    shown('/tickets/9', '見\u202e積', '/tickets/{n}/reply'), shown('/tickets/4', '', '/tickets/{n}/reply'),
  ], [[], [], [], [], [], [], [], []])
})

test('the same number under another address is another thing; of two open parts none is told', () => {
  for (const frame of ['/customers/{n}/save', '/archive/tickets/{n}/reply', '/tickets/{n}/lines/{n}', '/tickets', '/{x}']) assert.deepEqual(shown('/tickets/4', '人数を 増やした時の料金', frame), [], frame)
  // One the plan spells out stands on the card by its address, the name only as read.
  assert.deepEqual(TARGET_WORDS.values(shownTargets([{ path: '/tickets/4', name: '人数を 増やした時の料金' }], seen(), [frame('/tickets/5')])), ['送る：/tickets/5（AI の読み：人数を 増やした時の料金）'])
  const s = createSeenPlaces()
  s.saw(place('/tickets/4/lines/9', '9行目'))
  assert.deepEqual(items([{ path: '/tickets/4/lines/9', name: '9行目' }], s, [frame('/tickets/{n}/reply')]), [], 'a page of something inside it')
})

test('never more on the card than the promise takes at once; what is no pointer is left out', () => {
  const s = createSeenPlaces()
  const all = Array.from({ length: 12 }, (_, i) => ({ path: `/tickets/${i}`, name: `件名${i}` }))
  for (const t of all) s.saw(place(t.path, t.name))
  assert.equal(items(all, s, [frame('/tickets/{n}/reply')]).filter(letGo).length, 8)
  assert.deepEqual([planTargetsOf(undefined), planTargetsOf('x'), planTargetsOf([null, 4, { path: 1, name: 'a' }, { path: '/a/1', name: 'a', more: 1, write: 2 }, { path: '/a/1', name: 'a', write: '2' }])], [[], [], [{ path: '/a/1', name: 'a', write: 2 }, { path: '/a/1', name: 'a' }]])
  // A name too long to be shown whole is not shown cut.
  const long = '長'.repeat(81)
  s.saw(place('/tickets/50', long))
  assert.deepEqual([items([{ path: '/tickets/50', name: long }], s, [frame('/tickets/{n}/reply')]), items([{ path: '/tickets/50', name: long.slice(1) }], s, [frame('/tickets/{n}/reply')])], [[], []])
})

test('the preview is told where a form sends, how to name what it writes to, and which hidden fields to set apart', () => {
  for (const told of ['送るボタンの sendsTo', 'targets には、', '"write":<writes の何番目か', 'varies には、']) assert.ok(BROWSER_OPERATOR_WORK_PREVIEW_PROMPT.includes(told), told)
})
