/**
 * `getUserFromRequest(request, { fresh: true })` (src/lib/auth.ts) reads the session table, not Better Auth's
 * five-minute cookie cache (Codex round 2). Protects: the check `sessionMemberNow` makes again before answering minutes
 * or a record's detail sees a session revoked meanwhile; the ordinary lookup keeps the cache.
 */
import { beforeAll, describe, expect, it } from 'vitest'

beforeAll(() => {
  process.env.AUTH_SECRET ??= 'test-secret-for-auth-session-fresh-0123456789'
})

describe('a session revoked while a request was answered', () => {
  it('the fresh lookup no longer finds it; the cached one still does', async () => {
    const { auth, authDb, getUserFromRequest } = await import('../../src/lib/auth')
    const signed = await auth.api.signUpEmail({
      body: { email: 'fresh@example.jp', password: 'password-123456', name: 'fresh' }, returnHeaders: true,
    })
    const cookies = signed.headers.getSetCookie().map(c => c.split(';')[0]).join('; ')
    const request = () => new Request('http://localhost/api/x', { headers: { cookie: cookies } })
    expect((await getUserFromRequest(request()))?.email).toBe('fresh@example.jp')
    expect((await getUserFromRequest(request(), { fresh: true }))?.email).toBe('fresh@example.jp')
    authDb.prepare('DELETE FROM session').run()
    expect(await getUserFromRequest(request(), { fresh: true })).toBeNull()
    // The cache is why the fresh read is needed (if this changes, the fresh read is still right).
    expect((await getUserFromRequest(request()))?.email).toBe('fresh@example.jp')
  })
})
