/**
 * Integration Test: the limits on receiving a push (push-check.md "Limits on receiving", owner decision 2026-12-14,
 * audit 2026-12-05 中4) over real git smart HTTP (routes/git-http.ts), real git http-backend, real hook.
 *
 * - one push over `PUSH_MAX_SIZE` is refused by git itself (`receive.maxInputSize`), also when the client streams it
 *   chunked, and the member's git prints the words the app recognises;
 * - while the server's free disk is under `PUSH_MIN_FREE_DISK` no push is received — the advertisement and the upload
 *   alike answer 507 — and a free space that cannot be read refuses too (fail closed);
 * - after each refusal the repository is unchanged; the owners and admins (not the member) are told once (per day for
 *   the disk, per member and day for the size), however many pushes are refused;
 * - a normal push still lands.
 *
 * The free space comes from the `DiskSpace` port: its adapter is replaced here, so no disk is filled.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest'
import { execFileSync, spawn } from 'child_process'
import { randomBytes } from 'crypto'
import { rmSync, writeFileSync } from 'fs'
import { join } from 'path'
import type { AddressInfo } from 'net'

vi.mock('../../src/lib/auth', () => ({
  getUserFromRequest: vi.fn().mockResolvedValue(null),
  getUsersByIds: vi.fn((ids: string[]) => new Map(ids.map(id => [id, { id, email: `${id}@example.com`, name: id }]))),
  auth: {
    handler: vi.fn().mockResolvedValue(new Response('', { status: 200 })),
    api: { getSession: vi.fn().mockResolvedValue(null) },
  },
}))

const GIB = 1024 ** 3
/** What the fake disk reports: bytes free, or an error (statfs failing). */
const disk = vi.hoisted(() => ({ free: 0 as number | Error }))
vi.mock('../../src/adapters/disk-space', () => ({
  statfsDiskSpace: () => ({
    freeBytes: async () => {
      if (disk.free instanceof Error) throw disk.free
      return disk.free
    },
  }),
}))

import { configureBareRepo } from '../../src/routes/git'
import { makeTempDir } from '../../shared/testing/temp-dirs'
import { pushRefusalOf, PUSH_TOO_LARGE_GIT_TEXT } from '../../shared/core/push-limits'

vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 })

const CO = 'plim-co'

let workDir: string
let bare: string
let origin: string
let server: { close: () => void }
let clone: string

function git(args: string[], cwd?: string, input?: Buffer | string): Buffer {
  return execFileSync('git', args, { stdio: 'pipe', ...(cwd ? { cwd } : {}), ...(input !== undefined ? { input } : {}) })
}

const refsOf = (repo: string) => git(['-C', repo, 'for-each-ref', '--format=%(refname) %(objectname)']).toString()

function gitClient(args: string[], cwd: string, token = 'tok-member'): Promise<{ ok: boolean; output: string }> {
  const url = `${origin.replace('http://', `http://git:${token}@`)}/api/git-http/${CO}.git`
  const env = { ...process.env, GIT_TERMINAL_PROMPT: '0' }
  for (const k of Object.keys(env)) if (k.startsWith('ACB_') || k.startsWith('GIT_CONFIG')) delete env[k]
  return new Promise((resolve) => {
    const p = spawn('git', args.map(a => (a === '<url>' ? url : a)), { cwd, env })
    let output = ''
    p.stdout.on('data', (d: Buffer) => { output += d.toString() })
    p.stderr.on('data', (d: Buffer) => { output += d.toString() })
    p.on('close', (code) => resolve({ ok: code === 0, output }))
  })
}

/** Commit `bytes` of random data (incompressible: the pack is about that size) in the member's clone. */
function commitFile(name: string, bytes: number) {
  writeFileSync(join(clone, name), randomBytes(bytes))
  git(['add', '-A'], clone)
  git(['commit', '-q', '--no-verify', '-m', name], clone)
}

async function pushRefusedRows(): Promise<Array<{ user_id: string; dedupe_key: string; actor_id: string | null }>> {
  const { db } = await import('../../src/db')
  return db.prepare("SELECT user_id, dedupe_key, actor_id FROM notifications WHERE company_id = ? AND kind = 'push_refused' ORDER BY user_id, dedupe_key")
    .all(CO) as Array<{ user_id: string; dedupe_key: string; actor_id: string | null }>
}

