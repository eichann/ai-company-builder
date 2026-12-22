/**
 * The ways in that are not a person's session (design 「共通の口」 12/22, PR ①): an AI's record token, a runner's or a
 * script's own credential. The goal is that every caller — a plugin's screen, its AI steps, a scheduled job, the
 * consultation AI, a program outside — reaches the company's business through the one door
 * (services/operations/door.ts), with its guards in one place. Today most of these endpoints are older doors of their
 * own, each with its own checks; they are listed here, by route file, with how many endpoints each has and why.
 *
 * The list only shrinks: a new endpoint of this kind fails until it goes through the door (or is added here with a
 * reason the owner would accept), and an endpoint moved onto the door, or removed, fails until its count is lowered.
 * Endpoints are found at run time (as tests/security/auth-guards.test.ts finds them), by the guard each names first.
 */
import { describe, it, expect, vi, beforeAll } from 'vitest'
import { readdirSync } from 'fs'
import { join } from 'path'

vi.mock('../../src/lib/auth', () => ({
  getUserFromRequest: vi.fn().mockResolvedValue(null),
  getUsersByIds: vi.fn().mockReturnValue(new Map()),
  auth: {
    handler: vi.fn().mockResolvedValue(new Response('', { status: 200 })),
    api: { getSession: vi.fn().mockResolvedValue(null) },
  },
}))

import { Hono } from 'hono'
import { guardKind } from '../../src/routes/guards'

const ROUTES_DIR = join(__dirname, '../../src/routes')

/**
 * `<route file>` → its endpoints guarded by a record token or an own credential, and why they are not the door.
 * `apart`: not a business operation, so it stays outside the door for good; `later`: an older door, to be moved onto it.
 */
const SIDE_DOORS: Record<string, { endpoints: number; stays: 'apart' | 'later'; why: string }> = {
  'git-http.ts': { endpoints: 8, stays: 'apart', why: 'the members\' company folder over git; a push is judged by the push checker, not a business operation' },
  'broker-relay.ts': { endpoints: 5, stays: 'apart', why: 'the key broker\'s relay: a script\'s short pass instead of a key (key-broker.md); the door never hands a key or a pass' },
  'browser-plans.ts': { endpoints: 1, stays: 'apart', why: 'a browser execution\'s report, by its one-time secret; it changes only that execution' },
  'browser-lines.ts': { endpoints: 1, stays: 'apart', why: 'an opened line\'s execution report, by its one-time secret; it changes only that execution' },
  'records-ai.ts': { endpoints: 28, stays: 'later', why: 'the member\'s AI (consultation, 「AI の番」, a plugin\'s step, a job): records, decisions, minutes, plugin operations, approvals read, mail drafts' },
  'records-ai-inbox.ts': { endpoints: 4, stays: 'later', why: 'the member\'s AI on 来た連絡: its judgement, the reply\'s look-up and check' },
  'records-ai-identities.ts': { endpoints: 2, stays: 'later', why: 'the member\'s AI on who a counterpart is' },
  'threads.ts': { endpoints: 1, stays: 'later', why: 'the member\'s AI reading a 来た連絡\'s original thread' },
  'calendar.ts': { endpoints: 1, stays: 'later', why: 'the member\'s AI reading when the member is busy' },
  'google-drive.ts': { endpoints: 4, stays: 'later', why: 'the member\'s AI on picked Drive files: read and put' },
  'outside-works.ts': { endpoints: 3, stays: 'later', why: 'an outside work\'s own run: its read, its context and its one draft' },
  'job-proposals.ts': { endpoints: 2, stays: 'later', why: 'the member\'s AI proposing a time job' },
  'cloud-runner.ts': { endpoints: 11, stays: 'later', why: 'the cloud runner: its run\'s claim, stop and finish stay its own; its reads (files, minutes, Skill) move last' },
}

const endpoints: Array<{ file: string; key: string }> = []

beforeAll(async () => {
  (await import('../../src/db')).initDatabase()
  for (const file of readdirSync(ROUTES_DIR).filter(f => f.endsWith('.ts')).sort()) {
    const mod = await import(join(ROUTES_DIR, file)) as Record<string, unknown>
    const seen = new Set<string>()
    for (const value of Object.values(mod)) {
      if (!(value instanceof Hono)) continue
      for (const r of value.routes) {
        if (r.method === 'ALL') continue
        const key = `${r.method} ${r.path}`
        // `get(path, guard, …, handler)` lists one entry per handler: the first is the guard.
        if (seen.has(key)) continue
        seen.add(key)
        const guard = guardKind(r.handler)
        if (guard === 'record-token' || guard === 'own-credential') endpoints.push({ file, key })
      }
    }
  }
})

describe('人のセッション以外の入口（AI の鍵・自前の証明）は、口を通るか、理由つきの一覧に載る（一覧は減るだけ）', () => {
  it('どの入口も一覧のとおり：新しい入口を足すと落ちる、口へ移した入口は数を減らすまで落ちる', () => {
    const counted: Record<string, number> = {}
    for (const e of endpoints) counted[e.file] = (counted[e.file] ?? 0) + 1
    expect(counted).toEqual(Object.fromEntries(Object.entries(SIDE_DOORS).map(([f, s]) => [f, s.endpoints])))
  })
})
