/**
 * Integration Test: the shared request log (lib/request-log.ts) never prints
 * what a member sent — file paths, folder names (private ones included),
 * search terms, a relay token in `?key=`, an invitation token — and still
 * prints what troubleshooting needs: request id (also in X-Request-Id), method,
 * route pattern, status, duration, company and user ids (2026-10-31).
 *
 * Every console output of the server during the requests is captured, so a
 * handler that logs a path would fail this too.
 */
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest'

vi.mock('../../src/lib/auth', async () => {
  const Database = (await import('better-sqlite3')).default
  const { join } = await import('path')
  const { noteRequestUser } = await import('../../src/lib/request-log')
  return {
    authDb: new Database(join(process.env.DATA_DIR!, 'auth.sqlite')),
    // As the real one: note the signed-in user for the log line.
    getUserFromRequest: vi.fn().mockImplementation(async (req: Request) => {
      const id = req.headers.get('x-test-user')
      if (id) noteRequestUser(req, id)
      return id ? { id, email: `${id}@example.com`, name: id, image: null, emailVerified: true } : null
    }),
    getUsersByIds: vi.fn().mockImplementation((ids: string[]) => new Map(ids.map(id => [id, { email: `${id}@example.com`, name: id }]))),
    auth: {
      handler: vi.fn().mockImplementation(async () => new Response('{}', { status: 200 })),
      api: { getSession: vi.fn().mockResolvedValue(null) },
    },
  }
})

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 })

const OWNER = 'rl-owner'
const SECRET_FOLDER = '人事評価_極秘'
const SEARCH_TERM = '給与明細の検索語'
const RELAY_TOKEN = `acb_tok_${'b'.repeat(64)}`
const INVITATION_TOKEN = 'inv-token-should-not-be-logged-0123456789'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let app: any
let co: string
const printed: string[] = []

beforeAll(async () => {
  for (const method of ['log', 'warn', 'error', 'info'] as const) {
    vi.spyOn(console, method).mockImplementation((...args: unknown[]) => { printed.push(args.map(String).join(' ')) })
  }
  const { initDatabase } = await import('../../src/db')
  initDatabase()
  const { services } = await import('../../src/composition')
  co = (await services.companies.create(OWNER, 'Request Log', undefined)).id
  app = (await import('../../src/app')).app
  printed.length = 0
})

afterAll(() => {
  vi.restoreAllMocks()
})

async function send(method: string, path: string, body?: unknown) {
  const headers: Record<string, string> = { 'x-test-user': OWNER }
  const init: RequestInit = { method, headers }
  if (body !== undefined) {
    init.body = JSON.stringify(body)
    headers['Content-Type'] = 'application/json'
  }
  const res: Response = await app.request(`http://acb.test${path}`, init)
  await res.arrayBuffer()
  return res
}

