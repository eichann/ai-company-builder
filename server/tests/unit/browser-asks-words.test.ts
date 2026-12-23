/**
 * 「管理者に頼む」 (services/browser-asks.ts): every condition the 準備の1枚 tells as an owner's or admin's part has
 * words saying what they do, and no other condition can be asked of them (the member's own part, or the Skill maker's).
 */
import { describe, expect, it } from 'vitest'
import { BROWSER_READINESS_CONDITIONS, BROWSER_READINESS_WORDS } from '../../../shared/core/browser-readiness'
import { ADMIN_DOES, createBrowserAskService } from '../../src/services/browser-frames'

describe('what an admin is asked to do', () => {
  it('exists exactly for the admins\' conditions', () => {
    const admins = BROWSER_READINESS_CONDITIONS.filter(c => BROWSER_READINESS_WORDS[c].who === 'admin')
    expect(Object.keys(ADMIN_DOES).sort()).toEqual([...admins].sort())
  })
})

describe('a Skill asked of the admins', () => {
  it('two departments\' Skills of one name are two requests, each told by the place the server resolved', async () => {
    const rows: Array<{ userId: string; dedupeKey: string | null }> = []
    let n = 0
    const asks = createBrowserAskService({
      clock: { now: () => '2026-12-23T00:00:00.000Z', nowMs: () => 0 } as never,
      ids: { newId: () => `id-${n++}`, newToken: () => 't' } as never,
      companyData: { forCompany: () => ({ notifications: { list: () => [], insert: (r: typeof rows) => { rows.push(...r); return r.map((_, i) => `w${i}`) } } }) } as never,
      memberships: { listByCompany: () => [{ user_id: 'owner', role: 'owner' }, { user_id: 'alice', role: 'member' }] } as never,
      nameOf: () => 'アリス',
      // The Skill the server resolved for the member (whatever they typed: here the bare name).
      readiness: async (_m, q) => ({ ok: true, value: { view: { ready: false, next: { condition: 'skill-not-approved', who: 'admin', words: '' }, checkedAt: '' }, host: undefined, skillPath: q.host === 'a' ? '営業/.claude/skills/order-copy' : '経理/.claude/skills/order-copy' } }),
    })
    const alice = { companyId: 'co', userId: 'alice', role: 'member' } as never
    for (const host of ['a', 'b']) expect((await asks.ask(alice, { host, skill: 'order-copy' })).ok).toBe(true)
    expect(new Set(rows.map(r => r.dedupeKey)).size).toBe(2)
    const owner = { companyId: 'co', userId: 'owner', role: 'owner' } as never
    expect(rows.map(r => asks.noticeText(owner, r.dedupeKey))).toEqual([
      expect.stringContaining('部署「営業」の Skill「order-copy」を確かめて承認してください'),
      expect.stringContaining('部署「経理」の Skill「order-copy」を確かめて承認してください'),
    ])
    expect(asks.noticeText(alice, rows[0].dedupeKey)).toBeNull()
  })
})
