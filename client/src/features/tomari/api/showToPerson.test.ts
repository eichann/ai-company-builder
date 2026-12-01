// 「人に見てもらう…」 (とまり design N19, piece U5): only the members the server says could open the document are offered —
// never the member themself, never someone the server did not name, and nobody when either read fails.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readDocumentOpeners, type ShowToPersonPort } from './showToPerson'

const MEMBERS = [{ userId: 'u-me', name: '自分' }, { userId: 'u-sato', name: '佐藤' }, { userId: 'u-ito', name: '伊藤' }]

function port(opts: { canOpen?: string[]; linkable?: boolean; membersFail?: boolean; openFails?: boolean } = {}) {
  const asked: string[][] = []
  const p = {
    getAbsences: async () => (opts.membersFail ? { success: false, offline: true, code: null, error: 'x' } : { success: true, view: {}, members: MEMBERS }),
    canMembersOpen: async (_c: string, _d: string, ids: string[]) => {
      asked.push(ids)
      return opts.openFails ? { success: false, offline: true, code: null, error: 'x' } : { success: true, canOpen: opts.canOpen ?? [], linkable: opts.linkable ?? true }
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