describe('request log', () => {
  it('prints no path, folder name, search term or token a request carried', async () => {
    const base = `/api/companies/${co}`
    const q = encodeURIComponent
    await send('GET', `${base}/files/content?path=${q(`営業部/${SECRET_FOLDER}/査定.md`)}`)
    await send('GET', `${base}/files/search?q=${q(SEARCH_TERM)}`)
    await send('GET', `${base}/folder-sizes?path=${q(`営業部/${SECRET_FOLDER}`)}`)
    await send('POST', `${base}/paths/check`, { paths: [`営業部/${SECRET_FOLDER}`] })
    await send('POST', `${base}/private-folders`, { parentPath: '営業部', name: SECRET_FOLDER })
    await send('GET', `${base}/no-such-route/${q(SECRET_FOLDER)}`)
    await send('GET', `/api/broker/gemini/v1beta/models?key=${RELAY_TOKEN}`)
    await send('GET', `/api/invitations/${INVITATION_TOKEN}`)
    // The holding place (private-folders.md "Holding: the member's upload"): a manifest naming the
    // member's files, sent with their own ticket; only the ticket id may be printed.
    const { db } = await import('../../src/db')
    const at = new Date().toISOString()
    db.prepare(`INSERT INTO holding_tickets (id, company_id, user_id, scope_id, repo_id, folder_path, cause, state, created_at, updated_at, expires_at, by_user)
      VALUES ('rl-ticket', ?, ?, 'rl-scope', NULL, ?, 'readers', 'open', ?, ?, '2999-01-01T00:00:00.000Z', ?)`).run(co, OWNER, `営業部/${SECRET_FOLDER}`, at, at, OWNER)
    const held = await send('POST', '/api/me/holding/tickets/rl-ticket/items', {
      deviceKey: 'rl-device-1', baseCommit: null, manifest: [{ path: `${SECRET_FOLDER}/査定.md`, kind: 'changed', size: 3, sha256: 'a'.repeat(64) }],
    })
    expect(held.status).toBe(200)

    const all = printed.join('\n')
    for (const secret of [SECRET_FOLDER, q(SECRET_FOLDER), SEARCH_TERM, q(SEARCH_TERM), '査定', RELAY_TOKEN, INVITATION_TOKEN, '?']) {
      expect(all, secret).not.toContain(secret)
    }
    expect(printed.filter(l => l.startsWith('[http] '))).toHaveLength(9)
    expect(all).toContain('ticketId=rl-ticket')
  })

  it('an error during a request is logged without its text, with the request id', async () => {
    const { services } = await import('../../src/composition')
    // What lib/git-exec.ts throws when git fails: the command line and stderr name the paths.
    const gitFailure = () => Object.assign(
      new Error(`Command failed: git ls-tree main 営業部/${SECRET_FOLDER} (exit 128)\nfatal: Not a valid object name 営業部/${SECRET_FOLDER}`),
      { code: 128, stderr: `fatal: 営業部/${SECRET_FOLDER}` })
    const spies = [
      vi.spyOn(services.companyFiles, 'build').mockRejectedValue(gitFailure()),
      vi.spyOn(services.departments, 'list').mockRejectedValue(gitFailure()),
      vi.spyOn(services.privateFolders, 'create').mockRejectedValue(gitFailure()),
    ]
    try {
      const base = `/api/companies/${co}`
      const requests: Array<[string, string, unknown?]> = [
        ['GET', `${base}/files/tree`],
        ['GET', `${base}/departments`],
        ['POST', `${base}/private-folders`, { parentPath: '営業部', name: SECRET_FOLDER, force: true }],
      ]
      for (const [method, path, body] of requests) {
        printed.length = 0
        const res = await send(method, path, body)
        const all = printed.join('\n')
        expect(all, path).not.toContain(SECRET_FOLDER)
        expect(all, path).not.toContain('Command failed')
        const errorLine = printed.find(l => !l.startsWith('[http] '))
        expect(errorLine, path).toBeDefined()
        expect(errorLine, path).toContain(`exit=128 request=${res.headers.get('X-Request-Id')}`)
      }
    } finally {
      for (const spy of spies) spy.mockRestore()
    }
  })

  it('本物の git が失敗しても、フォルダ名・ファイル名・置き場所の道のりはログに出ない（#1278）— 出るのはエラーの種類と request id だけ', async () => {
    const { mkdirSync, renameSync, rmdirSync } = await import('fs')
    const { join } = await import('path')
    const { REPOS_DIR } = await import('../../src/lib/config')
    const repo = join(REPOS_DIR, `${co}.git`)
    const FILE = '評価シート_ZQX1278.md'
    // The repository broken (an empty folder where it was): git runs, and fails naming what it was asked for.
    renameSync(repo, `${repo}.away`)
    mkdirSync(repo)
    try {
      printed.length = 0
      const q = encodeURIComponent
      await send('GET', `/api/companies/${co}/files/content?path=${q(`営業部/${SECRET_FOLDER}/${FILE}`)}`)
      const made = await send('POST', `/api/companies/${co}/departments`, { name: SECRET_FOLDER, folder: SECRET_FOLDER })
      expect(made.status).toBe(500)
    } finally {
      rmdirSync(repo)
      renameSync(`${repo}.away`, repo)
    }
    const all = printed.join('\n')
    // git really failed (its exit code), and the line says so without git's words.
    expect(all).toMatch(/^\[departments\] failed to create a department: Error exit=\d+ request=/m)
    for (const leaked of [SECRET_FOLDER, FILE, 'ZQX1278', REPOS_DIR, `${co}.git`, 'fatal:', 'Command failed']) expect(all, leaked).not.toContain(leaked)
  })

  it('a department change that fails answers a fixed text, never git\'s (audit 2026-12-05 軽3)', async () => {
    const { services } = await import('../../src/composition')
    const { db } = await import('../../src/db')
    const gitFailure = () => Object.assign(
      new Error(`Command failed: git push /srv/acb/data/repos/${co}.git 営業部/${SECRET_FOLDER} (exit 1)`), { code: 1 })
    const spies = [
      vi.spyOn(services.departments, 'create').mockRejectedValue(gitFailure()),
      vi.spyOn(services.departments, 'update').mockRejectedValue(gitFailure()),
      vi.spyOn(services.departments, 'delete').mockRejectedValue(gitFailure()),
      vi.spyOn(services.departments, 'syncWithRepo').mockRejectedValue(gitFailure()),
    ]
    try {
      const dept = db.prepare('SELECT id FROM departments WHERE company_id = ? LIMIT 1').get(co) as { id: string }
      const base = `/api/companies/${co}/departments`
      const requests: Array<[string, string, unknown?]> = [
        ['POST', base, { name: 'rl-new', folder: 'rl-new' }],
        ['PUT', `${base}/${dept.id}`, { name: 'rl-renamed' }],
        ['DELETE', `${base}/${dept.id}`],
        ['POST', `${base}/sync`],
      ]
      for (const [method, path, body] of requests) {
        const res: Response = await app.request(`http://acb.test${path}`, {
          method,
          headers: { 'x-test-user': OWNER, ...(body ? { 'Content-Type': 'application/json' } : {}) },
          ...(body ? { body: JSON.stringify(body) } : {}),
        })
        const text = await res.text()
        expect(res.status, `${method} ${path}`).toBe(500)
        for (const leaked of [SECRET_FOLDER, 'Command failed', '/srv/acb']) expect(text, `${method} ${path}`).not.toContain(leaked)
      }
    } finally {
      for (const spy of spies) spy.mockRestore()
    }
  })

  it('prints the request id (also returned as X-Request-Id), method, route pattern, status, duration, company and user', async () => {
    printed.length = 0
    const res = await send('GET', `/api/companies/${co}/files/search?q=${encodeURIComponent(SEARCH_TERM)}`)
    const id = res.headers.get('X-Request-Id')
    expect(id).toMatch(/^[0-9a-f-]{36}$/)
    const line = printed.find(l => l.startsWith('[http] '))!
    // db= (time inside SQLite) always; git= when a git process ran (server.md "Request log").
    expect(line).toMatch(new RegExp(`^\\[http\\] ${id} GET /api/companies/:companyId/files/search ${res.status} \\d+ms db=\\d+\\.\\d\\d( git=\\d+\\.\\d\\d)? company=${co} user=${OWNER}$`))
    // The app's SQLite connection is timed (composition.ts): the membership check alone takes some.
    expect(Number(/ db=([0-9.]+) /.exec(line)![1])).toBeGreaterThan(0)

    // A response the handler built itself (git over HTTP) carries the id too.
    printed.length = 0
    const git = await send('GET', `/api/git-http/${co}.git/info/refs?service=git-upload-pack`)
    expect(git.headers.get('X-Request-Id')).toMatch(/^[0-9a-f-]{36}$/)
    expect(printed.find(l => l.startsWith('[http] '))).toContain(`GET /api/git-http/:repo/info/refs ${git.status}`)
  })
})
