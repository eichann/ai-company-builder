// 「部署・全社に出す」 from an owner-only record's 「あなただけ」 badge (records.md "Owner-only records", "全社 is a choice").
// Guards:
// - only the member's own linked やること and 決めたこと (`personal`, which the server marks for their owner alone) are ever
//   offered to follow, each once, never the record itself, a mail record or a meeting; a shared one is never touched;
// - the record goes first; when it is refused nothing linked is shared (no linked record ends up wider than its まとまり);
// - a linked record refused stays where it was and is reported, the others still go;
// - the words name where it goes and say it cannot be made 「あなただけ」 again.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ownOnlyLinked, shareWithLinked, shareWords, widensOnCard } from '../shared/share-wider'

const BUNDLE = 'project-0123456789abcdef'

test('only the member’s own linked やること and 決めたこと are offered, once each, at their own version; never the record itself, a mail record or a meeting', () => {
  const links = [
    { record: { id: 'task-aaaaaaaaaaaaaaaa', type: 'task', personal: true as const }, recordVersion: 2 },
    { record: { id: 'decision-bbbbbbbbbbbbbbbb', type: 'decision' }, recordVersion: 1 },
    { record: { id: 'task-aaaaaaaaaaaaaaaa', type: 'task', personal: true as const }, recordVersion: 2 },
    { record: { id: BUNDLE, type: 'project', personal: true as const }, recordVersion: 5 },
    // The member's own mail record and meeting: never by one tick.
    { record: { id: 'interaction-eeeeeeeeeeeeeeee', type: 'interaction', personal: true as const }, recordVersion: 1 },
    { record: { id: 'meeting-ffffffffffffffff', type: 'meeting', personal: true as const }, recordVersion: 1 },
    { record: { id: 'decision-0000000000000099', type: 'decision', personal: true as const }, recordVersion: 4 },
    { record: { id: 'decision-cccccccccccccccc', type: 'decision', personal: true as const } },
    { path: '営業/見積.md' } as never,
  ]
  assert.deepEqual(ownOnlyLinked(links, BUNDLE), [{ id: 'task-aaaaaaaaaaaaaaaa', version: 2 }, { id: 'decision-0000000000000099', version: 4 }])
})

test('offered on the card: a まとまり and a 決めたこと anywhere, a plugin’s own record in a department only; a やること, a mail or a meeting not here, nor one others see', () => {
  const at = (['bundle', 'decision', 'other', 'task', 'interaction'] as const).map(kind => widensOnCard({ kind, personal: true }))
  assert.deepEqual(at, ['company', 'company', 'department', null, null])
  assert.equal(widensOnCard({ kind: 'other' }), null)
  // Its type may let fewer than the department see it: the words never say everyone there does.
  assert.doesNotMatch(shareWords({ folder: '営業部', name: '営業部' }, true), /みんな/)
  assert.match(shareWords({ folder: '営業部', name: '営業部' }, true), /「営業部」に出します。.*「あなただけ」には戻せません/)
})

test('the record first; refused, nothing linked is shared', async () => {
  const sent: string[] = []
  const r = await shareWithLinked({ id: BUNDLE, version: 3 }, [{ id: 'task-aaaaaaaaaaaaaaaa', version: 2 }], async (id, v) => {
    sent.push(`${id}@${v}`)
    return id === BUNDLE ? 'ほかの人が先に変えました' : null
  })
  assert.deepEqual(sent, [`${BUNDLE}@3`])
  assert.deepEqual(r, { error: 'ほかの人が先に変えました', shown: 0, refused: 0, firstRefusal: null })
})

test('each linked one at its own version; one refused is reported and the others still go', async () => {
  const sent: string[] = []
  const r = await shareWithLinked({ id: BUNDLE, version: 3 },
    [{ id: 'task-aaaaaaaaaaaaaaaa', version: 2 }, { id: 'task-dddddddddddddddd', version: 7 }, { id: 'decision-bbbbbbbbbbbbbbbb', version: 1 }],
    async (id, v) => { sent.push(`${id}@${v}`); return id === 'task-dddddddddddddddd' ? 'このやることは、まとまりより多くの人には見せられません' : null })
  assert.deepEqual(sent, [`${BUNDLE}@3`, 'task-aaaaaaaaaaaaaaaa@2', 'task-dddddddddddddddd@7', 'decision-bbbbbbbbbbbbbbbb@1'])
  assert.deepEqual(r, { error: null, shown: 2, refused: 1, firstRefusal: 'このやることは、まとまりより多くの人には見せられません' })
})

test('the words name where it goes and that it cannot be made 「あなただけ」 again', () => {
  assert.equal(shareWords({ company: true }), '会社のみんなに見えるようになります。あとから「あなただけ」には戻せません。')
  assert.equal(shareWords({ folder: '営業', name: '営業部' }), '「営業部」を見られる人みんなに見えるようになります。あとから「あなただけ」には戻せません。')
  assert.match(shareWords(null), /あとから「あなただけ」には戻せません。$/)
})