beforeAll(async () => {
  workDir = makeTempDir('acb-push-limits-')
  const Database = (await import('better-sqlite3')).default
  const dbModule = await import('../../src/db')
  dbModule.initDatabase()
  const db = dbModule.db
  const now = new Date().toISOString()
  const live = new Date(Date.now() + 3600_000).toISOString()
  db.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(CO, CO, CO, 'u-owner', now, now)
  const authDb = new Database(join(process.env.DATA_DIR!, 'auth.sqlite'))
  for (const [user, role] of [['u-owner', 'owner'], ['u-admin', 'admin'], ['u-member', 'member']] as const) {
    authDb.prepare('INSERT INTO user (id, email, name) VALUES (?, ?, ?)').run(user, `${user}@example.com`, user)
    authDb.prepare('INSERT INTO session (id, userId, token, expiresAt) VALUES (?, ?, ?, ?)').run(`s-${user}`, user, `tok-${user.slice(2)}`, live)
    db.prepare('INSERT INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(`m-${user}`, user, CO, role, now, now)
  }
  authDb.close()
  const { ensureCompanyScope } = await import('../../src/adapters/sqlite/permission-store')
  ensureCompanyScope(db, CO) // everyone: read + write

  bare = join(process.env.REPOS_DIR!, `${CO}.git`)
  git(['init', '-q', '--bare', '--initial-branch=main', bare])
  configureBareRepo(bare)
  const seed = join(workDir, 'seed')
  git(['init', '-q', '--initial-branch=main', seed])
  writeFileSync(join(seed, 'README.md'), 'company\n')
  git(['add', '-A'], seed)
  git(['-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '--no-verify', '-m', 'seed'], seed)
  git(['push', '-q', bare, 'main'], seed)

  const { Hono } = await import('hono')
  const { serve } = await import('@hono/node-server')
  const { gitHttpRoute } = await import('../../src/routes/git-http')
  const app = new Hono()
  app.route('/api/git-http', gitHttpRoute)
  await new Promise<void>((resolve) => {
    server = serve({ fetch: app.fetch, port: 0, hostname: '127.0.0.1' }, (info: AddressInfo) => {
      origin = `http://127.0.0.1:${info.port}`
      resolve()
    })
  })

  clone = join(workDir, 'clone')
  disk.free = 100 * GIB
  const cloned = await gitClient(['clone', '-q', '<url>', clone], workDir)
  expect(cloned.ok, cloned.output).toBe(true)
  git(['config', 'user.name', 'member'], clone)
  git(['config', 'user.email', 'member@example.com'], clone)
})

afterAll(() => {
  server?.close()
  rmSync(workDir, { recursive: true, force: true })
  delete process.env.PUSH_MAX_SIZE
  delete process.env.PUSH_MIN_FREE_DISK
})

beforeEach(async () => {
  // Each test starts from the server's main with plenty of disk and the default limits.
  disk.free = 100 * GIB
  delete process.env.PUSH_MAX_SIZE
  delete process.env.PUSH_MIN_FREE_DISK
  const fetched = await gitClient(['fetch', '-q', '<url>', 'main'], clone)
  expect(fetched.ok, fetched.output).toBe(true)
  git(['reset', '-q', '--hard', 'FETCH_HEAD'], clone)
  const { db } = await import('../../src/db')
  db.prepare("DELETE FROM notifications WHERE company_id = ? AND kind = 'push_refused'").run(CO)
})

describe('one push over the size limit', () => {
  it('is refused by git while it streams (chunked), the repository unchanged, git\'s words for the app', async () => {
    process.env.PUSH_MAX_SIZE = '100KB'
    commitFile('big.bin', 400 * 1024)
    const before = refsOf(bare)
    // A post buffer smaller than the pack: git streams it chunked, without a length the server could check first.
    const pushed = await gitClient(['-c', 'http.postBuffer=65536', 'push', '<url>', 'HEAD:main'], clone)
    expect(pushed.ok, pushed.output).toBe(false)
    expect(pushed.output).toContain(PUSH_TOO_LARGE_GIT_TEXT)
    expect(pushRefusalOf(pushed.output)).toBe('push_too_large')
    expect(refsOf(bare)).toBe(before)
  })

  it('tells the owner and the admin once per member and day, never the member', async () => {
    process.env.PUSH_MAX_SIZE = '100KB'
    commitFile('big.bin', 400 * 1024)
    for (let i = 0; i < 2; i++) {
      const pushed = await gitClient(['push', '<url>', 'HEAD:main'], clone)
      expect(pushed.ok).toBe(false)
    }
    await new Promise(r => setTimeout(r, 50))
    const rows = await pushRefusedRows()
    expect(rows.map(r => r.user_id)).toEqual(['u-admin', 'u-owner'])
    for (const r of rows) {
      expect(r.dedupe_key).toMatch(/^push_refused:too_large:\d{4}-\d{2}-\d{2}:u-member$/)
      expect(r.actor_id).toBe('u-member')
    }

    // The owner reads who and the limit; the member reads nothing of it.
    const { services } = await import('../../src/composition')
    const itemsOf = (userId: string) => {
      const answer = services.notifications.list(services.access.memberOf(CO, userId)!)
      if (!answer.ok) throw new Error('notices not readable')
      return answer.value.items
    }
    const notice = itemsOf('u-owner').find(i => i.kind === 'push_refused')
    expect(notice?.text).toContain('u-memberさんの同期が、一度に送れる量の上限')
    expect(itemsOf('u-member').some(i => i.kind === 'push_refused')).toBe(false)
  })

  it('a push under the limit still lands', async () => {
    process.env.PUSH_MAX_SIZE = '1MB'
    commitFile('small.bin', 20 * 1024)
    const pushed = await gitClient(['push', '<url>', 'HEAD:main'], clone)
    expect(pushed.ok, pushed.output).toBe(true)
    expect(refsOf(bare)).toContain(git(['rev-parse', 'HEAD'], clone).toString().trim())
    expect(await pushRefusedRows()).toEqual([])
  })
})

describe('the server\'s disk under its floor', () => {
  it('refuses the push before git runs (the advertisement and the upload), the repository unchanged, the status for the app', async () => {
    disk.free = 9 * GIB // the default floor is 10 GB
    commitFile('note.md', 100)
    const before = refsOf(bare)
    const pushed = await gitClient(['push', '<url>', 'HEAD:main'], clone)
    expect(pushed.ok).toBe(false)
    expect(pushRefusalOf(pushed.output)).toBe('server_disk_low')
    expect(refsOf(bare)).toBe(before)

    // The upload itself (a client that skips the advertisement): refused too, nothing written.
    const head = git(['rev-parse', 'HEAD'], clone).toString().trim()
    const tip = git(['rev-parse', 'HEAD~1'], clone).toString().trim()
    const line = Buffer.from(`${tip} ${head} refs/heads/main\0report-status\n`)
    const body = Buffer.concat([
      Buffer.from((line.length + 4).toString(16).padStart(4, '0')), line, Buffer.from('0000'),
      git(['pack-objects', '--stdout', '--revs'], clone, `${head}\n^${tip}\n`),
    ])
    const res = await fetch(`${origin}/api/git-http/${CO}.git/git-receive-pack`, {
      method: 'POST', body,
      headers: { Authorization: `Basic ${Buffer.from('git:tok-member').toString('base64')}`, 'Content-Type': 'application/x-git-receive-pack-request' },
    })
    expect(res.status).toBe(507)
    expect(refsOf(bare)).toBe(before)
  })

  it('tells the owner and the admin once a day, however many pushes are refused', async () => {
    disk.free = 1 * GIB
    commitFile('note.md', 100)
    for (let i = 0; i < 3; i++) expect((await gitClient(['push', '<url>', 'HEAD:main'], clone)).ok).toBe(false)
    const rows = await pushRefusedRows()
    expect(rows.map(r => r.user_id)).toEqual(['u-admin', 'u-owner'])
    for (const r of rows) {
      expect(r.dedupe_key).toMatch(/^push_refused:disk_low:\d{4}-\d{2}-\d{2}$/)
      expect(r.actor_id).toBeNull()
    }

    // Shown only while the reader is an owner / admin: an admin made a member no longer sees it.
    const { services } = await import('../../src/composition')
    const { db } = await import('../../src/db')
    const shown = (userId: string) => {
      const answer = services.notifications.list(services.access.memberOf(CO, userId)!)
      if (!answer.ok) throw new Error('notices not readable')
      return answer.value.items.some(i => i.kind === 'push_refused')
    }
    // With the company's records off and on: the inbox reads its notices on two paths.
    for (const records of [0, 1]) {
      db.prepare('INSERT OR REPLACE INTO record_settings (company_id, enabled, updated_at, updated_by) VALUES (?, ?, ?, ?)')
        .run(CO, records, new Date().toISOString(), 'u-owner')
      expect(shown('u-admin'), `records ${records}`).toBe(true)
      db.prepare("UPDATE memberships SET role = 'member' WHERE company_id = ? AND user_id = 'u-admin'").run(CO)
      try {
        expect(shown('u-admin'), `records ${records}`).toBe(false)
      } finally {
        db.prepare("UPDATE memberships SET role = 'admin' WHERE company_id = ? AND user_id = 'u-admin'").run(CO)
      }
    }
    // Kept 90 days with records off too: a refusal every day must not pile up (nor an old disk warning stay).
    db.prepare('INSERT OR REPLACE INTO record_settings (company_id, enabled, updated_at, updated_by) VALUES (?, ?, ?, ?)')
      .run(CO, 0, new Date().toISOString(), 'u-owner')
    db.prepare("UPDATE notifications SET created_at = ? WHERE company_id = ? AND kind = 'push_refused' AND user_id = 'u-admin'")
      .run(new Date(Date.now() - 91 * 86_400_000).toISOString(), CO)
    expect(shown('u-admin')).toBe(false)
    expect((await pushRefusedRows()).map(r => r.user_id)).toEqual(['u-owner'])
    db.prepare('DELETE FROM record_settings WHERE company_id = ?').run(CO)
  })

  it('follows PUSH_MIN_FREE_DISK, and a normal push lands above it', async () => {
    process.env.PUSH_MIN_FREE_DISK = '500MB'
    disk.free = 1 * GIB
    commitFile('note.md', 100)
    const pushed = await gitClient(['push', '<url>', 'HEAD:main'], clone)
    expect(pushed.ok, pushed.output).toBe(true)
    expect(await pushRefusedRows()).toEqual([])
  })

  it('a free space that cannot be read refuses the push (fail closed) and tells nobody', async () => {
    disk.free = new Error('statfs failed')
    commitFile('note.md', 100)
    const before = refsOf(bare)
    const pushed = await gitClient(['push', '<url>', 'HEAD:main'], clone)
    expect(pushed.ok).toBe(false)
    expect(refsOf(bare)).toBe(before)
    expect(await pushRefusedRows()).toEqual([])
  })

  it('refuses at the floor\'s edge only below it: exactly the floor still receives', async () => {
    disk.free = 10 * GIB
    commitFile('note.md', 100)
    const pushed = await gitClient(['push', '<url>', 'HEAD:main'], clone)
    expect(pushed.ok, pushed.output).toBe(true)
  })

  it('refuses a private folder\'s repository too, the advertisement and the upload', async () => {
    const { services } = await import('../../src/composition')
    const owner = services.access.memberOf(CO, 'u-owner')!
    const made = await services.privateFolders.create(owner, 'secret', { viewers: ['u-member'], editors: ['u-member'] }, true)
    if (!made.ok) throw new Error(`private folder not made: ${JSON.stringify(made)}`)
    const scopeUrl = `${origin}/api/git-http/${CO}/scopes/${made.value.scopeId}.git`
    const auth = { Authorization: `Basic ${Buffer.from('git:tok-member').toString('base64')}` }
    disk.free = 9 * GIB
    const advert = await fetch(`${scopeUrl}/info/refs?service=git-receive-pack`, { headers: auth })
    expect(advert.status).toBe(507)
    const upload = await fetch(`${scopeUrl}/git-receive-pack`, { method: 'POST', body: '0000', headers: { ...auth, 'Content-Type': 'application/x-git-receive-pack-request' } })
    expect(upload.status).toBe(507)
    // With room, the same member reaches it (the refusal was the disk's, not the folder's rules).
    disk.free = 100 * GIB
    expect((await fetch(`${scopeUrl}/info/refs?service=git-receive-pack`, { headers: auth })).status).toBe(200)
  })

  it('never stops a fetch', async () => {
    disk.free = 1 * GIB
    const fetched = await gitClient(['fetch', '-q', '<url>', 'main'], clone)
    expect(fetched.ok, fetched.output).toBe(true)
  })
})
