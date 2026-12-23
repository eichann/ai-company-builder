/**
 * Integration Test: every route of the real app (app.ts) fits Hono's RegExpRouter. A static segment beside a
 * parameter that is followed by more segments (`/x/decline` with `/x/:id/end`) makes it refuse the whole table; the
 * app then falls back to a router where `/api/auth/**` answers 404, so nobody can sign in. Give such a route its own
 * segment (`/x-ends/:id`), as routes/browser-devices.ts does.
 */
import { describe, it, expect, vi } from 'vitest'
import { RegExpRouter } from 'hono/router/reg-exp-router'

vi.mock('../../src/lib/auth', async () => {
  const Database = (await import('better-sqlite3')).default
  const { join } = await import('path')
  return {
    authDb: new Database(join(process.env.DATA_DIR!, 'auth.sqlite')),
    getUserFromRequest: vi.fn().mockResolvedValue(null),
    getUsersByIds: vi.fn().mockReturnValue(new Map()),
    auth: { handler: vi.fn(), api: { getSession: vi.fn().mockResolvedValue(null) } },
  }
})

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 })

describe('app routes', () => {
  it('all fit Hono\'s RegExpRouter (else /api/auth/** answers 404)', async () => {
    const { initDatabase } = await import('../../src/db')
    initDatabase()
    const { app } = await import('../../src/app')
    const router = new RegExpRouter<number>()
    let refused: string | null = null
    try {
      app.routes.forEach((r, i) => router.add(r.method, r.path, i))
      router.match('GET', '/')
    } catch (e) {
      refused = e instanceof Error ? e.message : String(e)
    }
    expect(refused, 'this route path makes Hono fall back from RegExpRouter; give it its own segment').toBeNull()
  })
})
