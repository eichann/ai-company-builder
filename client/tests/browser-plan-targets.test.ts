// What a plan's card may say it writes to (client/shared/browser-plan-targets.ts): only what the app itself was shown.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createSeenPlaces, planTargetsOf, shownTargets, unnamedTargets } from '../shared/browser-plan-targets'

const place = (address: string, title: string, text = '', links: Array<[string, string]> = []) => ({ address, title, text, elements: links.map(([path, name], ref) => ({ ref, role: 'link' as const, name, path, logLabel: '' })) })
const seen = () => {
  const s = createSeenPlaces()
  s.saw(place('/tickets', '問い合わせの一覧', '4 見本商事', [['/tickets/4', '4'], ['/tickets/7', '納品書の再発行']]))
  s.saw(place('/tickets/9', '問い合わせの一覧', '件名：見\u202e積'))
  s.saw(place('/tickets/4?from=list', '問い合わせの一覧', '件名：人数を\n増やした時の料金'))
  s.saw(place('/rooms/west/edit', '西の部屋'))
  s.saw(place(`/rooms/${'w'.repeat(65)}`, '長い番号の部屋'))
  return s
}
const shown = (path: string, name: string, ...frames: string[]) => shownTargets([{ path, name }], seen(), frames.map(p => ({ path: p }))).map(t => [t.id, t.name, t.frames])

test('an item is named by its own page or by the link to it, for every write address that is that item\'s', () => {
  assert.deepEqual(shown('/tickets/4', '人数を 増やした時の料金', '/tickets/{n}/reply', '/notes', '/tickets/{n}/close'), [['4', '人数を 増やした時の料金', [1, 3]]])
  assert.deepEqual(shown('/tickets/7', '納品書の再発行', '/tickets/{n}'), [['7', '納品書の再発行', [1]]])
  assert.deepEqual(shown('/rooms/west/edit', '西の部屋', '/rooms/{x}/save'), [['west', '西の部屋', [1]]])
})

test('a name read elsewhere gives way to the title of the item\'s own page, unless another page shown has it too', () => {
  assert.deepEqual(shown('/rooms/west/edit', '一覧で読んだ名前', '/rooms/{x}/save'), [['west', '西の部屋', [1]]])
  assert.deepEqual(shown('/tickets/4', '一覧で読んだ名前', '/tickets/{n}/reply'), [])
})

test('what names an item written to: what the card showed for the frame, what the run made, a value the write does not carry as something else', () => {
  const at = (over: Partial<Parameters<typeof unnamedTargets>[0]>) => unnamedTargets({ pattern: '/tickets/{n}/reply', path: '/tickets/4/reply', digests: [null, 'd4', null], made: new Set(), allowed: undefined, shown: false, values: [{ label: '番号', value: '4' }], used: () => 0, ...over })
  assert.deepEqual([at({}), at({ values: [] }), at({ used: () => 1 }), at({ shown: true })], [[], [1], [1], [1]])
  assert.deepEqual([at({ shown: true, allowed: new Set(['d4']) }), at({ shown: true, made: new Set(['4']) })], [[], []])
})

test('not a target: a name that does not stand there, a page never shown, the number alone, a character that hides', () => {
  assert.deepEqual([
    shown('/tickets/7', '納品書', '/tickets/{n}/reply'), shown('/tickets/7', '書の再発行', '/tickets/{n}/reply'), shown(`/rooms/${'w'.repeat(65)}`, '長い番号の部屋', '/rooms/{x}/save'),
    shown('/tickets/4', '見本商事の問い合わせ', '/tickets/{n}/reply'), shown('/tickets/5', '人数を増やした時の料金', '/tickets/{n}/reply'), shown('/tickets/4', '4', '/tickets/{n}/reply'),
    shown('/tickets/9', '見\u202e積', '/tickets/{n}/reply'), shown('/tickets/4', '', '/tickets/{n}/reply'),
  ], [[], [], [], [], [], [], [], []])
})

test('the same number under another address is another thing; of two open parts none is told', () => {
  for (const frame of ['/customers/{n}/save', '/archive/tickets/{n}/reply', '/tickets/{n}/lines/{n}', '/tickets/4', '/{x}']) assert.deepEqual(shown('/tickets/4', '人数を 増やした時の料金', frame), [], frame)
  const s = createSeenPlaces()
  s.saw(place('/tickets/4/lines/9', '9行目'))
  assert.deepEqual(shownTargets([{ path: '/tickets/4/lines/9', name: '9行目' }], s, [{ path: '/tickets/{n}/reply' }]), [], 'a page of something inside it')
})

test('never more on the card than the promise takes at once; what is no pointer is left out', () => {
  const s = createSeenPlaces()
  const all = Array.from({ length: 12 }, (_, i) => ({ path: `/tickets/${i}`, name: `件名${i}` }))
  for (const t of all) s.saw(place(t.path, t.name))
  assert.equal(shownTargets(all, s, [{ path: '/tickets/{n}/reply' }]).length, 8)
  assert.deepEqual([planTargetsOf(undefined), planTargetsOf('x'), planTargetsOf([null, 4, { path: 1, name: 'a' }, { path: '/a/1', name: 'a', more: 1 }])], [[], [], [{ path: '/a/1', name: 'a' }]])
})
