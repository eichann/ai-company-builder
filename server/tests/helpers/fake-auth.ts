/**
 * The login of a route test (`src/lib/auth` replaced): whoever `current.id` names is signed in, and a member's address and
 * name are what `personOf` says (nothing: an unknown user). In the test file, where vi.mock must stand:
 *
 *   vi.mock('../../src/lib/auth', async () => (await import('../helpers/fake-auth')).fakeAuth(currentUser, id => …))
 */
import { vi } from 'vitest'

export function fakeAuth(current: { id: string | null }, personOf: (id: string) => { email: string; name: string } | undefined) {
  return {
    getUserFromRequest: vi.fn(async () =>
      current.id ? { id: current.id, email: `${current.id}@x`, name: current.id, image: null, emailVerified: true } : null),
    getUsersByIds: vi.fn((ids: string[]) => new Map(ids.flatMap(id => { const p = personOf(id); return p ? [[id, p] as const] : [] }))),
    auth: { handler: vi.fn(async () => new Response('', { status: 200 })), api: { getSession: vi.fn(async () => null) } },
  }
}
