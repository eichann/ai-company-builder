// 「人に見てもらう…」 (とまり design N19, piece U5): only the members the server says could open the document are offered —
// never the member themself, never someone the server did not name, and nobody when either read fails.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readDocumentOpeners, type ShowToPersonPort } from './showToPerson'

const MEMBERS = [{ userId: 'u-me', name: '自分' }, { userId: 'u-sato', name: '佐藤' }, { userId: 'u-ito', name: '伊藤' }]

function port(opts: { canOpen?: string[]; linkable?: boolean; membersFail?: boolean; openFails?: boolean; members?: Array<{ userId: string; name: string }>; failBatch?: number } = {}) {
  const asked: string[][] = []
  const p = {
    getAbsences: async () => (opts.membersFail ? { success: false, offline: true, code: null, error: 'x' } : { success: true, view: {}, members: opts.members ?? MEMBERS }),
    canMembersOpen: async (_c: string, _d: string, ids: string[]) => {
      asked.push(ids)
      if (ids.length > 200) throw new Error('the server takes at most 200 ids')
      return opts.openFails || opts.failBatch === asked.length - 1 ? { success: false, offline: true, code: null, error: 'x' } : { success: true, canOpen: (opts.canOpen ?? []).filter(id => ids.includes(id)), linkable: opts.linkable ?? true }
    },
  } as unknown as ShowToPersonPort
  return { p, asked }
}

test('only the people the server says could open the document, never the member themself', async () => {
  const f = port({ canOpen: ['u-ito', 'u-me'] })
  assert.deepEqual(await readDocumentOpeners('co', '営業部/提案.md', 'u-me', f.p), { kind: 'people', people: [{ userId: 'u-ito', name: '伊藤' }], linkable: true })
  assert.deepEqual(f.asked, [['u-sato', 'u-ito']])
})

test('a document a やること may not link, or a read that fails, offers nobody', async () => {
  assert.deepEqual(await readDocumentOpeners('co', '営業部/提案.md', 'u-me', port({ canOpen: ['u-ito'], linkable: false }).p), { kind: 'people', people: [{ userId: 'u-ito', name: '伊藤' }], linkable: false })
  assert.deepEqual(await readDocumentOpeners('co', '営業部/提案.md', 'u-me', port({ membersFail: true }).p), { kind: 'failed' })
  assert.deepEqual(await readDocumentOpeners('co', '営業部/提案.md', 'u-me', port({ openFails: true }).p), { kind: 'failed' })
})

test('a company of more than 200 other members is asked in batches: a reader far down the list is still offered', async () => {
  const many = [{ userId: 'u-me', name: '自分' }, ...Array.from({ length: 450 }, (_, i) => ({ userId: `u-${i}`, name: `人${i}` }))]
  const f = port({ members: many, canOpen: ['u-300'] })
  assert.deepEqual(await readDocumentOpeners('co', '営業部/提案.md', 'u-me', f.p), { kind: 'people', people: [{ userId: 'u-300', name: '人300' }], linkable: true })
  assert.deepEqual(f.asked.map(ids => ids.length), [200, 200, 50])
  assert.deepEqual(new Set(f.asked.flat()).size, 450)
  assert.deepEqual(await readDocumentOpeners('co', '営業部/提案.md', 'u-me', port({ members: many, canOpen: ['u-300'], failBatch: 1 }).p), { kind: 'failed' })
})
